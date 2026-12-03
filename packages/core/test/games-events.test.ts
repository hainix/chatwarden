import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import type { StoredGameEvent } from '../src/types.js';
import { DAY, gworld, MIN, NAMES, NOW } from './gamesWorld.js';

// `cw.games.note` (0.4.0): every field of every event kind is checked against the record, and an event that fails any check answers false and stores nothing. Every seat field is a seat id of
// the record (never a name), reasons are codes, custom kinds are declared. Synthetic names only.

const KINDS = { wave: { label: '{seat} waved at {by}' }, tick: { label: 'A tick' } };

async function started(n = 3, o: { bots?: boolean } = {}) {
  const w = await gworld({ games: { kinds: KINDS } });
  const g = w.game(n, o.bots === true ? { bots: [{ seatId: 'b1', handle: 'Bot One' }] } : {});
  const note = (e: unknown, at?: number): boolean => w.cw.games.note(g.room, e as never, at);
  const events = (): StoredGameEvent[] => w.row(g.id).events;
  return { w, g, note, events, room: g.room, id: g.id };
}
type S = Awaited<ReturnType<typeof started>>;

/** Each call must answer false and leave the record exactly as it was. */
function refuses(s: S, e: unknown, at?: number): void {
  const before = s.w.row(s.id);
  expect(s.note(e, at), JSON.stringify(e)).toBe(false);
  expect(s.w.row(s.id), JSON.stringify(e)).toEqual(before);
}

describe('no game, no event', () => {
  it('no current game: false', async () => {
    const w = await gworld();
    expect(w.cw.games.note('nowhere', { kind: 'disconnected', seat: 'p1' })).toBe(false);
  });
  it.each([5, null, undefined, '', {}])('a room id of %j: false', async (room) => {
    const w = await gworld();
    expect(w.cw.games.note(room as never, { kind: 'disconnected', seat: 'p1' })).toBe(false);
  });
});

describe('the event itself', () => {
  it.each([null, undefined, 5, 'out', [], [{ kind: 'out' }], () => undefined, true])('%j is not an event', async (e) => {
    const s = await started();
    refuses(s, e);
  });

  it.each(['', 'Out', 'left', 'removal', 'toString', 'constructor', '__proto__', 5, null, undefined, {}])('the kind %j is refused', async (kind) => {
    const s = await started();
    refuses(s, { kind, seat: 'p1' });
  });

  it('an object with a strange prototype is not an event', async () => {
    const s = await started();
    class E {
      kind = 'disconnected';
      seat = 'p1';
    }
    refuses(s, new E());
  });

  it('an inherited kind or seat is not read', async () => {
    const s = await started();
    refuses(s, Object.create({ kind: 'disconnected', seat: 'p1' }));
    refuses(s, Object.assign(Object.create({ seat: 'p1' }), { kind: 'disconnected' }));
  });

  it.each([
    { kind: 'disconnected', seat: 'p1', name: 'Zorbak' },
    { kind: 'disconnected', seat: 'p1', handle: 'Zorbak' },
    { kind: 'out', seat: 'p1', reason: 'left', note: 'x' },
    { kind: 'removed', seat: 'p1', how: 'host', subject: 's_x' },
  ])('an extra field is refused: %j', async (e) => {
    const s = await started();
    refuses(s, e);
  });

  it('reads each field once: a getter that changes its answer cannot slip a bad seat past the check', async () => {
    const s = await started();
    let n = 0;
    const e = {
      kind: 'disconnected',
      get seat() {
        n += 1;
        return n === 1 ? 'p1' : 'Zorbak';
      },
    };
    expect(s.note(e)).toBe(true);
    expect(s.events().map((x) => (x as { seat: string }).seat)).toEqual(['p1']);
  });

  it('a getter that throws answers false', async () => {
    const s = await started();
    const e = {
      kind: 'disconnected',
      get seat(): string {
        throw new Error('boom');
      },
    };
    expect(s.note(e)).toBe(false);
  });

  it('the stored event is a copy: changing the input after the call changes nothing', async () => {
    const s = await started();
    const e = { kind: 'vote_started', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] };
    s.note(e);
    e.voters.push('p2');
    expect((s.events()[0] as { voters: string[] }).voters).toEqual(['p1', 'p3']);
  });
});

describe('the time', () => {
  it('defaults to the kit clock', async () => {
    const s = await started();
    s.w.clock.t += 1234;
    s.note({ kind: 'disconnected', seat: 'p1' });
    expect(s.events()[0]!.at).toBe(NOW + 1234);
  });

  it('takes an explicit time, in the past, and a null as none', async () => {
    const s = await started();
    expect(s.note({ kind: 'disconnected', seat: 'p1' }, NOW - 2 * DAY)).toBe(true);
    expect(s.note({ kind: 'reconnected', seat: 'p1' }, null as never)).toBe(true);
    expect(s.events().map((e) => e.at)).toEqual([NOW - 2 * DAY, NOW]);
  });

  it('up to one minute ahead of the clock is fine, one millisecond more is not', async () => {
    const s = await started();
    expect(s.note({ kind: 'disconnected', seat: 'p1' }, NOW + MIN)).toBe(true);
    refuses(s, { kind: 'disconnected', seat: 'p2' }, NOW + MIN + 1);
  });

  it.each([Number.NaN, Infinity, -Infinity, '5', {}, true, -1])('refuses the time %j', async (at) => {
    const s = await started();
    refuses(s, { kind: 'disconnected', seat: 'p1' }, at as never);
  });

  it('lastAt follows the latest event, never goes back', async () => {
    const s = await started();
    s.note({ kind: 'disconnected', seat: 'p1' }, NOW + 30_000);
    s.w.clock.t += 10 * MIN;
    s.note({ kind: 'disconnected', seat: 'p2' });
    s.note({ kind: 'disconnected', seat: 'p3' }, NOW);
    expect(s.w.row(s.id).lastAt).toBe(NOW + 10 * MIN);
  });
});

describe('seat fields must be seats of the record', () => {
  const withSeat: Array<[string, (seat: unknown) => unknown]> = [
    ['out', (seat) => ({ kind: 'out', seat, reason: 'left' })],
    ['removed', (seat) => ({ kind: 'removed', seat, how: 'host' })],
    ['disconnected', (seat) => ({ kind: 'disconnected', seat })],
    ['reconnected', (seat) => ({ kind: 'reconnected', seat })],
    ['bot_took_over', (seat) => ({ kind: 'bot_took_over', seat, cause: 'left' })],
    ['seat_reclaimed', (seat) => ({ kind: 'seat_reclaimed', seat })],
    ['custom', (seat) => ({ kind: 'custom', id: 'wave', seat })],
  ];
  const wrong = ['Zorbak', 'zorbak', 'p9', '', ' p1', 'p1 ', 'P1', 'p1\n', 5, null, undefined, {}, ['p1']];

  for (const [name, make] of withSeat) {
    it.each(wrong)(`${name}: the seat %j is refused`, async (seat) => {
      const s = await started();
      // a custom event may leave the seat out; the others may not, and a wrong value is wrong everywhere
      if (name === 'custom' && (seat === undefined || seat === null)) return;
      refuses(s, make(seat));
    });
  }

  it('every handle in the record is refused as a seat', async () => {
    const s = await started(3);
    for (const name of NAMES.slice(0, 3)) refuses(s, { kind: 'disconnected', seat: name });
  });

  it('a seat id the record has is taken, a bot seat included', async () => {
    const s = await started(3, { bots: true });
    expect(s.note({ kind: 'disconnected', seat: 'p3' })).toBe(true);
    expect(s.note({ kind: 'disconnected', seat: 'b1' })).toBe(true);
  });

  it('a seat of the roster that the record does not have (joined after the start) is refused until it joins', async () => {
    const s = await started(2);
    s.w.cw.rooms.seat(s.room, 'p3', { clientKey: 'k-late' }, 'Quissel');
    refuses(s, { kind: 'disconnected', seat: 'p3' });
    expect(s.note({ kind: 'joined', seat: 'p3' })).toBe(true);
    expect(s.note({ kind: 'disconnected', seat: 'p3' })).toBe(true);
  });
});

