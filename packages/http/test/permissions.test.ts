import { describe, expect, it } from 'vitest';
import { PERMISSION_KEYS, PERMISSIONS, resolvePermissions, roleAtLeast, ROLES } from '@chatwarden/http';
import type { PermissionKey, Role } from '@chatwarden/http';

describe('roleAtLeast', () => {
  it('orders owner >= senior >= moderator', () => {
    expect(roleAtLeast('owner', 'owner')).toBe(true);
    expect(roleAtLeast('owner', 'senior')).toBe(true);
    expect(roleAtLeast('owner', 'moderator')).toBe(true);
    expect(roleAtLeast('senior', 'owner')).toBe(false);
    expect(roleAtLeast('senior', 'senior')).toBe(true);
    expect(roleAtLeast('senior', 'moderator')).toBe(true);
    expect(roleAtLeast('moderator', 'owner')).toBe(false);
    expect(roleAtLeast('moderator', 'senior')).toBe(false);
    expect(roleAtLeast('moderator', 'moderator')).toBe(true);
  });

  it('fails closed on a value that is not a role', () => {
    expect(roleAtLeast('admin' as Role, 'moderator')).toBe(false);
    expect(roleAtLeast('owner', 'admin' as Role)).toBe(false);
    expect(roleAtLeast(undefined as unknown as Role, 'moderator')).toBe(false);
    expect(roleAtLeast('toString' as Role, 'moderator')).toBe(false);
  });

  it('re-exports the core role list in order', () => {
    expect([...ROLES]).toEqual(['moderator', 'senior', 'owner']);
  });
});

describe('PERMISSIONS defaults', () => {
  it('has exactly the specified minimum roles', () => {
    expect({ ...PERMISSIONS }).toEqual({
      'reports.read': 'moderator',
      'reports.decide': 'moderator',
      'sanctions.apply': 'moderator',
      'sanctions.apply.ban_permanent': 'senior',
      'sanctions.revoke': 'moderator',
      'history.read': 'moderator',
      'blocked.read': 'moderator',
      'gaps.read': 'moderator',
      'gaps.close': 'owner',
      'terms.read': 'moderator',
      'terms.write': 'moderator',
      'policy.read': 'moderator',
      'policy.write': 'owner',
      'audit.read': 'senior',
      'claims.override': 'senior',
      'reports.decide.bulk': 'moderator',
      'reasons.read': 'moderator',
      'reasons.write': 'senior',
      settings: 'owner',
      'appeals.read': 'moderator',
      'appeals.decide': 'senior',
      'ai.review': 'moderator',
      'ai.pause': 'senior',
      'automation.write': 'senior',
      'filters.read': 'moderator',
      'legal.hold': 'senior',
      'reports.urgent': 'moderator',
      'reports.handoff': 'moderator',
      'reports.comment': 'moderator',
      'reports.escalate': 'moderator',
      'insights.read': 'moderator',
      'rooms.read': 'moderator',
      'rooms.manage': 'moderator',
      'games.view': 'moderator',
    });
  });

  // AI levels 3 and 4 (0.1.13): the three keys are added once, together, appended last. `ai.review` and `ai.pause` are unused until the acting releases;
  // they are in the lock now so the permission lock changes once. They are lowerable like every other key (the owner-fixed ones are not keys at all).
  it('ai.review defaults to moderator, ai.pause and automation.write to senior, appended last in that order', () => {
    expect(PERMISSIONS['ai.review']).toBe('moderator');
    expect(PERMISSIONS['ai.pause']).toBe('senior');
    expect(PERMISSIONS['automation.write']).toBe('senior');
    // Later releases append after these (0.2.0: filters.read), so the three are pinned by position from the one before them.
    const at = PERMISSION_KEYS.indexOf('ai.review');
    expect(PERMISSION_KEYS.slice(at, at + 3)).toEqual(['ai.review', 'ai.pause', 'automation.write']);
    expect(PERMISSION_KEYS[at - 1]).toBe('appeals.decide');
    expect(roleAtLeast('moderator', PERMISSIONS['automation.write'])).toBe(false);
    expect(roleAtLeast('senior', PERMISSIONS['automation.write'])).toBe(true);
    expect(roleAtLeast('moderator', PERMISSIONS['ai.review'])).toBe(true);
    expect(roleAtLeast('moderator', PERMISSIONS['ai.pause'])).toBe(false);
  });

  it('the permissions option lowers or raises each of the three, and refuses a bad role or a near-miss key', () => {
    expect(resolvePermissions({ 'automation.write': 'moderator' })['automation.write']).toBe('moderator');
    expect(resolvePermissions({ 'ai.pause': 'moderator' })['ai.pause']).toBe('moderator');
    expect(resolvePermissions({ 'ai.review': 'owner' })['ai.review']).toBe('owner');
    expect(resolvePermissions({ 'ai.review': 'owner' })['automation.write']).toBe('senior');
    expect(() => resolvePermissions({ 'automation.writes': 'owner' } as never)).toThrow(/"automation\.writes"/);
    expect(() => resolvePermissions({ 'ai.act': 'owner' } as never)).toThrow(/"ai\.act"/);
    expect(() => resolvePermissions({ 'automation.write': 'admin' as Role })).toThrow(/automation\.write/);
    // the ceilings are not permissions: nothing named for them can be set
    for (const key of ['ai.start', 'ai.shadow', 'ai.acting', 'ai.undo_all']) expect(() => resolvePermissions({ [key]: 'moderator' } as never), key).toThrow(RangeError);
  });

  it('appeals.read defaults to moderator and appeals.decide to senior', () => {
    expect(PERMISSIONS['appeals.read']).toBe('moderator');
    expect(PERMISSIONS['appeals.decide']).toBe('senior');
    expect(roleAtLeast('moderator', PERMISSIONS['appeals.read'])).toBe(true);
    expect(roleAtLeast('moderator', PERMISSIONS['appeals.decide'])).toBe(false);
    expect(roleAtLeast('senior', PERMISSIONS['appeals.decide'])).toBe(true);
    expect(PERMISSION_KEYS.slice(PERMISSION_KEYS.indexOf('appeals.read'), PERMISSION_KEYS.indexOf('appeals.read') + 2)).toEqual(['appeals.read', 'appeals.decide']);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(PERMISSIONS)).toBe(true);
  });
});

