import { describe, expect, it } from 'vitest';
import type { ActivityCheck, GameRow, StoredGameEvent, StoredReport } from '../src/types.js';
import type { AfterGameReportInput } from '../src/reports.js';
import { gworld, MIN, NOW } from './gamesWorld.js';
import type { GamesWorld } from './gamesWorld.js';

// The activity check on a report (0.4.0 task 4, design section 6): a report under a reason with `check: 'activity'` (the built-in `afk` by default) gets an `activityCheck` computed once at filing,
// live or with the game form of `submitAfter`, stored with it and carried by the case read. Synthetic names only.

const SEC = 1000;
const IDLE = 60_000;
const MIN_CHECK = 300_000;

interface Seen {
  reported: StoredReport[];
}
async function kit(over: Record<string, unknown> = {}): Promise<GamesWorld & Seen> {
  const reported: StoredReport[] = [];
  const w = await gworld({ onReport: (r: StoredReport) => void reported.push(r), ...over } as never);
  return Object.assign(w, { reported });
}
type K = GamesWorld & Seen;

/** A table with a TRACKED game; p1 reports p2. */
function tracked(w: K, n = 3, activity: boolean | 'engine' = true) {
  const t = w.table(n);
  const id = w.cw.games.start(t.room, { activity })!;
  // The server of a kit-measured game says whom it waits on from the start: an empty list is still a call.
  if (activity === true) w.cw.games.waiting(t.room, []);
  return { ...t, id };
}
type T = ReturnType<typeof tracked>;