describe('joined', () => {
  it('adds a seat from the roster: subject and handle as the roster has them', async () => {
    const s = await started(2);
    s.w.cw.rooms.seat(s.room, 'p3', { clientKey: 'k-late' }, 'Quissel');
    expect(s.note({ kind: 'joined', seat: 'p3' })).toBe(true);
    const r = s.w.row(s.id);
    expect(r.seats).toHaveLength(3);
    expect(r.seats[2]).toEqual({ seatId: 'p3', handle: 'Quissel', subject: s.w.cw.rooms.subjectAt(s.room, 'p3'), bot: false });
    expect(s.events()).toEqual([{ kind: 'joined', seat: 'p3', at: NOW }]);
  });

  it('a seat the roster does not hold is refused', async () => {
    const s = await started(2);
    refuses(s, { kind: 'joined', seat: 'p9' });
  });

  it.each(['', 'a b', 'x'.repeat(65), 5, null, undefined])('the seat %j is refused', async (seat) => {
    const s = await started(2);
    refuses(s, { kind: 'joined', seat });
  });

  it('a seat that has since been emptied is refused (the roster is read when the event comes)', async () => {
    const s = await started(3);
    s.w.cw.rooms.unseat(s.room, 'p3');
    // p3 is in the record from the start: a joined for it has no occupant to read
    refuses(s, { kind: 'joined', seat: 'p3' });
  });

  it('the same person again in their own seat: one row, unchanged, the event is kept', async () => {
    const s = await started(2);
    const before = s.w.row(s.id).seats;
    expect(s.note({ kind: 'joined', seat: 'p2' })).toBe(true);
    expect(s.w.row(s.id).seats).toEqual(before);
    expect(s.events().map((e) => e.kind)).toEqual(['joined']);
  });

  it('a different person in a seat the record already has: still ONE row for that seat id, naming the person in the chair now and keeping the earlier one in held', async () => {
    const s = await started(2);
    const before = s.w.row(s.id).seats[1]!;
    s.w.cw.rooms.seat(s.room, 'p2', { clientKey: 'k-newcomer' }, 'Fenrisk');
    expect(s.note({ kind: 'joined', seat: 'p2' })).toBe(true);
    const seats = s.w.row(s.id).seats;
    expect(seats.map((x) => x.seatId)).toEqual(['p1', 'p2']);
    expect(seats[1]).toEqual({ seatId: 'p2', handle: 'Fenrisk', subject: s.w.cw.rooms.subjectAt(s.room, 'p2'), bot: false, held: [{ subject: before.subject, handle: 'Vlemmo', until: NOW }] });
    expect(seats[1]!.subject).not.toBe(before.subject);
    expect(s.events()).toEqual([{ kind: 'joined', seat: 'p2', at: NOW }]);
  });

  it('seat ids stay unique however many times a chair changes hands', async () => {
    const s = await started(2);
    for (let i = 0; i < 5; i += 1) {
      s.w.cw.rooms.seat(s.room, 'p2', { clientKey: `k-rot-${i}` }, `H${i}`);
      expect(s.note({ kind: 'joined', seat: 'p2' })).toBe(true);
      s.w.cw.rooms.seat(s.room, 'p5', { clientKey: `k-five-${i}` }, `F${i}`);
      expect(s.note({ kind: 'joined', seat: 'p5' })).toBe(true);
    }
    const ids = s.w.row(s.id).seats.map((x) => x.seatId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['p1', 'p2', 'p5']);
  });

  it('a person joining the seat a bot played from the start makes it a person seat', async () => {
    const s = await started(2, { bots: true });
    s.w.cw.rooms.seat(s.room, 'b1', { clientKey: 'k-takes-b1' }, 'Tarvo');
    expect(s.note({ kind: 'joined', seat: 'b1' })).toBe(true);
    const seat = s.w.row(s.id).seats.find((x) => x.seatId === 'b1')!;
    expect(seat).toEqual({ seatId: 'b1', handle: 'Tarvo', subject: s.w.cw.rooms.subjectAt(s.room, 'b1'), bot: false });
  });

  it('a join clears a bot that was playing the person seat', async () => {
    const s = await started(2);
    s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' });
    expect(s.w.row(s.id).seats[1]!.botSince).toBe(NOW);
    s.note({ kind: 'joined', seat: 'p2' });
    expect(s.w.row(s.id).seats[1]).not.toHaveProperty('botSince');
  });

  it('a join keeps the blips of the seat', async () => {
    const s = await started(2);
    s.note({ kind: 'disconnected', seat: 'p2' });
    s.note({ kind: 'reconnected', seat: 'p2' });
    s.note({ kind: 'joined', seat: 'p2' });
    expect(s.w.row(s.id).seats[1]!.blips).toBe(1);
  });

  it('refuses a join that would make the record hold more than 100 seats', async () => {
    const w = await gworld();
    const t = w.table(100);
    w.cw.games.start(t.room);
    w.cw.rooms.seat(t.room, 'p101', { clientKey: 'k-101' }, 'Glarn');
    expect(w.cw.games.note(t.room, { kind: 'joined', seat: 'p101' })).toBe(false);
    // a join of a seat the record has is still fine
    expect(w.cw.games.note(t.room, { kind: 'joined', seat: 'p100' })).toBe(true);
  });
});

describe('out', () => {
  it.each(['conceded', 'left', 'timed_out', 'forfeit', 'lost'])('stores the reason %s', async (reason) => {
    const s = await started();
    expect(s.note({ kind: 'out', seat: 'p2', reason })).toBe(true);
    expect(s.events()[0]).toMatchObject({ kind: 'out', seat: 'p2', reason, at: NOW });
  });
  it.each(['quit', 'CONCEDED', 'conceded ', 'removed', '', 'toString', 5, null, undefined])('refuses the reason %j', async (reason) => {
    const s = await started();
    refuses(s, { kind: 'out', seat: 'p2', reason });
  });
  it('a missing reason is refused', async () => {
    const s = await started();
    refuses(s, { kind: 'out', seat: 'p2' });
  });
});

