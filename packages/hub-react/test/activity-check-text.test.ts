import { describe, expect, it } from 'vitest';
import { activityCheckText, activityVerdictOf } from '../src/case/activityText.js';
import { en } from '../src/i18n.js';
import { createT } from '../src/i18n.js';
import type { ActivityCheck } from '@chatwarden/core';

// The case's "Activity check" fact, in plain words: what the game's activity record says about the report, and nothing a moderator has to decode.

const t = createT(en, 'en');
const MIN = 60_000;
const NOW = 1_800_000_000_000;

const check = (more: Partial<ActivityCheck>): ActivityCheck => ({
  verdict: 'supports',
  why: 'idle',
  idleStretches: 3,
  longestIdleMs: 250_000,
  awayMs: 0,
  playedMs: 22 * MIN,
  window: { from: NOW - 22 * MIN, to: NOW },
  ...more,
});
const text = (c: ActivityCheck, now = NOW) => activityCheckText(t, 'en', c, now);

describe('supports', () => {
  it('idle: the table waited on them N times (longest), connected the whole time', () => {
    expect(text(check({}))).toEqual({ head: 'Activity check: supports the report.', body: 'The table waited on them 3 times (longest 4m 10s); connected the whole time.' });
  });
  it('idle once says once, and with time away says so instead of "connected the whole time"', () => {
    expect(text(check({ idleStretches: 1, longestIdleMs: 90_000 })).body).toBe('The table waited on them once, for 1m 30s; connected the whole time.');
    expect(text(check({ awayMs: 200_000 })).body).toBe('The table waited on them 3 times (longest 4m 10s); disconnected for 3m 20s in total.');
    expect(text(check({ idleStretches: 1, longestIdleMs: 90_000, awayMs: 70_000 })).body).toBe('The table waited on them once, for 1m 30s; disconnected for 1m 10s in total.');
  });
  it('away: they were disconnected for X in total', () => {
    expect(text(check({ why: 'away', idleStretches: 0, longestIdleMs: 0, awayMs: 200_000 })).body).toBe('They were disconnected for 3m 20s in total.');
  });
  it('left: they left the game', () => {
    expect(text(check({ why: 'left', idleStretches: 0, longestIdleMs: 0 })).body).toBe('They left the game.');
  });
  it('timed_out: they timed out', () => {
    expect(text(check({ why: 'timed_out', idleStretches: 0, longestIdleMs: 0 })).body).toBe('They timed out of the game.');
  });
  it('a reason a newer kit adds still reads "supports the report" with nothing invented', () => {
    expect(text(check({ why: 'something_new' as never }))).toEqual({ head: 'Activity check: supports the report.', body: '' });
  });
});

describe("doesn't support", () => {
  it('names the play time and says they never kept the table waiting for long, and stayed connected', () => {
    expect(text(check({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0 }))).toEqual({
      head: "Activity check: doesn't support the report.",
      body: 'Over 22 minutes of play they never kept the table waiting for long and stayed connected.',
    });
  });
  it('says hours past two hours, and a minute for anything shorter', () => {
    expect(text(check({ verdict: 'contradicts', why: 'active', playedMs: 3 * 60 * MIN })).body).toContain('Over 3 hours of play');
    expect(text(check({ verdict: 'contradicts', why: 'active', playedMs: 90 * MIN })).body).toContain('Over 90 minutes of play');
    expect(text(check({ verdict: 'contradicts', why: 'active', playedMs: 20_000 })).body).toContain('Over 1 minute of play');
  });
  it('with a little time away it says so rather than "stayed connected"', () => {
    expect(text(check({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 20_000 })).body).toBe('Over 22 minutes of play they never kept the table waiting for long and were away only briefly (20s in total).');
  });
});

describe('still checking', () => {
  it('about a minute away (or less) says "ready in about a minute"', () => {
    for (const ms of [1, 30_000, 90_000]) expect(text(check({ verdict: 'pending', why: 'checking', settleAt: NOW + ms })), String(ms)).toEqual({ head: 'Activity check: still checking (ready in about a minute).', body: '' });
  });
  it('further away it says how long', () => {
    expect(text(check({ verdict: 'pending', why: 'checking', settleAt: NOW + 5 * MIN })).head).toBe('Activity check: still checking (ready in about 5m).');
  });
  it('with no time (or one already past) it says only that it is still checking', () => {
    expect(text(check({ verdict: 'pending', why: 'checking' })).head).toBe('Activity check: still checking.');
    expect(text(check({ verdict: 'pending', why: 'checking', settleAt: NOW - 1 })).head).toBe('Activity check: still checking.');
  });
});

