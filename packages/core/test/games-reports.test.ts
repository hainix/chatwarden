import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import type { StoredReportRow } from '@chatwarden/store-memory';
import type { KitEvent } from '../src/events.js';
import type { AfterGameReportInput } from '../src/reports.js';
import type { GameRow, StoredReport } from '../src/types.js';
import { markReportBadFaith } from './markBadFaith.js';
import { DAY, gworld, HOUR, MIN, NOW } from './gamesWorld.js';
import type { GamesWorld } from './gamesWorld.js';

// Reports carry the game (0.4.0 task 3): a live report stamps the room's current game and cites it; `submitAfter` has a second form, `{ gameId, reporter, targetSeat }`, that reads both people, the
// room, the time and the chat from the record. Synthetic names only.

const CITED = 90 * DAY;

async function kit(over: Record<string, unknown> = {}, store: MemoryStore = new MemoryStore()) {
  const reported: StoredReport[] = [];
  const events: KitEvent[] = [];
  const w = await gworld({ onReport: (r: StoredReport) => void reported.push(r), ...over } as never, store);
  w.cw.on('*', (e) => void events.push(e));
  return { ...w, reported, events, memory: store };
}
type K = Awaited<ReturnType<typeof kit>>;

const stored = (w: K, id: string) => w.store.loadReport(id) as StoredReport;
const idOf = (res: unknown): string => (res as { reportId: string }).reportId;
const rows = (w: K): StoredReportRow[] => w.memory.rawReports();
const keep = (w: GamesWorld, id: string): number => w.row(id).keepUntil;
const live = (w: K, room: string, over: Record<string, unknown> = {}) => w.cw.reports.submit({ roomId: room, reporterSeat: 'p1', targetSeat: 'p2', ...over } as never);
/** The game form: reporter by the subject the roster gave them. */
const after = (w: K, g: { id: string; subjects: Record<string, string> }, over: Partial<AfterGameReportInput> = {}) =>
  w.cw.reports.submitAfter({ gameId: g.id, reporter: { subject: g.subjects.p1! }, targetSeat: 'p2', ...over } as never);
/** Change a stored game directly (what a store failure, an erase or a purge would leave). */
const edit = (w: K, id: string, fn: (row: GameRow) => GameRow): void => void w.memory.updateGame(id, fn);

describe('a live report carries the room\'s current game', () => {
  it('stamps its id and keeps the game 90 days from the filing', async () => {
    const w = await kit();
    const g = w.game(3);
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
    w.clock.t += HOUR;
    const res = await live(w, g.room);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res)).gameId).toBe(g.id);
    expect(keep(w, g.id)).toBe(NOW + HOUR + CITED);
  });

  it('a room with no game files a report with a null game id, and nothing else changes', async () => {
    const w = await kit();
    const t = w.table(2);
    const res = await live(w, t.room);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res)).gameId).toBeNull();
  });

  it('a room whose game ended has none current', async () => {
    const w = await kit();
    const g = w.game(2);
    w.cw.games.end(g.room);
    expect(stored(w, idOf(await live(w, g.room))).gameId).toBeNull();
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
  });

  it('a room that never started a game, beside one that has', async () => {
    const w = await kit();
    const g = w.game(2);
    const other = w.table(2);
    expect(stored(w, idOf(await live(w, other.room))).gameId).toBeNull();
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
  });

  it('a game that has fewer people than games.minPeople is not recorded, so the report has none', async () => {
    const w = await kit({ overrides: { games: { minPeople: 3 } } });
    const t = w.table(2);
    expect(w.cw.games.start(t.room)).toBeNull();
    expect(stored(w, idOf(await live(w, t.room))).gameId).toBeNull();
  });

  it('a refused report cites nothing: self, a repeat, a missing reason', async () => {
    const w = await kit({ overrides: { reporting: { flow: 'reason_required' } } });
    const g = w.game(3);
    expect(await live(w, g.room)).toEqual({ ok: false, refused: 'reason_required' });
    expect(await live(w, g.room, { targetSeat: 'p1', reason: 'harassment' })).toEqual({ ok: false, refused: 'self' });
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
    expect(await live(w, g.room, { reason: 'harassment' })).toMatchObject({ ok: true });
    w.clock.t += HOUR;
    expect(await live(w, g.room, { reason: 'harassment' })).toEqual({ ok: false, refused: 'duplicate' });
    expect(keep(w, g.id)).toBe(NOW + CITED);
  });

  it('a second report in the same game cites again from its own time and never shortens the first citation', async () => {
    const w = await kit();
    const g = w.game(3);
    await live(w, g.room, { targetSeat: 'p2' });
    w.clock.t += 2 * DAY;
    expect(await live(w, g.room, { targetSeat: 'p3' })).toMatchObject({ ok: true });
    expect(keep(w, g.id)).toBe(NOW + 2 * DAY + CITED);
  });

  it('the citation follows retention.citedGamesMs', async () => {
    const w = await kit({ retention: { citedGamesMs: 30 * DAY, everyMs: 6 * HOUR } });
    const g = w.game(2);
    await live(w, g.room);
    expect(keep(w, g.id)).toBe(NOW + 30 * DAY);
  });

  it('a citation never shortens a record that is already kept longer', async () => {
    const w = await kit({ retention: { citedGamesMs: 1 * DAY, gamesMs: 20 * DAY, everyMs: 6 * HOUR } });
    const g = w.game(2);
    await live(w, g.room);
    expect(keep(w, g.id)).toBe(NOW + 20 * DAY);
  });

  it('a game the store no longer has is no game for the report (nothing to cite)', async () => {
    const w = await kit();
    const g = w.game(2);
    w.memory.purgeGames(NOW + 30 * DAY);
    expect(w.memory.loadGame(g.id)).toBeNull();
    const res = await live(w, g.room);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res)).gameId).toBeNull();
  });

  it('a store that cannot keep games files the report with no game', async () => {
    const store = new MemoryStore();
    for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) (store as unknown as Record<string, unknown>)[m] = undefined;
    const w = await kit({}, store);
    const t = w.table(2);
    expect(w.cw.games.start(t.room)).toBeNull();
    expect(stored(w, idOf(await live(w, t.room))).gameId).toBeNull();
  });

  it('a store that fails to cite fails the report (one unit): refused off, logged by class, no row', async () => {
    class Failing extends MemoryStore {
      override citeGame(): boolean {
        throw new TypeError('boom with zorbak inside');
      }
    }
    const w = await kit({}, new Failing());
    const g = w.game(2);
    expect(await live(w, g.room)).toEqual({ ok: false, refused: 'off' });
    expect(rows(w)).toHaveLength(0);
    expect(w.logged.map(([e]) => e)).toContain('reports.store_failed');
    expect(JSON.stringify(w.logged)).not.toContain('zorbak');
  });

  it('the report handed to onReport and the case read carry the game id', async () => {
    const w = await kit();
    const g = w.game(2);
    const res = await live(w, g.room);
    expect(w.reported[0]?.gameId).toBe(g.id);
    expect((w.cw.reports.get(idOf(res)) as { game?: unknown } | null)?.game).toEqual({ id: g.id });
  });

  it('the citation is made in the same store transaction as the insert', async () => {
    const order: string[] = [];
    class Spy extends MemoryStore {
      depth = 0;
      override transaction<T>(fn: () => T): T {
        this.depth += 1;
        try {
          return super.transaction(fn);
        } finally {
          this.depth -= 1;
        }
      }
      override insertReport(row: StoredReport): boolean {
        order.push(`insert@${this.depth}`);
        return super.insertReport(row);
      }
      override citeGame(id: string, until: number): boolean {
        order.push(`cite@${this.depth}`);
        return super.citeGame(id, until);
      }
    }
    const w = await kit({}, new Spy());
    const g = w.game(2);
    order.length = 0;
    await live(w, g.room);
    expect(order).toEqual(['insert@1', 'cite@1']);
  });
});

