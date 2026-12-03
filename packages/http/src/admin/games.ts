import { evidenceLink } from '@chatwarden/core';
import type { GameSeatHolder, StaffGameRecord, StaffGameSeat, StaffGameSummary } from '@chatwarden/core';
import { NotFoundError } from '../errors.js';
import { flagKey, handleFlags } from './handles.js';
import type { RouteTable } from '../router.js';
import type { AdminContext } from './context.js';
import { queryGames } from './validate.js';

/** A summary as the wire shows it: the core's, without the staff scope (the label of who may see the room is the server's business, not a field of the record). */
function summaryOf(g: StaffGameSummary): Omit<StaffGameSummary, 'scope'> {
  return {
    id: g.id,
    roomId: g.roomId,
    startedAt: g.startedAt,
    endedAt: g.endedAt,
    lastAt: g.lastAt,
    people: g.people,
    bots: g.bots,
    events: g.events,
    cut: g.cut,
    // Only a list by person has them: the seat the person held and how it went for them.
    ...(g.seat === undefined ? {} : { seat: g.seat }),
    ...(g.outcome === undefined ? {} : { outcome: g.outcome }),
  };
}

/** A person who held a seat before: `person` is the staff ref the Person page opens by (null once erased), `until` when they were replaced. */
const holderOf = (h: GameSeatHolder, flagged: Flagged): Record<string, unknown> => ({ person: h.subject, handle: h.handle, until: h.until, ...flagKey(flagged, 'handleFlagged', h.handle) });

/** Whether a handle is flagged for the hub to mask (`names.maskInHub`): see `handleFlags`. */
type Flagged = (handle: string | null | undefined) => boolean;

/**
 * A seat as the wire shows it: the core's with `subject` renamed `person` (the staff ref, the canonical subject id the hub already links a Person page by; null for a bot and for an erased person)
 * and each past holder the same. Nothing else about a person (key, address, account) is in a record.
 */
function seatOf(s: StaffGameSeat, flagged: Flagged): Record<string, unknown> {
  // An explicit list: a field the core adds to a seat later reaches the wire only when it is added here, after someone decided it is for staff.
  return {
    seatId: s.seatId,
    handle: s.handle,
    person: s.subject,
    bot: s.bot,
    ...(s.botSince === undefined ? {} : { botSince: s.botSince }),
    blips: s.blips,
    won: s.won,
    erased: s.erased,
    outcome: s.outcome,
    ...(s.activity === undefined ? {} : { activity: s.activity }),
    ...flagKey(flagged, 'handleFlagged', s.handle),
    ...(s.held === undefined || s.held.length === 0 ? {} : { held: s.held.map((h) => holderOf(h, flagged)) }),
  };
}

/** The game's own evidence link (`reporting.evidenceUrl` with the game id as the ref, named by `reporting.evidenceLabel`), or null with no usable template. */
function evidenceOf(id: string, reporting: { evidenceUrl: string | null; evidenceLabel: string }): { ref: string; url: string; label: string } | null {
  const url = evidenceLink(reporting, id);
  return url === null ? null : { ref: id, url, label: reporting.evidenceLabel };
}

/** The game's own words for its reason codes and custom kinds (`games.reasons`, `games.kinds`), as plain strings: a kind's label may hold `{seat}` and `{by}`. The hub shows a code with no entry as the code with spaces. */
function labelsOf(games: { reasons: Readonly<Record<string, string>>; kinds: Readonly<Record<string, { label: string }>> }): { reasons: Record<string, string>; kinds: Record<string, string> } {
  return { reasons: { ...games.reasons }, kinds: Object.fromEntries(Object.entries(games.kinds).map(([id, spec]) => [id, spec.label])) };
}

/** A record as the wire shows it: no `scope`, seats by `person`, the stored events as they are (they name seats, never people), and the evidence link when the owner set a template. */
function recordOf(g: StaffGameRecord, evidence: ReturnType<typeof evidenceOf>, flagged: Flagged, labels: { reasons: Record<string, string>; kinds: Record<string, string> }): Record<string, unknown> {
  return {
    id: g.id,
    roomId: g.roomId,
    tags: g.tags,
    startedAt: g.startedAt,
    endedAt: g.endedAt,
    lastAt: g.lastAt,
    cut: g.cut,
    seats: g.seats.map((s) => seatOf(s, flagged)),
    events: g.events,
    evidence,
    labels,
  };
}

