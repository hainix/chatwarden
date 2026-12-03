import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { GAME_STORE_METHODS, hasGameMethods, missingGameMethods } from '../src/storeCapability.js';
import { checkRetentionFloors, purge, RETENTION_DEFAULTS } from '../src/retention.js';
import { NO_PERSON_JSON_COLUMNS, PRIVACY_CATEGORIES, PRIVACY_REGISTRY, registrySubjectColumns } from '../src/privacy.js';
import { ProfileError } from '../src/profile.js';
import { gameSeatOutcome } from '../src/gameOutcome.js';
import type { GameRow, Store, StoredGameEvent } from '../src/types.js';

// Game records (0.4.0), the parts that live in core: the optional store methods and how a store without them is detected, the retention clocks `gamesMs` (7 days) and `citedGamesMs` (90 days),
// the sweep, what the privacy registry says about a game's seats, and how a seat's ending is worded for an export. The stores' own behaviour is the contract suite (test/contract/games.contract.ts).

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

const row = (id: string, keepUntil: number): GameRow => ({
  id,
  roomId: 'room-1',
  scope: null,
  tags: {},
  startedAt: keepUntil - 7 * DAY,
  endedAt: null,
  lastAt: keepUntil - 7 * DAY,
  keepUntil,
  seats: [{ seatId: 'p1', handle: 'Fenrisk', subject: 's_a', bot: false }],
  events: [],
  cut: false,
});

describe('the capability check', () => {
  it('names the seven methods', () => {
    expect([...GAME_STORE_METHODS]).toEqual(['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']);
  });

  it('the in-memory store has all of them', () => {
    const store = new MemoryStore();
    expect(missingGameMethods(store)).toEqual([]);
    expect(hasGameMethods(store)).toBe(true);
  });

  it('a store without them is detected, with the missing ones named in order', () => {
    const bare = {} as unknown as Store;
    expect(hasGameMethods(bare)).toBe(false);
    expect(missingGameMethods(bare)).toEqual([...GAME_STORE_METHODS]);
  });

  it('a store with only some of them is detected as without', () => {
    const some = { insertGame: () => true, loadGame: () => null, updateGame: () => null, listGames: () => [], listGamesBySubject: () => [] } as unknown as Store;
    expect(hasGameMethods(some)).toBe(false);
    expect(missingGameMethods(some)).toEqual(['purgeGames', 'citeGame']);
  });

  it('a method that is not a function counts as missing', () => {
    const odd = Object.fromEntries(GAME_STORE_METHODS.map((m) => [m, () => null])) as Record<string, unknown>;
    odd['citeGame'] = true;
    expect(missingGameMethods(odd as unknown as Store)).toEqual(['citeGame']);
  });
});

describe('retention.gamesMs and retention.citedGamesMs', () => {
  it('default to 7 days and 90 days', () => {
    expect(RETENTION_DEFAULTS.gamesMs).toBe(7 * DAY);
    expect(RETENTION_DEFAULTS.citedGamesMs).toBe(90 * DAY);
  });

  it.each(['gamesMs', 'citedGamesMs'] as const)('%s is accepted from 0 up, and a policy without it is as valid as before', (field) => {
    expect(() => checkRetentionFloors({}, 30 * DAY)).not.toThrow();
    for (const ok of [0, 1, DAY, 7 * DAY, 400 * DAY]) expect(() => checkRetentionFloors({ [field]: ok }, 30 * DAY), String(ok)).not.toThrow();
  });

  it.each(['gamesMs', 'citedGamesMs'] as const)('%s refuses a negative, NaN, Infinity or a non-number, naming the field', (field) => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '7', null, true]) {
      let caught: unknown;
      try {
        checkRetentionFloors({ [field]: bad } as never, 30 * DAY);
      } catch (err) {
        caught = err;
      }
      expect(caught, String(bad)).toBeInstanceOf(ProfileError);
      expect((caught as ProfileError).path).toBe(`retention.${field}`);
    }
  });
});

describe('the retention sweep', () => {
  it('deletes a game whose keepUntil is before now and keeps one exactly on it (every cutoff is strict)', async () => {
    const store = new MemoryStore();
    store.purgeStrayRows = () => 0;
    store.insertGame(row('gone', NOW - 1));
    store.insertGame(row('edge', NOW));
    store.insertGame(row('young', NOW + 1));
    await purge(store, NOW);
    expect(store.loadGame('gone')).toBeNull();
    for (const id of ['edge', 'young']) expect(store.loadGame(id), id).not.toBeNull();
  });

  it('goes by the stored keepUntil, not by the policy: a cited game outlives the plain clock', async () => {
    const store = new MemoryStore();
    store.purgeStrayRows = () => 0;
    store.insertGame(row('plain', NOW - DAY));
    store.insertGame(row('cited', NOW - DAY));
    store.citeGame('cited', NOW + 60 * DAY);
    await purge(store, NOW, { gamesMs: 0 });
    expect(store.loadGame('plain')).toBeNull();
    expect(store.loadGame('cited')).not.toBeNull();
  });

  it('a store without the methods is purged as before', async () => {
    const store = new MemoryStore();
    store.purgeStrayRows = () => 0;
    const bare = store as unknown as Record<string, unknown>;
    for (const m of GAME_STORE_METHODS) bare[m] = undefined;
    const res = await purge(store, NOW);
    expect(res.reports).toBe(0);
  });

  it('rejects a bad window like the others (the whole pass throws before any delete)', async () => {
    const store = new MemoryStore();
    store.insertGame(row('a', NOW - DAY));
    await expect(purge(store, NOW, { gamesMs: Number.NaN })).rejects.toThrow('purge: invalid gamesMs');
    await expect(purge(store, NOW, { citedGamesMs: Number.NaN })).rejects.toThrow('purge: invalid citedGamesMs');
    expect(store.loadGame('a')).not.toBeNull();
  });
});

