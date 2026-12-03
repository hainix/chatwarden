import type { ActivityCheck, GameRow, GameSeatRow, SeatActivity, StoredGameEvent, SubjectId } from './types.js';

// The activity check on a report (0.4.0, design section 6), and the per-seat activity summary of a game record. Pure: a record, a person and a time in; no store, no clock, no logging.
//
// A seat is held by one person at a time, and a person's time at it is a STINT: from when they took it (the start of the game, or the `joined` that gave it to them) to when the next holder replaced
// them (`held[].until`), or for ever for the holder now. An event belongs to the stint whose holder had the seat at the event's `at` (`holderAt`: an `idle` event is stamped at the start of its stretch,
// so a stretch belongs to the holder at its start). The check reads only the target's own stints, from the start of the first one to the filing time.

const SEAT_EVENT_TIME = (a: StoredGameEvent, b: StoredGameEvent): number => a.at - b.at;

/** The values the check reads from the `games` settings. */
export interface ActivitySettings {
  idleMs: number;
  minCheckMs: number;
}

interface Stint {
  seat: GameSeatRow;
  /** Which holder of the seat: an index into `held`, or `held.length` for the holder now. */
  holder: number;
  /** Epoch ms the holder took the seat (never before the game started). */
  start: number;
  /** Epoch ms the next holder replaced them, or Infinity for the holder now. */
  until: number;
}

/** The seat's events (those that carry its id), oldest first by their own time, the note order kept for equal times. */
function eventsOfSeat(game: Pick<GameRow, 'events'>, seatId: string): StoredGameEvent[] {
  const list: StoredGameEvent[] = [];
  for (const e of game.events) if ('seat' in e && e.seat === seatId) list.push(e);
  return list.sort(SEAT_EVENT_TIME);
}

/**
 * When the first holder of a seat took it. A seat the game started with is the game's start. A seat that appears with a `joined` and nothing before it (no event of that seat earlier) was added by
 * that join, or was a bot's and a person took it: the join. A start seat whose first `joined` is the very swap that replaced its first holder (`held[0].until`) is still the game's start. When the record
 * cannot tell a chair added by a join from a start chair rejoined with nothing in between, the join is taken: it can only make the stint shorter, so never invent play.
 */
function firstStart(game: Pick<GameRow, 'startedAt' | 'events'>, seat: GameSeatRow, own: readonly StoredGameEvent[]): number {
  const join = own.find((e) => e.kind === 'joined');
  if (join === undefined) return game.startedAt;
  if (own.some((e) => e.at < join.at)) return game.startedAt;
  if (seat.held !== undefined && seat.held.length > 0 && seat.held[0]!.until === join.at) return game.startedAt;
  return Math.max(game.startedAt, join.at);
}

/** Every stint of a person (matched by `match` on each holder's subject), over all the seats of the record. A bot's seat has no person. */
function stintsOf(game: Pick<GameRow, 'startedAt' | 'seats' | 'events'>, match: (subject: SubjectId) => boolean, only?: { seatId: string; current: true }): Stint[] {
  const out: Stint[] = [];
  for (const seat of game.seats) {
    if (only !== undefined && seat.seatId !== only.seatId) continue;
    const held = seat.held ?? [];
    const own = eventsOfSeat(game, seat.seatId);
    let start = firstStart(game, seat, own);
    held.forEach((h, holder) => {
      if (only === undefined && h.subject !== null && match(h.subject)) out.push({ seat, holder, start: Math.max(game.startedAt, start), until: h.until });
      start = h.until;
    });
    if (seat.subject !== null && !seat.bot && match(seat.subject)) out.push({ seat, holder: held.length, start: Math.max(game.startedAt, start), until: Number.POSITIVE_INFINITY });
  }
  return out;
}

/** The index of the holder an event of the seat belongs to: the first `held` entry it is before, else the holder now (the length of `held`). The rule of `holderAt`. */
function holderIndex(seat: GameSeatRow, at: number): number {
  const held = seat.held ?? [];
  for (let i = 0; i < held.length; i += 1) if (at < held[i]!.until) return i;
  return held.length;
}

