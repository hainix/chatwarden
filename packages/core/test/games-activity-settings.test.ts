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

describe('supportIdleMs', () => {
  it('is 3 minutes by default, and never less than idleMs', () => {
    expect(resolveGames(undefined).supportIdleMs).toBe(180_000);
    expect(resolveGames({ idleMs: 30_000 }).supportIdleMs).toBe(180_000);
    expect(resolveGames({ idleMs: 600_000 }).supportIdleMs).toBe(600_000);
  });
  it.each([60_000, 180_000, 3_600_000])('accepts %i', (n) => expect(resolveGames({ supportIdleMs: n }).supportIdleMs).toBe(n));
  it.each([0, -1, 59_999, 3_600_001, 1.5, Number.NaN, '180000', null, true])('refuses %j (the default idleMs is 60 s)', (v) => throwsAt(() => resolveGames({ supportIdleMs: v as never }), 'games.supportIdleMs'));
  it('may be shorter than the default idleMs when idleMs is', () => {
    expect(resolveGames({ idleMs: 10_000, supportIdleMs: 10_000 }).supportIdleMs).toBe(10_000);
  });
});

describe('an override moves the numbers that follow from it', () => {
  it.each([
    [{ idleMs: 120_000 }, { idleMs: 120_000, supportIdleMs: 180_000, settleMs: 210_000 }],
    [{ idleMs: 600_000 }, { idleMs: 600_000, supportIdleMs: 600_000, settleMs: 630_000 }],
    [{ supportIdleMs: 60_000 }, { idleMs: 60_000, supportIdleMs: 60_000, settleMs: 90_000 }],
    [{ minPeople: 3 }, { idleMs: 60_000, supportIdleMs: 180_000, settleMs: 210_000 }],
    [{ settleMs: 100_000 }, { supportIdleMs: 180_000, settleMs: 100_000 }],
  ])('over a preset: %j', (games, want) => expect(resolveProfile('relaxed', { games }).games).toMatchObject(want));

  it('over a profile of your own, a number you set yourself stays', () => {
    const mine = resolveProfile('standard', { games: { settleMs: 400_000 } });
    expect(resolveProfile(mine, { games: { supportIdleMs: 300_000 } }).games).toMatchObject({ supportIdleMs: 300_000, settleMs: 400_000 });
    const derived = resolveProfile('standard', { games: { idleMs: 90_000 } });
    expect(resolveProfile(derived, { games: { supportIdleMs: 300_000 } }).games).toMatchObject({ idleMs: 90_000, supportIdleMs: 300_000, settleMs: 330_000 });
  });

  it('does not change the profile it starts from', () => {
    const mine = resolveProfile('standard');
    resolveProfile(mine, { games: { idleMs: 600_000 } });
    expect(mine.games.settleMs).toBe(210_000);
  });
});