describe('the privacy registry', () => {
  const rule = PRIVACY_REGISTRY.find((r) => r.category === 'game_records')!;

  it('game_records is the last category, with its two tables', () => {
    expect(PRIVACY_CATEGORIES.at(-1)).toBe('game_records');
    expect(rule.tables).toEqual(['kit_games', 'kit_game_seats']);
    expect(PRIVACY_REGISTRY.filter((r) => r.tables.includes('kit_games')).map((r) => r.category)).toEqual(['game_records']);
  });

  it('runs on the games clock, and names the seats as a person-keyed column the age-out reads', () => {
    expect(rule.retention).toBe('gamesMs');
    expect(rule.subjectColumns).toEqual(['kit_game_seats.subject']);
    expect(registrySubjectColumns().plain).toContain('kit_game_seats.subject');
  });

  it('the seats column holds people and is rewritten by an erase; the events and tags hold none', () => {
    expect(rule.jsonColumns).toEqual(['kit_games.seats_json']);
    expect(NO_PERSON_JSON_COLUMNS['kit_games.events_json']?.length).toBeGreaterThan(20);
    expect(NO_PERSON_JSON_COLUMNS['kit_games.tags_json']?.length).toBeGreaterThan(20);
  });

  it('says in words what an export lists, what an erase does and the clocks', () => {
    expect(rule.export.toLowerCase()).toContain('game');
    expect(rule.eraseSafety).toContain('[erased]');
    expect(rule.eraseNone).toContain('[erased]');
    expect(rule.retentionNote ?? '').toContain('retention.gamesMs');
    expect(rule.retentionNote ?? '').toContain('retention.citedGamesMs');
  });
});

describe('gameSeatOutcome: how a seat ended, in the words an export uses', () => {
  const seats = [
    { seatId: 'p1', handle: 'Fenrisk', subject: 's_a', bot: false },
    { seatId: 'p2', handle: 'Tarvo', subject: 's_b', bot: false, won: true as const },
    { seatId: 'p3', handle: 'Snerp', subject: null, bot: true },
  ];
  const outcome = (events: StoredGameEvent[], seat = 'p1', over: Partial<Pick<GameRow, 'seats'>> = {}): string => gameSeatOutcome({ seats: over.seats ?? seats, events }, seat);

  it('a seat nothing happened to played, and a winner won', () => {
    expect(outcome([])).toBe('played');
    expect(outcome([], 'p2')).toBe('won');
    expect(outcome([{ kind: 'disconnected', seat: 'p1', at: 1 }, { kind: 'reconnected', seat: 'p1', at: 2 }])).toBe('played');
  });

  it.each(['conceded', 'left', 'timed_out', 'forfeit', 'lost'] as const)('out %s is %s', (reason) => {
    expect(outcome([{ kind: 'out', seat: 'p1', reason, at: 1 }])).toBe(reason);
  });

  it.each(['host', 'vote', 'staff', 'server'] as const)('removed by %s is removed_%s', (how) => {
    expect(outcome([{ kind: 'removed', seat: 'p1', how, at: 1 }])).toBe(`removed_${how}`);
  });

  it.each(['left', 'conceded', 'away', 'host', 'other'] as const)('a bot that took over for %s is bot_%s', (cause) => {
    expect(outcome([{ kind: 'bot_took_over', seat: 'p1', cause, at: 1 }])).toBe(`bot_${cause}`);
  });

  it('a seat taken back from the bot is played again', () => {
    expect(outcome([{ kind: 'bot_took_over', seat: 'p1', cause: 'away', at: 1 }, { kind: 'seat_reclaimed', seat: 'p1', at: 2 }])).toBe('played');
  });

  it('leaving and then a bot playing the seat is still left: the end of the person wins over the bot', () => {
    expect(outcome([{ kind: 'out', seat: 'p1', reason: 'left', at: 1 }, { kind: 'bot_took_over', seat: 'p1', cause: 'left', at: 2 }])).toBe('left');
  });

  it('the last thing that ended the seat wins, and a later joined starts it again', () => {
    expect(outcome([{ kind: 'out', seat: 'p1', reason: 'conceded', at: 1 }, { kind: 'removed', seat: 'p1', how: 'host', at: 2 }])).toBe('removed_host');
    expect(outcome([{ kind: 'out', seat: 'p1', reason: 'left', at: 1 }, { kind: 'joined', seat: 'p1', at: 2 }])).toBe('played');
  });

  it('events of other seats, votes and ballots do not move it', () => {
    expect(
      outcome([
        { kind: 'removed', seat: 'p2', how: 'host', at: 1 },
        { kind: 'vote_started', starter: 'p2', target: 'p1', voters: ['p2'], at: 2 },
        { kind: 'ballot', seat: 'p1', allow: false, at: 3 },
        { kind: 'vote_ended', result: 'failed', at: 4 },
        { kind: 'custom', id: 'muted', seat: 'p2', at: 5 },
      ]),
    ).toBe('played');
  });

  it('a removed winner is removed: a seat that ended is not a win', () => {
    expect(outcome([{ kind: 'removed', seat: 'p2', how: 'vote', at: 1 }], 'p2')).toBe('removed_vote');
  });

  it('a seat the record does not have played', () => {
    expect(outcome([], 'p9')).toBe('played');
  });
});
