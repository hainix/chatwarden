import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { GameListQuery, GameRow, GameSeatRow, StoredGameEvent, SubjectId } from '@chatwarden/core';

// Game records (migration 30, release 0.4.0): the SQL behind `insertGame`, `loadGame`, `updateGame`, `listGames`, `listGamesBySubject`, `purgeGames` and `citeGame`. Every statement uses plain `?`
// placeholders and binds exactly as many values as it has; a list travels as ONE JSON array bound to `json_each(?)`. The functions run inside the store's own transaction (a savepoint), so a row and
// its seat lookup (`kit_game_seats`, one row for each person who ever held a seat) are written, rewritten and deleted together or not at all.

const COLUMNS = 'id, room_id, scope, tags_json, started_at, ended_at, last_at, keep_until, seats_json, events_json, cut, activity, waited';
const IN_ARG = '(SELECT value FROM json_each(?))';

/** Insert one game; a taken id writes nothing and returns no row. Binds: id, room, scope, tags, started, ended, last, keep, seats, events, cut, activity, waited. */
export const GAME_INSERT_SQL = `INSERT INTO kit_games (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`;
/** The lookup row of one person who held a seat (the one in it now, or one of its `held`); the same person on the same seat twice is one row. Binds: game, seat, subject. */
export const GAME_SEAT_INSERT_SQL = 'INSERT OR IGNORE INTO kit_game_seats (game_id, seat_id, subject) VALUES (?, ?, ?)';
export const GAME_LOAD_SQL = `SELECT ${COLUMNS} FROM kit_games WHERE id = ?`;
/** Rewrite one game; the deadline only moves later. The activity mode is the one the game started with and is not rewritten. Binds: room, scope, tags, started, ended, last, keep, seats, events, cut, waited, id. */
export const GAME_UPDATE_SQL =
  'UPDATE kit_games SET room_id = ?, scope = ?, tags_json = ?, started_at = ?, ended_at = ?, last_at = ?, keep_until = MAX(keep_until, ?), seats_json = ?, events_json = ?, cut = ?, waited = ? WHERE id = ?';
/** Every lookup row of one game. Binds: the game. */
export const GAME_SEATS_DELETE_SQL = 'DELETE FROM kit_game_seats WHERE game_id = ?';
/** The lookup rows of the games past their deadline. Binds: the time. */
export const GAMES_PURGE_SEATS_SQL = 'DELETE FROM kit_game_seats WHERE game_id IN (SELECT id FROM kit_games WHERE keep_until < ?)';
/** The games past their deadline (strictly). Binds: the time. */
export const GAMES_PURGE_SQL = 'DELETE FROM kit_games WHERE keep_until < ?';
/** Keep one game longer; never shorter. Binds: the time, the id. */
export const GAME_CITE_SQL = 'UPDATE kit_games SET keep_until = MAX(keep_until, ?) WHERE id = ?';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/** The limit of a list: 1..100, a fraction floored, anything that is not a finite number the default. */
export function gameLimit(limit: unknown): number {
  return typeof limit === 'number' && Number.isFinite(limit) ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit))) : DEFAULT_LIMIT;
}

function finite(row: GameRow, who: string): void {
  for (const field of ['startedAt', 'lastAt', 'keepUntil'] as const) {
    if (!Number.isFinite(row[field])) throw new Error(`${who}: ${field} must be a finite number`);
  }
}

