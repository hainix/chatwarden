import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import type { GameRow } from '../src/types.js';
import { DAY, gworld, MIN, NOW } from './gamesWorld.js';

// `cw.games.start / end / current` (0.4.0): seats from the roster and the bots, who counts, ids and restarts, ending, retention stamps, and the guards (moderation off, a store without game
// methods, a store that fails). Synthetic names only.

class Counting extends MemoryStore {
  inserts = 0;
  override insertGame(row: GameRow): boolean {
    this.inserts += 1;
    return super.insertGame(row);
  }
}

describe('start: the seats', () => {
  it('takes every seat the roster holds (subject and handle at that moment) and the bots', async () => {
    const w = await gworld();
    const t = w.table(3);
    const id = w.cw.games.start(t.room, { bots: [{ seatId: 'b1', handle: 'Bot 1' }, { seatId: 'b2', handle: 'Bot 2' }] });
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const r = w.row(id!);
    expect(r.seats).toEqual([
      { seatId: 'p1', handle: 'Zorbak', subject: t.subjects.p1, bot: false },
      { seatId: 'p2', handle: 'Vlemmo', subject: t.subjects.p2, bot: false },
      { seatId: 'p3', handle: 'Quissel', subject: t.subjects.p3, bot: false },
      { seatId: 'b1', handle: 'Bot 1', subject: null, bot: true },
      { seatId: 'b2', handle: 'Bot 2', subject: null, bot: true },
    ]);
    expect(r).toMatchObject({ roomId: t.room, startedAt: NOW, lastAt: NOW, endedAt: null, events: [], cut: false, scope: null, tags: {} });
  });

  it('stamps the room tags and its staff scope', async () => {
    const w = await gworld();
    const t = w.table(2, { tags: { mode: 'ranked', scope: 'creator:alice' } });
    const r = w.row(w.cw.games.start(t.room)!);
    expect(r.tags).toEqual({ mode: 'ranked', scope: 'creator:alice' });
    expect(r.scope).toBe('creator:alice');
  });

  it('a room with no scope tag has a null scope', async () => {
    const w = await gworld();
    const t = w.table(2, { tags: { mode: 'ranked' } });
    expect(w.row(w.cw.games.start(t.room)!).scope).toBeNull();
  });

  it('the seat is the person as the roster has it now (a seat that changed hands before start)', async () => {
    const w = await gworld();
    const t = w.table(2);
    w.cw.rooms.seat(t.room, 'p2', { clientKey: 'someone-else' }, 'Fenrisk');
    const r = w.row(w.cw.games.start(t.room)!);
    expect(r.seats[1]).toMatchObject({ seatId: 'p2', handle: 'Fenrisk', subject: w.cw.rooms.subjectAt(t.room, 'p2') });
  });

  it('a roster seat whose id is not a seat id (1 to 64 of A-Za-z0-9_.:-) is left out, and does not count', async () => {
    const w = await gworld();
    const t = w.table(2);
    w.cw.rooms.seat(t.room, 'Tarvo the great', { clientKey: 'k-odd' }, 'Tarvo');
    w.cw.rooms.seat(t.room, 'x'.repeat(65), { clientKey: 'k-long' }, 'Snerp');
    const r = w.row(w.cw.games.start(t.room)!);
    expect(r.seats.map((s) => s.seatId)).toEqual(['p1', 'p2']);
  });

  it('refuses a game of more than 100 seats (a record with half its people missing would mislead)', async () => {
    const w = await gworld();
    const t = w.table(100);
    expect(w.cw.games.start(t.room)).not.toBeNull();
    const w2 = await gworld();
    const t2 = w2.table(100);
    w2.cw.rooms.seat(t2.room, 'p101', { clientKey: 'k-101' }, 'Glarn');
    expect(w2.cw.games.start(t2.room)).toBeNull();
    const w3 = await gworld();
    const t3 = w3.table(99);
    expect(w3.cw.games.start(t3.room, { bots: [{ seatId: 'b1', handle: 'B1' }] })).not.toBeNull();
    const w4 = await gworld();
    const t4 = w4.table(99);
    expect(w4.cw.games.start(t4.room, { bots: [{ seatId: 'b1', handle: 'B1' }, { seatId: 'b2', handle: 'B2' }] })).toBeNull();
  });
});

