import { preciseDuration } from '../format.js';
import type { HubT } from '../i18n.js';
import type { GameRecordView, StoredGameEvent } from '../types.js';
import { whoAt } from './model.js';
import type { Chip } from './model.js';
import { whoText } from './names.js';

// The words of the game record: a seat's chip, a line of the timeline. Reason codes (`^[a-z0-9_]{1,32}$`) are shown as the code with spaces; the game's own labels for them are not sent to the hub.

/** A reason or kind code as words: `afk_vote` is "afk vote". */
export const codeWords = (code: string): string => code.replaceAll('_', ' ');

/** The words for a reason code: the game's own label for it (`games.reasons`), else the code with spaces. Own entries only, so `constructor` is never a label. */
export function reasonWords(game: Pick<GameRecordView, 'labels'>, code: string): string {
  const labels = game.labels?.reasons;
  return labels !== undefined && Object.hasOwn(labels, code) && typeof labels[code] === 'string' && labels[code] !== '' ? (labels[code] as string) : codeWords(code);
}

/**
 * A custom event of a kind the game declared, in the game's own words: its label with `{seat}` and `{by}` filled in ("{seat} was muted by the table"). A kind with no label (an older server, or one the game never declared)
 * reads as its id with spaces, then the seat's name. `seat` and `by` are the names (already the hidden label for a flagged person); a placeholder with nobody to fill it is left out.
 */
