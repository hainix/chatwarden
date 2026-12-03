import { describe, expect, it } from 'vitest';
import { MemoryStore, withMemorySignals } from '@chatwarden/store-memory';
import type { GameSettings } from '../src/games.js';
import { floodRoomId } from '../src/signalService.js';
import { gworld, MIN, NOW } from './gamesWorld.js';
import { signalRowsOf } from './signalsWorld.js';

// The removal signals the kit derives from game events (0.4.0): `vote_removed` on a seat removed `how: 'vote'` (by the vote's starter when known), `removal_vote_failed` on the starter of a vote
// that ended `failed`, `host_removed` on `by` for `how: 'host'`. Only when `games.signals` is on (the default) and the store keeps signals; a game no longer calls `signals.record` for them.

async function setup(games: GameSettings = {}, store: MemoryStore = withMemorySignals(new MemoryStore()), n = 4) {
  const w = await gworld({ games }, store);
  const g = w.game(n);
  const note = (e: unknown, at?: number) => w.cw.games.note(g.room, e as never, at);
  const rows = () => signalRowsOf(w.store).map((r) => ({ kind: r.kind, subject: r.subject, by: r.bySubject, room: r.roomId }));
  return { w, g, note, rows };
}

describe('vote_removed', () => {
  it('on the person removed by a vote, from the starter of that vote', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3', 'p4'] });
    s.note({ kind: 'vote_ended', vote: 'v1', result: 'passed' });
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'vote' })).toBe(true);
    expect(s.rows()).toEqual([{ kind: 'vote_removed', subject: s.g.subjects.p2, by: s.g.subjects.p1, room: s.g.room }]);
  });

  it('the starter is the one of the latest vote that targeted that seat', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'a', starter: 'p3', target: 'p2', voters: [] });
    s.note({ kind: 'vote_ended', vote: 'a', result: 'failed' });
    s.note({ kind: 'vote_started', vote: 'b', starter: 'p4', target: 'p2', voters: [] });
    s.note({ kind: 'vote_ended', vote: 'b', result: 'passed' });
    s.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    const removed = s.rows().filter((r) => r.kind === 'vote_removed');
    expect(removed).toEqual([{ kind: 'vote_removed', subject: s.g.subjects.p2, by: s.g.subjects.p4, room: s.g.room }]);
  });

  it('when no vote is known the signal is recorded without a source person (the room is the source)', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    expect(s.rows()).toEqual([{ kind: 'vote_removed', subject: s.g.subjects.p2, by: null, room: s.g.room }]);
  });

  it('a vote that targeted another seat is not this removal vote', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'a', starter: 'p3', target: 'p4', voters: [] });
    s.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    expect(s.rows()).toEqual([{ kind: 'vote_removed', subject: s.g.subjects.p2, by: null, room: s.g.room }]);
  });

  it('a starter who is the removed person is no source (a person cannot be their own)', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'a', starter: 'p2', target: 'p2', voters: [] });
    s.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    expect(s.rows()).toEqual([{ kind: 'vote_removed', subject: s.g.subjects.p2, by: null, room: s.g.room }]);
  });

  it('a bot starter is no source', async () => {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const g = w.game(3, { bots: [{ seatId: 'b1', handle: 'Bot' }] });
    w.cw.games.note(g.room, { kind: 'vote_started', starter: 'b1', target: 'p2', voters: [] });
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'vote' });
    expect(signalRowsOf(w.store).map((r) => r.bySubject)).toEqual([null]);
  });

  it('a removed bot is nobody: no signal', async () => {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const g = w.game(3, { bots: [{ seatId: 'b1', handle: 'Bot' }] });
    w.cw.games.note(g.room, { kind: 'removed', seat: 'b1', how: 'vote' });
    expect(signalRowsOf(w.store)).toEqual([]);
  });

  it('a person the vote removed twice in a day counts once (the per-source daily cap), and the note still succeeds', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'a', starter: 'p1', target: 'p2', voters: [] });
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'vote' })).toBe(true);
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'vote' })).toBe(true);
    expect(s.rows()).toHaveLength(1);
  });

  it.each(['host', 'staff', 'server'] as const)('how %s does not record vote_removed', async (how) => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how });
    expect(s.rows().filter((r) => r.kind === 'vote_removed')).toEqual([]);
  });
});

describe('removal_vote_failed', () => {
  it('on the starter of a vote that ended failed', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'v1', starter: 'p3', target: 'p2', voters: [] });
    s.note({ kind: 'vote_ended', vote: 'v1', result: 'failed' });
    expect(s.rows()).toEqual([{ kind: 'removal_vote_failed', subject: s.g.subjects.p3, by: null, room: s.g.room }]);
  });

  it('also when the vote is ended without its id (the last open vote)', async () => {
    const s = await setup();
    s.note({ kind: 'vote_started', starter: 'p3', target: 'p2', voters: [] });
    s.note({ kind: 'vote_ended', result: 'failed' });
    expect(s.rows().map((r) => [r.kind, r.subject])).toEqual([['removal_vote_failed', s.g.subjects.p3]]);
  });

  it.each(['passed', 'cancelled', 'void'] as const)('a vote that ended %s records nothing', async (result) => {
    const s = await setup();
    s.note({ kind: 'vote_started', vote: 'v1', starter: 'p3', target: 'p2', voters: [] });
    s.note({ kind: 'vote_ended', vote: 'v1', result });
    expect(s.rows()).toEqual([]);
  });

  it('a refused end records nothing', async () => {
    const s = await setup();
    s.note({ kind: 'vote_ended', vote: 'nope', result: 'failed' });
    expect(s.rows()).toEqual([]);
  });

  it('a bot starter records nothing', async () => {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const g = w.game(3, { bots: [{ seatId: 'b1', handle: 'Bot' }] });
    w.cw.games.note(g.room, { kind: 'vote_started', starter: 'b1', target: 'p2', voters: [] });
    w.cw.games.note(g.room, { kind: 'vote_ended', result: 'failed' });
    expect(signalRowsOf(w.store)).toEqual([]);
  });
});