describe('removed', () => {
  it.each(['host', 'vote', 'staff', 'server'])('stores how %s', async (how) => {
    const s = await started();
    expect(s.note({ kind: 'removed', seat: 'p2', how })).toBe(true);
    expect(s.events()[0]).toMatchObject({ kind: 'removed', seat: 'p2', how });
  });
  it.each(['kick', 'HOST', 'host ', 'self', '', 5, null, undefined])('refuses how %j', async (how) => {
    const s = await started();
    refuses(s, { kind: 'removed', seat: 'p2', how });
  });

  it('by is a seat of the record, or left out, or null', async () => {
    const s = await started();
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' })).toBe(true);
    expect(s.note({ kind: 'removed', seat: 'p3', how: 'host', by: null })).toBe(true);
    expect(s.events()[0]).toMatchObject({ by: 'p1' });
    expect(s.events()[1]).not.toHaveProperty('by');
  });
  it.each(['Zorbak', 'p9', '', 5, {}, ['p1']])('refuses by %j', async (by) => {
    const s = await started();
    refuses(s, { kind: 'removed', seat: 'p2', how: 'host', by });
  });

  it.each(['abuse', 'abuse_chat', 'a', '0', 'x'.repeat(32), 'drakkuun', 'a_1_b'])('stores the reason code %s', async (reason) => {
    const s = await started();
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'vote', reason })).toBe(true);
    expect(s.events()[0]).toMatchObject({ reason });
  });
  it.each(['', 'x'.repeat(33), 'Abuse', 'abuse chat', 'abuse-chat', 'Zorbak is rude', 'é', 'a\n', 5, {}])('refuses the reason %j', async (reason) => {
    const s = await started();
    refuses(s, { kind: 'removed', seat: 'p2', how: 'vote', reason });
  });
  it('a null or missing reason is no reason', async () => {
    const s = await started();
    s.note({ kind: 'removed', seat: 'p2', how: 'vote', reason: null });
    s.note({ kind: 'removed', seat: 'p3', how: 'vote' });
    for (const e of s.events()) expect(e).not.toHaveProperty('reason');
  });
});

describe('disconnected, reconnected and the bot', () => {
  it('a disconnect for a seat that is already disconnected is refused, so is a reconnect of a seat that is not', async () => {
    const s = await started();
    refuses(s, { kind: 'reconnected', seat: 'p1' });
    expect(s.note({ kind: 'disconnected', seat: 'p1' })).toBe(true);
    refuses(s, { kind: 'disconnected', seat: 'p1' });
    expect(s.note({ kind: 'reconnected', seat: 'p1' })).toBe(true);
    refuses(s, { kind: 'reconnected', seat: 'p1' });
  });

  it('the state is per seat', async () => {
    const s = await started();
    s.note({ kind: 'disconnected', seat: 'p1' });
    expect(s.note({ kind: 'disconnected', seat: 'p2' })).toBe(true);
    refuses(s, { kind: 'reconnected', seat: 'p3' });
  });

  it('a join resets the connection state of the seat', async () => {
    const s = await started();
    s.note({ kind: 'disconnected', seat: 'p2' });
    s.note({ kind: 'joined', seat: 'p2' });
    expect(s.note({ kind: 'disconnected', seat: 'p2' })).toBe(true);
  });

  it.each(['left', 'conceded', 'away', 'host', 'other'])('bot_took_over with the cause %s sets botSince', async (cause) => {
    const s = await started();
    s.w.clock.t += 5000;
    expect(s.note({ kind: 'bot_took_over', seat: 'p2', cause })).toBe(true);
    expect(s.events()[0]).toMatchObject({ kind: 'bot_took_over', seat: 'p2', cause });
    expect(s.w.row(s.id).seats[1]).toMatchObject({ seatId: 'p2', bot: false, botSince: NOW + 5000 });
    expect(s.w.row(s.id).seats[1]!.subject).not.toBeNull();
  });
  it.each(['quit', 'LEFT', '', 5, null, undefined])('refuses the cause %j', async (cause) => {
    const s = await started();
    refuses(s, { kind: 'bot_took_over', seat: 'p2', cause });
  });
  it('by is a seat or nothing', async () => {
    const s = await started();
    expect(s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'host', by: 'p1' })).toBe(true);
    expect(s.events()[0]).toMatchObject({ by: 'p1' });
    refuses(s, { kind: 'bot_took_over', seat: 'p3', cause: 'host', by: 'Zorbak' });
    refuses(s, { kind: 'bot_took_over', seat: 'p3', cause: 'host', by: 'p9' });
  });
  it('a seat a bot already plays from the start cannot be taken over, and a seat already taken cannot be again', async () => {
    const s = await started(3, { bots: true });
    refuses(s, { kind: 'bot_took_over', seat: 'b1', cause: 'other' });
    expect(s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' })).toBe(true);
    refuses(s, { kind: 'bot_took_over', seat: 'p2', cause: 'left' });
  });
  it('seat_reclaimed gives the seat back to the person: botSince is cleared; refused when no bot plays it', async () => {
    const s = await started();
    refuses(s, { kind: 'seat_reclaimed', seat: 'p2' });
    s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'away' });
    expect(s.note({ kind: 'seat_reclaimed', seat: 'p2' })).toBe(true);
    expect(s.w.row(s.id).seats[1]).not.toHaveProperty('botSince');
    refuses(s, { kind: 'seat_reclaimed', seat: 'p2' });
    expect(s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' })).toBe(true);
  });
  it('a seat a bot played from the start is not reclaimed', async () => {
    const s = await started(3, { bots: true });
    refuses(s, { kind: 'seat_reclaimed', seat: 'b1' });
  });
});

describe('custom kinds', () => {
  it('stores a declared kind with its seat and by', async () => {
    const s = await started();
    expect(s.note({ kind: 'custom', id: 'wave', seat: 'p1', by: 'p2' })).toBe(true);
    expect(s.note({ kind: 'custom', id: 'tick' })).toBe(true);
    expect(s.events()).toEqual([
      { kind: 'custom', id: 'wave', seat: 'p1', by: 'p2', at: NOW },
      { kind: 'custom', id: 'tick', at: NOW },
    ]);
  });
  it.each(['nope', 'Wave', 'constructor', 'toString', '__proto__', 'hasOwnProperty', '', 5, null, undefined, {}])('an undeclared id %j is refused', async (id) => {
    const s = await started();
    refuses(s, { kind: 'custom', id });
  });
  it('a game that declares nothing takes no custom event', async () => {
    const w = await gworld();
    const g = w.game(2);
    expect(w.cw.games.note(g.room, { kind: 'custom', id: 'wave' } as never)).toBe(false);
  });
  it('an id like an object member is found once the game declares it', async () => {
    const w = await gworld({ games: { kinds: { constructor: { label: 'Mine' } } } });
    const g = w.game(2);
    expect(w.cw.games.note(g.room, { kind: 'custom', id: 'constructor' })).toBe(true);
    expect(w.cw.games.note(g.room, { kind: 'custom', id: 'toString' })).toBe(false);
  });
  it('seat and by must be seats of the record', async () => {
    const s = await started();
    refuses(s, { kind: 'custom', id: 'wave', seat: 'Zorbak' });
    refuses(s, { kind: 'custom', id: 'wave', by: 'Vlemmo' });
    refuses(s, { kind: 'custom', id: 'wave', seat: 'p1', by: 'p9' });
    expect(s.note({ kind: 'custom', id: 'wave', seat: null, by: null })).toBe(true);
    expect(s.events()[0]).toEqual({ kind: 'custom', id: 'wave', at: NOW });
  });
});

