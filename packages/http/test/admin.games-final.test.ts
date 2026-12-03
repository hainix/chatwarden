import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KitResponse } from '../src/index.js';
import { MIN, errorOf, world } from './world.js';

// 0.4.0 final review: a list of games by PERSON is a read of that person's history, so it needs `history.read` besides `games.view` and writes a `history.view` audit row on the canonical person (best
// effort, like the other person reads); `GET /me` says whether game records exist (`features.games`), cached for about five minutes. Synthetic names only.

type W = Awaited<ReturnType<typeof world>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = (res: KitResponse): Record<string, any> => res.body as Record<string, any>;

let n = 0;
const A = 'creator:alice';

function startGame(w: W, o: { scope?: string } = {}): { id: string; room: string; subjects: Record<string, string> } {
  n += 1;
  const room = `final-room-${n}`;
  const subjects: Record<string, string> = {};
  for (let i = 1; i <= 3; i += 1) {
    w.cw.rooms.seat(room, `p${i}`, { clientKey: `final-key-${n}-${i}-aaaaaaaaaaaa`, ip: `203.0.113.${i}` }, ['Zorbak', 'Vlemmo', 'Quissel'][i - 1]!, i === 1 && o.scope !== undefined ? { scope: o.scope } : undefined);
    subjects[`p${i}`] = w.cw.rooms.subjectAt(room, `p${i}`) as string;
  }
  const id = w.cw.games.start(room, { id: `final-game-${n}` });
  if (id === null) throw new Error('start refused');
  return { id, room, subjects };
}

const viewRows = (w: W) => w.routeAudit().filter((r) => r.action === 'history.view');

