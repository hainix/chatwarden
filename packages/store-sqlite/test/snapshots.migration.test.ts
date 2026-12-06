import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { EvidenceSnapshotRow, StoredReport } from '@chatwarden/core';
import { MIGRATIONS, openStore } from '../src/index.js';
import { insertOldReport } from './oldRows.js';

// Migration 29 (release 0.3.0), Block 1 (evidence snapshots): `kit_evidence_snapshots`, a copy of a room's evidence buffer taken at a moment that matters. It is the first block
// of the release's one migration; every later task appends a labelled block to it. Additive: a new table and nothing touched. Block 2 (reports after the game) adds
// `kit_reports.filed_after`, the room time of a report filed after the game, NULL on every other row.

const NOW = 1_800_000_000_000;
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
const UP_TO_28 = MIGRATIONS.slice(0, 28);
const M29 = MIGRATIONS.find((m) => m.version === 29);
const columns = (db: DatabaseSync, table: string) => db.prepare(`PRAGMA table_info(${table})`).all().map((r) => ({ name: String(r.name), type: String(r.type), notnull: Number(r.notnull), pk: Number(r.pk) }));

const snap = (id: string, over: Partial<EvidenceSnapshotRow> = {}): EvidenceSnapshotRow => ({
  id,
  roomId: 'room-1',
  createdAt: NOW,
  excerpt: [{ lineId: '1', ts: NOW, seatId: 'p1', handle: 'Fenrisk', raw: 'zorbak', delivered: 'zorbak', blocked: false, audience: null, p: 0 }],
  people: ['s_a'],
  tags: { mode: 'ranked' },
  ...over,
});

describe('migration 29: kit_evidence_snapshots', () => {
  it('is the release 0.3.0 migration, the only one after 28, and the versions run 1..N without a gap', () => {
    expect(M29).toBeDefined();
    expect(MIGRATIONS.filter((m) => m.version > 28 && m.version < 30).map((m) => m.version)).toEqual([29]);
    expect(MIGRATIONS.map((m) => m.version)).toEqual(Array.from({ length: MIGRATIONS.length }, (_, i) => i + 1));
    expect(M29?.sql ?? '').toMatch(/-- Block 1 \(evidence snapshots\)/);
  });

  it('a fresh database has the table with its columns, the id as the key and the NOT NULL ones', () => {
    const db = memDb();
    openStore({ db });
    expect(columns(db, 'kit_evidence_snapshots')).toEqual([
      { name: 'id', type: 'TEXT', notnull: 0, pk: 1 },
      { name: 'room_id', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'created_at', type: 'INTEGER', notnull: 1, pk: 0 },
      { name: 'excerpt_json', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'people_json', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'tags_json', type: 'TEXT', notnull: 1, pk: 0 },
    ]);
  });

  it('has an index on created_at, which serves the retention delete', () => {
    const db = memDb();
    openStore({ db });
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'kit_evidence_snapshots'").all().map((r) => String(r.name));
    expect(idx).toContain('kit_evidence_snapshots_by_created');
    const plan = db.prepare('EXPLAIN QUERY PLAN DELETE FROM kit_evidence_snapshots WHERE created_at < ?').all(NOW).map((r) => String(r.detail)).join(' ');
    expect(plan).toContain('kit_evidence_snapshots_by_created');
  });

  it('a version 28 database upgrades: nothing is touched, the table starts empty and the store works', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_28 });
    old.close();
    const tablesBefore = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => String(r.name));
    expect(tablesBefore).not.toContain('kit_evidence_snapshots');
    const store = openStore({ db });
    expect(store.schemaVersion()).toBe(MIGRATIONS.at(-1)?.version);
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_evidence_snapshots').get()).toEqual({ n: 0 });
    expect(store.insertEvidenceSnapshot?.(snap('s1'))).toBe(true);
    store.close();
  });

  it('a failing statement appended to 29 leaves the database at 28 with no table', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_28 });
    old.close();
    const broken = [...UP_TO_28, { version: 29, sql: `${M29?.sql ?? ''}\nINSERT INTO no_such_table VALUES (1);` }];
    expect(() => openStore({ db, migrations: broken })).toThrow();
    expect(openStore({ db, migrations: UP_TO_28 }).schemaVersion()).toBe(28);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'kit_evidence_snapshots'").all()).toEqual([]);
    expect(openStore({ db }).schemaVersion()).toBe(MIGRATIONS.at(-1)?.version);
  });
});

