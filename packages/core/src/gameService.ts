import { connectedThrough, seatActivity } from './activityCheck.js';
import { checkScope, scopeOfTags } from './contexts.js';
import { randomId, sha256Hex } from './crypto.js';
import { gameSeatOutcome } from './gameOutcome.js';
import { GAME_EVENTS_MAX, GAME_SEATS_MAX, gameKindOf, isGameId, isGameReason, isGameRef } from './games.js';
import type { ResolvedGames } from './games.js';
import { errorClass, ThrottledWarn } from './log.js';
import type { SignalInput } from './signals.js';
import { hasGameMethods } from './storeCapability.js';
import type {
  BotCause,
  Clock,
  GameEventInput,
  GameListRequest,
  GameRow,
  GameSeatRow,
  GameStart,
  Logger,
  SeatOutReason,
  StaffGameRecord,
  StaffGameSummary,
  Store,
  StoredGameEvent,
  SubjectId,
} from './types.js';

// The game record service behind `cw.games`: what a game's server witnessed, kept for moderators. The game says what happened (`note`); the kit reads who sat where from the roster, adds what
// it knows (was the seat connected, who was still at the table, a chat snapshot), folds short disconnects into blips, and derives the removal signals. Everything on the game path is fenced: a
// refusal or a store failure answers null/false (a failure is logged once a minute per operation, by error class only), nothing throws. Every write is one `store.transaction`.
//
// Every seat field of an event must be a seat id of the record, reasons are codes, vote ids are refs, and a custom kind must be declared: so `events_json` never holds a name. An event that fails
// any check stores nothing. Kind ids and seat ids are the game's strings: lookups read OWN properties only.

/** How far ahead of the kit clock a time the game gives may be: one minute of skew between the game's server and the kit (as `reports.submitAfter`). */
const AHEAD_MS = 60_000;
const HANDLE_MAX = 64;
const ROOM_ID_MAX = 256;
const SUBJECT_ID_MAX = 128;
const LIST_DEFAULT = 50;
const LIST_MAX = 100;
/** The longest idle stretch a game may note: a day. */
const IDLE_MS_CAP = 86_400_000;

const OUT_REASONS: readonly string[] = ['conceded', 'left', 'timed_out', 'forfeit', 'lost'] satisfies SeatOutReason[];
const REMOVE_HOW: readonly string[] = ['host', 'vote', 'staff', 'server'];
const BOT_CAUSES: readonly string[] = ['left', 'conceded', 'away', 'host', 'other'] satisfies BotCause[];
const VOTE_RESULTS: readonly string[] = ['passed', 'failed', 'cancelled', 'void'];
/** The fields each kind may carry; any other field refuses the event. */
const EVENT_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  joined: ['kind', 'seat'],
  out: ['kind', 'seat', 'reason'],
  removed: ['kind', 'seat', 'how', 'by', 'reason'],
  disconnected: ['kind', 'seat'],
  reconnected: ['kind', 'seat'],
  bot_took_over: ['kind', 'seat', 'cause', 'by'],
  seat_reclaimed: ['kind', 'seat'],
  vote_started: ['kind', 'vote', 'starter', 'target', 'reason', 'voters'],
  ballot: ['kind', 'vote', 'seat', 'allow'],
  vote_ended: ['kind', 'vote', 'result', 'reason'],
  custom: ['kind', 'id', 'seat', 'by'],
  idle: ['kind', 'seat', 'ms', 'connected'],
});
/** A failed write of the record's `waited` flag is tried again no sooner than this. */
const WAITED_RETRY_MS = 30_000;
/** The events that end the table's wait on a seat: the seat is out, removed, or a bot plays it. */
const ENDS_WAIT: readonly string[] = ['out', 'removed', 'bot_took_over'];

/** What the kit asks of the game service: the real one, or the inert one (`./gameInert.js`) for a store that cannot keep games. */
export interface GameRuntime {
  start(roomId: string, opts?: GameStart): string | null;
  note(roomId: string, event: GameEventInput, at?: number): boolean;
  end(roomId: string, opts?: { winners?: string[]; at?: number }): boolean;
  current(roomId: string): string | null;
  get(gameId: string, scope?: readonly string[] | null): StaffGameRecord | null;
  list(q?: GameListRequest): StaffGameSummary[];
  /** Whose input the room's game waits on now (activity tracking). */
  waiting(roomId: string, seats: string[]): void;
  /** The seat acted: its wait, if any, is over. */
  acted(roomId: string, seat: string): void;
  /**
   * Store the seat's open stretch so far (when it is long enough) and keep measuring from now: a report is being filed. Answers when the wait that is still open began, or null when the table is not waiting on the seat.
   */
  flushActivity(roomId: string, seat: string, gameId?: string): number | null;
  /** Did the seat answer a wait that began at `since` (it acted, or the table moved on to others) while it was still shorter than `games.idleMs`? Only this process knows. */
  waitAnswered(gameId: string, seat: string, since: number): boolean;
  /** The room is closed: forget its current game in this process (the record stays, not ended). */
  forgetRoom(roomId: string): void;
}

export interface GameServiceDeps {
  store: Store;
  clock: Clock;
  logger: Logger | undefined;
  /** Is moderation on? Every call answers as if there were no games when it is not. */
  enabled: () => boolean;
  /** The game settings in force. Read on every call. */
  settings: () => ResolvedGames;
  /** How long a record is kept after its last event, ms (`retention.gamesMs`). */
  gamesMs: () => number;
  /** What the roster holds: seats, who sits where, and the room's tags. */
  roster: {
    seats(roomId: string): string[];
    occupant(roomId: string, seatId: string): { subject: SubjectId | null; handle: string } | null;
    tags(roomId: string): Record<string, string>;
  };
  canonical: (subject: SubjectId) => SubjectId;
  aliasesOf: (subject: SubjectId) => SubjectId[];
  /** `cw.evidence.snapshot`: a chat snapshot of the room as it is now, or null. */
  snapshot: (roomId: string) => string | null;
  /** The signal recorder, only when the store keeps signals. */
  signals?: { record(input: SignalInput): boolean };
}

type Fields = Record<string, unknown>;

