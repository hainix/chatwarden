import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { GameRow, StoredReport } from '@chatwarden/core';
import { MIGRATIONS, openStore } from '../src/index.js';
import * as G from '../src/games.js';
import { insertOldReport } from './oldRows.js';

// Migration 30 (release 0.4.0), Block 1 (game records): `kit_games`, the record of what a game's server witnessed, and `kit_game_seats`, the seats that hold a person, indexed by subject.
// Block 2 (reports carry the game) adds `kit_reports.game_id`, NULL on every existing row. One migration for the release; every later task appends a labelled block to it. Additive.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
});
const memDb = (): DatabaseSync => {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  return db;
};
const UP_TO_29 = MIGRATIONS.slice(0, 29);
const M30 = MIGRATIONS.find((m) => m.version === 30);
const columns = (db: DatabaseSync, table: string) => db.prepare(`PRAGMA table_info(${table})`).all().map((r) => ({ name: String(r.name), type: String(r.type), notnull: Number(r.notnull), pk: Number(r.pk) }));
const indexes = (db: DatabaseSync, table: string): string[] => db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?").all(table).map((r) => String(r.name));
const plan = (db: DatabaseSync, sql: string, ...args: Array<string | number>): string => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => String(r.detail)).join(' | ');

const game = (id: string, over: Partial<GameRow> = {}): GameRow => ({
  id,
  roomId: 'room-1',
  scope: 'creator:alice',
  tags: { mode: 'ranked' },
  startedAt: NOW,
  endedAt: null,
  lastAt: NOW + 1000,
  keepUntil: NOW + 7 * DAY,
  seats: [
    { seatId: 'p1', handle: 'Fenrisk', subject: 's_a', bot: false },
    { seatId: 'p2', handle: 'Tarvo', subject: 's_b', bot: false, botSince: NOW + 5, blips: 1 },
    { seatId: 'p3', handle: 'Snerp', subject: null, bot: true },
  ],
  events: [{ kind: 'out', seat: 'p1', reason: 'left', at: NOW + 10, connected: true }],
  cut: false,
  ...over,
});

