import { describe, expect, it } from 'vitest';
import type { ActivityCheck, GameRow, StoredGameEvent, StoredReport } from '../src/types.js';
import { gworld, MIN, NOW } from './gamesWorld.js';
import type { GamesWorld } from './gamesWorld.js';

// A check that could still change is not stored as a verdict (0.4.0 task 4, fix round 1): when the target has an open wait or an open disconnect at the filing, or the game's engine measures and
// reports late, the check is `pending` with a `settleAt`, and it settles once (the same window, what arrived since counted) when a staff read comes after `settleAt`, or the retention pass runs.
// A check only clears a player on complete data. Synthetic names only.

const SEC = 1000;
const IDLE = 60_000;
const SETTLE = IDLE + 30_000;

type K = GamesWorld & { reported: StoredReport[] };
async function kit(over: Record<string, unknown> = {}): Promise<K> {
  const reported: StoredReport[] = [];
  const w = await gworld({ onReport: (r: StoredReport) => void reported.push(r), ...over } as never);
  return Object.assign(w, { reported });
}

/** A table with a game that tracks activity (kit mode, the server has said whom it waits on, or the engine mode); p1 reports p2. */
function tracked(w: K, mode: true | 'engine' = true, n = 3) {
  const t = w.table(n);
  const id = w.cw.games.start(t.room, { activity: mode })!;
  if (mode === true) w.cw.games.waiting(t.room, []);
  return { ...t, id };
}
type T = ReturnType<typeof tracked>;

const live = (w: K, room: string, over: Record<string, unknown> = {}) => w.cw.reports.submit({ roomId: room, reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk', ...over } as never);
const idOf = (res: unknown): string => {
  const r = res as { ok: boolean; reportId?: string; refused?: string };
  if (!r.ok) throw new Error(`refused: ${r.refused}`);
  return r.reportId!;
};
const stored = (w: K, id: string): ActivityCheck | undefined => (w.store.loadReport(id) as StoredReport).activityCheck ?? undefined;
const read = (w: K, id: string): ActivityCheck | undefined => (w.cw.reports.get(id) as { activityCheck?: ActivityCheck } | null)?.activityCheck;
const note = (w: K, t: T, e: Record<string, unknown>, at?: number): boolean => w.cw.games.note(t.room, e as never, at);
const idles = (w: K, id: string) => (w.row(id).events as StoredGameEvent[]).filter((e) => e.kind === 'idle') as Array<{ kind: 'idle'; seat: string; ms: number; at: number; connected: boolean }>;
const hasSettleMethod = (w: K): boolean => typeof (w.store as unknown as { settleActivityCheck?: unknown }).settleActivityCheck === 'function';

describe('pending at the filing: an open wait', () => {
  it('a wait of 59 s is pending (never stored as a short stretch), with the counts and window of the filing', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 59 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toEqual({
      verdict: 'pending',
      why: 'checking',
      idleStretches: 0,
      longestIdleMs: 0,
      awayMs: 0,
      playedMs: 10 * MIN + 59 * SEC,
      idleMs: 60_000,
      window: { from: NOW, to: filed },
      settleAt: filed + SETTLE,
      pendingFor: 'wait',
      waitFrom: filed - 59 * SEC,
    });
    expect(idles(w, g.id)).toEqual([]);
  });

  it('settles to supports once the wait has passed idleMs, and the stretch is stored then, whole', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    const started = w.clock.t;
    w.clock.t += 59 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t = filed + SETTLE - 1;
    expect(read(w, id)).toMatchObject({ verdict: 'pending', settleAt: filed + SETTLE });
    expect(stored(w, id)?.verdict).toBe('pending');
    w.clock.t = filed + SETTLE;
    const settled = read(w, id)!;
    expect(settled).toEqual({
      verdict: 'supports',
      why: 'idle',
      idleStretches: 1,
      longestIdleMs: 59 * SEC + SETTLE,
      awayMs: 0,
      playedMs: 10 * MIN + 59 * SEC,
      idleMs: 60_000,
      window: { from: NOW, to: filed },
    });
    expect(idles(w, g.id)).toEqual([{ kind: 'idle', seat: 'p2', ms: 59 * SEC + SETTLE, connected: true, at: started }]);
  });

  it('a wait that ended after the filing and reached idleMs counts: it began before the filing', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 59 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t += 10 * SEC;
    w.cw.games.acted(g.room, 'p2');
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: 69 * SEC });
  });

  it('a wait that ended short settles to contradicts: nothing was kept waiting', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 20 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)?.verdict).toBe('pending');
    w.clock.t += 5 * SEC;
    w.cw.games.acted(g.room, 'p2');
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active', idleStretches: 0, playedMs: 10 * MIN + 20 * SEC, window: { from: NOW, to: filed } });
  });

  it('a wait the target was not in at the filing does not make it pending', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p3']);
    w.clock.t += 20 * SEC;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('a wait that already reached idleMs is stored at the filing and supports at once: a verdict that cannot change is final', async () => {
    const w = await kit();
    const g = tracked(w);
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 3 * MIN;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('what is left of a flushed wait is measured on from the filing and settles with it', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 6 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 61 * SEC;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)?.verdict).toBe('supports');
    w.clock.t += 2 * MIN;
    w.cw.games.acted(g.room, 'p2');
    expect(read(w, id)).toMatchObject({ verdict: 'supports', idleStretches: 1 });
  });
});

