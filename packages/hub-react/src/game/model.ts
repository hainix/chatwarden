import type { GameRecordView, GameSeatView, SeatActivity, StoredGameEvent } from '../types.js';

// Reading a game record: who sat in a chair at a time, how each seat ended, and the timeline with a vote as one block. Pure; no words here (the components choose them).

/** The handle the kit gives a person who was erased. */
export const ERASED_HANDLE = '[erased]';

/** A person at a seat: the name shown, the staff ref to open them by, and what kind of seat it was. */
export interface Who {
  name: string;
  /** The staff ref (the Person page's), or null for a bot, an erased person and a seat the record does not have. */
  person: string | null;
  bot: boolean;
  /** The person was erased: show "Erased player", not the placeholder. */
  erased: boolean;
  /** The record has no such seat (an id from an older or damaged record): `name` is the id. */
  unknown?: true;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Who held a seat at a time: the first earlier holder (`held`, oldest first) whose `until` is later than `at`, else the holder now (the same rule as the kit's `holderAt`). An event of a seat is attributed to
 * whoever sat there when it happened, so a chair that changed hands never puts one person's removal on the next.
 */
export function whoAt(game: Pick<GameRecordView, 'seats'>, seatId: string, at: number): Who {
  const seat = game.seats.find((s) => s.seatId === seatId);
  if (seat === undefined) return { name: seatId, person: null, bot: false, erased: false, unknown: true };
  if (finite(at)) {
    for (const h of seat.held ?? []) {
      if (at < h.until) return { name: h.handle, person: h.person, bot: false, erased: h.person === null || h.handle === ERASED_HANDLE };
    }
  }
  return { name: seat.handle, person: seat.person, bot: seat.bot, erased: !seat.bot && (seat.erased || seat.person === null || seat.handle === ERASED_HANDLE) };
}

export type ChipKey =
  | 'won'
  | 'played'
  | 'reclaimed'
  | 'conceded'
  | 'left'
  | 'lost'
  | 'timed_out'
  | 'forfeit'
  | 'removed_host'
  | 'removed_vote'
  | 'removed_staff'
  | 'removed_server'
  | 'bot_left'
  | 'bot_conceded'
  | 'bot_away'
  | 'bot_host'
  | 'bot_other'
  | 'bot'
  | 'replaced'
  | 'other';

/** `bad` is a removal (red), `warn` a timeout or a forfeit (yellow), `quiet` a seat that was given up or a bot, `plain` a win or a seat still being played. */
export type ChipTone = 'bad' | 'warn' | 'quiet' | 'plain';

export interface Chip {
  key: ChipKey;
  tone: ChipTone;
  /** For `removed_host`: the host who did it, as they were when it happened. */
  by?: Who;
  /** For `other`: the outcome the hub has no word for, as plain words. */
  raw?: string;
}

const TONES: Record<Exclude<ChipKey, 'other'>, ChipTone> = {
  replaced: 'quiet',
  won: 'plain',
  played: 'plain',
  reclaimed: 'quiet',
  conceded: 'quiet',
  left: 'quiet',
  lost: 'quiet',
  timed_out: 'warn',
  forfeit: 'warn',
  removed_host: 'bad',
  removed_vote: 'bad',
  removed_staff: 'bad',
  removed_server: 'bad',
  bot_left: 'quiet',
  bot_conceded: 'quiet',
  bot_away: 'quiet',
  bot_host: 'quiet',
  bot_other: 'quiet',
  bot: 'quiet',
};

const isKnown = (key: string): key is Exclude<ChipKey, 'other'> => Object.hasOwn(TONES, key);

/** The events of a seat that belong to the person in it now: after the last time the chair changed hands. */
function eventsOfHolderNow(game: GameRecordView, seat: GameSeatView): StoredGameEvent[] {
  const since = seat.held === undefined || seat.held.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...seat.held.map((h) => h.until));
  return game.events.filter((e) => 'seat' in e && e.seat === seat.seatId && !(e.at < since));
}

/** The chip for an outcome word (`gameSeatOutcome`'s words): `by` is the host who removed the seat, for a removal by the host. A word the hub has no chip for is shown as its words. */
function chipOfOutcome(key: string, by?: Who): Chip {
  if (!isKnown(key)) return { key: 'other', tone: 'quiet', raw: key.replaceAll('_', ' ') };
  return { key, tone: TONES[key], ...(by === undefined ? {} : { by }) };
}

/**
 * How a seat ended, as the chips beside it: one for most seats; a bot seat is "Bot" (and "Won" when it won). A seat the person played on after a bot had it reads "took the seat back". The words and colours are the
 * components'; the tone says which colour: a removal is red, a timeout or a forfeit yellow, a seat given up or played by a bot quiet.
 */
export function chipsOf(game: GameRecordView, seat: GameSeatView): Chip[] {
  if (seat.bot) {
    const chips: Chip[] = [{ key: 'bot', tone: 'quiet' }];
    if (seat.won || seat.outcome === 'won') chips.push({ key: 'won', tone: 'plain' });
    return chips;
  }
  let key: string = seat.outcome;
  if (key === 'played') {
    // A bot had the seat and the person took it back: the last of those events says it.
    const mine = eventsOfHolderNow(game, seat);
    const last = [...mine].reverse().find((e) => e.kind === 'bot_took_over' || e.kind === 'seat_reclaimed');
    if (last?.kind === 'seat_reclaimed') key = 'reclaimed';
  }
  const chip = chipOfOutcome(key);
  if (key === 'removed_host') {
    const removal = [...eventsOfHolderNow(game, seat)].reverse().find((e) => e.kind === 'removed');
    if (removal?.kind === 'removed' && typeof removal.by === 'string' && removal.by !== seat.seatId) chip.by = whoAt(game, removal.by, removal.at);
  }
  return [chip];
}

/**
 * How a game ended for one person (a staff ref): the chips of the seat they hold, or, for a person who held a chair before someone else, how it was for them up to the moment they were replaced (an `out` or a removal of theirs,
 * a bot playing it, or "seat handed on" when nothing ended it). Null when the record has no seat of theirs. The same reading as the kit's `gameSeatOutcome`.
 */
export function chipsOfPerson(game: GameRecordView, ref: string): Chip[] | null {
  const now = game.seats.find((s) => s.person === ref);
  if (now !== undefined) return chipsOf(game, now);
  for (const seat of game.seats) {
    const held = (seat.held ?? []).find((h) => h.person === ref);
    if (held === undefined) continue;
    let ended: string | null = null;
    let bot: string | null = null;
    let by: Who | undefined;
    for (const e of game.events) {
      if (!('seat' in e) || e.seat !== seat.seatId || !(e.at < held.until)) continue;
      if (e.kind === 'joined') {
        ended = null;
        bot = null;
      } else if (e.kind === 'out') ended = e.reason;
      else if (e.kind === 'removed') {
        ended = `removed_${e.how}`;
        by = e.how === 'host' && typeof e.by === 'string' && e.by !== seat.seatId ? whoAt(game, e.by, e.at) : undefined;
      } else if (e.kind === 'bot_took_over') bot = `bot_${e.cause}`;
      else if (e.kind === 'seat_reclaimed') bot = null;
    }
    const key = ended ?? bot;
    if (key === null) return [{ key: 'replaced', tone: 'quiet' }];
    return [chipOfOutcome(key, ended?.startsWith('removed_host') === true ? by : undefined)];
  }
  return null;
}

/** What a record witnessed of a seat's holder, for one quiet line; null when it has nothing (a bot's seat). `waits` is null when the record did not track activity (then it says nothing of waiting). */
export interface ActivityLine {
  waits: { count: number; longestMs: number } | null;
  awayMs: number;
  disconnects: number;
  blips: number;
  playedMs: number;
}

export function activityOf(a: SeatActivity | undefined): ActivityLine | null {
  if (a === undefined) return null;
  return {
    waits: a.tracked ? { count: a.idleStretches, longestMs: a.longestIdleMs } : null,
    awayMs: a.awayMs,
    disconnects: a.disconnects,
    blips: a.blips,
    playedMs: a.playedMs,
  };
}

type VoteStarted = Extract<StoredGameEvent, { kind: 'vote_started' }>;
type VoteBallot = Extract<StoredGameEvent, { kind: 'ballot' }>;
type VoteEnded = Extract<StoredGameEvent, { kind: 'vote_ended' }>;

export type TimelineEntry =
  | { kind: 'event'; at: number; key: string; event: StoredGameEvent }
  | { kind: 'vote'; at: number; key: string; start: VoteStarted; ballots: VoteBallot[]; end?: VoteEnded }
  | { kind: 'blips'; at: number; key: string; seat: string; count: number };

/**
 * The timeline, oldest first. A vote is ONE entry at the time it started, with its ballots and its result: ballots and an end that name a vote id belong to that vote, those with none to the last vote still open
 * (the kit's own rule); one with no vote to join stays a plain event. The disconnects too short to count (the kit folds them away and counts them on the seat) are one line per seat, after the events: they have no time.
 */
export function buildTimeline(game: GameRecordView): TimelineEntry[] {
  const sorted = game.events.map((event, i) => ({ event, i })).sort((a, b) => a.event.at - b.event.at || a.i - b.i);
  const entries: TimelineEntry[] = [];
  const votes: Array<{ entry: Extract<TimelineEntry, { kind: 'vote' }>; id: string | undefined }> = [];
  const lastOpen = () => [...votes].reverse().find((v) => v.entry.end === undefined);
  for (const { event, i } of sorted) {
    if (event.kind === 'vote_started') {
      const entry: Extract<TimelineEntry, { kind: 'vote' }> = { kind: 'vote', at: event.at, key: `v${i}`, start: event, ballots: [] };
      votes.push({ entry, id: event.vote });
      entries.push(entry);
    } else if (event.kind === 'ballot') {
      const home = event.vote === undefined ? lastOpen() : votes.find((v) => v.id === event.vote);
      if (home === undefined) entries.push({ kind: 'event', at: event.at, key: `e${i}`, event });
      else home.entry.ballots.push(event);
    } else if (event.kind === 'vote_ended') {
      const home = event.vote === undefined ? lastOpen() : votes.find((v) => v.id === event.vote && v.entry.end === undefined);
      if (home === undefined) entries.push({ kind: 'event', at: event.at, key: `e${i}`, event });
      else home.entry.end = event;
    } else {
      entries.push({ kind: 'event', at: event.at, key: `e${i}`, event });
    }
  }
  for (const seat of game.seats) {
    if (!seat.bot && seat.blips > 0) entries.push({ kind: 'blips', at: game.lastAt, key: `b:${seat.seatId}`, seat: seat.seatId, count: seat.blips });
  }
  return entries;
}