describe('person-keyed game lists need history.read besides games.view', () => {
  it('a moderator (both, by default) reads both lists and each writes one history.view row on the canonical person', async () => {
    const w = await world();
    const g = startGame(w);
    const a = await w.call('GET', '/games', { query: { person: g.subjects.p2! }, actor: 'sam' });
    expect(a.status).toBe(200);
    expect(body(a).games.map((x: { id: string }) => x.id)).toEqual([g.id]);
    const b = await w.call('GET', `/people/${g.subjects.p2}/games`, { actor: 'sam' });
    expect(b.status).toBe(200);
    expect(body(b).games.map((x: { id: string }) => x.id)).toEqual([g.id]);
    const rows = viewRows(w);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ actor: 'sam', role: 'moderator', action: 'history.view', target: { type: 'person', ref: w.cw.people.canonical(g.subjects.p2!) } });
    expect(rows[0]).not.toHaveProperty('detail');
  });

  it('a list not keyed by person (all, or by room) needs only games.view and writes no row', async () => {
    const w = await world({ permissions: { 'history.read': 'senior' } });
    const g = startGame(w);
    expect((await w.call('GET', '/games', { role: 'moderator' })).status).toBe(200);
    expect((await w.call('GET', '/games', { role: 'moderator', query: { room: g.room } })).status).toBe(200);
    expect((await w.call('GET', `/games/${g.id}`, { role: 'moderator' })).status).toBe(200);
    expect(viewRows(w)).toEqual([]);
  });

  it('with history.read raised to senior a moderator is 403 on both person lists (nothing audited, nothing read), a senior reads', async () => {
    const w = await world({ permissions: { 'history.read': 'senior' } });
    const g = startGame(w);
    const paths: Array<[string, Record<string, string> | undefined]> = [
      ['/games', { person: g.subjects.p2! }],
      [`/people/${g.subjects.p2}/games`, undefined],
    ];
    for (const [path, query] of paths) {
      const res = await w.call('GET', path, { role: 'moderator', ...(query === undefined ? {} : { query }) });
      expect(res.status, path).toBe(403);
      expect(errorOf(res), path).toBe('forbidden');
      expect(JSON.stringify(res.body)).not.toContain(g.id);
    }
    expect(viewRows(w)).toEqual([]);
    for (const [path, query] of paths) expect((await w.call('GET', path, { role: 'senior', ...(query === undefined ? {} : { query }) })).status, path).toBe(200);
    expect(viewRows(w)).toHaveLength(2);
  });

  it('with games.view raised to senior and history.read left, a moderator is still 403 (both are needed)', async () => {
    const w = await world({ permissions: { 'games.view': 'senior' } });
    const g = startGame(w);
    expect((await w.call('GET', `/people/${g.subjects.p2}/games`, { role: 'moderator' })).status).toBe(403);
    expect((await w.call('GET', '/games', { role: 'moderator', query: { person: g.subjects.p2! } })).status).toBe(403);
    expect((await w.call('GET', `/people/${g.subjects.p2}/games`, { role: 'senior' })).status).toBe(200);
  });

  it('401 without a caller', async () => {
    const w = await world();
    const g = startGame(w);
    expect((await w.call('GET', `/people/${g.subjects.p2}/games`, { role: null })).status).toBe(401);
    expect((await w.call('GET', '/games', { role: null, query: { person: g.subjects.p2! } })).status).toBe(401);
  });

  it('a bad query is 400 before any row is written', async () => {
    const w = await world();
    const g = startGame(w);
    expect((await w.call('GET', `/people/${g.subjects.p2}/games`, { query: { limit: '0' } })).status).toBe(400);
    expect((await w.call('GET', '/games', { query: { person: g.subjects.p2!, limit: 'x' } })).status).toBe(400);
    expect(viewRows(w)).toEqual([]);
  });

  it('a scoped caller reads the games of their scope, audited too; one outside the scope reads an empty list', async () => {
    const w = await world();
    const mine = startGame(w, { scope: A });
    const other = startGame(w, { scope: 'creator:bob' });
    const res = await w.call('GET', `/people/${mine.subjects.p2}/games`, { role: 'moderator', scope: [A] });
    expect(res.status).toBe(200);
    expect(body(res).games.map((x: { id: string }) => x.id)).toEqual([mine.id]);
    expect(body(await w.call('GET', `/people/${other.subjects.p2}/games`, { role: 'moderator', scope: [A] })).games).toEqual([]);
    expect(viewRows(w)).toHaveLength(2);
  });

  it('the audit write is best effort: a failing audit does not fail the list, and the failure is logged', async () => {
    const w = await world();
    const g = startGame(w);
    const orig = w.cw.audit.record.bind(w.cw.audit);
    w.cw.audit.record = () => {
      throw new Error('audit down');
    };
    try {
      const a = await w.call('GET', `/people/${g.subjects.p2}/games`);
      const b = await w.call('GET', '/games', { query: { person: g.subjects.p2! } });
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(body(a).games).toHaveLength(1);
    } finally {
      w.cw.audit.record = orig;
    }
    expect(w.logged.filter(([e]) => e === 'chatwarden.http_audit_failed')).toHaveLength(2);
  });

  it('a person the kit does not know is an empty list, still a 200', async () => {
    const w = await world();
    startGame(w);
    expect(body(await w.call('GET', '/people/p_unknownperson1/games')).games).toEqual([]);
    expect(body(await w.call('GET', '/games', { query: { person: 'p_unknownperson1' } })).games).toEqual([]);
  });

  it('the audit row names the canonical person, not an alias, and never a game or a seat', async () => {
    const w = await world();
    const g = startGame(w);
    await w.call('GET', `/people/${g.subjects.p3}/games`);
    const row = viewRows(w)[0]!;
    expect(JSON.stringify(row)).not.toContain(g.id);
    expect(JSON.stringify(row)).not.toContain('p3"');
    expect((row.target as { ref: string }).ref).toBe(w.cw.people.canonical(g.subjects.p3!));
  });
});