describe('pending at the filing: an open disconnect', () => {
  it('a disconnect of 10 s is pending', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'pending', why: 'checking', awayMs: 10 * SEC, settleAt: filed + SETTLE });
  });

  it('that never came back settles to supports: away from the disconnect up to settleAt', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'away', awayMs: 10 * SEC + SETTLE, window: { from: NOW, to: filed } });
  });

  it('read days later it is still measured to settleAt, not to the day it was read', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t = filed + 3 * 86_400_000;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'away', awayMs: 10 * SEC + SETTLE });
  });

  it('that came back 20 s later settles to contradicts: 30 s away is not enough', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t += 20 * SEC;
    note(w, g, { kind: 'reconnected', seat: 'p2' });
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active', awayMs: 30 * SEC });
  });

  it('that proved to be a blip (back within blipMs) settles to contradicts with no time away', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t += 3 * SEC;
    note(w, g, { kind: 'reconnected', seat: 'p2' });
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', awayMs: 0 });
  });

  it('a disconnect that began after the filing never counts', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p3' });
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)?.verdict).toBe('contradicts');
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * MIN;
    expect(read(w, id)?.verdict).toBe('contradicts');
  });

  it('a disconnect that is already long supports at once and is final', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 5 * MIN;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'supports', why: 'away' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('a short disconnect in an untracked game is pending too: being away does not need tracking', async () => {
    const w = await kit();
    const t = w.table(3);
    w.cw.games.start(t.room);
    w.clock.t += 10 * MIN;
    note(w, t as unknown as T, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const id = idOf(await live(w, t.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'pending' });
    w.clock.t += SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'away' });
  });
});

