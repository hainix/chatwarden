import type { GameRecordView, GameSeatView, StoredGameEvent } from '../src/types.js';
import { MINUTE } from './world.js';
import type { HubWorld } from './world.js';

// Realistic game records for the hub's tests. `richGame` plays one table on the REAL kit (cw.games over the real staff routes): a ranked game of eight people and a bot, with a removal vote, a host's removal, a concession, a
// timeout, a bot taking a seat over and the person taking it back, short drops, and activity tracked. `fakeRecord` is a record body to answer a request with, for the cases the kit cannot produce on demand (an
// erased seat, a chair that changed hands, an outcome from a newer kit). Synthetic names only.

export const NAMES = ['Mallory', 'Ann', 'Bea', 'Cal', 'Dev', 'Eli', 'Fay', 'Gus'] as const;

export interface RichGame {
  id: string;
  room: string;
  /** The canonical staff ref of the person in each seat (p1..p8). */
  subjects: Record<string, string>;
  /** The chat snapshots the kit took at the vote and at the removal. */
  snapshots: { vote: string; removed: string };
}

/** Seats `NAMES.length` people (p1..p8) in a room (the first tagged `mode: ranked`). */
export function seatTable(w: HubWorld, room: string, prefix = 'gk', handles: Record<string, string> = {}): Record<string, string> {
  const subjects: Record<string, string> = {};
  NAMES.forEach((name, i) => {
    const seat = `p${i + 1}`;
    w.cw.rooms.seat(room, seat, { clientKey: `${prefix}-${room}-${seat}` }, handles[seat] ?? name, i === 0 ? { mode: 'ranked' } : undefined);
    subjects[seat] = w.cw.rooms.subjectAt(room, seat) as string;
  });
  return subjects;
}

/**
 * One whole game. p1 hosts and wins; p2 is voted out (the vote is p1's, p4 never votes); p3 drops and a bot plays the seat; p4 is removed by the host; p5 times out; p6 concedes; p7 leaves; p8 loses the seat to a bot and takes it
 * back. p4 had two short drops. Chat at the vote and at the removal. The game has ended.
 */
export function richGame(w: HubWorld, o: { id?: string; room?: string; end?: boolean; handles?: Record<string, string> } = {}): RichGame {
  const room = o.room ?? 'ranked-room-7';
  const subjects = seatTable(w, room, 'gk', o.handles);
  const id = w.cw.games.start(room, { id: o.id ?? 'game-rich-1', bots: [{ seatId: 'b1', handle: 'Botty' }], activity: true });
  if (id === null) throw new Error('start refused');
  const note = (event: Parameters<HubWorld['cw']['games']['note']>[1], after = MINUTE): void => {
    w.clock.t += after;
    if (!w.cw.games.note(room, event)) throw new Error(`note refused: ${JSON.stringify(event)}`);
  };
  w.cw.games.waiting(room, []);
  w.cw.chat.accept(room, 'p1', 'gg everyone');
  w.cw.chat.accept(room, 'p2', 'nothing rude from me');
  // a line the term list blocks (a synthetic term): the captured chat keeps it, hidden until a moderator shows it
  w.cw.chat.accept(room, 'p4', 'you are all zorbak');
  note({ kind: 'disconnected', seat: 'p4' }, 2 * MINUTE);
  note({ kind: 'reconnected', seat: 'p4' }, 5000);
  note({ kind: 'disconnected', seat: 'p4' }, MINUTE);
  note({ kind: 'reconnected', seat: 'p4' }, 4000);
  w.cw.chat.accept(room, 'p3', 'where did he go');
  note({ kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3', 'p4'], reason: 'afk' });
  note({ kind: 'ballot', vote: 'v1', seat: 'p1', allow: true }, 8000);
  note({ kind: 'ballot', vote: 'v1', seat: 'p3', allow: true }, 4000);
  note({ kind: 'vote_ended', vote: 'v1', result: 'passed' }, 3000);
  w.cw.chat.accept(room, 'p5', 'bye then');
  note({ kind: 'removed', seat: 'p2', how: 'vote', reason: 'afk' }, 1000);
  note({ kind: 'bot_took_over', seat: 'p3', cause: 'away' }, MINUTE);
  note({ kind: 'removed', seat: 'p4', how: 'host', by: 'p1', reason: 'abuse' }, MINUTE);
  note({ kind: 'out', seat: 'p5', reason: 'timed_out' }, MINUTE);
  note({ kind: 'out', seat: 'p6', reason: 'conceded' }, MINUTE);
  note({ kind: 'out', seat: 'p7', reason: 'left' }, MINUTE);
  note({ kind: 'bot_took_over', seat: 'p8', cause: 'left' }, MINUTE);
  note({ kind: 'seat_reclaimed', seat: 'p8' }, MINUTE);
  if (o.end !== false) {
    w.clock.t += 2 * MINUTE;
    w.cw.games.end(room, { winners: ['p1'] });
  }
  const events = (w.cw.games.get(id)?.events ?? []) as Array<{ kind: string; snapshot?: string | null }>;
  const snap = (kind: string): string => events.find((e) => e.kind === kind)?.snapshot ?? '';
  return { id, room, subjects, snapshots: { vote: snap('vote_started'), removed: snap('removed') } };
}

const T0 = 1_800_000_000_000;
export const at = (seconds: number): number => T0 + seconds * 1000;

export const seat = (seatId: string, more: Partial<GameSeatView> = {}): GameSeatView => ({
  seatId,
  handle: `Handle${seatId}`,
  person: `ref_${seatId}`,
  bot: false,
  blips: 0,
  won: false,
  erased: false,
  outcome: 'played',
  ...more,
});

/** A record body as `GET /games/:id` sends it, to answer a request with. */
export function fakeRecord(o: { seats: GameSeatView[]; events?: StoredGameEvent[] } & Partial<Omit<GameRecordView, 'seats' | 'events'>>): GameRecordView {
  const { seats, events = [], ...rest } = o;
  return { id: 'fake-1', roomId: 'fake-room', tags: {}, startedAt: at(0), endedAt: at(600), lastAt: at(600), cut: false, seats, events, ...rest };
}

/** Answers `GET /games/:id` with a record of the test's own making. */
export function answerWith(w: HubWorld, record: GameRecordView): void {
  w.intercept.fn = (req) => (req.method === 'GET' && req.path === `/games/${record.id}` ? { status: 200, body: { game: record } } : undefined);
}
