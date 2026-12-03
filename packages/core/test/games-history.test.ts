import { describe, expect, it } from 'vitest';
import { MemoryStore, withMemorySignals } from '@chatwarden/store-memory';
import { gameSeatOutcome, holderAt } from '../src/gameOutcome.js';
import type { GameRow } from '../src/types.js';
import { gworld, MIN, NOW } from './gamesWorld.js';
import { signalRowsOf } from './signalsWorld.js';

// Seat history (0.4.0, fix round 1): a chair that changes hands keeps the person who sat there before (`held`, with the time they were replaced), so the one reported for leaving is not
// overwritten; and the first ending of a seat wins (`out` and `removed` are refused for a seat that already ended until a `joined` starts it again). Synthetic names only.

describe('joined: the chair changes hands', () => {
  it('pushes the earlier person to held with the time of the join, and names the newcomer', async () => {
    const w = await gworld();
    const g = w.game(2);
    const first = w.row(g.id).seats[1]!;
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-newcomer' }, 'Fenrisk');
    w.clock.t += 3 * MIN;
    expect(w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' })).toBe(true);
    const seat = w.row(g.id).seats[1]!;
    expect(seat).toEqual({ seatId: 'p2', handle: 'Fenrisk', subject: w.cw.rooms.subjectAt(g.room, 'p2'), bot: false, held: [{ subject: first.subject, handle: 'Vlemmo', until: NOW + 3 * MIN }] });
    expect(w.row(g.id).seats).toHaveLength(2);
  });

  it('the until is the time the join was noted at (an explicit at too)', async () => {
    const w = await gworld();
    const g = w.game(2);
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-n' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' }, NOW + 12_345);
    expect(w.row(g.id).seats[1]!.held?.[0]?.until).toBe(NOW + 12_345);
  });

  it('three people in one chair: two held entries, oldest first, the latest in the seat', async () => {
    const w = await gworld();
    const g = w.game(2);
    const subjects = [g.subjects.p2];
    for (const [i, name] of ['Fenrisk', 'Tarvo'].entries()) {
      w.cw.rooms.seat(g.room, 'p2', { clientKey: `k-rot-${i}` }, name);
      subjects.push(w.cw.rooms.subjectAt(g.room, 'p2')!);
      w.clock.t += MIN;
      w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    }
    const seat = w.row(g.id).seats[1]!;
    expect(seat.subject).toBe(subjects[2]);
    expect(seat.held).toEqual([
      { subject: subjects[0], handle: 'Vlemmo', until: NOW + MIN },
      { subject: subjects[1], handle: 'Fenrisk', until: NOW + 2 * MIN },
    ]);
    expect(w.row(g.id).seats).toHaveLength(2);
  });

  it('the same person again adds nothing to held', async () => {
    const w = await gworld();
    const g = w.game(2);
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    expect(w.row(g.id).seats[1]).not.toHaveProperty('held');
  });

  it('a person taking a seat a bot played from the start leaves no held entry (a bot has no identity)', async () => {
    const w = await gworld();
    const g = w.game(2, { bots: [{ seatId: 'b1', handle: 'Bot' }] });
    w.cw.rooms.seat(g.room, 'b1', { clientKey: 'k-takes-b1' }, 'Tarvo');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'b1' });
    expect(w.row(g.id).seats.find((s) => s.seatId === 'b1')).not.toHaveProperty('held');
  });

  it('a seat whose person was erased is held as an erased entry (no subject), so the earlier events still belong to someone else than the newcomer', async () => {
    const w = await gworld();
    const g = w.game(2);
    w.store.updateGame!(g.id, (row) => {
      Object.assign(row.seats[1]!, { handle: '[erased]', subject: null, erased: true });
      return row;
    });
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-after-erase' }, 'Fenrisk');
    w.clock.t += MIN;
    expect(w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' })).toBe(true);
    const seat = w.row(g.id).seats[1]!;
    expect(seat.held).toEqual([{ subject: null, handle: '[erased]', until: NOW + MIN }]);
    expect(seat).not.toHaveProperty('erased');
    expect(seat.subject).toBe(w.cw.rooms.subjectAt(g.room, 'p2'));
  });

  it('a join dropped at the cap changes no seat and adds no held entry', async () => {
    const w = await gworld({ games: { kinds: { tick: { label: 'A tick' } } } });
    const g = w.game(2);
    for (let i = 0; i < 500; i += 1) w.cw.games.note(g.room, { kind: 'custom', id: 'tick' });
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-late' }, 'Fenrisk');
    expect(w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' })).toBe(false);
    expect(w.row(g.id).seats[1]).not.toHaveProperty('held');
    expect(w.row(g.id).seats[1]!.handle).toBe('Vlemmo');
  });

  it('the earlier person is still found by list({ subject }), and so is the one in the chair now', async () => {
    const w = await gworld();
    const g = w.game(2);
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-n' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    expect(w.cw.games.list({ subject: g.subjects.p2 }).map((x) => x.id)).toEqual([g.id]);
    expect(w.cw.games.list({ subject: w.cw.rooms.subjectAt(g.room, 'p2')! }).map((x) => x.id)).toEqual([g.id]);
  });

  it('the staff record carries held with canonical subjects, and every seat has the field only when it has history', async () => {
    const w = await gworld();
    const g = w.game(3);
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-n' }, 'Fenrisk');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const rec = w.cw.games.get(g.id)!;
    expect(rec.seats[1]!.held).toEqual([{ subject: g.subjects.p2, handle: 'Vlemmo', until: NOW + MIN }]);
    expect(rec.seats[0]).not.toHaveProperty('held');
    expect(rec.seats[2]).not.toHaveProperty('held');
  });

  it('the staff record gives copies of held', async () => {
    const w = await gworld();
    const g = w.game(2);
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-n' }, 'Fenrisk');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    w.cw.games.get(g.id)!.seats[1]!.held![0]!.handle = 'changed';
    expect(w.row(g.id).seats[1]!.held![0]!.handle).toBe('Vlemmo');
  });

  it('who left and who took the chair: the outcome of the seat is the holder now, the earlier holder is read up to the swap', async () => {
    const w = await gworld();
    const g = w.game(2);
    w.cw.games.note(g.room, { kind: 'out', seat: 'p2', reason: 'left' });
    w.cw.rooms.seat(g.room, 'p2', { clientKey: 'k-n' }, 'Fenrisk');
    w.clock.t += MIN;
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p2' });
    const row = w.row(g.id);
    const seat = row.seats[1]!;
    expect(gameSeatOutcome(row, 'p2')).toBe('played');
    expect(gameSeatOutcome(row, 'p2', seat.held![0]!.until)).toBe('left');
  });
});

