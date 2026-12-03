import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createChatwarden } from '@chatwarden/core';
import { openStore } from '../src/index.js';

// `cw.games` (the core service) over SqliteStore, end to end: the record, the chat snapshot taken inside the write (a nested savepoint), blip folding, the end, and the reads by person and scope.

it('a game is recorded, ended and read back through SqliteStore', async () => {
  const db = new DatabaseSync(':memory:');
  const store = openStore({ db });
  const clock = { t: 1_800_000_000_000, now() { return this.t; } };
  const cw = await createChatwarden({ store, secret: 'sqlite-games', platform: { identify: (c) => c as never }, clock, retention: false });
  cw.rooms.seat('r', 'p1', { clientKey: 'k1' }, 'Zorbak', { scope: 'creator:alice' });
  cw.rooms.seat('r', 'p2', { clientKey: 'k2' }, 'Vlemmo');
  cw.rooms.seat('r', 'p3', { clientKey: 'k3' }, 'Quissel');
  cw.chat.accept('r', 'p1', 'zorbak hi');
  const id = cw.games.start('r', { bots: [{ seatId: 'b1', handle: 'Bot' }] })!;
  expect(id).toBeTruthy();
  expect(cw.games.note('r', { kind: 'vote_started', vote: 'v', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] })).toBe(true);
  expect(cw.games.note('r', { kind: 'ballot', vote: 'v', seat: 'p1', allow: true })).toBe(true);
  expect(cw.games.note('r', { kind: 'vote_ended', vote: 'v', result: 'passed' })).toBe(true);
  expect(cw.games.note('r', { kind: 'removed', seat: 'p2', how: 'vote' })).toBe(true);
  expect(cw.games.note('r', { kind: 'disconnected', seat: 'p3' })).toBe(true);
  clock.t += 5000;
  expect(cw.games.note('r', { kind: 'reconnected', seat: 'p3' })).toBe(true);
  expect(cw.games.note('r', { kind: 'removed', seat: 'Vlemmo', how: 'host' })).toBe(false);
  expect(cw.games.end('r', { winners: ['p1'] })).toBe(true);
  const rec = cw.games.get(id)!;
  expect(rec.seats.map((s) => [s.seatId, s.outcome, s.blips])).toEqual([['p1', 'won', 0], ['p2', 'removed_vote', 0], ['p3', 'played', 1], ['b1', 'played', 0]]);
  expect(rec.events.map((e) => e.kind)).toEqual(['vote_started', 'ballot', 'vote_ended', 'removed']);
  expect((rec.events[0] as { snapshot?: string | null }).snapshot).toBeTruthy();
  expect(cw.games.list({ subject: rec.seats[0]!.subject! }).map((g) => g.id)).toEqual([id]);
  expect(cw.games.list({ scope: ['creator:alice'] })).toHaveLength(1);
  expect(cw.games.list({ scope: ['creator:bob'] })).toEqual([]);
  expect(JSON.stringify(db.prepare('SELECT events_json FROM kit_games').all())).not.toMatch(/Zorbak|Vlemmo|Quissel/);
});

it('the chat of a game over SqliteStore reads [erased] for an erased person: no subject in people, no handle, no text', async () => {
  const db = new DatabaseSync(':memory:');
  const store = openStore({ db });
  const clock = { t: 1_800_000_000_000, now() { return this.t; } };
  const cw = await createChatwarden({ store, secret: 'sqlite-games-chat', platform: { identify: (c) => c as never }, clock, retention: false });
  cw.rooms.seat('r', 'p1', { clientKey: 'k1' }, 'Zorbak');
  cw.rooms.seat('r', 'p2', { clientKey: 'k2' }, 'Vlemmo');
  cw.rooms.seat('r', 'p3', { clientKey: 'k3' }, 'Quissel');
  const [s1, s2] = [cw.rooms.subjectAt('r', 'p1')!, cw.rooms.subjectAt('r', 'p2')!];
  const id = cw.games.start('r')!;
  cw.chat.accept('r', 'p1', 'zorbak first');
  clock.t += 6000;
  cw.chat.accept('r', 'p2', 'vlemmo second');
  expect(cw.games.note('r', { kind: 'removed', seat: 'p3', how: 'host' })).toBe(true);
  const snap = (cw.games.get(id)!.events[0] as { snapshot: string }).snapshot;
  expect(cw.games.chat(id, snap)!.people).toEqual([s1, s2]);
  await cw.privacy.erase(s2, { keep: 'none', actor: 'owner_ann' });
  const chat = cw.games.chat(id, snap)!;
  expect(chat.people).toEqual([s1]);
  expect(JSON.stringify(chat)).not.toMatch(new RegExp(`${s2}|Vlemmo|vlemmo second`));
  expect(chat.lines.map((l) => [l.raw, l.p])).toEqual([['zorbak first', 0], ['[erased]', null]]);
  expect(chat.lines[1]).toMatchObject({ seatId: '', handle: '' });
  expect(JSON.stringify(db.prepare('SELECT excerpt_json, people_json FROM kit_evidence_snapshots').all())).not.toMatch(new RegExp(`${s2}|Vlemmo|vlemmo second`));
});
