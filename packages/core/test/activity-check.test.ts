import { describe, expect, it } from 'vitest';
import { analyseActivity, computeActivityCheck, connectedThrough, seatActivity } from '../src/activityCheck.js';
import type { GameRow, GameSeatRow, StoredGameEvent } from '../src/types.js';

// The activity check, pure (0.4.0 task 4, design section 6): a game record, the target person and the time of the filing in; an `ActivityCheck` out. Every verdict and every `why`, with the
// boundaries exact (idleMs, idleMs - 1, minCheckMs, minCheckMs - 1). Synthetic ids only.

const T0 = 1_800_000_000_000;
const SEC = 1000;
const MIN = 60_000;
const SETTINGS = { idleMs: 60_000, minCheckMs: 300_000 };
const canon = (s: string): string => s;

const seat = (seatId: string, subject: string | null, over: Partial<GameSeatRow> = {}): GameSeatRow => ({ seatId, handle: seatId.toUpperCase(), subject, bot: false, ...over });
const rec = (o: Partial<GameRow> = {}): GameRow => ({
  id: 'g1',
  roomId: 'room',
  scope: null,
  tags: {},
  startedAt: T0,
  endedAt: null,
  lastAt: T0,
  keepUntil: T0 + 7 * 86_400_000,
  seats: [seat('p1', 'sub-a'), seat('p2', 'sub-b')],
  events: [],
  cut: false,
  activity: true,
  waited: true,
  ...o,
});
const idle = (s: string, at: number, ms: number, connected = true): StoredGameEvent => ({ kind: 'idle', seat: s, ms, connected, at });
const out = (s: string, at: number, reason: 'conceded' | 'left' | 'timed_out' | 'forfeit' | 'lost' = 'left'): StoredGameEvent => ({ kind: 'out', seat: s, reason, at });
const down = (s: string, at: number): StoredGameEvent => ({ kind: 'disconnected', seat: s, at });
const up = (s: string, at: number, awayMs: number): StoredGameEvent => ({ kind: 'reconnected', seat: s, at, awayMs });
const check = (game: GameRow | null, to: number, who: string | null = 'sub-a') => computeActivityCheck(game, who, to, SETTINGS, canon);

describe('no game', () => {
  it('a report with no game: unclear, no_game, zeros, a window that is the filing time', () => {
    expect(check(null, T0 + 10 * MIN)).toEqual({
      verdict: 'unclear',
      why: 'no_game',
      idleStretches: 0,
      longestIdleMs: 0,
      awayMs: 0,
      playedMs: 0,
      window: { from: T0 + 10 * MIN, to: T0 + 10 * MIN },
    });
  });

  it('a person who is not in the record is no_game too', () => {
    expect(check(rec(), T0 + 10 * MIN, 'sub-zz')).toMatchObject({ verdict: 'unclear', why: 'no_game', playedMs: 0 });
  });

  it('a target that is not a person (null) is no_game', () => {
    expect(check(rec(), T0 + 10 * MIN, null)).toMatchObject({ verdict: 'unclear', why: 'no_game' });
  });

  it('a person who only joined after the filing time is not in the game yet: no_game', () => {
    const g = rec({ seats: [seat('p1', 'sub-a'), seat('p2', 'sub-b'), seat('p3', 'sub-c')], events: [{ kind: 'joined', seat: 'p3', at: T0 + 20 * MIN }] });
    expect(check(g, T0 + 10 * MIN, 'sub-c')).toMatchObject({ verdict: 'unclear', why: 'no_game' });
  });
});

