import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES } from '../src/audit.js';
import { gworld } from './gamesWorld.js';

// 0.4.0: `game.view` (a staff read of one game record or one of its chats) points at a `game` and needs it. The game's own id may be longer than a ref allows (up to 128), so `cw.audit.gameRef` keeps
// an id that fits and hashes one that does not.

const rec = (w: Awaited<ReturnType<typeof gworld>>, action: string, target?: { type: string; ref: string }): boolean =>
  w.cw.audit.record({ actor: 'alice', role: 'moderator', action: action as never, ...(target === undefined ? {} : { target: target as never }) });

describe('game.view', () => {
  it('is an action and game a target type', () => {
    expect(AUDIT_ACTIONS).toContain('game.view');
    expect(AUDIT_TARGET_TYPES).toContain('game');
  });

  it('needs a game target, and only a game target', async () => {
    const w = await gworld();
    expect(rec(w, 'game.view')).toBe(false);
    expect(rec(w, 'game.view', { type: 'report', ref: 'r1' })).toBe(false);
    expect(rec(w, 'game.view', { type: 'room', ref: 'lobby' })).toBe(false);
    expect(rec(w, 'game.view', { type: 'game', ref: 'g1' })).toBe(true);
    expect((w.store as MemoryStore).listAudit({ limit: 10 }).map((r) => r.target)).toEqual([{ type: 'game', ref: 'g1' }]);
  });

  it('no other action may point at a game', async () => {
    const w = await gworld();
    for (const action of ['report.view', 'report.decide', 'room.mode', 'person.automation', 'history.view']) {
      expect(rec(w, action, { type: 'game', ref: 'g1' }), action).toBe(false);
    }
  });

  it('gameRef keeps an id that fits a ref and hashes one that does not, stably', async () => {
    const w = await gworld();
    expect(w.cw.audit.gameRef('g_1.a:b-c')).toBe('g_1.a:b-c');
    const long = 'g'.repeat(100);
    const ref = w.cw.audit.gameRef(long);
    expect(ref).toMatch(/^h-[0-9a-f]{16}$/);
    expect(w.cw.audit.gameRef(long)).toBe(ref);
    expect(w.cw.audit.gameRef(`${long}x`)).not.toBe(ref);
    expect(w.cw.audit.gameRef('h-0123456789abcdef')).toMatch(/^h-[0-9a-f]{16}$/);
    expect(w.cw.audit.gameRef('h-0123456789abcdef')).not.toBe('h-0123456789abcdef');
    expect(rec(w, 'game.view', { type: 'game', ref })).toBe(true);
  });
});