describe('start: the bots', () => {
  const bad: Array<[string, unknown]> = [
    ['not a list', 'b1'],
    ['null entry', [null]],
    ['no handle', [{ seatId: 'b1' }]],
    ['no seat id', [{ handle: 'Bot' }]],
    ['seat id with a space', [{ seatId: 'b 1', handle: 'Bot' }]],
    ['seat id too long', [{ seatId: 'b'.repeat(65), handle: 'Bot' }]],
    ['empty seat id', [{ seatId: '', handle: 'Bot' }]],
    ['empty handle', [{ seatId: 'b1', handle: '' }]],
    ['blank handle', [{ seatId: 'b1', handle: '   ' }]],
    ['handle too long', [{ seatId: 'b1', handle: 'h'.repeat(65) }]],
    ['handle not text', [{ seatId: 'b1', handle: 7 }]],
    ['an extra field', [{ seatId: 'b1', handle: 'Bot', subject: 's_x' }]],
    ['the same seat twice', [{ seatId: 'b1', handle: 'A' }, { seatId: 'b1', handle: 'B' }]],
    ['a roster seat id', [{ seatId: 'p1', handle: 'Bot' }]],
  ];
  it.each(bad)('a malformed list (%s) starts nothing', async (_name, bots) => {
    const w = await gworld();
    const t = w.table(3);
    expect(w.cw.games.start(t.room, { bots: bots as never })).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.store.listGames!({})).toEqual([]);
  });

  it('accepts a handle of exactly 64 characters, and a seat id of exactly 64', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room, { bots: [{ seatId: 'b'.repeat(64), handle: 'h'.repeat(64) }] });
    expect(w.row(id!).seats.at(-1)).toEqual({ seatId: 'b'.repeat(64), handle: 'h'.repeat(64), subject: null, bot: true });
  });

  it('a list of nothing is fine', async () => {
    const w = await gworld();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { bots: [] })).not.toBeNull();
  });
});

describe('start: who counts', () => {
  it('a game with fewer than two people (the default) is not recorded: null, nothing stored', async () => {
    const w = await gworld();
    const t = w.table(1);
    expect(w.cw.games.start(t.room, { bots: [{ seatId: 'b1', handle: 'Bot' }, { seatId: 'b2', handle: 'Bot 2' }] })).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.store.listGames!({})).toEqual([]);
  });

  it('two people is enough, bots or not', async () => {
    const w = await gworld();
    expect(w.cw.games.start(w.table(2).room)).not.toBeNull();
  });

  it('an empty room is not recorded', async () => {
    const w = await gworld();
    expect(w.cw.games.start('nobody-here')).toBeNull();
  });

  it.each([
    [1, 1, true],
    [1, 0, false],
    [3, 3, true],
    [3, 2, false],
    [20, 20, true],
    [20, 19, false],
  ])('minPeople %i with %i seated: recorded %s', async (minPeople, seated, recorded) => {
    const w = await gworld({ games: { minPeople } });
    const t = w.table(seated);
    expect(w.cw.games.start(t.room) !== null).toBe(recorded);
  });
});

