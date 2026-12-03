import { holderAt } from './gameOutcome.js';
import type { GameRow, SubjectId } from './types.js';

// Reading a game record for a report filed after the game (`cw.reports.submitAfter` with a `gameId`): who sat where, when the reporter's own game ended, who the reported seat held at that time, and
// which chat snapshot the record has for it. Pure: no store, no clock, no logging. The activity check on a report (a later release) reads the same three answers: the game, the target seat and the
// window that ends at the room time.

/** One stretch a person held a seat: from when the one before them was replaced (-Infinity for the first) until they were (Infinity for the person in it now). */
interface Stint {
  seatId: string;
  handle: string;
  from: number;
  until: number;
}

/** The stretches the reporter held a seat of the record, a current holder and a past one alike (`held`). `canonical` maps a stored subject to the person it is now. */
function stintsOf(game: Pick<GameRow, 'seats'>, person: SubjectId, canonical: (subject: SubjectId) => SubjectId): Stint[] {
  const out: Stint[] = [];
  for (const seat of game.seats) {
    let from = Number.NEGATIVE_INFINITY;
    for (const h of seat.held ?? []) {
      if (h.subject !== null && canonical(h.subject) === person) out.push({ seatId: seat.seatId, handle: h.handle, from, until: h.until });
      from = h.until;
    }
    if (seat.subject !== null && canonical(seat.subject) === person) out.push({ seatId: seat.seatId, handle: seat.handle, from, until: Number.POSITIVE_INFINITY });
  }
  return out;
}

/**
 * What the record says of the reporter: whether they were seated (the person in a seat now or in any earlier time, so a person who left and was replaced still counts), the name they showed, and the
 * room time of the report: the time of their own `out` or `removed` when the record has one for a seat they held (the latest one when they had several), else the time of the last event of the game.
 * A reporter who is not a person here (null) or never sat in the game is not seated, and the room time is the game's last event.
 */
export function reporterInGame(
  game: Pick<GameRow, 'seats' | 'events' | 'lastAt'>,
  reporter: SubjectId | null,
  canonical: (subject: SubjectId) => SubjectId,
): { seated: boolean; roomAt: number; handle: string } {
  const stints = reporter === null ? [] : stintsOf(game, reporter, canonical);
  if (reporter === null || stints.length === 0) return { seated: false, roomAt: game.lastAt, handle: '' };
  let ended: number | null = null;
  for (const e of game.events) {
    if (e.kind !== 'out' && e.kind !== 'removed') continue;
    const seat = game.seats.find((s) => s.seatId === e.seat);
    if (seat === undefined) continue;
    const who = holderAt(seat, e.at).subject;
    if (who === null || canonical(who) !== reporter) continue;
    if (ended === null || e.at > ended) ended = e.at;
  }
  const roomAt = ended ?? game.lastAt;
  const at = stints.find((s) => s.from <= roomAt && roomAt < s.until) ?? stints[stints.length - 1]!;
  return { seated: true, roomAt, handle: at.handle };
}

/**
 * The person in a seat at a time: the holder then (`holderAt`), by their canonical subject and the name they showed. Null for a seat the record does not have, a bot (no subject), and a person who was erased: nobody
 * to report.
 */
export function targetInGame(
  game: Pick<GameRow, 'seats'>,
  targetSeat: string,
  at: number,
  canonical: (subject: SubjectId) => SubjectId,
): { subject: SubjectId; handle: string } | null {
  const seat = game.seats.find((s) => s.seatId === targetSeat);
  if (seat === undefined) return null;
  const holder = holderAt(seat, at);
  return holder.subject === null || holder.subject === '' ? null : { subject: canonical(holder.subject), handle: holder.handle };
}

/**
 * The chat snapshot a record holds for a time: the id stored on the `removed` or `vote_started` event nearest at or before `at` (the later one when two share a time), or null when it has none.
 */
export function snapshotAt(game: Pick<GameRow, 'events'>, at: number): string | null {
  let best: { id: string; at: number } | null = null;
  for (const e of game.events) {
    if (e.kind !== 'removed' && e.kind !== 'vote_started') continue;
    if (typeof e.snapshot !== 'string' || e.snapshot === '' || !(e.at <= at)) continue;
    if (best === null || e.at >= best.at) best = { id: e.snapshot, at: e.at };
  }
  return best === null ? null : best.id;
}
