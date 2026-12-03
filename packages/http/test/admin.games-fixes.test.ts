import { describe, expect, it } from 'vitest';
import type { Matcher } from '@chatwarden/core';
import { HOUR, MIN, world } from './world.js';

// 0.4.0 task 6, fix round 1: the game routes mask names like every other staff body (`handleFlagged`), say the game's own words for its reason codes and custom kinds (`labels`), and a person's games say which seat
// they held and how it went (`seat`, `outcome`), so the Person page reads no record per row. Synthetic terms only: zorbak (a slur here).

const matcher: Matcher = { match: (t) => (/zorbak/i.test(t) ? { termId: 'syn:zorbak' } : null) };
const BAD = 'Zorbak_Fan';
const FINE = 'FriendlyFox';

type W = Awaited<ReturnType<typeof world>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = (res: { body: unknown }): Record<string, any> => res.body as Record<string, any>;
let n = 0;

/** A table of three: p1 BAD, p2 FINE, p3 BAD too; a game on it. */
function table(w: W, handles = [BAD, FINE, BAD]) {
  n += 1;
  const room = `flags-room-${n}`;
  const subjects: Record<string, string> = {};
  handles.forEach((h, i) => {
    w.cw.rooms.seat(room, `p${i + 1}`, { clientKey: `flags-key-${n}-${i}-aaaaaaaaaaaa` }, h);
    subjects[`p${i + 1}`] = w.cw.rooms.subjectAt(room, `p${i + 1}`) as string;
  });
  const id = w.cw.games.start(room, { id: `flags-game-${n}`, bots: [{ seatId: 'b1', handle: 'Zorbak_Bot' }] }) as string;
  return { room, id, subjects };
}

describe('handleFlagged on the game routes', () => {
  it('a seat, a past holder, and a bot whose handle the matcher flags carry handleFlagged; the others have no such key', async () => {
    const w = await world({ matcher });
    const g = table(w);
    w.clock.t += MIN;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'flags-newcomer' }, BAD);
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const game = body(await w.call('GET', `/games/${g.id}`)).game;
    const seat = (id: string) => game.seats.find((s: { seatId: string }) => s.seatId === id);
    expect(seat('p1').handleFlagged).toBe(true);
    expect(seat('b1').handleFlagged).toBe(true);
    expect(seat('p2').handleFlagged).toBe(true);
    expect(seat('p2').held[0]).toMatchObject({ handle: FINE });
    expect(Object.keys(seat('p2').held[0])).not.toContain('handleFlagged');
  });

  it('a flagged past holder is flagged, an unflagged seat has no key at all', async () => {
    const w = await world({ matcher });
    const g = table(w, [FINE, BAD, FINE]);
    w.clock.t += MIN;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'flags-newcomer-2' }, FINE);
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const game = body(await w.call('GET', `/games/${g.id}`)).game;
    const seat = (id: string) => game.seats.find((s: { seatId: string }) => s.seatId === id);
    expect(Object.keys(seat('p1'))).not.toContain('handleFlagged');
    expect(seat('p2').held[0].handleFlagged).toBe(true);
    expect(Object.keys(seat('p2'))).not.toContain('handleFlagged');
  });

  it('the captured chat: each line from a flagged writer says so', async () => {
    const w = await world({ matcher });
    const g = table(w);
    w.cw.chat.accept(g.room, 'p1', 'a line from the flagged one');
    w.cw.chat.accept(g.room, 'p2', 'a line from the fine one');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p3', how: 'host', by: 'p2' });
    const snap = (w.cw.games.get(g.id)!.events as Array<{ snapshot?: string }>).find((e) => e.snapshot)!.snapshot!;
    const chat = body(await w.call('GET', `/games/${g.id}/chat/${snap}`)).chat;
    const flags = chat.lines.map((l: { handle: string; handleFlagged?: boolean }) => [l.handle, l.handleFlagged]);
    expect(flags).toEqual([[BAD, true], [FINE, undefined]]);
    for (const l of chat.lines) if (l.handle === FINE) expect(Object.keys(l)).not.toContain('handleFlagged');
  });

  it('with names.maskInHub off nothing is flagged anywhere', async () => {
    const w = await world({ matcher, overrides: { names: { maskInHub: false } } });
    const g = table(w);
    w.cw.chat.accept(g.room, 'p1', 'a line');
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p3', how: 'host' });
    const snap = (w.cw.games.get(g.id)!.events as Array<{ snapshot?: string }>).find((e) => e.snapshot)!.snapshot!;
    const text = JSON.stringify([(await w.call('GET', `/games/${g.id}`)).body, (await w.call('GET', `/games/${g.id}/chat/${snap}`)).body]);
    expect(text).not.toContain('handleFlagged');
  });

  it('a matcher that throws reads as not flagged, and the route still answers', async () => {
    const throwing: Matcher = { match: () => { throw new Error('matcher down'); } };
    const w = await world({ matcher: throwing });
    const g = table(w);
    const res = await w.call('GET', `/games/${g.id}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('handleFlagged');
  });
});

describe('labels: the game\'s own words for its reason codes and custom kinds', () => {
  const games = { reasons: { abuse_chat: 'Abusive chat' }, kinds: { table_muted: { label: '{seat} was muted by the table' }, round_reset: { label: 'The round was reset' } } };

  it('GET /games/:id carries them from the profile, as plain strings', async () => {
    const w = await world({ overrides: { games } });
    const g = table(w);
    const game = body(await w.call('GET', `/games/${g.id}`)).game;
    expect(game.labels).toEqual({ reasons: { abuse_chat: 'Abusive chat' }, kinds: { table_muted: '{seat} was muted by the table', round_reset: 'The round was reset' } });
  });

  it('a game that declared none sends empty maps', async () => {
    const w = await world();
    const g = table(w);
    expect(body(await w.call('GET', `/games/${g.id}`)).game.labels).toEqual({ reasons: {}, kinds: {} });
  });
});

describe('a person\'s games carry their seat and outcome', () => {
  it('GET /people/:ref/games: seat and outcome per row (incl. a chair they left); GET /games names none', async () => {
    const w = await world();
    const g = table(w, [FINE, 'Plain', 'Other']);
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'out', seat: 'p2', reason: 'conceded' });
    w.clock.t += MIN;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'flags-newcomer-3' }, 'Newcomer');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    w.cw.games.end(g.room, { winners: ['p1'] });
    const mine = body(await w.call('GET', `/people/${g.subjects.p1}/games`)).games;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: g.id, seat: 'p1', outcome: 'won' });
    const left = body(await w.call('GET', `/people/${g.subjects.p2}/games`)).games;
    expect(left[0]).toMatchObject({ id: g.id, seat: 'p2', outcome: 'conceded' });
    const all = body(await w.call('GET', '/games')).games;
    expect(Object.keys(all[0])).not.toContain('seat');
    expect(Object.keys(all[0])).not.toContain('outcome');
    // and the list by person writes no audit row, as designed
    expect(w.routeAudit().filter((r) => r.action === 'game.view')).toEqual([]);
  });

  it('GET /games?person= carries them too', async () => {
    const w = await world();
    const g = table(w, [FINE, 'Plain', 'Other']);
    const rows = body(await w.call('GET', '/games', { query: { person: g.subjects.p3! } })).games;
    expect(rows[0]).toMatchObject({ seat: 'p3', outcome: 'played' });
    void HOUR;
  });
});