describe('unclear: not tracked and too short', () => {
  it('an untracked record with nothing against the target is not_tracked, however long they played', () => {
    const r = check(rec({ activity: undefined }), T0 + 60 * MIN);
    expect(r).toMatchObject({ verdict: 'unclear', why: 'not_tracked', idleStretches: 0, playedMs: 60 * MIN });
  });

  it('a record with no activity flag at all is untracked', () => {
    const g = rec();
    delete g.activity;
    expect(check(g, T0 + 60 * MIN)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('never yields contradicts for an untracked record', () => {
    for (const mins of [5, 6, 30, 600]) expect(check(rec({ activity: undefined }), T0 + mins * MIN).verdict).not.toBe('contradicts');
  });

  it('a tracked record with one millisecond less than minCheckMs of play is too_short', () => {
    expect(check(rec(), T0 + SETTINGS.minCheckMs - 1)).toMatchObject({ verdict: 'unclear', why: 'too_short', playedMs: SETTINGS.minCheckMs - 1 });
  });

  it('exactly minCheckMs of play is enough: contradicts / active', () => {
    expect(check(rec(), T0 + SETTINGS.minCheckMs)).toMatchObject({ verdict: 'contradicts', why: 'active', playedMs: SETTINGS.minCheckMs });
  });

  it('a different minCheckMs moves the line', () => {
    const r = computeActivityCheck(rec(), 'sub-a', T0 + 90 * SEC, { idleMs: 60_000, minCheckMs: 60_000 }, canon);
    expect(r).toMatchObject({ verdict: 'contradicts', why: 'active' });
    expect(computeActivityCheck(rec(), 'sub-a', T0 + 59_999, { idleMs: 60_000, minCheckMs: 60_000 }, canon)).toMatchObject({ verdict: 'unclear', why: 'too_short' });
  });

  it('not_tracked wins over too_short', () => {
    expect(check(rec({ activity: undefined }), T0 + MIN)).toMatchObject({ why: 'not_tracked' });
  });
});

describe('supports: idle', () => {
  it('a stretch of exactly idleMs supports; one millisecond less does not', () => {
    const at = T0 + 2 * MIN;
    expect(check(rec({ events: [idle('p1', at, SETTINGS.idleMs)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, longestIdleMs: SETTINGS.idleMs });
    expect(check(rec({ events: [idle('p1', at, SETTINGS.idleMs - 1)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active', idleStretches: 0, longestIdleMs: 0 });
  });

  it('counts the stretches and the longest of them', () => {
    const events = [idle('p1', T0 + 1 * MIN, 61_000), idle('p1', T0 + 3 * MIN, 250_000), idle('p1', T0 + 8 * MIN, 90_000), idle('p1', T0 + 9 * MIN, 5_000)];
    expect(check(rec({ events }), T0 + 12 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 3, longestIdleMs: 250_000 });
  });

  it('supports even when the record is not tracked: the engine noted a stretch', () => {
    expect(check(rec({ activity: undefined, events: [idle('p1', T0 + MIN, 120_000)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('supports even when the play is too short', () => {
    expect(check(rec({ events: [idle('p1', T0 + 10 * SEC, 70_000)] }), T0 + 2 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle', playedMs: 2 * MIN });
  });

  it('only the target\'s stretches count, not the table\'s other people', () => {
    const g = rec({ events: [idle('p2', T0 + MIN, 300_000)] });
    expect(check(g, T0 + 10 * MIN, 'sub-a')).toMatchObject({ verdict: 'contradicts', idleStretches: 0 });
    expect(check(g, T0 + 10 * MIN, 'sub-b')).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
  });

  it('a stretch that starts after the filing time is not in the window', () => {
    expect(check(rec({ events: [idle('p1', T0 + 10 * MIN + 1, 120_000)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts', idleStretches: 0 });
    expect(check(rec({ events: [idle('p1', T0 + 10 * MIN, 120_000)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('a stretch of a seat the target never held is ignored (an unknown seat)', () => {
    expect(check(rec({ events: [idle('p9', T0 + MIN, 300_000)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts' });
  });
});

describe('supports: away (disconnected past a blip)', () => {
  it('away exactly idleMs supports; one millisecond less does not', () => {
    const d = T0 + 2 * MIN;
    expect(check(rec({ events: [down('p1', d), up('p1', d + 60_000, 60_000)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'away', awayMs: 60_000 });
    expect(check(rec({ events: [down('p1', d), up('p1', d + 59_999, 59_999)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active', awayMs: 59_999 });
  });

  it('adds up the time away: two absences of 40 s are 80 s', () => {
    const events = [down('p1', T0 + MIN), up('p1', T0 + MIN + 40_000, 40_000), down('p1', T0 + 4 * MIN), up('p1', T0 + 4 * MIN + 40_000, 40_000)];
    expect(check(rec({ events }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'away', awayMs: 80_000 });
  });

  it('a disconnect that is still open runs to the filing time', () => {
    const events = [down('p1', T0 + 5 * MIN)];
    expect(check(rec({ events }), T0 + 6 * MIN)).toMatchObject({ verdict: 'supports', why: 'away', awayMs: MIN });
    expect(check(rec({ events }), T0 + 5 * MIN + 59_999)).toMatchObject({ verdict: 'contradicts', awayMs: 59_999 });
  });

  it('a disconnect is cut at the filing time even when the reconnect comes later', () => {
    const events = [down('p1', T0 + 5 * MIN), up('p1', T0 + 9 * MIN, 4 * MIN)];
    expect(check(rec({ events }), T0 + 5 * MIN + 30_000)).toMatchObject({ awayMs: 30_000, verdict: 'contradicts' });
  });

  it('away is supported by the record whether or not it tracks activity', () => {
    expect(check(rec({ activity: undefined, events: [down('p1', T0 + MIN), up('p1', T0 + 3 * MIN, 2 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'away' });
  });

  it('the target\'s own away only', () => {
    const g = rec({ events: [down('p2', T0 + MIN), up('p2', T0 + 5 * MIN, 4 * MIN)] });
    expect(check(g, T0 + 10 * MIN, 'sub-a')).toMatchObject({ awayMs: 0 });
    expect(check(g, T0 + 10 * MIN, 'sub-b')).toMatchObject({ awayMs: 4 * MIN, why: 'away' });
  });

  it('a disconnect that ends with the seat going out counts until the out', () => {
    const g = rec({ events: [down('p1', T0 + MIN), out('p1', T0 + 3 * MIN, 'lost')] });
    expect(check(g, T0 + 10 * MIN)).toMatchObject({ awayMs: 2 * MIN, verdict: 'supports', why: 'away' });
  });
});

describe('supports: went out', () => {
  it.each([
    ['left', 'left'],
    ['timed_out', 'timed_out'],
    ['forfeit', 'left'],
  ] as const)('out by %s supports with why %s', (reason, why) => {
    expect(check(rec({ events: [out('p1', T0 + 4 * MIN, reason)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why });
  });

  it('out by conceded does not support (conceding is not leaving: they finished their game)', () => {
    expect(check(rec({ events: [out('p1', T0 + 6 * MIN, 'conceded')] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active', playedMs: 6 * MIN });
  });

  it('conceded clears nobody in an untracked record', () => {
    expect(check(rec({ activity: undefined, events: [out('p1', T0 + 10 * SEC, 'conceded')] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('a concede after the filing time is not in the window', () => {
    expect(check(rec({ events: [out('p1', T0 + 7 * MIN, 'conceded')] }), T0 + 6 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('only the targets own concede counts: the reporter conceding does not support a report against the other seat', () => {
    expect(check(rec({ events: [out('p1', T0 + 6 * MIN, 'conceded')] }), T0 + 10 * MIN, 'sub-b')).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('out by lost does not support', () => {
    expect(check(rec({ events: [out('p1', T0 + 6 * MIN, 'lost')] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active', playedMs: 6 * MIN });
  });

  it('a lost player who also left earlier is still a leaver: the first support wins', () => {
    expect(check(rec({ events: [out('p1', T0 + 2 * MIN, 'left'), { kind: 'joined', seat: 'p1', at: T0 + 3 * MIN }, out('p1', T0 + 6 * MIN, 'lost')] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'left' });
  });

  it.each(['host', 'vote', 'staff', 'server'] as const)('removed by %s does not support, and does not clear them either: unclear, removed', (how) => {
    const g = rec({ events: [{ kind: 'removed', seat: 'p1', how, at: T0 + 6 * MIN }] });
    expect(check(g, T0 + 10 * MIN)).toMatchObject({ verdict: 'unclear', why: 'removed', playedMs: 6 * MIN });
  });

  it('leaving supports even in an untracked record and before minCheckMs of play', () => {
    expect(check(rec({ activity: undefined, events: [out('p1', T0 + 10 * SEC, 'left')] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'left', playedMs: 10 * SEC });
  });

  it('an out after the filing time is not in the window', () => {
    expect(check(rec({ events: [out('p1', T0 + 7 * MIN, 'left')] }), T0 + 6 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active' });
    expect(check(rec({ events: [out('p1', T0 + 6 * MIN, 'left')] }), T0 + 6 * MIN)).toMatchObject({ verdict: 'supports', why: 'left' });
  });

  it('left then back in (a rejoin) is still a person who left', () => {
    const g = rec({ events: [out('p1', T0 + 2 * MIN, 'left'), { kind: 'joined', seat: 'p1', at: T0 + 3 * MIN }] });
    expect(check(g, T0 + 20 * MIN)).toMatchObject({ verdict: 'supports', why: 'left' });
  });
});

describe('why picks the strongest reason: left or timed out, then idle, then away', () => {
  const events = (): StoredGameEvent[] => [idle('p1', T0 + MIN, 120_000), down('p1', T0 + 5 * MIN), up('p1', T0 + 7 * MIN, 2 * MIN)];
  it('idle beats away', () => {
    expect(check(rec({ events: events() }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1, awayMs: 2 * MIN });
  });

  it('left beats idle and away', () => {
    expect(check(rec({ events: [...events(), out('p1', T0 + 8 * MIN, 'left')] }), T0 + 10 * MIN)).toMatchObject({ why: 'left' });
  });

  it('timed_out beats idle and away', () => {
    expect(check(rec({ events: [...events(), out('p1', T0 + 8 * MIN, 'timed_out')] }), T0 + 10 * MIN)).toMatchObject({ why: 'timed_out' });
  });

  it('with two endings the first one by time names the why', () => {
    const g = rec({ events: [out('p1', T0 + 2 * MIN, 'timed_out'), { kind: 'joined', seat: 'p1', at: T0 + 3 * MIN }, out('p1', T0 + 4 * MIN, 'left')] });
    expect(check(g, T0 + 10 * MIN)).toMatchObject({ why: 'timed_out' });
  });

  it('away alone is away', () => {
    expect(check(rec({ events: [down('p1', T0 + MIN), up('p1', T0 + 3 * MIN, 2 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ why: 'away' });
  });
});

describe('the window and what was played', () => {
  it('the window runs from the start of the game to the filing time', () => {
    expect(check(rec(), T0 + 8 * MIN).window).toEqual({ from: T0, to: T0 + 8 * MIN });
  });

  it('a person who joined mid-game starts at the join', () => {
    const g = rec({ seats: [seat('p1', 'sub-a'), seat('p2', 'sub-b'), seat('p3', 'sub-c')], events: [{ kind: 'joined', seat: 'p3', at: T0 + 4 * MIN }] });
    expect(check(g, T0 + 10 * MIN, 'sub-c')).toMatchObject({ window: { from: T0 + 4 * MIN, to: T0 + 10 * MIN }, playedMs: 6 * MIN, verdict: 'contradicts' });
    expect(check(g, T0 + 8 * MIN, 'sub-c')).toMatchObject({ playedMs: 4 * MIN, verdict: 'unclear', why: 'too_short' });
  });

  it('a person who took a seat from another starts when the other was replaced', () => {
    const g = rec({
      seats: [seat('p1', 'sub-a'), seat('p2', 'sub-n', { held: [{ subject: 'sub-b', handle: 'B', until: T0 + 3 * MIN }] })],
      events: [{ kind: 'joined', seat: 'p2', at: T0 + 3 * MIN }],
    });
    expect(check(g, T0 + 10 * MIN, 'sub-n')).toMatchObject({ window: { from: T0 + 3 * MIN, to: T0 + 10 * MIN }, playedMs: 7 * MIN });
    // The one who was replaced held the seat from the start up to the swap.
    expect(check(g, T0 + 10 * MIN, 'sub-b')).toMatchObject({ window: { from: T0, to: T0 + 10 * MIN }, playedMs: 3 * MIN, verdict: 'unclear', why: 'too_short' });
  });

  it('a stretch of the earlier holder is theirs, not the newcomer\'s', () => {
    const g = rec({
      seats: [seat('p1', 'sub-a'), seat('p2', 'sub-n', { held: [{ subject: 'sub-b', handle: 'B', until: T0 + 6 * MIN }] })],
      events: [idle('p2', T0 + 2 * MIN, 200_000), { kind: 'joined', seat: 'p2', at: T0 + 6 * MIN }, idle('p2', T0 + 8 * MIN, 5_000)],
    });
    expect(check(g, T0 + 20 * MIN, 'sub-b')).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
    expect(check(g, T0 + 20 * MIN, 'sub-n')).toMatchObject({ verdict: 'contradicts', idleStretches: 0, playedMs: 14 * MIN });
  });

  it('a stretch that began under one holder counts for them even when it ran past the swap', () => {
    const g = rec({
      seats: [seat('p1', 'sub-a'), seat('p2', 'sub-n', { held: [{ subject: 'sub-b', handle: 'B', until: T0 + 6 * MIN }] })],
      events: [idle('p2', T0 + 5 * MIN, 120_000), { kind: 'joined', seat: 'p2', at: T0 + 6 * MIN }],
    });
    expect(check(g, T0 + 20 * MIN, 'sub-b')).toMatchObject({ idleStretches: 1 });
    expect(check(g, T0 + 20 * MIN, 'sub-n')).toMatchObject({ idleStretches: 0 });
  });

  it('time as a bot played the seat is not played time', () => {
    const g = rec({ events: [{ kind: 'bot_took_over', seat: 'p1', cause: 'other', at: T0 + 2 * MIN }, { kind: 'seat_reclaimed', seat: 'p1', at: T0 + 5 * MIN }] });
    expect(check(g, T0 + 10 * MIN)).toMatchObject({ playedMs: 7 * MIN, verdict: 'contradicts' });
  });

  it('a bot that still plays the seat at the filing time takes the rest of the window', () => {
    const g = rec({ events: [{ kind: 'bot_took_over', seat: 'p1', cause: 'other', at: T0 + 2 * MIN }] });
    expect(check(g, T0 + 10 * MIN)).toMatchObject({ playedMs: 2 * MIN, verdict: 'unclear', why: 'too_short' });
  });

  it('time after going out is not played time, and a rejoin starts it again', () => {
    const g = rec({ events: [out('p1', T0 + 2 * MIN, 'conceded'), { kind: 'joined', seat: 'p1', at: T0 + 6 * MIN }] });
    expect(check(g, T0 + 10 * MIN)).toMatchObject({ playedMs: 6 * MIN });
    expect(check(rec({ events: [{ kind: 'removed', seat: 'p1', how: 'host', at: T0 + 2 * MIN }] }), T0 + 10 * MIN)).toMatchObject({ playedMs: 2 * MIN, verdict: 'unclear', why: 'removed' });
  });

  it('the game ending before the filing time ends the play', () => {
    const g = rec({ endedAt: T0 + 20 * MIN, lastAt: T0 + 20 * MIN });
    expect(check(g, T0 + 60 * MIN)).toMatchObject({ playedMs: 20 * MIN, window: { from: T0, to: T0 + 60 * MIN } });
  });

  it('a stint and a filing time that are the wrong way round read as no play, never negative', () => {
    const g = rec({ seats: [seat('p1', 'sub-a'), seat('p2', 'sub-b')] });
    expect(check(g, T0 - 5 * MIN).playedMs).toBe(0);
  });

  it('the same person in two seats plays both stints', () => {
    const g = rec({ seats: [seat('p1', 'sub-a'), seat('p2', 'sub-a')] });
    expect(check(g, T0 + 10 * MIN).playedMs).toBe(20 * MIN);
  });

  it('a canonical map merges aliases: the target is found under any of their subject ids', () => {
    const g = rec({ seats: [seat('p1', 'sub-alias'), seat('p2', 'sub-b')] });
    const merged = (s: string): string => (s === 'sub-alias' ? 'sub-a' : s);
    expect(computeActivityCheck(g, 'sub-a', T0 + 10 * MIN, SETTINGS, merged)).toMatchObject({ verdict: 'contradicts', playedMs: 10 * MIN });
  });
});

describe('purity', () => {
  it('does not change the record it reads', () => {
    const g = rec({ events: [idle('p1', T0 + MIN, 90_000), down('p1', T0 + 5 * MIN), out('p1', T0 + 7 * MIN, 'left')] });
    const before = JSON.stringify(g);
    check(g, T0 + 10 * MIN);
    seatActivity(g, 'p1', T0 + 10 * MIN, SETTINGS);
    expect(JSON.stringify(g)).toBe(before);
  });

  it('gives the same answer twice', () => {
    const g = rec({ events: [idle('p1', T0 + MIN, 90_000)] });
    expect(check(g, T0 + 10 * MIN)).toEqual(check(g, T0 + 10 * MIN));
  });
});

describe('connectedThrough: did a disconnect overlap a stretch', () => {
  const events = [down('p1', T0 + 10 * SEC), up('p1', T0 + 30 * SEC, 20 * SEC)];
  it('a stretch with no disconnect is connected', () => {
    expect(connectedThrough([], 'p1', T0, T0 + MIN)).toBe(true);
  });

  it('a stretch that overlaps the disconnect is not', () => {
    expect(connectedThrough(events, 'p1', T0, T0 + MIN)).toBe(false);
    expect(connectedThrough(events, 'p1', T0 + 20 * SEC, T0 + 5 * MIN)).toBe(false);
    expect(connectedThrough(events, 'p1', T0 + 15 * SEC, T0 + 16 * SEC)).toBe(false);
  });

  it('a stretch before or after it is connected, the boundaries touching only', () => {
    expect(connectedThrough(events, 'p1', T0, T0 + 10 * SEC)).toBe(true);
    expect(connectedThrough(events, 'p1', T0 + 30 * SEC, T0 + 2 * MIN)).toBe(true);
    expect(connectedThrough(events, 'p1', T0, T0 + 10 * SEC + 1)).toBe(false);
  });

  it('a disconnect that is still open overlaps everything after it', () => {
    expect(connectedThrough([down('p1', T0 + 10 * SEC)], 'p1', T0 + 5 * MIN, T0 + 6 * MIN)).toBe(false);
    expect(connectedThrough([down('p1', T0 + 10 * SEC)], 'p1', T0, T0 + 10 * SEC)).toBe(true);
  });

  it('another seat\'s disconnect is not this seat\'s', () => {
    expect(connectedThrough(events, 'p2', T0, T0 + MIN)).toBe(true);
  });
});

describe('seatActivity: the per-seat summary', () => {
  const g = rec({
    events: [
      idle('p1', T0 + MIN, 90_000),
      idle('p1', T0 + 4 * MIN, 150_000),
      idle('p1', T0 + 8 * MIN, 30_000),
      down('p1', T0 + 10 * MIN),
      up('p1', T0 + 10 * MIN + 45_000, 45_000),
      down('p1', T0 + 12 * MIN),
      up('p1', T0 + 12 * MIN + 20_000, 20_000),
    ],
    seats: [seat('p1', 'sub-a', { blips: 3 }), seat('p2', 'sub-b'), seat('b1', null, { bot: true })],
  });

  it('counts the stretches of at least idleMs, the longest, the total, the disconnects, the time away, the blips and the play', () => {
    expect(seatActivity(g, 'p1', T0 + 30 * MIN, SETTINGS)).toEqual({
      tracked: true,
      idleStretches: 2,
      longestIdleMs: 150_000,
      totalIdleMs: 240_000,
      disconnects: 2,
      awayMs: 65_000,
      blips: 3,
      playedMs: 30 * MIN,
    });
  });

  it('a seat nobody disturbed is all zeros and the whole time played', () => {
    expect(seatActivity(g, 'p2', T0 + 30 * MIN, SETTINGS)).toEqual({ tracked: true, idleStretches: 0, longestIdleMs: 0, totalIdleMs: 0, disconnects: 0, awayMs: 0, blips: 0, playedMs: 30 * MIN });
  });

  it('says whether the record tracks activity', () => {
    expect(seatActivity({ ...g, activity: undefined }, 'p2', T0 + MIN, SETTINGS)?.tracked).toBe(false);
  });

  // Final review minor 5: `tracked` is the check's own expression: kit mode needs a seen `waiting` call, and a record cut at the event cap proves nothing.
  const TRACKED_CASES: Array<[string, Partial<GameRow>, boolean]> = [
    ['kit mode, waiting seen', { activity: true, waited: true }, true],
    ['kit mode, no waiting call ever seen (waited absent)', { activity: true, waited: undefined }, false],
    ['engine mode', { activity: 'engine', waited: undefined }, true],
    ['untracked', { activity: undefined, waited: true }, false],
    ['kit mode, waiting seen, cut', { activity: true, waited: true, cut: true }, false],
    ['engine mode, cut', { activity: 'engine', cut: true }, false],
  ];
  it.each(TRACKED_CASES)('tracked is %s: %s', (_name, over, want) => {
    const r = rec({ ...over });
    expect(seatActivity(r, 'p2', T0 + 10 * MIN, SETTINGS)?.tracked).toBe(want);
    // the same answer as the check: a tracked record that played long enough contradicts, an untracked one is not_tracked
    const c = check(r, T0 + 10 * MIN, 'sub-b');
    expect(c.why === 'not_tracked').toBe(!want);
  });

  it('a bot\'s seat and a seat the record does not have have none', () => {
    expect(seatActivity(g, 'b1', T0 + MIN, SETTINGS)).toBeNull();
    expect(seatActivity(g, 'p9', T0 + MIN, SETTINGS)).toBeNull();
  });

  it('is for the holder now only: an earlier holder\'s stretches are not theirs', () => {
    const swapped = rec({
      seats: [seat('p1', 'sub-n', { held: [{ subject: 'sub-a', handle: 'A', until: T0 + 5 * MIN }] }), seat('p2', 'sub-b')],
      events: [idle('p1', T0 + MIN, 120_000), { kind: 'joined', seat: 'p1', at: T0 + 5 * MIN }],
    });
    expect(seatActivity(swapped, 'p1', T0 + 10 * MIN, SETTINGS)).toMatchObject({ idleStretches: 0, playedMs: 5 * MIN });
  });
});

describe('a bot that took the seat over (fix round 1: an end state guards contradicts)', () => {
  const bot = (cause: 'left' | 'conceded' | 'away' | 'host' | 'other', at: number): StoredGameEvent => ({ kind: 'bot_took_over', seat: 'p1', cause, at });

  it.each([
    ['left', 'left'],
    ['away', 'away'],
    ['host', 'away'],
  ] as const)('a bot there because of %s supports, why %s', (cause, why) => {
    expect(check(rec({ events: [bot(cause, T0 + 7 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why });
  });

  it('a bot there for another reason supports nothing: the play before it still counts', () => {
    expect(check(rec({ events: [bot('other', T0 + 7 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active', playedMs: 7 * MIN });
  });

  it('supports whether the record tracks activity or not, and even when the person took the seat back', () => {
    const events: StoredGameEvent[] = [bot('away', T0 + MIN), { kind: 'seat_reclaimed', seat: 'p1', at: T0 + 3 * MIN }];
    expect(check(rec({ activity: undefined, events }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'away' });
    expect(check(rec({ events }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'away' });
  });

  it('a takeover after the filing time is not in the window, and another seat\'s is not the target\'s', () => {
    expect(check(rec({ events: [bot('left', T0 + 11 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts' });
    expect(check(rec({ events: [{ kind: 'bot_took_over', seat: 'p2', cause: 'left', at: T0 + MIN }] }), T0 + 10 * MIN, 'sub-a')).toMatchObject({ verdict: 'contradicts' });
  });

  it('the strongest reason wins: out, then idle, then the bot that came because they were gone', () => {
    expect(check(rec({ events: [bot('away', T0 + MIN), idle('p1', T0 + 2 * MIN, 90_000)] }), T0 + 10 * MIN)).toMatchObject({ why: 'idle' });
    expect(check(rec({ events: [bot('left', T0 + MIN), idle('p1', T0 + 2 * MIN, 90_000)] }), T0 + 10 * MIN)).toMatchObject({ why: 'left' });
    expect(check(rec({ events: [bot('away', T0 + MIN), out('p1', T0 + 2 * MIN, 'timed_out')] }), T0 + 10 * MIN)).toMatchObject({ why: 'timed_out' });
  });

  it('a bot of the earlier holder of the chair is not the newcomer\'s', () => {
    const g = rec({
      seats: [seat('p1', 'sub-n', { held: [{ subject: 'sub-a', handle: 'A', until: T0 + 6 * MIN }] }), seat('p2', 'sub-b')],
      events: [bot('left', T0 + 2 * MIN), { kind: 'joined', seat: 'p1', at: T0 + 6 * MIN }],
    });
    expect(check(g, T0 + 20 * MIN, 'sub-a')).toMatchObject({ verdict: 'supports', why: 'left' });
    expect(check(g, T0 + 20 * MIN, 'sub-n')).toMatchObject({ verdict: 'contradicts' });
  });
});

describe('removed inside the window: the moderator reads the record', () => {
  const removed = (how: 'host' | 'vote' | 'staff' | 'server', at: number): StoredGameEvent => ({ kind: 'removed', seat: 'p1', how, at });

  it('is unclear, removed, however long they played and whatever the tracking', () => {
    for (const how of ['host', 'vote', 'staff', 'server'] as const) {
      expect(check(rec({ events: [removed(how, T0 + 30 * MIN)] }), T0 + 40 * MIN), how).toMatchObject({ verdict: 'unclear', why: 'removed', playedMs: 30 * MIN });
    }
    expect(check(rec({ activity: undefined, events: [removed('vote', T0 + 30 * MIN)] }), T0 + 40 * MIN)).toMatchObject({ verdict: 'unclear', why: 'removed' });
  });

  it('what supports the report still wins over it', () => {
    expect(check(rec({ events: [idle('p1', T0 + MIN, 90_000), removed('host', T0 + 6 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle' });
    expect(check(rec({ events: [removed('host', T0 + 6 * MIN), out('p1', T0 + 7 * MIN, 'left')] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', why: 'left' });
  });

  it('a removal after the filing time, or of another seat, is not in the window', () => {
    expect(check(rec({ events: [removed('vote', T0 + 11 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'contradicts' });
    expect(check(rec({ events: [{ kind: 'removed', seat: 'p2', how: 'vote', at: T0 + MIN }] }), T0 + 10 * MIN, 'sub-a')).toMatchObject({ verdict: 'contradicts' });
  });

  it('a removal that was undone by a rejoin still stands: they were removed inside the window', () => {
    expect(check(rec({ events: [removed('host', T0 + 2 * MIN), { kind: 'joined', seat: 'p1', at: T0 + 3 * MIN }] }), T0 + 20 * MIN)).toMatchObject({ verdict: 'unclear', why: 'removed' });
  });
});

describe('the data must be complete before anything clears a player', () => {
  it('a record that was cut at the event cap never says contradicts: unclear, not_tracked', () => {
    expect(check(rec({ cut: true }), T0 + 30 * MIN)).toMatchObject({ verdict: 'unclear', why: 'not_tracked', playedMs: 30 * MIN });
    expect(check(rec({ cut: false }), T0 + 30 * MIN)).toMatchObject({ verdict: 'contradicts' });
  });

  it('a cut record still supports from what it did keep', () => {
    expect(check(rec({ cut: true, events: [idle('p1', T0 + MIN, 90_000)] }), T0 + 30 * MIN)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('a kit-measured record the kit never heard a waiting call for is not_tracked', () => {
    expect(check(rec({ waited: undefined }), T0 + 30 * MIN)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
    expect(check(rec(), T0 + 30 * MIN)).toMatchObject({ verdict: 'contradicts' });
  });

  it('an engine-measured record needs no waiting calls: the engine vouches', () => {
    expect(check(rec({ activity: 'engine', waited: undefined }), T0 + 30 * MIN)).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('an engine-measured record that was cut is not_tracked too', () => {
    expect(check(rec({ activity: 'engine', waited: undefined, cut: true }), T0 + 30 * MIN)).toMatchObject({ verdict: 'unclear', why: 'not_tracked' });
  });

  it('the order is: supports, removed, not tracked, too short, contradicts', () => {
    const removed: StoredGameEvent = { kind: 'removed', seat: 'p1', how: 'vote', at: T0 + MIN };
    expect(check(rec({ cut: true, events: [removed] }), T0 + 30 * MIN)).toMatchObject({ why: 'removed' });
    expect(check(rec({ cut: true }), T0 + MIN)).toMatchObject({ why: 'not_tracked' });
    expect(check(rec(), T0 + MIN)).toMatchObject({ why: 'too_short' });
  });
});

describe('analyseActivity: what is still open at the filing, and the settle window', () => {
  const a = (g: GameRow, to: number, awayUntil?: number, who = 'sub-a') => analyseActivity(g, who, to, SETTINGS, canon, awayUntil);

  it('computeActivityCheck is its check, and never pending', () => {
    const g = rec({ events: [down('p1', T0 + 9 * MIN)] });
    expect(a(g, T0 + 10 * MIN).check).toEqual(check(g, T0 + 10 * MIN));
    expect(check(g, T0 + 10 * MIN).verdict).not.toBe('pending');
  });

  it('says a disconnect is open at the filing, of any length, and a closed one is not', () => {
    expect(a(rec({ events: [down('p1', T0 + 10 * MIN - 10 * SEC)] }), T0 + 10 * MIN).openAway).toBe(true);
    expect(a(rec({ events: [down('p1', T0 + MIN), up('p1', T0 + 2 * MIN, MIN)] }), T0 + 10 * MIN).openAway).toBe(false);
    expect(a(rec(), T0 + 10 * MIN).openAway).toBe(false);
  });

  it('a disconnect of another seat or of the earlier holder is not the target\'s', () => {
    expect(a(rec({ events: [down('p2', T0 + MIN)] }), T0 + 10 * MIN).openAway).toBe(false);
  });

  it('a disconnect open at the filing is measured up to awayUntil when it is given: 10 s then, 100 s once settled', () => {
    const g = rec({ events: [down('p1', T0 + 10 * MIN - 10 * SEC)] });
    expect(a(g, T0 + 10 * MIN).check).toMatchObject({ verdict: 'contradicts', awayMs: 10 * SEC });
    expect(a(g, T0 + 10 * MIN, T0 + 10 * MIN + 90 * SEC).check).toMatchObject({ verdict: 'supports', why: 'away', awayMs: 100 * SEC });
  });

  it('a reconnect that came after the filing closes it where it happened', () => {
    const g = rec({ events: [down('p1', T0 + 10 * MIN - 10 * SEC), up('p1', T0 + 10 * MIN + 20 * SEC, 30 * SEC)] });
    expect(a(g, T0 + 10 * MIN, T0 + 10 * MIN + 90 * SEC).check).toMatchObject({ verdict: 'contradicts', awayMs: 30 * SEC });
    // seen at the filing it was still open and 10 s old
    expect(a(g, T0 + 10 * MIN).check).toMatchObject({ awayMs: 10 * SEC });
  });

  it('a disconnect that began after the filing time is never counted, whatever awayUntil says', () => {
    const g = rec({ events: [down('p1', T0 + 10 * MIN + SEC)] });
    expect(a(g, T0 + 10 * MIN, T0 + 20 * MIN).check).toMatchObject({ awayMs: 0, verdict: 'contradicts' });
  });

  it('what the person did after the filing (going out, idle from later) is not read: only awayUntil reaches past it', () => {
    const g = rec({ events: [out('p1', T0 + 10 * MIN + SEC, 'left'), idle('p1', T0 + 10 * MIN + SEC, 120_000)] });
    expect(a(g, T0 + 10 * MIN, T0 + 20 * MIN).check).toMatchObject({ verdict: 'contradicts' });
  });

  it('an idle stretch that began before the filing counts when it was recorded after it', () => {
    const g = rec({ events: [idle('p1', T0 + 10 * MIN - 30 * SEC, 70_000)] });
    expect(a(g, T0 + 10 * MIN).check).toMatchObject({ verdict: 'supports', why: 'idle', idleStretches: 1 });
  });

  it('awayUntil is cut by the end of the game and by the seat going out', () => {
    const ended = rec({ endedAt: T0 + 10 * MIN + 20 * SEC, events: [down('p1', T0 + 10 * MIN - 10 * SEC)] });
    expect(a(ended, T0 + 10 * MIN, T0 + 20 * MIN).check).toMatchObject({ awayMs: 30 * SEC });
    const gone = rec({ events: [down('p1', T0 + 10 * MIN - 10 * SEC), out('p1', T0 + 10 * MIN + 40 * SEC, 'lost')] });
    expect(a(gone, T0 + 10 * MIN, T0 + 20 * MIN).check).toMatchObject({ awayMs: 50 * SEC });
  });
});

describe('the threshold the check was made with', () => {
  it('carries idleMs from the settings on every check made from a record, whatever the verdict', () => {
    const tracked = rec();
    expect(check(tracked, T0 + 22 * MIN)).toMatchObject({ verdict: 'contradicts', idleMs: 60_000 });
    expect(check(rec({ events: [out('p1', T0 + 6 * MIN)] }), T0 + 10 * MIN)).toMatchObject({ verdict: 'supports', idleMs: 60_000 });
    expect(check(rec({ activity: undefined }), T0 + 10 * MIN)).toMatchObject({ verdict: 'unclear', why: 'not_tracked', idleMs: 60_000 });
    expect(check(rec(), T0 + MIN)).toMatchObject({ verdict: 'unclear', why: 'too_short', idleMs: 60_000 });
  });

  it('is the setting in force, not a default: 30 s reads 30 000', () => {
    expect(computeActivityCheck(rec(), 'sub-a', T0 + 22 * MIN, { idleMs: 30_000, minCheckMs: 300_000 }, canon)).toMatchObject({ idleMs: 30_000 });
  });

  it('a check with no game has none (there is no threshold to speak of)', () => {
    expect(check(null, T0 + MIN)).not.toHaveProperty('idleMs');
  });
});

describe('the check can disagree: supportIdleMs and conceding (automatic settling design, section 3)', () => {
  const S = { ...SETTINGS, supportIdleMs: 180_000 };
  const at = (events: StoredGameEvent[], over: Partial<GameRow> = {}) => computeActivityCheck(rec({ events, ...over }), 'sub-a', T0 + 20 * MIN, S, canon);
  const down = (when: number): StoredGameEvent => ({ kind: 'disconnected', seat: 'p1', at: when });
  const up = (when: number, awayMs: number): StoredGameEvent => ({ kind: 'reconnected', seat: 'p1', awayMs, at: when });

  it.each([
    ['one minute-long wait is some waiting, not enough to say', [60_000], 'unclear', 'idle'],
    ['one millisecond under the threshold in all', [90_000, 89_999], 'unclear', 'idle'],
    ['exactly the threshold in one stretch', [180_000], 'supports', 'idle'],
    ['exactly the threshold over several stretches', [60_000, 60_000, 60_000], 'supports', 'idle'],
    ['a stretch under idleMs never counts', [59_999, 59_999, 59_999, 59_999], 'contradicts', 'active'],
  ] as const)('%s', (_name, stretches, verdict, why) => {
    const events = stretches.map((ms, i) => idle('p1', T0 + (i + 1) * 4 * MIN, ms));
    expect(at(events)).toMatchObject({ verdict, why });
  });

  it('time away uses the same threshold, and adds to the waiting', () => {
    expect(at([down(T0 + MIN), up(T0 + 2.5 * MIN, 90_000)])).toMatchObject({ verdict: 'unclear', why: 'away', awayMs: 90_000 });
    expect(at([down(T0 + MIN), up(T0 + 4 * MIN, 180_000)])).toMatchObject({ verdict: 'supports', why: 'away' });
    expect(at([down(T0 + MIN), up(T0 + 2.5 * MIN, 90_000), idle('p1', T0 + 6 * MIN, 90_000)])).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('some waiting is unclear even in a record that is not tracked, and a removal still says so first', () => {
    expect(at([idle('p1', T0 + 4 * MIN, 60_000)], { activity: undefined })).toMatchObject({ verdict: 'unclear', why: 'idle' });
    expect(at([idle('p1', T0 + 4 * MIN, 60_000), { kind: 'removed', seat: 'p1', how: 'host', at: T0 + 6 * MIN }])).toMatchObject({ verdict: 'unclear', why: 'removed' });
  });

  it('conceding after playing is not leaving', () => {
    expect(at([out('p1', T0 + 8 * MIN, 'conceded')])).toMatchObject({ verdict: 'contradicts', why: 'active', playedMs: 8 * MIN });
    expect(at([{ kind: 'bot_took_over', seat: 'p1', cause: 'conceded', at: T0 + 8 * MIN }])).toMatchObject({ verdict: 'contradicts', why: 'active' });
  });

  it('conceding clears nobody: too little play is unclear, and waiting before it still counts', () => {
    expect(at([out('p1', T0 + MIN, 'conceded')])).toMatchObject({ verdict: 'unclear', why: 'too_short' });
    expect(at([idle('p1', T0 + 2 * MIN, 200_000), out('p1', T0 + 8 * MIN, 'conceded')])).toMatchObject({ verdict: 'supports', why: 'idle' });
  });

  it('leaving, timing out and forfeiting still support at once', () => {
    for (const r of ['left', 'timed_out', 'forfeit'] as const) expect(at([out('p1', T0 + MIN, r)])).toMatchObject({ verdict: 'supports' });
  });

  it('without the setting the threshold is idleMs, as before', () => {
    expect(computeActivityCheck(rec({ events: [idle('p1', T0 + 4 * MIN, 60_000)] }), 'sub-a', T0 + 20 * MIN, SETTINGS, canon)).toMatchObject({ verdict: 'supports', why: 'idle' });
  });
});
