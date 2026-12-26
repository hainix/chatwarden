import { wilsonLower } from '../ai/gates.js';
import type { SettleCounts, SettleLane } from '../types.js';

// The numbers of automatic settling (design 2026-12-25, rulings 6 and 7). Pure. A MISS is a checked report on which a person did something that reached the player.

const DAY_MS = 86_400_000;

/** The misses are counted over this many days. */
export const SETTLE_WINDOW_MS = 90 * DAY_MS;
/** What the `ai` lane's trial must show before the lane may be turned on. */
export const SETTLE_EARN = Object.freeze({ checked: 50, days: 7, missRate: 0.05 });
/** A lane pauses itself once this many reports were checked and the lower 95% bound of its miss rate is above `missRate`. */
export const SETTLE_LOSE = Object.freeze({ checked: 20, missRate: 0.05 });

/** What a lane still lacks before it may be turned on: a closed set of codes. */
export type SettleNeed = 'ai_off' | 'more_checked' | 'more_days' | 'too_many_missed';

/** The share of checked reports that were missed, or null with none checked. */
export const missRate = (c: Pick<SettleCounts, 'checked' | 'missed'>): number | null => (c.checked > 0 ? c.missed / c.checked : null);

/**
 * What the lane lacks. The `record` lane rests on facts and touches nobody, so it needs nothing. `trial` false is a server that measured the `ai` lane on its own past reports (`settle.ai.trial`): it needs the
 * AI, and enough misses here still say no.
 */
export function settleNeeds(lane: SettleLane, c: SettleCounts, aiOn: boolean, trial = true): SettleNeed[] {
  if (lane === 'record') return [];
  const out: SettleNeed[] = [];
  if (!aiOn) out.push('ai_off');
  if (!trial) {
    if (c.checked >= SETTLE_LOSE.checked && c.missed / c.checked > SETTLE_EARN.missRate) out.push('too_many_missed');
    return out;
  }
  if (c.checked < SETTLE_EARN.checked) out.push('more_checked');
  if (c.firstCheckedAt === null || c.lastCheckedAt === null || c.lastCheckedAt - c.firstCheckedAt < SETTLE_EARN.days * DAY_MS) out.push('more_days');
  if (c.checked > 0 && c.missed / c.checked > SETTLE_EARN.missRate) out.push('too_many_missed');
  return out;
}

/** Whether the lane's own misses say it must stop. */
export function mustPause(c: Pick<SettleCounts, 'checked' | 'missed'>): boolean {
  return c.checked >= SETTLE_LOSE.checked && wilsonLower(Math.min(c.missed, c.checked), c.checked) > SETTLE_LOSE.missRate;
}
