import { describe, expect, it } from 'vitest';
import type { KitResponse } from '../src/index.js';
import { PERMISSIONS, PERMISSION_KEYS } from '../src/index.js';
import { HOUR, MIN, errorOf, keysDeep, world } from './world.js';

// 0.4.0 task 5: the staff routes for game records. `games.view` (a moderator's) reads `GET /games`, `GET /games/:id`, `GET /games/:id/chat/:snap` and `GET /people/:ref/games`. All four are scope-aware (a
// scoped caller sees only the games stamped with a scope of theirs: 404 outside, absent from lists). The record and the chat are audited `game.view` (the game as target); no seat shows a raw subject id,
// only `person`, the staff ref the hub already links a Person page by. Synthetic names only.

type W = Awaited<ReturnType<typeof world>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = (res: KitResponse): Record<string, any> => res.body as Record<string, any>;

let n = 0;
const A = 'creator:alice';
const B = 'creator:bob';

interface Started {
  id: string;
  room: string;
  subjects: Record<string, string>;
}

/** A table of `seats` people (p1..), the first in a room tagged `scope` (null: no tag), and a game started on it. */
function startGame(w: W, o: { scope?: string | null; seats?: number; id?: string; activity?: boolean; bots?: boolean; p1Key?: string } = {}): Started {
  n += 1;
  const room = `games-room-${n}`;
  const seats = o.seats ?? 3;
  const subjects: Record<string, string> = {};
  const names = ['Zorbak', 'Vlemmo', 'Quissel', 'Drakkuun'];
  for (let i = 1; i <= seats; i += 1) {
    const tags = i === 1 && o.scope !== undefined && o.scope !== null ? { scope: o.scope } : undefined;
    w.cw.rooms.seat(room, `p${i}`, { clientKey: i === 1 && o.p1Key !== undefined ? o.p1Key : `games-key-${n}-${i}-aaaaaaaaaaaa`, ip: `203.0.113.${i}` }, names[(i - 1) % names.length]!, tags);
    subjects[`p${i}`] = w.cw.rooms.subjectAt(room, `p${i}`) as string;
  }
  const id = w.cw.games.start(room, {
    id: o.id ?? `game-${n}`,
    ...(o.activity === true ? { activity: true } : {}),
    ...(o.bots === true ? { bots: [{ seatId: 'b1', handle: 'Botty' }] } : {}),
  });
  if (id === null) throw new Error('start refused');
  return { id, room, subjects };
}

/** A game with a vote and a removal, each with a chat snapshot; returns the two snapshot ids. */
function withChat(w: W, g: Started): { vote: string; removed: string } {
  w.cw.chat.accept(g.room, 'p1', 'zorbak first line');
  w.clock.t += 6000;
  w.cw.chat.accept(g.room, 'p2', 'vlemmo second line');
  w.cw.games.note(g.room, { kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] });
  w.clock.t += 6000;
  w.cw.chat.accept(g.room, 'p3', 'quissel third line');
  w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'vote' });
  const events = w.cw.games.get(g.id)!.events as Array<{ kind: string; snapshot?: string }>;
  return { vote: events.find((e) => e.kind === 'vote_started')!.snapshot!, removed: events.find((e) => e.kind === 'removed')!.snapshot! };
}

const failAudit = <T>(w: W, run: () => Promise<T>): Promise<T> => {
  const orig = w.cw.audit.record.bind(w.cw.audit);
  w.cw.audit.record = () => {
    throw new Error('audit down');
  };
  return run().finally(() => {
    w.cw.audit.record = orig;
  });
};

const FOUR = (g: Started, snap: string): Array<[string, string]> => [
  ['GET', '/games'],
  ['GET', `/games/${g.id}`],
  ['GET', `/games/${g.id}/chat/${snap}`],
  ['GET', `/people/${g.subjects.p1}/games`],
];

const SUMMARY_KEYS = ['bots', 'cut', 'endedAt', 'events', 'id', 'lastAt', 'people', 'roomId', 'startedAt'];

describe('the permission games.view', () => {
  it("is in the table, a moderator's by default, appended after rooms.manage", () => {
    expect(PERMISSIONS['games.view']).toBe('moderator');
    expect(PERMISSION_KEYS.at(-1)).toBe('games.view');
  });

  it('401 without authz on all four routes; a moderator reads all four by default', async () => {
    const w = await world();
    const g = startGame(w);
    const { vote } = withChat(w, g);
    for (const [m, p] of FOUR(g, vote)) {
      expect((await w.call(m, p, { role: null })).status, p).toBe(401);
      expect((await w.call(m, p, { role: 'moderator' })).status, p).toBe(200);
    }
  });

  it('follows the permissions option: raised to senior, a moderator is 403 on all four (nothing audited), a senior reads', async () => {
    const w = await world({ permissions: { 'games.view': 'senior' } });
    const g = startGame(w);
    const { vote } = withChat(w, g);
    for (const [m, p] of FOUR(g, vote)) {
      const res = await w.call(m, p, { role: 'moderator' });
      expect(res.status, p).toBe(403);
      expect(errorOf(res), p).toBe('forbidden');
    }
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
    for (const [m, p] of FOUR(g, vote)) expect((await w.call(m, p, { role: 'senior' })).status, p).toBe(200);
  });

  it('GET /me shows games.view, and for a scoped caller too (the routes are scope-aware)', async () => {
    const w = await world({ permissions: { 'games.view': 'senior' } });
    expect(body(await w.call('GET', '/me', { role: 'moderator' })).can['games.view']).toBe(false);
    expect(body(await w.call('GET', '/me', { role: 'senior' })).can['games.view']).toBe(true);
    expect(body(await w.call('GET', '/me', { role: 'senior', scope: [A] })).can['games.view']).toBe(true);
    const d = await world();
    expect(body(await d.call('GET', '/me', { role: 'moderator', scope: [A] })).can['games.view']).toBe(true);
  });
});