describe('migration 30: kit_games and kit_game_seats', () => {
  it('is the release 0.4.0 migration (31, the notice explanation, follows it in the same release), and the versions run 1..N without a gap', () => {
    expect(M30).toBeDefined();
    expect(MIGRATIONS.filter((m) => m.version > 29).map((m) => m.version)).toEqual([30, 31, 32]);
    expect(MIGRATIONS.map((m) => m.version)).toEqual(Array.from({ length: MIGRATIONS.length }, (_, i) => i + 1));
    expect(M30?.sql ?? '').toMatch(/-- Block 1 \(game records\)/);
    expect(M30?.sql ?? '').toMatch(/-- Block 2 \(reports carry the game\)/);
  });

  it('a fresh database has kit_games with its columns, the id as the key and the NOT NULL ones', () => {
    const db = memDb();
    openStore({ db });
    expect(columns(db, 'kit_games')).toEqual([
      { name: 'id', type: 'TEXT', notnull: 0, pk: 1 },
      { name: 'room_id', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'scope', type: 'TEXT', notnull: 0, pk: 0 },
      { name: 'tags_json', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'started_at', type: 'INTEGER', notnull: 1, pk: 0 },
      { name: 'ended_at', type: 'INTEGER', notnull: 0, pk: 0 },
      { name: 'last_at', type: 'INTEGER', notnull: 1, pk: 0 },
      { name: 'keep_until', type: 'INTEGER', notnull: 1, pk: 0 },
      { name: 'seats_json', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'events_json', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'cut', type: 'INTEGER', notnull: 1, pk: 0 },
      { name: 'activity', type: 'INTEGER', notnull: 1, pk: 0 },
      { name: 'waited', type: 'INTEGER', notnull: 1, pk: 0 },
    ]);
  });

  it('a fresh database has kit_game_seats keyed by game, seat and subject (everyone who ever held a seat has a row)', () => {
    const db = memDb();
    openStore({ db });
    expect(columns(db, 'kit_game_seats')).toEqual([
      { name: 'game_id', type: 'TEXT', notnull: 1, pk: 1 },
      { name: 'seat_id', type: 'TEXT', notnull: 1, pk: 2 },
      { name: 'subject', type: 'TEXT', notnull: 1, pk: 3 },
    ]);
  });

  it('indexes the seats by subject, and the games by room and start, by start and by keep_until', () => {
    const db = memDb();
    openStore({ db });
    expect(indexes(db, 'kit_game_seats')).toContain('kit_game_seats_by_subject');
    expect(indexes(db, 'kit_games')).toEqual(expect.arrayContaining(['kit_games_by_room', 'kit_games_by_started', 'kit_games_by_keep']));
    expect(plan(db, 'SELECT game_id FROM kit_game_seats WHERE subject = ?', 's_a')).toContain('kit_game_seats_by_subject');
    expect(plan(db, 'DELETE FROM kit_games WHERE keep_until < ?', NOW)).toContain('kit_games_by_keep');
    expect(plan(db, 'SELECT id FROM kit_games WHERE room_id = ? ORDER BY started_at DESC LIMIT 10', 'room-1')).toContain('kit_games_by_room');
    expect(plan(db, 'SELECT id FROM kit_games ORDER BY started_at DESC, id DESC LIMIT 10')).toContain('kit_games_by_started');
  });

  it('a version 29 database upgrades: nothing is touched, the tables start empty and the store works', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_29 });
    old.close();
    const tablesBefore = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => String(r.name));
    expect(tablesBefore).not.toContain('kit_games');
    expect(tablesBefore).not.toContain('kit_game_seats');
    const store = openStore({ db });
    expect(store.schemaVersion()).toBe(MIGRATIONS.at(-1)?.version);
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_games').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_game_seats').get()).toEqual({ n: 0 });
    expect(store.insertGame?.(game('g1'))).toBe(true);
    store.close();
  });

  it('a failing statement appended to 30 leaves the database at 29 with neither table nor column', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_29 });
    old.close();
    const broken = [...UP_TO_29, { version: 30, sql: `${M30?.sql ?? ''}\nINSERT INTO no_such_table VALUES (1);` }];
    expect(() => openStore({ db, migrations: broken })).toThrow();
    expect(openStore({ db, migrations: UP_TO_29 }).schemaVersion()).toBe(29);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('kit_games', 'kit_game_seats')").all()).toEqual([]);
    expect(columns(db, 'kit_reports').map((c) => c.name)).not.toContain('game_id');
    expect(openStore({ db }).schemaVersion()).toBe(MIGRATIONS.at(-1)?.version);
  });
});

const oldReport = (id: string, i: number): StoredReport => ({
  id,
  createdAt: NOW + i,
  roomId: `R${i}`,
  tags: {},
  reporterSubject: `s_r${i}`,
  reporterSeat: 'p1',
  reporterHandle: 'Rep',
  targetSubject: 's_t',
  targetSeat: 'p2',
  targetHandle: 'Tgt',
  category: 'spam',
  note: null,
  lineId: null,
  excerpt: [],
  people: [],
  status: 'open',
});

describe('migration 30, Block 2 (reports carry the game): kit_reports.game_id', () => {
  it('a fresh database has a nullable TEXT column with no default and no CHECK', () => {
    const db = memDb();
    openStore({ db });
    expect(columns(db, 'kit_reports').find((c) => c.name === 'game_id')).toEqual({ name: 'game_id', type: 'TEXT', notnull: 0, pk: 0 });
    expect(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'kit_reports'").get()?.sql)).not.toMatch(/game_id[^,]*(CHECK|DEFAULT)/i);
  });

  it('a version 29 database with reports upgrades: every row is untouched and game_id is NULL', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_29 });
    insertOldReport(db, oldReport('r1', 1));
    insertOldReport(db, oldReport('r2', 2));
    old.close();
    const before = db.prepare('SELECT id, room_id, reporter_subject, excerpt_json, filed_after FROM kit_reports ORDER BY id').all();
    const store = openStore({ db });
    expect(db.prepare('SELECT game_id FROM kit_reports ORDER BY id').all().map((r) => r.game_id)).toEqual([null, null]);
    expect(db.prepare('SELECT id, room_id, reporter_subject, excerpt_json, filed_after FROM kit_reports ORDER BY id').all()).toEqual(before);
    expect(store.loadReport('r1')).not.toBeNull();
    store.close();
  });
});