describe('start: ids', () => {
  it('uses the id the game gives', async () => {
    const w = await gworld();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { id: 'match-0001' })).toBe('match-0001');
    expect(w.cw.games.current(t.room)).toBe('match-0001');
    expect(w.row('match-0001').roomId).toBe(t.room);
  });

  it('generates 22 URL-safe characters (the kit random id) when there is none, a different one every time, and a null id is none', async () => {
    const w = await gworld();
    const a = w.cw.games.start(w.table(2).room)!;
    const b = w.cw.games.start(w.table(2).room, { id: null as never })!;
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a).not.toBe(b);
  });

  it.each(['a', 'A-b_c.d:e', 'x'.repeat(128), '0'.repeat(32)])('accepts the id %s', async (id) => {
    const w = await gworld();
    expect(w.cw.games.start(w.table(2).room, { id })).toBe(id);
  });

  it.each(['', 'x'.repeat(129), 'a b', 'a/b', 'é', 5, {}, []])('refuses the id %j and stores nothing', async (id) => {
    const w = await gworld();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { id: id as never })).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.store.listGames!({})).toEqual([]);
  });

  it('an id the store has for a game that ended is refused', async () => {
    const w = await gworld();
    const t = w.table(2);
    w.cw.games.start(t.room, { id: 'g1' });
    expect(w.cw.games.end(t.room)).toBe(true);
    const t2 = w.table(2);
    expect(w.cw.games.start(t2.room, { id: 'g1' })).toBeNull();
    expect(w.cw.games.current(t2.room)).toBeNull();
  });

  it('an id that belongs to another room is refused and does not become current', async () => {
    const w = await gworld();
    w.cw.games.start(w.table(2).room, { id: 'g1' });
    const t2 = w.table(2);
    expect(w.cw.games.start(t2.room, { id: 'g1' })).toBeNull();
    expect(w.cw.games.current(t2.room)).toBeNull();
  });
});

describe('start: restart re-attach', () => {
  it('start with an id the store has, not ended, makes it the current game again and changes nothing else', async () => {
    const store = new MemoryStore();
    const a = await gworld({}, store);
    const t = a.table(3, { room: 'R-restart' });
    a.cw.games.start(t.room, { id: 'g-restart' });
    a.cw.games.note(t.room, { kind: 'out', seat: 'p3', reason: 'left' });
    const before = a.row('g-restart');
    // a new process: a new kit over the same store, an empty roster, a later clock
    const b = await gworld({}, store);
    b.clock.t += 5 * MIN;
    expect(b.cw.games.current('R-restart')).toBeNull();
    expect(b.cw.games.start('R-restart', { id: 'g-restart', at: NOW + 99, bots: [{ seatId: 'zz', handle: 'Zz' }] })).toBe('g-restart');
    expect(b.cw.games.current('R-restart')).toBe('g-restart');
    expect(b.row('g-restart')).toEqual(before);
    // and it takes events again
    b.cw.rooms.seat('R-restart', 'p1', { clientKey: 'k-x' }, 'Zorbak');
    expect(b.cw.games.note('R-restart', { kind: 'disconnected', seat: 'p1' })).toBe(true);
    expect(b.row('g-restart').events.map((e) => e.kind)).toEqual(['out', 'disconnected']);
  });

  it('a second call with the same id is the same game, not a second one', async () => {
    const w = await gworld();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { id: 'g2' })).toBe('g2');
    expect(w.cw.games.start(t.room, { id: 'g2' })).toBe('g2');
    expect(w.store.listGames!({})).toHaveLength(1);
    expect(w.row('g2').endedAt).toBeNull();
  });

  it('re-attach does not end the game the room had as current before, it just moves the pointer', async () => {
    const store = new MemoryStore();
    const a = await gworld({}, store);
    const t = a.table(2, { room: 'R-multi' });
    a.cw.games.start(t.room, { id: 'old' });
    const b = await gworld({}, store);
    b.table(2, { room: 'R-multi' });
    b.cw.games.start('R-multi', { id: 'new' });
    expect(b.cw.games.start('R-multi', { id: 'old' })).toBe('old');
    expect(b.cw.games.current('R-multi')).toBe('old');
    expect(b.row('new').endedAt).toBeNull();
  });
});

