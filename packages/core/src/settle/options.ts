import { REPORT_DETAIL_WINDOW_MS } from '../reports.js';

// What `createChatwarden({ settle })` takes, checked at creation. Pure.

/** The `record` lane: facts the server witnessed. */
export interface SettleRecordOptions {
  /** 1 to 10, default 2: reports under a reason with the activity check are filed for this many distinct games in the window; the next goes to a person. */
  games?: number;
  /** 7 to 90, default 30: the window, in days. */
  windowDays?: number;
  /**
   * More report reasons to file the same way, by id (at most 40), on one count with the activity-check reasons: for reports that seldom lead to anything and that no record can answer, such as
   * throwing (`griefing`). Default none. Urgent reasons go to a person all the same.
   */
  reasons?: readonly string[];
  /**
   * Also file a chat report that holds no line by the reported person, on the same count. Default false: chat is kept for a short time and not across a restart, so silence is not proof. There is nothing
   * in such a report to judge, though, and the count hands someone who keeps being reported to a person. Never for a threat, sexual conduct, someone in trouble or "something else".
   */
  silent?: boolean;
}

/** Automatic settling (0.4.0, `cw.settle`). A lane that is not here does not exist; one that is here is still off until an owner turns it on. */
export interface SettleOptions {
  record?: boolean | SettleRecordOptions;
  /**
   * Two AI reads that agree nothing breaks a rule. Needs `ai`. The lane must pass a trial before an owner can turn it on; `{ trial: false }` lifts that, for a server that replayed its own past
   * decisions through the kit and knows the miss rate. The sample and the lane's own stop stay either way.
   */
  ai?: boolean | { trial?: boolean };
  /** 0.05 to 0.5, default 0.1: the share of reports that would be settled but are left for a person, to measure the misses. */
  sampleShare?: number;
  /** 600 000 to 3 600 000 ms, default 600 000: how long a report waits before it may be settled. Never less than the ten minutes in which its reporter may still add to it. */
  holdMs?: number;
}

export interface ResolvedSettle {
  record: { games: number; windowMs: number; reasons: readonly string[]; silent: boolean } | null;
  ai: boolean;
  aiTrial: boolean;
  sampleShare: number;
  holdMs: number;
}

const KEYS = ['record', 'ai', 'sampleShare', 'holdMs'];
const RECORD_KEYS = ['games', 'windowDays', 'reasons', 'silent'];

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function number(value: unknown, path: string, min: number, max: number, fallback: number, whole: boolean): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value))) {
    throw new RangeError(`${path} must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}`);
  }
  return value;
}

function known(o: Record<string, unknown>, keys: readonly string[], path: string): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new RangeError(`${path}.${k} is not a setting`);
}

function reasonIds(value: unknown): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > 40 || !value.every((v) => typeof v === 'string' && v !== '')) throw new TypeError('settle.record.reasons must be a list of at most 40 reason ids');
  return Object.freeze([...new Set(value as string[])]);
}

/** Check the options and fill in the defaults. Throws a `TypeError` or `RangeError` naming the field, never the value. */
export function resolveSettle(input: SettleOptions, hasAi: boolean): ResolvedSettle {
  if (!isPlain(input)) throw new TypeError('settle must be an object');
  const o = input as Record<string, unknown>;
  known(o, KEYS, 'settle');
  let record: ResolvedSettle['record'] = null;
  if (o['record'] !== undefined && o['record'] !== false) {
    const r = o['record'] === true ? {} : o['record'];
    if (!isPlain(r)) throw new TypeError('settle.record must be true, false or an object');
    known(r, RECORD_KEYS, 'settle.record');
    if (r['silent'] !== undefined && typeof r['silent'] !== 'boolean') throw new TypeError('settle.record.silent must be true or false');
    record = {
      games: number(r['games'], 'settle.record.games', 1, 10, 2, true),
      windowMs: number(r['windowDays'], 'settle.record.windowDays', 7, 90, 30, true) * 86_400_000,
      reasons: reasonIds(r['reasons']),
      silent: r['silent'] === true,
    };
  }
  const ai = o['ai'] ?? false;
  if (typeof ai !== 'boolean' && !isPlain(ai)) throw new TypeError('settle.ai must be true, false or an object');
  const trial = typeof ai === 'boolean' ? undefined : ai['trial'];
  if (typeof ai !== 'boolean') known(ai, ['trial'], 'settle.ai');
  if (trial !== undefined && typeof trial !== 'boolean') throw new TypeError('settle.ai.trial must be true or false');
  if (ai !== false && !hasAi) throw new TypeError('settle.ai needs the ai option');
  return Object.freeze({
    record: record === null ? null : Object.freeze(record),
    ai: ai !== false,
    aiTrial: trial !== false,
    sampleShare: number(o['sampleShare'], 'settle.sampleShare', 0.05, 0.5, 0.1, false),
    holdMs: number(o['holdMs'], 'settle.holdMs', REPORT_DETAIL_WINDOW_MS, 3_600_000, 600_000, true),
  });
}