describe('holderAt', () => {
  const seat = {
    subject: 's_now',
    handle: 'Now',
    held: [
      { subject: 's_a', handle: 'A', until: 100 },
      { subject: null, handle: '[erased]', until: 200 },
    ],
  };
  it('reads the holder at a time: the first held entry whose until is later, else the holder now', () => {
    expect(holderAt(seat, 0)).toEqual({ subject: 's_a', handle: 'A' });
    expect(holderAt(seat, 99)).toEqual({ subject: 's_a', handle: 'A' });
    expect(holderAt(seat, 100)).toEqual({ subject: null, handle: '[erased]' });
    expect(holderAt(seat, 199)).toEqual({ subject: null, handle: '[erased]' });
    expect(holderAt(seat, 200)).toEqual({ subject: 's_now', handle: 'Now' });
    expect(holderAt(seat, 1e15)).toEqual({ subject: 's_now', handle: 'Now' });
  });
  it('a seat with no history is always its holder', () => {
    expect(holderAt({ subject: 's_x', handle: 'X' }, 5)).toEqual({ subject: 's_x', handle: 'X' });
    expect(holderAt({ subject: null, handle: 'Bot' }, 5)).toEqual({ subject: null, handle: 'Bot' });
    expect(holderAt({ subject: 's_x', handle: 'X', held: [] }, 5)).toEqual({ subject: 's_x', handle: 'X' });
  });
  it('a time that is not a number reads the holder now', () => {
    expect(holderAt(seat, Number.NaN)).toEqual({ subject: 's_now', handle: 'Now' });
  });
});

