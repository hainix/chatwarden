import { describe, expect, it } from 'vitest';
import type { GameRow, StoredGameEvent } from '../src/types.js';
import { gworld, MIN, NOW } from './gamesWorld.js';
import type { GamesWorld } from './gamesWorld.js';

// Activity tracking (0.4.0 task 4, design section 6): `start({ activity: true })`, `waiting` and `acted` measure how long the table waited on a seat, and the kit stores one `idle` event for each
// stretch of at least `games.idleMs`. The engine-side form is `note({ kind: 'idle', seat, ms, connected? })`. Synthetic names only.

const IDLE = 60_000;
const SEC = 1000;

/** A table with a TRACKED game started on it (p1..pn). */
async function tracked(n = 3, over: Record<string, unknown> = {}) {
  const w = await gworld(over as never);
  const t = w.table(n);
  const id = w.cw.games.start(t.room, { activity: true });
  if (id === null) throw new Error('start refused');
  return { w, ...t, id };
}
type Tracked = Awaited<ReturnType<typeof tracked>>;

const idles = (t: Tracked): Array<Extract<StoredGameEvent, { kind: 'idle' }>> => t.w.row(t.id).events.filter((e): e is Extract<StoredGameEvent, { kind: 'idle' }> => e.kind === 'idle');
const kinds = (t: Tracked): string[] => t.w.row(t.id).events.map((e) => e.kind);
/** Count the writes the store gets while `fn` runs. */
function writesDuring(w: GamesWorld, fn: () => void): number {
  const store = w.store as unknown as { updateGame: (...a: unknown[]) => unknown; insertGame: (...a: unknown[]) => unknown };
  const u = store.updateGame.bind(store);
  const i = store.insertGame.bind(store);
  let n = 0;
  store.updateGame = (...a) => (n += 1, u(...a));
  store.insertGame = (...a) => (n += 1, i(...a));
  try {
    fn();
  } finally {
    store.updateGame = u;
    store.insertGame = i;
  }
  return n;
}

describe('start({ activity })', () => {
  it('marks the record as tracking activity', async () => {
    const t = await tracked();
    expect(t.w.row(t.id).activity).toBe(true);
  });

  it('is off by default and for false: the record carries no flag', async () => {
    const w = await gworld();
    const a = w.game(2);
    expect(w.row(a.id).activity).toBeUndefined();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { activity: false })!;
    expect(w.row(id).activity).toBeUndefined();
  });

  it.each(['yes', 1, 0, null, {}, []])('refuses an activity that is not a boolean: %j', async (v) => {
    const w = await gworld();
    const t = w.table(2);
    // null counts as left out (like every optional field of the game path).
    const id = w.cw.games.start(t.room, { activity: v as never });
    if (v === null) expect(id).not.toBeNull();
    else expect(id).toBeNull();
  });

  it('re-attaching a game keeps what it was started with', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { id: 'game-a' })!;
    expect(w.cw.games.start(t.room, { id: 'game-a', activity: true })).toBe(id);
    expect(w.row(id).activity).toBeUndefined();
    const t2 = w.table(2);
    const id2 = w.cw.games.start(t2.room, { id: 'game-b', activity: true })!;
    expect(w.cw.games.start(t2.room, { id: 'game-b', activity: false })).toBe(id2);
    expect(w.row(id2).activity).toBe(true);
  });

  it('is part of the stored record (it survives a read back)', async () => {
    const t = await tracked();
    expect((t.w.store.loadGame as (id: string) => GameRow)(t.id).activity).toBe(true);
  });
});