describe('the game form of submitAfter: filing', () => {
  it('files from the record: room, both people, handles, the game id, and the room time of the last event', async () => {
    const w = await kit();
    const g = w.game(3, { tags: { mode: 'ranked', scope: 'creator:alice' } });
    w.clock.t += 5 * MIN;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p3' });
    w.clock.t += 5 * MIN;
    const res = await after(w, g, { reason: 'harassment', note: '  kept going  ' });
    expect(res).toEqual({ ok: true, reportId: expect.any(String), remaining: 9 });
    const r = stored(w, idOf(res));
    expect(r).toMatchObject({
      roomId: g.room,
      reporterSubject: g.subjects.p1,
      targetSubject: g.subjects.p2,
      reporterHandle: 'Zorbak',
      targetHandle: 'Vlemmo',
      gameId: g.id,
      filedAfter: NOW + 5 * MIN,
      reportedReason: 'harassment',
      note: 'kept going',
      status: 'open',
      createdAt: NOW + 10 * MIN,
    });
    expect(r.scope).toBe('creator:alice');
    expect(r.tags).toEqual({ mode: 'ranked', scope: 'creator:alice' });
  });

  it('with no event at all the room time is when the game started, and an ended game\'s is its end', async () => {
    const w = await kit();
    const g = w.game(2);
    w.clock.t += MIN;
    expect(stored(w, idOf(await after(w, g))).filedAfter).toBe(NOW);
    const h = w.game(2);
    w.clock.t += MIN;
    w.cw.games.end(h.room);
    w.clock.t += HOUR;
    expect(stored(w, idOf(await after(w, h))).filedAfter).toBe(NOW + 2 * MIN);
  });

  it('the answer has no follow-up window and the report has no seat of its own', async () => {
    const w = await kit();
    const g = w.game(2);
    const res = await after(w, g);
    expect(res).not.toHaveProperty('detailUntil');
    const r = stored(w, idOf(res));
    expect([r.reporterSeat, r.lineId]).toEqual(['', null]);
  });

  it('the reporter may be a raw identity the kit knows (found, never created) or a subject', async () => {
    const w = await kit();
    const g = w.game(3, { prefix: 'k-raw' });
    const res = await w.cw.reports.submitAfter({ gameId: g.id, reporter: { clientKey: 'k-raw-1' }, targetSeat: 'p3' } as never);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res))).toMatchObject({ reporterSubject: g.subjects.p1, targetSubject: g.subjects.p3 });
    expect(await after(w, g, { targetSeat: 'p3' })).toEqual({ ok: false, refused: 'duplicate' });
  });

  it('a stranger raw identity is not a person here, and files nobody', async () => {
    const w = await kit();
    const g = w.game(2);
    const res = await w.cw.reports.submitAfter({ gameId: g.id, reporter: { clientKey: 'k-stranger-1' }, targetSeat: 'p2' } as never);
    expect(res).toEqual({ ok: false, refused: 'not_player' });
    expect(w.cw.privacy.find({ clientKey: 'k-stranger-1' })).toBeNull();
  });

  it('a subject the kit never issued, an empty one, a non-text one, no key and no account: not_player', async () => {
    const w = await kit();
    const g = w.game(2);
    for (const reporter of [{ subject: 'sub_never_issued' }, { subject: '' }, { subject: 5 }, { ip: '10.0.0.1' }, {}]) {
      expect(await after(w, g, { reporter } as never), JSON.stringify(reporter)).toEqual({ ok: false, refused: 'not_player' });
    }
  });

  it('reason, note and evidenceRef are read as for the 0.3.0 form; the urgent flag of a reason is kept; no snapshotId is needed', async () => {
    const w = await kit();
    const g = w.game(2);
    const res = await after(w, g, { reason: 'threat', evidenceRef: 'match_77', note: 'x'.repeat(600) });
    const r = stored(w, idOf(res));
    expect(r).toMatchObject({ reportedReason: 'threat', urgent: true, evidenceRef: 'match_77' });
    expect(r.note).toHaveLength(500);
  });

  it('is announced like any report: onReport gets a copy with the game id, and report.created is emitted', async () => {
    const w = await kit();
    const g = w.game(2);
    const res = await after(w, g);
    expect(w.reported).toHaveLength(1);
    expect(w.reported[0]).toMatchObject({ id: idOf(res), gameId: g.id });
    expect(w.events.filter((e) => e.type === 'report.created')).toHaveLength(1);
  });

  it('a spent budget is spent: remaining counts down and the rate refuses at the daily limit, live and after together', async () => {
    const w = await kit({ limits: { reports: { perDay: 2 } } });
    const g = w.game(4);
    expect(await live(w, g.room, { targetSeat: 'p2' })).toMatchObject({ ok: true, remaining: 1 });
    expect(await after(w, g, { targetSeat: 'p3' })).toMatchObject({ ok: true, remaining: 0 });
    expect(await after(w, g, { targetSeat: 'p4' })).toEqual({ ok: false, refused: 'rate', remaining: 0 });
  });

  it('a reporter with bad-faith dismissals past the limit is suspended', async () => {
    const w = await kit();
    for (let i = 0; i < 3; i += 1) {
      const f = await w.file({}, { reporter: 'k-bad-rep', target: `k-bad-t${i}` });
      markReportBadFaith(w.memory, f.id, NOW - HOUR);
    }
    w.cw.rooms.seat('room-bad', 'p1', { clientKey: 'k-bad-rep' }, 'Zorbak');
    w.cw.rooms.seat('room-bad', 'p2', { clientKey: 'k-bad-other' }, 'Vlemmo');
    const id = w.cw.games.start('room-bad')!;
    const res = await w.cw.reports.submitAfter({ gameId: id, reporter: { clientKey: 'k-bad-rep' }, targetSeat: 'p2' } as never);
    expect(res).toEqual({ ok: false, refused: 'suspended' });
    expect(keep(w, id)).toBe(NOW + 7 * DAY);
  });
});

