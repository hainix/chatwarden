import { describe, expect, it } from 'vitest';
import { PRESETS, ProfileError, resolveProfile, validateProfile } from '../src/profile.js';
import {
  REPORT_AFTER_WINDOW_DEFAULT_MS,
  REPORT_AFTER_WINDOW_MAX_MS,
  REPORT_AFTER_WINDOW_MIN_MS,
  defaultReporting,
  fillReporting,
  resolveReporting,
} from '../src/reporting.js';
import type { ResolvedReporting } from '../src/reporting.js';

// `reporting.afterWindowMs` (0.3.0): how long after the conduct a report may still be filed after the game. A whole number of milliseconds from 1 hour to 30 days; default 7 days.

const DAY = 86_400_000;
const base = PRESETS.standard;
const withReporting = (reporting: unknown): Record<string, unknown> => ({ ...(JSON.parse(JSON.stringify(base)) as Record<string, unknown>), reporting });
const failure = (reporting: unknown): ProfileError => {
  try {
    validateProfile(withReporting(reporting));
  } catch (err) {
    return err as ProfileError;
  }
  throw new Error('expected a ProfileError');
};

describe('the constants and the defaults', () => {
  it('7 days by default, between 1 hour and 30 days', () => {
    expect([REPORT_AFTER_WINDOW_DEFAULT_MS, REPORT_AFTER_WINDOW_MIN_MS, REPORT_AFTER_WINDOW_MAX_MS]).toEqual([7 * DAY, 3_600_000, 30 * DAY]);
  });

  it('every preset resolves to 7 days, and the default reporting has it', () => {
    expect(defaultReporting().afterWindowMs).toBe(7 * DAY);
    for (const name of Object.keys(PRESETS) as Array<keyof typeof PRESETS>) expect(resolveProfile(PRESETS[name]).reporting.afterWindowMs, name).toBe(7 * DAY);
  });

  it('a settings object without it is filled with the default; one with it keeps it', () => {
    expect((resolveReporting(undefined) as ResolvedReporting).afterWindowMs).toBe(7 * DAY);
    expect((fillReporting({ flow: 'one_tap' }) as ResolvedReporting).afterWindowMs).toBe(7 * DAY);
    expect((fillReporting({ afterWindowMs: 2 * DAY }) as ResolvedReporting).afterWindowMs).toBe(2 * DAY);
    // fill never judges: a bad value is returned as it is, for the validator to name
    expect((fillReporting({ afterWindowMs: 'soon' }) as { afterWindowMs: unknown }).afterWindowMs).toBe('soon');
  });
});

describe('validation', () => {
  it('accepts the bounds and whole numbers between them', () => {
    for (const ok of [REPORT_AFTER_WINDOW_MIN_MS, DAY, 7 * DAY, REPORT_AFTER_WINDOW_MAX_MS, 12_345_678]) {
      expect(() => validateProfile(withReporting({ afterWindowMs: ok })), String(ok)).not.toThrow();
    }
  });

  it('refuses one below an hour, above 30 days, fractional, NaN, infinite or not a number, naming the field and never echoing the value', () => {
    for (const bad of [0, -1, REPORT_AFTER_WINDOW_MIN_MS - 1, REPORT_AFTER_WINDOW_MAX_MS + 1, 1.5, 3_600_000.5, Number.NaN, Number.POSITIVE_INFINITY, '7d', '604800000', null, true, {}, []]) {
      const err = failure({ afterWindowMs: bad });
      expect(err, String(bad)).toBeInstanceOf(ProfileError);
      expect(err.path, String(bad)).toBe('profile.reporting.afterWindowMs');
      expect(err.message).not.toContain('7d');
    }
  });

  it('the other reporting keys are still validated beside it, and an unknown key is still refused', () => {
    expect(failure({ afterWindowMs: DAY, flow: 'sideways' }).path).toBe('profile.reporting.flow');
    expect(failure({ afterWindowMs: DAY, afterWindow: DAY }).path).toMatch(/^profile\.reporting/);
  });

  it('a resolved profile carries the value it was given', () => {
    const resolved = resolveProfile({ ...base, reporting: { afterWindowMs: 3 * DAY } } as never);
    expect(resolved.reporting.afterWindowMs).toBe(3 * DAY);
    expect(resolved.reporting.reasons.length).toBeGreaterThan(0);
  });
});