describe('waiting and acted: measuring a stretch', () => {
  it('a stretch of idleMs - 1 stores nothing', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += IDLE - 1;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toEqual([]);
    expect(t.w.row(t.id).events).toEqual([]);
  });

  it('a stretch of exactly idleMs stores one idle event, stamped at its start', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += IDLE;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: IDLE, connected: true, at: NOW }]);
  });

  it('a long stretch is one event with its whole length', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p2']);
    t.w.clock.t += 4 * MIN + 10 * SEC;
    t.w.cw.games.acted(t.room, 'p2');
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p2', ms: 250_000, connected: true, at: NOW }]);
  });

  it('acting ends the stretch: a later wait on the same seat is a new stretch', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.clock.t += MIN;
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 90 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t).map((e) => [e.at, e.ms])).toEqual([
      [NOW, 2 * MIN],
      [NOW + 3 * MIN, 90 * SEC],
    ]);
  });

  it('acted after the stretch ended does nothing more', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.clock.t += 10 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toHaveLength(1);
  });

  it('the wait moving on ends the stretch of the seat it left', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.waiting(t.room, ['p2']);
    t.w.clock.t += 30 * SEC;
    t.w.cw.games.waiting(t.room, ['p1']);
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: 2 * MIN, connected: true, at: NOW }]);
  });

  it('waiting on nobody ends every stretch', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 3 * MIN;
    t.w.cw.games.waiting(t.room, []);
    expect(idles(t).map((e) => e.seat).sort()).toEqual(['p1', 'p2']);
  });

  it('repeating the same wait does not restart the stretch', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.waiting(t.room, ['p1', 'p1']);
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: 120 * SEC, connected: true, at: NOW }]);
  });

  it('several seats waited on at once are measured on their own', async () => {
    const t = await tracked(4);
    t.w.cw.games.waiting(t.room, ['p1', 'p2', 'p3']);
    t.w.clock.t += 30 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.clock.t += 45 * SEC;
    t.w.cw.games.acted(t.room, 'p2');
    t.w.clock.t += 30 * SEC;
    t.w.cw.games.acted(t.room, 'p3');
    expect(idles(t).map((e) => [e.seat, e.ms])).toEqual([
      ['p2', 75 * SEC],
      ['p3', 105 * SEC],
    ]);
  });

  it('a seat joining the wait later starts its own stretch then', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += MIN;
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.waiting(t.room, []);
    expect(idles(t).map((e) => [e.seat, e.at, e.ms]).sort()).toEqual([
      ['p1', NOW, 3 * MIN],
      ['p2', NOW + MIN, 2 * MIN],
    ]);
  });

  it('acted for a seat nobody waits on is a no-op', async () => {
    const t = await tracked();
    t.w.clock.t += 5 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.cw.games.waiting(t.room, ['p2']);
    t.w.clock.t += 5 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(t.w.row(t.id).events).toEqual([]);
    t.w.cw.games.acted(t.room, 'p2');
    expect(idles(t).map((e) => e.seat)).toEqual(['p2']);
  });

  it('the stored event is bounded by the kit clock, not the number of calls', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    for (let i = 0; i < 10; i += 1) {
      t.w.clock.t += 20 * SEC;
      t.w.cw.games.waiting(t.room, ['p1']);
    }
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: 200 * SEC, connected: true, at: NOW }]);
  });

  it('moves the record\'s last time to the end of the stretch, and keeps it that long', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 5 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(t.w.row(t.id).lastAt).toBe(NOW + 5 * MIN);
    expect(t.w.row(t.id).keepUntil).toBeGreaterThanOrEqual(NOW + 5 * MIN + 7 * 86_400_000);
  });

  it('a smaller games.idleMs lowers the line', async () => {
    const t = await tracked(2, { games: { idleMs: 10_000 } });
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 10_000;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t).map((e) => e.ms)).toEqual([10_000]);
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 9_999;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toHaveLength(1);
  });
});

