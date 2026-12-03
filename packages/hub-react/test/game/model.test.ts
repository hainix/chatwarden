import { describe, expect, it } from 'vitest';
import { activityOf, buildTimeline, chipsOf, chipsOfPerson, whoAt } from '../../src/game/model.js';
import type { GameRecordView, GameSeatView, StoredGameEvent } from '../../src/types.js';

// The pure reading of a game record: who a seat was at a time (the chair may change hands), how each seat ended (the chip), the timeline with a vote as one block and the short drops folded.

const T0 = 1_800_000_000_000;
const at = (s: number): number => T0 + s * 1000;

const seat = (seatId: string, more: Partial<GameSeatView> = {}): GameSeatView => ({
  seatId,
  handle: `Handle-${seatId}`,
  person: `ref_${seatId}`,
  bot: false,
  blips: 0,
  won: false,
  erased: false,
  outcome: 'played',
  ...more,
});
const game = (seats: GameSeatView[], events: StoredGameEvent[], more: Partial<GameRecordView> = {}): GameRecordView => ({
  id: 'g1',
  roomId: 'room-1',
  tags: {},
  startedAt: T0,
  endedAt: null,
  lastAt: T0,
  cut: false,
  seats,
  events,
  ...more,
});

describe('whoAt: the person in a chair at a time', () => {
  const held = [
    { person: 'ref_old1', handle: 'Early', until: at(100) },
    { person: null, handle: '[erased]', until: at(200) },
  ];
  const g = game([seat('p1', { handle: 'Now', person: 'ref_now', held })], []);

  it('is the first earlier holder whose until is later than the time, else the holder now', () => {
    expect(whoAt(g, 'p1', at(50))).toMatchObject({ name: 'Early', person: 'ref_old1', erased: false });
    expect(whoAt(g, 'p1', at(150))).toMatchObject({ name: '[erased]', person: null, erased: true });
    expect(whoAt(g, 'p1', at(300))).toMatchObject({ name: 'Now', person: 'ref_now' });
  });

  it('the moment of the swap belongs to the newcomer (strictly before until is the earlier holder)', () => {
    expect(whoAt(g, 'p1', at(100)).name).toBe('[erased]');
    expect(whoAt(g, 'p1', at(100) - 1).name).toBe('Early');
  });

  it('a bot seat is a bot with no person; an erased holder now is erased; an unknown seat is its id', () => {
    const b = game([seat('b1', { bot: true, person: null, handle: 'Botty' }), seat('p2', { erased: true, person: null, handle: '[erased]' })], []);
    expect(whoAt(b, 'b1', at(1))).toMatchObject({ name: 'Botty', bot: true, person: null, erased: false });
    expect(whoAt(b, 'p2', at(1))).toMatchObject({ erased: true, person: null });
    expect(whoAt(b, 'zz', at(1))).toMatchObject({ name: 'zz', bot: false, person: null, unknown: true });
  });

  it('a time that is not a number reads the holder now', () => {
    expect(whoAt(g, 'p1', Number.NaN).name).toBe('Now');
  });
});