describe('GET /games', () => {
  it('is no-store JSON { games }: summaries newest first, no people, no scope', async () => {
    const w = await world();
    const a = startGame(w);
    w.clock.t += 5 * MIN;
    const b = startGame(w, { bots: true });
    w.cw.games.end(b.room);
    const res = await w.call('GET', '/games');
    expect(res.status).toBe(200);
    expect(res.headers?.['cache-control']).toBe('no-store');
    expect(Object.keys(body(res))).toEqual(['games']);
    expect(body(res).games.map((x: { id: string }) => x.id)).toEqual([b.id, a.id]);
    const first = body(res).games[0];
    expect(Object.keys(first).sort()).toEqual(SUMMARY_KEYS);
    expect(first).toMatchObject({ id: b.id, roomId: b.room, people: 3, bots: 1, events: 0, cut: false });
    expect(first.endedAt).toBe(w.clock.t);
    expect(body(res).games[1].endedAt).toBeNull();
    const text = JSON.stringify(res.body);
    for (const needle of [...Object.values(a.subjects), ...Object.values(b.subjects), 'Zorbak', 'Vlemmo', 'games-key', '203.0.113']) expect(text).not.toContain(needle);
  });

  it('an empty kit is { games: [] } and a list writes no audit row', async () => {
    const w = await world();
    expect((await w.call('GET', '/games')).body).toEqual({ games: [] });
    startGame(w);
    await w.call('GET', '/games');
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
  });

  it('filters by room', async () => {
    const w = await world();
    const a = startGame(w);
    startGame(w);
    const res = await w.call('GET', '/games', { query: { room: a.room } });
    expect(body(res).games.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect(body(await w.call('GET', '/games', { query: { room: 'no-such-room' } })).games).toEqual([]);
  });

  it('filters by person (a staff ref, resolved on the server) and by from and to (inclusive, on the start time)', async () => {
    const w = await world();
    const a = startGame(w);
    w.clock.t += HOUR;
    const b = startGame(w);
    w.clock.t += HOUR;
    const c = startGame(w);
    const startedAt = (id: string) => w.cw.games.get(id)!.startedAt;
    const ids = async (query: Record<string, string>) => body(await w.call('GET', '/games', { query })).games.map((x: { id: string }) => x.id);
    expect(await ids({ person: a.subjects.p2! })).toEqual([a.id]);
    expect(await ids({ from: String(startedAt(b.id)) })).toEqual([c.id, b.id]);
    expect(await ids({ to: String(startedAt(b.id)) })).toEqual([b.id, a.id]);
    expect(await ids({ from: String(startedAt(b.id)), to: String(startedAt(b.id)) })).toEqual([b.id]);
    expect(await ids({ from: String(startedAt(c.id) + 1) })).toEqual([]);
    expect(await ids({ from: String(startedAt(b.id)), to: String(startedAt(c.id)), room: c.room })).toEqual([c.id]);
  });

  it('a person the kit does not know is an empty list, not an error', async () => {
    const w = await world();
    startGame(w);
    const res = await w.call('GET', '/games', { query: { person: 'p_unknownperson1' } });
    expect(res.status).toBe(200);
    expect(body(res).games).toEqual([]);
  });

  it('limit: 50 by default, held to 100, and a bad one is 400', async () => {
    const w = await world();
    startGame(w);
    const seen: Array<{ limit?: number }> = [];
    const real = w.cw.games.list.bind(w.cw.games);
    w.cw.games.list = (q) => {
      seen.push(q ?? {});
      return real(q);
    };
    await w.call('GET', '/games');
    await w.call('GET', '/games', { query: { limit: '7' } });
    await w.call('GET', '/games', { query: { limit: '100' } });
    await w.call('GET', '/games', { query: { limit: '101' } });
    await w.call('GET', '/games', { query: { limit: '999999' } });
    expect(seen.map((q) => q.limit)).toEqual([50, 7, 100, 100, 100]);
    for (const limit of ['0', '-1', '1.5', 'abc', '', '1e3', '0x10', ' 5', '1234567890']) {
      const res = await w.call('GET', '/games', { query: { limit } });
      expect(res.status, `limit=${limit}`).toBe(400);
      expect(errorOf(res), `limit=${limit}`).toBe('invalid_query');
    }
    expect(seen).toHaveLength(5);
  });

  it('a bad from or to is 400 invalid_query (no read made), and so is from after to', async () => {
    const w = await world();
    startGame(w);
    let reads = 0;
    const real = w.cw.games.list.bind(w.cw.games);
    w.cw.games.list = (q) => {
      reads += 1;
      return real(q);
    };
    for (const key of ['from', 'to']) {
      for (const value of ['abc', '-1', '1.5', '', '1e12', '99999999999999999', '9007199254740993', ' 5', '5 ', '0x1', '2026-12-03']) {
        const res = await w.call('GET', '/games', { query: { [key]: value } });
        expect(res.status, `${key}=${value}`).toBe(400);
        expect(errorOf(res), `${key}=${value}`).toBe('invalid_query');
      }
    }
    const swapped = await w.call('GET', '/games', { query: { from: '2000', to: '1000' } });
    expect(swapped.status).toBe(400);
    expect(errorOf(swapped)).toBe('invalid_query');
    expect(reads).toBe(0);
    expect((await w.call('GET', '/games', { query: { from: '0', to: '9007199254740991' } })).status).toBe(200);
  });

  it('a bad room or person is 400 invalid_query', async () => {
    const w = await world();
    for (const query of [{ room: '' }, { room: 'a\nb' }, { room: 'x'.repeat(129) }, { person: '' }, { person: 'a b' }, { person: '../x' }, { person: 'x'.repeat(65) }, { person: '..' }] as Array<Record<string, string>>) {
      const res = await w.call('GET', '/games', { query });
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(errorOf(res)).toBe('invalid_query');
    }
  });

  it('an unknown query key is ignored', async () => {
    const w = await world();
    startGame(w);
    expect((await w.call('GET', '/games', { query: { bogus: '1' } })).status).toBe(200);
  });
});

describe('GET /games/:id', () => {
  it("carries the owner's evidence link for the game ({ ref: the game id, url, label }), and null without a template", async () => {
    const w = await world({ overrides: { reporting: { evidenceUrl: 'https://replays.example.test/m/{ref}', evidenceLabel: 'Player logs' } } });
    const g = startGame(w, { id: 'match.7:a-b' });
    const game = body(await w.call('GET', `/games/${g.id}`)).game;
    expect(game.evidence).toEqual({ ref: 'match.7:a-b', url: 'https://replays.example.test/m/match.7%3Aa-b', label: 'Player logs' });
    const plain = await world();
    const h = startGame(plain);
    expect(body(await plain.call('GET', `/games/${h.id}`)).game.evidence).toBeNull();
  });

  it('the default label is "Match or replay"', async () => {
    const w = await world({ overrides: { reporting: { evidenceUrl: 'https://replays.example.test/m/{ref}' } } });
    const g = startGame(w);
    expect(body(await w.call('GET', `/games/${g.id}`)).game.evidence).toMatchObject({ label: 'Match or replay' });
  });

  it('answers { game } with seats (person refs, never subject), the timeline and no scope; no-store', async () => {
    const w = await world();
    const g = startGame(w, { scope: A, activity: true, bots: true });
    // a kit-measured record is tracked once its server has said whom it waits on (the final review: the summary shares the check's rule)
    w.cw.games.waiting(g.room, []);
    const { vote, removed } = withChat(w, g);
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p3' });
    w.clock.t += 2 * MIN;
    w.cw.games.end(g.room, { winners: ['p1'] });
    const res = await w.call('GET', `/games/${g.id}`);
    expect(res.status).toBe(200);
    expect(res.headers?.['cache-control']).toBe('no-store');
    expect(Object.keys(body(res))).toEqual(['game']);
    const game = body(res).game;
    expect(Object.keys(game).sort()).toEqual(['cut', 'endedAt', 'events', 'evidence', 'id', 'labels', 'lastAt', 'roomId', 'seats', 'startedAt', 'tags']);
    expect(game.evidence).toBeNull();
    expect(game).toMatchObject({ id: g.id, roomId: g.room, cut: false });
    expect(game.endedAt).toBe(w.clock.t);
    const seat = (id: string) => game.seats.find((s: { seatId: string }) => s.seatId === id);
    expect(seat('p1')).toMatchObject({ seatId: 'p1', handle: 'Zorbak', person: g.subjects.p1, bot: false, won: true, erased: false, blips: 0, outcome: 'won' });
    expect(seat('p1').activity).toMatchObject({ tracked: true });
    expect(seat('p2')).toMatchObject({ person: g.subjects.p2, outcome: 'removed_vote' });
    expect(seat('b1')).toMatchObject({ seatId: 'b1', handle: 'Botty', person: null, bot: true });
    expect(seat('b1').activity).toBeUndefined();
    for (const s of game.seats) {
      expect(Object.keys(s), s.seatId).not.toContain('subject');
      expect(Object.keys(s), s.seatId).toContain('person');
    }
    expect(game.events.map((e: { kind: string }) => e.kind)).toEqual(['vote_started', 'removed', 'disconnected']);
    // the events carry the snapshot ids the chat route reads, and seat ids only (never a person)
    expect(game.events[0].snapshot).toBe(vote);
    expect(game.events[1].snapshot).toBe(removed);
  });

  it('leaks nothing: no subject id outside a person key, no key, no address, no chat text, no scope field', async () => {
    const w = await world();
    const g = startGame(w, { scope: A, activity: true });
    withChat(w, g);
    w.cw.rooms.seat(g.room, 'p3', { clientKey: 'games-newcomer-key-aaaaaaaaaa', ip: '203.0.113.77' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p3' });
    const res = await w.call('GET', `/games/${g.id}`);
    const keys = keysDeep(res.body);
    for (const k of ['subject', 'clientKey', 'ip', 'accountId', 'keepUntil', 'raw', 'lines', 'people']) expect(keys.has(k), k).toBe(false);
    expect(body(res).game).not.toHaveProperty('scope');
    // every staff ref that appears is under a `person` key
    const stripped = JSON.stringify(res.body).replace(/"person":"[^"]*"/g, '"person":"-"');
    for (const subject of Object.values(g.subjects)) expect(stripped).not.toContain(subject);
    for (const needle of ['games-key', 'games-newcomer', '203.0.113', 'first line', 'second line']) expect(JSON.stringify(res.body)).not.toContain(needle);
  });

  it('a seat whose chair changed hands shows the earlier person under held (person, handle, until)', async () => {
    const w = await world();
    const g = startGame(w);
    w.clock.t += 3 * MIN;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'games-swap-key-aaaaaaaaaaaaaa' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const game = body(await w.call('GET', `/games/${g.id}`)).game;
    const seat = game.seats.find((s: { seatId: string }) => s.seatId === 'p2');
    expect(seat.handle).toBe('Fenrisk');
    expect(seat.person).toBe(w.cw.rooms.subjectAt(g.room, 'p2'));
    expect(seat.held).toEqual([{ person: g.subjects.p2, handle: 'Vlemmo', until: w.clock.t }]);
    expect(Object.keys(seat.held[0]).sort()).toEqual(['handle', 'person', 'until']);
    expect(game.seats.find((s: { seatId: string }) => s.seatId === 'p1')).not.toHaveProperty('held');
    // no raw subject appears outside a person key
    const stripped = JSON.stringify(game).replace(/"person":"[^"]*"/g, '"person":"-"');
    expect(stripped).not.toContain(g.subjects.p2);
  });

  it('a person who was erased is shown as [erased] with a null person', async () => {
    const w = await world();
    const g = startGame(w);
    const erased = await w.call('POST', `/people/${g.subjects.p3}/privacy/erase`, { role: 'owner', body: { keep: 'none', confirm: g.subjects.p3 } });
    expect(erased.status).toBe(200);
    const seat = body(await w.call('GET', `/games/${g.id}`)).game.seats.find((s: { seatId: string }) => s.seatId === 'p3');
    expect(seat).toMatchObject({ handle: '[erased]', person: null, erased: true });
  });

  it("writes one game.view audit row per read, with the game as target; the actor and role are the caller's", async () => {
    const w = await world();
    const g = startGame(w);
    await w.call('GET', `/games/${g.id}`, { role: 'senior', actor: 'sam' });
    const rows = w.routeAudit().filter((r) => r.action === 'game.view');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: 'sam', role: 'senior', action: 'game.view', target: { type: 'game', ref: g.id } });
    expect(rows[0]).not.toHaveProperty('detail');
  });

  it('a failing audit write fails the read (500) and shows nothing', async () => {
    const w = await world();
    const g = startGame(w);
    const res = await failAudit(w, () => w.call('GET', `/games/${g.id}`));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('Zorbak');
  });

  it('404 not_found for an unknown game, for a purged one, and for ids the router refuses; no audit row for any', async () => {
    const w = await world();
    const g = startGame(w);
    for (const id of ['no-such-game', 'x'.repeat(129), 'a%20b', '..', '.', 'a%2Fb', '%00']) {
      const res = await w.call('GET', `/games/${id}`);
      expect(res.status, id).toBe(404);
    }
    expect(errorOf(await w.call('GET', '/games/no-such-game'))).toBe('not_found');
    w.store.purgeGames?.(Number.MAX_SAFE_INTEGER);
    expect((await w.call('GET', `/games/${g.id}`)).status).toBe(404);
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
  });

  it('a game id of 100 characters is reachable, and its audit ref is a hash', async () => {
    const w = await world();
    const id = `g${'x'.repeat(99)}`;
    const g = startGame(w, { id });
    const res = await w.call('GET', `/games/${g.id}`);
    expect(res.status).toBe(200);
    expect(body(res).game.id).toBe(id);
    const row = w.routeAudit().find((r) => r.action === 'game.view')!;
    expect(row.target).toEqual({ type: 'game', ref: w.cw.audit.gameRef(id) });
    expect(row.target!.ref).toMatch(/^h-[0-9a-f]{16}$/);
  });
});

describe('GET /games/:id/chat/:snap', () => {
  it('answers { chat } for a snapshot the record references on a vote_started or removed event; no-store; audited game.view', async () => {
    const w = await world();
    const g = startGame(w);
    const { vote, removed } = withChat(w, g);
    const a = await w.call('GET', `/games/${g.id}/chat/${vote}`);
    expect(a.status).toBe(200);
    expect(a.headers?.['cache-control']).toBe('no-store');
    expect(Object.keys(body(a))).toEqual(['chat']);
    expect(Object.keys(body(a).chat).sort()).toEqual(['at', 'lines', 'people', 'roomId', 'snapshot']);
    expect(body(a).chat).toMatchObject({ snapshot: vote, roomId: g.room });
    expect(body(a).chat.lines.map((l: { raw: string }) => l.raw)).toEqual(['zorbak first line', 'vlemmo second line']);
    expect(body(a).chat.people).toEqual([g.subjects.p1, g.subjects.p2]);
    const b = await w.call('GET', `/games/${g.id}/chat/${removed}`);
    expect(body(b).chat.lines.map((l: { raw: string }) => l.raw)).toEqual(['zorbak first line', 'vlemmo second line', 'quissel third line']);
    const rows = w.routeAudit().filter((r) => r.action === 'game.view');
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.target?.type === 'game' && r.target.ref === g.id)).toBe(true);
  });

  it('404 for a snapshot the game does not reference (even one of the same room), one of another game, an unknown or malformed id; no audit row', async () => {
    const w = await world();
    const g = startGame(w);
    const { vote } = withChat(w, g);
    const direct = w.cw.evidence.snapshot(g.room)!;
    const other = startGame(w);
    w.cw.chat.accept(other.room, 'p1', 'another game text');
    w.cw.games.note(other.room, { kind: 'removed', seat: 'p2', how: 'host' });
    const otherSnap = (w.cw.games.get(other.id)!.events[0] as { snapshot: string }).snapshot;
    for (const snap of [direct, otherSnap, 'no-such-snap', 'a%20b', '..', 'x'.repeat(65), '%00']) {
      const res = await w.call('GET', `/games/${g.id}/chat/${snap}`);
      expect(res.status, snap).toBe(404);
      expect(JSON.stringify(res.body), snap).not.toContain('text');
    }
    expect((await w.call('GET', `/games/${other.id}/chat/${vote}`)).status).toBe(404);
    expect((await w.call('GET', `/games/no-such-game/chat/${vote}`)).status).toBe(404);
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
  });

  it('after an erase the erased person is [erased] in the chat: no subject in people, no p index to them, no handle, no line text', async () => {
    const w = await world();
    const g = startGame(w);
    const { vote, removed } = withChat(w, g);
    const before = body(await w.call('GET', `/games/${g.id}/chat/${removed}`)).chat;
    expect(before.people).toEqual([g.subjects.p1, g.subjects.p2, g.subjects.p3]);
    const erased = await w.call('POST', `/people/${g.subjects.p2}/privacy/erase`, { role: 'owner', body: { keep: 'none', confirm: g.subjects.p2 } });
    expect(erased.status).toBe(200);
    for (const snap of [vote, removed]) {
      const res = await w.call('GET', `/games/${g.id}/chat/${snap}`);
      expect(res.status, snap).toBe(200);
      const chat = body(res).chat;
      const text = JSON.stringify(res.body);
      expect(chat.people, snap).not.toContain(g.subjects.p2);
      expect(text, snap).not.toContain(g.subjects.p2);
      expect(text, snap).not.toContain('Vlemmo');
      expect(text, snap).not.toContain('vlemmo second line');
      // the kit's marker: the text is [erased], and the seat, handle and writer index are gone
      const theirs = chat.lines.filter((l: { raw: string }) => l.raw === '[erased]');
      expect(theirs.length, snap).toBe(1);
      expect(theirs[0]).toMatchObject({ raw: '[erased]', delivered: '[erased]', seatId: '', handle: '', p: null });
      // the others are untouched and their p still indexes their own ref
      const others = chat.lines.filter((l: { raw: string }) => l.raw !== '[erased]');
      expect(others.length, snap).toBe(chat.lines.length - 1);
      for (const l of others) expect(chat.people[l.p], `${snap} ${l.seatId}`).toBe(g.subjects[l.seatId]);
      for (const l of chat.lines) expect(l.p === null || (Number.isInteger(l.p) && l.p < chat.people.length)).toBe(true);
    }
    expect(body(await w.call('GET', `/games/${g.id}`)).game.seats.find((s: { seatId: string }) => s.seatId === 'p2')).toMatchObject({ handle: '[erased]', person: null });
  });

  it('a purged snapshot is 404', async () => {
    const w = await world();
    const g = startGame(w);
    const { vote } = withChat(w, g);
    w.store.purgeEvidenceSnapshots?.(Number.MAX_SAFE_INTEGER);
    expect((await w.call('GET', `/games/${g.id}/chat/${vote}`)).status).toBe(404);
  });

  it('a failing audit write fails the read (500) and shows no line', async () => {
    const w = await world();
    const g = startGame(w);
    const { vote } = withChat(w, g);
    const res = await failAudit(w, () => w.call('GET', `/games/${g.id}/chat/${vote}`));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('zorbak');
  });
});