describe('what ends a stretch besides acting', () => {
  it('the seat going out ends it at the out time', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 90 * SEC;
    expect(t.w.cw.games.note(t.room, { kind: 'out', seat: 'p1', reason: 'timed_out' })).toBe(true);
    expect(kinds(t)).toEqual(['out', 'idle']);
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: 90 * SEC, connected: true, at: NOW }]);
    t.w.clock.t += 10 * MIN;
    t.w.cw.games.waiting(t.room, []);
    expect(idles(t)).toHaveLength(1);
  });

  it('an out under idleMs stores no idle event', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 59 * SEC;
    t.w.cw.games.note(t.room, { kind: 'out', seat: 'p1', reason: 'left' });
    expect(kinds(t)).toEqual(['out']);
  });

  it('a refused out does not end the stretch', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    expect(t.w.cw.games.note(t.room, { kind: 'out', seat: 'p1', reason: 'nonsense' as never })).toBe(false);
    t.w.clock.t += MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]!.ms).toBe(3 * MIN);
  });

  it('the seat being removed ends it', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p2']);
    t.w.clock.t += 2 * MIN;
    expect(t.w.cw.games.note(t.room, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' })).toBe(true);
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p2', ms: 2 * MIN, connected: true, at: NOW }]);
  });

  it('a bot taking the seat over ends it', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p2']);
    t.w.clock.t += 2 * MIN;
    expect(t.w.cw.games.note(t.room, { kind: 'bot_took_over', seat: 'p2', cause: 'away' })).toBe(true);
    expect(idles(t).map((e) => e.ms)).toEqual([2 * MIN]);
  });

  it('another seat going out leaves this one\'s stretch running', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.note(t.room, { kind: 'out', seat: 'p3', reason: 'lost' });
    t.w.clock.t += MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t).map((e) => [e.seat, e.ms])).toEqual([['p1', 3 * MIN]]);
  });

  it('end() flushes the open stretches before the game is over', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 3 * MIN;
    expect(t.w.cw.games.end(t.room, { winners: ['p3'] })).toBe(true);
    const row = t.w.row(t.id);
    expect(row.endedAt).toBe(NOW + 3 * MIN);
    expect(idles(t).map((e) => [e.seat, e.ms]).sort()).toEqual([
      ['p1', 3 * MIN],
      ['p2', 3 * MIN],
    ]);
  });

  it('end() at an explicit time measures the stretch to that time', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 10 * MIN;
    t.w.cw.games.end(t.room, { at: NOW + 2 * MIN });
    expect(idles(t).map((e) => e.ms)).toEqual([2 * MIN]);
  });

  it('a refused end (unknown winner) leaves the game running and the stretches open', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 3 * MIN;
    expect(t.w.cw.games.end(t.room, { winners: ['nope'] })).toBe(false);
    expect(t.w.row(t.id).endedAt).toBeNull();
    t.w.clock.t += MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t).map((e) => e.ms)).toEqual([4 * MIN]);
  });

  it('after the game ended waiting and acted do nothing', async () => {
    const t = await tracked();
    t.w.cw.games.end(t.room);
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 5 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(t.w.row(t.id).events).toEqual([]);
  });

  it('a new start in the room flushes the old game\'s stretches into the old record, and the new game starts clean', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    const next = t.w.cw.games.start(t.room, { activity: true })!;
    expect(idles(t).map((e) => e.ms)).toEqual([2 * MIN]);
    t.w.clock.t += 5 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(t.w.row(next).events).toEqual([]);
    expect(idles(t)).toHaveLength(1);
  });

  it('rooms.close stores the waits that reached idleMs, drops the shorter ones, and leaves the record open', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 50 * SEC;
    t.w.cw.rooms.close(t.room);
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: 90 * SEC, connected: true, at: NOW }]);
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)).toHaveLength(1);
    expect(t.w.row(t.id).endedAt).toBeNull();
  });

  it('rooms.close with a wait of idleMs - 1 stores nothing, and with exactly idleMs stores it', async () => {
    const a = await tracked();
    a.w.cw.games.waiting(a.room, ['p1']);
    a.w.clock.t += IDLE - 1;
    a.w.cw.rooms.close(a.room);
    expect(idles(a)).toEqual([]);
    const b = await tracked();
    b.w.cw.games.waiting(b.room, ['p1']);
    b.w.clock.t += IDLE;
    b.w.cw.rooms.close(b.room);
    expect(idles(b).map((e) => e.ms)).toEqual([IDLE]);
  });

  it('rooms.close of a room with no game, an untracked game or an engine-measured one writes nothing and never throws', async () => {
    const w = await gworld();
    expect(() => w.cw.rooms.close('nowhere')).not.toThrow();
    const g = w.game(2);
    w.cw.games.waiting(g.room, ['p1']);
    w.clock.t += 5 * MIN;
    expect(() => w.cw.rooms.close(g.room)).not.toThrow();
    expect(w.row(g.id).events).toEqual([]);
  });

  it('a store that fails while the room closes does not throw out of close', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 5 * MIN;
    const store = t.w.store as unknown as { updateGame: (...a: unknown[]) => unknown };
    const orig = store.updateGame.bind(store);
    store.updateGame = () => {
      throw new Error('disk full');
    };
    expect(() => t.w.cw.rooms.close(t.room)).not.toThrow();
    store.updateGame = orig;
  });

  it('a start that re-attaches the game after a restart begins with no open stretch', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 5 * MIN;
    t.w.cw.rooms.close(t.room);
    t.w.cw.rooms.seat(t.room, 'p1', { clientKey: 'k-back-1' }, 'Zorbak');
    t.w.cw.rooms.seat(t.room, 'p2', { clientKey: 'k-back-2' }, 'Vlemmo');
    expect(t.w.cw.games.start(t.room, { id: t.id, activity: true })).toBe(t.id);
    t.w.cw.games.acted(t.room, 'p1');
    // the wait that was open at the close was stored then, and acting now adds nothing
    expect(idles(t).map((e) => e.ms)).toEqual([5 * MIN]);
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t).map((e) => e.ms)).toEqual([5 * MIN, 2 * MIN]);
  });
});

describe('what is tracked', () => {
  it('an untracked record measures nothing', async () => {
    const w = await gworld();
    const g = w.game(3);
    w.cw.games.waiting(g.room, ['p1']);
    w.clock.t += 5 * MIN;
    w.cw.games.acted(g.room, 'p1');
    w.cw.games.end(g.room);
    expect(w.row(g.id).events).toEqual([]);
  });

  it('a room with no game, and a room that was never seated, are no-ops', async () => {
    const w = await gworld();
    expect(() => {
      w.cw.games.waiting('nowhere', ['p1']);
      w.cw.games.acted('nowhere', 'p1');
    }).not.toThrow();
    const t = w.table(2);
    w.cw.games.waiting(t.room, ['p1']);
    w.cw.games.acted(t.room, 'p1');
  });

  it('one room\'s wait is not another\'s', async () => {
    const a = await tracked();
    const t2 = a.w.table(3);
    const id2 = a.w.cw.games.start(t2.room, { activity: true })!;
    a.w.cw.games.waiting(a.room, ['p1']);
    a.w.clock.t += 2 * MIN;
    a.w.cw.games.acted(t2.room, 'p1');
    a.w.cw.games.acted(a.room, 'p1');
    expect(idles(a)).toHaveLength(1);
    expect(a.w.row(id2).events).toEqual([]);
  });

  it('a seat the record does not have, or a bot\'s, leaves no event and no trace', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { activity: true, bots: [{ seatId: 'b1', handle: 'Botty' }] })!;
    w.cw.games.waiting(t.room, ['p9', 'b1', 'p1']);
    w.clock.t += 5 * MIN;
    w.cw.games.waiting(t.room, []);
    expect(w.row(id).events.map((e) => (e as { seat: string }).seat)).toEqual(['p1']);
  });

  it('moderation off: nothing is measured', async () => {
    let on = true;
    const t = await tracked(3, { enabled: () => on });
    on = false;
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 5 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    on = true;
    expect(idles(t)).toEqual([]);
    expect(t.w.row(t.id).events).toEqual([]);
  });
});