describe('settleMs (fix round 1)', () => {
  it('defaults to supportIdleMs plus 30 s, so a wait still running at the filing can reach it', () => {
    expect(resolveGames(undefined).settleMs).toBe(210_000);
    expect(resolveGames({ idleMs: 20_000 }).settleMs).toBe(210_000);
    expect(resolveGames({ idleMs: 20_000, supportIdleMs: 20_000 }).settleMs).toBe(50_000);
    expect(resolveGames({ idleMs: 600_000 }).settleMs).toBe(630_000);
  });

  it.each([60_000, 60_001, 90_000, 900_000])('accepts %i (idleMs is the default 60 s)', (n) => expect(resolveGames({ settleMs: n }).settleMs).toBe(n));
  it.each([9_999, 900_001, 0, -1, 1.5, Number.NaN, Infinity, '90000', null, true])('refuses %j', (v) => throwsAt(() => resolveGames({ settleMs: v as never }), 'games.settleMs'));

  // Final review F3: a check settles after at least as long as a wait needs to count as idle, or a wait still running would clear the player.
  it.each([10_000, 10_001, 59_999])('refuses %i: less than the default idleMs of 60 s', (n) => throwsAt(() => resolveGames({ settleMs: n }), 'games.settleMs'));
  it('settleMs equal to idleMs is accepted, one less is refused (a custom idleMs moves the line)', () => {
    expect(resolveGames({ idleMs: 30_000, settleMs: 30_000 }).settleMs).toBe(30_000);
    throwsAt(() => resolveGames({ idleMs: 30_000, settleMs: 29_999 }), 'games.settleMs');
    expect(resolveGames({ idleMs: 10_000, settleMs: 10_000 }).settleMs).toBe(10_000);
    expect(resolveGames({ idleMs: 600_000, settleMs: 600_000 }).settleMs).toBe(600_000);
    throwsAt(() => resolveGames({ idleMs: 600_000, settleMs: 599_999 }), 'games.settleMs');
    expect(resolveGames({ idleMs: 600_000, settleMs: 900_000 }).settleMs).toBe(900_000);
  });
  it('a small settleMs is fine under a small idleMs, and refused with the profile path in a profile', () => {
    expect(resolveGames({ idleMs: 10_000, settleMs: 10_000 }).idleMs).toBe(10_000);
    throwsAt(() => resolveProfile('standard', { games: { settleMs: 20_000 } }), 'profile.games.settleMs');
    throwsAt(() => resolveProfile('standard', { games: { idleMs: 120_000, settleMs: 100_000 } }), 'profile.games.settleMs');
  });
  it('the message names the field and echoes no value', () => {
    try {
      resolveGames({ idleMs: 30_000, settleMs: 12_345 });
    } catch (err) {
      expect((err as Error).message).toContain('games.settleMs');
      expect((err as Error).message).not.toContain('12345');
      expect((err as Error).message).not.toContain('12_345');
      return;
    }
    throw new Error('expected a ProfileError');
  });

  it('an explicit value is kept, and resolving again gives the same', () => {
    const once = resolveGames({ idleMs: 30_000, settleMs: 45_000 });
    expect(once.settleMs).toBe(45_000);
    expect(resolveGames(once as never)).toEqual(once);
    expect(resolveGames(resolveGames({ idleMs: 20_000 }) as never).settleMs).toBe(210_000);
    expect(resolveGames(resolveGames({ idleMs: 600_000 }) as never).settleMs).toBe(630_000);
  });

  it('is named with the profile path', () => {
    throwsAt(() => resolveProfile('standard', { games: { settleMs: 5 } }), 'profile.games.settleMs');
  });
});

describe('the defaults are exported from the package root (final review minor 10)', () => {
  it('GAME_IDLE_MS_DEFAULT, GAME_MIN_CHECK_MS_DEFAULT and GAME_SETTLE_EXTRA_MS are the numbers resolveGames fills in', async () => {
    const root = await import('../src/index.js');
    expect(root.GAME_IDLE_MS_DEFAULT).toBe(60_000);
    expect(root.GAME_MIN_CHECK_MS_DEFAULT).toBe(300_000);
    expect(root.GAME_SETTLE_EXTRA_MS).toBe(30_000);
    const g = resolveGames(undefined);
    expect(g.idleMs).toBe(root.GAME_IDLE_MS_DEFAULT);
    expect(g.minCheckMs).toBe(root.GAME_MIN_CHECK_MS_DEFAULT);
    expect(g.supportIdleMs).toBe(root.GAME_SUPPORT_IDLE_MS_DEFAULT);
    expect(g.settleMs).toBe(root.GAME_SUPPORT_IDLE_MS_DEFAULT + root.GAME_SETTLE_EXTRA_MS);
  });

  it('the older game constants are still exported alongside', async () => {
    const root = await import('../src/index.js');
    for (const k of ['GAME_BLIP_MS_DEFAULT', 'GAME_EVENTS_MAX', 'GAME_KINDS_MAX', 'GAME_MIN_PEOPLE_DEFAULT', 'GAME_REASONS_MAX', 'GAME_SEATS_MAX']) expect(typeof (root as Record<string, unknown>)[k]).toBe('number');
  });
});