/**
 * The game record routes (0.4.0), all `games.view` (a moderator's by default: the level that may read a report's transcript), all scope-aware (a scoped caller reads only games whose staff scope, stamped when
 * the game started from the room's `scope` tag, is one of theirs: a game outside it, or with none, is 404 like a game that is not there, and is absent from lists), all `no-store`.
 *
 * - `GET /games?room=&person=&from=&to=&limit=`: `{ games: [{ id, roomId, startedAt, endedAt, lastAt, people, bots, events, cut }] }`, newest first, by room id, by person (a staff ref as the Person page uses,
 *   resolved to the whole person on the server, past chair-holders included) and by start time (`from` and `to` epoch ms, inclusive). `limit` 1 to 100, default 50, a bigger one held to 100. A bad value is
 *   400 `invalid_query`, a person nobody knows is an empty list. No people in a summary. A list by `person` is a read of that person's history: it also needs `history.read` (403 `forbidden` otherwise) and
 *   audits `history.view` on the canonical person, best-effort; any other list writes no audit row.
 * - `GET /games/:id`: `{ game: { id, roomId, tags, startedAt, endedAt, lastAt, cut, seats, events } }`. A seat is `{ seatId, handle, person, bot, botSince?, blips, won, erased, outcome, activity?, held? }`:
 *   `person` is the staff ref (null for a bot and for an erased person, whose handle is `[erased]`), `held` the people who sat in the chair before (`{ person, handle, until }`, oldest first), `outcome` how it
 *   ended for the holder now and `activity` what the record witnessed of them. `events` are the stored timeline, oldest first; they name seats and carry the snapshot ids of `GET /games/:id/chat/:snap`, never a
 *   person or chat text. `evidence` is `{ ref, url, label }`: the owner's `reporting.evidenceUrl` with the game id as the ref and `reporting.evidenceLabel` as its name, or null with no template. No raw subject id anywhere but in a `person`. 404 `not_found` for an unknown, purged or out-of-scope game. Audits `game.view` (the game, by `cw.audit.gameRef`), `required`.
 * - `GET /games/:id/chat/:snap`: `{ chat: { snapshot, roomId, at, lines, people } }`, the chat the record kept at a removal or a vote start, in the shape of a report's excerpt (`lines[].p` indexes `people`, the
 *   staff refs). Only a snapshot id that THIS game names on a `removed` or `vote_started` event: any other id, one of another game or room, a purged one, is 404 whatever it holds. Audits `game.view`, `required`.
 * - `GET /people/:ref/games?from=&to=&limit=`: `{ games: [...] }` the person's recent games, summaries as above, newest first, including a game they left their chair in. A person nobody knows is an empty list.
 *   Needs `history.read` besides `games.view`, and audits `history.view` on the canonical person (best-effort): the rows name the person's own seat and outcome in each game, so it is a read of their history
 *   like the other person reads. The record read (`GET /games/:id`) audits `game.view`.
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
        // A list by person is that person's history: the permission and the audit row of every other person read.
        if (q.person !== undefined) c.need('history.read');
        const games = cw.games.list({
          ...(q.room === undefined ? {} : { roomId: q.room }),
          ...(q.person === undefined ? {} : { subject: q.person }),
          ...(q.from === undefined ? {} : { from: q.from }),
          ...(q.to === undefined ? {} : { to: q.to }),
          limit: q.limit,
          ...(c.scope === undefined ? {} : { scope: c.scope }),
        });
        if (q.person !== undefined) c.audit('history.view', { type: 'person', ref: cw.people.canonical(q.person) }, 'best-effort');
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
        return { status: 200, body: { game: recordOf(game, evidenceOf(id, cw.policy.get().effective.reporting), handleFlags(cw), labelsOf(cw.profile.games)) } };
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
        const flagged = handleFlags(cw);
        return { status: 200, body: { chat: { ...chat, lines: chat.lines.map((l) => ({ ...l, ...flagKey(flagged, 'handleFlagged', l.handle) })) } } };
      },
      { scoped: true },
    ),

    'GET /people/:ref~ref/games': ctx.secure(
      'games.view',
      (c) => {
        c.need('history.read');
        const q = queryGames(c.req.query, false);
        const ref = c.params.ref as string;
        const games = cw.games.list({
          subject: ref,
          ...(q.from === undefined ? {} : { from: q.from }),
          ...(q.to === undefined ? {} : { to: q.to }),
          limit: q.limit,
          ...(c.scope === undefined ? {} : { scope: c.scope }),
        });
        c.audit('history.view', { type: 'person', ref: cw.people.canonical(ref) }, 'best-effort');
        return { status: 200, body: { games: games.map(summaryOf) } };
      },
      { scoped: true },
    ),
  };
}