describe('waiting and acted never throw and never write per call', () => {
  it('a thousand calls under idleMs write nothing to the store', async () => {
    const t = await tracked();
    // The first call of a game is the one write: it marks the record as having been waited on (see "what a kit-measured record needs" below).
    t.w.cw.games.waiting(t.room, []);
    const n = writesDuring(t.w, () => {
      for (let i = 0; i < 1000; i += 1) {
        t.w.cw.games.waiting(t.room, i % 2 === 0 ? ['p1', 'p2'] : ['p2', 'p3']);
        t.w.cw.games.acted(t.room, 'p1');
        t.w.clock.t += 10;
      }
    });
    expect(n).toBe(0);
    expect(t.w.row(t.id).events).toEqual([]);
  });

  it('a stretch writes once when it ends, not on each call', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    const n = writesDuring(t.w, () => {
      for (let i = 0; i < 50; i += 1) {
        t.w.clock.t += 5 * SEC;
        t.w.cw.games.waiting(t.room, ['p1']);
      }
      t.w.cw.games.acted(t.room, 'p1');
    });
    expect(n).toBe(1);
  });

  it.each([
    [undefined, undefined],
    [null, null],
    [42, 'p1'],
    ['room', 'not-an-array'],
    ['room', { 0: 'p1', length: 1 }],
    ['room', [null, 1, {}, [], 'p1']],
    ['room', ['x'.repeat(500)]],
    ['room', Array.from({ length: 5000 }, (_, i) => `s${i}`)],
    ['room', ['has space', 'bad/seat', '']],
    [{}, []],
  ])('garbage in (%j, %j) is ignored', async (room, seats) => {
    const t = await tracked();
    expect(() => {
      t.w.cw.games.waiting(room as never, seats as never);
      t.w.cw.games.acted(room as never, seats as never);
      t.w.cw.games.waiting(t.room, seats as never);
      t.w.cw.games.acted(t.room, seats as never);
    }).not.toThrow();
  });

  it('a seat list whose getter throws is ignored', async () => {
    const t = await tracked();
    const seats = new Proxy(['p1'], {
      get() {
        throw new Error('boom');
      },
    });
    expect(() => t.w.cw.games.waiting(t.room, seats)).not.toThrow();
  });

  it('a store that fails when the stretch is written does not throw into the game', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    const store = t.w.store as unknown as { updateGame: (...a: unknown[]) => unknown };
    const orig = store.updateGame.bind(store);
    store.updateGame = () => {
      throw new Error('disk full');
    };
    expect(() => t.w.cw.games.acted(t.room, 'p1')).not.toThrow();
    store.updateGame = orig;
    expect(idles(t)).toEqual([]);
  });

  it('a seat list of the cap\'s size is fine, one past it is ignored whole', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.waiting(t.room, Array.from({ length: 101 }, (_, i) => `s${i}`));
    t.w.cw.games.acted(t.room, 'p1');
    // The oversized list was ignored: p1 was still being waited on.
    expect(idles(t).map((e) => e.ms)).toEqual([2 * MIN]);
  });
});

describe('connected on a measured stretch comes from the kit\'s disconnect state', () => {
  it('connected the whole time: true', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]!.connected).toBe(true);
  });

  it('a disconnect during the stretch: false (still down at the end)', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 20 * SEC;
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 100 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]).toMatchObject({ ms: 120 * SEC, connected: false });
  });

  it('a disconnect during the stretch that came back after a long absence: false', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 20 * SEC;
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p1' });
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]).toMatchObject({ connected: false });
  });

  it('a blip (folded away) does not count as a disconnect', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 20 * SEC;
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 5 * SEC;
    t.w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p1' });
    t.w.clock.t += 60 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]).toMatchObject({ connected: true });
  });

  it('a disconnect that ended before the stretch began, and one that began after it ended: true', async () => {
    const t = await tracked();
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 30 * SEC;
    t.w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p1' });
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    expect(idles(t)[0]).toMatchObject({ connected: true });
  });

  it('another seat\'s disconnect does not touch it', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p2' });
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]).toMatchObject({ connected: true });
  });

  it('a blip folded after the stretch was stored puts connected back to true', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 60 * SEC;
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 5 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    expect(idles(t)[0]).toMatchObject({ ms: 65 * SEC, connected: false });
    // It came back within the 15 s blip: the disconnect is folded away, so the seat was connected after all.
    t.w.clock.t += 5 * SEC;
    t.w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p1' });
    expect(idles(t)[0]).toMatchObject({ connected: true });
    expect(kinds(t)).toEqual(['idle']);
  });

  it('a disconnect that outlasted the blip keeps connected false', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 60 * SEC;
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 5 * SEC;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.clock.t += 20 * SEC;
    t.w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p1' });
    expect(idles(t)[0]).toMatchObject({ connected: false });
  });
});

