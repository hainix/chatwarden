import type { ActivityCheck } from '@chatwarden/core';
import { formatDuration, preciseDuration } from '../format.js';
import type { HubT } from '../i18n.js';

// The words for a case's activity check, in plain terms: what the game's record says about an "AFK" report. Pure; the one place the wording lives, so the case's fact and the Simple card say the same thing.

export type ActivityVerdict = 'supports' | 'contradicts' | 'unclear' | 'pending';

const VERDICTS: readonly ActivityVerdict[] = ['supports', 'contradicts', 'unclear', 'pending'];

const MIN = 60_000;

/**
 * What a check says, or null when the report has none (or something that is not one). A "doesn't support" is trusted only when it is the complete kind (`why: 'active'`): a check that says "contradicts" for any
 * other reason is read as unclear, so a one-click dismissal never follows from a record the hub cannot vouch for.
 */
export function activityVerdictOf(check: ActivityCheck | null | undefined): ActivityVerdict | null {
  if (typeof check !== 'object' || check === null) return null;
  const verdict = VERDICTS.find((v) => v === check.verdict);
  if (verdict === undefined) return null;
  return verdict === 'contradicts' && check.why !== 'active' ? 'unclear' : verdict;
}

/** A play time as a person says it: "22 minutes", "3 hours" (at least a minute; hours from two). */
function playedWords(ms: number, locale: string): string {
  let loc = 'en';
  try {
    loc = Intl.getCanonicalLocales(locale)[0] ?? 'en';
  } catch {
    loc = 'en';
  }
  const unit = (value: number, u: 'minute' | 'hour'): string => new Intl.NumberFormat(loc, { style: 'unit', unit: u, unitDisplay: 'long', maximumFractionDigits: 0 }).format(value);
  const minutes = Math.max(1, Math.floor((Number.isFinite(ms) ? ms : 0) / MIN));
  return minutes >= 120 ? unit(Math.floor(minutes / 60), 'hour') : unit(minutes, 'minute');
}

export interface ActivityWords {
  /** "Activity check: supports the report." */
  head: string;
  /** The specifics, or '' when there is nothing more to say. */
  body: string;
}

/** The sentence of a check: `head` says which way it points, `body` why, in the moderator's plain words. `now` is the hub's clock (for "ready in about a minute"). */
export function activityCheckText(t: HubT, locale: string, check: ActivityCheck, now: number): ActivityWords {
  const verdict = activityVerdictOf(check) ?? 'unclear';
  const away = preciseDuration(check.awayMs, locale);
  switch (verdict) {
    case 'supports': {
      const head = t('hub.activity.head.supports');
      switch (check.why) {
        case 'idle': {
          const key = check.awayMs > 0 ? 'hub.activity.idle.away' : 'hub.activity.idle.connected';
          return { head, body: t(key, { count: check.idleStretches, longest: preciseDuration(check.longestIdleMs, locale), away }) };
        }
        case 'away':
          return { head, body: t('hub.activity.away', { away }) };
        case 'left':
          return { head, body: t('hub.activity.left') };
        case 'timed_out':
          return { head, body: t('hub.activity.timedOut') };
        default:
          return { head, body: '' };
      }
    }
    case 'contradicts':
      return {
        head: t('hub.activity.head.contradicts'),
        body: t(check.awayMs > 0 ? 'hub.activity.active.brief' : 'hub.activity.active.connected', { played: playedWords(check.playedMs, locale), away }),
      };
    case 'pending': {
      const left = typeof check.settleAt === 'number' && Number.isFinite(check.settleAt) ? check.settleAt - now : 0;
      if (left <= 0) return { head: t('hub.activity.head.pending'), body: '' };
      return { head: left <= 1.5 * MIN ? t('hub.activity.head.pendingSoon') : t('hub.activity.head.pendingIn', { time: formatDuration(left, locale) }), body: '' };
    }
    case 'unclear': {
      const head = t('hub.activity.head.unclear');
      switch (check.why) {
        case 'not_tracked':
          return { head, body: t('hub.activity.unclear.notTracked') };
        case 'too_short':
          return { head, body: t('hub.activity.unclear.tooShort') };
        case 'removed':
          return { head, body: t('hub.activity.unclear.removed') };
        case 'no_game':
          return { head, body: t('hub.activity.unclear.noGame') };
        default:
          return { head, body: '' };
      }
    }
  }
}