describe('the game form: citing and duplicates', () => {
  it('cites the game 90 days from the filing', async () => {
    const w = await kit();
    const g = w.game(2);
    w.clock.t += 3 * HOUR;
    await after(w, g);
    expect(keep(w, g.id)).toBe(NOW + 3 * HOUR + CITED);
  });

  it('a refused report cites nothing', async () => {
    const w = await kit();
    const g = w.game(2);
    await after(w, g, { reason: 'no_such_reason' });
    await after(w, g, { targetSeat: 'p1' });
    await after(w, g, { reporter: { subject: 'nobody' } } as never);
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
  });

  it('a live report and then the same pair after the game: duplicate (and the second does not cite again)', async () => {
    const w = await kit();
    const g = w.game(3);
    expect(await live(w, g.room)).toMatchObject({ ok: true });
    w.clock.t += DAY;
    expect(await after(w, g)).toEqual({ ok: false, refused: 'duplicate' });
    expect(keep(w, g.id)).toBe(NOW + CITED);
    expect(rows(w)).toHaveLength(1);
  });

  it('after the game and then live (the room is still open): duplicate', async () => {
    const w = await kit();
    const g = w.game(3);
    expect(await after(w, g)).toMatchObject({ ok: true });
    expect(await live(w, g.room)).toEqual({ ok: false, refused: 'duplicate' });
    expect(rows(w)).toHaveLength(1);
  });

  it('twice after the game: duplicate; another target in the same game is a new report', async () => {
    const w = await kit();
    const g = w.game(3);
    expect(await after(w, g)).toMatchObject({ ok: true });
    expect(await after(w, g)).toEqual({ ok: false, refused: 'duplicate' });
    expect(await after(w, g, { targetSeat: 'p3' })).toMatchObject({ ok: true });
  });

  it('the 0.3.0 form for the same pair in the same room is a duplicate too', async () => {
    const w = await kit();
    const g = w.game(2, { prefix: 'k-dup' });
    expect(await after(w, g)).toMatchObject({ ok: true });
    const res = await w.cw.reports.submitAfter({ roomId: g.room, roomAt: NOW - HOUR, reporter: { clientKey: 'k-dup-1', handle: 'R' }, target: { clientKey: 'k-dup-2', handle: 'T' } });
    expect(res).toEqual({ ok: false, refused: 'duplicate' });
  });
});

describe('the game form: who is who', () => {
  it('the target is the person in the seat; a seat the record does not have is not_player', async () => {
    const w = await kit();
    const g = w.game(3);
    for (const seat of ['p9', '', 'P2', 'constructor', '__proto__', 'toString']) {
      expect(await after(w, g, { targetSeat: seat }), seat).toEqual({ ok: false, refused: 'not_player' });
    }
    // a seat that is not text is a malformed call
    for (const seat of [5, null, undefined, {}, ['p2']]) {
      expect(await after(w, g, { targetSeat: seat as never }), JSON.stringify(seat)).toEqual({ ok: false, refused: 'off' });
    }
  });

  it('a bot seat is not_player; a seat a bot took over is still the person\'s', async () => {
    const w = await kit();
    const g = w.game(2, { bots: [{ seatId: 'b1', handle: 'Bot One' }] });
    expect(await after(w, g, { targetSeat: 'b1' })).toEqual({ ok: false, refused: 'not_player' });
    w.cw.games.note(g.room, { kind: 'bot_took_over', seat: 'p2', cause: 'left' });
    const res = await after(w, g);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res)).targetSubject).toBe(g.subjects.p2);
  });

  it('an erased target is not_player, and so is an erased reporter seat', async () => {
    const w = await kit();
    const g = w.game(3);
    edit(w, g.id, (r) => ({ ...r, seats: r.seats.map((s) => (s.seatId === 'p2' ? { ...s, subject: null, handle: '[erased]', erased: true as const } : s)) }));
    expect(await after(w, g)).toEqual({ ok: false, refused: 'not_player' });
    edit(w, g.id, (r) => ({ ...r, seats: r.seats.map((s) => (s.seatId === 'p1' ? { ...s, subject: null, handle: '[erased]', erased: true as const } : s)) }));
    expect(await after(w, g, { targetSeat: 'p3' })).toEqual({ ok: false, refused: 'not_player' });
  });

  it('a reporter who never sat in the game is not_player, even a known person', async () => {
    const w = await kit();
    const g = w.game(2);
    const elsewhere = w.table(2);
    const res = await after(w, g, { reporter: { subject: elsewhere.subjects.p1 } } as never);
    expect(res).toEqual({ ok: false, refused: 'not_player' });
    expect(rows(w)).toHaveLength(0);
  });

  it('reporting your own seat is self', async () => {
    const w = await kit();
    const g = w.game(2);
    expect(await after(w, g, { targetSeat: 'p1' })).toEqual({ ok: false, refused: 'self' });
  });
});