describe('migration 30: activity tracking (task 4)', () => {
  it('kit_games.activity is a NOT NULL integer that defaults to 0 (a record that does not track)', () => {
    const db = memDb();
    openStore({ db });
    expect(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'kit_games'").get()?.sql)).toMatch(/activity\s+INTEGER NOT NULL DEFAULT 0/);
  });

  it('kit_reports.activity_check is a nullable TEXT column with no default and no CHECK, in migration 30 itself (31 touches only kit_notices)', () => {
    const db = memDb();
    const store = openStore({ db });
    expect(columns(db, 'kit_reports').find((c) => c.name === 'activity_check')).toEqual({ name: 'activity_check', type: 'TEXT', notnull: 0, pk: 0 });
    expect(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'kit_reports'").get()?.sql)).not.toMatch(/activity_check[^,]*(CHECK|DEFAULT)/i);
    expect(MIGRATIONS.find((m) => m.version === 31)?.sql ?? '').not.toMatch(/kit_reports/);
    expect(store.schemaVersion()).toBe(MIGRATIONS.at(-1)?.version);
  });

  it('a version 29 database with reports upgrades: every row is untouched and activity_check is NULL', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_29 });
    insertOldReport(db, oldReport('r1', 1));
    old.close();
    const store = openStore({ db });
    expect(db.prepare('SELECT activity_check FROM kit_reports').all().map((r) => r.activity_check)).toEqual([null]);
    expect(store.loadReport('r1')?.activityCheck).toBeUndefined();
    store.close();
  });

  it('the activity mode is 0, 1 or 2, and waited is 0 or 1, both read back as the mode and the mark', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1', { activity: 'engine' }));
    store.insertGame?.(game('g2', { activity: true, waited: true }));
    store.insertGame?.(game('g3'));
    expect(db.prepare('SELECT id, activity, waited FROM kit_games ORDER BY id').all()).toEqual([
      { id: 'g1', activity: 2, waited: 0 },
      { id: 'g2', activity: 1, waited: 1 },
      { id: 'g3', activity: 0, waited: 0 },
    ]);
    expect(store.loadGame?.('g1')?.activity).toBe('engine');
    // an update writes the mark but never the mode
    store.updateGame?.('g1', (row) => ({ ...row, activity: true, waited: true }));
    expect(db.prepare('SELECT activity, waited FROM kit_games WHERE id = ?').get('g1')).toEqual({ activity: 2, waited: 1 });
    store.close();
  });

  it('the flag and the check are written as an integer and a JSON object', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1', { activity: true }));
    store.insertGame?.(game('g2'));
    expect(db.prepare('SELECT id, activity FROM kit_games ORDER BY id').all()).toEqual([
      { id: 'g1', activity: 1 },
      { id: 'g2', activity: 0 },
    ]);
    const check = { verdict: 'supports', why: 'left', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 70_000, window: { from: NOW, to: NOW + 70_000 } };
    store.insertReport({ ...oldReport('r1', 1), activityCheck: check as never });
    expect(JSON.parse(String(db.prepare('SELECT activity_check FROM kit_reports WHERE id = ?').get('r1')?.activity_check))).toEqual(check);
    expect(store.loadReport('r1')?.activityCheck).toEqual(check);
    store.close();
  });

  it('a damaged stored check reads as none, and never fails a read', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertReport(oldReport('r1', 1));
    for (const bad of ['{not json', 'null', '[]', '"x"', '{"verdict":"supports"}', '{"verdict":"supports","why":"idle","idleStretches":"3","longestIdleMs":0,"awayMs":0,"playedMs":0,"window":{"from":1,"to":2}}']) {
      db.prepare('UPDATE kit_reports SET activity_check = ? WHERE id = ?').run(bad, 'r1');
      expect(store.loadReport('r1')?.activityCheck, bad).toBeUndefined();
      expect(store.listReports({ limit: 5 })).toHaveLength(1);
    }
    store.close();
  });
});

