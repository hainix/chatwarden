import { describe, expect, it } from 'vitest';
import { missRate, mustPause, settleNeeds } from '../../src/settle/numbers.js';
import { resolveSettle } from '../../src/settle/options.js';
import { challengeClears, readsClear } from '../../src/ai/clear.js';
import type { AIRead } from '../../src/ai/types.js';
import type { SettleCounts } from '../../src/types.js';

const DAY = 86_400_000;
const counts = (over: Partial<SettleCounts> = {}): SettleCounts => ({ settled: 0, trial: 0, sampled: 0, reopened: 0, left: 0, checked: 50, missed: 0, firstCheckedAt: 0, lastCheckedAt: 7 * DAY, ...over });

describe('earning the ai lane', () => {
  it.each([
    [counts(), []],
    [counts({ missed: 2 }), []],
    [counts({ missed: 3 }), ['too_many_missed']],
    [counts({ checked: 49 }), ['more_checked']],
    [counts({ lastCheckedAt: 7 * DAY - 1 }), ['more_days']],
    [counts({ checked: 0, firstCheckedAt: null, lastCheckedAt: null }), ['more_checked', 'more_days']],
  ])('%j needs %j', (c, needs) => expect(settleNeeds('ai', c, true)).toEqual(needs));
  it('needs the AI to be on', () => expect(settleNeeds('ai', counts(), false)).toEqual(['ai_off']));
  it('needs no trial where the server measured it on its own past reports, but still the AI', () => {
    expect(settleNeeds('ai', counts({ checked: 0, missed: 0, firstCheckedAt: null, lastCheckedAt: null }), true, false)).toEqual([]);
    expect(settleNeeds('ai', counts({ checked: 0, missed: 0 }), false, false)).toEqual(['ai_off']);
    // What the lane has shown since still counts against it.
    expect(settleNeeds('ai', counts({ checked: 40, missed: 10 }), true, false)).toEqual(['too_many_missed']);
  });
  it('the `trial: false` option is read', () => {
    expect(resolveSettle({ ai: { trial: false } }, true)).toMatchObject({ ai: true, aiTrial: false });
    expect(resolveSettle({ ai: {} }, true)).toMatchObject({ ai: true, aiTrial: true });
    expect(resolveSettle({ ai: false }, true)).toMatchObject({ ai: false });
    expect(() => resolveSettle({ ai: { trial: 'no' } as never }, true)).toThrow('settle.ai.trial');
    expect(() => resolveSettle({ ai: { zorbak: 1 } as never }, true)).toThrow('settle.ai.zorbak');
    expect(() => resolveSettle({ ai: { trial: false } }, false)).toThrow('settle.ai needs');
  });
  it('the record lane needs nothing', () => expect(settleNeeds('record', counts({ checked: 0, missed: 0 }), false)).toEqual([]));
});

describe('losing it', () => {
  it.each([
    [19, 19, false],
    [20, 0, false],
    [20, 2, false],
    [20, 3, true],
    [200, 10, false],
    [200, 18, true],
  ])('%i checked, %i missed: %s', (checked, missed, stop) => expect(mustPause({ checked, missed })).toBe(stop));
  it('the rate is null with nothing checked', () => {
    expect(missRate({ checked: 0, missed: 0 })).toBeNull();
    expect(missRate({ checked: 4, missed: 1 })).toBe(0.25);
  });
});

describe('the options', () => {
  it('fills in the defaults', () => {
    expect(resolveSettle({ record: true }, false)).toEqual({ record: { games: 2, windowMs: 30 * DAY, reasons: [], silent: false }, ai: false, aiTrial: true, sampleShare: 0.1, holdMs: 600_000 });
    expect(resolveSettle({ record: { games: 1, windowDays: 7 }, ai: true, sampleShare: 0.2, holdMs: 900_000 }, true)).toEqual({ record: { games: 1, windowMs: 7 * DAY, reasons: [], silent: false }, ai: true, aiTrial: true, sampleShare: 0.2, holdMs: 900_000 });
    expect(resolveSettle({}, false)).toMatchObject({ record: null, ai: false });
    expect(resolveSettle({ record: false }, false).record).toBeNull();
  });
  it.each([
    [{ record: { games: 0 } }, 'settle.record.games'],
    [{ record: { games: 1.5 } }, 'settle.record.games'],
    [{ record: { windowDays: 91 } }, 'settle.record.windowDays'],
    [{ record: { zorbak: true } }, 'settle.record.zorbak'],
    [{ record: { other: 1 } }, 'settle.record.other'],
    [{ record: 3 }, 'settle.record'],
    [{ sampleShare: 0 }, 'settle.sampleShare'],
    [{ sampleShare: Number.NaN }, 'settle.sampleShare'],
    [{ holdMs: 1000 }, 'settle.holdMs'],
    [{ holdMs: 599_999 }, 'settle.holdMs'],
    [{ ai: 'on' }, 'settle.ai'],
    [{ ai: true }, 'settle.ai needs'],
    [{ act: true }, 'settle.act'],
    [null, 'settle must'],
  ])('refuses %j, naming the field', (bad, field) => expect(() => resolveSettle(bad as never, false)).toThrow(field));
});

describe('two reads that find nothing', () => {
  const read = (over: Partial<AIRead> = {}, verdict: 'no_action' | 'upheld' | 'noted' | 'unclear' = 'no_action', severity: AIRead['severity'] = 'banter'): AIRead => ({
    severity,
    rule: null,
    summary: 's',
    evidence: [],
    confidence: 'high',
    injectionSuspected: false,
    recommendation: { verdict, severity, rule: null, evidence: [] },
    ...over,
  });
  it('the first must be fairly sure', () => {
    expect(readsClear(read(), false)).toBe(true);
    expect(readsClear(read({}, 'no_action', 'rude'), false)).toBe(true);
    expect(readsClear(read({ confidence: 'medium' }), false)).toBe(true);
    expect(readsClear(read({ confidence: 'low' }), false)).toBe(false);
    expect(readsClear(read({ recommendation: null }), false)).toBe(false);
    for (const v of ['upheld', 'noted', 'unclear'] as const) expect(readsClear(read({}, v), false)).toBe(false);
    for (const s of ['hostile', 'severe'] as const) expect(readsClear(read({}, 'no_action', s), false)).toBe(false);
    expect(readsClear(read({ severity: 'hostile' }), false)).toBe(false);
  });
  it('the second may be less sure, but must say the same', () => {
    expect(challengeClears(read({ confidence: 'medium' }), false)).toBe(true);
    expect(challengeClears(read({ confidence: 'low' }), false)).toBe(false);
    expect(challengeClears(read({ recommendation: null }), false)).toBe(false);
    for (const v of ['upheld', 'noted', 'unclear'] as const) expect(challengeClears(read({}, v), false)).toBe(false);
  });
  it('a line that tries to steer the AI is never cleared', () => {
    for (const f of [readsClear, challengeClears]) {
      expect(f(read(), true)).toBe(false);
      expect(f(read({ injectionSuspected: true }), false)).toBe(false);
    }
  });
});