/** What one stint measured. */
interface Measure {
  start: number;
  played: number;
  idle: number[];
  awayMs: number;
  awayCount: number;
  /** The first time the holder went out by leaving, timing out or forfeiting, with the check's word for it. */
  out: { at: number; why: 'left' | 'timed_out' } | null;
}

/** Measure one stint up to `to`. Events after `to` and the events of the other holders of the seat are not read. */
function measure(game: Pick<GameRow, 'events' | 'endedAt'>, stint: Stint, to: number, idleMs: number): Measure {
  const { seat } = stint;
  const events = eventsOfSeat(game, seat.seatId).filter((e) => holderIndex(seat, e.at) === stint.holder && e.at <= to && e.at >= stint.start);
  // The last moment the stint can have played: the filing time, the swap and the end of the game.
  const limit = Math.min(to, stint.until, game.endedAt ?? Number.POSITIVE_INFINITY);

  let played = 0;
  let cursor = stint.start;
  let playing = true;
  let bot = false;
  /** Play up to `at` (never past the limit) in the state the seat is in. */
  const tick = (at: number): void => {
    const t = Math.min(at, limit);
    if (t <= cursor) return;
    if (playing && !bot) played += t - cursor;
    cursor = t;
  };
  let awayOpen: number | null = null;
  let awayMs = 0;
  let awayCount = 0;
  const closeAway = (at: number): void => {
    if (awayOpen === null) return;
    const from = Math.max(awayOpen, stint.start);
    const till = Math.min(at, limit);
    if (till > from) {
      awayMs += till - from;
      awayCount += 1;
    }
    awayOpen = null;
  };
  const idle: number[] = [];
  let out: Measure['out'] = null;

  for (const e of events) {
    tick(e.at);
    switch (e.kind) {
      case 'joined':
        playing = true;
        bot = false;
        closeAway(e.at);
        break;
      case 'out':
        playing = false;
        closeAway(e.at);
        if (out === null && (e.reason === 'left' || e.reason === 'timed_out' || e.reason === 'forfeit')) out = { at: e.at, why: e.reason === 'timed_out' ? 'timed_out' : 'left' };
        break;
      case 'removed':
        playing = false;
        closeAway(e.at);
        break;
      case 'bot_took_over':
        bot = true;
        break;
      case 'seat_reclaimed':
        bot = false;
        break;
      case 'disconnected':
        awayOpen ??= e.at;
        break;
      case 'reconnected':
        closeAway(e.at);
        break;
      case 'idle':
        if (e.ms >= idleMs) idle.push(e.ms);
        break;
      default:
        break;
    }
  }
  tick(limit);
  closeAway(limit);
  return { start: stint.start, played, idle, awayMs, awayCount, out };
}

const ZERO = { idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 0 };

/**
 * The activity check of a report, from the record the report cites. `game` is null when the report has none; `person` is the canonical subject of the reported person (null when it is not a person);
 * `to` is the filing time (a live report) or the room time of a report filed after the game; `canonical` maps a seat's stored subject to the person it is now. Never throws for a malformed record the
 * stores could hold: what it cannot read is not counted.
 *
 * - `supports`: the target went out by leaving, timing out or forfeiting (`why` `left` for a forfeit too, `timed_out`), else kept the table waiting at least `idleMs` (`idle`), else was away (disconnected
 *   past a blip) for `idleMs` in all (`away`). Whether the record tracks activity does not matter: these are events the game noted.
 * - `contradicts` (`active`): the record tracks activity, the target played at least `minCheckMs`, and none of the above happened.
 * - `unclear`: `no_game` (no record, or the target has no seat in it before the filing time), `not_tracked`, or `too_short` (tracked, but less than `minCheckMs` of play).
 *
 * The counts are the target's own over their stints up to `to`. `idleStretches` and `longestIdleMs` count only stretches of at least `idleMs`. The window starts at their first stint.
 */