describe('start: a current game that has not ended', () => {
  it('is ended first, at the new start, with no winner', async () => {
    const w = await gworld();
    const t = w.table(3);
    const first = w.cw.games.start(t.room)!;
    w.cw.games.note(t.room, { kind: 'out', seat: 'p2', reason: 'conceded' });
    w.clock.t += 10 * MIN;
    const second = w.cw.games.start(t.room)!;
    expect(second).not.toBe(first);
    expect(w.cw.games.current(t.room)).toBe(second);
    const old = w.row(first);
    expect(old.endedAt).toBe(NOW + 10 * MIN);
    expect(old.lastAt).toBe(NOW + 10 * MIN);
    expect(old.seats.some((s) => s.won === true)).toBe(false);
    expect(old.events).toHaveLength(1);
    expect(w.row(second).endedAt).toBeNull();
  });

  it('an explicit at ends the old game at that time', async () => {
    const w = await gworld();
    const t = w.table(2);
    const first = w.cw.games.start(t.room)!;
    w.cw.games.start(t.room, { at: NOW + 1234 });
    expect(w.row(first).endedAt).toBe(NOW + 1234);
  });

  it('a start that is refused for its arguments leaves the current game alone', async () => {
    const w = await gworld();
    const t = w.table(2);
    const first = w.cw.games.start(t.room)!;
    expect(w.cw.games.start(t.room, { id: 'bad id' })).toBeNull();
    expect(w.cw.games.start(t.room, { at: Number.NaN })).toBeNull();
    expect(w.cw.games.start(t.room, { bots: 'no' as never })).toBeNull();
    expect(w.cw.games.current(t.room)).toBe(first);
    expect(w.row(first).endedAt).toBeNull();
  });

  it('a new game with too few people is not recorded, but it does end the old one (the old game is over)', async () => {
    const w = await gworld();
    const t = w.table(3);
    const first = w.cw.games.start(t.room)!;
    w.cw.rooms.unseat(t.room, 'p2');
    w.cw.rooms.unseat(t.room, 'p3');
    expect(w.cw.games.start(t.room)).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.row(first).endedAt).toBe(NOW);
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.row(first).events).toEqual([]);
  });

  it('games in other rooms are not touched', async () => {
    const w = await gworld();
    const a = w.cw.games.start(w.table(2).room)!;
    const t = w.table(2);
    w.cw.games.start(t.room);
    expect(w.row(a).endedAt).toBeNull();
  });
});

describe('start: the time', () => {
  it('is the kit clock by default', async () => {
    const w = await gworld();
    w.clock.t = NOW + 777;
    expect(w.row(w.cw.games.start(w.table(2).room)!)).toMatchObject({ startedAt: NOW + 777, lastAt: NOW + 777 });
  });

  it('takes an explicit time, in the past', async () => {
    const w = await gworld();
    expect(w.row(w.cw.games.start(w.table(2).room, { at: NOW - 3 * DAY })!).startedAt).toBe(NOW - 3 * DAY);
  });

  it('a time up to one minute ahead is fine, one millisecond more is not', async () => {
    const w = await gworld();
    expect(w.cw.games.start(w.table(2).room, { at: NOW + MIN })).not.toBeNull();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { at: NOW + MIN + 1 })).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
  });

  it.each([Number.NaN, Infinity, -Infinity, '5', {}, true, -1])('refuses the time %j', async (at) => {
    const w = await gworld();
    expect(w.cw.games.start(w.table(2).room, { at: at as never })).toBeNull();
  });

  it('a null time is the same as none', async () => {
    const w = await gworld();
    expect(w.row(w.cw.games.start(w.table(2).room, { at: null as never })!).startedAt).toBe(NOW);
  });
});

describe('start: the arguments', () => {
  it.each(['', 5, null, undefined, {}, 'x'.repeat(257)])('refuses the room id %j', async (room) => {
    const w = await gworld();
    expect(w.cw.games.start(room as never)).toBeNull();
  });

  it('accepts a room id of 256 characters', async () => {
    const w = await gworld();
    const t = w.table(2, { room: 'r'.repeat(256) });
    expect(w.cw.games.start(t.room)).not.toBeNull();
  });

  it.each(['x', 5, [], null])('refuses options that are %j except null', async (opts) => {
    const w = await gworld();
    const t = w.table(2);
    const got = w.cw.games.start(t.room, opts as never);
    if (opts === null) expect(got).not.toBeNull();
    else expect(got).toBeNull();
  });

  it('refuses an option that is not one (a typo, or a name smuggled in)', async () => {
    const w = await gworld();
    const t = w.table(2);
    expect(w.cw.games.start(t.room, { idd: 'x' } as never)).toBeNull();
    expect(w.cw.games.start(t.room, { players: ['Zorbak'] } as never)).toBeNull();
    expect(w.store.listGames!({})).toEqual([]);
  });

  it('reads the options once: a getter that changes its answer cannot slip a bad id past the check', async () => {
    const w = await gworld();
    const t = w.table(2);
    let n = 0;
    const opts = {
      get id() {
        n += 1;
        return n === 1 ? 'fine-id' : 'bad id';
      },
    };
    const id = w.cw.games.start(t.room, opts);
    expect(id).toBe('fine-id');
    expect(w.row('fine-id')).toBeDefined();
  });
});