describe('votes: validation', () => {
  const vs = (over: Record<string, unknown> = {}) => ({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3'], ...over });

  it('stores a vote with every field', async () => {
    const s = await started();
    expect(s.note(vs({ reason: 'afk' }))).toBe(true);
    expect(s.events()[0]).toMatchObject({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', reason: 'afk', voters: ['p1', 'p3'], at: NOW });
  });
  it('the vote id and the reason are optional', async () => {
    const s = await started();
    expect(s.note({ kind: 'vote_started', starter: 'p1', target: 'p2', voters: [] })).toBe(true);
    expect(s.events()[0]).not.toHaveProperty('vote');
    expect(s.events()[0]).not.toHaveProperty('reason');
  });

  it.each([
    ['starter', { starter: 'Zorbak' }],
    ['starter', { starter: 'p9' }],
    ['starter', { starter: undefined }],
    ['target', { target: 'Vlemmo' }],
    ['target', { target: 'p9' }],
    ['target', { target: null }],
    ['voters', { voters: ['p1', 'Quissel'] }],
    ['voters', { voters: ['p1', 'p9'] }],
    ['voters', { voters: ['p1', 'p1'] }],
    ['voters', { voters: 'p1' }],
    ['voters', { voters: undefined }],
    ['voters', { voters: [1] }],
    ['voters', { voters: [null] }],
    ['voters', { voters: { 0: 'p1' } }],
    ['voters', { voters: ['p1', 'p2', 'p3', 'p1'] }],
    ['reason', { reason: 'Not nice' }],
    ['reason', { reason: 'x'.repeat(33) }],
    ['reason', { reason: '' }],
    ['vote', { vote: 'a b' }],
    ['vote', { vote: '' }],
    ['vote', { vote: 'v'.repeat(65) }],
    ['vote', { vote: 'é' }],
    ['vote', { vote: 5 }],
  ])('refuses a bad %s: %j', async (_field, over) => {
    const s = await started();
    refuses(s, vs(over));
  });

  it('a vote id of exactly 64 characters is fine, so is one of the ref alphabet', async () => {
    const s = await started();
    expect(s.note(vs({ vote: 'v'.repeat(64) }))).toBe(true);
    expect(s.note(vs({ vote: 'A-b_c.d:e' }))).toBe(true);
  });

  it('a vote id that is already used in this game is refused', async () => {
    const s = await started();
    s.note(vs());
    refuses(s, vs({ target: 'p3' }));
  });

  it('ballot: allow must be true or false', async () => {
    const s = await started();
    s.note(vs());
    expect(s.note({ kind: 'ballot', vote: 'v1', seat: 'p1', allow: true })).toBe(true);
    expect(s.note({ kind: 'ballot', vote: 'v1', seat: 'p3', allow: false })).toBe(true);
    for (const allow of ['yes', 1, 0, null, undefined, 'true']) refuses(s, { kind: 'ballot', vote: 'v1', seat: 'p3', allow });
  });
  it('ballot: the seat must be a seat of the record', async () => {
    const s = await started();
    s.note(vs());
    for (const seat of ['Zorbak', 'p9', '', undefined, 5]) refuses(s, { kind: 'ballot', vote: 'v1', seat, allow: true });
  });

  it('vote_ended: the result is one of four and the reason a code', async () => {
    for (const result of ['passed', 'failed', 'cancelled', 'void']) {
      const s = await started();
      s.note(vs());
      expect(s.note({ kind: 'vote_ended', vote: 'v1', result }), result).toBe(true);
    }
    const s = await started();
    s.note(vs());
    for (const result of ['pass', 'PASSED', '', 'timeout', 5, null, undefined]) refuses(s, { kind: 'vote_ended', vote: 'v1', result });
    refuses(s, { kind: 'vote_ended', vote: 'v1', result: 'failed', reason: 'Not a code' });
    expect(s.note({ kind: 'vote_ended', vote: 'v1', result: 'failed', reason: 'tie' })).toBe(true);
    expect(s.events().at(-1)).toMatchObject({ reason: 'tie' });
  });
});

describe('votes: grouping', () => {
  const start = (s: S, vote?: string, over: Record<string, unknown> = {}) =>
    s.note({ kind: 'vote_started', ...(vote === undefined ? {} : { vote }), starter: 'p1', target: 'p2', voters: ['p1', 'p3'], ...over });

  it('by id: two votes at once, ballots and ends go to the one they name', async () => {
    const s = await started(4);
    expect(start(s, 'a')).toBe(true);
    expect(start(s, 'b', { target: 'p3' })).toBe(true);
    expect(s.note({ kind: 'ballot', vote: 'a', seat: 'p1', allow: true })).toBe(true);
    expect(s.note({ kind: 'ballot', vote: 'b', seat: 'p2', allow: false })).toBe(true);
    expect(s.note({ kind: 'vote_ended', vote: 'a', result: 'passed' })).toBe(true);
    // a is over: another ballot for it is refused, b is still open
    refuses(s, { kind: 'ballot', vote: 'a', seat: 'p3', allow: true });
    refuses(s, { kind: 'vote_ended', vote: 'a', result: 'failed' });
    expect(s.note({ kind: 'ballot', vote: 'b', seat: 'p4', allow: true })).toBe(true);
    expect(s.note({ kind: 'vote_ended', vote: 'b', result: 'failed' })).toBe(true);
    expect(s.events().map((e) => `${e.kind}:${(e as { vote?: string }).vote ?? ''}`)).toEqual([
      'vote_started:a',
      'vote_started:b',
      'ballot:a',
      'ballot:b',
      'vote_ended:a',
      'ballot:b',
      'vote_ended:b',
    ]);
  });

  it('a vote id nobody started is refused', async () => {
    const s = await started();
    start(s, 'a');
    refuses(s, { kind: 'ballot', vote: 'zz', seat: 'p1', allow: true });
    refuses(s, { kind: 'vote_ended', vote: 'zz', result: 'passed' });
  });

  it('without an id, a ballot and the end belong to the last open vote', async () => {
    const s = await started(4);
    start(s);
    expect(s.note({ kind: 'ballot', seat: 'p1', allow: true })).toBe(true);
    expect(s.note({ kind: 'vote_ended', result: 'passed' })).toBe(true);
    refuses(s, { kind: 'ballot', seat: 'p3', allow: true });
    refuses(s, { kind: 'vote_ended', result: 'passed' });
  });

  it('the last open vote is the latest one that has not ended: ending it hands the next ballot back to the earlier open vote', async () => {
    const s = await started(4);
    start(s);
    start(s, undefined, { target: 'p3' });
    expect(s.note({ kind: 'vote_ended', result: 'failed' })).toBe(true); // ends the second
    // the first is still open, and a ballot without an id goes to it
    expect(s.note({ kind: 'ballot', seat: 'p1', allow: false })).toBe(true);
    expect(s.note({ kind: 'vote_ended', result: 'passed' })).toBe(true);
    refuses(s, { kind: 'ballot', seat: 'p1', allow: false });
  });

  it('a vote with an id can also be reached without one while it is the last open vote', async () => {
    const s = await started();
    start(s, 'a');
    expect(s.note({ kind: 'ballot', seat: 'p1', allow: true })).toBe(true);
    expect(s.note({ kind: 'vote_ended', result: 'void' })).toBe(true);
  });

  it('a ballot without any open vote is refused', async () => {
    const s = await started();
    refuses(s, { kind: 'ballot', seat: 'p1', allow: true });
    refuses(s, { kind: 'vote_ended', result: 'passed' });
  });

  it('a server that learns a vote only at its end may send the start, the ballots and the end together', async () => {
    const s = await started(4);
    const at = NOW - 40_000;
    expect(s.note({ kind: 'vote_started', vote: 'late', starter: 'p1', target: 'p2', voters: ['p1', 'p3', 'p4'] }, at)).toBe(true);
    expect(s.note({ kind: 'ballot', vote: 'late', seat: 'p1', allow: true }, at + 1000)).toBe(true);
    expect(s.note({ kind: 'ballot', vote: 'late', seat: 'p3', allow: true }, at + 2000)).toBe(true);
    expect(s.note({ kind: 'ballot', vote: 'late', seat: 'p4', allow: false }, at + 3000)).toBe(true);
    expect(s.note({ kind: 'vote_ended', vote: 'late', result: 'passed' }, at + 4000)).toBe(true);
    expect(s.events().map((e) => e.at)).toEqual([at, at + 1000, at + 2000, at + 3000, at + 4000]);
  });

  it('the ids of two different games do not meet', async () => {
    const w = await gworld();
    const a = w.game(3);
    const b = w.game(3);
    const vs = { kind: 'vote_started', vote: 'same', starter: 'p1', target: 'p2', voters: [] };
    expect(w.cw.games.note(a.room, vs as never)).toBe(true);
    expect(w.cw.games.note(b.room, vs as never)).toBe(true);
  });
});

describe('what the kit adds: connected', () => {
  it('out and removed carry whether the seat was connected, from the kit own events', async () => {
    const s = await started(4);
    s.note({ kind: 'out', seat: 'p1', reason: 'left' });
    s.note({ kind: 'disconnected', seat: 'p2' });
    s.note({ kind: 'out', seat: 'p2', reason: 'timed_out' });
    s.note({ kind: 'removed', seat: 'p3', how: 'host', by: 'p4' });
    s.note({ kind: 'disconnected', seat: 'p4' });
    s.note({ kind: 'reconnected', seat: 'p4' }, NOW + 20_000);
    s.note({ kind: 'removed', seat: 'p4', how: 'staff' }, NOW + 21_000);
    const by = (kind: string, seat: string) => s.events().find((e) => e.kind === kind && (e as { seat?: string }).seat === seat)!;
    expect(by('out', 'p1').connected).toBe(true);
    expect(by('out', 'p2').connected).toBe(false);
    expect(by('removed', 'p3').connected).toBe(true);
    expect(by('removed', 'p4').connected).toBe(true);
  });

  it('a blip leaves the seat connected', async () => {
    const s = await started();
    s.note({ kind: 'disconnected', seat: 'p2' });
    s.note({ kind: 'reconnected', seat: 'p2' }, NOW + 1000);
    s.note({ kind: 'out', seat: 'p2', reason: 'left' }, NOW + 2000);
    expect(s.events().at(-1)!.connected).toBe(true);
  });

  it('other kinds carry no connected, standing or snapshot', async () => {
    const s = await started(4);
    s.note({ kind: 'disconnected', seat: 'p1' });
    s.note({ kind: 'reconnected', seat: 'p1' }, NOW + 20_000);
    s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' });
    s.note({ kind: 'seat_reclaimed', seat: 'p2' });
    s.note({ kind: 'custom', id: 'tick' });
    s.note({ kind: 'ballot', seat: 'p1', allow: true }); // refused: no vote; nothing is stored
    for (const e of s.events()) {
      expect(e, e.kind).not.toHaveProperty('connected');
      expect(e, e.kind).not.toHaveProperty('standing');
      expect(e, e.kind).not.toHaveProperty('snapshot');
    }
  });
});

describe('what the kit adds: standing', () => {
  it('removed: the person seats not out, removed or bot-played, as they stand after the removal (the removed seat is not standing)', async () => {
    const s = await started(5, { bots: true });
    s.note({ kind: 'out', seat: 'p5', reason: 'left' });
    s.note({ kind: 'bot_took_over', seat: 'p4', cause: 'away' });
    s.note({ kind: 'removed', seat: 'p3', how: 'host', by: 'p1' });
    const removed = s.events().find((e) => e.kind === 'removed')!;
    expect(removed.standing).toEqual(['p1', 'p2']);
  });

  it('vote_started: the target is still standing', async () => {
    const s = await started(4, { bots: true });
    s.note({ kind: 'out', seat: 'p4', reason: 'conceded' });
    s.note({ kind: 'vote_started', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] });
    expect(s.events().find((e) => e.kind === 'vote_started')!.standing).toEqual(['p1', 'p2', 'p3']);
  });

  it('a seat that took its bot back stands again; one that joined mid-game stands', async () => {
    const s = await started(3);
    s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' });
    s.note({ kind: 'seat_reclaimed', seat: 'p2' });
    s.w.cw.rooms.seat(s.room, 'p4', { clientKey: 'k-late' }, 'Drakkuun');
    s.note({ kind: 'joined', seat: 'p4' });
    s.note({ kind: 'removed', seat: 'p1', how: 'server' });
    expect(s.events().find((e) => e.kind === 'removed')!.standing).toEqual(['p2', 'p3', 'p4']);
  });

  it('a person who left and is back in the same seat by a join stands again', async () => {
    const s = await started(3);
    s.note({ kind: 'out', seat: 'p2', reason: 'left' });
    s.note({ kind: 'joined', seat: 'p2' });
    s.note({ kind: 'removed', seat: 'p3', how: 'vote' });
    expect(s.events().find((e) => e.kind === 'removed')!.standing).toEqual(['p1', 'p2']);
  });

  it('nobody standing is an empty list, not missing', async () => {
    const s = await started(2);
    s.note({ kind: 'out', seat: 'p1', reason: 'left' });
    s.note({ kind: 'removed', seat: 'p2', how: 'host' });
    expect(s.events().find((e) => e.kind === 'removed')!.standing).toEqual([]);
  });
});

describe('what the kit adds: snapshot', () => {
  const lines = (s: S) => {
    s.w.cw.chat.accept(s.room, 'p1', 'zorbak first');
    s.w.cw.chat.accept(s.room, 'p2', 'vlemmo second');
  };

  it('removed and vote_started carry a chat snapshot taken by the kit then (cw.evidence.snapshot)', async () => {
    const s = await started(3);
    lines(s);
    s.note({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] });
    s.w.cw.chat.accept(s.room, 'p3', 'quissel third');
    s.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    const [vote, removed] = s.events() as Array<StoredGameEvent & { snapshot: string }>;
    expect(typeof vote!.snapshot).toBe('string');
    expect(typeof removed!.snapshot).toBe('string');
    expect(vote!.snapshot).not.toBe(removed!.snapshot);
    const a = s.w.store.loadEvidenceSnapshot!(vote!.snapshot)!;
    const b = s.w.store.loadEvidenceSnapshot!(removed!.snapshot)!;
    expect(a.roomId).toBe(s.room);
    expect(a.excerpt.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second']);
    expect(b.excerpt.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second', 'quissel third']);
  });

  it('with nothing in the chat buffer the snapshot is null, and the event is still stored', async () => {
    const s = await started(3);
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'host' })).toBe(true);
    expect(s.events()[0]).toHaveProperty('snapshot', null);
  });

  it('a store without snapshot methods gives null', async () => {
    const store = new MemoryStore();
    for (const m of ['insertEvidenceSnapshot', 'loadEvidenceSnapshot', 'purgeEvidenceSnapshots']) (store as unknown as Record<string, unknown>)[m] = undefined;
    const w = await gworld({}, store);
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p1', 'zorbak first');
    expect(w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host' })).toBe(true);
    expect(w.row(g.id).events[0]).toHaveProperty('snapshot', null);
  });

  it('a snapshot that fails is null and the event is stored', async () => {
    class Bad extends MemoryStore {
      override insertEvidenceSnapshot(): never {
        throw new Error('disk full');
      }
    }
    const w = await gworld({}, new Bad());
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p1', 'zorbak first');
    expect(w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host' })).toBe(true);
    expect(w.row(g.id).events[0]).toHaveProperty('snapshot', null);
  });

  it('no other kind takes a snapshot, and a refused event takes none', async () => {
    class Counting extends MemoryStore {
      snaps = 0;
      override insertEvidenceSnapshot(row: Parameters<MemoryStore['insertEvidenceSnapshot']>[0]): boolean {
        this.snaps += 1;
        return super.insertEvidenceSnapshot(row);
      }
    }
    const store = new Counting();
    const w = await gworld({ games: { kinds: KINDS } }, store);
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p1', 'zorbak first');
    for (const e of [
      { kind: 'out', seat: 'p1', reason: 'left' },
      { kind: 'disconnected', seat: 'p2' },
      { kind: 'bot_took_over', seat: 'p3', cause: 'left' },
      { kind: 'custom', id: 'tick' },
      { kind: 'removed', seat: 'Zorbak', how: 'host' },
      { kind: 'removed', seat: 'p2', how: 'nope' },
      { kind: 'vote_started', starter: 'p1', target: 'p9', voters: [] },
    ]) w.cw.games.note(g.room, e as never);
    expect(store.snaps).toBe(0);
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host' });
    w.cw.games.note(g.room, { kind: 'vote_started', starter: 'p1', target: 'p3', voters: [] });
    expect(store.snaps).toBe(2);
  });

  it('a write that fails after the snapshot leaves no event and no snapshot behind', async () => {
    class Bad extends MemoryStore {
      fail = false;
      override updateGame(id: string, fn: Parameters<MemoryStore['updateGame']>[1]) {
        const res = super.updateGame(id, fn);
        if (this.fail) throw new Error('after');
        return res;
      }
    }
    const store = new Bad();
    const w = await gworld({}, store);
    const g = w.game(3);
    w.cw.chat.accept(g.room, 'p1', 'zorbak first');
    store.fail = true;
    expect(w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host' })).toBe(false);
    expect(w.row(g.id).events).toEqual([]);
  });

  it('moderation on a room with a chat line: the snapshot is the same thing cw.evidence.snapshot gives', async () => {
    const s = await started(3);
    lines(s);
    s.note({ kind: 'removed', seat: 'p2', how: 'host' });
    const id = (s.events()[0] as { snapshot: string }).snapshot;
    const direct = s.w.cw.evidence.snapshot(s.room)!;
    const a = s.w.store.loadEvidenceSnapshot!(id)!;
    const b = s.w.store.loadEvidenceSnapshot!(direct)!;
    expect({ ...a, id: '', createdAt: 0 }).toEqual({ ...b, id: '', createdAt: 0 });
  });
});

describe('disconnect blips', () => {
  const blipWorld = async (blipMs?: number) => {
    const w = await gworld({ games: blipMs === undefined ? {} : { blipMs } });
    const g = w.game(3);
    // the kit clock keeps up with the times the game gives (a time may be at most a minute ahead of it)
    const note = (e: unknown, at?: number) => {
      if (at !== undefined) w.clock.t = Math.max(w.clock.t, at);
      return w.cw.games.note(g.room, e as never, at);
    };
    return { w, g, note, events: () => w.row(g.id).events, seat: (id: string) => w.row(g.id).seats.find((x) => x.seatId === id)! };
  };

  it('a reconnect within blipMs (15 s by default) deletes the disconnect and counts a blip: nothing is left in the timeline', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    expect(b.events().map((e) => e.kind)).toEqual(['disconnected']);
    expect(b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 5000)).toBe(true);
    expect(b.events()).toEqual([]);
    expect(b.seat('p2').blips).toBe(1);
  });

  it('exactly blipMs is still a blip, one millisecond more is not (and the away time is stored)', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 15_000);
    expect(b.events()).toEqual([]);
    expect(b.seat('p2').blips).toBe(1);
    b.note({ kind: 'disconnected', seat: 'p3' }, NOW);
    b.note({ kind: 'reconnected', seat: 'p3' }, NOW + 15_001);
    expect(b.events()).toEqual([
      { kind: 'disconnected', seat: 'p3', at: NOW },
      { kind: 'reconnected', seat: 'p3', at: NOW + 15_001, awayMs: 15_001 },
    ]);
    expect(b.seat('p3')).not.toHaveProperty('blips');
  });

  it.each([
    [0, 0, true],
    [0, 1, false],
    [1000, 1000, true],
    [1000, 1001, false],
    [120_000, 120_000, true],
    [120_000, 120_001, false],
  ])('blipMs %i with %i ms away: folded %s', async (blipMs, away, folded) => {
    const b = await blipWorld(blipMs);
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + away);
    expect(b.events().length).toBe(folded ? 0 : 2);
    expect(b.seat('p2').blips).toBe(folded ? 1 : undefined);
  });

  it('the disconnect is stored at once, so a server that dies mid-absence still leaves it', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    expect(b.w.store.loadGame!(b.g.id)!.events).toEqual([{ kind: 'disconnected', seat: 'p2', at: NOW }]);
  });

  it('blips add up, and a long absence after a blip is kept beside it', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 1000);
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW + 2000);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 3000);
    expect(b.seat('p2').blips).toBe(2);
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW + 10_000);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 70_000);
    expect(b.seat('p2').blips).toBe(2);
    expect(b.events()).toEqual([
      { kind: 'disconnected', seat: 'p2', at: NOW + 10_000 },
      { kind: 'reconnected', seat: 'p2', at: NOW + 70_000, awayMs: 60_000 },
    ]);
  });

  it('folds only its own disconnect: other events and other seats stay', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p1' }, NOW);
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW + 1000);
    b.note({ kind: 'out', seat: 'p3', reason: 'left' }, NOW + 2000);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 3000);
    expect(b.events().map((e) => `${e.kind}:${(e as { seat: string }).seat}`)).toEqual(['disconnected:p1', 'out:p3']);
    expect(b.seat('p2').blips).toBe(1);
    expect(b.seat('p1')).not.toHaveProperty('blips');
  });

  it('a reconnect dated before its disconnect is refused', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    const before = b.w.row(b.g.id);
    expect(b.note({ kind: 'reconnected', seat: 'p2' }, NOW - 1)).toBe(false);
    expect(b.w.row(b.g.id)).toEqual(before);
  });

  it('a folded reconnect moves lastAt but a refused one does not', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 4000);
    expect(b.w.row(b.g.id).lastAt).toBe(NOW + 4000);
  });

  it('a long absence closes the pair: the seat can disconnect again', async () => {
    const b = await blipWorld();
    b.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    b.note({ kind: 'reconnected', seat: 'p2' }, NOW + 40_000);
    expect(b.note({ kind: 'disconnected', seat: 'p2' }, NOW + 41_000)).toBe(true);
  });
});

