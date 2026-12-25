import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, openStore } from '../src/index.js';

// Migration 32 (release 0.4.0, automatic settling): one nullable column on the reports, the reporter-accuracy index made again with it, and two tables. Additive: every existing row stays as it is.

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
const UP_TO_31 = MIGRATIONS.filter((m) => m.version <= 31);
const M32 = MIGRATIONS.find((m) => m.version === 32);
const names = (db: DatabaseSync, type: string) => db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(type).map((r) => String(r.name));
const rawReport = (db: DatabaseSync, id: string): void => {
  db.prepare(
    `INSERT INTO kit_reports (id, created_at, room_id, tags_json, reporter_subject, reporter_seat, reporter_handle, target_subject, target_seat, target_handle, category, excerpt_json, people_json, status)
     VALUES (?, 1, ?, '{}', 's_r', 'p1', 'Tarvo', 's_t', 'p2', 'Snerp', 'other', '[]', '[]', 'dismissed')`,
  ).run(id, `room-${id}`);
};

describe('migration 32: automatic settling', () => {
  it('an existing database upgrades: every report reads as decided by a person', () => {
    const db = memDb();
    openStore({ db, migrations: UP_TO_31 });
    rawReport(db, 'r1');
    expect(names(db, 'table')).not.toContain('kit_settles');
    const store = openStore({ db });
    expect(store.loadReport('r1')).not.toHaveProperty('settled');
    expect(store.reporterOutcomes(['s_r'], 0)).toMatchObject([{ noAction: 1 }]);
    expect(store.settleLanes()).toEqual([]);
    for (const t of ['kit_settles', 'kit_settle_lanes']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
  });

  it('holds only what it should: the CHECKs refuse an unknown lane, mode, state and mark', () => {
    const db = memDb();
    openStore({ db });
    rawReport(db, 'r1');
    expect(() => db.prepare("UPDATE kit_reports SET settled = 'person' WHERE id = 'r1'").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO kit_settle_lanes VALUES ('ai', 'act', NULL, 1, 'x', 1)").run()).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO kit_settles (report_id, lane, rule, state, at) VALUES ('r1', 'ai', 'ai', 'sanctioned', 1)").run()).toThrow(/CHECK/);
    const cols = db.prepare("SELECT name FROM pragma_table_info('kit_settles')").all().map((r) => String(r.name));
    expect(cols.some((c) => /subject|handle|text|line/.test(c))).toBe(false);
  });

  it('the settled list and the counts read their own indexes', () => {
    const db = memDb();
    openStore({ db });
    const plan = (sql: string, ...args: Array<string | number>) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => String(r.detail)).join(' | ');
    expect(plan('SELECT * FROM kit_reports WHERE settled IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 50')).toMatch(/kit_reports_settled/);
    expect(plan('SELECT * FROM kit_settles WHERE lane = ? AND at >= ?', 'ai', 1)).toMatch(/kit_settles_by_lane/);
  });

  it('a failure anywhere leaves version 31 as it was', () => {
    const db = memDb();
    openStore({ db, migrations: UP_TO_31 });
    expect(() => openStore({ db, migrations: [...UP_TO_31, { version: 32, sql: `${M32?.sql ?? ''}\nINSERT INTO no_such_table VALUES (1);` }] })).toThrow();
    expect(names(db, 'table')).not.toContain('kit_settles');
    expect(names(db, 'index')).toContain('kit_reports_by_reporter_outcome_overturned');
  });
});