describe('note({ kind: "idle" }): the engine\'s own measure', () => {
  const note = (t: Tracked, e: Record<string, unknown>, at?: number): boolean => t.w.cw.games.note(t.room, { kind: 'idle', ...e } as never, at);

  it('stores the stretch as given, stamped at its start (the `at`)', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    expect(note(t, { seat: 'p2', ms: 90 * SEC, connected: false }, NOW + 2 * MIN)).toBe(true);
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p2', ms: 90 * SEC, connected: false, at: NOW + 2 * MIN }]);
  });

  it('with no at the stretch is taken to have just ended: it began ms ago', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    expect(note(t, { seat: 'p1', ms: 2 * MIN, connected: true })).toBe(true);
    expect(idles(t)[0]).toMatchObject({ at: NOW + 8 * MIN, ms: 2 * MIN });
  });

  it('connected left out: derived from the kit\'s disconnect state over the stretch', async () => {
    const t = await tracked();
    t.w.clock.t += MIN;
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 2 * MIN;
    expect(note(t, { seat: 'p1', ms: 100 * SEC }, NOW + 90 * SEC)).toBe(true);
    expect(note(t, { seat: 'p2', ms: 100 * SEC }, NOW + 90 * SEC)).toBe(true);
    expect(idles(t).map((e) => [e.seat, e.connected])).toEqual([
      ['p1', false],
      ['p2', true],
    ]);
  });

  it('connected null counts as left out', async () => {
    const t = await tracked();
    expect(note(t, { seat: 'p1', ms: 100 * SEC, connected: null }, NOW)).toBe(true);
    expect(idles(t)[0]!.connected).toBe(true);
  });

  it('an explicit connected is the game\'s word, whatever the disconnect state', async () => {
    const t = await tracked();
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    t.w.clock.t += 5 * MIN;
    expect(note(t, { seat: 'p1', ms: 100 * SEC, connected: true }, NOW + MIN)).toBe(true);
    expect(idles(t)[0]!.connected).toBe(true);
  });

  it.each([1, 59_999, 60_000, 3_600_000, 86_400_000])('accepts ms %i', async (ms) => {
    const t = await tracked();
    t.w.clock.t += 2 * 86_400_000;
    expect(note(t, { seat: 'p1', ms }, NOW)).toBe(true);
    expect(idles(t)[0]!.ms).toBe(ms);
  });

  it.each([0, -1, 0.5, 1.5, Number.NaN, Infinity, -Infinity, 86_400_001, '5000', null, undefined, true, [5000], {}])('refuses ms %j', async (ms) => {
    const t = await tracked();
    t.w.clock.t += 2 * 86_400_000;
    expect(note(t, { seat: 'p1', ms }, NOW)).toBe(false);
    expect(idles(t)).toEqual([]);
  });

  it.each([undefined, null, '', 'p9', 42, {}, ['p1'], 'b1'])('refuses seat %j (not a person seat of the record)', async (seat) => {
    const w = await gworld();
    const t0 = w.table(2);
    w.cw.games.start(t0.room, { activity: true, bots: [{ seatId: 'b1', handle: 'Botty' }] });
    expect(w.cw.games.note(t0.room, { kind: 'idle', seat, ms: 90_000 } as never, NOW)).toBe(false);
  });

  it.each(['yes', 1, 0, {}, []])('refuses connected %j', async (connected) => {
    const t = await tracked();
    expect(note(t, { seat: 'p1', ms: 90_000, connected }, NOW)).toBe(false);
  });

  it('refuses a field the kind does not have', async () => {
    const t = await tracked();
    expect(note(t, { seat: 'p1', ms: 90_000, reason: 'afk' }, NOW)).toBe(false);
    expect(note(t, { seat: 'p1', ms: 90_000, by: 'p2' }, NOW)).toBe(false);
  });

  it('refuses a stretch that began before the game did', async () => {
    const t = await tracked();
    expect(note(t, { seat: 'p1', ms: 90_000 }, NOW - 1)).toBe(false);
    expect(note(t, { seat: 'p1', ms: 90_000 }, NOW)).toBe(true);
  });

  it('refuses a bad time like every event', async () => {
    const t = await tracked();
    expect(note(t, { seat: 'p1', ms: 90_000 }, Number.NaN)).toBe(false);
    expect(note(t, { seat: 'p1', ms: 90_000 }, NOW + 61_000)).toBe(false);
  });

  it('is accepted by an untracked record too (the game vouches)', async () => {
    const w = await gworld();
    const g = w.game(2);
    expect(w.cw.games.note(g.room, { kind: 'idle', seat: 'p1', ms: 90_000 }, NOW)).toBe(true);
    expect(w.row(g.id).events).toHaveLength(1);
  });

  it('is refused with no game, and after the game ended', async () => {
    const t = await tracked();
    expect(t.w.cw.games.note('nowhere', { kind: 'idle', seat: 'p1', ms: 90_000 })).toBe(false);
    t.w.cw.games.end(t.room);
    expect(note(t, { seat: 'p1', ms: 90_000 }, NOW)).toBe(false);
  });

  it('counts toward the cap of 500 events like any other', async () => {
    const t = await tracked();
    for (let i = 0; i < 500; i += 1) expect(note(t, { seat: 'p1', ms: 70_000 }, NOW + i)).toBe(true);
    expect(note(t, { seat: 'p1', ms: 70_000 }, NOW + 500)).toBe(false);
    expect(t.w.row(t.id).cut).toBe(true);
  });

  it('is allowed for a seat that has gone out (the stretch was before it)', async () => {
    const t = await tracked();
    t.w.cw.games.note(t.room, { kind: 'out', seat: 'p1', reason: 'left' });
    expect(note(t, { seat: 'p1', ms: 90_000 }, NOW)).toBe(true);
  });

  it('does not change who is out, connected or standing', async () => {
    const t = await tracked();
    note(t, { seat: 'p1', ms: 90_000 }, NOW);
    expect(t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(true);
    expect(t.w.cw.games.note(t.room, { kind: 'out', seat: 'p1', reason: 'left' })).toBe(true);
    expect(t.w.row(t.id).events.find((e) => e.kind === 'out')).toMatchObject({ connected: false });
  });

  it('moves the record\'s last time to the end of the stretch, never into the future', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    note(t, { seat: 'p1', ms: 2 * MIN }, NOW + MIN);
    expect(t.w.row(t.id).lastAt).toBe(NOW + 3 * MIN);
    note(t, { seat: 'p1', ms: 80_000_000 }, NOW + 5 * MIN);
    expect(t.w.row(t.id).lastAt).toBe(NOW + 10 * MIN);
  });
});