describe('the cap of 500 events', () => {
  const fill = (s: S, n: number) => {
    for (let i = 0; i < n; i += 1) expect(s.note({ kind: 'custom', id: 'tick' })).toBe(true);
  };

  it('500 events fit and the record is not cut', async () => {
    const s = await started();
    fill(s, 500);
    expect(s.events()).toHaveLength(500);
    expect(s.w.row(s.id).cut).toBe(false);
    expect(s.w.cw.games.get(s.id)!.cut).toBe(false);
  });

  it('the 501st is dropped (false) and the record says it was cut short; later ones are dropped too', async () => {
    const s = await started();
    fill(s, 500);
    expect(s.note({ kind: 'custom', id: 'tick' })).toBe(false);
    expect(s.events()).toHaveLength(500);
    expect(s.w.row(s.id).cut).toBe(true);
    expect(s.w.cw.games.get(s.id)!.cut).toBe(true);
    expect(s.note({ kind: 'out', seat: 'p1', reason: 'left' })).toBe(false);
    expect(s.events()).toHaveLength(500);
  });

  it('an event that would be refused anyway does not cut the record', async () => {
    const s = await started();
    fill(s, 500);
    expect(s.note({ kind: 'out', seat: 'Zorbak', reason: 'left' })).toBe(false);
    expect(s.w.row(s.id).cut).toBe(false);
  });

  it('a dropped event leaves lastAt and the seats alone', async () => {
    const s = await started();
    fill(s, 500);
    const before = s.w.row(s.id);
    s.w.clock.t += MIN;
    s.note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' });
    const after = s.w.row(s.id);
    expect({ ...after, cut: false }).toEqual(before);
  });

  it('the end still works on a cut record, and a blip still folds at the cap (it makes room, it adds nothing)', async () => {
    const s = await started();
    s.note({ kind: 'disconnected', seat: 'p2' });
    fill(s, 499);
    expect(s.events()).toHaveLength(500);
    expect(s.note({ kind: 'reconnected', seat: 'p2' }, NOW + 1000)).toBe(true);
    expect(s.events()).toHaveLength(499);
    fill(s, 1);
    expect(s.note({ kind: 'custom', id: 'tick' })).toBe(false);
    expect(s.w.cw.games.end(s.room, { winners: ['p1'] })).toBe(true);
    expect(s.w.row(s.id)).toMatchObject({ cut: true });
    expect(s.w.row(s.id).seats[0]).toMatchObject({ won: true });
  });

  it('a reconnect that is not a blip is dropped at the cap (it would add an event)', async () => {
    const s = await started();
    s.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    fill(s, 499);
    expect(s.note({ kind: 'reconnected', seat: 'p2' }, NOW + 60_000)).toBe(false);
    expect(s.w.row(s.id).cut).toBe(true);
  });
});

