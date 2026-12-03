import { describe, expect, it } from 'vitest';
import type { ErasePlan, GameRow, GameSeatRow, Store, StoredGameEvent } from '@chatwarden/core';

// The contract of game records (0.4.0): `insertGame`, `loadGame`, `updateGame`, `listGames`, `listGamesBySubject`, `purgeGames` and `citeGame`, the optional methods that keep what a game's
// server witnessed (the seats, the departures, the votes, the end) for moderators, and what an erase and an export do with the people in it. One suite, run against every Store; SqliteStore
// is the reference. `dump` (optional) turns a whole store into one string, to prove no id and no handle of an erased person survives in any table.

interface WithGames {
  insertGame(row: GameRow): boolean;
  loadGame(id: string): GameRow | null;
  updateGame(id: string, fn: (row: GameRow) => GameRow | null): GameRow | null;
  listGames(q: { roomId?: string; from?: number; to?: number; limit?: number; scope?: readonly string[] | null }): GameRow[];
  listGamesBySubject(subject: string | readonly string[], scope?: readonly string[] | null, limit?: number, filter?: { roomId?: string; from?: number; to?: number }): GameRow[];
  purgeGames(now: number): number;
  citeGame(id: string, until: number): boolean;
}

const games = (s: Store): Store & WithGames => {
  for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame'] as const) {
    if (typeof (s as unknown as Record<string, unknown>)[m] !== 'function') throw new Error(`this store has no ${m}`);
  }
  return s as Store & WithGames;
};

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const MIN = 60_000;

const person = (seatId: string, handle: string, subject: string, over: Partial<GameSeatRow> = {}): GameSeatRow => ({ seatId, handle, subject, bot: false, ...over });
const bot = (seatId: string, handle: string): GameSeatRow => ({ seatId, handle, subject: null, bot: true });

const game = (id: string, over: Partial<GameRow> = {}): GameRow => ({
  id,
  roomId: `ROOM-${id}`,
  scope: null,
  tags: { mode: 'ranked' },
  startedAt: NOW,
  endedAt: null,
  lastAt: NOW + 5 * MIN,
  keepUntil: NOW + 5 * MIN + 7 * DAY,
  seats: [person('p1', 'Fenrisk', 's_game_a'), person('p2', 'Tarvo', 's_game_b'), bot('p3', 'Snerp')],
  events: [
    { kind: 'joined', seat: 'p2', at: NOW + MIN },
    { kind: 'disconnected', seat: 'p1', at: NOW + 2 * MIN },
    { kind: 'removed', seat: 'p2', how: 'vote', by: 'p1', reason: 'afk', at: NOW + 5 * MIN, connected: true, standing: ['p1'], snapshot: 'snap-1' },
  ],
  cut: false,
  ...over,
});

const plan = (over: Partial<ErasePlan> = {}): ErasePlan => ({ subjects: ['s_game_a'], mode: 'none', heldReportIds: new Set(), receiptId: 'e_game', at: NOW, ...over });
const ids = (rows: Array<{ id: string }>): string[] => rows.map((r) => r.id);