describe('end', () => {
  it('ends the current game: endedAt, the winners marked, the room has no current game any more', async () => {
    const w = await gworld();
    const t = w.table(3);
    const id = w.cw.games.start(t.room, { bots: [{ seatId: 'b1', handle: 'Bot' }] })!;
    w.clock.t += 5 * MIN;
    expect(w.cw.games.end(t.room, { winners: ['p1', 'b1'] })).toBe(true);
    const r = w.row(id);
    expect(r.endedAt).toBe(NOW + 5 * MIN);
    expect(r.lastAt).toBe(NOW + 5 * MIN);
    expect(r.seats.filter((s) => s.won === true).map((s) => s.seatId)).toEqual(['p1', 'b1']);
    expect(r.seats.find((s) => s.seatId === 'p2')).not.toHaveProperty('won');
    expect(w.cw.games.current(t.room)).toBeNull();
  });

  it('with no winners it just ends', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room)).toBe(true);
    expect(w.row(id).seats.some((s) => s.won === true)).toBe(false);
    expect(w.row(id).endedAt).toBe(NOW);
  });

  it('winners that are null are none', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room, { winners: null as never })).toBe(true);
    expect(w.row(id).endedAt).toBe(NOW);
  });

  it('winners may be an empty list', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room, { winners: [] })).toBe(true);
    expect(w.row(id).endedAt).toBe(NOW);
  });

  it('a winner that is not a seat of the record refuses the whole end: nothing changes and the game keeps running', async () => {
    const w = await gworld();
    const t = w.table(3);
    const id = w.cw.games.start(t.room)!;
    const before = w.row(id);
    expect(w.cw.games.end(t.room, { winners: ['p1', 'Fenrisk'] })).toBe(false);
    expect(w.row(id)).toEqual(before);
    expect(w.cw.games.current(t.room)).toBe(id);
    expect(w.cw.games.end(t.room, { winners: ['p1'] })).toBe(true);
  });

  it.each([
    ['a seat listed twice', ['p1', 'p1']],
    ['a name', ['Zorbak']],
    ['an empty seat id', ['']],
    ['a number', [1]],
    ['not a list', 'p1'],
    ['an object', { 0: 'p1' }],
  ])('refuses winners that are %s', async (_name, winners) => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room, { winners: winners as never })).toBe(false);
    expect(w.row(id).endedAt).toBeNull();
    expect(w.cw.games.current(t.room)).toBe(id);
  });

  it('refuses an option that is not one, and options that are not an object', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room, { winner: 'p1' } as never)).toBe(false);
    expect(w.cw.games.end(t.room, 'p1' as never)).toBe(false);
    expect(w.row(id).endedAt).toBeNull();
  });

  it('takes an explicit time, validated like start', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room, { at: NOW + MIN + 1 })).toBe(false);
    expect(w.cw.games.end(t.room, { at: Number.NaN })).toBe(false);
    expect(w.cw.games.end(t.room, { at: '9' as never })).toBe(false);
    expect(w.row(id).endedAt).toBeNull();
    expect(w.cw.games.end(t.room, { at: NOW + MIN })).toBe(true);
    expect(w.row(id).endedAt).toBe(NOW + MIN);
  });

  it('an end time before the start is held at the start', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.end(t.room, { at: NOW - 5000 })).toBe(true);
    expect(w.row(id).endedAt).toBe(NOW);
  });

  it('an end time before the last event keeps lastAt where it was', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    w.clock.t += 3 * MIN;
    w.cw.games.note(t.room, { kind: 'out', seat: 'p2', reason: 'left' });
    expect(w.cw.games.end(t.room, { at: NOW + MIN })).toBe(true);
    expect(w.row(id)).toMatchObject({ endedAt: NOW + MIN, lastAt: NOW + 3 * MIN });
  });

  it('with no current game it answers false', async () => {
    const w = await gworld();
    expect(w.cw.games.end('nowhere')).toBe(false);
    const t = w.table(2);
    w.cw.games.start(t.room);
    expect(w.cw.games.end(t.room)).toBe(true);
    expect(w.cw.games.end(t.room)).toBe(false);
  });

  it('after the end no event is taken for that room until a new start', async () => {
    const w = await gworld();
    const t = w.table(2);
    w.cw.games.start(t.room);
    w.cw.games.end(t.room);
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.cw.games.start(t.room)).not.toBeNull();
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(true);
  });
});