describe('GET /people/:ref/games', () => {
  it("lists the person's recent games as summaries (no people), including one they sat in as the earlier holder of a chair", async () => {
    const w = await world();
    const a = startGame(w);
    w.clock.t += HOUR;
    const b = startGame(w);
    w.clock.t += HOUR;
    // p2 of the first game is replaced: they are still found as a past holder
    w.cw.rooms.seat(a.room, 'p2', { clientKey: 'games-replace-key-aaaaaaaaaaa' }, 'Fenrisk');
    w.cw.games.note(a.room, { kind: 'joined', seat: 'p2' });
    startGame(w);
    const mine = a.subjects.p2!;
    const res = await w.call('GET', `/people/${mine}/games`);
    expect(res.status).toBe(200);
    expect(res.headers?.['cache-control']).toBe('no-store');
    expect(Object.keys(body(res))).toEqual(['games']);
    expect(body(res).games.map((x: { id: string }) => x.id)).toEqual([a.id]);
    // a list by person also names the person's seat and how it went for them
    expect(Object.keys(body(res).games[0]).sort()).toEqual([...SUMMARY_KEYS, 'outcome', 'seat'].sort());
    const other = await w.call('GET', `/people/${b.subjects.p1}/games`);
    expect(body(other).games.map((x: { id: string }) => x.id)).toEqual([b.id]);
    expect(JSON.stringify(res.body)).not.toContain(mine);
  });

  it('newest first, and limit and dates work as on GET /games', async () => {
    const w = await world();
    const ids: string[] = [];
    let me = '';
    for (let i = 0; i < 3; i += 1) {
      const g = startGame(w, { seats: 2, p1Key: 'games-regular-key-aaaaaaaaaaaa' });
      me = g.subjects.p1!;
      ids.push(g.id);
      w.clock.t += HOUR;
    }
    const list = async (query?: Record<string, string>) => body(await w.call('GET', `/people/${me}/games`, query === undefined ? {} : { query })).games as Array<{ id: string; startedAt: number }>;
    expect((await list()).map((x) => x.id)).toEqual([...ids].reverse());
    expect((await list({ limit: '2' })).map((x) => x.id)).toEqual([ids[2], ids[1]]);
    const all = await list();
    expect((await list({ from: String(all[1]!.startedAt) })).map((x) => x.id)).toEqual([ids[2], ids[1]]);
    expect((await list({ to: String(all[1]!.startedAt) })).map((x) => x.id)).toEqual([ids[1], ids[0]]);
  });

  it('an unknown person is 200 with an empty list; a ref the router refuses is 404; limit and dates are validated like GET /games; no audit row', async () => {
    const w = await world();
    const g = startGame(w);
    expect(body(await w.call('GET', '/people/p_unknownperson1/games')).games).toEqual([]);
    expect((await w.call('GET', '/people/a%20b/games')).status).toBe(404);
    for (const query of [{ limit: '0' }, { limit: 'x' }, { from: 'x' }, { to: '-1' }, { from: '5', to: '1' }] as Array<Record<string, string>>) {
      expect((await w.call('GET', `/people/${g.subjects.p1}/games`, { query })).status, JSON.stringify(query)).toBe(400);
    }
    expect((await w.call('GET', `/people/${g.subjects.p1}/games`, { query: { limit: '500' } })).status).toBe(200);
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
  });
});

