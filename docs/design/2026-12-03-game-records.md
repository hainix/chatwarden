# Game records: what the game server witnessed, for moderators

Status: design, 2026-12-03. Release 0.4.0 (new public API, additive).

## Why

A moderator reading a report about a game with tables, hosts and bots keeps asking the same questions: did this person concede,
walk away, drop, get kicked by the host, or get voted out? Did a bot take their seat, and why? Who was still at the table? Games
answer these in their own logs, but player-side logs are written for players: a seat that left and was handed to a bot can read as
"conceded" and then "AI", and a moderator cannot tell a kick from a concede (the first adopter's moderators hit exactly this).

0.3.0 gave games the pieces (`cw.evidence.snapshot`, `reports.submitAfter`, removal signals) but every game still builds its own
event log, its own retention, its own staff page and its own link to reports. This release moves that record into the kit: one
generic timeline per game, kept with retention, linked to reports, readable in the hub, with a lookup.

## What the kit adds

1. **`cw.games`**, the record of one game in a room. The game's server is the only writer; it knows what happened, the kit keeps it.
   ```ts
   interface GameStart {
     id?: string;                                    // the game's own id (1-128 of A-Za-z0-9_.:-); generated when absent
     at?: number;                                    // epoch ms, default the kit clock
     bots?: Array<{ seatId: string; handle: string }>; // seats a bot plays from the start (bots have no identity)
   }
   type SeatOutReason = 'conceded' | 'left' | 'timed_out' | 'forfeit' | 'lost';
   type BotCause = 'left' | 'conceded' | 'away' | 'host' | 'other';
   type GameEventInput =
     | { kind: 'joined'; seat: string }                                   // a person took a seat mid-game (identity from the roster)
     | { kind: 'out'; seat: string; reason: SeatOutReason }               // the seat's player is out by their own doing or the rules
     | { kind: 'removed'; seat: string; how: 'host' | 'vote' | 'staff' | 'server'; by?: string | null; reason?: string }
     | { kind: 'disconnected'; seat: string }
     | { kind: 'reconnected'; seat: string }
     | { kind: 'bot_took_over'; seat: string; cause: BotCause; by?: string | null } // the seat stays the person's; a bot plays it
     | { kind: 'seat_reclaimed'; seat: string }                           // the person took the seat back from the bot
     | { kind: 'vote_started'; vote?: string; starter: string; target: string; reason?: string; voters: string[] }
     | { kind: 'ballot'; vote?: string; seat: string; allow: boolean }
     | { kind: 'vote_ended'; vote?: string; result: 'passed' | 'failed' | 'cancelled' | 'void'; reason?: string }
     | { kind: 'custom'; id: string; seat?: string; by?: string | null }; // a kind the game declares in games.kinds
   games: {
     start(roomId: string, opts?: GameStart): string | null;
     note(roomId: string, event: GameEventInput, at?: number): boolean;
     end(roomId: string, opts?: { winners?: string[]; at?: number }): boolean;
     current(roomId: string): string | null;
     get(gameId: string): StaffGameRecord | null;   // staff-side: carries subjects
     list(q: { roomId?: string; subject?: SubjectId; from?: number; to?: number; limit?: number }): StaffGameSummary[];
   }
   ```
   - **Seats.** `start` takes every seat the roster holds for the room (subject and handle at that moment) plus `bots`. A
     `joined` seat is added from the roster. A seat is `{ seatId, handle, subject | null, bot }`; a seat a bot took over stays a
     person's seat with `botSince`.
   - **Who counts.** `games.minPeople` (default 2): a game with fewer people seated at `start` is not recorded (`start` answers
     null). With one person and bots there is nobody to wrong.
   - **Ids and restarts.** `start` with an id the store already has re-attaches it as the room's current game when it has not
     ended, and changes nothing else (a server restart, a second call). A `start` in a room whose current game has not ended ends
     that one first, with no winner. The room's current game is per process, like the roster.
   - **What the kit adds to an event.** Each stored event carries `at` and, where it helps a reader:
     - `connected` on `out` and `removed`: whether the seat was connected, from the kit's own `disconnected` / `reconnected` events.
     - `standing` on `removed` and `vote_started`: the person seats not out, removed or bot-played at that moment.
     - `snapshot` on `removed` and `vote_started`: a chat snapshot (`cw.evidence.snapshot`) taken by the kit at that moment.
   - **Disconnect blips.** A `reconnected` within `games.blipMs` (default 15 s) of its `disconnected` deletes that disconnect and
     adds one to the seat's `blips`; a longer one is stored with `awayMs`. The disconnect is stored at once, so a server that dies
     mid-absence still leaves it.
   - **Votes.** `vote` (an id the game picks, optional) ties ballots and the end to their start; without it they belong to the
     last open vote. A server that learns a vote only at its end may send `vote_started`, the ballots and `vote_ended` together.
   - **Custom kinds** are declared in code: `games.kinds: { [id]: { label: string } }`, label 1-80 characters of plain text with
     optional `{seat}` and `{by}` placeholders ("{seat} was muted by the table"). An undeclared id is refused (false). Reason
     codes (`removed.reason`, `vote_*.reason`) are `^[a-z0-9_]{1,32}$`; the hub shows them as words through `games.reasons`
     labels when given, else the code with spaces.
   - **Caps.** 500 events per game; later events are dropped and the record says it was cut short. Unknown seats, a bad kind, a
     bad code, or no current game: `note` answers false and stores nothing. Nothing here throws on the game path (a store error
     logs one line by class and answers false).
   - **Signals** (`games.signals`, default true): the kit records the 0.3.0 removal signals from the events, so a game no longer
     calls `signals.record` for them: `vote_removed` on a seat removed `how: 'vote'` (by the vote's starter when known),
     `removal_vote_failed` on the starter of a vote that ended `failed`, `host_removed` on `by` for `how: 'host'`.

2. **Reports carry the game.** A report gets `gameId`:
   - `submit`: the room's current game, when it has one.
   - `submitAfter`: a new form, `{ gameId, reporter, targetSeat, reason?, note? }`. The kit vouches for both sides from the
     record: the reporter (a `RawWho` or `{ subject }`) must resolve to a person seated in that game (`not_player` otherwise), the
     target is the person in `targetSeat` (`not_player` for a bot or an erased seat), `roomId` and `roomAt` come from the record
     (`roomAt` = the reporter's own removal or out time when there is one, else the game's last event), and the excerpt is the
     game's snapshot nearest before `roomAt`. The 0.3.0 form keeps working unchanged.
   - A report citing a game keeps the record `retention.citedGamesMs` (default 90 days) from the citation.

3. **Retention.** `retention.gamesMs` (default 7 days) from the game's last event; `citedGamesMs` as above; swept with the rest.

4. **Staff API and hub.**
   - `GET /games?room=&person=&from=&to=` (summaries), `GET /games/:id` (the record: seats with person refs, the timeline),
     `GET /games/:id/chat/:snapshot` (a snapshot the record references, nothing else), `GET /people/:ref/games`.
     Permission `games.view` (moderator by default), audited `game.view`, scoped by the room's `scope` tag stamped at `start`.
   - Hub: **Game record** screen (seats with how each ended: Won, Conceded, Left, Timed out, Forfeited, Removed by host, Removed
     by vote, Bot playing (left / dropped / handed over by host); the timeline, oldest first, votes as one block with every ballot,
     disconnect blips folded into one line per seat, "Chat captured" expanding to the snapshot). Reached from a case ("Game
     record" among the facts), from the Person page ("Recent games", lazy), and from **Games** behind More (lookup by room id,
     person and date). The existing evidence link (`reporting.evidenceUrl`) shows on the game screen too, with
     `reporting.evidenceLabel` (default "Match or replay") so a game can call it what it is ("Player logs").

5. **Privacy.** A new registry category `game_records` (tables `kit_games`, `kit_game_seats`). Erase: the person's seats keep
   their place in the timeline with handle `[erased]` and no subject. Export: the games the person sat in (`startedAt`, `endedAt`,
   their seat, how it ended). Identity age-out keeps a person while a game record names them, like every registry table.

6. **Activity, and checking "they went AFK" reports** (owner, 2026-12-03, from a moderator: "leaving the game/afk is a pain to
   moderate ... there's never evidence that can prove it. and a lot of times feel like spite reporting"). People leave, idle and
   drop in every game, so the kit witnesses activity and checks AFK reports against it.
   - **Tracking is declared.** `start({ activity })` marks a record as tracking activity. Only a tracked record can show that
     someone never kept the table waiting: without tracking, the absence of idle events proves nothing. There are two modes:
     - `true` / `'kit'`: the server calls `waiting`/`acted` and the kit measures. A "doesn't support" also needs the kit to have
       seen at least one `waiting` call in the game.
     - `'engine'`: the game's engine measures and sends `idle` notes, possibly late, and the engine vouches for them. An `idle`
       note for the same seat and start as a stored one replaces it when it is longer, so an engine can send a provisional
       record at the threshold and the final one later.
     - `waiting` lists only seats whose input is still needed. A seat that has answered must be dropped or marked `acted`.
   - **Two ways to feed it.**
     - The server sees the game: `cw.games.waiting(roomId, seats: string[])` says whose input the game waits on now (empty
       for nobody), and `cw.games.acted(roomId, seat)` marks a seat's action. Both are in memory and cheap (no store write per
       call). When the table has waited on a seat longer than `games.idleMs` (default 60 s), the kit stores one `idle` event
       for that stretch once it ends (the seat acts, the wait moves on, the seat goes out or is removed, the game ends, or a
       report is filed and the open stretch is flushed).
     - The game's engine runs elsewhere and the server only relays: `note(roomId, { kind: 'idle', seat, ms, connected? })`
       with the stretch measured by the engine. The game vouches for it, as it does for every event.
   - **`idle` event:** `{ seat, ms, connected }`, stamped at the stretch's start. `connected` comes from the kit's own
     disconnect state when the game leaves it out. This tells "idle at the keyboard" from "dropped".
   - **Activity summary per seat** (`StaffGameRecord.seats[].activity`, computed when read): tracked, idle stretches, longest
     and total idle, disconnects past blips and total time away, blips, how the seat ended, and the time the seat played.
   - **The activity check on a report.** A reason can ask for it: `reporting.reasons[].check: 'activity'`. The built-in `afk`
     reason has it by default. A report under such a reason, filed live or with the game form of `submitAfter`, gets an
     `activityCheck` computed from the record:
     ```ts
     interface ActivityCheck {
       verdict: 'supports' | 'contradicts' | 'unclear' | 'pending';
       why: 'idle' | 'away' | 'left' | 'timed_out' | 'active' | 'removed' | 'checking'
          | 'not_tracked' | 'too_short' | 'no_game';
       idleStretches: number; longestIdleMs: number; awayMs: number; playedMs: number; window: { from: number; to: number };
       settleAt?: number;
     }
     ```
     - **Checking, then settled.** A false "doesn't support" would clear an idle player and dismiss a valid report in one click,
       so a live check that cannot be sure yet waits. It is stored as `pending` (why `checking`) when, at filing, the target has
       an open wait or an open disconnect, or the record's mode is `'engine'`.
       - It settles after `games.settleMs` (default `idleMs` + 30 s) over the same window. Idle stretches that began before the
         filing count, including ones reported late.
       - It settles when staff read it, or in the retention pass. Once settled it never changes.
       - A report filed after the game settles at once.
     - **`supports`:**
       - the target was idle at least `idleMs` while the table waited on them;
       - they were away (disconnected past blips) at least `idleMs` in total;
       - they went out by leaving, timing out or forfeiting;
       - a bot took their seat because they left, conceded or were away.
     - **`contradicts`:** the record tracked activity, complete (not cut short, and fed), for at least `games.minCheckMs`
       (default 5 minutes) of the target's play, and none of the above happened.
     - **`unclear`:** no game, not tracked, too short, or the target was removed in the window (by a vote, the host or staff).
       In those cases the moderator reads the record.
     - The window is the target's time in the game up to the filing (`roomAt` for a report after the game).
   - **Hub.** The case shows the check as a fact, in plain words:
     - "Activity check: supports the report. The table waited on them 3 times for over a minute (longest 4m 10s); connected
       the whole time."
     - "Activity check: doesn't support the report. Over 22 minutes of play they never kept the table waiting a minute and
       stayed connected."

     Each check links to the game record. On the Simple card, a check that contradicts makes the suggestion a one-click
     dismiss ("The game's activity record shows they were playing"). Dismissing counts toward the reporter's false-report
     rate, the existing reporter accuracy that ranks habitual false reporters lower. A check that supports adds a line to the
     suggestion, and the moderator still decides. Nothing acts automatically. The AI read gets the check in its case context.
   - **Player side.** The report dialog's hint for a reason with `check: 'activity'` says the game's activity record will be
     checked. That is honest, and it discourages a spite report before it is filed. The words are editable like the other
     reason texts.

## Non-goals

- No player-facing route or view: the record is staff-only (players have their own game logs).
- No inference: the kit never turns seating calls into events. The game says what happened.
- No replay or game-state storage; `reporting.evidenceUrl` is the place for a game's own replay or logs.

## Storage

Migration 30, additive: `kit_games (id, room_id, scope, tags, started_at, ended_at, last_at, keep_until, seats, events, cut)`,
`kit_game_seats (game_id, seat_id, subject)` indexed by subject, and `kit_reports.game_id` (NULL on existing rows). Store methods
are optional (`hasGameMethods`), like snapshots and signals; without them `start` answers null and reports carry no game. Both
bundled stores implement them and pass a new contract suite.