describe('the store keeps games in the tables', () => {
  it('writes the row, the seats, the events and the tags as JSON, and reads them back', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1', { endedAt: NOW + 50, cut: true }));
    const r = db.prepare('SELECT * FROM kit_games WHERE id = ?').get('g1')!;
    expect(r.room_id).toBe('room-1');
    expect(r.scope).toBe('creator:alice');
    expect(r.started_at).toBe(NOW);
    expect(r.ended_at).toBe(NOW + 50);
    expect(r.last_at).toBe(NOW + 1000);
    expect(r.keep_until).toBe(NOW + 7 * DAY);
    expect(r.cut).toBe(1);
    expect(JSON.parse(String(r.tags_json))).toEqual({ mode: 'ranked' });
    expect(JSON.parse(String(r.seats_json))).toHaveLength(3);
    expect(JSON.parse(String(r.events_json))).toEqual([{ kind: 'out', seat: 'p1', reason: 'left', at: NOW + 10, connected: true }]);
    expect(store.loadGame?.('g1')).toEqual(game('g1', { endedAt: NOW + 50, cut: true }));
  });

  it('kit_game_seats holds only the seats that have a person, one row each', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1'));
    expect(db.prepare('SELECT game_id, seat_id, subject FROM kit_game_seats ORDER BY seat_id').all()).toEqual([
      { game_id: 'g1', seat_id: 'p1', subject: 's_a' },
      { game_id: 'g1', seat_id: 'p2', subject: 's_b' },
    ]);
  });

  it('an update rewrites the seat rows with the seats, and a purge deletes them with the game', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1'));
    store.updateGame?.('g1', (row) => ({ ...row, seats: [{ seatId: 'p1', handle: '[erased]', subject: null, bot: false, erased: true }, { seatId: 'p4', handle: 'Quissel', subject: 's_c', bot: false }] }));
    expect(db.prepare('SELECT seat_id, subject FROM kit_game_seats ORDER BY seat_id').all()).toEqual([{ seat_id: 'p4', subject: 's_c' }]);
    expect(store.purgeGames?.(NOW + 8 * DAY)).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_game_seats').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_games').get()).toEqual({ n: 0 });
  });

  it('a damaged JSON value reads as an empty one and never throws', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1'));
    db.prepare("UPDATE kit_games SET seats_json = 'not json', events_json = '{', tags_json = '[1]'").run();
    expect(store.loadGame?.('g1')).toEqual(game('g1', { seats: [], events: [], tags: {} }));
  });

  it('refuses a time that is not a finite number, as the other tables do, and keeps nothing', () => {
    const db = memDb();
    const store = openStore({ db });
    expect(() => store.insertGame?.(game('g1', { startedAt: Number.NaN }))).toThrow();
    expect(() => store.insertGame?.(game('g2', { keepUntil: Number.POSITIVE_INFINITY }))).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_games').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_game_seats').get()).toEqual({ n: 0 });
  });

  it('a game written with the same person on a seat twice in one record keeps one row for the pair', () => {
    const db = memDb();
    const store = openStore({ db });
    const dup = game('g1', { seats: [{ seatId: 'p1', handle: 'Fenrisk', subject: 's_a', bot: false }, { seatId: 'p1', handle: 'Tarvo', subject: 's_a', bot: false }] });
    expect(store.insertGame?.(dup)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_game_seats').get()).toEqual({ n: 1 });
  });

  it('kit_game_seats has a row for the person in a seat and one for each person who held it before; a held entry with no subject has none', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(
      game('g1', {
        seats: [
          {
            seatId: 'p1',
            handle: 'Fenrisk',
            subject: 's_a',
            bot: false,
            held: [{ subject: 's_b', handle: 'Tarvo', until: NOW + 5 }, { subject: null, handle: '[erased]', until: NOW + 6 }, { subject: 's_a', handle: 'Fenrisk', until: NOW + 7 }, { subject: 's_c', handle: 'Quissel', until: NOW + 8 }],
          },
        ],
      }),
    );
    expect(db.prepare('SELECT seat_id, subject FROM kit_game_seats ORDER BY subject').all()).toEqual([
      { seat_id: 'p1', subject: 's_a' },
      { seat_id: 'p1', subject: 's_b' },
      { seat_id: 'p1', subject: 's_c' },
    ]);
    // an update that drops a held entry drops its row
    store.updateGame?.('g1', (row) => {
      row.seats[0]!.held = [{ subject: 's_b', handle: 'Tarvo', until: NOW + 5 }];
      return row;
    });
    expect(db.prepare('SELECT subject FROM kit_game_seats ORDER BY subject').all()).toEqual([{ subject: 's_a' }, { subject: 's_b' }]);
    expect(store.listGamesBySubject?.('s_c')).toEqual([]);
    expect(plan(db, 'SELECT game_id FROM kit_game_seats WHERE subject = ?', 's_b')).toContain('kit_game_seats_by_subject');
  });

  it('lists through the indexes: the person lookup and the room list', () => {
    const db = memDb();
    const store = openStore({ db });
    for (let i = 0; i < 20; i++) store.insertGame?.(game(`g${i}`, { startedAt: NOW + i, seats: [{ seatId: 'p1', handle: 'Fenrisk', subject: i % 2 === 0 ? 's_a' : 's_b', bot: false }] }));
    expect(store.listGamesBySubject?.('s_a').length).toBe(10);
    expect(store.listGames?.({ roomId: 'room-1', limit: 3 }).map((g) => g.id)).toEqual(['g19', 'g18', 'g17']);
  });
});