function isPlain(v: unknown): v is object {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** The own enumerable fields of a plain object, each read ONCE (a getter cannot answer differently later), or null when it is not a plain object or a getter throws. */
function readFields(v: unknown): Fields | null {
  if (!isPlain(v)) return null;
  try {
    const out: Fields = Object.create(null) as Fields;
    for (const k of Object.keys(v)) out[k] = (v as Fields)[k];
    return out;
  } catch {
    return null;
  }
}

const has = (f: Fields, k: string): boolean => f[k] !== undefined && f[k] !== null;
const onlyKeys = (f: Fields, allowed: readonly string[]): boolean => Object.keys(f).every((k) => allowed.includes(k));

/** A refusal inside a write: undoes the transaction (the old game's end, for one) and answers null/false. Never leaves the service. */
class Refused extends Error {}

/** The room id as a signal may carry it: itself when the signal rules accept it (1 to 64 of `A-Za-z0-9_.:-`), else `h` and 16 hex digits of its SHA-256 (as flood control does). */
const signalRoomId = (roomId: string): string => (/^[A-Za-z0-9_.:-]{1,64}$/.test(roomId) ? roomId : `h${sha256Hex(roomId).slice(0, 16)}`);

interface SeatState {
  connected: boolean;
  ended: boolean;
  botPlayed: boolean;
}

/** How each seat stands, read from the record's own events in order: `joined` starts the seat again, `out` and `removed` end it, a bot takes it over until `seat_reclaimed`, the connection follows the disconnects. */
function seatStates(seats: readonly GameSeatRow[], events: readonly StoredGameEvent[]): Map<string, SeatState> {
  const states = new Map<string, SeatState>();
  for (const s of seats) states.set(s.seatId, { connected: true, ended: false, botPlayed: false });
  for (const e of events) {
    switch (e.kind) {
      case 'joined': {
        const st = states.get(e.seat);
        if (st !== undefined) Object.assign(st, { connected: true, ended: false, botPlayed: false });
        break;
      }
      case 'out':
      case 'removed': {
        const st = states.get(e.seat);
        if (st !== undefined) st.ended = true;
        break;
      }
      case 'disconnected': {
        const st = states.get(e.seat);
        if (st !== undefined) st.connected = false;
        break;
      }
      case 'reconnected': {
        const st = states.get(e.seat);
        if (st !== undefined) st.connected = true;
        break;
      }
      case 'bot_took_over': {
        const st = states.get(e.seat);
        if (st !== undefined) st.botPlayed = true;
        break;
      }
      case 'seat_reclaimed': {
        const st = states.get(e.seat);
        if (st !== undefined) st.botPlayed = false;
        break;
      }
      default:
        break;
    }
  }
  return states;
}

/** The person seats (not bots from the start) that are not out, removed or bot-played, in seat order. */
function standingOf(seats: readonly GameSeatRow[], events: readonly StoredGameEvent[]): string[] {
  const states = seatStates(seats, events);
  return seats.filter((s) => !s.bot && states.get(s.seatId)?.ended === false && states.get(s.seatId)?.botPlayed === false).map((s) => s.seatId);
}

interface Vote {
  id: string | undefined;
  starter: string;
  target: string;
  ended: boolean;
}

/** The votes of the record in the order they started, each open until a `vote_ended` closes it (by its id, or the last open one when that has none). */
function votesOf(events: readonly StoredGameEvent[]): Vote[] {
  const votes: Vote[] = [];
  for (const e of events) {
    if (e.kind === 'vote_started') votes.push({ id: e.vote, starter: e.starter, target: e.target, ended: false });
    else if (e.kind === 'vote_ended') {
      const v = findVote(votes, e.vote);
      if (v !== undefined) v.ended = true;
    }
  }
  return votes;
}

/** The open vote a ballot or an end means: the one with that id, else the last open one. Undefined when there is none (or it already ended). */
function findVote(votes: readonly Vote[], id: string | undefined): Vote | undefined {
  if (id !== undefined) {
    const v = votes.find((x) => x.id === id);
    return v !== undefined && !v.ended ? v : undefined;
  }
  for (let i = votes.length - 1; i >= 0; i -= 1) if (!votes[i]!.ended) return votes[i];
  return undefined;
}

type SignalKind = 'vote_removed' | 'removal_vote_failed' | 'host_removed';
/** A signal the event calls for: about the person in `subjectSeat`, from `bySeat` when there is one. */
interface SignalIntent {
  kind: SignalKind;
  subjectSeat: string;
  bySeat?: string;
  at: number;
}

interface Applied {
  row: GameRow;
  stored: boolean;
  signals: SignalIntent[];
}

export class GameService implements GameRuntime {
  private readonly deps: GameServiceDeps;
  /** The room's current game in this process (like the roster). */
  private readonly currentOf = new Map<string, string>();
  /** The room's engine-measured game that just ended, for `settleMs`: the engine's final `idle` note arrives after the relay ends the game, and only that kind still applies to it. */
  private readonly recent = new Map<string, { id: string; until: number }>();
  /** The room's open waits in this process: which game, whether it tracks activity, and when the table started waiting on each seat. */
  private readonly stretches = new Map<string, Stretches>();
  /** The short waits (under `idleMs`) the seat itself ended in this process, by game, seat and start: they stored nothing, and this is how a report can tell "they answered" from "the wait was lost". Bounded. */
  private readonly answered = new Set<string>();
  private readonly warns = new Map<string, ThrottledWarn>();
  private readonly signalWarn: ThrottledWarn;

  constructor(deps: GameServiceDeps) {
    this.deps = deps;
    this.signalWarn = new ThrottledWarn(deps.logger, deps.clock);
  }

  private get on(): boolean {
    try {
      return this.deps.enabled() && hasGameMethods(this.deps.store);
    } catch {
      return false;
    }
  }

  /** A store failure on the game path: one line by operation and error class, at most once a minute per operation. */
  private failed(op: string, err: unknown): void {
    try {
      let w = this.warns.get(op);
      if (w === undefined) this.warns.set(op, (w = new ThrottledWarn(this.deps.logger, this.deps.clock)));
      w.warn('chatwarden.game_failed', { op, error: errorClass(err) });
    } catch {
      // The log must never change the answer.
    }
  }

  /** Run a store-touching step: a refusal or a failure answers `fallback`. */
  private fenced<T>(op: string, fallback: T, fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (!(err instanceof Refused)) this.failed(op, err);
      return fallback;
    }
  }

  private tx<T>(fn: () => T): T {
    return this.deps.store.transaction(fn);
  }

  /** The time of a call: the kit clock, or the game's own when it is a finite number, not negative and not more than a minute ahead. Undefined for a bad one. */
  private timeOf(given: unknown): number | undefined {
    const now = this.deps.clock.now();
    if (given === undefined || given === null) return now;
    if (typeof given !== 'number' || !Number.isFinite(given) || given < 0 || given > now + AHEAD_MS) return undefined;
    return given;
  }

  // --- start ----------------------------------------------------------------------------------------------------

  start(roomId: string, opts?: GameStart): string | null {
    try {
      if (!this.on || typeof roomId !== 'string' || roomId === '' || roomId.length > ROOM_ID_MAX) return null;
      let given: Fields = Object.create(null) as Fields;
      if (opts !== undefined && opts !== null) {
        const f = readFields(opts);
        if (f === null || !onlyKeys(f, ['id', 'at', 'bots', 'activity'])) return null;
        given = f;
      }
      // Who measures: true or 'kit' (the kit does, from waiting and acted), 'engine' (the game's engine does and notes the stretches), false or left out (nobody).
      const asked = given['activity'];
      if (has(given, 'activity') && typeof asked !== 'boolean' && asked !== 'kit' && asked !== 'engine') return null;
      if (has(given, 'id') && !isGameId(given['id'])) return null;
      const at = this.timeOf(given['at']);
      if (at === undefined) return null;
      const bots = this.botSeats(given['bots']);
      if (bots === null) return null;
      const wanted = has(given, 'id') ? (given['id'] as string) : undefined;
      const activity: true | 'engine' | undefined = asked === 'engine' ? 'engine' : asked === true || asked === 'kit' ? true : undefined;
      return this.fenced<string | null>('start', null, () => this.startGame(roomId, wanted, at, bots, activity));
    } catch {
      return null;
    }
  }

  /** The bots a start names, as seats; null when the list is malformed. */
  private botSeats(v: unknown): GameSeatRow[] | null {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > GAME_SEATS_MAX) return null;
    const out: GameSeatRow[] = [];
    for (const item of v as unknown[]) {
      const f = readFields(item);
      if (f === null || !onlyKeys(f, ['seatId', 'handle'])) return null;
      const seatId = f['seatId'];
      const handle = f['handle'];
      if (!isGameRef(seatId) || typeof handle !== 'string' || handle.trim() === '' || handle.length > HANDLE_MAX) return null;
      if (out.some((s) => s.seatId === seatId)) return null;
      out.push({ seatId, handle, subject: null, bot: true });
    }
    return out;
  }

  private startGame(roomId: string, wanted: string | undefined, at: number, bots: GameSeatRow[], activity: true | 'engine' | undefined): string | null {
    const { store, roster } = this.deps;
    if (wanted !== undefined) {
      const existing = store.loadGame?.(wanted) ?? null;
      if (existing !== null) {
        // A restart, or a second call: the game is the room's current one again and nothing else changes. An ended game, or another room's, is not ours to reopen.
        if (existing.roomId !== roomId || existing.endedAt !== null) return null;
        this.currentOf.set(roomId, wanted);
        this.recent.delete(roomId);
        // The same game again keeps its open waits; a game the process has not seen (a restart) starts with none, tracking what its record says.
        if (this.stretches.get(roomId)?.gameId !== wanted) this.stretches.set(roomId, { gameId: wanted, tracked: existing.activity === true, seen: existing.waited === true, since: new Map() });
        return wanted;
      }
    }
    const seats: GameSeatRow[] = [];
    for (const seatId of roster.seats(roomId)) {
      if (!isGameRef(seatId)) continue;
      const occ = roster.occupant(roomId, seatId);
      if (occ === null) continue;
      seats.push({ seatId, handle: clipHandle(occ.handle), subject: occ.subject === null ? null : this.deps.canonical(occ.subject), bot: false });
    }
    if (bots.some((b) => seats.some((s) => s.seatId === b.seatId))) return null;
    if (seats.length + bots.length > GAME_SEATS_MAX) return null;
    const previous = this.currentOf.get(roomId);
    const waits = this.stretches.get(roomId);
    if (seats.length < this.deps.settings().minPeople) {
      // Not worth a record, but the game the room had is over: its record must not take the events of this one.
      if (previous !== undefined) this.tx(() => this.finish(previous, at, []));
      this.currentOf.delete(roomId);
      this.stretches.delete(roomId);
      this.flushAll(roomId, waits, at);
      return null;
    }
    const tags = roster.tags(roomId);
    const id = wanted ?? randomId(16);
    const row: GameRow = {
      id,
      roomId,
      scope: scopeOfTags(tags),
      tags,
      startedAt: at,
      endedAt: null,
      lastAt: at,
      keepUntil: at + this.deps.gamesMs(),
      seats: [...seats, ...bots],
      events: [],
      cut: false,
      ...(activity === undefined ? {} : { activity }),
    };
    this.tx(() => {
      if (previous !== undefined) this.finish(previous, at, []);
      // The id appeared since we looked (another process): undo the end of the old game too.
      if (store.insertGame?.(row) !== true) throw new Refused();
    });
    this.currentOf.set(roomId, id);
    this.recent.delete(roomId);
    this.stretches.set(roomId, { gameId: id, tracked: activity === true, seen: false, since: new Map() });
    // The old game's open waits go into the old record (it is over), never into the new one.
    this.flushAll(roomId, waits, at);
    return id;
  }

  /** End a game that has not ended, at `at`, with these winners (already checked). A no-op for an unknown or finished game. */
  private finish(id: string, at: number, winners: readonly string[]): GameRow | null {
    const gamesMs = this.deps.gamesMs();
    return (
      this.deps.store.updateGame?.(id, (row) => {
        if (row.endedAt !== null) return null;
        const endedAt = Math.max(at, row.startedAt);
        const lastAt = Math.max(row.lastAt, endedAt);
        for (const s of row.seats) if (winners.includes(s.seatId)) s.won = true;
        return { ...row, endedAt, lastAt, keepUntil: Math.max(row.keepUntil, lastAt + gamesMs) };
      }) ?? null
    );
  }

  // --- end ------------------------------------------------------------------------------------------------------

  end(roomId: string, opts?: { winners?: string[]; at?: number }): boolean {
    try {
      if (!this.on) return false;
      const id = this.currentOf.get(roomId);
      if (id === undefined) return false;
      let given: Fields = Object.create(null) as Fields;
      if (opts !== undefined && opts !== null) {
        const f = readFields(opts);
        if (f === null || !onlyKeys(f, ['winners', 'at'])) return false;
        given = f;
      }
      const at = this.timeOf(given['at']);
      if (at === undefined) return false;
      const winners = given['winners'];
      if (winners !== undefined && winners !== null && (!Array.isArray(winners) || winners.length > GAME_SEATS_MAX || winners.some((w: unknown) => typeof w !== 'string'))) return false;
      const list = Array.isArray(winners) ? [...(winners as string[])] : [];
      if (new Set(list).size !== list.length) return false;
      return this.fenced('end', false, () => {
        // 'ended', 'refused' (a winner that is no seat: the game keeps running) or 'gone' (the record is not there or already ended: it is not this room's any more).
        const result: { outcome: 'ended' | 'refused' | 'gone'; engine: boolean } = { outcome: 'gone', engine: false };
        this.tx(() => {
          this.deps.store.updateGame?.(id, (row) => {
            if (row.endedAt !== null) return null;
            if (!list.every((w) => row.seats.some((s) => s.seatId === w))) {
              result.outcome = 'refused';
              return null;
            }
            result.outcome = 'ended';
            result.engine = row.activity === 'engine';
            const endedAt = Math.max(at, row.startedAt);
            const lastAt = Math.max(row.lastAt, endedAt);
            for (const s of row.seats) if (list.includes(s.seatId)) s.won = true;
            return { ...row, endedAt, lastAt, keepUntil: Math.max(row.keepUntil, lastAt + this.deps.gamesMs()) };
          });
        });
        if (result.outcome !== 'refused') this.currentOf.delete(roomId);
        if (result.outcome === 'ended' && result.engine) this.rememberEnded(roomId, id);
        // The table is not waiting on anyone any more: what is open goes into the record that just ended.
        if (result.outcome === 'ended') {
          const waits = this.stretches.get(roomId);
          this.stretches.delete(roomId);
          this.flushAll(roomId, waits, at);
        } else if (result.outcome === 'gone') this.stretches.delete(roomId);
        return result.outcome === 'ended';
      });
    } catch {
      return false;
    }
  }

  current(roomId: string): string | null {
    try {
      if (!this.on || typeof roomId !== 'string') return null;
      return this.currentOf.get(roomId) ?? null;
    } catch {
      return null;
    }
  }

  forgetRoom(roomId: string): void {
    const waits = this.stretches.get(roomId);
    this.currentOf.delete(roomId);
    this.recent.delete(roomId);
    this.stretches.delete(roomId);
    // The room is gone, so nobody can answer any more: what the table waited on for idleMs or more is kept in the record, shorter waits are dropped (and are not "answered").
    try {
      this.flushAll(roomId, waits, this.deps.clock.now());
    } catch {
      // Never out of `rooms.close`.
    }
  }

  /** Remember the engine game that just ended, so its engine's last `idle` note can still land for `settleMs`. Entries past their time are dropped as new ones come, so the map stays small. */
  private rememberEnded(roomId: string, id: string): void {
    const now = this.deps.clock.now();
    for (const [room, r] of this.recent) if (now >= r.until) this.recent.delete(room);
    this.recent.set(roomId, { id, until: now + this.deps.settings().settleMs });
  }

  /** The room's engine game that ended less than `settleMs` ago, or undefined. */
  private recentOf(roomId: string): string | undefined {
    const r = this.recent.get(roomId);
    if (r === undefined) return undefined;
    if (this.deps.clock.now() >= r.until) {
      this.recent.delete(roomId);
      return undefined;
    }
    return r.id;
  }

  waitAnswered(gameId: string, seat: string, since: number): boolean {
    return this.answered.has(`${gameId}\u0000${seat}\u0000${since}`);
  }

  // --- activity -------------------------------------------------------------------------------------------------

  waiting(roomId: string, seats: string[]): void {
    try {
      if (!this.on || typeof roomId !== 'string') return;
      const st = this.stretches.get(roomId);
      if (st === undefined || !st.tracked || !this.currentOf.has(roomId)) return;
      const want = seatList(seats);
      if (want === null) return;
      this.markWaited(st);
      const now = this.deps.clock.now();
      for (const seat of [...st.since.keys()]) if (!want.has(seat)) this.endStretch(roomId, st, seat, now, true);
      for (const seat of want) if (!st.since.has(seat)) st.since.set(seat, now);
    } catch {
      // The game path never throws.
    }
  }

  acted(roomId: string, seat: string): void {
    try {
      if (!this.on || typeof roomId !== 'string' || typeof seat !== 'string') return;
      const st = this.stretches.get(roomId);
      if (st === undefined || !st.tracked || !this.currentOf.has(roomId) || !st.since.has(seat)) return;
      this.endStretch(roomId, st, seat, this.deps.clock.now(), true);
    } catch {
      // The game path never throws.
    }
  }

  flushActivity(roomId: string, seat: string, gameId?: string): number | null {
    try {
      if (!this.on || typeof roomId !== 'string' || typeof seat !== 'string') return null;
      const st = this.stretches.get(roomId);
      if (st === undefined || !st.tracked || !this.currentOf.has(roomId) || (gameId !== undefined && st.gameId !== gameId)) return null;
      const since = st.since.get(seat);
      if (since === undefined) return null;
      const now = this.deps.clock.now();
      // A stretch that has not reached idleMs yet is left running whole (it may still be one); a long one is stored and what remains is measured from now.
      // Flushing can therefore split one long wait into two stored events: that only changes how many stretches a display counts, never whether the seat kept the table waiting.
      if (now - since >= this.deps.settings().idleMs) {
        this.endStretch(roomId, st, seat, now, false);
        st.since.set(seat, now);
      }
      // While the table is still waiting on the seat: what a report filed now cannot know yet. It began at `since`, or at the flush when what came before was stored.
      return st.since.get(seat) ?? null;
    } catch {
      return null;
    }
  }

  /** The first well-formed `waiting` call of a game marks its record (one write for the game): a kit-measured record nobody ever said whom it waited on cannot clear a player. A failed write is tried again by a later call, at most once per 30 s (a game calls `waiting` often, a store that is down must not be hit by every call). */
  private markWaited(st: Stretches): void {
    if (st.seen) return;
    const now = this.deps.clock.now();
    if (st.waitedTried !== undefined && now - st.waitedTried < WAITED_RETRY_MS) return;
    st.waitedTried = now;
    const ok = this.fenced('waited', false, () => {
      this.tx(() => {
        this.deps.store.updateGame?.(st.gameId, (row) => (row.waited === true ? null : { ...row, waited: true }));
      });
      return true;
    });
    if (ok) st.seen = true;
  }

  /** The table is done waiting on this seat at `at`: store the stretch when it lasted `games.idleMs` or more. A store failure is logged by class and the stretch is lost. */
  private endStretch(roomId: string, st: Stretches, seat: string, at: number, answered: boolean): void {
    const since = st.since.get(seat);
    st.since.delete(seat);
    if (since === undefined) return;
    const ms = at - since;
    if (!(ms >= this.deps.settings().idleMs)) {
      // The seat itself ended a short wait (it acted, or the table moved on to others): remembered, so a report that was waiting on it can settle as "answered". A game or room ending is not an answer.
      if (answered) this.rememberAnswered(st.gameId, seat, since);
      return;
    }
    this.fenced('idle', false, () => this.noteInto(roomId, st.gameId, { kind: 'idle', seat, ms, connected: undefined } as Fields, 'idle', since));
  }

  /** End every open wait of a game that is over, at `at`. */
  private flushAll(roomId: string, st: Stretches | undefined, at: number): void {
    if (st === undefined || !st.tracked) return;
    for (const seat of [...st.since.keys()]) this.endStretch(roomId, st, seat, at, false);
  }

  private rememberAnswered(gameId: string, seat: string, since: number): void {
    this.answered.add(`${gameId}\u0000${seat}\u0000${since}`);
    if (this.answered.size > 2000) this.answered.delete(this.answered.values().next().value as string);
  }

  // --- note -----------------------------------------------------------------------------------------------------

  note(roomId: string, event: GameEventInput, at?: number): boolean {
    try {
      if (!this.on || typeof roomId !== 'string') return false;
      // A room with no current game takes an engine's final `idle` note for the game that just ended (see `recent`); nothing else.
      const current = this.currentOf.get(roomId);
      const id = current ?? this.recentOf(roomId);
      if (id === undefined) return false;
      let when = this.timeOf(at);
      if (when === undefined) return false;
      const raw = readFields(event);
      if (raw === null) return false;
      const kind = raw['kind'];
      if (typeof kind !== 'string' || !Object.hasOwn(EVENT_KEYS, kind) || !onlyKeys(raw, EVENT_KEYS[kind]!)) return false;
      if (current === undefined && kind !== 'idle') return false;
      // An idle stretch is stamped at its START. Noted with no time it has just ended, so it began `ms` ago.
      const ms = raw['ms'];
      if (kind === 'idle' && (at === undefined || at === null) && typeof ms === 'number' && Number.isFinite(ms)) when = this.deps.clock.now() - ms;
      const stamp = when;
      const stored = this.fenced('note', false, () => this.noteInto(roomId, id, raw, kind, stamp));
      if (stored) this.afterNote(roomId, kind, raw['seat'], stamp);
      return stored;
    } catch {
      return false;
    }
  }

  /** An event that changes who the table waits on: a seat going out, removed or taken over by a bot ends the wait on it; a new person in the chair starts the wait over for them. */
  private afterNote(roomId: string, kind: string, seat: unknown, at: number): void {
    try {
      const st = this.stretches.get(roomId);
      if (st === undefined || !st.tracked || typeof seat !== 'string' || !st.since.has(seat)) return;
      // A seat going out, being removed or taken over by a bot, or a new person in the chair, ends the wait but is not an answer: a short wait it cut off never clears anyone.
      if (ENDS_WAIT.includes(kind)) this.endStretch(roomId, st, seat, at, false);
      else if (kind === 'joined') {
        this.endStretch(roomId, st, seat, at, false);
        st.since.set(seat, at);
      }
    } catch {
      // Never into the game path.
    }
  }

  private noteInto(roomId: string, id: string, raw: Fields, kind: string, at: number): boolean {
    const seen: { called: boolean; applied: Applied | null; wrote: GameRow | null } = { called: false, applied: null, wrote: null };
    this.tx(() => {
      seen.wrote =
        this.deps.store.updateGame?.(id, (row) => {
          seen.called = true;
          seen.applied = this.apply(row, raw, kind, at);
          return seen.applied === null ? null : seen.applied.row;
        }) ?? null;
    });
    // The record is not there (the retention pass took it): it is not this room's any more. A refusal leaves the game as it is.
    if (!seen.called && this.currentOf.get(roomId) === id) this.currentOf.delete(roomId);
    const { applied, wrote } = seen;
    if (applied === null || wrote === null) return false;
    if (applied.signals.length > 0) this.recordSignals(wrote, applied.signals);
    return applied.stored;
  }

  /**
   * Check the event against the record and put it in. Null for a refusal (nothing changes). For an event dropped at the cap the row comes back marked `cut` and `stored` false. `row` is the
   * store's copy: it is changed in place.
   */
  private apply(row: GameRow, raw: Fields, kind: string, at: number): Applied | null {
    const settings = this.deps.settings();
    const seatOf = (v: unknown): GameSeatRow | undefined => (typeof v === 'string' ? row.seats.find((s) => s.seatId === v) : undefined);
    const need = (v: unknown): string | null => (seatOf(v) === undefined ? null : (v as string));
    /** An optional seat field: absent or null is fine (`undefined`), a seat of the record is fine, anything else is a refusal (`null`). */
    const optSeat = (v: unknown): string | undefined | null => (v === undefined || v === null ? undefined : need(v));
    const optReason = (v: unknown): string | undefined | null => (v === undefined || v === null ? undefined : isGameReason(v) ? v : null);
    const optVote = (v: unknown): string | undefined | null => (v === undefined || v === null ? undefined : isGameRef(v) ? v : null);
    const signals: SignalIntent[] = [];
    const states = seatStates(row.seats, row.events);
    /** What the event does to the seats, applied only once the event is known to fit under the cap. */
    let seatChange: (() => void) | undefined;
    let ev: StoredGameEvent;

    switch (kind) {
      case 'joined': {
        const seat = raw['seat'];
        if (!isGameRef(seat)) return null;
        const occ = this.deps.roster.occupant(row.roomId, seat);
        if (occ === null) return null;
        const subject = occ.subject === null ? null : this.deps.canonical(occ.subject);
        const handle = clipHandle(occ.handle);
        const existing = seatOf(seat);
        if (existing === undefined) {
          if (row.seats.length >= GAME_SEATS_MAX) return null;
          seatChange = () => void row.seats.push({ seatId: seat, handle, subject, bot: false });
        } else {
          // One row per seat id. The same person again changes nothing; a bot's chair, or a different person in it, names the person in the chair now, and the person who sat there (an erased
          // one included) moves to `held` with the time they were replaced, so they stay a person of the game. A bot from the start has no identity to keep.
          const same = !existing.bot && existing.subject === subject && (subject !== null || existing.handle === handle);
          const before = { subject: existing.subject, handle: existing.handle };
          const wasBot = existing.bot;
          seatChange = () => {
            if (!same) {
              if (!wasBot) existing.held = [...(existing.held ?? []), { ...before, until: at }];
              existing.handle = handle;
              existing.subject = subject;
              existing.bot = false;
              delete existing.erased;
            }
            delete existing.botSince;
          };
        }
        ev = { kind: 'joined', seat, at };
        break;
      }
      case 'out': {
        const seat = need(raw['seat']);
        const reason = raw['reason'];
        if (seat === null || typeof reason !== 'string' || !OUT_REASONS.includes(reason)) return null;
        // The first ending of a seat wins: a replay, or a late `out` after a removal, changes nothing (a `joined` starts the seat again).
        if (states.get(seat)!.ended) return null;
        ev = { kind: 'out', seat, reason: reason as SeatOutReason, at, connected: states.get(seat)!.connected };
        break;
      }
      case 'removed': {
        const seat = need(raw['seat']);
        const how = raw['how'];
        const by = optSeat(raw['by']);
        const reason = optReason(raw['reason']);
        if (seat === null || typeof how !== 'string' || !REMOVE_HOW.includes(how) || by === null || reason === null) return null;
        if (states.get(seat)!.ended) return null;
        ev = {
          kind: 'removed',
          seat,
          how: how as 'host' | 'vote' | 'staff' | 'server',
          ...(by === undefined ? {} : { by }),
          ...(reason === undefined ? {} : { reason }),
          at,
          connected: states.get(seat)!.connected,
        };
        if (how === 'host' && by !== undefined && by !== seat) signals.push({ kind: 'host_removed', subjectSeat: by, at });
        break;
      }
      case 'disconnected': {
        const seat = need(raw['seat']);
        if (seat === null || !states.get(seat)!.connected) return null;
        ev = { kind: 'disconnected', seat, at };
        break;
      }
      case 'reconnected': {
        const seat = need(raw['seat']);
        if (seat === null || states.get(seat)!.connected) return null;
        // The pending disconnect: the seat's last event of that kind (a reconnect or a join would have closed it).
        let idx = -1;
        for (let i = row.events.length - 1; i >= 0 && idx < 0; i -= 1) {
          const e = row.events[i]!;
          if ('seat' in e && e.seat === seat && e.kind === 'disconnected') idx = i;
        }
        if (idx < 0) return null;
        const away = at - row.events[idx]!.at;
        if (away < 0) return null;
        if (away <= settings.blipMs) {
          // A blip: the disconnect is deleted and counted, and nothing is added.
          row.events.splice(idx, 1);
          // What was noted for this seat while it was away said it was not connected: it was a blip, so it was.
          for (let i = idx; i < row.events.length; i += 1) {
            const e = row.events[i]!;
            if ('seat' in e && e.seat === seat && e.connected === false) e.connected = true;
          }
          const s = seatOf(seat)!;
          s.blips = (s.blips ?? 0) + 1;
          return { row: this.touched(row, at), stored: true, signals };
        }
        ev = { kind: 'reconnected', seat, at, awayMs: away };
        break;
      }
      case 'bot_took_over': {
        const seat = need(raw['seat']);
        const cause = raw['cause'];
        const by = optSeat(raw['by']);
        if (seat === null || typeof cause !== 'string' || !BOT_CAUSES.includes(cause) || by === null) return null;
        const s = seatOf(seat)!;
        if (s.bot || s.botSince !== undefined) return null;
        seatChange = () => {
          s.botSince = at;
        };
        ev = { kind: 'bot_took_over', seat, cause: cause as BotCause, ...(by === undefined ? {} : { by }), at };
        break;
      }
      case 'seat_reclaimed': {
        const seat = need(raw['seat']);
        if (seat === null) return null;
        const s = seatOf(seat)!;
        if (s.botSince === undefined) return null;
        seatChange = () => {
          delete s.botSince;
        };
        ev = { kind: 'seat_reclaimed', seat, at };
        break;
      }
      case 'vote_started': {
        const starter = need(raw['starter']);
        const target = need(raw['target']);
        const vote = optVote(raw['vote']);
        const reason = optReason(raw['reason']);
        const voters = raw['voters'];
        if (starter === null || target === null || vote === null || reason === null) return null;
        if (!Array.isArray(voters) || voters.length > row.seats.length) return null;
        const list: string[] = [];
        for (const v of voters as unknown[]) {
          const seat = need(v);
          if (seat === null || list.includes(seat)) return null;
          list.push(seat);
        }
        if (vote !== undefined && votesOf(row.events).some((x) => x.id === vote)) return null;
        ev = { kind: 'vote_started', ...(vote === undefined ? {} : { vote }), starter, target, ...(reason === undefined ? {} : { reason }), voters: list, at };
        break;
      }
      case 'ballot': {
        const seat = need(raw['seat']);
        const vote = optVote(raw['vote']);
        const allow = raw['allow'];
        if (seat === null || vote === null || typeof allow !== 'boolean') return null;
        if (findVote(votesOf(row.events), vote) === undefined) return null;
        ev = { kind: 'ballot', ...(vote === undefined ? {} : { vote }), seat, allow, at };
        break;
      }
      case 'vote_ended': {
        const vote = optVote(raw['vote']);
        const reason = optReason(raw['reason']);
        const result = raw['result'];
        if (vote === null || reason === null || typeof result !== 'string' || !VOTE_RESULTS.includes(result)) return null;
        const open = findVote(votesOf(row.events), vote);
        if (open === undefined) return null;
        ev = {
          kind: 'vote_ended',
          ...(vote === undefined ? {} : { vote }),
          result: result as 'passed' | 'failed' | 'cancelled' | 'void',
          ...(reason === undefined ? {} : { reason }),
          at,
        };
        if (result === 'failed') signals.push({ kind: 'removal_vote_failed', subjectSeat: open.starter, at });
        break;
      }
      case 'idle': {
        const seat = need(raw['seat']);
        const ms = raw['ms'];
        const connected = raw['connected'];
        if (seat === null || seatOf(seat)!.bot) return null;
        if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms < 1 || ms > IDLE_MS_CAP) return null;
        if (connected !== undefined && connected !== null && typeof connected !== 'boolean') return null;
        // A stretch cannot begin before the game did.
        if (at < row.startedAt) return null;
        // The same stretch (seat and start) again: a provisional record, then the final. The longer one stands; a shorter or equal one is ignored (a game sends the final late, or twice).
        const same = row.events.find((e) => e.kind === 'idle' && e.seat === seat && e.at === at);
        if (same !== undefined && same.kind === 'idle') {
          if (ms <= same.ms) return null;
          same.ms = ms;
          same.connected = typeof connected === 'boolean' ? connected : connectedThrough(row.events, seat, at, at + ms);
          return { row: this.touched(row, Math.max(at, Math.min(at + ms, this.deps.clock.now()))), stored: true, signals };
        }
        ev = { kind: 'idle', seat, ms, connected: typeof connected === 'boolean' ? connected : connectedThrough(row.events, seat, at, at + ms), at };
        break;
      }
      case 'custom': {
        const id = raw['id'];
        const seat = optSeat(raw['seat']);
        const by = optSeat(raw['by']);
        if (typeof id !== 'string' || gameKindOf(settings.kinds, id) === undefined || seat === null || by === null) return null;
        ev = { kind: 'custom', id, ...(seat === undefined ? {} : { seat }), ...(by === undefined ? {} : { by }), at };
        break;
      }
      default:
        return null;
    }

    if (row.events.length >= GAME_EVENTS_MAX) {
      // Valid, but over the cap: dropped (the seats and the clock stay as they were), and the record says it was cut short.
      return { row: { ...row, cut: true }, stored: false, signals: [] };
    }
    seatChange?.();
    if (ev.kind === 'removed' || ev.kind === 'vote_started') ev.snapshot = this.takeSnapshot(row.roomId);
    row.events.push(ev);
    if (ev.kind === 'removed' || ev.kind === 'vote_started') ev.standing = standingOf(row.seats, row.events);
    if (ev.kind === 'removed' && ev.how === 'vote') {
      // The starter of the vote that aimed at this seat (the latest such vote), when known.
      const aimed = votesOf(row.events).filter((v) => v.target === ev.seat);
      const starter = aimed.at(-1)?.starter;
      signals.push({ kind: 'vote_removed', subjectSeat: ev.seat, ...(starter === undefined ? {} : { bySeat: starter }), at });
    }
    // A stretch is stamped at its start but happened up to its end (never later than now): the record is as fresh as that.
    return { row: this.touched(row, ev.kind === 'idle' ? Math.max(at, Math.min(at + ev.ms, this.deps.clock.now())) : at), stored: true, signals };
  }

  /** The row with its clock moved on: `lastAt` never goes back, and the deadline is the last event plus `retention.gamesMs` (the store never lets it decrease). */
  private touched(row: GameRow, at: number): GameRow {
    const lastAt = Math.max(row.lastAt, at);
    return { ...row, lastAt, keepUntil: Math.max(row.keepUntil, lastAt + this.deps.gamesMs()) };
  }

  /** A chat snapshot of the room now, or null (never throws). */
  private takeSnapshot(roomId: string): string | null {
    try {
      return this.deps.snapshot(roomId);
    } catch {
      return null;
    }
  }

  // --- signals --------------------------------------------------------------------------------------------------

  /** Record the signals an event called for. After the write; fenced, so a signal that fails never changes the answer of `note`. */
  private recordSignals(row: GameRow, intents: readonly SignalIntent[]): void {
    const rec = this.deps.signals;
    if (rec === undefined) return;
    try {
      if (!this.deps.settings().signals) return;
      const personOf = (seat: string | undefined): SubjectId | null => {
        const s = seat === undefined ? undefined : row.seats.find((x) => x.seatId === seat);
        return s === undefined || s.bot || s.subject === null ? null : this.deps.canonical(s.subject);
      };
      for (const i of intents) {
        const subject = personOf(i.subjectSeat);
        if (subject === null) continue;
        const by = personOf(i.bySeat);
        // `host_removed` and `removal_vote_failed` count the table as their source; `vote_removed` the starter of the vote, when it was someone else.
        const useBy = i.kind === 'vote_removed' && by !== null && by !== subject;
        try {
          rec.record({ kind: i.kind, subject, ...(useBy ? { by: by as SubjectId } : {}), roomId: signalRoomId(row.roomId), at: i.at });
        } catch (err) {
          this.signalWarn.warn('chatwarden.game_signal_failed', { error: errorClass(err) });
        }
      }
    } catch (err) {
      this.signalWarn.warn('chatwarden.game_signal_failed', { error: errorClass(err) });
    }
  }

  // --- reads ----------------------------------------------------------------------------------------------------

  get(gameId: string, scope?: readonly string[] | null): StaffGameRecord | null {
    try {
      if (!this.on || !isGameId(gameId)) return null;
      let only: readonly string[] | null = null;
      if (scope !== undefined && scope !== null) {
        try {
          only = checkScope(scope);
        } catch {
          return null;
        }
      }
      return this.fenced<StaffGameRecord | null>('get', null, () => {
        const row = this.deps.store.loadGame?.(gameId) ?? null;
        if (row === null) return null;
        if (only !== null && (row.scope === null || !only.includes(row.scope))) return null;
        return this.staffRecord(row);
      });
    } catch {
      return null;
    }
  }

  private staffRecord(row: GameRow): StaffGameRecord {
    const settings = this.deps.settings();
    const to = row.endedAt ?? Math.max(row.lastAt, this.deps.clock.now());
    return {
      id: row.id,
      roomId: row.roomId,
      scope: row.scope,
      tags: { ...row.tags },
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      lastAt: row.lastAt,
      cut: row.cut,
      seats: row.seats.map((s) => ({
        seatId: s.seatId,
        handle: s.handle,
        subject: s.subject === null ? null : this.deps.canonical(s.subject),
        bot: s.bot,
        ...(s.botSince === undefined ? {} : { botSince: s.botSince }),
        blips: s.blips ?? 0,
        won: s.won === true,
        erased: s.erased === true,
        outcome: gameSeatOutcome(row, s.seatId),
        ...activityOf(seatActivity(row, s.seatId, to, settings)),
        ...(s.held === undefined || s.held.length === 0 ? {} : { held: s.held.map((h) => ({ subject: h.subject === null ? null : this.deps.canonical(h.subject), handle: h.handle, until: h.until })) }),
      })),
      events: row.events,
    };
  }

  list(q?: GameListRequest): StaffGameSummary[] {
    try {
      if (!this.on) return [];
      const f = q === undefined || q === null ? (Object.create(null) as Fields) : readFields(q);
      if (f === null || !onlyKeys(f, ['roomId', 'subject', 'from', 'to', 'limit', 'scope'])) return [];
      const roomId = f['roomId'];
      const subject = f['subject'];
      if (has(f, 'roomId') && (typeof roomId !== 'string' || roomId === '' || roomId.length > ROOM_ID_MAX)) return [];
      if (has(f, 'subject') && (typeof subject !== 'string' || subject === '' || subject.length > SUBJECT_ID_MAX)) return [];
      for (const k of ['from', 'to', 'limit']) if (has(f, k) && !(typeof f[k] === 'number' && Number.isFinite(f[k]))) return [];
      let scope: readonly string[] | null = null;
      if (has(f, 'scope')) {
        try {
          scope = checkScope(f['scope']);
        } catch {
          return [];
        }
      }
      const limit = has(f, 'limit') ? Math.max(1, Math.min(LIST_MAX, Math.floor(f['limit'] as number))) : LIST_DEFAULT;
      const query = {
        ...(has(f, 'roomId') ? { roomId: roomId as string } : {}),
        ...(has(f, 'from') ? { from: f['from'] as number } : {}),
        ...(has(f, 'to') ? { to: f['to'] as number } : {}),
      };
      return this.fenced<StaffGameSummary[]>('list', [], () => {
        const { store } = this.deps;
        let rows: GameRow[];
        if (has(f, 'subject')) {
          // The store reads by person with the room and time filters, so the limit applies to the games that match (the newest 100 of the person's games are not cut first). A store written before the filter
          // argument ignores it; the rows are filtered here again, so such a store still answers right within its own newest 100.
          const mine = store.listGamesBySubject?.(this.deps.aliasesOf(subject as string), scope, LIST_MAX, query) ?? [];
          rows = mine.filter(
            (r) => (query.roomId === undefined || r.roomId === query.roomId) && (query.from === undefined || r.startedAt >= query.from) && (query.to === undefined || r.startedAt <= query.to),
          );
          rows = rows.slice(0, limit);
        } else {
          rows = store.listGames?.({ ...query, limit, ...(scope === null ? {} : { scope }) }) ?? [];
        }
        const mine = has(f, 'subject') ? new Set(this.deps.aliasesOf(subject as string)) : null;
        return rows.map((r) => ({
          id: r.id,
          roomId: r.roomId,
          scope: r.scope,
          startedAt: r.startedAt,
          endedAt: r.endedAt,
          lastAt: r.lastAt,
          people: r.seats.filter((s) => !s.bot).length,
          bots: r.seats.filter((s) => s.bot).length,
          events: r.events.length,
          cut: r.cut,
          ...(mine === null ? {} : seatOfPerson(r, mine)),
        }));
      });
    } catch {
      return [];
    }
  }
}