describe('gameSeatOutcome for a past holder', () => {
  const row = (events: GameRow['events']): Pick<GameRow, 'seats' | 'events'> => ({ seats: [{ seatId: 'p1', handle: 'B', subject: 's_b', bot: false, won: true }], events });
  it('reads only the events before the swap; a seat nothing ended is replaced', () => {
    const r = row([{ kind: 'out', seat: 'p1', reason: 'conceded', at: 10 }, { kind: 'joined', seat: 'p1', at: 20 }, { kind: 'removed', seat: 'p1', how: 'vote', at: 30 }]);
    expect(gameSeatOutcome(r, 'p1', 20)).toBe('conceded');
    expect(gameSeatOutcome(r, 'p1', 10)).toBe('replaced');
    expect(gameSeatOutcome(r, 'p1', 5)).toBe('replaced');
    expect(gameSeatOutcome(r, 'p1')).toBe('removed_vote');
  });
  it('an event at the time of the swap is not the earlier person (the join itself is)', () => {
    const r = row([{ kind: 'joined', seat: 'p1', at: 20 }, { kind: 'out', seat: 'p1', reason: 'left', at: 20 }]);
    expect(gameSeatOutcome(r, 'p1', 20)).toBe('replaced');
  });
  it('a bot that took the seat over before the swap is how it stood; a win is the holder now, never a past holder', () => {
    const r = row([{ kind: 'bot_took_over', seat: 'p1', cause: 'away', at: 10 }]);
    expect(gameSeatOutcome(r, 'p1', 20)).toBe('bot_away');
    expect(gameSeatOutcome(row([]), 'p1', 20)).toBe('replaced');
    expect(gameSeatOutcome(row([]), 'p1')).toBe('won');
  });
});