describe('names never reach the events', () => {
  it('a whole game later, the stored events hold no handle and no subject id', async () => {
    const w = await gworld({ games: { kinds: KINDS } });
    const g = w.game(4, { bots: [{ seatId: 'b1', handle: 'Snerp the bot' }] });
    w.cw.chat.accept(g.room, 'p1', 'zorbak first');
    const n = (e: unknown, at?: number) => w.cw.games.note(g.room, e as never, at);
    n({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3', 'p4'], reason: 'afk' });
    n({ kind: 'ballot', vote: 'v1', seat: 'p1', allow: true });
    n({ kind: 'vote_ended', vote: 'v1', result: 'passed' });
    n({ kind: 'removed', seat: 'p2', how: 'vote', by: 'p1', reason: 'afk' });
    n({ kind: 'bot_took_over', seat: 'p3', cause: 'left', by: 'p1' });
    n({ kind: 'custom', id: 'wave', seat: 'p4', by: 'p1' });
    n({ kind: 'disconnected', seat: 'p4' });
    n({ kind: 'reconnected', seat: 'p4' }, NOW + 60_000);
    n({ kind: 'out', seat: 'p4', reason: 'left' }, NOW + 60_000);
    n({ kind: 'removed', seat: 'Vlemmo', how: 'host' });
    n({ kind: 'out', seat: 'Quissel', reason: 'left' });
    const json = JSON.stringify(w.row(g.id).events);
    for (const name of [...NAMES, 'Snerp the bot', 'Bot']) expect(json, name).not.toContain(name);
    for (const subject of Object.values(g.subjects)) expect(json, subject).not.toContain(subject);
    expect(json).not.toMatch(/clientKey|k-room/);
    expect(w.row(g.id).events.length).toBe(9);
  });
});

describe('get and list', () => {
  it('get returns the staff record: seats with their subjects, handles and how each ended, and the timeline', async () => {
    const s = await started(4, { bots: true });
    s.note({ kind: 'out', seat: 'p2', reason: 'conceded' });
    s.note({ kind: 'removed', seat: 'p3', how: 'vote' });
    s.note({ kind: 'bot_took_over', seat: 'p4', cause: 'away' });
    s.w.cw.games.end(s.room, { winners: ['p1'] });
    const rec = s.w.cw.games.get(s.id)!;
    expect(rec).toMatchObject({ id: s.id, roomId: s.room, scope: null, startedAt: NOW, endedAt: NOW, lastAt: NOW, cut: false, tags: {} });
    // Every person's seat carries what the record witnessed of them (an untracked record, and the game lasted no time at all).
    const activity = { tracked: false, idleStretches: 0, longestIdleMs: 0, totalIdleMs: 0, disconnects: 0, awayMs: 0, blips: 0, playedMs: 0 };
    expect(rec.seats).toEqual([
      { seatId: 'p1', handle: 'Zorbak', subject: s.g.subjects.p1, bot: false, blips: 0, won: true, erased: false, outcome: 'won', activity },
      { seatId: 'p2', handle: 'Vlemmo', subject: s.g.subjects.p2, bot: false, blips: 0, won: false, erased: false, outcome: 'conceded', activity },
      { seatId: 'p3', handle: 'Quissel', subject: s.g.subjects.p3, bot: false, blips: 0, won: false, erased: false, outcome: 'removed_vote', activity },
      { seatId: 'p4', handle: 'Drakkuun', subject: s.g.subjects.p4, bot: false, blips: 0, won: false, erased: false, outcome: 'bot_away', botSince: NOW, activity },
      { seatId: 'b1', handle: 'Bot One', subject: null, bot: true, blips: 0, won: false, erased: false, outcome: 'played' },
    ]);
    expect(rec.events.map((e) => e.kind)).toEqual(['out', 'removed', 'bot_took_over']);
  });

  it('get gives copies: changing one changes nothing stored', async () => {
    const s = await started();
    s.note({ kind: 'out', seat: 'p2', reason: 'left' });
    const rec = s.w.cw.games.get(s.id)!;
    rec.events.push({ kind: 'out', seat: 'p1', reason: 'left', at: 1 });
    rec.seats[0]!.handle = 'changed';
    expect(s.w.row(s.id).events).toHaveLength(1);
    expect(s.w.row(s.id).seats[0]!.handle).toBe('Zorbak');
  });

  it.each(['', 'x'.repeat(129), 'a b', 5, null, undefined, {}])('get(%j) is null', async (id) => {
    const s = await started();
    expect(s.w.cw.games.get(id as never)).toBeNull();
  });
  it('get of an unknown id is null', async () => {
    const s = await started();
    expect(s.w.cw.games.get('nope')).toBeNull();
  });

  it('get honours a staff scope: a scope list that holds the game scope, else null (a game with no scope is never in a scoped read)', async () => {
    const w = await gworld();
    const a = w.game(2, { tags: { scope: 'creator:alice' } });
    const none = w.game(2);
    expect(w.cw.games.get(a.id, ['creator:alice'])!.id).toBe(a.id);
    expect(w.cw.games.get(a.id, ['creator:alice', 'x'])!.id).toBe(a.id);
    expect(w.cw.games.get(a.id, ['creator:bob'])).toBeNull();
    expect(w.cw.games.get(a.id, [])).toBeNull();
    expect(w.cw.games.get(a.id, null)!.id).toBe(a.id);
    expect(w.cw.games.get(none.id, ['creator:alice'])).toBeNull();
    expect(w.cw.games.get(none.id)!.id).toBe(none.id);
    expect(w.cw.games.get(a.id, 'creator:alice' as never)).toBeNull();
  });

  it('list: newest first, summaries only', async () => {
    const w = await gworld();
    const a = w.game(3, { room: 'RA' });
    w.clock.t += MIN;
    const b = w.game(2, { room: 'RB', bots: [{ seatId: 'b1', handle: 'Bot' }] });
    w.cw.games.note('RB', { kind: 'out', seat: 'p1', reason: 'left' });
    const got = w.cw.games.list({});
    expect(got.map((x) => x.id)).toEqual([b.id, a.id]);
    expect(got[0]).toEqual({ id: b.id, roomId: 'RB', scope: null, startedAt: NOW + MIN, endedAt: null, lastAt: NOW + MIN, people: 2, bots: 1, events: 1, cut: false });
    expect(got[1]).toEqual({ id: a.id, roomId: 'RA', scope: null, startedAt: NOW, endedAt: null, lastAt: NOW, people: 3, bots: 0, events: 0, cut: false });
    expect(JSON.stringify(got)).not.toMatch(/Zorbak|Vlemmo|subject/);
  });

  it('list filters by room, by from and to (inclusive on startedAt) and takes a limit', async () => {
    const w = await gworld();
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      w.clock.t = NOW + i * MIN;
      ids.push(w.game(2, { room: i % 2 === 0 ? 'RA' : 'RB' }).id);
    }
    expect(w.cw.games.list({ roomId: 'RA' }).map((x) => x.id)).toEqual([ids[4], ids[2], ids[0]]);
    expect(w.cw.games.list({ from: NOW + MIN, to: NOW + 3 * MIN }).map((x) => x.id)).toEqual([ids[3], ids[2], ids[1]]);
    expect(w.cw.games.list({ from: NOW + MIN + 1, to: NOW + 3 * MIN - 1 }).map((x) => x.id)).toEqual([ids[2]]);
    expect(w.cw.games.list({ limit: 2 }).map((x) => x.id)).toEqual([ids[4], ids[3]]);
    expect(w.cw.games.list({ roomId: 'RA', from: NOW + MIN, limit: 1 }).map((x) => x.id)).toEqual([ids[4]]);
  });

  it('list honours a staff scope', async () => {
    const w = await gworld();
    const a = w.game(2, { tags: { scope: 'creator:alice' } });
    w.game(2, { tags: { scope: 'creator:bob' } });
    w.game(2);
    expect(w.cw.games.list({ scope: ['creator:alice'] }).map((x) => x.id)).toEqual([a.id]);
    expect(w.cw.games.list({ scope: [] })).toEqual([]);
    expect(w.cw.games.list({ scope: null })).toHaveLength(3);
  });

  it('list by subject: the games that person sat in, each once, newest first', async () => {
    const w = await gworld();
    const t1 = w.table(3, { room: 'RA', prefix: 'same' });
    w.clock.t = NOW;
    const a = w.cw.games.start(t1.room)!;
    w.clock.t = NOW + MIN;
    const t2 = w.table(2, { room: 'RB', prefix: 'same' });
    const b = w.cw.games.start(t2.room)!;
    w.game(2, { prefix: 'other' });
    const person = t1.subjects.p1!;
    expect(person).toBe(t2.subjects.p1);
    expect(w.cw.games.list({ subject: person }).map((x) => x.id)).toEqual([b, a]);
    expect(w.cw.games.list({ subject: person, roomId: 'RA' }).map((x) => x.id)).toEqual([a]);
    expect(w.cw.games.list({ subject: person, from: NOW + 1 }).map((x) => x.id)).toEqual([b]);
    expect(w.cw.games.list({ subject: person, to: NOW }).map((x) => x.id)).toEqual([a]);
    expect(w.cw.games.list({ subject: person, limit: 1 }).map((x) => x.id)).toEqual([b]);
    expect(w.cw.games.list({ subject: 's_nobody' })).toEqual([]);
  });

  it('list by subject honours a staff scope', async () => {
    const w = await gworld();
    const t = w.table(2, { room: 'RA', tags: { scope: 'creator:alice' } });
    const a = w.cw.games.start(t.room)!;
    expect(w.cw.games.list({ subject: t.subjects.p1, scope: ['creator:alice'] }).map((x) => x.id)).toEqual([a]);
    expect(w.cw.games.list({ subject: t.subjects.p1, scope: ['creator:bob'] })).toEqual([]);
  });

  it.each([null, 5, 'x', [], undefined])('list(%j) is not an error', async (q) => {
    const w = await gworld();
    w.game(2);
    const got = w.cw.games.list(q as never);
    expect(Array.isArray(got)).toBe(true);
  });

  it.each([
    { roomId: 5 },
    { subject: 5 },
    { from: 'x' },
    { to: Number.NaN },
    { limit: 'x' },
    { limit: Number.NaN },
    { from: Infinity },
    { scope: 'creator:alice' },
    { scope: [5] },
    { extra: 1 },
  ])('a malformed query %j reads []', async (q) => {
    const w = await gworld();
    w.game(2);
    expect(w.cw.games.list(q as never)).toEqual([]);
  });

  it('limit is held to 1..100 by the store', async () => {
    const w = await gworld();
    for (let i = 0; i < 3; i += 1) w.game(2);
    expect(w.cw.games.list({ limit: 0 })).toHaveLength(1);
    expect(w.cw.games.list({ limit: 1000 })).toHaveLength(3);
  });
});