function parseList<T>(text: unknown): T[] {
  try {
    const v: unknown = JSON.parse(String(text));
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function parseTags(text: unknown): Record<string, string> {
  try {
    const v: unknown = JSON.parse(String(text));
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v as Record<string, string>;
  } catch {
    // A damaged value reads as no tags: a read never fails on it.
  }
  return {};
}

/** A stored row as the game it is. A damaged JSON value reads as an empty one. */
function toGame(r: Record<string, unknown>): GameRow {
  return {
    id: String(r.id),
    roomId: String(r.room_id),
    scope: r.scope === null ? null : String(r.scope),
    tags: parseTags(r.tags_json),
    startedAt: Number(r.started_at),
    endedAt: r.ended_at === null ? null : Number(r.ended_at),
    lastAt: Number(r.last_at),
    keepUntil: Number(r.keep_until),
    seats: parseList<GameSeatRow>(r.seats_json),
    events: parseList<StoredGameEvent>(r.events_json),
    cut: Number(r.cut) === 1,
    ...(Number(r.activity) === 1 ? { activity: true as const } : Number(r.activity) === 2 ? { activity: 'engine' as const } : {}),
    ...(Number(r.waited) === 1 ? { waited: true as const } : {}),
  };
}

function writeSeats(db: DatabaseSync, row: GameRow): void {
  const insert = db.prepare(GAME_SEAT_INSERT_SQL);
  for (const seat of row.seats) {
    if (seat.subject !== null) insert.run(row.id, seat.seatId, seat.subject);
    // A person who sat in the chair before the one in it now is a person of the game too.
    for (const held of seat.held ?? []) if (held.subject !== null) insert.run(row.id, seat.seatId, held.subject);
  }
}

export function insertGame(db: DatabaseSync, row: GameRow): boolean {
  finite(row, 'insertGame');
  const wrote = db
    .prepare(GAME_INSERT_SQL)
    .get(row.id, row.roomId, row.scope ?? null, JSON.stringify(row.tags), row.startedAt, row.endedAt ?? null, row.lastAt, row.keepUntil, JSON.stringify(row.seats), JSON.stringify(row.events), row.cut ? 1 : 0, row.activity === 'engine' ? 2 : row.activity === true ? 1 : 0, row.waited === true ? 1 : 0);
  if (wrote === undefined) return false;
  writeSeats(db, row);
  return true;
}

export function loadGame(db: DatabaseSync, id: string): GameRow | null {
  const r = db.prepare(GAME_LOAD_SQL).get(id);
  return r === undefined ? null : toGame(r);
}

export function updateGame(db: DatabaseSync, id: string, fn: (row: GameRow) => GameRow | null): GameRow | null {
  const old = loadGame(db, id);
  if (old === null) return null;
  const next = fn(structuredClone(old));
  if (next === null) return null;
  const row: GameRow = { ...next, id };
  finite(row, 'updateGame');
  db.prepare(GAME_UPDATE_SQL).run(row.roomId, row.scope ?? null, JSON.stringify(row.tags), row.startedAt, row.endedAt ?? null, row.lastAt, row.keepUntil, JSON.stringify(row.seats), JSON.stringify(row.events), row.cut ? 1 : 0, row.waited === true ? 1 : 0, id);
  db.prepare(GAME_SEATS_DELETE_SQL).run(id);
  writeSeats(db, row);
  return loadGame(db, id);
}

export function listGames(db: DatabaseSync, q: GameListQuery): GameRow[] {
  // The conditions are fixed fragments and every value is bound, so the planner can use the room and time indexes.
  const where: string[] = [];
  const args: SQLInputValue[] = [];
  if (q.roomId !== undefined) {
    where.push('room_id = ?');
    args.push(q.roomId);
  }
  if (q.from !== undefined) {
    where.push('started_at >= ?');
    args.push(q.from);
  }
  if (q.to !== undefined) {
    where.push('started_at <= ?');
    args.push(q.to);
  }
  if (q.scope !== undefined && q.scope !== null) {
    where.push(`scope IN ${IN_ARG}`);
    args.push(JSON.stringify([...q.scope]));
  }
  args.push(gameLimit(q.limit));
  const sql = `SELECT ${COLUMNS} FROM kit_games${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`} ORDER BY started_at DESC, id DESC LIMIT ?`;
  return db.prepare(sql).all(...args).map(toGame);
}

export function listGamesBySubject(db: DatabaseSync, subject: SubjectId | readonly SubjectId[], scope?: readonly string[] | null, limit?: number, filter?: Pick<GameListQuery, 'roomId' | 'from' | 'to'>): GameRow[] {
  const who = JSON.stringify(typeof subject === 'string' ? [subject] : [...subject]);
  // Fixed fragments, every value bound: the room and time filters are part of the query, so the limit applies to the games that match.
  const where: string[] = [`id IN (SELECT game_id FROM kit_game_seats WHERE subject IN ${IN_ARG})`];
  const args: SQLInputValue[] = [who];
  if (scope !== undefined && scope !== null) {
    where.push(`scope IN ${IN_ARG}`);
    args.push(JSON.stringify([...scope]));
  }
  if (filter?.roomId !== undefined) {
    where.push('room_id = ?');
    args.push(filter.roomId);
  }
  if (filter?.from !== undefined) {
    where.push('started_at >= ?');
    args.push(filter.from);
  }
  if (filter?.to !== undefined) {
    where.push('started_at <= ?');
    args.push(filter.to);
  }
  args.push(gameLimit(limit));
  const sql = `SELECT ${COLUMNS} FROM kit_games WHERE ${where.join(' AND ')} ORDER BY started_at DESC, id DESC LIMIT ?`;
  return db.prepare(sql).all(...args).map(toGame);
}

export function purgeGames(db: DatabaseSync, now: number): number {
  db.prepare(GAMES_PURGE_SEATS_SQL).run(now);
  return Number(db.prepare(GAMES_PURGE_SQL).run(now).changes);
}

export function citeGame(db: DatabaseSync, id: string, until: number): boolean {
  if (!Number.isFinite(until)) throw new Error('citeGame: until must be a finite number');
  return Number(db.prepare(GAME_CITE_SQL).run(until, id).changes) > 0;
}
