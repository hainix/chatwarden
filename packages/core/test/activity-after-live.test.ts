import { describe, expect, it } from 'vitest';
import type { ActivityCheck, StoredGameEvent, StoredReport } from '../src/types.js';
import { gworld, MIN, NOW } from './gamesWorld.js';
import type { GamesWorld } from './gamesWorld.js';

// The final review of 0.4.0 (F1, F2): the game form of `submitAfter` on a game that is still running, or an engine game that only just ended, is as unsettled as a live report: it takes the live
// path (flush, pending, settle). An engine's last `idle` note arrives after `end()`: it still applies to the room's just-ended game for `settleMs`. A disconnect open at the room time is followed to
// the end of a finished record. Synthetic names only.

const SEC = 1000;
const IDLE = 60_000;
const SETTLE = IDLE + 30_000;

type K = GamesWorld;
const kit = (over: Record<string, unknown> = {}): Promise<K> => gworld({ onReport: () => undefined, ...over } as never);

function tracked(w: K, mode: true | 'engine' = true, n = 3) {
  const t = w.table(n);
  const id = w.cw.games.start(t.room, { activity: mode })!;
  if (mode === true) w.cw.games.waiting(t.room, []);
  return { ...t, id };
}
type T = ReturnType<typeof tracked>;

const after = (w: K, g: { id: string; subjects: Record<string, string> }, over: Record<string, unknown> = {}) =>
  w.cw.reports.submitAfter({ gameId: g.id, reporter: { subject: g.subjects.p1! }, targetSeat: 'p2', reason: 'afk', ...over } as never);
const idOf = (res: unknown): string => {
  const r = res as { ok: boolean; reportId?: string; refused?: string };
  if (!r.ok) throw new Error(`refused: ${r.refused}`);
  return r.reportId!;
};
const stored = (w: K, id: string): ActivityCheck | undefined => (w.store.loadReport(id) as StoredReport).activityCheck ?? undefined;
const read = (w: K, id: string): ActivityCheck | undefined => (w.cw.reports.get(id) as { activityCheck?: ActivityCheck } | null)?.activityCheck;
const note = (w: K, t: T, e: Record<string, unknown>, at?: number): boolean => w.cw.games.note(t.room, e as never, at);
const idles = (w: K, id: string) => (w.row(id).events as StoredGameEvent[]).filter((e) => e.kind === 'idle') as Array<{ kind: 'idle'; seat: string; ms: number; at: number }>;

describe('F1: a game-form report on a game that is still running takes the live path', () => {
  /** p2 has been waited on for `waitSec`; the reporter (p1) conceded 10 s into that wait, which is the room time. */
  async function openWait(w: K, waitSec: number) {
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p2']);
    const started = w.clock.t;
    w.clock.t += 10 * SEC;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    const roomAt = w.clock.t;
    w.clock.t = started + waitSec * SEC;
    return { g, started, roomAt };
  }

  it('scenario A: an open wait of 40 s is pending (never contradicts at once), then settles to supports', async () => {
    const w = await kit();
    const { g, started, roomAt } = await openWait(w, 40);
    const filed = w.clock.t;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toEqual({
      verdict: 'pending',
      why: 'checking',
      idleStretches: 0,
      longestIdleMs: 0,
      awayMs: 0,
      playedMs: 10 * MIN + 10 * SEC,
      idleMs: IDLE,
      window: { from: NOW, to: roomAt },
      settleAt: filed + SETTLE,
      pendingFor: 'wait',
      waitFrom: started,
    });
    expect(read(w, id)).toMatchObject({ verdict: 'pending' });
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, window: { from: NOW, to: roomAt } });
    expect(idles(w, g.id)).toEqual([{ kind: 'idle', seat: 'p2', ms: 40 * SEC + SETTLE, connected: true, at: started }]);
  });

  it('a wait of 4 minutes that began before the room time supports at once (the flush stores it)', async () => {
    const w = await kit();
    const { g, started } = await openWait(w, 240);
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: 240 * SEC });
    expect(stored(w, id)?.settleAt).toBeUndefined();
    expect(idles(w, g.id)).toEqual([{ kind: 'idle', seat: 'p2', ms: 240 * SEC, connected: true, at: started }]);
  });

  it('a wait that ends short settles to contradicts', async () => {
    const w = await kit();
    const { g } = await openWait(w, 30);
    const filed = w.clock.t;
    const id = idOf(await after(w, g));
    expect(stored(w, id)?.verdict).toBe('pending');
    w.clock.t += 5 * SEC;
    w.cw.games.acted(g.room, 'p2');
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('nothing open and nothing engine-measured: final at once (control)', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.clock.t += MIN;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('a running engine game is pending for the engine, and an idle note that arrives meanwhile counts', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    const filed = w.clock.t;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'pending', why: 'checking', pendingFor: 'engine', settleAt: filed + SETTLE });
    // the engine reports a stretch of 2 minutes that began 3 minutes before the room time
    note(w, g, { kind: 'idle', seat: 'p2', ms: 2 * MIN }, filed - 3 * MIN);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('a running engine game where nothing arrives settles to contradicts', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    const filed = w.clock.t;
    const id = idOf(await after(w, g));
    expect(stored(w, id)?.verdict).toBe('pending');
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('a disconnect open at the room time on a running game is pending, then supports once it lasted idleMs', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 10 * SEC;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.clock.t += 5 * SEC;
    const filed = w.clock.t;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'pending', pendingFor: 'away' });
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'away' });
  });

  it('a store that cannot settle never gets a pending check: unclear, not_tracked', async () => {
    const w = await kit();
    (w.store as unknown as { settleActivityCheck?: unknown }).settleActivityCheck = undefined;
    const { g } = await openWait(w, 40);
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('the live path flushes only the target\'s seats: another seat\'s wait is left alone', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.waiting(g.room, ['p3']);
    w.clock.t += 4 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    const id = idOf(await after(w, g));
    // p3 was waited on, not p2: nothing is open for p2, the check is final
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts' });
    expect(idles(w, g.id)).toEqual([]);
  });
});

