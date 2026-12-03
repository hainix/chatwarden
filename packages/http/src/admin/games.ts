import { evidenceLink } from '@chatwarden/core';
import type { GameSeatHolder, StaffGameRecord, StaffGameSeat, StaffGameSummary } from '@chatwarden/core';
import { NotFoundError } from '../errors.js';
import type { RouteTable } from '../router.js';
import type { AdminContext } from './context.js';
import { queryGames } from './validate.js';

/** A summary as the wire shows it: the core's, without the staff scope (the label of who may see the room is the server's business, not a field of the record). */
function summaryOf(g: StaffGameSummary): Omit<StaffGameSummary, 'scope'> {
  return { id: g.id, roomId: g.roomId, startedAt: g.startedAt, endedAt: g.endedAt, lastAt: g.lastAt, people: g.people, bots: g.bots, events: g.events, cut: g.cut };
}

/** A person who held a seat before: `person` is the staff ref the Person page opens by (null once erased), `until` when they were replaced. */
const holderOf = (h: GameSeatHolder): { person: string | null; handle: string; until: number } => ({ person: h.subject, handle: h.handle, until: h.until });

/**
 * A seat as the wire shows it: the core's with `subject` renamed `person` (the staff ref, the canonical subject id the hub already links a Person page by; null for a bot and for an erased person)
 * and each past holder the same. Nothing else about a person (key, address, account) is in a record.
 */
function seatOf(s: StaffGameSeat): Record<string, unknown> {
  const { subject, held, ...rest } = s;
  return { ...rest, person: subject, ...(held === undefined || held.length === 0 ? {} : { held: held.map(holderOf) }) };
}

/** The game's own evidence link (`reporting.evidenceUrl` with the game id as the ref, named by `reporting.evidenceLabel`), or null with no usable template. */
function evidenceOf(id: string, reporting: { evidenceUrl: string | null; evidenceLabel: string }): { ref: string; url: string; label: string } | null {
  const url = evidenceLink(reporting, id);
  return url === null ? null : { ref: id, url, label: reporting.evidenceLabel };
}

/** A record as the wire shows it: no `scope`, seats by `person`, the stored events as they are (they name seats, never people), and the evidence link when the owner set a template. */
function recordOf(g: StaffGameRecord, evidence: ReturnType<typeof evidenceOf>): Record<string, unknown> {
  return {
    id: g.id,
    roomId: g.roomId,
    tags: g.tags,
    startedAt: g.startedAt,
    endedAt: g.endedAt,
    lastAt: g.lastAt,
    cut: g.cut,
    seats: g.seats.map(seatOf),
    events: g.events,
    evidence,
  };
}

/**
 * The game record routes (0.4.0), all `games.view` (a moderator's by default: the level that may read a report's transcript), all scope-aware (a scoped caller reads only games whose staff scope, stamped when
 * the game started from the room's `scope` tag, is one of theirs: a game outside it, or with none, is 404 like a game that is not there, and is absent from lists), all `no-store`.
 *
 * - `GET /games?room=&person=&from=&to=&limit=`: `{ games: [{ id, roomId, startedAt, endedAt, lastAt, people, bots, events, cut }] }`, newest first, by room id, by person (a staff ref as the Person page uses,
 *   resolved to the whole person on the server, past chair-holders included) and by start time (`from` and `to` epoch ms, inclusive). `limit` 1 to 100, default 50, a bigger one held to 100. A bad value is
 *   400 `invalid_query`, a person nobody knows is an empty list. No people in a summary. No audit row.
 * - `GET /games/:id`: `{ game: { id, roomId, tags, startedAt, endedAt, lastAt, cut, seats, events } }`. A seat is `{ seatId, handle, person, bot, botSince?, blips, won, erased, outcome, activity?, held? }`:
 *   `person` is the staff ref (null for a bot and for an erased person, whose handle is `[erased]`), `held` the people who sat in the chair before (`{ person, handle, until }`, oldest first), `outcome` how it
 *   ended for the holder now and `activity` what the record witnessed of them. `events` are the stored timeline, oldest first; they name seats and carry the snapshot ids of `GET /games/:id/chat/:snap`, never a
 *   person or chat text. `evidence` is `{ ref, url, label }`: the owner's `reporting.evidenceUrl` with the game id as the ref and `reporting.evidenceLabel` as its name, or null with no template. No raw subject id anywhere but in a `person`. 404 `not_found` for an unknown, purged or out-of-scope game. Audits `game.view` (the game, by `cw.audit.gameRef`), `required`.
 * - `GET /games/:id/chat/:snap`: `{ chat: { snapshot, roomId, at, lines, people } }`, the chat the record kept at a removal or a vote start, in the shape of a report's excerpt (`lines[].p` indexes `people`, the
 *   staff refs). Only a snapshot id that THIS game names on a `removed` or `vote_started` event: any other id, one of another game or room, a purged one, is 404 whatever it holds. Audits `game.view`, `required`.
 * - `GET /people/:ref/games?from=&to=&limit=`: `{ games: [...] }` the person's recent games, summaries as above, newest first, including a game they left their chair in. A person nobody knows is an empty list.
 *   No audit row (the list names no seat; the record read does).
 *
 * A game id in a path is 1 to 128 of `A-Z a-z 0-9 _ . : -`, a snapshot id the audit-ref charset; any other value is no route (404).
 */
export function gameRoutes(ctx: AdminContext): RouteTable {
  const { cw } = ctx;
  return {
    'GET /games': ctx.secure(
      'games.view',
      (c) => {
        const q = queryGames(c.req.query);
        const games = cw.games.list({
          ...(q.room === undefined ? {} : { roomId: q.room }),
          ...(q.person === undefined ? {} : { subject: q.person }),
          ...(q.from === undefined ? {} : { from: q.from }),
          ...(q.to === undefined ? {} : { to: q.to }),
          limit: q.limit,
          ...(c.scope === undefined ? {} : { scope: c.scope }),
        });
        return { status: 200, body: { games: games.map(summaryOf) } };
      },
      { scoped: true },
    ),

    'GET /games/:id~game': ctx.secure(
      'games.view',
      (c) => {
        const id = c.params.id as string;
        const game = cw.games.get(id, c.scope ?? null);
        if (game === null) throw new NotFoundError();
        c.audit('game.view', { type: 'game', ref: cw.audit.gameRef(id) });
        return { status: 200, body: { game: recordOf(game, evidenceOf(id, cw.policy.get().effective.reporting)) } };
      },
      { scoped: true },
    ),

    'GET /games/:id~game/chat/:snap~ref': ctx.secure(
      'games.view',
      (c) => {
        const id = c.params.id as string;
        const chat = cw.games.chat(id, c.params.snap as string, c.scope ?? null);
        if (chat === null) throw new NotFoundError();
        c.audit('game.view', { type: 'game', ref: cw.audit.gameRef(id) });
        return { status: 200, body: { chat } };
      },
      { scoped: true },
    ),

    'GET /people/:ref~ref/games': ctx.secure(
      'games.view',
      (c) => {
        const q = queryGames(c.req.query, false);
        const games = cw.games.list({
          subject: c.params.ref as string,
          ...(q.from === undefined ? {} : { from: q.from }),
          ...(q.to === undefined ? {} : { to: q.to }),
          limit: q.limit,
          ...(c.scope === undefined ? {} : { scope: c.scope }),
        });
        return { status: 200, body: { games: games.map(summaryOf) } };
      },
      { scoped: true },
    ),
  };
}
