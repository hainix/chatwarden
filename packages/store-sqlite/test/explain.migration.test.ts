import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { NoticeRow } from '@chatwarden/core';
import { MIGRATIONS, openStore } from '../src/index.js';

// Migration 31 (release 0.4.0, notice explanation): `kit_notices.explain`, the id of what the player is told happened and what to do next time. A version of its own
// because migration 30 already reached an adopter's production database in 0.4.0-pre.0. Additive: NULL on every existing row, and no CHECK, so a later id needs no migration.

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
const UP_TO_30 = MIGRATIONS.filter((m) => m.version <= 30);
const M31 = MIGRATIONS.find((m) => m.version === 31);
const columns = (db: DatabaseSync, table: string) => db.prepare(`PRAGMA table_info(${table})`).all().map((r) => ({ name: String(r.name), type: String(r.type), notnull: Number(r.notnull), dflt: r.dflt_value }));

/** A notice written the way a version 30 database holds it. */
const rawNotice = (db: DatabaseSync, id: string): void => {
  db.prepare(
    `INSERT INTO kit_notices (id, subject_id, group_id, kind, rule, until, ref_code, excerpt_json, created_at, acked_at, withdrawn_at, evidence) VALUES (?, 's_a', 'g1', 'warning', '6', NULL, 'M-AAAAA', '[]', ?, NULL, NULL, 'play')`,
  ).run(id, NOW);
};

const notice = (id: string, over: Partial<NoticeRow> = {}): NoticeRow => ({
  id,
  subject: 's_a',
  groupId: 'g1',
  kind: 'warning',
  rule: '6',
  until: null,
  refCode: 'M-AAAAA',
  excerpt: [],
  createdAt: NOW,
  ackedAt: null,
  withdrawnAt: null,
  ...over,
});

describe('migration 31: kit_notices.explain', () => {
  it('follows 30 with no gap and is the notice explanation block', () => {
    expect(M31).toBeDefined();
    expect(MIGRATIONS.map((m) => m.version)).toEqual(Array.from({ length: MIGRATIONS.length }, (_, i) => i + 1));
    expect(M31?.sql ?? '').toMatch(/-- Block 1 \(notice explanation\)/);
  });

  it('a fresh database has a nullable TEXT column with no default and no CHECK, after evidence', () => {
    const db = memDb();
    openStore({ db });
    const cols = columns(db, 'kit_notices');
    expect(cols.map((c) => c.name).slice(-2)).toEqual(['evidence', 'explain']);
    expect(cols.at(-1)).toEqual({ name: 'explain', type: 'TEXT', notnull: 0, dflt: null });
    expect(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'kit_notices'").get()?.sql)).not.toMatch(/explain[^,]*CHECK/i);
  });

  it('a version 30 database with notices upgrades: every row is untouched and reads without an explanation', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_30 });
    rawNotice(db, 'n1');
    rawNotice(db, 'n2');
    old.close();
    const before = db.prepare('SELECT id, kind, rule, evidence, excerpt_json FROM kit_notices ORDER BY id').all();
    const store = openStore({ db });
    expect(store.schemaVersion()).toBe(MIGRATIONS.length);
    expect(db.prepare('SELECT explain FROM kit_notices ORDER BY id').all().map((r) => r.explain)).toEqual([null, null]);
    expect(db.prepare('SELECT id, kind, rule, evidence, excerpt_json FROM kit_notices ORDER BY id').all()).toEqual(before);
    for (const r of store.loadNotices(['s_a'])) {
      expect(r).not.toHaveProperty('explain');
      expect(r.evidence).toBe('play');
    }
    store.close();
  });

  it('a failing statement appended to 31 leaves the database at 30 with no column and the rows intact', () => {
    const db = memDb();
    const old = openStore({ db, migrations: UP_TO_30 });
    rawNotice(db, 'n1');
    old.close();
    const broken = [...UP_TO_30, { version: 31, sql: `${M31?.sql ?? ''}\nINSERT INTO no_such_table VALUES (1);` }];
    expect(() => openStore({ db, migrations: broken })).toThrow();
    expect(openStore({ db, migrations: UP_TO_30 }).schemaVersion()).toBe(30);
    expect(columns(db, 'kit_notices').map((c) => c.name)).not.toContain('explain');
    expect(db.prepare('SELECT COUNT(*) AS n FROM kit_notices').get()).toEqual({ n: 1 });
  });
});

describe('the store writes and reads the explanation', () => {
  it('insertNotice stores it as given and a read gives it back; none is NULL and no key', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertNotice(notice('n-afk', { explain: 'afk', evidence: 'play' }));
    store.insertNotice(notice('n-none'));
    expect(db.prepare('SELECT id, explain FROM kit_notices ORDER BY id').all().map((r) => [r.id, r.explain])).toEqual([
      ['n-afk', 'afk'],
      ['n-none', null],
    ]);
    expect(store.loadNotice?.('n-afk')).toMatchObject({ explain: 'afk', evidence: 'play' });
    expect(store.loadNotice?.('n-none')).not.toHaveProperty('explain');
    expect(store.loadNotices(['s_a']).map((r) => r.explain)).toEqual(['afk', undefined]);
  });

  it('an id this version does not know is kept as it is (a newer kit wrote it); an empty value reads as none', () => {
    const db = memDb();
    const store = openStore({ db });
    store.insertNotice(notice('n1', { explain: 'from_a_newer_kit' }));
    expect(store.loadNotice?.('n1')?.explain).toBe('from_a_newer_kit');
    db.prepare("UPDATE kit_notices SET explain = ''").run();
    expect(store.loadNotice?.('n1')).not.toHaveProperty('explain');
  });
});
