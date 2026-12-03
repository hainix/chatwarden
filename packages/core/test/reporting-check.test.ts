import { describe, expect, it } from 'vitest';
import {
  checkOfReason,
  DEFAULT_REPORT_REASONS,
  defaultReporting,
  fillReporting,
  isReportCheck,
  playerReporting,
  REPORT_CHECKS,
  resolveReporting,
} from '../src/reporting.js';
import type { ReportReason, ReportReasonInput, ResolvedReporting } from '../src/reporting.js';
import { applyPolicyLayer, defineProfile, PRESETS, ProfileError, resolveProfile } from '../src/profile.js';
import type { ModerationProfile, PolicyLayer } from '../src/profile.js';
import { gworld } from './gamesWorld.js';

// `reporting.reasons[].check` (0.4.0 task 4): a reason can ask for a check of the report against the game's record. Only `'activity'` exists. The built-in `afk` reason has it by default; a reason
// of your own can ask for it; `null` says "none" on purpose. A staff-side field like `evidence`: validated, in the policy layer, never read by a player. Synthetic names only.

function failure(fn: () => unknown): ProfileError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProfileError);
    return e as ProfileError;
  }
  throw new Error('expected a ProfileError, nothing was thrown');
}
const base = (): ReportReasonInput[] => defaultReporting().reasons.map((r) => ({ ...r }));
const withReasons = (reasons: unknown[]): ModerationProfile => ({ ...PRESETS.standard, reporting: { reasons } }) as unknown as ModerationProfile;
const custom = (over: Record<string, unknown>): ReportReasonInput[] => [...base(), { id: 'rage_quit', label: 'Rage quit', ...over } as ReportReasonInput];

describe('the vocabulary', () => {
  it('has one check: activity', () => {
    expect(REPORT_CHECKS).toEqual(['activity']);
    expect(isReportCheck('activity')).toBe(true);
  });

  it.each(['Activity', 'idle', '', ' activity', 'chat', null, undefined, 5, true, {}, ['activity']])('%j is not a check', (v) => {
    expect(isReportCheck(v)).toBe(false);
  });
});