describe('chipsOf: how each seat ended', () => {
  const chip = (outcome: string, events: StoredGameEvent[] = [], more: Partial<GameSeatView> = {}) => {
    const s = seat('p1', { outcome, ...more });
    return chipsOf(game([s, seat('p2', { handle: 'Host' })], events), s);
  };

  it.each([
    ['won', 'won', 'plain'],
    ['played', 'played', 'plain'],
    ['conceded', 'conceded', 'quiet'],
    ['left', 'left', 'quiet'],
    ['lost', 'lost', 'quiet'],
    ['timed_out', 'timed_out', 'warn'],
    ['forfeit', 'forfeit', 'warn'],
    ['removed_host', 'removed_host', 'bad'],
    ['removed_vote', 'removed_vote', 'bad'],
    ['removed_staff', 'removed_staff', 'bad'],
    ['removed_server', 'removed_server', 'bad'],
    ['bot_left', 'bot_left', 'quiet'],
    ['bot_conceded', 'bot_conceded', 'quiet'],
    ['bot_away', 'bot_away', 'quiet'],
    ['bot_host', 'bot_host', 'quiet'],
    ['bot_other', 'bot_other', 'quiet'],
  ])('%s is the chip %s, tone %s', (outcome, key, tone) => {
    expect(chip(outcome)).toEqual([expect.objectContaining({ key, tone })]);
  });

  it('removed by the host names the host (the seat in by, as it was when it happened)', () => {
    const events: StoredGameEvent[] = [{ kind: 'removed', seat: 'p1', how: 'host', by: 'p2', at: at(30) }];
    const [c] = chip('removed_host', events);
    expect(c).toMatchObject({ key: 'removed_host', tone: 'bad' });
    expect(c?.by).toMatchObject({ name: 'Host' });
  });

  it('removed by the host with no by leaves the name out', () => {
    expect(chip('removed_host', [{ kind: 'removed', seat: 'p1', how: 'host', at: at(30) }])[0]?.by).toBeUndefined();
  });

  it('the host who removed them is named as the holder at that time, not the one now', () => {
    const s = seat('p1', { outcome: 'removed_host' });
    const p2 = seat('p2', { handle: 'Newer', held: [{ person: 'ref_o', handle: 'Older', until: at(60) }] });
    const g = game([s, p2], [{ kind: 'removed', seat: 'p1', how: 'host', by: 'p2', at: at(30) }]);
    expect(chipsOf(g, s)[0]?.by?.name).toBe('Older');
  });

  it('a seat that played on after a bot had it reads "took the seat back"', () => {
    const events: StoredGameEvent[] = [
      { kind: 'bot_took_over', seat: 'p1', cause: 'away', at: at(10) },
      { kind: 'seat_reclaimed', seat: 'p1', at: at(20) },
    ];
    expect(chip('played', events)).toEqual([expect.objectContaining({ key: 'reclaimed', tone: 'quiet' })]);
  });

  it('a bot taking it over again after reclaiming is the bot chip, not the reclaimed one', () => {
    const events: StoredGameEvent[] = [
      { kind: 'bot_took_over', seat: 'p1', cause: 'away', at: at(10) },
      { kind: 'seat_reclaimed', seat: 'p1', at: at(20) },
      { kind: 'bot_took_over', seat: 'p1', cause: 'left', at: at(30) },
    ];
    expect(chip('bot_left', events)[0]?.key).toBe('bot_left');
  });

  it('a reclaim of an earlier holder does not count for the holder now', () => {
    const events: StoredGameEvent[] = [
      { kind: 'bot_took_over', seat: 'p1', cause: 'away', at: at(10) },
      { kind: 'seat_reclaimed', seat: 'p1', at: at(20) },
      { kind: 'joined', seat: 'p1', at: at(40) },
    ];
    expect(chip('played', events, { held: [{ person: 'ref_x', handle: 'X', until: at(40) }] })[0]?.key).toBe('played');
  });

  it('a bot seat is "Bot", and a bot that won is Bot and Won', () => {
    expect(chip('played', [], { bot: true, person: null })).toEqual([expect.objectContaining({ key: 'bot', tone: 'quiet' })]);
    expect(chip('won', [], { bot: true, person: null, won: true }).map((c) => c.key)).toEqual(['bot', 'won']);
  });

  it('an outcome a newer kit adds is shown as its words, quiet, never a blank', () => {
    expect(chip('muted_by_table')).toEqual([expect.objectContaining({ key: 'other', tone: 'quiet', raw: 'muted by table' })]);
  });
});