// node:sqlite on Node 22.13 throws when more values are bound than a statement has placeholders, and numbered parameters count differently: every statement uses plain `?` and binds exactly as many.
describe('the game statements use plain ? placeholders, as many as they bind', () => {
  const placeholders = (sql: string): number => (sql.replace(/'[^']*'/g, '').match(/\?/g) ?? []).length;
  const EXPECTED: Record<string, number> = {
    GAME_INSERT_SQL: 13,
    GAME_SEAT_INSERT_SQL: 3,
    GAME_LOAD_SQL: 1,
    GAME_UPDATE_SQL: 12,
    GAME_SEATS_DELETE_SQL: 1,
    GAMES_PURGE_SEATS_SQL: 1,
    GAMES_PURGE_SQL: 1,
    GAME_CITE_SQL: 2,
  };

  it('every constant is pinned, with no numbered or named placeholder', () => {
    const constants = Object.entries(G).filter(([k, v]) => k.endsWith('_SQL') && typeof v === 'string') as Array<[string, string]>;
    expect(constants.map(([k]) => k).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [k, sql] of constants) {
      expect(placeholders(sql), k).toBe(EXPECTED[k]);
      expect(sql, k).not.toMatch(/\?\d/);
      expect(sql, k).not.toMatch(/\s[:@$][a-z]\w*/i);
    }
  });

  it('the list reads in every filter combination without a binding error, and the limit clamps', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertGame?.(game('g1'));
    for (const q of [{}, { roomId: 'room-1' }, { from: 0 }, { to: NOW * 2 }, { scope: ['creator:alice'] }, { roomId: 'room-1', from: 0, to: NOW * 2, scope: ['creator:alice'], limit: 7 }]) {
      expect(store.listGames?.(q).map((g) => g.id), JSON.stringify(q)).toEqual(['g1']);
    }
    // the person list builds its statement from fixed fragments: every combination binds exactly its placeholders
    for (const [scope, filter] of [
      [undefined, undefined],
      [null, {}],
      [['creator:alice'], undefined],
      [undefined, { roomId: 'room-1' }],
      [undefined, { from: 0, to: NOW * 2 }],
      [['creator:alice'], { roomId: 'room-1', from: 0, to: NOW * 2 }],
    ] as const) {
      expect(store.listGamesBySubject?.('s_a', scope as never, 7, filter as never).map((g) => g.id), JSON.stringify([scope, filter])).toEqual(['g1']);
    }
    expect(G.gameLimit(undefined)).toBe(50);
    expect(G.gameLimit(0)).toBe(1);
    expect(G.gameLimit(1000)).toBe(100);
    expect(G.gameLimit(2.9)).toBe(2);
    expect(G.gameLimit(Number.NaN)).toBe(50);
    expect(G.gameLimit('5')).toBe(50);
  });
});