describe('the game form: seat history', () => {
  /** p1 and p2 play; p2 leaves (out) at +10m and a newcomer takes the chair at +20m; p1 is removed at +30m; the game ends at +40m. */
  async function rotated() {
    const w = await kit();
    const g = w.game(3);
    const tVlemmo = g.subjects.p2!;
    w.clock.t += 10 * MIN;
    w.cw.games.note(g.room, { kind: 'out', seat: 'p2', reason: 'left' });
    w.clock.t += 10 * MIN;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-newcomer' }, 'Fenrisk');
    const newcomer = w.cw.rooms.subjectAt(g.room, 'p2')!;
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    w.clock.t += 10 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'host' });
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    return { w, g, tVlemmo, newcomer };
  }

  it('a past holder of a chair is a reporter who was seated: their room time is their own out', async () => {
    const { w, g, newcomer } = await rotated();
    const res = await after(w, g, { reporter: { subject: g.subjects.p2 }, targetSeat: 'p3' } as never);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res))).toMatchObject({ reporterSubject: g.subjects.p2, reporterHandle: 'Vlemmo', targetSubject: g.subjects.p3, filedAfter: NOW + 10 * MIN });
    expect(newcomer).not.toBe(g.subjects.p2);
  });

  it('the current holder of the chair is a seated reporter too, with the end of the game as the room time', async () => {
    const { w, g, newcomer } = await rotated();
    const res = await after(w, g, { reporter: { subject: newcomer }, targetSeat: 'p3' } as never);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res))).toMatchObject({ reporterSubject: newcomer, reporterHandle: 'Fenrisk', filedAfter: NOW + 40 * MIN });
  });

  it('the target is the person in the seat AT the reporter\'s room time: removed before the swap names the one who left', async () => {
    const { w, g } = await rotated();
    // p1 was removed at +30m; the chair of p2 changed hands at +20m, so at +30m it is the newcomer
    const late = await after(w, g, { targetSeat: 'p2' });
    expect(stored(w, idOf(late))).toMatchObject({ targetHandle: 'Fenrisk', filedAfter: NOW + 30 * MIN });
  });

  it('a reporter whose room time is before the swap reports the earlier holder, by name', async () => {
    const w = await kit();
    const g = w.game(3);
    w.clock.t += 5 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'host' });
    w.clock.t += 5 * MIN;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-newcomer' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const res = await after(w, g, { targetSeat: 'p2' });
    expect(stored(w, idOf(res))).toMatchObject({ filedAfter: NOW + 5 * MIN, targetSubject: g.subjects.p2, targetHandle: 'Vlemmo' });
    // p3 was never removed: their room time is the last event, after the swap, so the newcomer
    const h = await after(w, g, { reporter: { subject: g.subjects.p3 }, targetSeat: 'p2' } as never);
    expect(stored(w, idOf(h))).toMatchObject({ filedAfter: NOW + 10 * MIN, targetHandle: 'Fenrisk' });
  });

  it('the chair swap at exactly the room time is the newcomer (the replaced person is until, exclusive)', async () => {
    const w = await kit();
    const g = w.game(3);
    w.clock.t += 5 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'host' });
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-newcomer' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const res = await after(w, g, { targetSeat: 'p2' });
    expect(stored(w, idOf(res)).targetHandle).toBe('Fenrisk');
  });

  it('a reporter who went out and stayed to the end: the room time is their out, not the end', async () => {
    const w = await kit();
    const g = w.game(2);
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'out', seat: 'p2', reason: 'conceded' });
    w.clock.t += MIN;
    w.cw.games.end(g.room);
    const res = await after(w, g, { reporter: { subject: g.subjects.p2 }, targetSeat: 'p1' } as never);
    expect(stored(w, idOf(res)).filedAfter).toBe(NOW + MIN);
  });
});

describe('the game form: the room time', () => {
  it('is the reporter\'s own removal when the record has one', async () => {
    const w = await kit();
    const g = w.game(3);
    w.clock.t += 10 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'vote' });
    w.clock.t += 10 * MIN;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p3' });
    expect(stored(w, idOf(await after(w, g))).filedAfter).toBe(NOW + 10 * MIN);
  });

  it('is the reporter\'s own out, for any reason', async () => {
    for (const reason of ['conceded', 'left', 'timed_out', 'forfeit', 'lost'] as const) {
      const w = await kit();
      const g = w.game(2);
      w.clock.t += 4 * MIN;
      w.cw.games.note(g.room, { kind: 'out', seat: 'p1', reason });
      w.clock.t += 4 * MIN;
      w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p2' });
      expect(stored(w, idOf(await after(w, g))).filedAfter, reason).toBe(NOW + 4 * MIN);
    }
  });

  it('another seat\'s removal or out does not move it; it is the last event of the record', async () => {
    const w = await kit();
    const g = w.game(3);
    w.clock.t += 3 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p3', how: 'host' });
    w.clock.t += 3 * MIN;
    w.cw.games.note(g.room, { kind: 'out', seat: 'p2', reason: 'left' });
    expect(stored(w, idOf(await after(w, g, { targetSeat: 'p2' }))).filedAfter).toBe(NOW + 6 * MIN);
  });

  it('a bot taking over the reporter\'s seat is not an out: the room time is the last event', async () => {
    const w = await kit();
    const g = w.game(2);
    w.clock.t += 3 * MIN;
    w.cw.games.note(g.room, { kind: 'bot_took_over', seat: 'p1', cause: 'away' });
    w.clock.t += 3 * MIN;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p2' });
    expect(stored(w, idOf(await after(w, g))).filedAfter).toBe(NOW + 6 * MIN);
  });
});