describe('the per-seat activity summary on get', () => {
  it('carries what the record witnessed, for each person seat', async () => {
    const t = await tracked(3);
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p2' });
    t.w.clock.t += 40 * SEC;
    t.w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p2' });
    t.w.clock.t += 8 * MIN;
    t.w.cw.games.end(t.room);
    const rec = t.w.cw.games.get(t.id)!;
    expect(rec.seats[0]!.activity).toEqual({ tracked: true, idleStretches: 1, longestIdleMs: 2 * MIN, totalIdleMs: 2 * MIN, disconnects: 0, awayMs: 0, blips: 0, playedMs: 10 * MIN + 40 * SEC });
    expect(rec.seats[1]!.activity).toMatchObject({ tracked: true, idleStretches: 0, disconnects: 1, awayMs: 40 * SEC });
    expect(rec.seats[2]!.activity).toMatchObject({ idleStretches: 0, disconnects: 0, awayMs: 0 });
  });

  it('a running game is read up to now', async () => {
    const t = await tracked(2);
    t.w.clock.t += 7 * MIN;
    expect(t.w.cw.games.get(t.id)!.seats[0]!.activity?.playedMs).toBe(7 * MIN);
    t.w.clock.t += 3 * MIN;
    expect(t.w.cw.games.get(t.id)!.seats[0]!.activity?.playedMs).toBe(10 * MIN);
  });

  it('an untracked record says so', async () => {
    const w = await gworld();
    const g = w.game(2);
    expect(w.cw.games.get(g.id)!.seats[0]!.activity).toMatchObject({ tracked: false });
  });

  it('a bot\'s seat has none', async () => {
    const w = await gworld();
    const t0 = w.table(2);
    const id = w.cw.games.start(t0.room, { bots: [{ seatId: 'b1', handle: 'Botty' }] })!;
    const rec = w.cw.games.get(id)!;
    expect(rec.seats.find((s) => s.seatId === 'b1')!.activity).toBeUndefined();
  });

  it('is computed when read: the store keeps no summary', async () => {
    const t = await tracked(2);
    expect(JSON.stringify(t.w.row(t.id))).not.toContain('totalIdleMs');
  });
});

describe('who measures: the activity mode (fix round 1)', () => {
  it.each([
    [true, true],
    ['kit', true],
    ['engine', 'engine'],
  ] as const)('start({ activity: %j }) stores the mode %j', async (given, mode) => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { activity: given })!;
    expect(w.row(id).activity).toBe(mode);
  });

  it.each(['Kit', 'ENGINE', 'server', '', 1, {}, []])('refuses the mode %j', async (given) => {
    const w = await gworld();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { activity: given as never })).toBeNull();
  });

  it('re-attaching a game keeps its mode, whatever the second start asks for', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { id: 'game-e', activity: 'engine' })!;
    expect(w.cw.games.start(t.room, { id: 'game-e', activity: true })).toBe(id);
    expect(w.row(id).activity).toBe('engine');
  });

  it('an engine-measured game ignores waiting and acted: the engine sends the stretches', async () => {
    const w = await gworld();
    const t = w.table(3);
    const id = w.cw.games.start(t.room, { activity: 'engine' })!;
    w.cw.games.waiting(t.room, ['p1']);
    w.clock.t += 5 * MIN;
    w.cw.games.acted(t.room, 'p1');
    expect(w.row(id).events).toEqual([]);
    expect(w.row(id).waited).toBeUndefined();
    expect(w.cw.games.note(t.room, { kind: 'idle', seat: 'p1', ms: 90_000 }, NOW)).toBe(true);
  });

  it('the seat summary says the record tracks activity in either mode', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { activity: 'engine' })!;
    expect(w.cw.games.get(id)!.seats[0]!.activity?.tracked).toBe(true);
  });
});