describe('current', () => {
  it('is per room', async () => {
    const w = await gworld();
    const a = w.cw.games.start(w.table(2, { room: 'RA' }).room)!;
    const b = w.cw.games.start(w.table(2, { room: 'RB' }).room)!;
    expect(w.cw.games.current('RA')).toBe(a);
    expect(w.cw.games.current('RB')).toBe(b);
    expect(w.cw.games.current('RC')).toBeNull();
  });

  it.each([5, null, undefined, '', {}])('is null for %j', async (room) => {
    const w = await gworld();
    expect(w.cw.games.current(room as never)).toBeNull();
  });

  it('rooms.close drops the room current game from this process; the record stays, not ended', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    w.cw.rooms.close(t.room);
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.row(id)).toMatchObject({ endedAt: null, events: [] });
  });

  it('a game the retention pass deleted is dropped as current the next time it is used', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.store.purgeGames!(NOW + 8 * DAY)).toBe(1);
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.store.loadGame!(id)).toBeNull();
  });
});

describe('retention stamps', () => {
  it('keepUntil is the last event plus retention.gamesMs (7 days by default)', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.row(id).keepUntil).toBe(NOW + 7 * DAY);
    w.clock.t += DAY;
    w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    expect(w.row(id)).toMatchObject({ lastAt: NOW + DAY, keepUntil: NOW + 8 * DAY });
    w.clock.t += DAY;
    w.cw.games.end(t.room);
    expect(w.row(id).keepUntil).toBe(NOW + 9 * DAY);
  });

  it('follows a configured retention.gamesMs, 0 included', async () => {
    const w = await gworld({ retention: { gamesMs: 3_600_000, everyMs: 3_600_000 } });
    const id = w.cw.games.start(w.table(2).room)!;
    expect(w.row(id).keepUntil).toBe(NOW + 3_600_000);
    const z = await gworld({ retention: { gamesMs: 0, everyMs: 3_600_000 } });
    expect(z.row(z.cw.games.start(z.table(2).room)!).keepUntil).toBe(NOW);
  });

  it('an event dated in the past does not pull the deadline back, and a citation hold is kept', async () => {
    const w = await gworld();
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    w.store.citeGame!(id, NOW + 90 * DAY);
    w.clock.t += DAY;
    w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    expect(w.row(id).keepUntil).toBe(NOW + 90 * DAY);
  });
});