describe('the game form: the excerpt', () => {
  /** p1 removed (host) at +1m with a snapshot, p3 removed (vote) at +2m with a snapshot; chat grows between. */
  async function chatty(over: Record<string, unknown> = {}) {
    const w = await kit(over);
    const g = w.game(4);
    w.cw.chat.accept(g.room, 'p1', 'zorbak one');
    w.cw.chat.accept(g.room, 'p2', 'vlemmo two');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'host' });
    w.cw.chat.accept(g.room, 'p2', 'vlemmo three');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p3', how: 'vote' });
    w.cw.chat.accept(g.room, 'p2', 'vlemmo four');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p4' });
    const snaps = w.row(g.id).events.filter((e) => e.kind === 'removed').map((e) => (e as { snapshot?: string | null }).snapshot);
    return { w, g, snaps };
  }

  it('is the snapshot nearest at or before the reporter\'s room time (their own removal)', async () => {
    const { w, g, snaps } = await chatty();
    expect(snaps.every((s) => typeof s === 'string')).toBe(true);
    const first = await after(w, g, { targetSeat: 'p2' });
    expect(stored(w, idOf(first)).excerpt.map((l) => l.raw)).toEqual(['zorbak one', 'vlemmo two']);
    const second = await after(w, g, { reporter: { subject: g.subjects.p3 }, targetSeat: 'p2' } as never);
    expect(stored(w, idOf(second)).excerpt.map((l) => l.raw)).toEqual(['zorbak one', 'vlemmo two', 'vlemmo three']);
  });

  it('a reporter still in the game at the end gets the latest snapshot at or before the last event, not the live chat after it', async () => {
    const { w, g } = await chatty();
    const res = await after(w, g, { reporter: { subject: g.subjects.p4 }, targetSeat: 'p2' } as never);
    expect(stored(w, idOf(res)).excerpt.map((l) => l.raw)).toEqual(['zorbak one', 'vlemmo two', 'vlemmo three']);
  });

  it('the people of the excerpt and its tags come with it', async () => {
    const { w, g } = await chatty();
    const r = stored(w, idOf(await after(w, g, { targetSeat: 'p2' })));
    expect(r.people).toEqual([g.subjects.p1, g.subjects.p2]);
    expect(r.excerpt.map((l) => l.p)).toEqual([0, 1]);
  });

  it('a snapshot taken AFTER the room time is never used', async () => {
    const w = await kit();
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p1', 'zorbak early');
    w.clock.t += 5 * MIN;
    w.cw.games.note(g.room, { kind: 'out', seat: 'p1', reason: 'left' });
    w.cw.chat.accept(g.room, 'p2', 'vlemmo late');
    w.clock.t += 5 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p3', how: 'host' });
    w.cw.rooms.close(g.room);
    const res = await after(w, g, { targetSeat: 'p2' });
    // p1's room time is their out at +5m, before the only snapshot (+10m): nothing, and the room is closed
    expect(stored(w, idOf(res))).toMatchObject({ filedAfter: NOW + 5 * MIN, excerpt: [], people: [] });
  });

  it('a snapshot taken exactly at the room time is used (at or before)', async () => {
    const w = await kit();
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p2', 'vlemmo first');
    w.clock.t += 5 * MIN;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'host' });
    w.cw.rooms.close(g.room);
    const res = await after(w, g, { targetSeat: 'p2' });
    expect(stored(w, idOf(res)).excerpt.map((l) => l.raw)).toEqual(['vlemmo first']);
  });

  it('a vote_started snapshot counts as well', async () => {
    const w = await kit();
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p2', 'vlemmo before the vote');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'vote_started', starter: 'p3', target: 'p2', voters: ['p1', 'p3'] });
    w.cw.rooms.close(g.room);
    expect(stored(w, idOf(await after(w, g))).excerpt.map((l) => l.raw)).toEqual(['vlemmo before the vote']);
  });

  it('with no snapshot in the record the live buffer is used while the room has one, as in 0.3.0', async () => {
    const w = await kit();
    const g = w.game(2);
    w.cw.chat.accept(g.room, 'p2', 'vlemmo live line');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p2' });
    expect(stored(w, idOf(await after(w, g))).excerpt.map((l) => l.raw)).toEqual(['vlemmo live line']);
  });

  it('with no snapshot and the room closed the excerpt is empty, and the record\'s tags and scope still apply', async () => {
    const w = await kit();
    const g = w.game(2, { tags: { mode: 'ranked', scope: 'creator:alice' } });
    w.cw.rooms.close(g.room);
    const r = stored(w, idOf(await after(w, g)));
    expect([r.excerpt, r.people]).toEqual([[], []]);
    expect(r.tags).toEqual({ mode: 'ranked', scope: 'creator:alice' });
    expect(r.scope).toBe('creator:alice');
  });

  it('a snapshot id the store no longer has falls back like a missing one', async () => {
    const { w, g } = await chatty();
    edit(w, g.id, (r) => ({ ...r, events: r.events.map((e) => (e.kind === 'removed' ? { ...e, snapshot: 'gone-snapshot' } : e)) }));
    w.cw.rooms.close(g.room);
    expect(stored(w, idOf(await after(w, g, { targetSeat: 'p2' }))).excerpt).toEqual([]);
  });

  it('a snapshot of another room is never used', async () => {
    const { w, g } = await chatty();
    const other = w.table(2);
    w.cw.chat.accept(other.room, 'p1', 'glarn in another room');
    const foreign = w.cw.evidence.snapshot(other.room)!;
    edit(w, g.id, (r) => ({ ...r, events: r.events.map((e) => (e.kind === 'removed' ? { ...e, snapshot: foreign } : e)) }));
    w.cw.rooms.close(g.room);
    expect(stored(w, idOf(await after(w, g, { targetSeat: 'p2' }))).excerpt).toEqual([]);
  });

  it('a snapshotId in the input is ignored (the record names its own)', async () => {
    const w = await kit();
    const g = w.game(2);
    w.cw.chat.accept(g.room, 'p2', 'vlemmo live');
    const snap = w.cw.evidence.snapshot(g.room)!;
    w.cw.chat.accept(g.room, 'p2', 'vlemmo more');
    w.cw.rooms.close(g.room);
    const r = stored(w, idOf(await after(w, g, { snapshotId: snap } as never)));
    expect(r.excerpt).toEqual([]);
  });
});