/**
 * The seat a person held in a game and how it went for them, for a list by person: the seat they hold now (`gameSeatOutcome` of it), else the chair they left (their outcome up to the moment they were replaced, `replaced`
 * when nothing ended it). Nothing when no seat is theirs (a record read by an alias the seats no longer carry).
 */
function seatOfPerson(row: GameRow, mine: ReadonlySet<string>): { seat?: string; outcome?: string } {
  const now = row.seats.find((s) => s.subject !== null && mine.has(s.subject));
  if (now !== undefined) return { seat: now.seatId, outcome: gameSeatOutcome(row, now.seatId) };
  for (const s of row.seats) {
    const held = (s.held ?? []).find((h) => h.subject !== null && mine.has(h.subject));
    if (held !== undefined) return { seat: s.seatId, outcome: gameSeatOutcome(row, s.seatId, held.until) };
  }
  return {};
}

/** The room's open waits: the game they belong to, whether the kit measures its activity, whether the record already says the server called `waiting`, and when the table started waiting on each seat (epoch ms). */
interface Stretches {
  gameId: string;
  tracked: boolean;
  seen: boolean;
  /** When the flag write was last tried (epoch ms), so a failing store is not hit by every `waiting` call. */
  waitedTried?: number;
  since: Map<string, number>;
}

/** The seats of a `waiting` call as a set, or null when the list is malformed: not an array, too long, or holding anything that is not a seat id. */
function seatList(v: unknown): Set<string> | null {
  if (!Array.isArray(v) || v.length > GAME_SEATS_MAX) return null;
  const out = new Set<string>();
  for (const s of v as unknown[]) {
    if (!isGameRef(s)) return null;
    out.add(s);
  }
  return out;
}

const activityOf = <T extends object>(a: T | null): { activity?: T } => (a === null ? {} : { activity: a });

/** The handle a record keeps: as the roster has it, at most 64 characters. */
function clipHandle(handle: unknown): string {
  const text = typeof handle === 'string' ? handle : '';
  return text.length > HANDLE_MAX ? text.slice(0, HANDLE_MAX) : text;
}