describe('the defaults', () => {
  it('the built-in afk reason asks for the activity check', () => {
    expect(DEFAULT_REPORT_REASONS.find((r) => r.id === 'afk')?.check).toBe('activity');
    expect(defaultReporting().reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
    expect(resolveReporting(undefined).reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
  });

  it('no other built-in reason has one', () => {
    for (const r of DEFAULT_REPORT_REASONS) if (r.id !== 'afk') expect(r.check, r.id).toBeUndefined();
  });

  it('every preset and a profile with no reporting resolve afk with it', () => {
    for (const name of Object.keys(PRESETS) as Array<keyof typeof PRESETS>) {
      expect(resolveProfile(PRESETS[name]).reporting.reasons.find((r) => r.id === 'afk')?.check, name).toBe('activity');
    }
    expect(defineProfile(PRESETS.standard).reporting.reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
  });

  it('the defaults stay frozen', () => {
    expect(Object.isFrozen(DEFAULT_REPORT_REASONS.find((r) => r.id === 'afk'))).toBe(true);
  });
});

describe('checkOfReason', () => {
  const reasons = (): ReportReason[] => defaultReporting().reasons;
  it('reads the reason\'s check, an old alias included', () => {
    expect(checkOfReason(reasons(), 'afk')).toBe('activity');
  });

  it('is undefined for none: another reason, other, an unknown id, no reason, an explicit null', () => {
    const list = reasons();
    expect(checkOfReason(list, 'harassment')).toBeUndefined();
    expect(checkOfReason(list, 'other')).toBeUndefined();
    expect(checkOfReason(list, 'nope')).toBeUndefined();
    expect(checkOfReason(list, null)).toBeUndefined();
    const off = list.map((r) => (r.id === 'afk' ? { ...r, check: null } : r)) as ReportReason[];
    expect(checkOfReason(off, 'afk')).toBeUndefined();
  });

  it('a value that is not a known check reads as none', () => {
    const list = reasons().map((r) => (r.id === 'afk' ? { ...r, check: 'idle' } : r)) as unknown as ReportReason[];
    expect(checkOfReason(list, 'afk')).toBeUndefined();
  });

  it('does not resolve ids from the prototype', () => {
    expect(checkOfReason(reasons(), 'constructor')).toBeUndefined();
    expect(checkOfReason(reasons(), '__proto__')).toBeUndefined();
  });
});

describe('fillReporting', () => {
  it('a stored list that names afk without a check gets the built-in\'s (a list from before 0.4.0)', () => {
    const filled = fillReporting({ reasons: [{ id: 'afk', label: 'AFK' }, { id: 'other', label: 'Other' }] }) as ResolvedReporting;
    expect(filled.reasons[0]!.check).toBe('activity');
    expect(filled.reasons[1]!.check).toBeUndefined();
  });

  it('an explicit null stays: the owner turned it off', () => {
    const filled = fillReporting({ reasons: [{ id: 'afk', label: 'AFK', check: null }] }) as ResolvedReporting;
    expect(filled.reasons[0]!.check).toBeNull();
  });

  it('a reason of your own gets none, and one with a check keeps it', () => {
    const filled = fillReporting({ reasons: [{ id: 'rage_quit', label: 'Rage quit' }, { id: 'quitter', label: 'Quitter', check: 'activity' }] }) as ResolvedReporting;
    expect(filled.reasons[0]!.check).toBeUndefined();
    expect(filled.reasons[1]!.check).toBe('activity');
  });

  it('a value of the wrong shape is left for the validator to name', () => {
    const filled = fillReporting({ reasons: [{ id: 'afk', label: 'AFK', check: 5 }] }) as { reasons: Array<{ check: unknown }> };
    expect(filled.reasons[0]!.check).toBe(5);
  });

  it('does not change what it is given', () => {
    const input = { reasons: [{ id: 'afk', label: 'AFK' }] };
    fillReporting(input);
    expect(input.reasons[0]).toEqual({ id: 'afk', label: 'AFK' });
  });
});

describe('the profile', () => {
  it('a custom reason may ask for the check, and keeps it through resolving', () => {
    const p = defineProfile(withReasons(custom({ check: 'activity' })));
    expect(p.reporting.reasons.find((r) => r.id === 'rage_quit')?.check).toBe('activity');
    expect(defineProfile(p).reporting.reasons.find((r) => r.id === 'rage_quit')?.check).toBe('activity');
  });

  it('null is accepted, on a custom reason and on afk', () => {
    expect(defineProfile(withReasons(custom({ check: null }))).reporting.reasons.find((r) => r.id === 'rage_quit')?.check).toBeNull();
    const list = base().map((r) => (r.id === 'afk' ? { ...r, check: null } : r));
    expect(defineProfile(withReasons(list)).reporting.reasons.find((r) => r.id === 'afk')?.check).toBeNull();
  });

  it('a reason that leaves it out has none', () => {
    expect(defineProfile(withReasons(custom({}))).reporting.reasons.find((r) => r.id === 'rage_quit')?.check).toBeUndefined();
  });

  it.each([
    ['an unknown check', 'idle'],
    ['a capital', 'Activity'],
    ['empty', ''],
    ['a number', 1],
    ['true', true],
    ['a list', ['activity']],
    ['an object', { kind: 'activity' }],
  ])('%s is refused with the path, never echoing the value', (_name, value) => {
    const list = custom({ check: value });
    const err = failure(() => defineProfile(withReasons(list)));
    expect(err.path).toBe(`profile.reporting.reasons[${list.length - 1}].check`);
    if (typeof value === 'string' && value !== '') expect(err.message).not.toContain(value);
  });
});

describe('the policy layer', () => {
  it('a layer sets it on a reason, and turns it off', () => {
    const on = applyPolicyLayer(PRESETS.standard, { reporting: { reasons: custom({ check: 'activity' }) } } as unknown as PolicyLayer);
    expect(on.reporting.reasons.find((r) => r.id === 'rage_quit')?.check).toBe('activity');
    const list = base().map((r) => (r.id === 'afk' ? { ...r, check: null } : r));
    const off = applyPolicyLayer(PRESETS.standard, { reporting: { reasons: list } } as unknown as PolicyLayer);
    expect(off.reporting.reasons.find((r) => r.id === 'afk')?.check).toBeNull();
  });

  it('a layer list that names afk without a check gets the built-in\'s', () => {
    const list = base().map((r) => {
      const copy: Record<string, unknown> = { ...r };
      delete copy['check'];
      return copy;
    });
    const merged = applyPolicyLayer(PRESETS.standard, { reporting: { reasons: list } } as unknown as PolicyLayer);
    expect(merged.reporting.reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
  });

  it('a bad one is refused with the layer path', () => {
    const list = custom({ check: 'idle' });
    expect(failure(() => applyPolicyLayer(PRESETS.standard, { reporting: { reasons: list } } as unknown as PolicyLayer)).path).toBe(`layer.reporting.reasons[${list.length - 1}].check`);
  });

  it('a running kit takes the reason an owner sets through the overrides', async () => {
    const w = await gworld({ overrides: { reporting: { reasons: custom({ check: 'activity' }) } } } as never);
    expect(w.cw.profile.reporting.reasons.find((r) => r.id === 'rage_quit')?.check).toBe('activity');
    expect(w.cw.profile.reporting.reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
  });
});

describe('a player reads that a reason is checked, and nothing else of the check', () => {
  it("the player's view carries check: 'activity' on a reason that has it (the built-in afk), and no key at all on the others", () => {
    const view = playerReporting(defaultReporting(), undefined, { games: true });
    const afk = view.reasons.find((r) => r.id === 'afk');
    expect(afk?.check).toBe('activity');
    for (const r of view.reasons.filter((x) => x.id !== 'afk')) expect(Object.keys(r)).not.toContain('check');
  });

  it('a reason of your own that asks for the check carries it, and one turned off (null) does not', () => {
    const base = defaultReporting();
    const reasons = base.reasons.map((r) => (r.id === 'afk' ? { ...r, check: null } : r.id === 'griefing' ? { ...r, check: 'activity' as const } : r));
    const view = playerReporting({ ...base, reasons }, undefined, { games: true });
    expect(view.reasons.find((r) => r.id === 'afk')).not.toHaveProperty('check');
    expect(view.reasons.find((r) => r.id === 'griefing')?.check).toBe('activity');
  });

  it('a value that is not a known check never reaches a player', () => {
    const base = defaultReporting();
    const reasons = base.reasons.map((r) => (r.id === 'afk' ? ({ ...r, check: 'secret-check' } as never) : r));
    const view = playerReporting({ ...base, reasons }, undefined, { games: true });
    expect(view.reasons.find((r) => r.id === 'afk')).not.toHaveProperty('check');
    expect(JSON.stringify(view)).not.toContain('secret-check');
  });

  it('the staff side stays off the wire: no rule mapping, no evidence kind, no urgent flag', () => {
    const view = playerReporting(defaultReporting(), undefined, { games: true });
    for (const r of view.reasons) for (const k of ['rules', 'evidence', 'urgent', 'enabled']) expect(Object.keys(r), k).not.toContain(k);
  });
});

// Final review U4: a host that records no games has nothing to check a report against. Telling its players "we'll check the game's activity record" would be false, so `check` reaches a player only when the kit
// has recorded games (`cw.games.recorded()`), the same condition as `GET /me` `features.games`.
describe('a player is told of the check only where games are recorded', () => {
  it.each([[undefined], [{}], [{ games: false }]])('without games (%j) no reason carries a check, not even afk', (opts) => {
    const view = playerReporting(defaultReporting(), undefined, opts as never);
    for (const r of view.reasons) expect(Object.keys(r), r.id).not.toContain('check');
    expect(JSON.stringify(view)).not.toContain('activity');
  });

  it('with games the afk reason carries it, and the other fields are the same either way', () => {
    const base = defaultReporting();
    const withGames = playerReporting(base, undefined, { games: true });
    const without = playerReporting(base);
    expect(withGames.reasons.find((r) => r.id === 'afk')?.check).toBe('activity');
    expect(withGames.reasons.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'check')))).toEqual(without.reasons);
    expect(withGames.flow).toBe(without.flow);
    expect(withGames.thanks).toBe(without.thanks);
  });

  it('a reason of your own with the check is held back the same way', () => {
    const base = defaultReporting();
    const reasons = base.reasons.map((r) => (r.id === 'griefing' ? { ...r, check: 'activity' as const } : r));
    expect(playerReporting({ ...base, reasons }).reasons.find((r) => r.id === 'griefing')).not.toHaveProperty('check');
    expect(playerReporting({ ...base, reasons }, undefined, { games: true }).reasons.find((r) => r.id === 'griefing')?.check).toBe('activity');
  });

  it('only a literal true counts', () => {
    for (const games of [1, 'true', {}, null]) expect(playerReporting(defaultReporting(), undefined, { games } as never).reasons.find((r) => r.id === 'afk')).not.toHaveProperty('check');
  });
});

describe('cw.games.recorded(): has the kit recorded a game', () => {
  const SEC = 1000;
  const MIN = 60 * SEC;
  async function kit() {
    return gworld({ onReport: () => undefined } as never);
  }

  it('false with no game, true once one exists, and the answer is kept for five minutes', async () => {
    const w = await kit();
    expect(w.cw.games.recorded()).toBe(false);
    const g = w.game(2);
    expect(g.id).toBeTruthy();
    expect(w.cw.games.recorded()).toBe(false);
    w.clock.t += 5 * MIN - 1;
    expect(w.cw.games.recorded()).toBe(false);
    w.clock.t += 1;
    expect(w.cw.games.recorded()).toBe(true);
  });

  it('a true answer is kept as well, and a game that was purged is noticed at the next look', async () => {
    const w = await kit();
    w.game(2);
    w.clock.t += 5 * MIN;
    expect(w.cw.games.recorded()).toBe(true);
    (w.store as unknown as { purgeGames: (n: number) => number }).purgeGames(Number.MAX_SAFE_INTEGER);
    w.clock.t += 5 * MIN - 1;
    expect(w.cw.games.recorded()).toBe(true);
    w.clock.t += 1;
    expect(w.cw.games.recorded()).toBe(false);
  });

  it('reads one game only', async () => {
    const w = await kit();
    w.game(2);
    const store = w.store as unknown as { listGames: (q: { limit?: number }) => unknown[] };
    const orig = store.listGames.bind(store);
    const seen: Array<{ limit?: number }> = [];
    store.listGames = (q) => (seen.push(q), orig(q));
    w.cw.games.recorded();
    w.cw.games.recorded();
    expect(seen).toEqual([{ limit: 1 }]);
  });

  it('a store failure reads false, is not kept, and is logged by event only', async () => {
    const w = await kit();
    w.game(2);
    const store = w.store as unknown as { listGames: (q: unknown) => unknown[] };
    const orig = store.listGames.bind(store);
    store.listGames = () => {
      throw new Error('disk gone');
    };
    w.logged.length = 0;
    expect(w.cw.games.recorded()).toBe(false);
    // by event and error class only: never the message
    expect(w.logged.filter(([e]) => e === 'chatwarden.games_recorded_failed')).toEqual([['chatwarden.games_recorded_failed', { error: 'Error' }]]);
    store.listGames = orig;
    expect(w.cw.games.recorded()).toBe(true);
  });

  it('a store that cannot keep games reads false without saying so (a chat-only kit has no complaint to make)', async () => {
    const { MemoryStore } = await import('@chatwarden/store-memory');
    const store = new MemoryStore();
    for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) Object.defineProperty(store, m, { value: undefined, configurable: true });
    const w = await gworld({} as never, store as never);
    w.logged.length = 0;
    expect(w.cw.games.recorded()).toBe(false);
    expect(w.logged.filter(([e]) => e === 'chatwarden.games_store_unsupported')).toEqual([]);
  });

  it("the policy preview's player reporting follows it: no check hint until a game is recorded", async () => {
    const w = await kit();
    const checkOf = (): unknown => {
      const res = w.cw.policy.preview({});
      if (!res.ok) throw new Error('preview refused');
      return res.reporting.reasons.find((r) => r.id === 'afk')?.check;
    };
    expect(checkOf()).toBeUndefined();
    w.game(2);
    w.clock.t += 5 * MIN;
    expect(checkOf()).toBe('activity');
  });
});