describe('the game form: the refusals, in order', () => {
  const shut = async (over: Record<string, unknown> = {}) => {
    const w = await kit(over);
    const g = w.game(3);
    return { w, g };
  };

  it('off: moderation is off', async () => {
    let on = true;
    const { w, g } = await shut({ enabled: () => on });
    on = false;
    expect(await after(w, g)).toEqual({ ok: false, refused: 'off' });
    expect(rows(w)).toHaveLength(0);
  });

  it('off: an unknown game, a malformed id, a non-text one, a null one, no input', async () => {
    const { w, g } = await shut();
    for (const gameId of ['no-such-game', '', 'a b', 'x'.repeat(129), 5, null, {}, ['x'], true]) {
      expect(await after(w, g, { gameId } as never), JSON.stringify(gameId)).toEqual({ ok: false, refused: 'off' });
    }
    expect(await w.cw.reports.submitAfter(null as never)).toEqual({ ok: false, refused: 'off' });
    expect(await w.cw.reports.submitAfter('x' as never)).toEqual({ ok: false, refused: 'off' });
    expect(rows(w)).toHaveLength(0);
  });

  it('off: a store that cannot keep games, a targetSeat that is not text, a reporter that is not an object', async () => {
    const store = new MemoryStore();
    for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) (store as unknown as Record<string, unknown>)[m] = undefined;
    const bare = await kit({}, store);
    expect(await bare.cw.reports.submitAfter({ gameId: 'g1', reporter: { subject: 'x' }, targetSeat: 'p2' } as never)).toEqual({ ok: false, refused: 'off' });
    const { w, g } = await shut();
    expect(await after(w, g, { reporter: 'p1' } as never)).toEqual({ ok: false, refused: 'off' });
    expect(await after(w, g, { reporter: null } as never)).toEqual({ ok: false, refused: 'off' });
    expect(await after(w, g, { reporter: [] } as never)).toEqual({ ok: false, refused: 'off' });
  });

  it('an unknown game is off, before the reason is read', async () => {
    const { w, g } = await shut();
    expect(await after(w, g, { gameId: 'no-such-game', reason: 'no_such_reason' })).toEqual({ ok: false, refused: 'off' });
  });

  it('the reason comes next: required, then unknown, before the time and the people', async () => {
    const req = await shut({ overrides: { reporting: { flow: 'reason_required' } } });
    expect(await after(req.w, req.g)).toEqual({ ok: false, refused: 'reason_required' });
    expect(await after(req.w, req.g, { reason: '  ' })).toEqual({ ok: false, refused: 'reason_required' });
    const { w, g } = await shut();
    w.clock.t += 30 * DAY;
    for (const bad of ['no_such_reason', 'impersonation', 5]) {
      expect(await after(w, g, { reason: bad as never, reporter: { subject: 'stranger' } } as never), String(bad)).toEqual({ ok: false, refused: 'reason_unknown' });
    }
  });

  it('too_late comes before the people: a stale game with a stranger as reporter is too_late, not not_player', async () => {
    const { w, g } = await shut();
    w.clock.t += 8 * DAY;
    expect(await after(w, g)).toEqual({ ok: false, refused: 'too_late' });
    expect(await after(w, g, { reporter: { subject: 'stranger' } } as never)).toEqual({ ok: false, refused: 'too_late' });
    expect(await after(w, g, { targetSeat: 'p1' })).toEqual({ ok: false, refused: 'too_late' });
    expect(rows(w)).toHaveLength(0);
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
  });

  it('too_late is measured against the room time: exactly the window old is in time, one millisecond more is late (afterWindowMs)', async () => {
    const { w, g } = await shut({ overrides: { reporting: { afterWindowMs: HOUR } } });
    w.clock.t += HOUR;
    expect(await after(w, g)).toMatchObject({ ok: true });
    const h = w.game(3);
    w.clock.t += HOUR + 1;
    expect(await after(w, h)).toEqual({ ok: false, refused: 'too_late' });
  });

  it('too_late uses the reporter\'s own removal, not the last event: removed long ago in a game that ran on', async () => {
    const { w, g } = await shut({ overrides: { reporting: { afterWindowMs: HOUR } } });
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p1', how: 'host' });
    w.clock.t += 2 * HOUR;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p3' });
    w.clock.t += 10 * MIN;
    // the game's last event is 10 minutes old, the reporter's removal 2 h 10 m old
    expect(await after(w, g)).toEqual({ ok: false, refused: 'too_late' });
    // a reporter still there at the last event is in time
    expect(await after(w, g, { reporter: { subject: g.subjects.p3 }, targetSeat: 'p2' } as never)).toMatchObject({ ok: true });
  });

  it('then the people: reporter not_player, then target not_player, then self; then suspended, rate, duplicate', async () => {
    const { w, g } = await shut();
    expect(await after(w, g, { reporter: { subject: 'stranger' }, targetSeat: 'p9' } as never)).toEqual({ ok: false, refused: 'not_player' });
    expect(await after(w, g, { targetSeat: 'p9' })).toEqual({ ok: false, refused: 'not_player' });
    expect(await after(w, g, { targetSeat: 'p1' })).toEqual({ ok: false, refused: 'self' });
    expect(await after(w, g, { targetSeat: 'p2' })).toMatchObject({ ok: true });
    expect(await after(w, g, { targetSeat: 'p2' })).toEqual({ ok: false, refused: 'duplicate' });
  });
});