describe('host_removed', () => {
  it('on the seat that removed the player as host', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    expect(s.rows()).toEqual([{ kind: 'host_removed', subject: s.g.subjects.p1, by: null, room: s.g.room }]);
  });

  it('with no by, nothing is recorded (there is nobody to say it about)', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how: 'host' });
    s.note({ kind: 'removed', seat: 'p3', how: 'host', by: null });
    expect(s.rows()).toEqual([]);
  });

  it('a host who removes themselves records nothing', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p2' });
    expect(s.rows()).toEqual([]);
  });

  it('a bot as the host records nothing; a bot removed by a person host records the person', async () => {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const g = w.game(3, { bots: [{ seatId: 'b1', handle: 'Bot' }] });
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host', by: 'b1' });
    expect(signalRowsOf(w.store)).toEqual([]);
    w.cw.games.note(g.room, { kind: 'removed', seat: 'b1', how: 'host', by: 'p1' });
    expect(signalRowsOf(w.store).map((r) => r.kind)).toEqual(['host_removed']);
  });

  it('how staff and server record nothing even with a by', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how: 'staff', by: 'p1' });
    s.note({ kind: 'removed', seat: 'p3', how: 'server', by: 'p1' });
    expect(s.rows()).toEqual([]);
  });

  it('a host who removes players at several tables in a day is one source per table', async () => {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const a = w.game(3, { room: 'T1', prefix: 'host' });
    const b = w.game(3, { room: 'T2', prefix: 'host' });
    w.cw.games.note(a.room, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    w.cw.games.note(b.room, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    expect(signalRowsOf(w.store).map((r) => r.roomId).sort()).toEqual(['T1', 'T2']);
    expect(w.cw.signals.counts(a.subjects.p1!, { kinds: ['host_removed'] })[0]).toMatchObject({ kind: 'host_removed', distinct: 2 });
  });
});

describe('the room id on the signal', () => {
  it('a room id the signal rules refuse (a space, or over 64 characters) becomes a stable hash, as flood control does', async () => {
    const w = await gworld({}, withMemorySignals(new MemoryStore()));
    const odd = 'table seven with a space';
    const long = 'L'.repeat(80);
    for (const room of [odd, long]) {
      const g = w.game(3, { room });
      w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    }
    expect(signalRowsOf(w.store).map((r) => r.roomId).sort()).toEqual([floodRoomId(odd), floodRoomId(long)].sort());
    expect(floodRoomId(odd)).toMatch(/^h[0-9a-f]{16}$/);
  });
});

describe('when it does not happen', () => {
  const events = (s: Awaited<ReturnType<typeof setup>>) => {
    s.note({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: [] });
    s.note({ kind: 'vote_ended', vote: 'v1', result: 'failed' });
    s.note({ kind: 'removed', seat: 'p2', how: 'vote' });
    s.note({ kind: 'removed', seat: 'p3', how: 'host', by: 'p1' });
  };

  it('with games.signals off the events are stored and no signal is', async () => {
    const s = await setup({ signals: false });
    events(s);
    expect(s.rows()).toEqual([]);
    expect(s.w.row(s.g.id).events).toHaveLength(4);
  });

  it('with games.signals on (the default) all three are recorded', async () => {
    const s = await setup();
    events(s);
    expect(s.rows().map((r) => r.kind).sort()).toEqual(['host_removed', 'removal_vote_failed', 'vote_removed']);
    const t = await setup({ signals: true });
    events(t);
    expect(t.rows()).toHaveLength(3);
  });

  it('a store that keeps no signals: the events are stored, nothing is recorded, nothing is logged about signals', async () => {
    const s = await setup({}, new MemoryStore());
    events(s);
    expect(s.w.row(s.g.id).events).toHaveLength(4);
    expect(s.w.logged.map(([e]) => e).filter((e) => e.includes('signal'))).toEqual([]);
  });

  it('a signal store that fails does not change the answer of note', async () => {
    const store = withMemorySignals(new MemoryStore());
    (store as unknown as { insertSignal: () => never }).insertSignal = () => {
      throw new Error('disk full');
    };
    const s = await setup({}, store);
    s.note({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: [] });
    expect(s.note({ kind: 'removed', seat: 'p2', how: 'vote' })).toBe(true);
    expect(s.w.row(s.g.id).events.map((e) => e.kind)).toEqual(['vote_started', 'removed']);
  });

  it('a refused event records nothing', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'Vlemmo', how: 'vote' });
    s.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'Zorbak' });
    expect(s.rows()).toEqual([]);
  });

  it('moderation off records nothing', async () => {
    let on = true;
    const w = await gworld({ enabled: () => on }, withMemorySignals(new MemoryStore()));
    const g = w.game(3);
    on = false;
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    expect(signalRowsOf(w.store)).toEqual([]);
  });

  it('a signal is dated by its event, not by the call', async () => {
    const s = await setup();
    s.w.clock.t += 5 * MIN;
    s.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' }, NOW + MIN);
    expect(signalRowsOf(s.w.store)[0]!.at).toBe(NOW + MIN);
  });

  it('a game that also records the same signal by hand is capped, not doubled', async () => {
    const s = await setup();
    s.note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' });
    expect(s.w.cw.signals.record({ kind: 'host_removed', subject: s.g.subjects.p1!, roomId: s.g.room })).toBe(false);
    expect(s.rows()).toHaveLength(1);
  });
});
