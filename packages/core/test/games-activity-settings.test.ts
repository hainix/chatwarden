import { describe, expect, it } from 'vitest';
import { GAME_IDLE_MS_DEFAULT, GAME_MIN_CHECK_MS_DEFAULT, resolveGames } from '../src/games.js';
import { ProfileError } from '../src/profileError.js';
import { resolveProfile } from '../src/profile.js';

// Game activity settings (0.4.0 task 4): `games.idleMs` (how long the table waiting on a seat counts as idle) and `games.minCheckMs` (how much play an activity check needs before it may say a report is
// not supported). Both code only, validated like the other `games` fields: the error names the field, never the value.

const throwsAt = (fn: () => unknown, path: string): void => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ProfileError);
    expect((err as ProfileError).path).toBe(path);
    return;
  }
  throw new Error(`expected a ProfileError at ${path}`);
};

describe('defaults', () => {
  it('idleMs is 60 s and minCheckMs is 5 minutes', () => {
    expect(GAME_IDLE_MS_DEFAULT).toBe(60_000);
    expect(GAME_MIN_CHECK_MS_DEFAULT).toBe(300_000);
    const g = resolveGames(undefined);
    expect(g.idleMs).toBe(60_000);
    expect(g.minCheckMs).toBe(300_000);
  });

  it('an empty section and a section with only other fields get the defaults', () => {
    expect(resolveGames({}).idleMs).toBe(60_000);
    expect(resolveGames({ minPeople: 3 }).minCheckMs).toBe(300_000);
  });

  it('a profile with no games section carries both', () => {
    const p = resolveProfile('standard');
    expect(p.games.idleMs).toBe(60_000);
    expect(p.games.minCheckMs).toBe(300_000);
  });

  it('resolving a resolved section gives the same value', () => {
    const once = resolveGames({ idleMs: 30_000, minCheckMs: 120_000 });
    expect(resolveGames(once as never)).toEqual(once);
    expect(once.idleMs).toBe(30_000);
    expect(once.minCheckMs).toBe(120_000);
  });
});

describe('idleMs', () => {
  it.each([10_000, 10_001, 60_000, 600_000])('accepts %i', (n) => expect(resolveGames({ idleMs: n }).idleMs).toBe(n));
  it.each([9_999, 600_001, 0, -1, 1.5, Number.NaN, Infinity, '60000', null, true, [60_000]])('refuses %j', (v) => throwsAt(() => resolveGames({ idleMs: v as never }), 'games.idleMs'));
});

describe('minCheckMs', () => {
  it.each([60_000, 60_001, 300_000, 3_600_000])('accepts %i', (n) => expect(resolveGames({ minCheckMs: n }).minCheckMs).toBe(n));
  it.each([59_999, 3_600_001, 0, -1, 1.5, Number.NaN, Infinity, '300000', null, true, [300_000]])('refuses %j', (v) => throwsAt(() => resolveGames({ minCheckMs: v as never }), 'games.minCheckMs'));
});

describe('through the profile', () => {
  it('a bad value is named with the profile path', () => {
    throwsAt(() => resolveProfile('standard', { games: { idleMs: 5 } }), 'profile.games.idleMs');
    throwsAt(() => resolveProfile('standard', { games: { minCheckMs: 5 } }), 'profile.games.minCheckMs');
  });

  it('the resolved section is frozen', () => {
    const g = resolveGames({ idleMs: 20_000 });
    expect(Object.isFrozen(g)).toBe(true);
  });
});

describe('settleMs (fix round 1)', () => {
  it('defaults to idleMs plus 30 s, so a custom idleMs moves it', () => {
    expect(resolveGames(undefined).settleMs).toBe(90_000);
    expect(resolveGames({ idleMs: 20_000 }).settleMs).toBe(50_000);
    expect(resolveGames({ idleMs: 600_000 }).settleMs).toBe(630_000);
  });

  it.each([10_000, 10_001, 90_000, 900_000])('accepts %i', (n) => expect(resolveGames({ settleMs: n }).settleMs).toBe(n));
  it.each([9_999, 900_001, 0, -1, 1.5, Number.NaN, Infinity, '90000', null, true])('refuses %j', (v) => throwsAt(() => resolveGames({ settleMs: v as never }), 'games.settleMs'));

  it('an explicit value is kept whatever idleMs is, and resolving again gives the same', () => {
    const once = resolveGames({ idleMs: 30_000, settleMs: 15_000 });
    expect(once.settleMs).toBe(15_000);
    expect(resolveGames(once as never)).toEqual(once);
    expect(resolveGames(resolveGames({ idleMs: 20_000 }) as never).settleMs).toBe(50_000);
  });

  it('is named with the profile path', () => {
    throwsAt(() => resolveProfile('standard', { games: { settleMs: 5 } }), 'profile.games.settleMs');
  });
});