describe('the 0.3.0 form is unchanged', () => {
  const REP = { clientKey: 'key-after-reporter' };
  const TGT = { clientKey: 'key-after-target' };
  async function room(w: K, name = 'room-old-1', lines: Array<[string, string]> = [['p1', 'zorbak first'], ['p2', 'vlemmo second']]) {
    w.cw.rooms.seat(name, 'p1', REP, 'Rep', { scope: 'creator:alice' });
    w.cw.rooms.seat(name, 'p2', TGT, 'Tgt', { scope: 'creator:alice' });
    for (const [seat, text] of lines) w.cw.chat.accept(name, seat, text);
    return name;
  }
  const old = (w: K, name: string, over: Record<string, unknown> = {}) =>
    w.cw.reports.submitAfter({ roomId: name, roomAt: NOW - HOUR, reporter: { ...REP, handle: 'Rep' }, target: { ...TGT, handle: 'Tgt' }, ...over } as never);

  it('files as before: the game\'s handles, no seats, the snapshot excerpt, filedAfter as given, no game', async () => {
    const w = await kit();
    const name = await room(w);
    const snap = w.cw.evidence.snapshot(name)!;
    w.cw.rooms.close(name);
    const res = await old(w, name, { snapshotId: snap, reason: 'harassment', note: ' he kept going ' });
    expect(res).toEqual({ ok: true, reportId: expect.any(String), remaining: 9 });
    const r = stored(w, idOf(res));
    expect([r.reporterHandle, r.targetHandle, r.reporterSeat, r.targetSeat]).toEqual(['Rep', 'Tgt', '', '']);
    expect(r.excerpt.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second']);
    expect(r).toMatchObject({ filedAfter: NOW - HOUR, scope: 'creator:alice', note: 'he kept going', reportedReason: 'harassment' });
    expect(r.gameId).toBeNull();
  });

  it('is never read as the game form: a room with a current game is not cited, and a stray targetSeat is ignored', async () => {
    const w = await kit();
    const g = w.game(2, { prefix: 'k-old' });
    const res = await w.cw.reports.submitAfter({ roomId: g.room, roomAt: NOW - HOUR, reporter: { clientKey: 'k-old-1', handle: 'A' }, target: { clientKey: 'k-old-2', handle: 'B' }, targetSeat: 'p9' } as never);
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, idOf(res))).toMatchObject({ gameId: null, filedAfter: NOW - HOUR, targetHandle: 'B' });
    expect(keep(w, g.id)).toBe(NOW + 7 * DAY);
  });

  it('an absent or undefined gameId is the old form', async () => {
    const w = await kit();
    const name = await room(w);
    expect(await old(w, name, { gameId: undefined })).toMatchObject({ ok: true });
  });

  it('keeps its refusals and their order: off, reason, too_late (before anyone is looked up), not_player, self', async () => {
    const w = await kit();
    const name = await room(w);
    expect(await old(w, name, { roomAt: 'soon' })).toEqual({ ok: false, refused: 'off' });
    expect(await old(w, name, { reason: 'no_such_reason', roomAt: NOW - 30 * DAY })).toEqual({ ok: false, refused: 'reason_unknown' });
    expect(await old(w, name, { roomAt: NOW - 30 * DAY, reporter: { clientKey: 'stale-1', handle: 'S' } })).toEqual({ ok: false, refused: 'too_late' });
    expect(w.cw.privacy.find({ clientKey: 'stale-1' })).toBeNull();
    expect(await old(w, name, { reporter: { ip: '1.2.3.4', handle: 'X' } })).toEqual({ ok: false, refused: 'not_player' });
    expect(await old(w, name, { target: { ...REP, handle: 'Me' } })).toEqual({ ok: false, refused: 'self' });
  });

  it('a person the kit has not seen is created by the old form, as before (the game vouches)', async () => {
    const w = await kit();
    const res = await old(w, 'room-nobody', { reporter: { clientKey: 'k-new-r', handle: 'R' }, target: { clientKey: 'k-new-t', handle: 'T' } });
    expect(res).toMatchObject({ ok: true });
    expect(w.cw.privacy.find({ clientKey: 'k-new-r' })).not.toBeNull();
  });
});

describe('the case read', () => {
  it('a game report reads game { id }; one with no game reads game null; the queue listing has neither', async () => {
    const w = await kit();
    const g = w.game(3);
    const withGame = idOf(await after(w, g));
    const t = w.table(2);
    const without = idOf(await live(w, t.room));
    expect((w.cw.reports.get(withGame) as { game?: unknown } | null)?.game).toEqual({ id: g.id });
    expect((w.cw.reports.get(without) as { game?: unknown } | null)?.game).toBeNull();
    for (const item of w.cw.reports.list({ status: 'open' }).items) expect('game' in item).toBe(false);
  });

  it('a scoped read carries the game too, and the queue item has the id as data only on the record', async () => {
    const w = await kit();
    const g = w.game(3, { tags: { scope: 'creator:alice' } });
    const id = idOf(await after(w, g));
    expect((w.cw.reports.get(id, { scope: ['creator:alice'] }) as { game?: unknown } | null)?.game).toEqual({ id: g.id });
    expect(w.cw.reports.get(id, { scope: ['creator:bob'] })).toBeNull();
  });

  it('the evidence read carries the label: the default, or the owner\'s, only when there is a link', async () => {
    const url = 'https://replays.example.test/m/{ref}';
    const a = await kit({ overrides: { reporting: { evidenceUrl: url } } });
    const ga = a.game(2);
    const ida = idOf(await after(a, ga, { evidenceRef: 'match_9' }));
    expect((a.cw.reports.get(ida) as { evidence?: unknown } | null)?.evidence).toEqual({ ref: 'match_9', url: 'https://replays.example.test/m/match_9', label: 'Match or replay' });
    const b = await kit({ overrides: { reporting: { evidenceUrl: url, evidenceLabel: 'Player logs' } } });
    const gb = b.game(2);
    const idb = idOf(await after(b, gb, { evidenceRef: 'match_9' }));
    expect((b.cw.reports.get(idb) as { evidence?: unknown } | null)?.evidence).toEqual({ ref: 'match_9', url: 'https://replays.example.test/m/match_9', label: 'Player logs' });
    const c = await kit();
    const gc = c.game(2);
    const idc = idOf(await after(c, gc, { evidenceRef: 'match_9' }));
    expect((c.cw.reports.get(idc) as { evidence?: unknown } | null)?.evidence).toEqual({ ref: 'match_9', url: null });
  });

  it('a report with a game and no evidence ref has evidence null (the game screen links the record itself)', async () => {
    const w = await kit({ overrides: { reporting: { evidenceUrl: 'https://replays.example.test/m/{ref}' } } });
    const g = w.game(2);
    const id = idOf(await after(w, g));
    expect(w.cw.reports.get(id)).toMatchObject({ evidence: null, game: { id: g.id } });
  });
});