export function customWords(t: HubT, game: Pick<GameRecordView, 'labels'>, id: string, seat: string | null, by: string | null): string {
  const kinds = game.labels?.kinds;
  const label = kinds !== undefined && Object.hasOwn(kinds, id) && typeof kinds[id] === 'string' && kinds[id] !== '' ? (kinds[id] as string) : null;
  if (label === null) return seat === null ? t('hub.game.ev.customAlone', { kind: codeWords(id) }) : t('hub.game.ev.custom', { kind: codeWords(id), name: seat });
  return label
    .replace(/\{seat\}/g, () => seat ?? '')
    .replace(/\{by\}/g, () => by ?? '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:!?)])/g, '$1')
    .trim();
}

/** The chip's words. */
export function chipText(t: HubT, chip: Chip): string {
  switch (chip.key) {
    case 'removed_host':
      return chip.by === undefined ? t('hub.game.chip.removedHost') : t('hub.game.chip.removedHostBy', { name: whoText(t, chip.by) });
    case 'removed_vote':
      return t('hub.game.chip.removedVote');
    case 'removed_staff':
      return t('hub.game.chip.removedStaff');
    case 'removed_server':
      return t('hub.game.chip.removedServer');
    case 'timed_out':
      return t('hub.game.chip.timedOut');
    case 'bot_left':
      return t('hub.game.chip.botLeft');
    case 'bot_conceded':
      return t('hub.game.chip.botConceded');
    case 'bot_away':
      return t('hub.game.chip.botAway');
    case 'bot_host':
      return t('hub.game.chip.botHost');
    case 'bot_other':
      return t('hub.game.chip.botOther');
    case 'other':
      return t('hub.game.chip.unknown', { outcome: chip.raw ?? '' });
    case 'won':
    case 'played':
    case 'finished':
    case 'reclaimed':
    case 'conceded':
    case 'left':
    case 'lost':
    case 'forfeit':
    case 'bot':
    case 'replaced':
      return t(`hub.game.chip.${chip.key}`);
  }
}

/** One event of the timeline in words: the sentence, the notes under it (reason, the connection, who was left at the table) and the chat snapshot the kit took then, if any. */
export interface EventWords {
  text: string;
  notes: string[];
  snapshot: string | null;
}

const asSnapshot = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** The words for an event that is not part of a vote block. `name` is the person in a seat when the event happened (the chair may have changed hands). */
export function eventWords(t: HubT, locale: string, game: GameRecordView, e: StoredGameEvent): EventWords {
  const name = (seat: string): string => whoText(t, whoAt(game, seat, e.at));
  const notes: string[] = [];
  const done = (text: string, snapshot: string | null = null): EventWords => ({ text, notes, snapshot });
  switch (e.kind) {
    case 'joined':
      return done(t('hub.game.ev.joined', { name: name(e.seat) }));
    case 'out': {
      if (e.connected === false) notes.push(t('hub.game.ev.offline'));
      switch (e.reason) {
        case 'conceded':
          return done(t('hub.game.ev.conceded', { name: name(e.seat) }));
        case 'left':
          return done(t('hub.game.ev.left', { name: name(e.seat) }));
        case 'timed_out':
          return done(t('hub.game.ev.timedOut', { name: name(e.seat) }));
        case 'forfeit':
          return done(t('hub.game.ev.forfeit', { name: name(e.seat) }));
        case 'lost':
          return done(t('hub.game.ev.lost', { name: name(e.seat) }));
        default: {
          // A reason a newer kit adds: its words, so the line is never blank.
          const other = e as { reason: unknown; seat: string };
          return done(t('hub.game.ev.custom', { kind: reasonWords(game, String(other.reason)), name: name(other.seat) }));
        }
      }
    }
    case 'removed': {
      const who = name(e.seat);
      let text: string;
      if (e.how === 'host') text = typeof e.by === 'string' && e.by !== e.seat ? t('hub.game.ev.removedHostBy', { name: who, by: name(e.by) }) : t('hub.game.ev.removedHost', { name: who });
      else if (e.how === 'vote') text = t('hub.game.ev.removedVote', { name: who });
      else if (e.how === 'staff') text = t('hub.game.ev.removedStaff', { name: who });
      else text = t('hub.game.ev.removedServer', { name: who });
      if (typeof e.reason === 'string' && e.reason !== '') notes.push(t('hub.game.ev.reason', { reason: reasonWords(game, e.reason) }));
      if (e.connected === false) notes.push(t('hub.game.ev.offline'));
      if (Array.isArray(e.standing)) notes.push(t('hub.game.ev.standing', { count: e.standing.length }));
      return done(text, asSnapshot(e.snapshot));
    }
    case 'disconnected':
      return done(t('hub.game.ev.disconnected', { name: name(e.seat) }));
    case 'reconnected':
      return done(typeof e.awayMs === 'number' && e.awayMs > 0 ? t('hub.game.ev.reconnectedAfter', { name: name(e.seat), length: preciseDuration(e.awayMs, locale) }) : t('hub.game.ev.reconnected', { name: name(e.seat) }));
    case 'bot_took_over': {
      const key = ({ left: 'botLeft', conceded: 'botConceded', away: 'botAway', host: 'botHost' } as const)[e.cause as 'left' | 'conceded' | 'away' | 'host'] ?? 'botOther';
      if (typeof e.by === 'string' && e.by !== '') notes.push(t('hub.game.ev.botBy', { by: name(e.by) }));
      return done(t(`hub.game.ev.${key}`, { name: name(e.seat) }));
    }
    case 'seat_reclaimed':
      return done(t('hub.game.ev.reclaimed', { name: name(e.seat) }));
    case 'idle':
      return done(t(e.connected === false ? 'hub.game.ev.idleOffline' : 'hub.game.ev.idle', { name: name(e.seat), length: preciseDuration(e.ms, locale) }));
    case 'custom':
      return done(customWords(t, game, e.id, typeof e.seat === 'string' ? name(e.seat) : null, typeof e.by === 'string' ? name(e.by) : null));
    case 'ballot':
      return done(t(e.allow ? 'hub.game.ev.ballotFor' : 'hub.game.ev.ballotAgainst', { name: name(e.seat) }));
    case 'vote_ended':
      return done(t('hub.game.ev.voteEnded', { result: t(`hub.game.vote.${e.result}`) }));
    case 'vote_started':
      return done(t('hub.game.vote.title', { target: name(e.target) }));
    default:
      return done(t('hub.game.ev.customAlone', { kind: codeWords(String((e as { kind?: unknown }).kind ?? '')) }), null);
  }
}
