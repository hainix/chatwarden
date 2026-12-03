import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createChatwarden } from '@chatwarden/core';
import { openStore } from '../src/index.js';

// Reports carry the game (0.4.0), end to end over SqliteStore: `kit_reports.game_id` is written and read back, the citation lands in the same transaction as the report, and a report filed from the
// record (the game form of `submitAfter`) reads the chat snapshot the kit took at the removal.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const MIN = 60_000;

async function kit() {
  const db = new DatabaseSync(':memory:');
  const store = openStore({ db });
  const clock = { t: NOW, now() { return this.t; } };
  const cw = await createChatwarden({ store, secret: 'sqlite-game-reports', platform: { identify: (c) => c as never }, clock, retention: false });
  return { db, store, clock, cw };
}

it('a live report stores the current game and cites it; a room with no game stores null', async () => {
  const { db, store, cw } = await kit();
  cw.rooms.seat('r', 'p1', { clientKey: 'k1' }, 'Zorbak');
  cw.rooms.seat('r', 'p2', { clientKey: 'k2' }, 'Vlemmo');
  cw.rooms.seat('bare', 'p1', { clientKey: 'k3' }, 'Quissel');
  cw.rooms.seat('bare', 'p2', { clientKey: 'k4' }, 'Drakkuun');
  const id = cw.games.start('r')!;
  const a = await cw.reports.submit({ roomId: 'r', reporterSeat: 'p1', targetSeat: 'p2' });
  const b = await cw.reports.submit({ roomId: 'bare', reporterSeat: 'p1', targetSeat: 'p2' });
  expect(a.ok && b.ok).toBe(true);
  expect(store.loadReport((a as { reportId: string }).reportId)?.gameId).toBe(id);
  expect(store.loadReport((b as { reportId: string }).reportId)?.gameId).toBeNull();
  expect(db.prepare('SELECT keep_until FROM kit_games WHERE id = ?').get(id)).toEqual({ keep_until: NOW + 90 * DAY });
  expect(db.prepare('SELECT COUNT(*) AS n FROM kit_reports WHERE game_id IS NULL').get()).toEqual({ n: 1 });
});

it('a failed citation takes the report back with it (one transaction)', async () => {
  const { db, store, cw } = await kit();
  cw.rooms.seat('r', 'p1', { clientKey: 'k1' }, 'Zorbak');
  cw.rooms.seat('r', 'p2', { clientKey: 'k2' }, 'Vlemmo');
  cw.games.start('r');
  store.citeGame = () => {
    throw new Error('disk full');
  };
  expect(await cw.reports.submit({ roomId: 'r', reporterSeat: 'p1', targetSeat: 'p2' })).toEqual({ ok: false, refused: 'off' });
  expect(db.prepare('SELECT COUNT(*) AS n FROM kit_reports').get()).toEqual({ n: 0 });
});

it('the game form files from the record: the person at the seat then, the snapshot nearest before, the game id, the citation', async () => {
  const { db, store, clock, cw } = await kit();
  cw.rooms.seat('r', 'p1', { clientKey: 'k1' }, 'Zorbak', { scope: 'creator:alice' });
  cw.rooms.seat('r', 'p2', { clientKey: 'k2' }, 'Vlemmo');
  cw.rooms.seat('r', 'p3', { clientKey: 'k3' }, 'Quissel');
  const id = cw.games.start('r')!;
  const p1 = cw.rooms.subjectAt('r', 'p1')!;
  const p2 = cw.rooms.subjectAt('r', 'p2')!;
  cw.chat.accept('r', 'p2', 'vlemmo says a thing');
  clock.t += MIN;
  cw.games.note('r', { kind: 'removed', seat: 'p1', how: 'host' });
  clock.t += MIN;
  cw.rooms.seat('r', 'p2', { clientKey: 'k-new' }, 'Fenrisk');
  cw.games.note('r', { kind: 'joined', seat: 'p2' });
  cw.chat.accept('r', 'p3', 'quissel later');
  cw.rooms.close('r');
  const res = await cw.reports.submitAfter({ gameId: id, reporter: { subject: p1 }, targetSeat: 'p2' } as never);
  expect(res).toMatchObject({ ok: true });
  const r = store.loadReport((res as { reportId: string }).reportId)!;
  expect(r).toMatchObject({ roomId: 'r', reporterSubject: p1, targetSubject: p2, targetHandle: 'Vlemmo', gameId: id, filedAfter: NOW + MIN, scope: 'creator:alice' });
  expect(r.excerpt.map((l) => l.raw)).toEqual(['vlemmo says a thing']);
  expect(db.prepare('SELECT keep_until FROM kit_games WHERE id = ?').get(id)).toEqual({ keep_until: NOW + 2 * MIN + 90 * DAY });
  expect(cw.reports.get((res as { reportId: string }).reportId)).toMatchObject({ game: { id } });
});