describe('an engine-measured game is pending until the engine has had time to report', () => {
  it('with no idle at the filing: pending, and settled to contradicts when the engine sent none', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'pending', why: 'checking', settleAt: filed + SETTLE, playedMs: 10 * MIN });
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toEqual({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 10 * MIN, idleMs: 60_000, window: { from: NOW, to: filed } });
  });

  it('an idle note that arrives 40 s after the filing, for a stretch that began before it, settles to supports', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t += 40 * SEC;
    expect(note(w, g, { kind: 'idle', seat: 'p2', ms: 70_000 }, filed - 30 * SEC)).toBe(true);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: 70_000, window: { from: NOW, to: filed } });
  });

  it('an idle stretch that began after the filing is not in the window', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t += 40 * SEC;
    note(w, g, { kind: 'idle', seat: 'p2', ms: 30_000 + 60_000 }, filed + 1);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', idleStretches: 0 });
  });

  it('another seat\'s stretch is not the target\'s', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    note(w, g, { kind: 'idle', seat: 'p3', ms: 120_000 }, filed - 100 * SEC);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)?.verdict).toBe('contradicts');
  });

  it('the provisional note and then the final one: the final is what settles it', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    note(w, g, { kind: 'idle', seat: 'p2', ms: 20_000 }, filed - 20 * SEC);
    w.clock.t += 20 * SEC;
    note(w, g, { kind: 'idle', seat: 'p2', ms: 80_000 }, filed - 20 * SEC);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', idleStretches: 1, longestIdleMs: 80_000 });
  });

  it('too little play settles to too_short, not to a verdict', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)?.verdict).toBe('pending');
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'too_short' });
  });

  it('what already supports at the filing is final at once, with no pending', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'idle', seat: 'p2', ms: 120_000 }, NOW + MIN);
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'supports', why: 'idle' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
    const out = tracked(w, 'engine');
    w.clock.t += MIN;
    note(w, out, { kind: 'out', seat: 'p2', reason: 'left' });
    expect(stored(w, idOf(await live(w, out.room)))).toMatchObject({ verdict: 'supports', why: 'left' });
  });

  it('waiting and acted from the server are ignored in this mode, so they never keep it pending', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 20 * SEC;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)?.verdict).toBe('pending');
    w.clock.t += SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts' });
    expect(idles(w, g.id)).toEqual([]);
  });
});