describe('the store keeps snapshots in the table', () => {
  it('writes the excerpt, people and tags as JSON and reads them back', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertEvidenceSnapshot?.(snap('s1'));
    const r = db.prepare('SELECT * FROM kit_evidence_snapshots WHERE id = ?').get('s1')!;
    expect(r.room_id).toBe('room-1');
    expect(r.created_at).toBe(NOW);
    expect(JSON.parse(String(r.people_json))).toEqual(['s_a']);
    expect(JSON.parse(String(r.tags_json))).toEqual({ mode: 'ranked' });
    expect(JSON.parse(String(r.excerpt_json))).toHaveLength(1);
    expect(store.loadEvidenceSnapshot?.('s1')).toEqual(snap('s1'));
  });

  it('a damaged JSON value reads as an empty one and never throws', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertEvidenceSnapshot?.(snap('s1'));
    db.prepare("UPDATE kit_evidence_snapshots SET excerpt_json = 'not json', people_json = '{', tags_json = '[1]'").run();
    expect(store.loadEvidenceSnapshot?.('s1')).toEqual(snap('s1', { excerpt: [], people: [], tags: {} }));
  });

  it('refuses a created time that is not a finite number, as the other tables do, and keeps nothing', () => {
    const db = memDb();
    const store = openStore({ db });
    expect(() => store.insertEvidenceSnapshot?.(snap('s1', { createdAt: Number.NaN }))).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_evidence_snapshots').get()).toEqual({ n: 0 });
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

describe('migration 29, Block 2 (reports after the game): kit_reports.filed_after', () => {
  it('is a labelled block of the same entry as block 1 (one migration for the release; 30 and 31 are release 0.4.0)', () => {
    expect(M29?.sql ?? '').toMatch(/-- Block 1 \(evidence snapshots\)/);
    expect(M29?.sql ?? '').toMatch(/-- Block 2 \(reports after the game\)/);
    expect(M29?.sql ?? '').toContain('ALTER TABLE kit_reports ADD COLUMN filed_after INTEGER;');
    expect(MIGRATIONS.find((m) => m.version === 32)).toBeUndefined();
  });

  it('a fresh database has a nullable INTEGER column with no default and no CHECK', () => {
    const db = memDb();
    openStore({ db });
    const col = columns(db, 'kit_reports').find((c) => c.name === 'filed_after');
    expect(col).toEqual({ name: 'filed_after', type: 'INTEGER', notnull: 0, pk: 0 });
    expect(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'kit_reports'").get()?.sql)).not.toMatch(/filed_after[^,]*(CHECK|DEFAULT)/i);
  });

  it('a version 28 database with reports upgrades: every row is untouched and reads filedAfter null', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_28 });
    insertOldReport(db, oldReport('r1', 1));
    insertOldReport(db, oldReport('r2', 2));
    old.close();
    const before = db.prepare('SELECT id, room_id, reporter_subject, excerpt_json FROM kit_reports ORDER BY id').all();
    const store = openStore({ db });
    expect(db.prepare('SELECT filed_after FROM kit_reports ORDER BY id').all().map((r) => r.filed_after)).toEqual([null, null]);
    expect(db.prepare('SELECT id, room_id, reporter_subject, excerpt_json FROM kit_reports ORDER BY id').all()).toEqual(before);
    expect(store.loadReport('r1')?.filedAfter).toBeNull();
    store.close();
  });

  it('a failing statement appended to 29 leaves a version 28 database without the column or the table', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_28 });
    insertOldReport(db, oldReport('r1', 1));
    old.close();
    const broken = [...UP_TO_28, { version: 29, sql: `${M29?.sql ?? ''}
INSERT INTO no_such_table VALUES (1);` }];
    expect(() => openStore({ db, migrations: broken })).toThrow();
    expect(columns(db, 'kit_reports').map((c) => c.name)).not.toContain('filed_after');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'kit_evidence_snapshots'").all()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_reports').get()).toEqual({ n: 1 });
  });

  it('the store writes the room time and reads it back; a non-number is refused by the store, not stored as NULL', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertReport({ ...oldReport('r1', 1), filedAfter: NOW - 5 });
    store.insertReport({ ...oldReport('r2', 2) });
    expect(db.prepare('SELECT id, filed_after FROM kit_reports ORDER BY id').all().map((r) => [r.id, r.filed_after])).toEqual([['r1', NOW - 5], ['r2', null]]);
    expect(() => store.insertReport({ ...oldReport('r3', 3), filedAfter: Number.NaN })).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_reports').get()).toEqual({ n: 2 });
  });
});