describe('activityOf: the summary line of a seat', () => {
  const a = { tracked: true, idleStretches: 3, longestIdleMs: 250_000, totalIdleMs: 500_000, disconnects: 2, awayMs: 200_000, blips: 4, playedMs: 1_320_000 };
  it('has no summary for a seat with no activity (a bot)', () => {
    expect(activityOf(undefined)).toBeNull();
  });
  it('tracked: waits are counted, the longest named; an untracked record says nothing of waits', () => {
    expect(activityOf(a)).toMatchObject({ waits: { count: 3, longestMs: 250_000 }, awayMs: 200_000, blips: 4, playedMs: 1_320_000 });
    expect(activityOf({ ...a, tracked: false })).toMatchObject({ waits: null });
  });
  it('tracked with no stretch is "never kept the table waiting" (waits count 0)', () => {
    expect(activityOf({ ...a, idleStretches: 0, longestIdleMs: 0 })?.waits).toEqual({ count: 0, longestMs: 0 });
  });
});

describe('buildTimeline', () => {
  const seats = [seat('p1'), seat('p2'), seat('p3', { blips: 3 }), seat('b1', { bot: true, person: null, blips: 0 })];

  it('is oldest first, whatever order the events were noted in', () => {
    const g = game(seats, [
      { kind: 'out', seat: 'p1', reason: 'left', at: at(50) },
      { kind: 'joined', seat: 'p2', at: at(10) },
    ]);
    expect(buildTimeline(g).map((e) => e.kind)).toEqual(['event', 'event', 'blips']);
    const events = buildTimeline(g).filter((e) => e.kind === 'event');
    expect(events.map((e) => e.at)).toEqual([at(10), at(50)]);
  });

  it('a vote is one block with the starter, the target, the voters, every ballot and the result', () => {
    const g = game(seats, [
      { kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3'], reason: 'afk', at: at(10), snapshot: 'snap1' },
      { kind: 'ballot', vote: 'v1', seat: 'p1', allow: true, at: at(12) },
      { kind: 'ballot', vote: 'v1', seat: 'p3', allow: false, at: at(14) },
      { kind: 'vote_ended', vote: 'v1', result: 'failed', at: at(20) },
      { kind: 'out', seat: 'p2', reason: 'left', at: at(30) },
    ]);
    const entries = buildTimeline(g).filter((e) => e.kind !== 'blips');
    expect(entries.map((e) => e.kind)).toEqual(['vote', 'event']);
    const vote = entries[0];
    if (vote?.kind !== 'vote') throw new Error('expected a vote');
    expect(vote.start).toMatchObject({ starter: 'p1', target: 'p2', reason: 'afk', snapshot: 'snap1' });
    expect(vote.ballots.map((b) => [b.seat, b.allow])).toEqual([['p1', true], ['p3', false]]);
    expect(vote.end).toMatchObject({ result: 'failed' });
    expect(vote.at).toBe(at(10));
  });

  it('ballots and the end without a vote id belong to the last open vote; with an id, to that vote', () => {
    const g = game(seats, [
      { kind: 'vote_started', vote: 'a', starter: 'p1', target: 'p2', voters: ['p1', 'p3'], at: at(1) },
      { kind: 'vote_started', vote: 'b', starter: 'p3', target: 'p1', voters: ['p2', 'p3'], at: at(2) },
      { kind: 'ballot', vote: 'a', seat: 'p1', allow: true, at: at(3) },
      { kind: 'ballot', seat: 'p3', allow: false, at: at(4) },
      { kind: 'vote_ended', result: 'cancelled', at: at(5) },
      { kind: 'vote_ended', vote: 'a', result: 'passed', at: at(6) },
    ]);
    const votes = buildTimeline(g).flatMap((e) => (e.kind === 'vote' ? [e] : []));
    expect(votes).toHaveLength(2);
    expect(votes[0]?.ballots.map((b) => b.seat)).toEqual(['p1']);
    expect(votes[0]?.end?.result).toBe('passed');
    expect(votes[1]?.ballots.map((b) => b.seat)).toEqual(['p3']);
    expect(votes[1]?.end?.result).toBe('cancelled');
  });

  it('a vote still open has no end; a ballot or an end with no vote to join stays a plain event', () => {
    const g = game(seats, [
      { kind: 'ballot', seat: 'p1', allow: true, at: at(1) },
      { kind: 'vote_ended', result: 'void', at: at(2) },
      { kind: 'vote_started', starter: 'p1', target: 'p2', voters: ['p1'], at: at(3) },
    ]);
    const entries = buildTimeline(g).filter((e) => e.kind !== 'blips');
    expect(entries.map((e) => e.kind)).toEqual(['event', 'event', 'vote']);
    expect(entries[2]?.kind).toBe('vote');
    expect(entries[2] !== undefined && 'end' in entries[2] ? entries[2].end : undefined).toBeUndefined();
  });

  it('the short drops fold into ONE line per seat (a seat with none has none), after the events', () => {
    const g = game([...seats.slice(0, 2), seat('p3', { blips: 3 }), seat('p4', { blips: 1 })], [{ kind: 'joined', seat: 'p1', at: at(1) }]);
    const entries = buildTimeline(g);
    expect(entries.map((e) => e.kind)).toEqual(['event', 'blips', 'blips']);
    expect(entries.filter((e) => e.kind === 'blips').map((e) => (e.kind === 'blips' ? [e.seat, e.count] : []))).toEqual([['p3', 3], ['p4', 1]]);
  });

  it('a bot seat has no drops line', () => {
    expect(buildTimeline(game([seat('b1', { bot: true, person: null, blips: 5 })], [])).filter((e) => e.kind === 'blips')).toEqual([]);
  });

  it('an empty record has an empty timeline', () => {
    expect(buildTimeline(game([seat('p1'), seat('p2')], []))).toEqual([]);
  });
});

describe('chipsOfPerson: how a game went for one person', () => {
  const held = [{ person: 'ref_early', handle: 'Early', until: at(100) }];
  const seats = [seat('p1', { handle: 'Now', person: 'ref_now', outcome: 'conceded', held }), seat('p2', { handle: 'Host', person: 'ref_host' }), seat('b1', { bot: true, person: null })];

  it('the seat they hold is its chips', () => {
    const g = game(seats, []);
    expect(chipsOfPerson(g, 'ref_now')?.map((c) => c.key)).toEqual(['conceded']);
    expect(chipsOfPerson(g, 'ref_host')?.map((c) => c.key)).toEqual(['played']);
  });

  it('an earlier holder is read from the events before they were replaced, not the holder now', () => {
    const g = game(seats, [
      { kind: 'out', seat: 'p1', reason: 'left', at: at(50) },
      { kind: 'joined', seat: 'p1', at: at(100) },
      { kind: 'out', seat: 'p1', reason: 'conceded', at: at(150) },
    ]);
    expect(chipsOfPerson(g, 'ref_early')?.map((c) => c.key)).toEqual(['left']);
  });

  it('an earlier holder removed by the host names the host', () => {
    const g = game(seats, [{ kind: 'removed', seat: 'p1', how: 'host', by: 'p2', at: at(50) }]);
    const [chip] = chipsOfPerson(g, 'ref_early') ?? [];
    expect(chip).toMatchObject({ key: 'removed_host', tone: 'bad' });
    expect(chip?.by?.name).toBe('Host');
  });

  it('an earlier holder a bot had, and one nothing ended', () => {
    expect(chipsOfPerson(game(seats, [{ kind: 'bot_took_over', seat: 'p1', cause: 'away', at: at(50) }]), 'ref_early')?.map((c) => c.key)).toEqual(['bot_away']);
    expect(chipsOfPerson(game(seats, []), 'ref_early')?.map((c) => c.key)).toEqual(['replaced']);
  });

  it('a person the record has no seat of is none', () => {
    expect(chipsOfPerson(game(seats, []), 'ref_nobody')).toBeNull();
  });
});
