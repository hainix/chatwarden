# Game records (0.4.0) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A game's server records what happened at a table (seats, departures, disconnects, bot takeovers, removals, votes, end) through `cw.games`; reports carry the game; moderators read the record in the hub and look games up.

**Architecture:** A new `GameService` (core, lazy like signals) over new OPTIONAL store methods (`hasGameMethods`, like snapshots). The room's current game id is per process (a Map beside the roster). Events are validated, enriched (connected, standing, snapshot via `ReportService.snapshot`), folded (disconnect blips) and appended in one store transaction. Signals are derived through the existing `SignalService`. Staff routes in `packages/http/src/admin/games.ts`; hub screens lazy.

**Tech Stack:** TypeScript ESM, vitest, node:sqlite store, React hub.

**Spec:** `docs/design/2026-12-03-game-records.md`.

## Global Constraints

- Never run a full suite: `npx vitest run <file paths>`; a package once at the end of a task (`npx vitest run packages/<pkg>`).
- Test first: failing tests seen red, then the change; a broad set (variants, edge cases, controls), not one happy path.
- Synthetic terms only (zorbak, vlemmo, quissel, drakkuun, fenrisk, tarvo, snerp, glarn). Never a real game's name.
- `git commit -s` (DCO) + `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; pathspec commits; `git add` new files first.
- One migration for the release: version 30, labelled blocks, additive only (`packages/store-sqlite/src/migrations.ts`); bump the
  migration tests that hard-code 29.
- Every time from the injected `Clock`. Nothing on the game path throws (store errors log one line by class, answer false/null).
- Every hub string through `t()`, in en + es + pt (`\u` escapes in locales, glossary test).
- API locks updated deliberately (`hub-react/test/api.test.ts` + `apiNames.ts`, `hub-element/test/api.test.ts`, `http/test/exports.test.ts`).
- Size budgets: raise generously with a dated comment when a feature needs it (owner rule 2026-11-12).
- Release 0.4.0 via one minor changeset; npm publish is the maintainer's call, not part of this plan.

## Review Focus

1. `note` for a room with no current game, an unknown seat, a bad code, an undeclared custom id: false, nothing stored, no throw.
2. Restart: `start` with an existing unended id re-attaches it; with an ended id answers the id and records nothing new.
3. Blip folding: reconnect at exactly `blipMs` (folded) vs `blipMs + 1` (stored with `awayMs`); two seats interleaved.
4. `standing` excludes out, removed and bot-played seats; `connected` follows the kit's own disconnect state.
5. Erased person: seats read `[erased]`, subject null, still placed in the timeline; export lists their games; the hub never shows a subject id.
6. Scoped moderator: a game whose room scope is outside theirs is 404 on every games route and absent from lists.
7. `submitAfter` game form: reporter not seated in that game -> `not_player`; target a bot -> `not_player`; budget untouched on refusal.
8. Event cap: the 501st event is dropped and the record is marked cut; the store row never grows past it.
9. Signals: derived once per event (a replayed `removed` for the same seat is ignored, as the store dedupes it).

---

### Task 1: storage (store contract, memory, sqlite, retention, privacy)

**Files:** `packages/core/src/types.ts` (optional `insertGame`, `loadGame`, `updateGame` (read-modify-write inside `store.transaction`), `listGames(q)`, `listGamesBySubject(subject, scope?)`, `purgeGames(now)`, `citeGame(id, until)`; `GameRow { id; roomId; scope: string|null; tags; startedAt; endedAt: number|null; lastAt; keepUntil; seats: GameSeatRow[]; events: StoredGameEvent[]; cut: boolean }`), `packages/core/src/storeCapability.ts` (`hasGameMethods`), `packages/core/src/retention.ts` (`gamesMs` default 7 d, `citedGamesMs` default 90 d, purge by `keepUntil`), `packages/core/src/privacy.ts` (category `game_records`, tables `kit_games` + `kit_game_seats`), `packages/store-memory/src/memoryStore.ts` (undo-journaled, erase/export), `packages/store-sqlite/src/{migrations.ts,sqliteStore.ts,privacy.ts}` (migration 30: `kit_games`, `kit_game_seats` indexed by subject, `kit_reports.game_id`), `test/contract/games.contract.ts` (registered in `test/contract/index.ts`), `scripts/privacy-docs.test.ts` expectations, `docs/privacy-requests.md`.

- [ ] Failing contract tests: insert/load deep-copy round trip; update appends and moves `lastAt`/`keepUntil` (never shortens a cited `keepUntil`); list by room/time window/limit newest first; by subject (via `kit_game_seats`) with scope filter; purge strictly before `keepUntil`; cite extends; erase wipes the person's seats (handle `[erased]`, subject null) and the `kit_game_seats` rows; export lists their games; capability check.
- [ ] Red on memory + sqlite; implement; migration 30 tests (fresh + from 29) and bump hard-coded 29s.
- [ ] Commit.

### Task 2: `cw.games` service and facade

**Files:** `packages/core/src/games.ts` (settings: `games: { minPeople (1-20, default 2), blipMs (0-120000, default 15000), kinds, reasons, signals (default true) }` validated like `signals.ts`, policy layer read-only for kinds), `packages/core/src/gameService.ts`, `packages/core/src/chatwarden.ts` (facade `games`, current-game Map dropped by `rooms.close`), `packages/core/src/types.ts` (public types: `GameStart`, `GameEventInput`, `StaffGameRecord`, `StaffGameSummary`), `packages/core/src/index.ts` exports, `packages/core/test/games*.test.ts`, `scripts/browser-bundle.test.ts` if the lazy split changes.

- [ ] Failing tests for every rule in the spec section 1: seats from roster + bots; minPeople; id validation and generation; restart re-attach; start ends an unended current game; each event kind's validation; enrichment (`connected`, `standing`, `snapshot` through `cw.evidence.snapshot` on removed/vote_started); blip folding and `awayMs`; vote grouping by id and by last open vote; custom kinds with labels; cap and `cut`; `end` with winners (unknown winner seat refused); `get`/`list`; store errors fenced; moderation off -> null/false.
- [ ] Signals derived (`vote_removed` by the vote's starter, `removal_vote_failed`, `host_removed`) only when `games.signals` and the store has signal methods; tests with signals off.
- [ ] Implement; commit.

### Task 3: reports carry the game

**Files:** `packages/core/src/reports.ts` (`submit` stamps the room's current game; `submitAfter` game form `{ gameId, reporter, targetSeat, reason?, note? }`: resolution from the record, `roomAt` rule, nearest snapshot, cite), `packages/core/src/chatwarden.ts` (`caseOf` adds `game: { id } | null`), `packages/core/src/reporting.ts` (`evidenceLabel`, 1-40 plain characters, default "Match or replay"), store `kit_reports.game_id` read/write in both stores, tests.

- [ ] Failing tests: live report in a room with a current game carries `gameId` and cites it (keepUntil 90 d); without a game, null; game form: reporter seated -> ok with `filedAfter` = roomAt rule; reporter not seated / unknown game / bot target / erased target -> `not_player` / `off` per the refusal order (unknown game = `off`, then reason, then `too_late` against roomAt, then people); old 0.3.0 form unchanged (regression tests); duplicate across live and after.
- [ ] Implement; commit.

### Task 4: activity tracking and the AFK report check (design section 6)

**Files:** `packages/core/src/games.ts` (settings `idleMs` (10 000-600 000, default 60 000), `minCheckMs` (60 000-3 600 000, default 300 000)), `packages/core/src/gameService.ts` (`start({ activity })`, `waiting`, `acted`, `idle` event kind incl. the `note` form, open-stretch flush on out/removed/end/report, per-seat activity summary on `get`), `packages/core/src/activityCheck.ts` (pure: record + target seat + window -> `ActivityCheck`), `packages/core/src/reporting.ts` (`reasons[].check: 'activity'`, default on `afk`, validation, policy layer like other reason fields), `packages/core/src/reports.ts` (compute + store `activityCheck` at filing for live and game-form after reports; `caseOf` carries it; AI case context gets it), stores: `kit_reports.activity_check` JSON column (ADD to migration 30 block 2 — still unreleased), memory store field, tests (`packages/core/test/games-activity*.test.ts`, `activity-check.test.ts`, report tests, contract for the new column).

- [ ] Failing tests: waiting/acted measurement (stretch below idleMs stores nothing; at idleMs stores one `idle`; acted ends it; wait moving on ends it; several seats waited on at once; flush on out/removed/end/report), connected from the kit's disconnect state, `note` idle form validation, untracked record never yields `contradicts`, every verdict/why branch with boundaries (idleMs exact, minCheckMs exact), window = target's time in game up to filing (roomAt for after reports), the check stored once and never recomputed, reasons without `check` get none, the `afk` default, AI context includes it, `waiting`/`acted` never write to the store per call and never throw.
- [ ] Implement; commit.

### Task 5: staff HTTP routes

**Files:** `packages/http/src/admin/games.ts` (`GET /games`, `GET /games/:id~ref`, `GET /games/:id~ref/chat/:snap~ref`, `GET /people/:ref~ref/games`), `packages/http/src/permissions.ts` (`games.view`, moderator), `admin/index.ts`, `admin/reports.ts` (report detail carries `game`), `packages/hub-react/src/client.ts` methods + types, tests: `http/test/admin.games.test.ts`, `admin.every-route.test.ts`, `admin.scope-routes.test.ts`, `permissions*.test.ts`, `admin.me.test.ts`, `http/README.md` route + permission tables.

- [ ] Failing tests: role boundaries (403 below moderator, 401 without authz), scope (404 outside, filtered lists), no-store header, audit `game.view`, `keysDeep` leak check (no subject ids except as person refs the hub already uses), chat route refuses a snapshot the game does not reference, query validation (bad dates, limit cap 100).
- [ ] Implement; commit.

### Task 6: hub screens

**Files:** `packages/hub-react/src/router.ts`, `nav.ts`, `shell/SimpleNav.tsx` (`MORE`: Games), `shell/Rail.tsx`/`TABS`, `screens/index.tsx`, `screens/lazy.tsx`, `screens/Game.tsx`, `screens/Games.tsx`, `game/*` (SeatList with outcome chips, Timeline, VoteBlock, ChatCaptured expander reusing `Transcript`), `case/GameFact.tsx` (Detailed facts + Simple card quiet line), `case/ActivityCheck.tsx`, `packages/player-react` ReportDialog reason hint, `person/RecentGames.tsx` (lazy in Person), `case/EvidenceRow.tsx` (label from `evidenceLabel`), `i18n.ts` + `locales/es.ts` + `locales/pt.ts`, tests (screen tests with the hub test harness, locales tests, size budgets).

- [ ] Failing tests: outcome chip per seat for every ending (incl. bot cause words); vote block with ballots; blips folded to one line per seat; cut-short notice; erased seat text; lookup form builds the query and lists results; case fact links to the game screen; Person "Recent games" lazy and empty state; evidence label override; activity summary per seat on the Game record; the case's Activity check fact (supports / doesn't support / unclear, plain words, link to the game); Simple card suggestion becomes one-click dismiss ("The game's activity record shows they were playing") when the check contradicts and gains a line when it supports; erase preview label `hub.privacy.erase.cat.game_records`; player-react ReportDialog hint for a reason with `check: 'activity'` (en/es/pt, editable like other reason texts).
- [ ] Implement in the hub's existing tokens and components (no new colours: red for removals, yellow for timed out/forfeit, quiet for left/conceded, blue for the selected item). Controller does a real-browser check (Playwright, desktop + 360 px, light + dark) and updates the hub preview artifact.
- [ ] Commit.

### Task 7: docs and release prep

**Files:** `packages/core/README.md` (a "Game records (0.4.0)" section; signals section says the kit derives the removal kinds), `packages/store-memory/README.md`, `packages/store-sqlite/README.md`, `packages/http/README.md`, `docs/status.md`, `site/public/llms.txt`, `.changeset/game-records.md` (minor: API, settings, retention, privacy, upgrade notes: migration 30 one way, back up; optional Store methods), `scripts/changelog.test.ts` `PENDING_CHANGESETS`, `examples/` (one small example of a host kick + bot takeover if an example server exists).

- [ ] Write; run the doc tests by path; commit. Then whole-branch review, fix round, PR, merge on green.