describe('F1: an engine game that ended within settleMs is still unsettled', () => {
  it('scenario B: the engine\'s final idle note arrives after end() and the check settles to supports', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    const ended = w.clock.t;
    const filed = w.clock.t + 2 * SEC;
    w.clock.t = filed;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'pending', why: 'checking', pendingFor: 'engine', settleAt: filed + SETTLE });
    // the engine's final: p2 kept the table waiting for 3 minutes, up to the end of the game
    w.clock.t += 3 * SEC;
    expect(note(w, g, { kind: 'idle', seat: 'p2', ms: 3 * MIN }, ended - 3 * MIN)).toBe(true);
    expect(idles(w, g.id)).toHaveLength(1);
    w.clock.t = filed + SETTLE;
    expect(read(w, id)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
  });

  it('an idle note with no time (it just ended) is stamped ms ago and still applies within settleMs', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    w.clock.t += 10 * SEC;
    expect(note(w, g, { kind: 'idle', seat: 'p2', ms: 2 * MIN })).toBe(true);
    expect(idles(w, g.id)).toEqual([{ kind: 'idle', seat: 'p2', ms: 2 * MIN, connected: true, at: w.clock.t - 2 * MIN }]);
  });

  it('only idle notes: any other event after end() is still refused', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    w.clock.t += SEC;
    const before = w.row(g.id).events.length;
    expect(note(w, g, { kind: 'out', seat: 'p2', reason: 'left' })).toBe(false);
    expect(note(w, g, { kind: 'disconnected', seat: 'p2' })).toBe(false);
    expect(note(w, g, { kind: 'custom', id: 'x' })).toBe(false);
    expect(w.row(g.id).events).toHaveLength(before);
  });

  it('after settleMs the window is closed: the idle note is refused and a check made then is final', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    w.clock.t += SETTLE - 1;
    expect(note(w, g, { kind: 'idle', seat: 'p2', ms: 2 * MIN }, NOW + 10 * MIN - 2 * MIN)).toBe(true);
    w.clock.t += 1;
    expect(note(w, g, { kind: 'idle', seat: 'p2', ms: 3 * MIN }, NOW + 5 * MIN)).toBe(false);
    const id = idOf(await after(w, g, { reason: 'afk' }));
    expect(stored(w, id)?.settleAt).toBeUndefined();
    expect(stored(w, id)?.verdict).toBe('supports');
  });

  it('an engine game that ended longer than settleMs ago is final: contradicts, not pending', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    w.clock.t += SETTLE;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('a kit-measured game that just ended is final (it flushed what was open when it ended)', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts', why: 'active' });
    expect(stored(w, id)?.settleAt).toBeUndefined();
  });

  it('the idle window belongs to the room: a new game there, or another room, never takes the old game\'s note', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    const other = tracked(w, 'engine');
    w.clock.t += SEC;
    // another room's game never takes the note
    expect(w.cw.games.note(other.room, { kind: 'idle', seat: 'p2', ms: MIN } as never, NOW + 10 * MIN)).toBe(true);
    expect(idles(w, g.id)).toEqual([]);
    // a new game in the room takes it from then on: the old one is closed
    const next = w.cw.games.start(g.room, { activity: 'engine' })!;
    expect(next).not.toBe(g.id);
    w.cw.games.note(g.room, { kind: 'idle', seat: 'p2', ms: MIN } as never, w.clock.t);
    expect(idles(w, g.id)).toEqual([]);
    expect(idles(w, next)).toHaveLength(1);
  });

  it('a closed room forgets it', async () => {
    const w = await kit();
    const g = tracked(w, 'engine');
    w.clock.t += 10 * MIN;
    w.cw.games.end(g.room);
    w.cw.rooms.close(g.room);
    w.clock.t += SEC;
    expect(note(w, g, { kind: 'idle', seat: 'p2', ms: MIN }, NOW + 9 * MIN)).toBe(false);
  });
});

describe('F2: a disconnect open at the room time is followed to the end of a finished record', () => {
  it('disconnected 30 s before the room time and never back: supports away', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 30 * SEC;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.clock.t += 5 * MIN;
    w.cw.games.end(g.room);
    // long after the end, so it is not unsettled
    w.clock.t += 10 * MIN;
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'supports', why: 'away', window: { to: NOW + 10 * MIN + 30 * SEC } });
    expect(stored(w, id)?.awayMs).toBe(30 * SEC + 5 * MIN);
  });

  it('back within the blip of a minute: not enough, contradicts', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 30 * SEC;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.clock.t += 20 * SEC;
    note(w, g, { kind: 'reconnected', seat: 'p2' });
    w.clock.t += 5 * MIN;
    w.cw.games.end(g.room);
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts', awayMs: 50 * SEC });
  });

  it('a disconnect that began after the room time is still not part of it', async () => {
    const w = await kit();
    const g = tracked(w);
    w.clock.t += 10 * MIN;
    note(w, g, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.clock.t += MIN;
    note(w, g, { kind: 'disconnected', seat: 'p2' });
    w.clock.t += 5 * MIN;
    w.cw.games.end(g.room);
    const id = idOf(await after(w, g));
    expect(stored(w, id)).toMatchObject({ verdict: 'contradicts', awayMs: 0 });
  });
});