describe('a person with more than 100 games: the filters apply before the limit', () => {
  /** 120 games of one person, one a minute, g000 the oldest; returns their ref and the ids oldest first. */
  async function regular(): Promise<{ w: W; me: string; ids: string[]; first: number }> {
    const w = await world();
    const ids: string[] = [];
    let me = '';
    const first = w.clock.t;
    for (let i = 0; i < 120; i += 1) {
      const g = startGame(w, { seats: 2, p1Key: 'games-regular-120-key-aaaaaaaa', id: `reg-${String(i).padStart(3, '0')}` });
      me = g.subjects.p1!;
      ids.push(g.id);
      w.clock.t += MIN;
    }
    return { w, me, ids, first };
  }

  it('GET /people/:ref/games and GET /games?person= find a window that only matches the oldest games', async () => {
    const { w, me, ids, first } = await regular();
    const query = { from: String(first), to: String(first + 9 * MIN), limit: '100' };
    const want = ids.slice(0, 10).reverse();
    expect(body(await w.call('GET', `/people/${me}/games`, { query })).games.map((x: { id: string }) => x.id)).toEqual(want);
    expect(body(await w.call('GET', '/games', { query: { ...query, person: me } })).games.map((x: { id: string }) => x.id)).toEqual(want);
    expect(body(await w.call('GET', `/people/${me}/games`, { query: { ...query, limit: '3' } })).games.map((x: { id: string }) => x.id)).toEqual(want.slice(0, 3));
    // a room only an old game had, with the person
    const oldRoom = w.cw.games.get(ids[0]!)!.roomId;
    expect(body(await w.call('GET', '/games', { query: { person: me, room: oldRoom } })).games.map((x: { id: string }) => x.id)).toEqual([ids[0]]);
  });

  it('with no filter the newest come first, 50 by default and 100 at most', async () => {
    const { w, me, ids } = await regular();
    const newest = [...ids].reverse();
    expect(body(await w.call('GET', `/people/${me}/games`)).games.map((x: { id: string }) => x.id)).toEqual(newest.slice(0, 50));
    expect(body(await w.call('GET', `/people/${me}/games`, { query: { limit: '500' } })).games.map((x: { id: string }) => x.id)).toEqual(newest.slice(0, 100));
  });
});