export function computeActivityCheck(
  game: Pick<GameRow, 'startedAt' | 'endedAt' | 'seats' | 'events' | 'activity'> | null,
  person: SubjectId | null,
  to: number,
  settings: ActivitySettings,
  canonical: (subject: SubjectId) => SubjectId,
): ActivityCheck {
  const none: ActivityCheck = { verdict: 'unclear', why: 'no_game', ...ZERO, window: { from: to, to } };
  if (game === null || person === null) return none;
  const stints = stintsOf(game, (s) => canonical(s) === person).filter((s) => s.start <= to);
  if (stints.length === 0) return none;
  const measures = stints.map((s) => measure(game, s, to, settings.idleMs));
  const idle = measures.flatMap((m) => m.idle);
  const result = {
    idleStretches: idle.length,
    longestIdleMs: idle.reduce((a, b) => Math.max(a, b), 0),
    awayMs: measures.reduce((a, m) => a + m.awayMs, 0),
    playedMs: measures.reduce((a, m) => a + m.played, 0),
    window: { from: Math.min(...measures.map((m) => m.start)), to },
  };
  const outs = measures.flatMap((m) => (m.out === null ? [] : [m.out])).sort((a, b) => a.at - b.at);
  if (outs.length > 0) return { verdict: 'supports', why: outs[0]!.why, ...result };
  if (result.idleStretches > 0) return { verdict: 'supports', why: 'idle', ...result };
  if (result.awayMs >= settings.idleMs) return { verdict: 'supports', why: 'away', ...result };
  if (game.activity !== true) return { verdict: 'unclear', why: 'not_tracked', ...result };
  if (result.playedMs < settings.minCheckMs) return { verdict: 'unclear', why: 'too_short', ...result };
  return { verdict: 'contradicts', why: 'active', ...result };
}

/**
 * What a record witnessed of the holder now of a seat, up to `to` (the end of the game, or now while it runs): see {@link SeatActivity}. Null for a seat the record does not have and for a bot's seat.
 * An earlier holder's stretches are not counted (their `held` entry has their own).
 */
export function seatActivity(game: Pick<GameRow, 'startedAt' | 'endedAt' | 'seats' | 'events' | 'activity'>, seatId: string, to: number, settings: ActivitySettings): SeatActivity | null {
  const seat = game.seats.find((s) => s.seatId === seatId);
  if (seat === undefined || seat.bot) return null;
  const own = eventsOfSeat(game, seatId);
  const held = seat.held ?? [];
  const start = held.length > 0 ? held[held.length - 1]!.until : firstStart(game, seat, own);
  const m = measure(game, { seat, holder: held.length, start: Math.max(game.startedAt, start), until: Number.POSITIVE_INFINITY }, to, settings.idleMs);
  return {
    tracked: game.activity === true,
    idleStretches: m.idle.length,
    longestIdleMs: m.idle.reduce((a, b) => Math.max(a, b), 0),
    totalIdleMs: m.idle.reduce((a, b) => a + b, 0),
    disconnects: m.awayCount,
    awayMs: m.awayMs,
    blips: seat.blips ?? 0,
    playedMs: m.played,
  };
}

/**
 * Was the seat connected for the whole of a stretch `[start, end]`? True only when no disconnect of the seat overlapped it. A disconnect that is still open (no reconnect after it) runs to for ever. A
 * disconnect folded into a blip is not in the events, so it never counts. A disconnect that begins exactly when the stretch ends, or ends exactly when it begins, does not overlap it.
 */
export function connectedThrough(events: readonly StoredGameEvent[], seatId: string, start: number, end: number): boolean {
  let open: number | null = null;
  const overlaps = (from: number, till: number): boolean => from < end && till > start;
  const own = events.filter((e) => 'seat' in e && e.seat === seatId).sort(SEAT_EVENT_TIME);
  for (const e of own) {
    if (e.kind === 'disconnected') open ??= e.at;
    else if ((e.kind === 'reconnected' || e.kind === 'joined') && open !== null) {
      if (overlaps(open, e.at)) return false;
      open = null;
    }
  }
  return open === null || !overlaps(open, Number.POSITIVE_INFINITY);
}