describe('unclear, by why', () => {
  it.each([
    ['not_tracked', "This game doesn't record activity, so it can't confirm either way."],
    ['too_short', 'They played too briefly to judge.'],
    ['removed', 'They were removed from the game; see the game record.'],
    ['no_game', 'No game record for this report.'],
  ])('%s', (why, body) => {
    expect(text(check({ verdict: 'unclear', why: why as ActivityCheck['why'] }))).toEqual({ head: 'Activity check: unclear.', body });
  });
  it('a why the hub has no words for says nothing more than unclear', () => {
    expect(text(check({ verdict: 'unclear', why: 'brand_new' as never }))).toEqual({ head: 'Activity check: unclear.', body: '' });
  });
});

describe('activityVerdictOf', () => {
  it('reads only a check with a known verdict; anything else is none', () => {
    expect(activityVerdictOf(check({ verdict: 'supports' }))).toBe('supports');
    expect(activityVerdictOf(check({ verdict: 'contradicts', why: 'active' }))).toBe('contradicts');
    expect(activityVerdictOf(check({ verdict: 'pending', why: 'checking' }))).toBe('pending');
    expect(activityVerdictOf(check({ verdict: 'unclear', why: 'no_game' }))).toBe('unclear');
    expect(activityVerdictOf(undefined)).toBeNull();
    expect(activityVerdictOf(null)).toBeNull();
    expect(activityVerdictOf({ verdict: 'maybe' } as never)).toBeNull();
    expect(activityVerdictOf('contradicts' as never)).toBeNull();
  });
  it('a contradicts that is not "active" and complete is not trusted for a one-click: it needs why active', () => {
    expect(activityVerdictOf(check({ verdict: 'contradicts', why: 'idle' }))).toBe('unclear');
  });
});

describe('the threshold the check was made with', () => {
  const contra = (more: Partial<ActivityCheck>) => text(check({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, ...more })).body;

  it('a minute reads "a minute", whole minutes "{n} minutes", anything else in seconds', () => {
    expect(contra({ idleMs: 60_000 })).toBe('Over 22 minutes of play they never kept the table waiting a minute and stayed connected.');
    expect(contra({ idleMs: 120_000 })).toBe('Over 22 minutes of play they never kept the table waiting 2 minutes and stayed connected.');
    expect(contra({ idleMs: 30_000 })).toBe('Over 22 minutes of play they never kept the table waiting 30 seconds and stayed connected.');
    expect(contra({ idleMs: 90_000 })).toBe('Over 22 minutes of play they never kept the table waiting 90 seconds and stayed connected.');
    expect(contra({ idleMs: 600_000 })).toBe('Over 22 minutes of play they never kept the table waiting 10 minutes and stayed connected.');
  });

  it('with time away it still names the threshold', () => {
    expect(contra({ idleMs: 60_000, awayMs: 20_000 })).toBe('Over 22 minutes of play they never kept the table waiting a minute and were away only briefly (20s in total).');
  });

  it('a check made before the threshold was kept (or one that is not a number) falls back to the wording with no number', () => {
    expect(contra({})).toContain('never kept the table waiting for long');
    for (const idleMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '60000' as never]) expect(contra({ idleMs }), String(idleMs)).toContain('never kept the table waiting for long');
  });

  it('a supports check by waiting says the waits were over the threshold', () => {
    expect(text(check({ idleMs: 60_000 })).body).toBe('The table waited on them 3 times for over a minute (longest 4m 10s); connected the whole time.');
    expect(text(check({ idleMs: 60_000, idleStretches: 1, longestIdleMs: 90_000 })).body).toBe('The table waited on them once for over a minute (1m 30s); connected the whole time.');
    expect(text(check({ idleMs: 30_000, awayMs: 200_000 })).body).toBe('The table waited on them 3 times for over 30 seconds (longest 4m 10s); disconnected for 3m 20s in total.');
  });
});