describe('scope', () => {
  it('lists show only the games stamped with a scope of the caller', async () => {
    const w = await world();
    const a = startGame(w, { scope: A });
    const b = startGame(w, { scope: B });
    const none = startGame(w, { scope: null });
    const ids = async (path: string, scope?: string[], query?: Record<string, string>) =>
      body(await w.call('GET', path, { ...(scope === undefined ? {} : { scope }), ...(query === undefined ? {} : { query }) })).games.map((x: { id: string }) => x.id);
    expect((await ids('/games')).sort()).toEqual([a.id, b.id, none.id].sort());
    expect(await ids('/games', [A])).toEqual([a.id]);
    expect(await ids('/games', [B])).toEqual([b.id]);
    expect((await ids('/games', [A, B])).sort()).toEqual([a.id, b.id].sort());
    expect(await ids('/games', ['creator:nobody'])).toEqual([]);
    expect(await ids('/games', [A], { room: b.room })).toEqual([]);
    expect(await ids('/games', [A], { person: b.subjects.p2! })).toEqual([]);
    expect(await ids('/games', [A], { person: a.subjects.p2! })).toEqual([a.id]);
    // the person route too
    expect(await ids(`/people/${a.subjects.p2}/games`, [A])).toEqual([a.id]);
    expect(await ids(`/people/${a.subjects.p2}/games`, [B])).toEqual([]);
    expect(await ids(`/people/${none.subjects.p2}/games`, [A])).toEqual([]);
  });

  it('a record outside the scope is 404 (the same body as a game that is not there), a game with no scope is 404 to a scoped caller; one inside reads and is audited', async () => {
    const w = await world();
    const a = startGame(w, { scope: A });
    const b = startGame(w, { scope: B });
    const none = startGame(w, { scope: null });
    const outside = await w.call('GET', `/games/${b.id}`, { scope: [A] });
    const missing = await w.call('GET', '/games/no-such-game', { scope: [A] });
    expect(outside.status).toBe(404);
    expect(outside.body).toEqual(missing.body);
    expect((await w.call('GET', `/games/${none.id}`, { scope: [A] })).status).toBe(404);
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
    const inside = await w.call('GET', `/games/${a.id}`, { scope: [A] });
    expect(inside.status).toBe(200);
    expect(body(inside).game.id).toBe(a.id);
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toHaveLength(1);
    expect((await w.call('GET', `/games/${none.id}`)).status).toBe(200);
  });

  it('the chat of a game outside the scope is 404, inside it reads; a snapshot of another game never reads through this one', async () => {
    const w = await world();
    const a = startGame(w, { scope: A });
    const sa = withChat(w, a);
    const b = startGame(w, { scope: B });
    const sb = withChat(w, b);
    expect((await w.call('GET', `/games/${b.id}/chat/${sb.vote}`, { scope: [A] })).status).toBe(404);
    expect((await w.call('GET', `/games/${a.id}/chat/${sa.vote}`, { scope: [A] })).status).toBe(200);
    expect((await w.call('GET', `/games/${a.id}/chat/${sb.vote}`, { scope: [A] })).status).toBe(404);
    expect((await w.call('GET', `/games/${a.id}/chat/${sb.vote}`)).status).toBe(404);
  });

  it('a scoped caller below the role is 403', async () => {
    const w = await world({ permissions: { 'games.view': 'senior' } });
    const a = startGame(w, { scope: A });
    expect((await w.call('GET', `/games/${a.id}`, { scope: [A], role: 'moderator' })).status).toBe(403);
    expect((await w.call('GET', `/games/${a.id}`, { scope: [A], role: 'senior' })).status).toBe(200);
  });
});