describe('GET /me features.games', () => {
  afterEach(() => vi.useRealTimers());

  const games = async (w: W, o: { role?: 'moderator' | 'senior' | 'owner'; scope?: string[] } = {}): Promise<unknown> =>
    body(await w.call('GET', '/me', { role: o.role ?? 'moderator', ...(o.scope === undefined ? {} : { scope: o.scope }) })).features.games;

  it('false with no game record, true once one exists', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = await world();
    expect(await games(w)).toBe(false);
    startGame(w);
    // still the answer from a moment ago
    expect(await games(w)).toBe(false);
    vi.advanceTimersByTime(5 * MIN + 1);
    expect(await games(w)).toBe(true);
  });

  it('is cached for about five minutes: the first answer stands until then, true as well as false', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = await world();
    startGame(w);
    const spy = vi.spyOn(w.cw.games, 'list');
    expect(await games(w)).toBe(true);
    expect(await games(w)).toBe(true);
    expect(await games(w, { role: 'owner' })).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4 * MIN);
    expect(await games(w)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MIN + 1);
    expect(await games(w)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('asks the store for one game only (limit 1), unscoped', async () => {
    const w = await world();
    startGame(w);
    const spy = vi.spyOn(w.cw.games, 'list');
    await games(w);
    expect(spy).toHaveBeenCalledWith({ limit: 1 });
  });

  it('a store that cannot keep games reads false, whatever the profile', async () => {
    const w = await world({
      editStore: (s) => {
        for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) Object.defineProperty(s, m, { value: undefined, configurable: true });
      },
    });
    expect(await games(w)).toBe(false);
  });

  it('a failing read is fenced: false, no error, nothing logged with detail, and not remembered', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = await world();
    startGame(w);
    const orig = w.cw.games.list.bind(w.cw.games);
    w.cw.games.list = () => {
      throw new Error('disk gone');
    };
    const res = await w.call('GET', '/me');
    expect(res.status).toBe(200);
    expect(body(res).features.games).toBe(false);
    w.cw.games.list = orig;
    // the failure was not cached: the very next read asks again
    expect(await games(w)).toBe(true);
  });

  it('a scoped caller gets the same boolean (the screens themselves are scoped)', async () => {
    const w = await world();
    startGame(w, { scope: 'creator:bob' });
    expect(await games(w, { role: 'moderator', scope: [A] })).toBe(true);
  });

  it('it is a boolean among the others, always present', async () => {
    const w = await world();
    const f = body(await w.call('GET', '/me')).features;
    expect(f).toEqual({ appeals: false, renames: false, keepBlocked: false, rooms: true, workflow: false, insights: false, games: false });
    expect(Object.keys(f).sort()).toContain('games');
  });
});

describe('a seat on the wire is an explicit list of fields (U8)', () => {
  it('a field the core adds to a seat later is not sent', async () => {
    const w = await world();
    const g = startGame(w);
    const orig = w.cw.games.get.bind(w.cw.games);
    w.cw.games.get = (id, scope) => {
      const r = orig(id, scope);
      if (r !== null) for (const s of r.seats) Object.assign(s, { clientKey: 'raw-client-key-leak', address: '203.0.113.77', aliases: ['x'] });
      return r;
    };
    const res = await w.call('GET', `/games/${g.id}`);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    for (const needle of ['raw-client-key-leak', '203.0.113.77', 'aliases', 'clientKey', 'address']) expect(text).not.toContain(needle);
    for (const seat of body(res).game.seats) {
      expect(Object.keys(seat).filter((k) => !['seatId', 'handle', 'person', 'bot', 'botSince', 'blips', 'won', 'erased', 'outcome', 'activity', 'handleFlagged', 'held'].includes(k))).toEqual([]);
      expect(Object.keys(seat)).toEqual(expect.arrayContaining(['seatId', 'handle', 'person', 'bot', 'blips', 'won', 'erased', 'outcome']));
    }
  });

  it('botSince, activity and held still come through when the record has them', async () => {
    const w = await world();
    n += 1;
    const room = `final-explicit-${n}`;
    w.cw.rooms.seat(room, 'p1', { clientKey: `final-ex-${n}-1-aaaaaaaaaaaa` }, 'Zorbak');
    w.cw.rooms.seat(room, 'p2', { clientKey: `final-ex-${n}-2-aaaaaaaaaaaa` }, 'Vlemmo');
    const id = w.cw.games.start(room, { activity: 'engine' })!;
    w.clock.t += 10 * MIN;
    w.cw.games.note(room, { kind: 'bot_took_over', seat: 'p2', cause: 'left' });
    w.cw.rooms.seat(room, 'p1', { clientKey: `final-ex-${n}-3-aaaaaaaaaaaa` }, 'Quissel');
    w.cw.games.note(room, { kind: 'joined', seat: 'p1' });
    const seats = body(await w.call('GET', `/games/${id}`)).game.seats as Array<Record<string, unknown>>;
    expect(seats.find((s) => s.seatId === 'p2')).toMatchObject({ botSince: w.clock.t, activity: { tracked: true } });
    expect(seats.find((s) => s.seatId === 'p1')).toHaveProperty('held');
  });
});