const live = (w: K, room: string, over: Record<string, unknown> = {}) => w.cw.reports.submit({ roomId: room, reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk', ...over } as never);
const idOf = (res: unknown): string => {
  const r = res as { ok: boolean; reportId?: string; refused?: string };
  if (!r.ok) throw new Error(`refused: ${r.refused}`);
  return r.reportId!;
};
const stored = (w: K, id: string): StoredReport => w.store.loadReport(id) as StoredReport;
const checkOf = (w: K, id: string): ActivityCheck | undefined => stored(w, id).activityCheck ?? undefined;
const after = (w: K, g: { id: string; subjects: Record<string, string> }, over: Partial<AfterGameReportInput> & { reason?: string } = {}) =>
  w.cw.reports.submitAfter({ gameId: g.id, reporter: { subject: g.subjects.p1! }, targetSeat: 'p2', reason: 'afk', ...over } as never);
const events = (w: K, id: string): StoredGameEvent[] => w.row(id).events;
const idles = (w: K, id: string) => events(w, id).filter((e) => e.kind === 'idle');
const note = (w: K, t: T, e: Record<string, unknown>, at?: number): boolean => w.cw.games.note(t.room, e as never, at);

describe('a live report under afk', () => {
  it('with no game in the room: unclear, no_game, zeros, the window is the filing time; the check is stored', async () => {
    const w = await kit();
    const t = w.table(2);
    const id = idOf(await live(w, t.room));
    expect(stored(w, id).gameId).toBeNull();
    expect(checkOf(w, id)).toEqual({ verdict: 'unclear', why: 'no_game', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 0, window: { from: NOW, to: NOW } });
  });

  it('a game that ended is no game either', async () => {
    const w = await kit();
    const g = tracked(w);
    w.cw.games.end(g.room);
    expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'unclear', why: 'no_game' });
  });

  it('an untracked game: not_tracked, with the play measured', async () => {
    const w = await kit();
    const g = tracked(w, 3, false);
    w.clock.t += 20 * MIN;
    expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'unclear', why: 'not_tracked', playedMs: 20 * MIN, window: { from: NOW, to: NOW + 20 * MIN } });
  });

  it('a tracked game with minCheckMs - 1 of play: too_short; with exactly minCheckMs: contradicts', async () => {
    const w = await kit();
    const a = tracked(w);
    w.clock.t += MIN_CHECK - 1;
    expect(checkOf(w, idOf(await live(w, a.room)))).toMatchObject({ verdict: 'unclear', why: 'too_short', playedMs: MIN_CHECK - 1 });
    const w2 = await kit();
    const b = tracked(w2);
    w2.clock.t += MIN_CHECK;
    expect(checkOf(w2, idOf(await live(w2, b.room)))).toEqual({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: MIN_CHECK, idleMs: 60_000, window: { from: NOW, to: NOW + MIN_CHECK } });
  });

  it('games.minCheckMs and games.idleMs move the lines', async () => {
    const w = await kit({ games: { minCheckMs: 60_000, idleMs: 10_000 } });
    const g = tracked(w);
    note(w, g, { kind: 'idle', seat: 'p2', ms: 9_999 }, NOW);
    w.clock.t += 60_000;
    expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'contradicts', why: 'active', idleStretches: 0 });
    const w2 = await kit({ games: { minCheckMs: 60_000, idleMs: 10_000 } });
    const h = tracked(w2);
    note(w2, h, { kind: 'idle', seat: 'p2', ms: 10_000 }, NOW);
    w2.clock.t += 60_000;
    expect(checkOf(w2, idOf(await live(w2, h.room)))).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
  });

  describe('what supports it', () => {
    it.each([
      ['left', 'left'],
      ['timed_out', 'timed_out'],
      ['forfeit', 'left'],
    ] as const)('the target went out by %s: supports, %s', async (reason, why) => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 2 * MIN;
      note(w, g, { kind: 'out', seat: 'p2', reason });
      w.clock.t += 8 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'supports', why, playedMs: 2 * MIN });
    });

    it('neither conceding nor losing supports it: they finished their game', async () => {
      for (const [reason, want] of [
        ['conceded', { verdict: 'contradicts', why: 'active', playedMs: 6 * MIN }],
        ['lost', { verdict: 'contradicts', why: 'active', playedMs: 6 * MIN }],
      ] as const) {
        const w = await kit();
        const g = tracked(w);
        w.clock.t += 6 * MIN;
        note(w, g, { kind: 'out', seat: 'p2', reason });
        w.clock.t += 6 * MIN;
        expect(checkOf(w, idOf(await live(w, g.room))), reason).toMatchObject(want);
      }
    });

    it('a stretch of exactly idleMs supports; one millisecond less does not (measured by waiting and acted)', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += IDLE;
      w.cw.games.acted(g.room, 'p2');
      w.clock.t += 5 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: IDLE });
      const w2 = await kit();
      const h = tracked(w2);
      w2.cw.games.waiting(h.room, ['p2']);
      w2.clock.t += IDLE - 1;
      w2.cw.games.acted(h.room, 'p2');
      w2.clock.t += 5 * MIN;
      expect(checkOf(w2, idOf(await live(w2, h.room)))).toMatchObject({ verdict: 'contradicts', why: 'active', idleStretches: 0 });
    });

    it('away exactly idleMs supports; one millisecond less does not', async () => {
      const w = await kit();
      const g = tracked(w);
      note(w, g, { kind: 'disconnected', seat: 'p2' });
      w.clock.t += IDLE;
      note(w, g, { kind: 'reconnected', seat: 'p2' });
      w.clock.t += 5 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'supports', why: 'away', awayMs: IDLE });
      const w2 = await kit();
      const h = tracked(w2);
      note(w2, h, { kind: 'disconnected', seat: 'p2' });
      w2.clock.t += IDLE - 1;
      note(w2, h, { kind: 'reconnected', seat: 'p2' });
      w2.clock.t += 5 * MIN;
      expect(checkOf(w2, idOf(await live(w2, h.room)))).toMatchObject({ verdict: 'contradicts', awayMs: IDLE - 1 });
    });

    it('a disconnect that is still open at the filing counts up to it', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += MIN;
      note(w, g, { kind: 'disconnected', seat: 'p2' });
      w.clock.t += 2 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'supports', why: 'away', awayMs: 2 * MIN });
    });

    it('a blip is not away', async () => {
      const w = await kit();
      const g = tracked(w);
      note(w, g, { kind: 'disconnected', seat: 'p2' });
      w.clock.t += 10 * SEC;
      note(w, g, { kind: 'reconnected', seat: 'p2' });
      w.clock.t += 6 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'contradicts', awayMs: 0 });
    });

    it('the strongest reason is named: leaving, then idle, then away', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 6 * MIN;
      note(w, g, { kind: 'idle', seat: 'p2', ms: 2 * MIN }, NOW);
      note(w, g, { kind: 'disconnected', seat: 'p2' }, NOW + 3 * MIN);
      note(w, g, { kind: 'reconnected', seat: 'p2' }, NOW + 5 * MIN);
      const withBoth = idOf(await live(w, g.room));
      expect(checkOf(w, withBoth)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, awayMs: 2 * MIN });
      const w2 = await kit();
      const h = tracked(w2);
      w2.clock.t += 6 * MIN;
      note(w2, h, { kind: 'idle', seat: 'p2', ms: 2 * MIN }, NOW);
      note(w2, h, { kind: 'out', seat: 'p2', reason: 'timed_out' }, NOW + 3 * MIN);
      expect(checkOf(w2, idOf(await live(w2, h.room)))).toMatchObject({ why: 'timed_out' });
    });
  });

  describe('the open stretch is flushed first', () => {
    it('"idle right now for 3 minutes" counts: one idle event is stored and the check sees it', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 3 * MIN;
      const id = idOf(await live(w, g.room));
      expect(checkOf(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: 3 * MIN });
      expect(idles(w, g.id)).toEqual([{ kind: 'idle', seat: 'p2', ms: 3 * MIN, connected: true, at: NOW }]);
    });

    it('the wait goes on from the filing: what remains is measured from then, not stored twice', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 3 * MIN;
      await live(w, g.room);
      w.clock.t += 30 * SEC;
      w.cw.games.acted(g.room, 'p2');
      expect(idles(w, g.id)).toHaveLength(1);
      // A wait that runs on past idleMs more is a second stretch.
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 2 * MIN;
      w.cw.games.acted(g.room, 'p2');
      expect(idles(w, g.id)).toHaveLength(2);
    });

    it('a wait that has not reached idleMs is not stored and is not cut: it still counts whole later', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 59 * SEC;
      const id = idOf(await live(w, g.room));
      expect(checkOf(w, id)).toMatchObject({ idleStretches: 0 });
      expect(idles(w, g.id)).toEqual([]);
      w.clock.t += 61 * SEC;
      w.cw.games.acted(g.room, 'p2');
      expect(idles(w, g.id).map((e) => (e as { ms: number }).ms)).toEqual([2 * MIN]);
    });

    it('only the target\'s seat is flushed; the table\'s other waits stay open', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2', 'p3']);
      w.clock.t += 3 * MIN;
      await live(w, g.room);
      expect(idles(w, g.id).map((e) => (e as { seat: string }).seat)).toEqual(['p2']);
      w.cw.games.acted(g.room, 'p3');
      expect(idles(w, g.id).map((e) => (e as { seat: string }).seat).sort()).toEqual(['p2', 'p3']);
    });

    it('connected on the flushed stretch comes from the disconnect state', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += MIN;
      note(w, g, { kind: 'disconnected', seat: 'p2' });
      w.clock.t += 2 * MIN;
      await live(w, g.room);
      expect(idles(w, g.id)[0]).toMatchObject({ connected: false });
    });

    it('a reason with no check flushes nothing', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 3 * MIN;
      await live(w, g.room, { reason: 'harassment' });
      expect(idles(w, g.id)).toEqual([]);
    });

    it('a refused report flushes nothing and makes no check', async () => {
      const w = await kit();
      const g = tracked(w);
      expect(idOf(await live(w, g.room))).toBeTruthy();
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 3 * MIN;
      expect(await live(w, g.room)).toMatchObject({ ok: false, refused: 'duplicate' });
      expect(idles(w, g.id)).toEqual([]);
      const self = await w.cw.reports.submit({ roomId: g.room, reporterSeat: 'p1', targetSeat: 'p1', reason: 'afk' } as never);
      expect(self).toMatchObject({ ok: false, refused: 'self' });
      expect(idles(w, g.id)).toEqual([]);
    });

    it('an untracked game has nothing to flush', async () => {
      const w = await kit();
      const g = tracked(w, 3, false);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 3 * MIN;
      const id = idOf(await live(w, g.room));
      expect(checkOf(w, id)).toMatchObject({ why: 'not_tracked' });
      expect(idles(w, g.id)).toEqual([]);
    });
  });

  describe('the window and the person', () => {
    it('runs from the start of the game to the filing time', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 12 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))?.window).toEqual({ from: NOW, to: NOW + 12 * MIN });
    });

    it('a person who joined mid-game starts at the join', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 4 * MIN;
      w.cw.rooms.seat(g.room, 'p4', { clientKey: 'k-late' }, 'Fenrisk');
      expect(note(w, g, { kind: 'joined', seat: 'p4' })).toBe(true);
      w.clock.t += 7 * MIN;
      const id = idOf(await live(w, g.room, { targetSeat: 'p4' }));
      expect(checkOf(w, id)).toMatchObject({ verdict: 'contradicts', playedMs: 7 * MIN, window: { from: NOW + 4 * MIN, to: NOW + 11 * MIN } });
    });

    it('the person in the chair now is the target, not the one who left it', async () => {
      const w = await kit();
      const g = tracked(w);
      // The first holder of p2 kept the table waiting for 3 minutes, then a newcomer took the chair.
      note(w, g, { kind: 'idle', seat: 'p2', ms: 3 * MIN }, NOW);
      w.clock.t += 4 * MIN;
      w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-new-p2' }, 'Tarvo');
      note(w, g, { kind: 'joined', seat: 'p2' });
      w.clock.t += 3 * MIN;
      const id = idOf(await live(w, g.room));
      expect(checkOf(w, id)).toMatchObject({ verdict: 'unclear', why: 'too_short', idleStretches: 0, playedMs: 3 * MIN, window: { from: NOW + 4 * MIN, to: NOW + 7 * MIN } });
    });

    it('time as a bot played the seat is not play', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 2 * MIN;
      note(w, g, { kind: 'bot_took_over', seat: 'p2', cause: 'other' });
      w.clock.t += 20 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'unclear', why: 'too_short', playedMs: 2 * MIN });
    });

    it('a person the record has no seat for: no_game, though the room has a game', async () => {
      const w = await kit();
      const g = tracked(w);
      w.cw.rooms.seat(g.room, 'p9', { clientKey: 'k-unrecorded' }, 'Glarn');
      w.clock.t += 10 * MIN;
      const id = idOf(await live(w, g.room, { targetSeat: 'p9' }));
      expect(stored(w, id).gameId).toBe(g.id);
      expect(checkOf(w, id)).toMatchObject({ verdict: 'unclear', why: 'no_game', playedMs: 0 });
    });
  });

  describe('which reasons get a check', () => {
    it('a reason with no check gets none: the field is absent', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      for (const reason of ['harassment', 'cheating', 'other']) {
        const t = w.table(2);
        w.cw.games.start(t.room, { activity: true });
        w.cw.games.waiting(t.room, []);
        const id = idOf(await live(w, t.room, { reason }));
        expect(checkOf(w, id), reason).toBeUndefined();
        expect('activityCheck' in stored(w, id) && stored(w, id).activityCheck !== null, reason).toBe(false);
      }
      expect(g.id).toBeTruthy();
    });

    it('a report with no reason gets none', async () => {
      const w = await kit();
      const g = tracked(w);
      const res = await w.cw.reports.submit({ roomId: g.room, reporterSeat: 'p1', targetSeat: 'p2' });
      expect(checkOf(w, idOf(res))).toBeUndefined();
    });

    it('afk with the check switched off (null) gets none', async () => {
      const base = (await gworld()).cw.profile.reporting.reasons.map((r) => ({ ...r }));
      const reasons = base.map((r) => (r.id === 'afk' ? { ...r, check: null } : r));
      const w = await kit({ overrides: { reporting: { reasons } } });
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room)))).toBeUndefined();
    });

    it('a reason of your own that asks for the check gets it', async () => {
      const base = (await gworld()).cw.profile.reporting.reasons.map((r) => ({ ...r }));
      const w = await kit({ overrides: { reporting: { reasons: [...base, { id: 'rage_quit', label: 'Rage quit', check: 'activity' }] } } });
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      expect(checkOf(w, idOf(await live(w, g.room, { reason: 'rage_quit' })))).toMatchObject({ verdict: 'contradicts', why: 'active' });
    });

    it('the 0.1.1 category disruption reads as griefing, which has no check', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      const res = await w.cw.reports.submit({ roomId: g.room, reporterSeat: 'p1', targetSeat: 'p2', category: 'disruption' } as never);
      expect(checkOf(w, idOf(res))).toBeUndefined();
    });
  });

  describe('computed once, never recomputed', () => {
    it('what happens after the filing changes nothing: the stored check, the case read and the report handed to onReport agree', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 6 * MIN;
      const id = idOf(await live(w, g.room));
      const first = structuredClone(checkOf(w, id));
      expect(first).toMatchObject({ verdict: 'contradicts' });
      w.clock.t += 5 * MIN;
      note(w, g, { kind: 'out', seat: 'p2', reason: 'left' });
      note(w, g, { kind: 'idle', seat: 'p2', ms: 5 * MIN }, NOW);
      w.cw.games.end(g.room);
      expect(checkOf(w, id)).toEqual(first);
      expect((w.cw.reports.get(id) as { activityCheck?: unknown } | null)?.activityCheck).toEqual(first);
      expect(w.reported.find((r) => r.id === id)?.activityCheck).toEqual(first);
    });

    it('a decision on the report does not recompute it', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 6 * MIN;
      const id = idOf(await live(w, g.room));
      const first = structuredClone(checkOf(w, id));
      w.cw.games.note(g.room, { kind: 'out', seat: 'p2', reason: 'left' });
      const done = await w.cw.reports.dismissMany({ scope: { reporter: g.subjects.p1! }, actor: 'mod-a@example.test' });
      expect(done).toMatchObject({ ok: true, dismissed: 1 });
      expect(stored(w, id)).toMatchObject({ status: 'dismissed' });
      expect(checkOf(w, id)).toEqual(first);
    });

    it('another report about the same game later has its own check, made then', async () => {
      const w = await kit();
      const g = tracked(w, 4);
      w.clock.t += 6 * MIN;
      const a = idOf(await live(w, g.room));
      w.clock.t += 6 * MIN;
      const b = idOf(await live(w, g.room, { reporterSeat: 'p3' }));
      expect(checkOf(w, a)?.window.to).toBe(NOW + 6 * MIN);
      expect(checkOf(w, b)?.window.to).toBe(NOW + 12 * MIN);
    });
  });

  describe('what is carried', () => {
    it('the check is the report\'s own, with exactly the documented fields and no name, id or seat in it', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      const id = idOf(await live(w, g.room));
      const c = checkOf(w, id)!;
      expect(Object.keys(c).sort()).toEqual(['awayMs', 'idleMs', 'idleStretches', 'longestIdleMs', 'playedMs', 'verdict', 'why', 'window']);
      expect(Object.keys(c.window).sort()).toEqual(['from', 'to']);
      const json = JSON.stringify(c);
      for (const secret of ['Vlemmo', 'Zorbak', g.subjects.p2!, g.room, g.id, 'p2']) expect(json).not.toContain(secret);
    });

    it('the case read and the queue listing carry it', async () => {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      const id = idOf(await live(w, g.room));
      const read = w.cw.reports.get(id) as { activityCheck?: ActivityCheck } | null;
      expect(read?.activityCheck).toMatchObject({ verdict: 'contradicts', why: 'active' });
      const item = w.cw.reports.list({ status: 'open' }).items.find((i) => i.id === id) as { activityCheck?: ActivityCheck } | undefined;
      expect(item?.activityCheck).toMatchObject({ verdict: 'contradicts' });
    });

    it('a scoped read carries it, and one outside the scope sees nothing', async () => {
      const w = await kit();
      const t = w.table(3, { tags: { scope: 'creator:alice' } });
      w.cw.games.start(t.room, { activity: true });
      w.cw.games.waiting(t.room, []);
      w.clock.t += 10 * MIN;
      const id = idOf(await live(w, t.room));
      expect((w.cw.reports.get(id, { scope: ['creator:alice'] }) as { activityCheck?: unknown } | null)?.activityCheck).toMatchObject({ verdict: 'contradicts' });
      expect(w.cw.reports.get(id, { scope: ['creator:bob'] })).toBeNull();
    });

    it('a report that has none reads without the field', async () => {
      const w = await kit();
      const g = tracked(w);
      const id = idOf(await live(w, g.room, { reason: 'harassment' }));
      const read = w.cw.reports.get(id) as { activityCheck?: unknown } | null;
      expect(read?.activityCheck ?? null).toBeNull();
    });
  });

  it('a store failure while the check is made files the report without one (never refuses it)', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 6 * MIN;
    const store = w.store as unknown as { loadGame: (id: string) => GameRow | null };
    const orig = store.loadGame.bind(store);
    let calls = 0;
    store.loadGame = (id) => {
      calls += 1;
      // The report path reads the record twice before the check (the game it cites); the check's own read fails.
      if (calls > 1) throw new Error('disk gone');
      return orig(id);
    };
    const res = await live(w, g.room);
    store.loadGame = orig;
    expect(res).toMatchObject({ ok: true });
    expect(checkOf(w, idOf(res))).toBeUndefined();
  });
});