describe('what a kit-measured record needs: the kit heard a waiting call', () => {
  it('the first well-formed waiting call marks the record, once: one write for the game', async () => {
    const t = await tracked();
    expect(t.w.row(t.id).waited).toBeUndefined();
    const n = writesDuring(t.w, () => {
      t.w.cw.games.waiting(t.room, ['p1']);
      t.w.cw.games.waiting(t.room, []);
      t.w.cw.games.waiting(t.room, ['p2']);
      t.w.cw.games.acted(t.room, 'p2');
    });
    expect(n).toBe(1);
    expect(t.w.row(t.id).waited).toBe(true);
  });

  it('an empty list is a call', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, []);
    expect(t.w.row(t.id).waited).toBe(true);
  });

  it.each([undefined, null, 'p1', ['has space'], [null], Array.from({ length: 200 }, (_, i) => `s${i}`)])('a malformed list (%j) is not a call', async (seats) => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, seats as never);
    expect(t.w.row(t.id).waited).toBeUndefined();
  });

  it('acted alone does not mark it, and neither does an untracked game or an engine-measured one', async () => {
    const t = await tracked();
    t.w.cw.games.acted(t.room, 'p1');
    expect(t.w.row(t.id).waited).toBeUndefined();
    const w = await gworld();
    const g = w.game(2);
    w.cw.games.waiting(g.room, []);
    expect(w.row(g.id).waited).toBeUndefined();
  });

  it('survives a restart: the game re-attached is already marked, and is not written again', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, []);
    t.w.cw.rooms.close(t.room);
    t.w.cw.rooms.seat(t.room, 'p1', { clientKey: 'k-r1' }, 'Zorbak');
    t.w.cw.rooms.seat(t.room, 'p2', { clientKey: 'k-r2' }, 'Vlemmo');
    t.w.cw.games.start(t.room, { id: t.id, activity: true });
    const n = writesDuring(t.w, () => t.w.cw.games.waiting(t.room, ['p1']));
    expect(n).toBe(0);
    expect(t.w.row(t.id).waited).toBe(true);
  });

  it('a store failure on the flag write does not throw, and a call after 30 s tries again', async () => {
    const t = await tracked();
    const store = t.w.store as unknown as { updateGame: (...a: unknown[]) => unknown };
    const orig = store.updateGame.bind(store);
    store.updateGame = () => {
      throw new Error('disk full');
    };
    expect(() => t.w.cw.games.waiting(t.room, [])).not.toThrow();
    store.updateGame = orig;
    expect(t.w.row(t.id).waited).toBeUndefined();
    t.w.clock.t += 30 * SEC;
    t.w.cw.games.waiting(t.room, []);
    expect(t.w.row(t.id).waited).toBe(true);
  });

  // Final review minor 9: a store that keeps failing was hit by every `waiting` call (a game calls it often); it is tried at most once per 30 s.
  describe('while the store keeps failing the flag write is tried at most once per 30 s', () => {
    async function failing() {
      const t = await tracked();
      const store = t.w.store as unknown as { updateGame: (...a: unknown[]) => unknown };
      const orig = store.updateGame.bind(store);
      const calls = { n: 0 };
      let broken = true;
      store.updateGame = (...a) => {
        if (!broken) return orig(...a);
        calls.n += 1;
        throw new Error('disk full');
      };
      return { t, calls, fix: () => void (broken = false) };
    }

    it('many calls in the same moment make one attempt', async () => {
      const { t, calls } = await failing();
      for (let i = 0; i < 25; i += 1) t.w.cw.games.waiting(t.room, ['p1']);
      expect(calls.n).toBe(1);
    });

    it('29.999 s later is still the same window, 30 s later is the next attempt', async () => {
      const { t, calls } = await failing();
      t.w.cw.games.waiting(t.room, []);
      t.w.clock.t += 30 * SEC - 1;
      t.w.cw.games.waiting(t.room, []);
      expect(calls.n).toBe(1);
      t.w.clock.t += 1;
      t.w.cw.games.waiting(t.room, []);
      expect(calls.n).toBe(2);
      t.w.clock.t += 30 * SEC;
      t.w.cw.games.waiting(t.room, []);
      expect(calls.n).toBe(3);
    });

    it('the waits are still measured meanwhile, and the flag is written once the store is back and the window has passed', async () => {
      const { t, fix } = await failing();
      t.w.cw.games.waiting(t.room, ['p2']);
      t.w.clock.t += 2 * IDLE;
      t.w.cw.games.waiting(t.room, ['p2']);
      fix();
      expect(t.w.row(t.id).waited).toBeUndefined();
      t.w.clock.t += 30 * SEC;
      t.w.cw.games.waiting(t.room, ['p2']);
      expect(t.w.row(t.id).waited).toBe(true);
      // written, so it is never tried again
      const n = writesDuring(t.w, () => {
        t.w.clock.t += 5 * 30 * SEC;
        t.w.cw.games.waiting(t.room, ['p2']);
      });
      expect(n).toBe(0);
    });

    it('a game on its own is throttled on its own: another rooms failure window does not hold this one', async () => {
      const { t, calls } = await failing();
      t.w.cw.games.waiting(t.room, []);
      const other = t.w.table(2);
      t.w.cw.games.start(other.room, { activity: true });
      t.w.cw.games.waiting(other.room, []);
      expect(calls.n).toBe(2);
    });
  });
});

