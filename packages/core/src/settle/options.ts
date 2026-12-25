// What `createChatwarden({ settle })` takes, checked at creation. Pure.

/** The `record` lane: facts the server witnessed. */
export interface SettleRecordOptions {
  /** 1 to 10, default 2: reports under a reason with the activity check are filed for this many distinct games in the window; the next goes to a person. */
  games?: number;
  /** 7 to 90, default 30: the window, in days. */
  windowDays?: number;
  /** Default true: a chat report whose transcript holds nothing by the reported person is closed. */
  silent?: boolean;
}

/** Automatic settling (0.4.0, `cw.settle`). A lane that is not here does not exist; one that is here is still off until an owner turns it on. */
export interface SettleOptions {
  record?: boolean | SettleRecordOptions;
  /** Two AI reads that agree nothing breaks a rule. Needs `ai`. */
  ai?: boolean;
  /** 0.05 to 0.5, default 0.1: the share of reports that would be settled but are left for a person, to measure the misses. */
  sampleShare?: number;
  /** 300 000 to 3 600 000 ms, default 600 000: how long a report waits before it may be settled. It closes the reporter's follow-up window. */
  holdMs?: number;
}

export interface ResolvedSettle {
  record: { games: number; windowMs: number; silent: boolean } | null;
  ai: boolean;
  sampleShare: number;
  holdMs: number;
}

const KEYS = ['record', 'ai', 'sampleShare', 'holdMs'];
const RECORD_KEYS = ['games', 'windowDays', 'silent'];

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
      silent: r['silent'] !== false,
    };
  }
  if (o['ai'] !== undefined && typeof o['ai'] !== 'boolean') throw new TypeError('settle.ai must be true or false');
  if (o['ai'] === true && !hasAi) throw new TypeError('settle.ai needs the ai option');
  return Object.freeze({
    record: record === null ? null : Object.freeze(record),
    ai: o['ai'] === true,
    sampleShare: number(o['sampleShare'], 'settle.sampleShare', 0.05, 0.5, 0.1, false),
    holdMs: number(o['holdMs'], 'settle.holdMs', 300_000, 3_600_000, 600_000, true),
  });
}