describe('guards', () => {
  it('moderation off: every call answers as if there were no games, and nothing is stored', async () => {
    let on = true;
    const w = await gworld({ enabled: () => on });
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    on = false;
    expect(w.cw.games.start(w.table(2).room)).toBeNull();
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.cw.games.end(t.room)).toBe(false);
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.cw.games.get(id)).toBeNull();
    expect(w.cw.games.list({})).toEqual([]);
    expect(w.row(id)).toMatchObject({ endedAt: null, events: [] });
    expect(w.store.listGames!({})).toHaveLength(1);
    on = true;
    expect(w.cw.games.current(t.room)).toBe(id);
  });

  it('moderation off from the start: start is null', async () => {
    const w = await gworld({ enabled: () => false });
    expect(w.cw.games.start(w.table(2).room)).toBeNull();
    expect(w.store.listGames!({})).toEqual([]);
  });

  it('a store without the game methods: start null, note false, end false, get null, list [], one line in the log', async () => {
    const store = new MemoryStore();
    for (const m of ['insertGame', 'loadGame', 'updateGame', 'listGames', 'listGamesBySubject', 'purgeGames', 'citeGame']) (store as unknown as Record<string, unknown>)[m] = undefined;
    const w = await gworld({}, store);
    const t = w.table(2);
    expect(w.cw.games.start(t.room)).toBeNull();
    expect(w.cw.games.start(t.room, { id: 'x' })).toBeNull();
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.cw.games.end(t.room)).toBe(false);
    expect(w.cw.games.current(t.room)).toBeNull();
    expect(w.cw.games.get('x')).toBeNull();
    expect(w.cw.games.list({ roomId: t.room })).toEqual([]);
    expect(w.logged.filter(([e]) => e === 'chatwarden.games_store_unsupported')).toHaveLength(1);
  });

  it('a store that has only some of the methods counts as without', async () => {
    const store = new MemoryStore();
    (store as unknown as Record<string, unknown>)['citeGame'] = undefined;
    const w = await gworld({}, store);
    expect(w.cw.games.start(w.table(2).room)).toBeNull();
  });
});

describe('a store that fails: logged once by class, answered false or null, never thrown', () => {
  class DiskFullError extends Error {
    constructor() {
      super('disk full: /var/secret/zorbak.db');
      this.name = 'DiskFullError';
    }
  }

  it('insertGame throwing: start is null, nothing current, the log has the class and the operation and no message', async () => {
    class Bad extends MemoryStore {
      override insertGame(): never {
        throw new DiskFullError();
      }
    }
    const w = await gworld({}, new Bad());
    const t = w.table(2);
    expect(w.cw.games.start(t.room)).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
    const lines = w.logged.filter(([e]) => e === 'chatwarden.game_failed');
    expect(lines).toEqual([['chatwarden.game_failed', { op: 'start', error: 'DiskFullError' }]]);
    expect(JSON.stringify(w.logged)).not.toMatch(/secret|zorbak|disk full/i);
  });

  it('loadGame throwing during a restart start: null, logged', async () => {
    class Bad extends MemoryStore {
      override loadGame(): never {
        throw new DiskFullError();
      }
    }
    const w = await gworld({}, new Bad());
    expect(w.cw.games.start(w.table(2).room, { id: 'g1' })).toBeNull();
    expect(w.logged.map(([e]) => e)).toContain('chatwarden.game_failed');
  });

  it('insertGame answering false (the id appeared in between): start is null and nothing is current', async () => {
    class Refusing extends MemoryStore {
      override insertGame(): boolean {
        return false;
      }
    }
    const w = await gworld({}, new Refusing());
    const t = w.table(2);
    expect(w.cw.games.start(t.room)).toBeNull();
    expect(w.cw.games.current(t.room)).toBeNull();
  });

  it('updateGame throwing: note and end answer false, the log has the class', async () => {
    class Bad extends MemoryStore {
      fail = false;
      override updateGame(id: string, fn: (r: GameRow) => GameRow | null): GameRow | null {
        if (this.fail) throw new DiskFullError();
        return super.updateGame(id, fn);
      }
    }
    const store = new Bad();
    const w = await gworld({}, store);
    const t = w.table(2);
    w.cw.games.start(t.room);
    store.fail = true;
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.cw.games.end(t.room)).toBe(false);
    expect(w.logged.filter(([e]) => e === 'chatwarden.game_failed').map(([, d]) => d)).toEqual([{ op: 'note', error: 'DiskFullError' }, { op: 'end', error: 'DiskFullError' }]);
    // the game is still the current one, and works again when the store does
    store.fail = false;
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(true);
  });

  it('loadGame / listGames throwing: get is null, list is [], logged', async () => {
    class Bad extends MemoryStore {
      override loadGame(): never {
        throw new DiskFullError();
      }
      override listGames(): never {
        throw new DiskFullError();
      }
      override listGamesBySubject(): never {
        throw new DiskFullError();
      }
    }
    const w = await gworld({}, new Bad());
    expect(w.cw.games.get('g1')).toBeNull();
    expect(w.cw.games.list({})).toEqual([]);
    expect(w.cw.games.list({ subject: 's_x' })).toEqual([]);
    // a second failure of the same operation inside a minute is held back
    expect(w.logged.filter(([e]) => e === 'chatwarden.game_failed').map(([, d]) => d)).toEqual([
      { op: 'get', error: 'DiskFullError' },
      { op: 'list', error: 'DiskFullError' },
    ]);
  });

  it('a failing store is logged at most once a minute per operation, with the count held back', async () => {
    class Bad extends MemoryStore {
      override insertGame(): never {
        throw new DiskFullError();
      }
    }
    const w = await gworld({}, new Bad());
    const t = w.table(2);
    for (let i = 0; i < 5; i += 1) w.cw.games.start(t.room);
    expect(w.logged.filter(([e]) => e === 'chatwarden.game_failed')).toHaveLength(1);
    w.clock.t += 61_000;
    w.cw.games.start(t.room);
    expect(w.logged.filter(([e]) => e === 'chatwarden.game_failed')).toHaveLength(2);
  });

  it('a logger that throws changes nothing', async () => {
    class Bad extends MemoryStore {
      override insertGame(): never {
        throw new DiskFullError();
      }
    }
    const w = await gworld({ logger: { warn: () => { throw new Error('logger down'); } } }, new Bad());
    expect(w.cw.games.start(w.table(2).room)).toBeNull();
  });
});