describe('what never waits', () => {
  it('a kit-measured game with nothing open at the filing is final', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('no game, and a target the record has no seat for, are final', async () => {
    const w = await kit();
    const t = w.table(2);
    expect(stored(w, idOf(await live(w, t.room)))).toMatchObject({ verdict: 'unclear', why: 'no_game' });
    const g = tracked(w, 'engine');
    w.cw.rooms.seat(g.room, 'p9', { clientKey: 'k-nine' }, 'Glarn');
    w.clock.t += 10 * MIN;
    const id = idOf(await live(w, g.room, { targetSeat: 'p9' }));
    expect(stored(w, id)).toMatchObject({ verdict: 'unclear', why: 'no_game' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  describe('a store that cannot settle: never pending, and never contradicts what would have waited', () => {
    const cannot = (w: K): void => void ((w.store as unknown as { settleActivityCheck?: unknown }).settleActivityCheck = undefined);
    const final = (c: ActivityCheck | undefined): void => {
      expect(c).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
      expect(c?.settleAt).toBeUndefined();
      expect(c?.pendingFor).toBeUndefined();
      expect(c?.waitFrom).toBeUndefined();
    };

    it('an engine-measured game: unclear, not_tracked, with the counts of the filing', async () => {
      const w = await kit();
      const g = tracked(w, 'engine');
      cannot(w);
      w.clock.t += 10 * MIN;
      const id = idOf(await live(w, g.room));
      final(stored(w, id));
      expect(stored(w, id)).toMatchObject({ playedMs: 10 * MIN, window: { from: NOW } });
    });

    it('an open wait of 20 s', async () => {
      const w = await kit();
      const g = tracked(w);
      cannot(w);
      w.clock.t += 10 * MIN;
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 20 * SEC;
      final(stored(w, idOf(await live(w, g.room))));
    });

    it('an open disconnect of 10 s', async () => {
      const w = await kit();
      const g = tracked(w);
      cannot(w);
      w.clock.t += 10 * MIN;
      note(w, g, { kind: 'disconnected', seat: 'p2' });
      w.clock.t += 10 * SEC;
      final(stored(w, idOf(await live(w, g.room))));
    });

    it('what is not open still gets its verdict: a kit game with nothing open contradicts, one that supports supports', async () => {
      const w = await kit();
      const g = tracked(w);
      cannot(w);
      w.clock.t += 10 * MIN;
      expect(stored(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'contradicts' });
      const h = tracked(w, 'engine');
      note(w, h, { kind: 'out', seat: 'p2', reason: 'left' });
      expect(stored(w, idOf(await live(w, h.room)))).toMatchObject({ verdict: 'supports', why: 'left' });
    });
  });

  it('a report after the game (the game form) on a finished game is final, even for an engine-measured game or an open disconnect, once settleMs have passed since the end', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    w.cw.games.end(g.room);
    w.clock.t += SETTLE;
    const res = await w.cw.reports.submitAfter({ gameId: g.id, reporter: { subject: g.subjects.p1! }, targetSeat: 'p2', reason: 'afk' } as never);
    const c = stored(w, idOf(res));
    expect(c?.verdict).toBe('contradicts');
    expect(c?.settleAt).toBeUndefined();
    const w2 = await kit();
    const h = tracked(w2, 'engine');
    w2.clock.t += 10 * MIN;
    w2.cw.games.end(h.room);
    w2.clock.t += SETTLE;
    const res2 = await w2.cw.reports.submitAfter({ gameId: h.id, reporter: { subject: h.subjects.p1! }, targetSeat: 'p2', reason: 'afk' } as never);
    expect(stored(w2, idOf(res2))).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('a kit-measured game that has just ended is final at once (what was open went into the record when it ended)', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    const res = await w.cw.reports.submitAfter({ gameId: g.id, reporter: { subject: g.subjects.p1! }, targetSeat: 'p2', reason: 'afk' } as never);
    expect(stored(w, idOf(res))).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });
});

describe('a wait lost before the settle never clears the player', () => {
  async function waitAt(over: Record<string, unknown> = {}, seconds = 30) {
    const w = await kit(over);
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    const started = w.clock.t;
    w.clock.t += seconds * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    return { w, g, id, filed, started };
  }

  it('the pending check says why it is pending and where the wait began; a settled one carries neither', async () => {
    const { w, id, filed, started } = await waitAt();
    expect(stored(w, id)).toMatchObject({ verdict: 'pending', pendingFor: 'wait', waitFrom: started });
    w.clock.t = filed + SETTLE;
    const settled = read(w, id)!;
    expect(settled).not.toHaveProperty('pendingFor');
    expect(settled).not.toHaveProperty('waitFrom');
    expect(stored(w, id)).not.toHaveProperty('pendingFor');
  });

  it('an open disconnect is pendingFor away, and an engine-measured game pendingFor engine', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const a = stored(w, idOf(await live(w, g.room)));
    expect(a).toMatchObject({ verdict: 'pending', pendingFor: 'away' });
    expect(a).not.toHaveProperty('waitFrom');
    const e = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const b = stored(w, idOf(await live(w, e.room)));
    expect(b).toMatchObject({ verdict: 'pending', pendingFor: 'engine' });
    expect(b).not.toHaveProperty('waitFrom');
  });

  it('the room closed before the settle, the wait still short: unclear, not_tracked (never contradicts)', async () => {
    const { w, g, id, filed } = await waitAt();
    w.cw.rooms.close(g.room);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    expect(stored(w, id)?.verdict).toBe('unclear');
  });

  it('a restart before the settle (a fresh kit over the same store): unclear, not_tracked', async () => {
    const { w, id, filed } = await waitAt();
    const w2 = await gworld({}, w.store);
    w2.clock.t = filed + SETTLE;
    const c = (w2.cw.reports.get(id) as { activityCheck?: ActivityCheck } | null)?.activityCheck;
    expect(c).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('the game ended before the settle with the wait still short: unclear, not_tracked', async () => {
    const { w, g, id, filed } = await waitAt();
    w.cw.games.end(g.room);
    expect(idles(w, g.id)).toEqual([]);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('the room closed after the wait passed idleMs: the stretch is stored then and the check settles to supports', async () => {
    const { w, g, id, filed, started } = await waitAt({}, 59);
    w.clock.t += 10 * SEC;
    w.cw.rooms.close(g.room);
    expect(idles(w, g.id)).toEqual([{ kind: 'idle', seat: 'p2', ms: 69 * SEC, connected: true, at: started }]);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: 69 * SEC });
  });

  it('the game ended after the wait passed idleMs: stored at the end, settles to supports', async () => {
    const { w, g, id, filed } = await waitAt({}, 59);
    w.clock.t += 10 * SEC;
    w.cw.games.end(g.room);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('the wait ended because the seat answered (acted) while still short: it settles to contradicts, as before', async () => {
    const { w, g, id, filed } = await waitAt();
    w.clock.t += 5 * SEC;
    w.cw.games.acted(g.room, 'p2');
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('the wait ended because the table moved on to another seat while still short: contradicts', async () => {
    const { w, g, id, filed } = await waitAt();
    w.clock.t += 5 * SEC;
    w.cw.games.waiting(g.room, ['p3']);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('the wait still open at the settle is flushed as before', async () => {
    const { w, id, filed } = await waitAt();
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('a stretch that was stored before the filing still supports it, whatever happens to the room after', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'idle', seat: 'p2', ms: 90_000 }, NOW + MIN);
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 30 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    expect(stored(w, id)).toMatchObject({ verdict: 'supports', why: 'idle' });
    w.cw.rooms.close(g.room);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
  });

  it('a seat that left after the filing is outside the window: a lost wait stays unclear, it is not cleared by that', async () => {
    const x = await waitAt();
    x.w.clock.t += SEC;
    x.w.cw.games.note(x.g.room, { kind: 'out', seat: 'p2', reason: 'left' });
    x.w.cw.rooms.close(x.g.room);
    x.w.clock.t = x.filed + SETTLE;
    expect(read(x.w, x.id)?.verdict).toBe('unclear');
  });

  describe('only the wait that was filed keeps the check open', () => {
    /** Close the room, bring the game back as a host would after a restart, and announce a new wait on p2. */
    function reattach(w: K, g: T): void {
      w.cw.rooms.close(g.room);
      w.cw.rooms.seat(g.room, 'p1', { clientKey: 'k-re-1' }, 'Zorbak');
      w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-re-2' }, 'Vlemmo');
      w.cw.rooms.seat(g.room, 'p3', { clientKey: 'k-re-3' }, 'Quissel');
      expect(w.cw.games.start(g.room, { id: g.id, activity: true })).toBe(g.id);
    }

    it('the filed wait was lost to a close, the game re-attached and a NEW wait on the seat opened: unclear', async () => {
      const { w, g, id, filed } = await waitAt();
      reattach(w, g);
      w.clock.t += 5 * SEC;
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t = filed + SETTLE;
      expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    });

    it('the new wait ran past idleMs before the settle: it is stored (it is after the filing, outside the window) and the check is still unclear', async () => {
      const { w, g, id, filed } = await waitAt();
      reattach(w, g);
      w.clock.t += SEC;
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t = filed + SETTLE + 5 * MIN;
      expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'not_tracked', idleStretches: 0 });
      expect(idles(w, g.id).length).toBe(1);
    });

    it('a new wait on the seat that came and went (the seat acted) is no help either', async () => {
      const { w, g, id, filed } = await waitAt();
      reattach(w, g);
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 5 * SEC;
      w.cw.games.acted(g.room, 'p2');
      w.clock.t = filed + SETTLE;
      expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    });

    it('the same wait still open at the settle and past idleMs is flushed, stored at its start, and supports', async () => {
      const { w, g, id, filed, started } = await waitAt();
      w.clock.t = filed + SETTLE;
      expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle' });
      expect(idles(w, g.id).map((e) => e.at)).toEqual([started]);
    });

    it('the same wait still open at the settle (the smallest settleMs, equal to idleMs) is the filed wait: it has reached idleMs by then and settles to supports', async () => {
      const w = await kit({ games: { idleMs: 30_000, settleMs: 30_000 } });
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      w.cw.games.waiting(g.room, ['p2']);
      w.clock.t += 20 * SEC;
      const filed = w.clock.t;
      const id = idOf(await live(w, g.room));
      w.clock.t = filed + 30_000;
      expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: 50 * SEC });
    });
  });

  describe('what staff read never carries the internal fields', () => {
    async function pendingWait() {
      const { w, g, id, filed } = await waitAt({}, 30);
      return { w, g, id, filed };
    }

    it('reports.get: a pending check has neither pendingFor nor waitFrom, but is still pending with its settleAt', async () => {
      const { w, id, filed } = await pendingWait();
      const c = read(w, id)!;
      expect(c).toMatchObject({ verdict: 'pending', why: 'checking', settleAt: filed + SETTLE });
      expect(c).not.toHaveProperty('pendingFor');
      expect(c).not.toHaveProperty('waitFrom');
    });

    it('the scoped read and the queue listing have neither', async () => {
      const w = await kit();
      const t = w.table(3, { tags: { scope: 'creator:alice' } });
      w.cw.games.start(t.room, { activity: true });
      w.cw.games.waiting(t.room, []);
      w.clock.t += 10 * MIN;
      w.cw.games.waiting(t.room, ['p2']);
      w.clock.t += 30 * SEC;
      const id = idOf(await live(w, t.room));
      const scoped = (w.cw.reports.get(id, { scope: ['creator:alice'] }) as { activityCheck?: ActivityCheck } | null)?.activityCheck;
      expect(scoped?.verdict).toBe('pending');
      expect(scoped).not.toHaveProperty('pendingFor');
      expect(scoped).not.toHaveProperty('waitFrom');
      const item = w.cw.reports.list({ status: 'open' }).items.find((i) => i.id === id) as { activityCheck?: ActivityCheck } | undefined;
      expect(item?.activityCheck?.verdict).toBe('pending');
      expect(item?.activityCheck).not.toHaveProperty('pendingFor');
      expect(item?.activityCheck).not.toHaveProperty('waitFrom');
    });

    it('the report handed to onReport has neither', async () => {
      const { w, id } = await pendingWait();
      const r = w.reported.find((x) => x.id === id)!;
      expect(r.activityCheck?.verdict).toBe('pending');
      expect(r.activityCheck).not.toHaveProperty('pendingFor');
      expect(r.activityCheck).not.toHaveProperty('waitFrom');
    });

    it('the store keeps them (the settle needs them), and settling through the queue listing still uses them', async () => {
      const { w, g, id, filed } = await pendingWait();
      expect(stored(w, id)).toMatchObject({ pendingFor: 'wait' });
      expect(typeof stored(w, id)?.waitFrom).toBe('number');
      w.cw.rooms.close(g.room);
      w.clock.t = filed + SETTLE;
      const item = w.cw.reports.list({ status: 'open' }).items.find((i) => i.id === id) as { activityCheck?: ActivityCheck } | undefined;
      // the listing is made from stripped records, but the settle read the stored one: the lost wait is still not a clearance
      expect(item?.activityCheck).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    });
  });

  it('an away or engine pending check is not affected by the rule', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.cw.rooms.close(g.room);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts' });
  });
});

describe('settling once, for good', () => {
  async function pendingOne() {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    return { w, g, id, filed };
  }

  it('persists the settled check on the report row, without settleAt', async () => {
    const { w, id, filed } = await pendingOne();
    w.clock.t = filed + SETTLE;
    const first = structuredClone(read(w, id))!;
    expect(first.verdict).toBe('supports');
    expect(stored(w, id)).toEqual(first);
    expect(stored(w, id)).not.toHaveProperty('settleAt');
  });

  it('never changes again: later events, a later read and a later purge leave it as it was', async () => {
    const { w, g, id, filed } = await pendingOne();
    w.clock.t = filed + SETTLE;
    const first = structuredClone(read(w, id))!;
    note(w, g, { kind: 'reconnected', seat: 'p2' });
    note(w, g, { kind: 'out', seat: 'p2', reason: 'conceded' });
    w.cw.games.end(g.room);
    w.clock.t += 5 * 86_400_000;
    expect(read(w, id)).toEqual(first);
    await w.cw.purge();
    expect(stored(w, id)).toEqual(first);
  });

  it('is written with one update: the store keeps a settled check and refuses to overwrite it', async () => {
    const { w, id, filed } = await pendingOne();
    const store = w.store as unknown as { settleActivityCheck: (id: string, c: ActivityCheck) => boolean };
    const orig = store.settleActivityCheck.bind(store);
    let calls = 0;
    store.settleActivityCheck = (i, c) => ((calls += 1), orig(i, c));
    w.clock.t = filed + SETTLE;
    read(w, id);
    read(w, id);
    read(w, id);
    expect(calls).toBe(1);
    const other: ActivityCheck = { verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 1, window: { from: 1, to: 2 } };
    expect(orig(id, other)).toBe(false);
    expect(stored(w, id)?.verdict).toBe('supports');
  });

  it('the window of the filing is kept', async () => {
    const { w, id, filed } = await pendingOne();
    const before = stored(w, id)!.window;
    w.clock.t = filed + SETTLE;
    expect(read(w, id)?.window).toEqual(before);
    expect(before.to).toBe(filed);
  });

  it('a read before settleAt changes nothing and writes nothing', async () => {
    const { w, id, filed } = await pendingOne();
    const store = w.store as unknown as { settleActivityCheck: (id: string, c: ActivityCheck) => boolean };
    const orig = store.settleActivityCheck.bind(store);
    let calls = 0;
    store.settleActivityCheck = (i, c) => ((calls += 1), orig(i, c));
    w.clock.t = filed + SETTLE - 1;
    expect(read(w, id)?.verdict).toBe('pending');
    expect(calls).toBe(0);
  });

  it('the queue listing settles it too, and so does a scoped read', async () => {
    const { w, id, filed } = await pendingOne();
    w.clock.t = filed + SETTLE;
    const item = w.cw.reports.list({ status: 'open' }).items.find((i) => i.id === id) as { activityCheck?: ActivityCheck } | undefined;
    expect(item?.activityCheck?.verdict).toBe('supports');
    expect(stored(w, id)?.verdict).toBe('supports');
    const w2 = await kit();
    const t = w2.table(3, { tags: { scope: 'creator:alice' } });
    w2.cw.games.start(t.room, { activity: 'engine' });
    w2.clock.t += 10 * MIN;
    const id2 = idOf(await live(w2, t.room));
    w2.clock.t += SETTLE;
    expect((w2.cw.reports.get(id2, { scope: ['creator:alice'] }) as { activityCheck?: ActivityCheck } | null)?.activityCheck?.verdict).toBe('contradicts');
  });

  it('the retention pass settles what is due, and leaves what is not', async () => {
    const { w, id, filed } = await pendingOne();
    const g2 = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const later = idOf(await live(w, g2.room));
    w.clock.t = filed + 10 * MIN + 1;
    // the first is long due, the second was filed at filed + 10 min and is due SETTLE after that
    await w.cw.purge();
    expect(stored(w, id)?.verdict).toBe('supports');
    expect(stored(w, later)?.verdict).toBe('pending');
    w.clock.t += SETTLE;
    await w.cw.purge();
    expect(stored(w, later)?.verdict).toBe('contradicts');
  });

  it('the report handed to onReport is the pending one', async () => {
    const { w, id } = await pendingOne();
    expect(w.reported.find((r) => r.id === id)?.activityCheck?.verdict).toBe('pending');
  });

  it('a decision on the report before it settles does not stop it settling', async () => {
    const { w, g, id, filed } = await pendingOne();
    await w.cw.reports.dismissMany({ scope: { reporter: g.subjects.p1! }, actor: 'mod-a@example.test' });
    w.clock.t = filed + SETTLE;
    expect(read(w, id)?.verdict).toBe('supports');
  });
});

describe('a pending check that cannot be settled', () => {
  it('the record is gone: unclear, no_game, written once, with the window of the filing', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t = filed + 400 * 86_400_000;
    (w.store as unknown as { purgeGames: (n: number) => number }).purgeGames(w.clock.t);
    expect(w.store.loadGame?.(g.id)).toBeNull();
    expect(read(w, id)).toEqual({ verdict: 'unclear', why: 'no_game', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 0, window: { from: filed, to: filed } });
    expect(stored(w, id)?.why).toBe('no_game');
  });

  it('a store that has lost the method reads it as unclear, no_game, and leaves the row as it is', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    (w.store as unknown as { settleActivityCheck?: unknown }).settleActivityCheck = undefined;
    expect(hasSettleMethod(w)).toBe(false);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'unclear', why: 'no_game' });
    expect(stored(w, id)?.verdict).toBe('pending');
  });

  it('a store failure while it settles leaves it pending for the next read and never throws', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    w.clock.t = filed + SETTLE;
    const store = w.store as unknown as { settleActivityCheck: (id: string, c: ActivityCheck) => boolean };
    const orig = store.settleActivityCheck.bind(store);
    store.settleActivityCheck = () => {
      throw new Error('disk full');
    };
    expect(() => read(w, id)).not.toThrow();
    expect(read(w, id)?.verdict).toBe('pending');
    store.settleActivityCheck = orig;
    expect(read(w, id)?.verdict).toBe('contradicts');
  });
});

describe('the end state and data guards on a live report', () => {
  it('a bot that came because they were gone: supports at once', async () => {
    for (const [cause, why] of [
      ['left', 'left'],
      ['conceded', 'left'],
      ['away', 'away'],
      ['host', 'away'],
    ] as const) {
      const w = await kit();
      const g = tracked(w);
      w.clock.t += 10 * MIN;
      note(w, g, { kind: 'bot_took_over', seat: 'p2', cause });
      w.clock.t += MIN;
      expect(stored(w, idOf(await live(w, g.room))), cause).toMatchObject({ verdict: 'supports', why });
    }
  });

  it('removed by a vote inside the window: unclear, removed (the moderator reads the record)', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] });
    note(w, g, { kind: 'removed', seat: 'p2', how: 'vote', by: 'p1' });
    w.clock.t += MIN;
    expect(stored(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'unclear', why: 'removed', playedMs: 10 * MIN });
  });

  it('a record cut at the event cap never says contradicts', async () => {
    const w = await kit();
    const g = tracked(w);
    for (let i = 0; i < 501; i += 1) note(w, g, { kind: 'idle', seat: 'p3', ms: 1 }, NOW + i);
    expect(w.row(g.id).cut).toBe(true);
    w.clock.t += 10 * MIN;
    expect(stored(w, idOf(await live(w, g.room)))).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('a kit-measured game the server never called waiting for never says contradicts', async () => {
    const w = await kit();
    const t = w.table(3);
    w.cw.games.start(t.room, { activity: true });
    w.clock.t += 10 * MIN;
    expect(stored(w, idOf(await live(w, t.room)))).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('the same guards hold for a report after the game', async () => {
    const w = await kit();
    const t = w.table(3);
    const id = w.cw.games.start(t.room, { activity: true })!;
    w.clock.t += 10 * MIN;
    w.cw.games.end(t.room);
    const res = await w.cw.reports.submitAfter({ gameId: id, reporter: { subject: t.subjects.p1! }, targetSeat: 'p2', reason: 'afk' } as never);
    expect(stored(w, idOf(res))).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    const w2 = await kit();
    const h = tracked(w2);
    w2.clock.t += 5 * MIN;
    note(w2, h, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    w2.cw.games.end(h.room);
    const res2 = await w2.cw.reports.submitAfter({ gameId: h.id, reporter: { subject: h.subjects.p1! }, targetSeat: 'p2', reason: 'afk' } as never);
    expect(stored(w2, idOf(res2))).toMatchObject({ verdict: 'unclear', why: 'removed' });
  });
});

describe('the game row, for the record', () => {
  it('is not changed by a settle: the check is the report\'s, the record only gains the stretch', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    w.clock.t += 59 * SEC;
    const filed = w.clock.t;
    const id = idOf(await live(w, g.room));
    const before = (w.row(g.id) as GameRow).seats;
    w.clock.t = filed + SETTLE;
    read(w, id);
    expect((w.row(g.id) as GameRow).seats).toEqual(before);
  });
});