describe('resolvePermissions', () => {
  it('returns the defaults with no overrides', () => {
    expect(resolvePermissions()).toEqual({ ...PERMISSIONS });
    expect(resolvePermissions({})).toEqual({ ...PERMISSIONS });
  });

  it('the permissions option lowers either appeals key, or raises it, and an unknown key is still refused', () => {
    const lowered = resolvePermissions({ 'appeals.decide': 'moderator' });
    expect(lowered['appeals.decide']).toBe('moderator');
    expect(lowered['appeals.read']).toBe('moderator');
    expect(resolvePermissions({ 'appeals.read': 'owner' })['appeals.read']).toBe('owner');
    expect(PERMISSIONS['appeals.decide']).toBe('senior');
    expect(() => resolvePermissions({ 'appeals.decided': 'owner' } as never)).toThrow(/"appeals\.decided"/);
    expect(() => resolvePermissions({ 'appeals.decide': 'admin' as Role })).toThrow(RangeError);
    expect(() => resolvePermissions({ 'appeals.decide': 'nope-value' as Role })).toThrow(/appeals\.decide/);
  });

  it('applies an override and leaves the rest', () => {
    const p = resolvePermissions({ 'terms.write': 'senior', 'audit.read': 'owner' });
    expect(p['terms.write']).toBe('senior');
    expect(p['audit.read']).toBe('owner');
    expect(p['reports.read']).toBe('moderator');
  });

  it('does not mutate the defaults or the input', () => {
    const input = { settings: 'senior' } as const;
    const p = resolvePermissions(input);
    expect(PERMISSIONS.settings).toBe('owner');
    expect(input).toEqual({ settings: 'senior' });
    expect(p).not.toBe(PERMISSIONS);
  });

  it('returns a frozen result', () => {
    expect(Object.isFrozen(resolvePermissions({ settings: 'senior' }))).toBe(true);
  });

  it('ignores an undefined override value', () => {
    expect(resolvePermissions({ settings: undefined }).settings).toBe('owner');
  });

  it('rejects a value that is not a role', () => {
    expect(() => resolvePermissions({ settings: 'admin' as Role })).toThrow(RangeError);
    expect(() => resolvePermissions({ settings: '' as Role })).toThrow(RangeError);
    expect(() => resolvePermissions({ settings: 3 as unknown as Role })).toThrow(RangeError);
    expect(() => resolvePermissions({ settings: null as unknown as Role })).toThrow(RangeError);
    expect(() => resolvePermissions({ settings: 'toString' as Role })).toThrow(RangeError);
  });

  it('rejects an unknown permission key', () => {
    expect(() => resolvePermissions({ 'reports.reed': 'owner' } as never)).toThrow(RangeError);
    expect(() => resolvePermissions({ toString: 'owner' } as never)).toThrow(RangeError);
  });

  it('names an unknown key in the error (adopter config), never a value', () => {
    expect(() => resolvePermissions({ 'reports.reed': 'owner' } as never)).toThrow(/"reports\.reed"/);
    try {
      resolvePermissions({ nope: 'super-secret-value' } as never);
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toContain('nope');
      expect((e as Error).message).not.toContain('super-secret-value');
    }
  });

  it('names the key in the error but never the value', () => {
    try {
      resolvePermissions({ settings: 'super-secret-value' as Role });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toContain('settings');
      expect((e as Error).message).not.toContain('super-secret-value');
    }
  });

  it('rejects a non-object', () => {
    expect(() => resolvePermissions('owner' as never)).toThrow(RangeError);
    expect(() => resolvePermissions(null as never)).toThrow(RangeError);
  });

  it('can open every key to every role (a valid override)', () => {
    const all = Object.keys(PERMISSIONS) as PermissionKey[];
    const p = resolvePermissions(Object.fromEntries(all.map((k) => [k, 'moderator'])));
    for (const k of all) expect(p[k]).toBe('moderator');
  });
});