export function gamesContract(name: string, make: () => Store, dump?: (s: Store) => string): void {
  describe(`games contract: ${name}`, () => {
    const seedPeople = async (s: Store): Promise<void> => {
      for (const id of ['s_game_a', 's_game_b', 's_game_c']) await s.saveSubject({ id, createdAt: NOW - 100 * DAY, mergedInto: null });
    };

    it('has the seven methods', () => {
      const s = make();
      for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) {
        expect(typeof (s as unknown as Record<string, unknown>)[m], m).toBe('function');
      }
    });

    describe('insert and load', () => {
      it('round-trips every field', () => {
        const s = games(make());
        const events: StoredGameEvent[] = [
          { kind: 'joined', seat: 'p2', at: NOW + 1 },
          { kind: 'out', seat: 'p1', reason: 'conceded', at: NOW + 2, connected: true },
          { kind: 'removed', seat: 'p2', how: 'host', by: null, reason: 'afk', at: NOW + 3, connected: false, standing: ['p1', 'p4'], snapshot: null },
          { kind: 'bot_took_over', seat: 'p1', cause: 'away', by: 'p9', at: NOW + 4 },
          { kind: 'reconnected', seat: 'p1', at: NOW + 5, awayMs: 42_000 },
          { kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', reason: 'afk', voters: ['p1', 'p4'], at: NOW + 6, standing: ['p1', 'p4'], snapshot: 'snap-9' },
          { kind: 'ballot', vote: 'v1', seat: 'p4', allow: false, at: NOW + 7 },
          { kind: 'vote_ended', vote: 'v1', result: 'failed', at: NOW + 8 },
          { kind: 'custom', id: 'muted', seat: 'p2', by: 'p1', at: NOW + 9 },
        ];
        const row = game('g1', {
          scope: 'creator:alice',
          endedAt: NOW + 10 * MIN,
          cut: true,
          tags: { mode: 'ranked', region: 'eu' },
          seats: [person('p1', 'Fenrisk', 's_game_a', { botSince: NOW + 4, blips: 3, won: true }), person('p2', 'Tarvo', 's_game_b'), bot('p3', 'Snerp'), person('p4', 'Quissel', 's_game_c', { erased: true, subject: null, handle: '[erased]' })],
          events,
        });
        expect(s.insertGame(row)).toBe(true);
        expect(s.loadGame('g1')).toEqual(row);
      });

      it('activity (the record tracks activity) round-trips; a record without it reads as one that does not track', () => {
        const s = games(make());
        expect(s.insertGame(game('g1', { activity: true }))).toBe(true);
        expect(s.insertGame(game('g2'))).toBe(true);
        expect(s.insertGame(game('g3', { activity: undefined }))).toBe(true);
        expect(s.loadGame('g1')?.activity).toBe(true);
        expect(s.loadGame('g2')?.activity ?? false).toBe(false);
        expect(s.loadGame('g3')?.activity ?? false).toBe(false);
        expect(s.loadGame('g1')).toEqual(game('g1', { activity: true }));
        const listed = new Map(s.listGames({ limit: 10 }).map((r) => [r.id, r.activity === true]));
        expect(listed.get('g1')).toBe(true);
        expect(listed.get('g2')).toBe(false);
        expect(s.listGamesBySubject('s_game_a').find((r) => r.id === 'g1')?.activity).toBe(true);
      });

      it('the activity mode (the kit measures, or the game\'s engine does) and the waited mark round-trip', () => {
        const s = games(make());
        s.insertGame(game('g1', { activity: 'engine' }));
        s.insertGame(game('g2', { activity: true, waited: true }));
        s.insertGame(game('g3'));
        expect(s.loadGame('g1')?.activity).toBe('engine');
        expect(s.loadGame('g1')?.waited).toBeUndefined();
        expect(s.loadGame('g2')).toMatchObject({ activity: true, waited: true });
        expect(s.loadGame('g3')?.activity).toBeUndefined();
        expect(s.loadGame('g3')?.waited).toBeUndefined();
        expect(s.loadGame('g2')).toEqual(game('g2', { activity: true, waited: true }));
      });

      // Final review minor 11: the mode a game started with is the store's to keep, whatever an update hands back.
      it.each([
        ['started kit, update offers engine', true as const, 'engine' as const],
        ['started engine, update offers kit', 'engine' as const, true as const],
        ['started kit, update drops it', true as const, undefined],
        ['started engine, update drops it', 'engine' as const, undefined],
      ])('an update never rewrites the activity mode (%s)', (_name, started, offered) => {
        const s = games(make());
        s.insertGame(game('g1', { activity: started }));
        const after = s.updateGame('g1', (row) => {
          const next: GameRow = { ...row, waited: true };
          if (offered === undefined) delete next.activity;
          else next.activity = offered;
          return next;
        });
        expect(after?.activity).toBe(started);
        expect(s.loadGame('g1')?.activity).toBe(started);
        expect(s.loadGame('g1')?.waited).toBe(true);
      });

      it('an update cannot give an untracked game a mode', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const after = s.updateGame('g1', (row) => ({ ...row, activity: true }));
        expect(after?.activity).toBeUndefined();
        expect(s.loadGame('g1')?.activity).toBeUndefined();
      });

      it('an update can mark the game waited, once, and the mode stays', () => {
        const s = games(make());
        s.insertGame(game('g1', { activity: true }));
        const after = s.updateGame('g1', (row) => ({ ...row, waited: true }));
        expect(after).toMatchObject({ activity: true, waited: true });
        s.updateGame('g1', (row) => ({ ...row, events: [...row.events, { kind: 'idle', seat: 'p1', ms: 70_000, connected: true, at: NOW + 1 }] }));
        expect(s.loadGame('g1')).toMatchObject({ activity: true, waited: true });
        expect(s.listGames({ limit: 5 }).find((g) => g.id === 'g1')?.waited).toBe(true);
      });

      it('an update of the events keeps the activity flag, and an idle event round-trips', () => {
        const s = games(make());
        s.insertGame(game('g1', { activity: true }));
        const idle: StoredGameEvent = { kind: 'idle', seat: 'p1', ms: 90_000, connected: false, at: NOW + 3 * MIN };
        const after = s.updateGame('g1', (row) => ({ ...row, events: [...row.events, idle] }));
        expect(after?.activity).toBe(true);
        expect(s.loadGame('g1')?.events.at(-1)).toEqual(idle);
        expect(s.loadGame('g1')?.activity).toBe(true);
      });

      it('an unknown id loads as null, and so does an empty id', () => {
        const s = games(make());
        expect(s.loadGame('nope')).toBeNull();
        expect(s.loadGame('')).toBeNull();
      });

      it('a second insert of the same id writes nothing and answers false; the first stays', () => {
        const s = games(make());
        expect(s.insertGame(game('g1'))).toBe(true);
        expect(s.insertGame(game('g1', { roomId: 'ROOM-other', events: [], seats: [] }))).toBe(false);
        expect(s.loadGame('g1')?.roomId).toBe('ROOM-g1');
        expect(s.loadGame('g1')?.events).toHaveLength(3);
        // the seat lookup of the second row did not leak in either
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['g1']);
      });

      it('no seats, no events, no tags and a null scope are valid', () => {
        const s = games(make());
        const row = game('g1', { seats: [], events: [], tags: {}, scope: null });
        expect(s.insertGame(row)).toBe(true);
        expect(s.loadGame('g1')).toEqual(row);
      });

      it('keeps the row as it was given: changing the row afterwards changes nothing in the store', () => {
        const s = games(make());
        const row = game('g1');
        s.insertGame(row);
        row.seats[0]!.handle = 'changed';
        row.seats.push(person('p9', 'Late', 's_game_c'));
        row.events.push({ kind: 'reconnected', seat: 'p1', at: NOW + 99 });
        (row.events[2] as { standing?: string[] }).standing!.push('p9');
        row.tags['mode'] = 'casual';
        row.keepUntil = 1;
        const back = s.loadGame('g1')!;
        expect(back.seats).toHaveLength(3);
        expect(back.seats[0]?.handle).toBe('Fenrisk');
        expect(back.events).toHaveLength(3);
        expect(back.events[2]).toMatchObject({ standing: ['p1'] });
        expect(back.tags).toEqual({ mode: 'ranked' });
        expect(back.keepUntil).toBe(NOW + 5 * MIN + 7 * DAY);
        expect(ids(s.listGamesBySubject('s_game_c'))).toEqual([]);
      });

      it('returns a copy: changing a loaded row changes nothing in the store', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const first = s.loadGame('g1')!;
        first.seats[0]!.handle = 'changed';
        first.seats.length = 0;
        first.events.length = 0;
        first.tags['x'] = 'y';
        const again = s.loadGame('g1')!;
        expect(again).toEqual(game('g1'));
      });

      it('is part of a transaction: a game written inside one that throws is not kept, nor its seat lookup', () => {
        const s = games(make());
        expect(() =>
          s.transaction(() => {
            s.insertGame(game('g1'));
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadGame('g1')).toBeNull();
        expect(s.listGamesBySubject('s_game_a')).toEqual([]);
      });

      it.each([['startedAt'], ['lastAt'], ['keepUntil']] as const)('refuses a %s that is not a finite number, and writes nothing', (field) => {
        const s = games(make());
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
          expect(() => s.insertGame(game('g1', { [field]: bad }))).toThrow(new RegExp(`insertGame: ${field} must be a finite number`));
        }
        expect(s.loadGame('g1')).toBeNull();
      });

      it('a finished game keeps its end time, and a running one a null', () => {
        const s = games(make());
        s.insertGame(game('run'));
        s.insertGame(game('done', { endedAt: NOW + 9 }));
        expect(s.loadGame('run')?.endedAt).toBeNull();
        expect(s.loadGame('done')?.endedAt).toBe(NOW + 9);
      });
    });

    describe('updateGame', () => {
      it('hands the function a copy, stores what it returns and answers the stored row', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const out = s.updateGame('g1', (row) => {
          row.events.push({ kind: 'reconnected', seat: 'p1', at: NOW + 6 * MIN });
          row.lastAt = NOW + 6 * MIN;
          return row;
        });
        expect(out?.events).toHaveLength(4);
        expect(out?.lastAt).toBe(NOW + 6 * MIN);
        expect(s.loadGame('g1')).toEqual(out);
        expect(s.loadGame('g1')?.events.at(-1)).toEqual({ kind: 'reconnected', seat: 'p1', at: NOW + 6 * MIN });
      });

      it('the function returning null changes nothing and the answer is null, even if it changed its copy', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const out = s.updateGame('g1', (row) => {
          row.events.length = 0;
          row.seats[0]!.handle = 'changed';
          return null;
        });
        expect(out).toBeNull();
        expect(s.loadGame('g1')).toEqual(game('g1'));
      });

      it('an unknown id answers null and the function is not called', () => {
        const s = games(make());
        let called = false;
        expect(
          s.updateGame('nope', (row) => {
            called = true;
            return row;
          }),
        ).toBeNull();
        expect(called).toBe(false);
      });

      it('the function sees what an earlier update stored (read, change, write, in order)', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        for (let i = 0; i < 3; i++) {
          s.updateGame('g1', (row) => {
            row.events.push({ kind: 'custom', id: `k${i}`, at: NOW + 10 * MIN + i });
            return row;
          });
        }
        expect(s.loadGame('g1')?.events.slice(3).map((e) => (e as { id: string }).id)).toEqual(['k0', 'k1', 'k2']);
      });

      it('keepUntil never decreases: a lower value is ignored, a higher one is taken', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const was = NOW + 5 * MIN + 7 * DAY;
        expect(s.updateGame('g1', (row) => ({ ...row, keepUntil: was - DAY }))?.keepUntil).toBe(was);
        expect(s.loadGame('g1')?.keepUntil).toBe(was);
        expect(s.updateGame('g1', (row) => ({ ...row, keepUntil: was + DAY }))?.keepUntil).toBe(was + DAY);
        expect(s.loadGame('g1')?.keepUntil).toBe(was + DAY);
      });

      it('a cited game keeps its citation when the game moves on (the service sets keepUntil from the new last event)', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        s.citeGame('g1', NOW + 90 * DAY);
        s.updateGame('g1', (row) => ({ ...row, lastAt: NOW + 20 * MIN, keepUntil: NOW + 20 * MIN + 7 * DAY }));
        expect(s.loadGame('g1')?.keepUntil).toBe(NOW + 90 * DAY);
        expect(s.loadGame('g1')?.lastAt).toBe(NOW + 20 * MIN);
      });

      it('the id is the stored one whatever the function returns', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        s.updateGame('g1', (row) => ({ ...row, id: 'other', roomId: 'ROOM-moved' }));
        expect(s.loadGame('g1')?.roomId).toBe('ROOM-moved');
        expect(s.loadGame('other')).toBeNull();
      });

      it('ends a game: endedAt and the winners on the seats', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        s.updateGame('g1', (row) => {
          row.endedAt = NOW + 9 * MIN;
          row.seats[0]!.won = true;
          return row;
        });
        const back = s.loadGame('g1')!;
        expect(back.endedAt).toBe(NOW + 9 * MIN);
        expect(back.seats.map((x) => x.won)).toEqual([true, undefined, undefined]);
      });

      it('a function that throws stores nothing and the error comes out', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        expect(() =>
          s.updateGame('g1', (row) => {
            row.events.length = 0;
            throw new Error('boom');
          }),
        ).toThrow('boom');
        expect(s.loadGame('g1')).toEqual(game('g1'));
      });

      it('the answer is a copy', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const out = s.updateGame('g1', (row) => row)!;
        out.events.length = 0;
        expect(s.loadGame('g1')?.events).toHaveLength(3);
      });

      it('an update inside a transaction that throws is undone, the seat lookup too', async () => {
        const s = games(make());
        s.insertGame(game('g1'));
        expect(() =>
          s.transaction(() => {
            s.updateGame('g1', (row) => ({ ...row, seats: [person('p1', 'Fenrisk', 's_game_c')], events: [] }));
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadGame('g1')).toEqual(game('g1'));
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['g1']);
        expect(s.listGamesBySubject('s_game_c')).toEqual([]);
      });

      it('keeps the seat lookup in step: a seat added is found, a seat dropped is not, a seat without a subject is never', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        s.updateGame('g1', (row) => {
          row.seats.push(person('p4', 'Quissel', 's_game_c'));
          row.seats[0]!.subject = null;
          row.seats[0]!.handle = '[erased]';
          return row;
        });
        expect(s.listGamesBySubject('s_game_a')).toEqual([]);
        expect(ids(s.listGamesBySubject('s_game_c'))).toEqual(['g1']);
        expect(ids(s.listGamesBySubject('s_game_b'))).toEqual(['g1']);
      });
    });

    describe('listGames', () => {
      const seed = (s: Store & WithGames): void => {
        s.insertGame(game('a1', { roomId: 'R-A', startedAt: NOW + 1 * MIN, scope: 'creator:alice' }));
        s.insertGame(game('a2', { roomId: 'R-A', startedAt: NOW + 3 * MIN, scope: 'creator:alice' }));
        s.insertGame(game('b1', { roomId: 'R-B', startedAt: NOW + 2 * MIN, scope: 'creator:bob' }));
        s.insertGame(game('n1', { roomId: 'R-A', startedAt: NOW + 4 * MIN, scope: null }));
        s.insertGame(game('c1', { roomId: 'R-C', startedAt: NOW + 5 * MIN, scope: 'creator:carol' }));
      };

      it('an empty store lists none', () => {
        expect(games(make()).listGames({})).toEqual([]);
      });

      it('lists every game newest first by startedAt', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGames({}))).toEqual(['c1', 'n1', 'a2', 'b1', 'a1']);
      });

      it('games that started in one millisecond list in a fixed order (the larger id first)', () => {
        const s = games(make());
        for (const id of ['g2', 'g9', 'g1']) s.insertGame(game(id, { startedAt: NOW }));
        expect(ids(s.listGames({}))).toEqual(['g9', 'g2', 'g1']);
      });

      it('by room', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGames({ roomId: 'R-A' }))).toEqual(['n1', 'a2', 'a1']);
        expect(s.listGames({ roomId: 'R-nope' })).toEqual([]);
      });

      it('by time window: from and to are both inclusive, either alone is open ended', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGames({ from: NOW + 2 * MIN, to: NOW + 4 * MIN }))).toEqual(['n1', 'a2', 'b1']);
        expect(ids(s.listGames({ from: NOW + 4 * MIN }))).toEqual(['c1', 'n1']);
        expect(ids(s.listGames({ to: NOW + 1 * MIN }))).toEqual(['a1']);
        expect(s.listGames({ from: NOW + 6 * MIN })).toEqual([]);
        expect(s.listGames({ from: NOW + 4 * MIN, to: NOW + 2 * MIN })).toEqual([]);
      });

      it('room and window and scope together', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGames({ roomId: 'R-A', from: NOW + 2 * MIN, scope: ['creator:alice'] }))).toEqual(['a2']);
      });

      it('the limit: default 50, at most 100, at least 1; a fraction is floored; NaN is the default', () => {
        const s = games(make());
        for (let i = 0; i < 120; i++) s.insertGame(game(`g${String(i).padStart(3, '0')}`, { startedAt: NOW + i }));
        expect(s.listGames({})).toHaveLength(50);
        expect(s.listGames({ limit: 500 })).toHaveLength(100);
        expect(s.listGames({ limit: 10 })).toHaveLength(10);
        expect(s.listGames({ limit: 3.9 })).toHaveLength(3);
        expect(s.listGames({ limit: 0 })).toHaveLength(1);
        expect(s.listGames({ limit: -5 })).toHaveLength(1);
        expect(s.listGames({ limit: Number.NaN })).toHaveLength(50);
        // the newest are the ones kept
        expect(ids(s.listGames({ limit: 2 }))).toEqual(['g119', 'g118']);
      });

      it('scope: a list is any-of, an empty list is nobody, a game with no scope is invisible to a scoped read, null or absent is every game', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGames({ scope: ['creator:alice'] }))).toEqual(['a2', 'a1']);
        expect(ids(s.listGames({ scope: ['creator:alice', 'creator:bob'] }))).toEqual(['a2', 'b1', 'a1']);
        expect(s.listGames({ scope: [] })).toEqual([]);
        expect(s.listGames({ scope: ['creator:nobody'] })).toEqual([]);
        expect(ids(s.listGames({ scope: null }))).toEqual(['c1', 'n1', 'a2', 'b1', 'a1']);
        expect(ids(s.listGames({}))).toEqual(['c1', 'n1', 'a2', 'b1', 'a1']);
      });

      it('returns whole rows as copies', () => {
        const s = games(make());
        seed(s);
        const first = s.listGames({ roomId: 'R-B' })[0]!;
        expect(first).toEqual(game('b1', { roomId: 'R-B', startedAt: NOW + 2 * MIN, scope: 'creator:bob' }));
        first.events.length = 0;
        expect(s.loadGame('b1')?.events).toHaveLength(3);
      });
    });

    describe('listGamesBySubject', () => {
      const seed = (s: Store & WithGames): void => {
        s.insertGame(game('x1', { startedAt: NOW + 1 * MIN, scope: 'creator:alice' }));
        s.insertGame(game('x2', { startedAt: NOW + 3 * MIN, scope: 'creator:bob', seats: [person('p1', 'Fenrisk', 's_game_a'), person('p2', 'Tarvo', 's_game_a')] }));
        s.insertGame(game('x3', { startedAt: NOW + 2 * MIN, scope: null, seats: [person('p1', 'Zorbak', 's_game_c'), bot('p2', 'Glarn')] }));
        s.insertGame(game('x4', { startedAt: NOW + 4 * MIN, scope: 'creator:alice', seats: [person('p1', 'Vlemmo', 's_game_b')] }));
      };

      it('lists the games a person sat in, newest first, once each even with two seats', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['x2', 'x1']);
        expect(ids(s.listGamesBySubject('s_game_b'))).toEqual(['x4', 'x1']);
        expect(ids(s.listGamesBySubject('s_game_c'))).toEqual(['x3']);
      });

      it('a bot is nobody, an unknown subject and an empty one list none', () => {
        const s = games(make());
        seed(s);
        expect(s.listGamesBySubject('s_nobody')).toEqual([]);
        expect(s.listGamesBySubject('')).toEqual([]);
        expect(s.listGamesBySubject([])).toEqual([]);
      });

      it('takes a whole alias set: the games of every subject in it, once each, newest first', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGamesBySubject(['s_game_a', 's_game_b']))).toEqual(['x4', 'x2', 'x1']);
      });

      it('scope: any-of, an empty list is nobody, no scope is invisible to a scoped read, null or absent is every game', () => {
        const s = games(make());
        seed(s);
        expect(ids(s.listGamesBySubject('s_game_a', ['creator:alice']))).toEqual(['x1']);
        expect(ids(s.listGamesBySubject('s_game_a', ['creator:alice', 'creator:bob']))).toEqual(['x2', 'x1']);
        expect(s.listGamesBySubject('s_game_c', ['creator:alice'])).toEqual([]);
        expect(s.listGamesBySubject('s_game_a', [])).toEqual([]);
        expect(ids(s.listGamesBySubject('s_game_c', null))).toEqual(['x3']);
      });

      it('the limit: default 50, at most 100, at least 1', () => {
        const s = games(make());
        for (let i = 0; i < 120; i++) s.insertGame(game(`g${String(i).padStart(3, '0')}`, { startedAt: NOW + i, seats: [person('p1', 'Fenrisk', 's_game_a')] }));
        expect(s.listGamesBySubject('s_game_a')).toHaveLength(50);
        expect(s.listGamesBySubject('s_game_a', null, 500)).toHaveLength(100);
        expect(s.listGamesBySubject('s_game_a', null, 0)).toHaveLength(1);
        expect(ids(s.listGamesBySubject('s_game_a', null, 2))).toEqual(['g119', 'g118']);
      });

      describe('the room and time filters apply before the limit (the 4th argument)', () => {
        /** 120 games of the person, g000 oldest (started NOW + i minutes); even ones in room R-even, odd in R-odd. */
        const many = (s: Store & WithGames): void => {
          for (let i = 0; i < 120; i++) s.insertGame(game(`g${String(i).padStart(3, '0')}`, { roomId: i % 2 === 0 ? 'R-even' : 'R-odd', startedAt: NOW + i * MIN, seats: [person('p1', 'Fenrisk', 's_game_a')] }));
        };

        it('a window that only matches the oldest games finds them past the newest 100', () => {
          const s = games(make());
          many(s);
          const window = { from: NOW, to: NOW + 9 * MIN };
          expect(ids(s.listGamesBySubject('s_game_a', null, 50, window))).toEqual(['g009', 'g008', 'g007', 'g006', 'g005', 'g004', 'g003', 'g002', 'g001', 'g000']);
          expect(ids(s.listGamesBySubject('s_game_a', null, 3, window))).toEqual(['g009', 'g008', 'g007']);
        });

        it('from and to are inclusive on the start, each alone works, and a window with nothing is empty', () => {
          const s = games(make());
          many(s);
          expect(ids(s.listGamesBySubject('s_game_a', null, 100, { from: NOW + 5 * MIN, to: NOW + 5 * MIN }))).toEqual(['g005']);
          expect(ids(s.listGamesBySubject('s_game_a', null, 100, { to: NOW + 1 * MIN }))).toEqual(['g001', 'g000']);
          expect(ids(s.listGamesBySubject('s_game_a', null, 100, { from: NOW + 118 * MIN }))).toEqual(['g119', 'g118']);
          expect(s.listGamesBySubject('s_game_a', null, 100, { from: NOW + 500 * MIN })).toEqual([]);
          expect(s.listGamesBySubject('s_game_a', null, 100, { from: NOW + 10 * MIN, to: NOW + 5 * MIN })).toEqual([]);
        });

        it('a room that only matches old games finds them past the newest 100, and room and window combine', () => {
          const s = games(make());
          many(s);
          s.insertGame(game('old-room', { roomId: 'R-only-old', startedAt: NOW - DAY, seats: [person('p1', 'Fenrisk', 's_game_a')] }));
          expect(ids(s.listGamesBySubject('s_game_a', null, 100, { roomId: 'R-only-old' }))).toEqual(['old-room']);
          expect(ids(s.listGamesBySubject('s_game_a', null, 4, { roomId: 'R-odd', from: NOW, to: NOW + 9 * MIN }))).toEqual(['g009', 'g007', 'g005', 'g003']);
          expect(s.listGamesBySubject('s_game_a', null, 100, { roomId: 'R-nowhere' })).toEqual([]);
        });

        it('scope, the alias set and the filter all combine; an empty filter changes nothing', () => {
          const s = games(make());
          seed(s);
          expect(ids(s.listGamesBySubject('s_game_a', ['creator:alice', 'creator:bob'], 50, { from: NOW + 2 * MIN }))).toEqual(['x2']);
          expect(ids(s.listGamesBySubject(['s_game_a', 's_game_b'], null, 50, { to: NOW + 3 * MIN }))).toEqual(['x2', 'x1']);
          expect(ids(s.listGamesBySubject('s_game_a', null, 50, {}))).toEqual(['x2', 'x1']);
          expect(ids(s.listGamesBySubject('s_game_a', null, 50, undefined))).toEqual(['x2', 'x1']);
        });
      });

      it('returns whole rows as copies', () => {
        const s = games(make());
        seed(s);
        const [first] = s.listGamesBySubject('s_game_c');
        expect(first).toEqual(s.loadGame('x3'));
        first!.seats.length = 0;
        expect(s.loadGame('x3')?.seats).toHaveLength(2);
      });
    });

    describe('purgeGames', () => {
      it('deletes the games with keepUntil strictly before the time and counts them; one exactly on it stays', () => {
        const s = games(make());
        s.insertGame(game('old', { keepUntil: NOW - 1 }));
        s.insertGame(game('edge', { keepUntil: NOW }));
        s.insertGame(game('new', { keepUntil: NOW + 1 }));
        expect(s.purgeGames(NOW)).toBe(1);
        expect(s.loadGame('old')).toBeNull();
        expect(s.loadGame('edge')).not.toBeNull();
        expect(s.loadGame('new')).not.toBeNull();
        expect(s.purgeGames(NOW + 2)).toBe(2);
        expect(s.purgeGames(NOW + 2)).toBe(0);
      });

      it('an empty store purges nothing', () => {
        expect(games(make()).purgeGames(NOW)).toBe(0);
      });

      it('goes by keepUntil, not by age: a long-finished game that was cited stays', () => {
        const s = games(make());
        s.insertGame(game('cited', { startedAt: NOW - 100 * DAY, lastAt: NOW - 100 * DAY, keepUntil: NOW - 93 * DAY }));
        s.citeGame('cited', NOW + 10 * DAY);
        s.insertGame(game('plain', { startedAt: NOW - 100 * DAY, lastAt: NOW - 100 * DAY, keepUntil: NOW - 93 * DAY }));
        expect(s.purgeGames(NOW)).toBe(1);
        expect(ids([s.loadGame('cited')!])).toEqual(['cited']);
        expect(s.loadGame('plain')).toBeNull();
      });

      it('the seat lookup goes with the game', () => {
        const s = games(make());
        s.insertGame(game('old', { keepUntil: NOW - 1 }));
        s.insertGame(game('new', { keepUntil: NOW + 1 }));
        s.purgeGames(NOW);
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['new']);
        expect(ids(s.listGames({}))).toEqual(['new']);
      });

      it('a purge inside a transaction that throws deletes nothing', () => {
        const s = games(make());
        s.insertGame(game('old', { keepUntil: NOW - DAY }));
        expect(() =>
          s.transaction(() => {
            s.purgeGames(NOW);
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadGame('old')).not.toBeNull();
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['old']);
      });
    });

    describe('citeGame', () => {
      it('extends keepUntil to the time and answers true', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        expect(s.citeGame('g1', NOW + 90 * DAY)).toBe(true);
        expect(s.loadGame('g1')?.keepUntil).toBe(NOW + 90 * DAY);
      });

      it('never shortens: an earlier time answers true and changes nothing', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        const was = s.loadGame('g1')!.keepUntil;
        expect(s.citeGame('g1', was - DAY)).toBe(true);
        expect(s.loadGame('g1')?.keepUntil).toBe(was);
        s.citeGame('g1', NOW + 90 * DAY);
        s.citeGame('g1', NOW + 30 * DAY);
        expect(s.loadGame('g1')?.keepUntil).toBe(NOW + 90 * DAY);
      });

      it('an unknown game answers false and writes nothing', () => {
        const s = games(make());
        expect(s.citeGame('nope', NOW + DAY)).toBe(false);
        expect(s.listGames({})).toEqual([]);
      });

      it('changes only keepUntil', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        s.citeGame('g1', NOW + 90 * DAY);
        expect(s.loadGame('g1')).toEqual(game('g1', { keepUntil: NOW + 90 * DAY }));
      });

      it('a time that is not a finite number is refused', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) expect(() => s.citeGame('g1', bad)).toThrow('citeGame: until must be a finite number');
        expect(s.loadGame('g1')).toEqual(game('g1'));
      });

      it('a citation inside a transaction that throws is undone', () => {
        const s = games(make());
        s.insertGame(game('g1'));
        expect(() =>
          s.transaction(() => {
            s.citeGame('g1', NOW + 90 * DAY);
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadGame('g1')).toEqual(game('g1'));
      });
    });

    describe('privacy: the seats of a person in a game record', () => {
      const seed = async (s: Store): Promise<void> => {
        await seedPeople(s);
        const x = games(s);
        x.insertGame(
          game('g-ab', {
            startedAt: NOW + 1 * MIN,
            seats: [person('p1', 'AHandle', 's_game_a', { blips: 2 }), person('p2', 'BHandle', 's_game_b'), bot('p3', 'Robo')],
            events: [
              { kind: 'out', seat: 'p1', reason: 'left', at: NOW + 2 * MIN, connected: true },
              { kind: 'removed', seat: 'p2', how: 'host', by: 'p1', at: NOW + 3 * MIN, standing: ['p1'] },
            ],
          }),
        );
        x.insertGame(
          game('g-bc', {
            startedAt: NOW + 2 * MIN,
            seats: [person('p1', 'BHandle', 's_game_b'), person('p2', 'CHandle', 's_game_c')],
            events: [{ kind: 'removed', seat: 'p2', how: 'vote', at: NOW + 4 * MIN }],
          }),
        );
        x.insertGame(
          game('g-a-late', {
            startedAt: NOW + 9 * MIN,
            endedAt: NOW + 10 * MIN,
            seats: [person('p1', 'AHandle', 's_game_a', { won: true }), person('p2', 'AHandle2', 's_game_a'), person('p3', 'CHandle', 's_game_c')],
            events: [],
          }),
        );
      };

      it('an erase blanks the seats of the person (handle [erased], no subject, erased) and keeps every other seat and every event', async () => {
        const s = make();
        await seed(s);
        s.eraseSubjects(plan());
        const ab = games(s).loadGame('g-ab')!;
        expect(ab.seats[0]).toEqual({ seatId: 'p1', handle: '[erased]', subject: null, bot: false, blips: 2, erased: true });
        expect(ab.seats[1]).toEqual(person('p2', 'BHandle', 's_game_b'));
        expect(ab.seats[2]).toEqual(bot('p3', 'Robo'));
        expect(ab.events).toEqual([
          { kind: 'out', seat: 'p1', reason: 'left', at: NOW + 2 * MIN, connected: true },
          { kind: 'removed', seat: 'p2', how: 'host', by: 'p1', at: NOW + 3 * MIN, standing: ['p1'] },
        ]);
        // a game the person was not in is untouched, and the rest of the row stays
        expect(games(s).loadGame('g-bc')).toEqual(
          game('g-bc', { startedAt: NOW + 2 * MIN, seats: [person('p1', 'BHandle', 's_game_b'), person('p2', 'CHandle', 's_game_c')], events: [{ kind: 'removed', seat: 'p2', how: 'vote', at: NOW + 4 * MIN }] }),
        );
        expect(ab).toMatchObject({ id: 'g-ab', roomId: 'ROOM-g-ab', endedAt: null, keepUntil: NOW + 5 * MIN + 7 * DAY, cut: false });
        // both seats of one person in a game go
        const late = games(s).loadGame('g-a-late')!;
        expect(late.seats.map((x) => [x.handle, x.subject, x.erased === true])).toEqual([
          ['[erased]', null, true],
          ['[erased]', null, true],
          ['CHandle', 's_game_c', false],
        ]);
        // the winner mark is not an identity: it stays on the blanked seat
        expect(late.seats[0]?.won).toBe(true);
      });

      it('the person is found in no game afterwards, and the others are still found', async () => {
        const s = make();
        await seed(s);
        expect(ids(games(s).listGamesBySubject('s_game_a'))).toEqual(['g-a-late', 'g-ab']);
        s.eraseSubjects(plan());
        expect(games(s).listGamesBySubject('s_game_a')).toEqual([]);
        expect(ids(games(s).listGamesBySubject('s_game_b'))).toEqual(['g-bc', 'g-ab']);
        // the game is still listed by its room: the timeline keeps its place
        expect(ids(games(s).listGames({ roomId: 'ROOM-g-ab' }))).toEqual(['g-ab']);
      });

      it.each(['none', 'safety'] as const)('an erase (%s) counts the games it changed under game_records', async (mode) => {
        const s = make();
        await seed(s);
        const counts = s.eraseSubjects(plan({ mode }));
        expect(counts.removed.game_records).toBe(2);
      });

      it('an erase through an alias set works the same (every merged subject)', async () => {
        const s = make();
        await seed(s);
        await s.saveSubject({ id: 's_game_a2', createdAt: NOW - 100 * DAY, mergedInto: null });
        await s.markMerged('s_game_a2', 's_game_a');
        games(s).insertGame(game('g-a2', { seats: [person('p1', 'A2Handle', 's_game_a2')] }));
        const counts = s.eraseSubjects(plan());
        expect(counts.removed.game_records).toBe(3);
        expect(games(s).loadGame('g-a2')?.seats[0]).toMatchObject({ handle: '[erased]', subject: null, erased: true });
        expect(games(s).listGamesBySubject(['s_game_a', 's_game_a2'])).toEqual([]);
      });

      it('a dry run counts what a real erase would and writes nothing', async () => {
        const s = make();
        await seed(s);
        const before = ['g-ab', 'g-bc', 'g-a-late'].map((id) => games(s).loadGame(id));
        const preview = s.eraseSubjects(plan({ dryRun: true }));
        expect(['g-ab', 'g-bc', 'g-a-late'].map((id) => games(s).loadGame(id))).toEqual(before);
        expect(ids(games(s).listGamesBySubject('s_game_a'))).toEqual(['g-a-late', 'g-ab']);
        expect(preview.removed.game_records).toBe(2);
        expect(s.eraseSubjects(plan())).toEqual(preview);
      });

      it('an erase of a person who is in no game changes none and counts none', async () => {
        const s = make();
        await seed(s);
        await s.saveSubject({ id: 's_game_z', createdAt: NOW, mergedInto: null });
        const before = ['g-ab', 'g-bc', 'g-a-late'].map((id) => games(s).loadGame(id));
        const counts = s.eraseSubjects(plan({ subjects: ['s_game_z'] }));
        expect(counts.removed.game_records).toBeUndefined();
        expect(['g-ab', 'g-bc', 'g-a-late'].map((id) => games(s).loadGame(id))).toEqual(before);
      });

      it('an erase twice counts nothing the second time', async () => {
        const s = make();
        await seed(s);
        s.eraseSubjects(plan());
        expect(s.eraseSubjects(plan({ receiptId: 'e_game2' })).removed.game_records).toBeUndefined();
      });

      it('after an erase no id and no handle of the person is anywhere in the store', async () => {
        if (dump === undefined) return;
        const s = make();
        await seed(s);
        s.eraseSubjects(plan());
        const all = dump(s);
        for (const bad of ['s_game_a', 'AHandle', 'AHandle2']) expect(all, bad).not.toContain(bad);
        expect(all).toContain('BHandle');
        expect(all).toContain('s_game_b');
      });

      it('an export lists the games the person sat in, newest first: when it began and ended, their seat and how it ended', async () => {
        const s = make();
        await seed(s);
        const out = s.exportSubjects(['s_game_a']);
        expect(out.games).toEqual([
          { startedAt: NOW + 9 * MIN, endedAt: NOW + 10 * MIN, seat: 'p1', outcome: 'won' },
          { startedAt: NOW + 9 * MIN, endedAt: NOW + 10 * MIN, seat: 'p2', outcome: 'played' },
          { startedAt: NOW + 1 * MIN, endedAt: null, seat: 'p1', outcome: 'left' },
        ]);
      });

      it('an export of a person who was removed says how; one who sat in one game of three lists only that one', async () => {
        const s = make();
        await seed(s);
        expect(s.exportSubjects(['s_game_c']).games).toEqual([
          { startedAt: NOW + 9 * MIN, endedAt: NOW + 10 * MIN, seat: 'p3', outcome: 'played' },
          { startedAt: NOW + 2 * MIN, endedAt: null, seat: 'p2', outcome: 'removed_vote' },
        ]);
        expect(s.exportSubjects(['s_game_b']).games?.map((g) => [g.seat, g.outcome])).toEqual([
          ['p1', 'played'],
          ['p2', 'removed_host'],
        ]);
        await s.saveSubject({ id: 's_game_z', createdAt: NOW, mergedInto: null });
        expect(s.exportSubjects(['s_game_z']).games).toEqual([]);
        expect(s.exportSubjects(['s_nobody']).games).toEqual([]);
      });

      it('an export of an alias set reads the games of every alias', async () => {
        const s = make();
        await seed(s);
        await s.saveSubject({ id: 's_game_a2', createdAt: NOW - 100 * DAY, mergedInto: null });
        await s.markMerged('s_game_a2', 's_game_a');
        games(s).insertGame(game('g-a2', { startedAt: NOW + 20 * MIN, seats: [person('p5', 'A2Handle', 's_game_a2')], events: [] }));
        const out = s.exportSubjects(['s_game_a', 's_game_a2']);
        expect(out.games).toHaveLength(4);
        expect(out.games?.[0]).toEqual({ startedAt: NOW + 20 * MIN, endedAt: null, seat: 'p5', outcome: 'played' });
      });

      it('an export names no game id, room, tag, handle, scope or other player, and is not cut below the cap', async () => {
        const s = make();
        await seed(s);
        const out = s.exportSubjects(['s_game_a']);
        expect(out.truncated).not.toContain('games');
        const text = JSON.stringify(out.games);
        expect(text).not.toMatch(/ROOM-|ranked|Handle|g-ab|g-bc|g-a-late|s_game|Robo|snap-1/);
      });

      it('an export after an erase lists nothing', async () => {
        const s = make();
        await seed(s);
        s.eraseSubjects(plan());
        expect(s.exportSubjects(['s_game_a']).games ?? []).toEqual([]);
      });
    });

    // A chair that changed hands: the seat row names the person in it now, and `held` keeps the people who sat there before (with the time they were replaced), so the one who was reported
    // for leaving is still found, exported and erasable. Every subject that ever held a seat is in the lookup.
    describe('seat history (held)', () => {
      const A_HELD = { subject: 's_game_a', handle: 'AHandle', until: NOW + 3 * MIN };
      const history = (id: string, over: Partial<GameRow> = {}): GameRow =>
        game(id, {
          startedAt: NOW + MIN,
          seats: [person('p1', 'BHandle', 's_game_b', { held: [{ ...A_HELD }] }), person('p2', 'CHandle', 's_game_c')],
          events: [
            { kind: 'out', seat: 'p1', reason: 'left', at: NOW + 2 * MIN, connected: true },
            { kind: 'joined', seat: 'p1', at: NOW + 3 * MIN },
            { kind: 'removed', seat: 'p1', how: 'host', by: 'p2', at: NOW + 4 * MIN },
          ],
          ...over,
        });
      const seedHistory = async (s: Store): Promise<void> => {
        await seedPeople(s);
        games(s).insertGame(history('g-h'));
      };

      it('round-trips held on a seat, in order', () => {
        const s = games(make());
        const held = [A_HELD, { subject: null, handle: '[erased]', until: NOW + 3.5 * MIN }, { subject: 's_game_c', handle: 'CHandle', until: NOW + 3.6 * MIN }];
        s.insertGame(game('g1', { seats: [person('p1', 'BHandle', 's_game_b', { held })] }));
        expect(s.loadGame('g1')?.seats[0]).toEqual(person('p1', 'BHandle', 's_game_b', { held }));
      });

      it('a person who held a seat before is found, and so is the one who holds it now, once each', () => {
        const s = games(make());
        s.insertGame(history('g-h'));
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['g-h']);
        expect(ids(s.listGamesBySubject('s_game_b'))).toEqual(['g-h']);
        expect(ids(s.listGamesBySubject(['s_game_a', 's_game_b', 's_game_c']))).toEqual(['g-h']);
        expect(s.listGamesBySubject('s_game_z')).toEqual([]);
      });

      it('a held entry with no subject (an erased person) is nobody to find', () => {
        const s = games(make());
        s.insertGame(game('g1', { seats: [person('p1', 'BHandle', 's_game_b', { held: [{ subject: null, handle: '[erased]', until: NOW }] })] }));
        expect(ids(s.listGamesBySubject('s_game_b'))).toEqual(['g1']);
        expect(s.listGames({})).toHaveLength(1);
      });

      it('a person who sat in the chair twice, or in two chairs, is listed once', () => {
        const s = games(make());
        s.insertGame(
          game('g1', {
            seats: [person('p1', 'AHandle', 's_game_a', { held: [{ subject: 's_game_a', handle: 'AHandle', until: NOW + MIN }, { subject: 's_game_b', handle: 'BHandle', until: NOW + 2 * MIN }] }), person('p2', 'AHandle', 's_game_a')],
          }),
        );
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['g1']);
        expect(ids(s.listGamesBySubject('s_game_b'))).toEqual(['g1']);
      });

      it('keeps the lookup in step on update: a person pushed to held is still found, the new holder is found, and a held entry dropped is not', () => {
        const s = games(make());
        s.insertGame(game('g1', { seats: [person('p1', 'AHandle', 's_game_a'), person('p2', 'BHandle', 's_game_b')], events: [] }));
        s.updateGame('g1', (row) => {
          const seat = row.seats[0]!;
          seat.held = [{ subject: seat.subject, handle: seat.handle, until: NOW + MIN }];
          seat.subject = 's_game_c';
          seat.handle = 'CHandle';
          return row;
        });
        expect(ids(s.listGamesBySubject('s_game_a'))).toEqual(['g1']);
        expect(ids(s.listGamesBySubject('s_game_c'))).toEqual(['g1']);
        s.updateGame('g1', (row) => {
          delete row.seats[0]!.held;
          return row;
        });
        expect(s.listGamesBySubject('s_game_a')).toEqual([]);
        expect(ids(s.listGamesBySubject('s_game_c'))).toEqual(['g1']);
      });

      it('scope and the limit apply to a past holder as to anyone', () => {
        const s = games(make());
        s.insertGame(history('g-h', { scope: 'creator:alice' }));
        expect(ids(s.listGamesBySubject('s_game_a', ['creator:alice']))).toEqual(['g-h']);
        expect(s.listGamesBySubject('s_game_a', ['creator:bob'])).toEqual([]);
        expect(s.listGamesBySubject('s_game_a', [])).toEqual([]);
      });

      it('the lookup goes with the game: a purge leaves no past holder to find', () => {
        const s = games(make());
        s.insertGame(history('g-h'));
        expect(s.purgeGames(NOW + 30 * DAY)).toBe(1);
        expect(s.listGamesBySubject('s_game_a')).toEqual([]);
      });

      it('an erase of the past holder blanks the held entry (handle [erased], no subject), keeps the time, the current holder and every event, and counts the game', async () => {
        const s = make();
        await seedHistory(s);
        const counts = s.eraseSubjects(plan({ subjects: ['s_game_a'] }));
        expect(counts.removed.game_records).toBe(1);
        const g = games(s).loadGame('g-h')!;
        expect(g.seats[0]).toEqual(person('p1', 'BHandle', 's_game_b', { held: [{ subject: null, handle: '[erased]', until: NOW + 3 * MIN }] }));
        expect(g.seats[1]).toEqual(person('p2', 'CHandle', 's_game_c'));
        expect(g.events).toEqual(history('g-h').events);
        expect(games(s).listGamesBySubject('s_game_a')).toEqual([]);
        expect(ids(games(s).listGamesBySubject('s_game_b'))).toEqual(['g-h']);
        expect(s.exportSubjects(['s_game_a']).games ?? []).toEqual([]);
      });

      it('an erase of the past holder leaves no id and no handle of them in the store', async () => {
        const s = make();
        await seedHistory(s);
        s.eraseSubjects(plan({ subjects: ['s_game_a'] }));
        if (dump === undefined) return;
        const all = dump(s);
        expect(all).not.toContain('AHandle');
        expect(all).not.toContain('s_game_a');
        expect(all).toContain('BHandle');
      });

      it('an erase of the person in the chair now keeps the past holder, and a second erase of the past holder counts nothing', async () => {
        const s = make();
        await seedHistory(s);
        expect(s.eraseSubjects(plan({ subjects: ['s_game_b'] })).removed.game_records).toBe(1);
        const g = games(s).loadGame('g-h')!;
        expect(g.seats[0]).toEqual({ seatId: 'p1', handle: '[erased]', subject: null, bot: false, erased: true, held: [A_HELD] });
        expect(ids(games(s).listGamesBySubject('s_game_a'))).toEqual(['g-h']);
        expect(s.eraseSubjects(plan({ subjects: ['s_game_a'] })).removed.game_records).toBe(1);
        expect(s.eraseSubjects(plan({ subjects: ['s_game_a'] })).removed.game_records ?? 0).toBe(0);
      });

      it('one erase of a person who is both the past holder and the holder now counts the game once', async () => {
        const s = make();
        await seedPeople(s);
        games(s).insertGame(game('g1', { seats: [person('p1', 'AHandle', 's_game_a', { held: [{ subject: 's_game_a', handle: 'AHandle', until: NOW + MIN }] })], events: [] }));
        expect(s.eraseSubjects(plan()).removed.game_records).toBe(1);
        expect(games(s).loadGame('g1')?.seats[0]).toEqual({ seatId: 'p1', handle: '[erased]', subject: null, bot: false, erased: true, held: [{ subject: null, handle: '[erased]', until: NOW + MIN }] });
      });

      it('a dry run counts the past holder and writes nothing', async () => {
        const s = make();
        await seedHistory(s);
        const before = games(s).loadGame('g-h');
        expect(s.eraseSubjects(plan({ subjects: ['s_game_a'], dryRun: true })).removed.game_records).toBe(1);
        expect(games(s).loadGame('g-h')).toEqual(before);
        expect(ids(games(s).listGamesBySubject('s_game_a'))).toEqual(['g-h']);
      });

      it('an export lists the games a past holder sat in: their seat and how it ended before they were replaced', async () => {
        const s = make();
        await seedHistory(s);
        expect(s.exportSubjects(['s_game_a']).games).toEqual([{ startedAt: NOW + MIN, endedAt: null, seat: 'p1', outcome: 'left' }]);
        expect(s.exportSubjects(['s_game_b']).games).toEqual([{ startedAt: NOW + MIN, endedAt: null, seat: 'p1', outcome: 'removed_host' }]);
      });

      it('a past holder nothing ended is exported as replaced; one removed before the swap says how', async () => {
        const s = make();
        await seedPeople(s);
        games(s).insertGame(
          game('g1', {
            startedAt: NOW + MIN,
            seats: [person('p1', 'BHandle', 's_game_b', { held: [{ subject: 's_game_a', handle: 'AHandle', until: NOW + 3 * MIN }, { subject: 's_game_c', handle: 'CHandle', until: NOW + 6 * MIN }] })],
            events: [
              { kind: 'joined', seat: 'p1', at: NOW + 3 * MIN },
              { kind: 'removed', seat: 'p1', how: 'vote', at: NOW + 5 * MIN },
              { kind: 'joined', seat: 'p1', at: NOW + 6 * MIN },
            ],
          }),
        );
        expect(s.exportSubjects(['s_game_a']).games?.map((g) => g.outcome)).toEqual(['replaced']);
        expect(s.exportSubjects(['s_game_c']).games?.map((g) => g.outcome)).toEqual(['removed_vote']);
        expect(s.exportSubjects(['s_game_b']).games?.map((g) => g.outcome)).toEqual(['played']);
      });

      it('an export of a person in both roles lists both entries, and an export of an alias set reads the held aliases', async () => {
        const s = make();
        await seedPeople(s);
        await s.saveSubject({ id: 's_game_a2', createdAt: NOW - 100 * DAY, mergedInto: null });
        await s.markMerged('s_game_a2', 's_game_a');
        games(s).insertGame(game('g1', { startedAt: NOW + MIN, seats: [person('p1', 'AHandle', 's_game_a', { held: [{ subject: 's_game_a2', handle: 'A2', until: NOW + MIN }] })], events: [] }));
        expect(s.exportSubjects(['s_game_a', 's_game_a2']).games?.map((g) => g.outcome)).toEqual(['played', 'replaced']);
        expect(s.exportSubjects(['s_game_a2']).games?.map((g) => g.outcome)).toEqual(['replaced']);
      });

      it('the identity age-out keeps a person who only ever held a seat in a game record', async () => {
        const s = make() as Store & { purgeIdleSubjects?: (before: number) => number };
        if (typeof s.purgeIdleSubjects !== 'function') return;
        await seedHistory(s);
        await s.saveSubject({ id: 's_game_idle', createdAt: NOW - 100 * DAY, mergedInto: null });
        // s_game_a, s_game_b and s_game_c are named by the record (a only as a past holder); the idle one is not
        expect(s.purgeIdleSubjects(NOW - DAY)).toBe(1);
        expect((await s.loadSubjects()).subjects.map((x) => x.id).sort()).toEqual(['s_game_a', 's_game_b', 's_game_c']);
      });
    });
  });
}