describe('a rematch in the same room: the report takes the game\'s own scope and chat', () => {
  /** Game 1 in a room scoped to alice, chat in it, ended; then the room is closed and opened again under the same id, scoped to bob, and a second game starts with its own chat. */
  async function rematch(snapshot: boolean) {
    const w = await kit();
    const g = w.game(3, { tags: { scope: 'creator:alice' } });
    w.cw.chat.accept(g.room, 'p2', 'vlemmo in game one');
    w.clock.t += MIN;
    if (snapshot) w.cw.games.note(g.room, { kind: 'removed', seat: 'p3', how: 'host' });
    else w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p3' });
    w.cw.games.end(g.room);
    // the room is closed and opened again under the same id, now scoped to bob (a scope cannot change while a room is open)
    w.cw.rooms.close(g.room);
    for (const i of [1, 2, 3]) w.cw.rooms.seat(g.room, `p${i}`, { clientKey: `k-${g.room}-${i}` }, ['Zorbak', 'Vlemmo', 'Quissel'][i - 1]!, i === 1 ? { scope: 'creator:bob' } : undefined);
    const second = w.cw.games.start(g.room)!;
    w.cw.chat.accept(g.room, 'p2', 'vlemmo in game two');
    return { w, g, second };
  }

  it('the roster really holds the new scope (the setup of these tests)', async () => {
    const { w, g, second } = await rematch(false);
    expect(second).not.toBe(g.id);
    expect(w.row(second).scope).toBe('creator:bob');
    expect(w.row(g.id).scope).toBe('creator:alice');
  });

  it('no snapshot: the report about the old game is scoped to the old game (the record\'s tags), not the room\'s now', async () => {
    const { w, g } = await rematch(false);
    const r = stored(w, idOf(await after(w, g)));
    expect(r.tags).toEqual({ scope: 'creator:alice' });
    expect(r.scope).toBe('creator:alice');
    expect(w.cw.reports.get(r.id, { scope: ['creator:bob'] })).toBeNull();
    expect(w.cw.reports.get(r.id, { scope: ['creator:alice'] })).not.toBeNull();
  });

  it('with a snapshot: the same scope', async () => {
    const { w, g } = await rematch(true);
    const r = stored(w, idOf(await after(w, g)));
    expect(r.scope).toBe('creator:alice');
    expect(r.excerpt.map((l) => l.raw)).toEqual(['vlemmo in game one']);
  });

  it('with a snapshot, the record\'s tags still win over the snapshot\'s (both branches agree)', async () => {
    const { w, g } = await rematch(true);
    edit(w, g.id, (row) => ({ ...row, tags: { scope: 'creator:carol' }, scope: 'creator:carol' }));
    expect(stored(w, idOf(await after(w, g))).scope).toBe('creator:carol');
  });

  it('the old game\'s report does not take the new game\'s live chat: no excerpt', async () => {
    const { w, g } = await rematch(false);
    const r = stored(w, idOf(await after(w, g)));
    expect(r.excerpt).toEqual([]);
    expect(r.people).toEqual([]);
  });

  it('the report about the game running now still takes the live buffer, and its own scope', async () => {
    const { w, second } = await rematch(false);
    const subjects = { p1: w.cw.rooms.subjectAt(w.row(second).roomId, 'p1')! };
    const r = stored(w, idOf(await w.cw.reports.submitAfter({ gameId: second, reporter: { subject: subjects.p1 }, targetSeat: 'p2' } as never)));
    expect(r.excerpt.map((l) => l.raw)).toContain('vlemmo in game two');
    expect(r.scope).toBe('creator:bob');
  });

  it('a game that has ended while its room stays open and has no newer game still takes the live chat (as 0.3.0 would)', async () => {
    const w = await kit();
    const g = w.game(2, { tags: { scope: 'creator:alice' } });
    w.cw.chat.accept(g.room, 'p2', 'vlemmo after');
    w.cw.games.end(g.room);
    expect(w.cw.games.current(g.room)).toBeNull();
    const r = stored(w, idOf(await after(w, g)));
    expect(r.excerpt.map((l) => l.raw)).toEqual(['vlemmo after']);
    expect(r.scope).toBe('creator:alice');
  });

  it('an ended game, then a new game started in the same open room: the old one has no excerpt, the new one has the live chat', async () => {
    const w = await kit();
    const g = w.game(2);
    w.cw.chat.accept(g.room, 'p2', 'vlemmo of game one');
    w.clock.t += MIN;
    w.cw.games.end(g.room);
    w.clock.t += MIN;
    const second = w.cw.games.start(g.room)!;
    w.cw.chat.accept(g.room, 'p2', 'vlemmo of game two');
    expect(stored(w, idOf(await after(w, g))).excerpt).toEqual([]);
    const r = stored(w, idOf(await w.cw.reports.submitAfter({ gameId: second, reporter: { subject: g.subjects.p2 }, targetSeat: 'p1' } as never)));
    expect(r.excerpt.map((l) => l.raw)).toContain('vlemmo of game two');
  });

  it('a room that ran two games, both ended, none newer: only the latest one takes the live chat', async () => {
    const w = await kit();
    const g = w.game(2);
    w.clock.t += MIN;
    w.cw.games.end(g.room);
    w.clock.t += MIN;
    const second = w.cw.games.start(g.room)!;
    w.cw.chat.accept(g.room, 'p2', 'vlemmo in the last game');
    w.clock.t += MIN;
    w.cw.games.end(g.room);
    expect(stored(w, idOf(await after(w, g))).excerpt).toEqual([]);
    const r = stored(w, idOf(await w.cw.reports.submitAfter({ gameId: second, reporter: { subject: g.subjects.p2 }, targetSeat: 'p1' } as never)));
    expect(r.excerpt.map((l) => l.raw)).toEqual(['vlemmo in the last game']);
  });

  it('a store that cannot list games gives no live excerpt for an ended game (it cannot tell it is the latest)', async () => {
    const w = await kit();
    const g = w.game(2);
    w.cw.chat.accept(g.room, 'p2', 'vlemmo after');
    w.cw.games.end(g.room);
    (w.memory as unknown as Record<string, unknown>).listGames = undefined;
    expect(stored(w, idOf(await after(w, g))).excerpt).toEqual([]);
  });

  it('a record with no tags falls back to the room\'s', async () => {
    const w = await kit();
    const g = w.game(2, { tags: { scope: 'creator:alice' } });
    edit(w, g.id, (row) => ({ ...row, tags: {}, scope: null }));
    expect(stored(w, idOf(await after(w, g))).scope).toBe('creator:alice');
  });
});