describe('a report filed after the game (the game form)', () => {
  /** A tracked game of 3 people that ran `mins` minutes and ended. */
  function ran(w: K, mins: number) {
    const g = tracked(w);
    w.clock.t += mins * MIN;
    w.cw.games.end(g.room);
    return g;
  }

  it('the window ends at the room time: the game\'s last event when the reporter did not go out', async () => {
    const w = await kit();
    const g = ran(w, 10);
    const id = idOf(await after(w, g));
    expect(checkOf(w, id)).toEqual({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 10 * MIN, idleMs: 60_000, window: { from: NOW, to: NOW + 10 * MIN } });
  });

  it('the window ends at the reporter\'s own out time, and what the target did after it is not read', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 4 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.clock.t += 2 * MIN;
    note(w, g, { kind: 'out', seat: 'p2', reason: 'left' });
    note(w, g, { kind: 'idle', seat: 'p2', ms: 90 * SEC }, NOW + 5 * MIN);
    w.clock.t += 4 * MIN;
    w.cw.games.end(g.room);
    expect(checkOf(w, idOf(await after(w, g)))).toMatchObject({ verdict: 'unclear', why: 'too_short', idleStretches: 0, playedMs: 4 * MIN, window: { from: NOW, to: NOW + 4 * MIN } });
  });

  it('what the target did before the room time counts', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += MIN;
    note(w, g, { kind: 'out', seat: 'p2', reason: 'timed_out' });
    w.clock.t += 5 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'lost' });
    w.cw.games.end(g.room);
    expect(checkOf(w, idOf(await after(w, g)))).toMatchObject({ verdict: 'supports', why: 'timed_out', window: { to: NOW + 6 * MIN } });
  });

  it('an untracked game: not_tracked', async () => {
    const w = await kit();
    const g = tracked(w, 3, false);
    w.clock.t += 20 * MIN;
    w.cw.games.end(g.room);
    expect(checkOf(w, idOf(await after(w, g)))).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('the boundaries are the same: minCheckMs - 1 is too short and minCheckMs contradicts', async () => {
    const w = await kit();
    const a = tracked(w);
    w.clock.t += MIN_CHECK - 1;
    w.cw.games.end(a.room);
    expect(checkOf(w, idOf(await after(w, a)))).toMatchObject({ why: 'too_short', playedMs: MIN_CHECK - 1 });
    const w2 = await kit();
    const b = tracked(w2);
    w2.clock.t += MIN_CHECK;
    w2.cw.games.end(b.room);
    expect(checkOf(w2, idOf(await after(w2, b)))).toMatchObject({ verdict: 'contradicts', why: 'active', playedMs: MIN_CHECK });
  });

  it('a reason with no check gets none; afk gets one', async () => {
    const w = await kit();
    const g = ran(w, 10);
    expect(checkOf(w, idOf(await after(w, g, { reason: 'harassment' })))).toBeUndefined();
    const w2 = await kit();
    const h = ran(w2, 10);
    expect(checkOf(w2, idOf(await after(w2, h)))).toBeDefined();
  });

  it('no stretch is flushed for it (the game is over), and the record gets no event', async () => {
    const w = await kit();
    const g = tracked(w);
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    const before = events(w, g.id).length;
    await after(w, g);
    expect(events(w, g.id)).toHaveLength(before);
  });

  it('is stored once; a second report of the pair is a duplicate and writes nothing', async () => {
    const w = await kit();
    const g = ran(w, 10);
    const id = idOf(await after(w, g));
    expect(await after(w, g)).toMatchObject({ ok: false, refused: 'duplicate' });
    expect(checkOf(w, id)).toMatchObject({ verdict: 'contradicts' });
  });

  it('the case read carries it, and the report handed to onReport', async () => {
    const w = await kit();
    const g = ran(w, 10);
    const id = idOf(await after(w, g));
    expect((w.cw.reports.get(id) as { activityCheck?: unknown } | null)?.activityCheck).toMatchObject({ verdict: 'contradicts' });
    expect(w.reported.find((r) => r.id === id)?.activityCheck).toMatchObject({ verdict: 'contradicts' });
  });

  it('a target who joined after the room time is filed, but the check says the record has no play of them by then', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 5 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'left' });
    w.clock.t += 5 * MIN;
    w.cw.rooms.seat(g.room, 'p4', { clientKey: 'k-after' }, 'Fenrisk');
    note(w, g, { kind: 'joined', seat: 'p4' });
    w.cw.games.end(g.room);
    const res = await after(w, g, { targetSeat: 'p4' });
    expect(checkOf(w, idOf(res))).toMatchObject({ verdict: 'unclear', why: 'no_game', playedMs: 0, window: { from: NOW + 5 * MIN, to: NOW + 5 * MIN } });
  });

  it('the 0.3.0 form of submitAfter has no game: under afk it carries unclear / no_game, with the room time as the window', async () => {
    const w = await kit();
    const g = tracked(w);
    const res = await w.cw.reports.submitAfter({
      roomId: g.room,
      roomAt: NOW,
      reporter: { subject: g.subjects.p1!, handle: 'Zorbak' },
      target: { subject: g.subjects.p2!, handle: 'Vlemmo' },
      reason: 'afk',
    } as never);
    expect(res).toMatchObject({ ok: true });
    expect(checkOf(w, idOf(res))).toEqual({ verdict: 'unclear', why: 'no_game', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 0, window: { from: NOW, to: NOW } });
    // and under a reason with no check, nothing
    const t = w.table(2);
    const res2 = await w.cw.reports.submitAfter({ roomId: t.room, roomAt: NOW, reporter: { subject: t.subjects.p1!, handle: 'Rep' }, target: { subject: t.subjects.p2!, handle: 'Tgt' }, reason: 'harassment' } as never);
    expect(checkOf(w, idOf(res2))).toBeUndefined();
  });
});
