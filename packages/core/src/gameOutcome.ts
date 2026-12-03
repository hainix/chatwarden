import type { GameRow } from './types.js';

/**
 * How a seat of a game record ended, in the words a privacy export uses: `conceded`, `left`, `timed_out`, `forfeit`, `lost` (the seat's player is out), `removed_host`, `removed_vote`,
 * `removed_staff`, `removed_server`, `bot_left`, `bot_conceded`, `bot_away`, `bot_host`, `bot_other` (a bot is playing the seat), `won`, or `played` (nothing ended it). Read from the seat's own events,
 * in order: an `out` or a `removed` ends the seat, a `bot_took_over` hands it to a bot until `seat_reclaimed`, a later `joined` starts it again. An ending wins over a bot (the person left, then a bot
 * played the seat: `left`). A seat that ended is not a win. A seat the record does not have is `played`.
 */
export function gameSeatOutcome(game: Pick<GameRow, 'seats' | 'events'>, seatId: string): string {
  let ended: string | null = null;
  let bot: string | null = null;
  for (const e of game.events) {
    if (!('seat' in e) || e.seat !== seatId) continue;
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
  return game.seats.find((s) => s.seatId === seatId)?.won === true ? 'won' : 'played';
}
