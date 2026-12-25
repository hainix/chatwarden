import { MemoryStore } from '@chatwarden/store-memory';
import type { ChatwardenOptions } from '../src/chatwarden.js';
import type { GameSettings } from '../src/games.js';
import type { GameRow, Store, SubjectId } from '../src/types.js';
import { world } from './reportingWorld.js';

// A kit over a MemoryStore with a fake clock and a table of people, for the game record tests (`cw.games`). Synthetic names only.

export { DAY, HOUR, MIN, NOW } from './reportingWorld.js';

export const NAMES = ['Zorbak', 'Vlemmo', 'Quissel', 'Drakkuun', 'Fenrisk', 'Tarvo', 'Snerp', 'Glarn'];

export interface GamesWorldOptions extends Partial<ChatwardenOptions> {
  games?: GameSettings;
}

export async function gworld(opts: GamesWorldOptions = {}, store: Store = new MemoryStore()) {
  const { games, overrides, ...rest } = opts;
  // These worlds time single waits against `idleMs`, so one such wait supports a report unless a test says otherwise (the kit's own default is 3 minutes in all: see activity-support.test.ts).
  const given = { ...((overrides as { games?: object } | undefined)?.games ?? {}), ...(games ?? {}) } as { idleMs?: number };
  const section = { supportIdleMs: given.idleMs ?? 60_000, ...given };
  const w = await world({ ...rest, overrides: { ...(overrides ?? {}), games: section } as never }, store);
  let rooms = 0;
  /** Seat `n` people (p1..pn, handles from NAMES, fresh keys) in a room; returns the room id and the canonical subject of each seat. */
  const table = (n = 3, o: { room?: string; tags?: Record<string, string>; prefix?: string } = {}) => {
    rooms += 1;
    const room = o.room ?? `room-${rooms}`;
    const subjects: Record<string, SubjectId> = {};
    for (let i = 1; i <= n; i += 1) {
      w.cw.rooms.seat(room, `p${i}`, { clientKey: o.prefix === undefined ? `k-${room}-${i}` : `${o.prefix}-${i}` }, NAMES[(i - 1) % NAMES.length]!, i === 1 ? o.tags : undefined);
      subjects[`p${i}`] = w.cw.rooms.subjectAt(room, `p${i}`) as SubjectId;
    }
    return { room, subjects };
  };
  /** A table with a game started on it (p1..pn). */
  const game = (n = 3, o: { room?: string; tags?: Record<string, string>; bots?: Array<{ seatId: string; handle: string }>; id?: string; prefix?: string } = {}) => {
    const t = table(n, o);
    const id = w.cw.games.start(t.room, { ...(o.id === undefined ? {} : { id: o.id }), ...(o.bots === undefined ? {} : { bots: o.bots }) });
    if (id === null) throw new Error('start refused');
    return { ...t, id };
  };
  const row = (id: string): GameRow => (w.store as MemoryStore).loadGame(id) as GameRow;
  return { ...w, table, game, row };
}

export type GamesWorld = Awaited<ReturnType<typeof gworld>>;