describe('every write goes through a store transaction', () => {
  it('insert, update (note and end) and the end of the old game all run inside store.transaction', async () => {
    class Tx extends MemoryStore {
      depth = 0;
      outside: string[] = [];
      override transaction<T>(fn: () => T): T {
        this.depth += 1;
        try {
          return super.transaction(fn);
        } finally {
          this.depth -= 1;
        }
      }
      override insertGame(row: GameRow): boolean {
        if (this.depth === 0) this.outside.push('insertGame');
        return super.insertGame(row);
      }
      override updateGame(id: string, fn: (r: GameRow) => GameRow | null): GameRow | null {
        if (this.depth === 0) this.outside.push('updateGame');
        return super.updateGame(id, fn);
      }
    }
    const store = new Tx();
    const w = await gworld({}, store);
    const t = w.table(3);
    w.cw.games.start(t.room);
    w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' });
    w.cw.games.note(t.room, { kind: 'reconnected', seat: 'p1' });
    w.cw.games.note(t.room, { kind: 'out', seat: 'p2', reason: 'left' });
    w.cw.games.start(t.room);
    w.cw.games.end(t.room, { winners: ['p1'] });
    expect(store.outside).toEqual([]);
  });

  it('a throw inside the transaction undoes the write', async () => {
    class Bad extends MemoryStore {
      override updateGame(id: string, fn: (r: GameRow) => GameRow | null): GameRow | null {
        super.updateGame(id, fn);
        throw new Error('after the write');
      }
    }
    const store = new Bad();
    const w = await gworld({}, store);
    const t = w.table(2);
    const id = w.cw.games.start(t.room)!;
    expect(w.cw.games.note(t.room, { kind: 'disconnected', seat: 'p1' })).toBe(false);
    expect(w.row(id).events).toEqual([]);
  });
});

describe('inserts are counted: a refused start writes nothing', () => {
  it('too few people, bad arguments, a malformed id and moderation off never reach the store', async () => {
    const store = new Counting();
    const w = await gworld({}, store);
    w.cw.games.start(w.table(1).room);
    w.cw.games.start(w.table(2).room, { id: 'bad id' });
    w.cw.games.start(w.table(2).room, { bots: 'x' as never });
    expect(store.inserts).toBe(0);
    w.cw.games.start(w.table(2).room);
    expect(store.inserts).toBe(1);
  });
});
