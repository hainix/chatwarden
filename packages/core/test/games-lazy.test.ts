import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import type { RawWho } from '../src/types.js';

// The game service is loaded on demand, like the signal service: `createChatwarden` imports it (a dynamic import, so a bundler can split it out) only for a store that has the seven game
// methods. A store without them gets an inert `cw.games` and never loads it.

const state = vi.hoisted(() => ({ loads: 0 }));

async function kit(store: MemoryStore) {
  const { createChatwarden } = await import('../src/chatwarden.js');
  const logged: string[] = [];
  const cw = await createChatwarden({
    store,
    secret: 'lazy-secret',
    platform: { identify: (ctx) => ctx as RawWho },
    retention: false,
    logger: { warn: (e) => void logged.push(e) },
  });
  return { cw, logged };
}

const withoutGames = (store: MemoryStore): MemoryStore => {
  for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) (store as unknown as Record<string, unknown>)[m] = undefined;
  return store;
};

beforeEach(() => {
  vi.resetModules();
  state.loads = 0;
  vi.doMock('../src/gameService.js', async () => {
    state.loads += 1;
    return await vi.importActual('../src/gameService.js');
  });
});

describe('the game service is loaded on demand', () => {
  it('a store without the game methods never loads it, and cw.games is inert (said once)', async () => {
    const { cw, logged } = await kit(withoutGames(new MemoryStore()));
    expect(state.loads).toBe(0);
    cw.rooms.seat('r', 'a', { clientKey: 'k1' }, 'A');
    cw.rooms.seat('r', 'b', { clientKey: 'k2' }, 'B');
    expect(cw.games.start('r')).toBeNull();
    expect(cw.games.start('r', { id: 'g1' })).toBeNull();
    expect(cw.games.note('r', { kind: 'disconnected', seat: 'a' })).toBe(false);
    expect(cw.games.end('r')).toBe(false);
    expect(cw.games.current('r')).toBeNull();
    expect(cw.games.get('g1')).toBeNull();
    expect(cw.games.list({})).toEqual([]);
    expect(logged.filter((e) => e === 'chatwarden.games_store_unsupported')).toHaveLength(1);
    cw.rooms.close('r');
    expect(state.loads).toBe(0);
  });

  it('a store with them loads it, once, when the kit is created', async () => {
    const { cw, logged } = await kit(new MemoryStore());
    expect(state.loads).toBe(1);
    cw.rooms.seat('r', 'a', { clientKey: 'k1' }, 'A');
    cw.rooms.seat('r', 'b', { clientKey: 'k2' }, 'B');
    expect(cw.games.start('r')).not.toBeNull();
    expect(logged).not.toContain('chatwarden.games_store_unsupported');
    expect(state.loads).toBe(1);
  });

  it('a build that left the service out (a module without GameService) is inert and says so under its own name, not the store message', async () => {
    vi.doMock('../src/gameService.js', () => ({ GameService: undefined, leftOut: true }));
    const { cw, logged } = await kit(new MemoryStore());
    cw.rooms.seat('r', 'a', { clientKey: 'k1' }, 'A');
    cw.rooms.seat('r', 'b', { clientKey: 'k2' }, 'B');
    expect(cw.games.start('r')).toBeNull();
    expect(cw.games.note('r', { kind: 'disconnected', seat: 'a' })).toBe(false);
    expect(cw.games.list({})).toEqual([]);
    expect(logged.filter((e) => e === 'chatwarden.games_service_unavailable')).toHaveLength(1);
    expect(logged).not.toContain('chatwarden.games_store_unsupported');
  });
});