describe('the same stretch twice: a provisional record, then the final', () => {
  const note = (t: Tracked, ms: number, at = NOW, extra: Record<string, unknown> = {}): boolean => t.w.cw.games.note(t.room, { kind: 'idle', seat: 'p1', ms, ...extra } as never, at);

  it('a larger ms for the same seat and start replaces the event; there is still one', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    expect(note(t, 60_000)).toBe(true);
    expect(note(t, 150_000)).toBe(true);
    expect(idles(t)).toEqual([{ kind: 'idle', seat: 'p1', ms: 150_000, connected: true, at: NOW }]);
  });

  it('the final first and the provisional after: the provisional is ignored (false), the final stays', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    expect(note(t, 150_000)).toBe(true);
    expect(note(t, 60_000)).toBe(false);
    expect(idles(t).map((e) => e.ms)).toEqual([150_000]);
  });

  it('the same ms again is ignored, and the record is not touched', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    note(t, 90_000);
    const before = JSON.stringify(t.w.row(t.id));
    expect(note(t, 90_000)).toBe(false);
    expect(JSON.stringify(t.w.row(t.id))).toBe(before);
  });

  it('a different seat or a different start is another stretch', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    note(t, 90_000);
    note(t, 90_000, NOW + 1);
    t.w.cw.games.note(t.room, { kind: 'idle', seat: 'p2', ms: 90_000 }, NOW);
    expect(idles(t)).toHaveLength(3);
  });

  it('the replacement keeps its place and the record\'s last time follows the longer stretch', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    note(t, 60_000);
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p2' });
    note(t, 180_000);
    expect(t.w.row(t.id).events.map((e) => e.kind)).toEqual(['idle', 'disconnected']);
    expect(t.w.row(t.id).lastAt).toBe(NOW + 10 * MIN);
  });

  it('connected is read again for the longer stretch (derived), or taken from the game', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    note(t, 60_000);
    t.w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' }, NOW + 90_000);
    note(t, 150_000);
    expect(idles(t)[0]).toMatchObject({ ms: 150_000, connected: false });
    note(t, 200_000, NOW, { connected: true });
    expect(idles(t)[0]).toMatchObject({ ms: 200_000, connected: true });
  });

  it('a replacement is allowed at the cap (it adds nothing), an invalid one never replaces', async () => {
    const t = await tracked();
    t.w.clock.t += 10 * MIN;
    note(t, 60_000);
    for (let i = 1; i < 500; i += 1) t.w.cw.games.note(t.room, { kind: 'idle', seat: 'p2', ms: 70_000 }, NOW + i);
    expect(t.w.row(t.id).events).toHaveLength(500);
    expect(note(t, 120_000)).toBe(true);
    expect(idles(t)[0]!.ms).toBe(120_000);
    expect(note(t, 99_999_999_999)).toBe(false);
    expect(idles(t)[0]!.ms).toBe(120_000);
  });

  it('the kit\'s own measure of the same stretch is merged the same way', async () => {
    const t = await tracked();
    t.w.cw.games.waiting(t.room, ['p1']);
    t.w.clock.t += 2 * MIN;
    t.w.cw.games.acted(t.room, 'p1');
    expect(note(t, 3 * MIN)).toBe(true);
    expect(idles(t).map((e) => e.ms)).toEqual([3 * MIN]);
  });
});

describe('waiting is a set of seats whose input is still needed (documented behaviour)', () => {
  it('a seat that has answered but stays in the list keeps counting as waited on, until the list drops it or acted is called', async () => {
    const t = await tracked(3);
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 30 * SEC;
    // p1 answered, but the server calls waiting again with both: p1 is still "waited on" and its stretch is not restarted.
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 90 * SEC;
    t.w.cw.games.waiting(t.room, ['p2']);
    expect(idles(t).map((e) => [e.seat, e.ms])).toEqual([['p1', 120 * SEC]]);
  });

  it('dropping the seat from the list as soon as it answered ends its stretch there', async () => {
    const t = await tracked(3);
    t.w.cw.games.waiting(t.room, ['p1', 'p2']);
    t.w.clock.t += 90 * SEC;
    t.w.cw.games.waiting(t.room, ['p2']);
    t.w.clock.t += 90 * SEC;
    t.w.cw.games.waiting(t.room, []);
    expect(idles(t).map((e) => [e.seat, e.ms])).toEqual([
      ['p1', 90 * SEC],
      ['p2', 180 * SEC],
    ]);
  });
});

describe('flushActivity (what a report calls)', () => {
  it('is not public: the facade has no such call', async () => {
    const t = await tracked();
    expect('flushActivity' in t.w.cw.games).toBe(false);
  });
});