describe('a report carries its game and its activity check', () => {
  it("GET /reports/:id has game { id }, the evidence label with a link and the activity check; the raw evidenceRef and the check's internals are not on the wire", async () => {
    const w = await world({ overrides: { reporting: { evidenceUrl: 'https://replays.example.test/m/{ref}' } } });
    const g = startGame(w, { activity: true });
    w.cw.games.waiting(g.room, []);
    w.clock.t += 6 * MIN;
    const res = await w.cw.reports.submit({ roomId: g.room, reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk', evidenceRef: 'match_77' });
    if (!res.ok) throw new Error(res.refused);
    const detail = body(await w.call('GET', `/reports/${res.reportId}`));
    expect(detail.report.game).toEqual({ id: g.id });
    expect(detail.report.evidence).toEqual({ ref: 'match_77', url: 'https://replays.example.test/m/match_77', label: 'Match or replay' });
    expect(detail.report).not.toHaveProperty('evidenceRef');
    expect(detail.report.activityCheck).toMatchObject({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 0, window: { from: expect.any(Number), to: expect.any(Number) } });
    expect(detail.report.activityCheck.playedMs).toBeGreaterThanOrEqual(5 * MIN);
    for (const k of ['pendingFor', 'waitFrom']) expect(keysDeep(detail.report.activityCheck).has(k), k).toBe(false);
    expect(keysDeep(detail.report.game).has('scope')).toBe(false);
    // the link leads to a record staff can open
    expect((await w.call('GET', `/games/${detail.report.game.id}`)).status).toBe(200);
  });

  it('a report with no game carries game: null and, for a reason without a check, no activityCheck; the queue list carries neither', async () => {
    const w = await world();
    const f = await w.file('harassment');
    const detail = body(await w.call('GET', `/reports/${f.id}`));
    expect(detail.report.game).toBeNull();
    expect(detail.report).not.toHaveProperty('activityCheck');
    const list = body(await w.call('GET', '/reports'));
    for (const item of list.items) for (const k of ['game', 'activityCheck', 'evidenceRef']) expect(Object.keys(item), k).not.toContain(k);
  });

  it('a pending check is shown pending with its settle time and nothing internal', async () => {
    const w = await world();
    const g = startGame(w, { activity: true });
    w.cw.games.waiting(g.room, []);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 5000;
    const res = await w.cw.reports.submit({ roomId: g.room, reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk' });
    if (!res.ok) throw new Error(res.refused);
    const check = body(await w.call('GET', `/reports/${res.reportId}`)).report.activityCheck;
    expect(check).toMatchObject({ verdict: 'pending', why: 'checking', settleAt: expect.any(Number) });
    for (const k of ['pendingFor', 'waitFrom']) expect(Object.keys(check), k).not.toContain(k);
  });

  it('a scoped caller reads the game and the check on a report in their scope', async () => {
    const w = await world();
    const g = startGame(w, { scope: A, activity: true });
    w.cw.games.waiting(g.room, []);
    w.clock.t += 6 * MIN;
    const res = await w.cw.reports.submit({ roomId: g.room, reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk' });
    if (!res.ok) throw new Error(res.refused);
    const detail = body(await w.call('GET', `/reports/${res.reportId}`, { scope: [A] }));
    expect(detail.report.game).toEqual({ id: g.id });
    expect(detail.report.activityCheck.verdict).toBe('contradicts');
    expect((await w.call('GET', `/games/${g.id}`, { scope: [A] })).status).toBe(200);
    expect((await w.call('GET', `/games/${g.id}`, { scope: [B] })).status).toBe(404);
  });
});

describe('the policy bodies take the reporting keys of 0.4.0', () => {
  it('PUT /policy/profile saves reporting.evidenceLabel and a reason with check; GET shows them in effect', async () => {
    const w = await world();
    const effective = body(await w.call('GET', '/policy/profile', { role: 'owner' })).effective.reporting as { reasons: Array<Record<string, unknown>> };
    const reasons = [...effective.reasons.map((r) => ({ ...r })), { id: 'rage_quit', label: 'Rage quit', check: 'activity' }];
    const put = await w.call('PUT', '/policy/profile', { role: 'owner', body: { layer: { reporting: { evidenceLabel: 'Player logs', reasons } }, version: 0, reason: 'name the link' } });
    expect(put.status).toBe(200);
    const got = body(await w.call('GET', '/policy/profile', { role: 'owner' })).effective.reporting;
    expect(got.evidenceLabel).toBe('Player logs');
    expect(got.reasons.find((r: { id: string }) => r.id === 'rage_quit')).toMatchObject({ check: 'activity' });
  });

  it('a bad label or check is refused 400 and nothing is saved; afk can switch its check off', async () => {
    const w = await world();
    const effective = body(await w.call('GET', '/policy/profile', { role: 'owner' })).effective.reporting as { reasons: Array<Record<string, unknown>> };
    for (const reporting of [{ evidenceLabel: '' }, { evidenceLabel: '<b>x</b>' }, { evidenceLabel: 'x'.repeat(41) }, { evidenceLabel: 7 }, { reasons: [...effective.reasons, { id: 'rage_quit', label: 'Rage quit', check: 'everything' }] }]) {
      const res = await w.call('PUT', '/policy/profile', { role: 'owner', body: { layer: { reporting }, version: 0, reason: 'x' } });
      expect(res.status, JSON.stringify(reporting)).toBe(400);
    }
    expect(body(await w.call('GET', '/policy/profile', { role: 'owner' })).version).toBe(0);
    const off = effective.reasons.map((r) => (r.id === 'afk' ? { ...r, check: null } : { ...r }));
    expect((await w.call('PUT', '/policy/profile', { role: 'owner', body: { layer: { reporting: { reasons: off } }, version: 0, reason: 'no check' } })).status).toBe(200);
    expect(body(await w.call('GET', '/policy/profile', { role: 'owner' })).effective.reporting.reasons.find((r: { id: string }) => r.id === 'afk').check).toBeNull();
  });
});