describe('the first ending of a seat wins', () => {
  async function table() {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const g = w.game(4);
    return { w, g, note: (e: unknown, at?: number) => w.cw.games.note(g.room, e as never, at), events: () => w.row(g.id).events };
  }

  it('a replayed removed is refused: one event, one signal attempt, nothing logged as refused by the signal cap', async () => {
    const t = await table();
    expect(t.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' })).toBe(true);
    expect(t.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' })).toBe(false);
    expect(t.events()).toHaveLength(1);
    expect(signalRowsOf(t.w.store)).toHaveLength(1);
    expect(t.w.logged.map(([e]) => e)).not.toContain('chatwarden.signal_refused');
  });

  it('a vote removal replayed records the signal once, with no capped retry', async () => {
    const t = await table();
    t.note({ kind: 'vote_started', vote: 'v', starter: 'p1', target: 'p2', voters: [] });
    t.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    expect(t.note({ kind: 'removed', seat: 'p2', how: 'vote' })).toBe(false);
    expect(signalRowsOf(t.w.store).filter((r) => r.kind === 'vote_removed')).toHaveLength(1);
    expect(t.w.logged.map(([e]) => e)).not.toContain('chatwarden.signal_refused');
  });

  it('a late out after a host removal does not flip the outcome', async () => {
    const t = await table();
    t.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    expect(t.note({ kind: 'out', seat: 'p2', reason: 'left' })).toBe(false);
    expect(t.events().map((e) => e.kind)).toEqual(['removed']);
    expect(t.w.cw.games.get(t.g.id)!.seats[1]!.outcome).toBe('removed_host');
  });

  it.each([
    ['out', 'out', { kind: 'out', seat: 'p2', reason: 'left' }, { kind: 'out', seat: 'p2', reason: 'conceded' }],
    ['out', 'removed', { kind: 'out', seat: 'p2', reason: 'left' }, { kind: 'removed', seat: 'p2', how: 'server' }],
    ['removed', 'out', { kind: 'removed', seat: 'p2', how: 'staff' }, { kind: 'out', seat: 'p2', reason: 'lost' }],
    ['removed', 'removed', { kind: 'removed', seat: 'p2', how: 'staff' }, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' }],
  ])('%s then %s: the second is refused and the first stays', async (_a, _b, first, second) => {
    const t = await table();
    expect(t.note(first)).toBe(true);
    const before = t.w.row(t.g.id);
    expect(t.note(second)).toBe(false);
    expect(t.w.row(t.g.id)).toEqual(before);
  });

  it('other seats are not affected, and a seat a bot plays or that has not ended can still be ended', async () => {
    const t = await table();
    t.note({ kind: 'removed', seat: 'p2', how: 'host' });
    expect(t.note({ kind: 'out', seat: 'p3', reason: 'left' })).toBe(true);
    t.note({ kind: 'bot_took_over', seat: 'p4', cause: 'away' });
    expect(t.note({ kind: 'out', seat: 'p4', reason: 'timed_out' })).toBe(true);
  });

  it('a joined starts the seat again, so it can be ended again', async () => {
    const t = await table();
    t.note({ kind: 'out', seat: 'p2', reason: 'left' });
    expect(t.note({ kind: 'out', seat: 'p2', reason: 'left' })).toBe(false);
    t.note({ kind: 'joined', seat: 'p2' });
    expect(t.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' })).toBe(true);
    expect(t.w.cw.games.get(t.g.id)!.seats[1]!.outcome).toBe('removed_host');
  });

  it('a refused ending creates no snapshot', async () => {
    const t = await table();
    t.w.cw.chat.accept(t.g.room, 'p1', 'zorbak first');
    t.note({ kind: 'removed', seat: 'p2', how: 'host' });
    const snap = (t.events()[0] as { snapshot?: string | null }).snapshot;
    t.note({ kind: 'removed', seat: 'p2', how: 'host' });
    expect(t.events()).toHaveLength(1);
    expect((t.events()[0] as { snapshot?: string | null }).snapshot).toBe(snap);
  });
});

describe('a folded blip leaves no stale connected', () => {
  async function table() {
    const w = await gworld();
    const g = w.game(3);
    const note = (e: unknown, at?: number) => {
      if (at !== undefined) w.clock.t = Math.max(w.clock.t, at);
      return w.cw.games.note(g.room, e as never, at);
    };
    return { w, g, note, events: () => w.row(g.id).events };
  }

  it('an out noted while the seat was (briefly) disconnected reads connected after the blip is folded', async () => {
    const t = await table();
    t.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    t.note({ kind: 'out', seat: 'p2', reason: 'left' }, NOW + 4000);
    expect((t.events()[1] as { connected?: boolean }).connected).toBe(false);
    t.note({ kind: 'reconnected', seat: 'p2' }, NOW + 9000);
    expect(t.events().map((e) => e.kind)).toEqual(['out']);
    expect((t.events()[0] as { connected?: boolean }).connected).toBe(true);
  });

  it('a removed inside the window is patched too, and only the folded seat is', async () => {
    const t = await table();
    t.note({ kind: 'disconnected', seat: 'p2' }, NOW);
    t.note({ kind: 'disconnected', seat: 'p3' }, NOW + 1000);
    t.note({ kind: 'removed', seat: 'p2', how: 'host' }, NOW + 2000);
    t.note({ kind: 'removed', seat: 'p3', how: 'host' }, NOW + 3000);
    t.note({ kind: 'reconnected', seat: 'p2' }, NOW + 4000);
    const by = (seat: string) => t.events().find((e) => e.kind === 'removed' && e.seat === seat) as { connected?: boolean };
    expect(by('p2').connected).toBe(true);
    expect(by('p3').connected).toBe(false);
  });

  it('a connected before the disconnect is not touched, and a long absence keeps connected false', async () => {
    const t = await table();
    t.note({ kind: 'out', seat: 'p3', reason: 'left' }, NOW);
    t.note({ kind: 'disconnected', seat: 'p2' }, NOW + 1000);
    t.note({ kind: 'out', seat: 'p2', reason: 'timed_out' }, NOW + 2000);
    t.note({ kind: 'reconnected', seat: 'p2' }, NOW + 40_000);
    const out = t.events().filter((e) => e.kind === 'out') as Array<{ seat: string; connected?: boolean }>;
    expect(out.find((e) => e.seat === 'p3')!.connected).toBe(true);
    expect(out.find((e) => e.seat === 'p2')!.connected).toBe(false);
  });
});
