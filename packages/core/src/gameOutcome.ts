import type { GameRow, GameSeatHolder, SubjectId } from './types.js';

/**
 * How a seat of a game record ended, in the words a privacy export uses: `conceded`, `left`, `timed_out`, `forfeit`, `lost` (the seat's player is out), `removed_host`, `removed_vote`,
 * `removed_staff`, `removed_server`, `bot_left`, `bot_conceded`, `bot_away`, `bot_host`, `bot_other` (a bot is playing the seat), `won`, or `played` (nothing ended it). Read from the seat's own events,
 * in order: an `out` or a `removed` ends the seat, a `bot_took_over` hands it to a bot until `seat_reclaimed`, a later `joined` starts it again. An ending wins over a bot (the person left, then a bot
 * played the seat: `left`). A seat that ended is not a win. A seat the record does not have is `played`.
 *
 * With `until` (the time a past holder of the chair was replaced, `GameSeatRow.held[].until`) the answer is that person's: only the events BEFORE `until` are read (the join that replaced them is at
 * `until`), a win belongs to the holder now so never counts, and a person nothing ended is `replaced`.
 */
export function gameSeatOutcome(game: Pick<GameRow, 'seats' | 'events'>, seatId: string, until?: number): string {
  let ended: string | null = null;
  let bot: string | null = null;
  const past = until !== undefined;
  for (const e of game.events) {
    if (!('seat' in e) || e.seat !== seatId) continue;
    if (past && !(e.at < until)) continue;
    switch (e.kind) {
      case 'joined':
        ended = null;
        bot = null;
        break;
      case 'out':
        ended = e.reason;
        break;
      case 'removed':
        ended = `removed_${e.how}`;
        break;
      case 'bot_took_over':
        bot = `bot_${e.cause}`;
        break;
      case 'seat_reclaimed':
        bot = null;
        break;
      default:
        break;
    }
  }
  if (ended !== null) return ended;
  if (bot !== null) return bot;
  if (past) return 'replaced';
  return game.seats.find((s) => s.seatId === seatId)?.won === true ? 'won' : 'played';
}

/**
 * Who held a seat at a time: the first past holder (`held`, oldest first) whose `until` is later than `at`, else the holder now. Use it to attribute an event of a seat to a person:
 * `holderAt(seat, event.at)`. A time that is not a finite number reads the holder now.
 */
export function holderAt(seat: { subject: SubjectId | null; handle: string; held?: readonly GameSeatHolder[] }, at: number): { subject: SubjectId | null; handle: string } {
  if (typeof at === 'number' && Number.isFinite(at)) {
    for (const h of seat.held ?? []) if (at < h.until) return { subject: h.subject, handle: h.handle };
  }
  return { subject: seat.subject, handle: seat.handle };
}
