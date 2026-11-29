# Reports after the game, evidence snapshots, removal signals

Status: design, 2026-11-29. Release 0.3.0 (new public API, additive).

## Why

Games with tables, hosts and kicks share one gap: the player most likely to have a complaint (the one who was removed, by a
host or by a table vote) is off the room by the time they want to report it. `cw.reports.submit` needs the reporter seated in
the live room, and the evidence buffer (100 lines, 15 minutes, memory only) is gone soon after the room ends. A game can carry
its own record of what happened (`evidenceRef`), but the chat around the moment is lost, and nothing on a person's record says
"removed by a table vote three times this week".

## What the kit adds

1. **`cw.evidence.snapshot(roomId): string | null`.** Copies the room's evidence buffer as it is now (the same lines and people
   a live report would take) into the store, and returns the snapshot id. The game calls it at moments that matter (a kick, a
   removal vote). Null when moderation is off, the store keeps no snapshots, the buffer is empty, or the store failed. Never
   throws.
   - Kept `retention.snapshotsMs` (default 7 days), purged by the retention sweep. A report that cites a snapshot copies its lines
     into the report's own excerpt, so the report's retention governs from then on; no promotion step.
   - Privacy: a snapshot is chat text plus people, the same category as report excerpts. Export includes it; erase treats a
     snapshot's lines exactly as it treats a report excerpt's lines.

2. **`cw.reports.submitAfter(input): Promise<ReportResult>`.** A report filed after the room is gone. The game's server vouches
   that both people were there (it is the authority on its own rooms); the kit never reads seating for it.
   ```ts
   // One side of the report: a raw identity, or a subject id the game kept.
   type AfterWho =
     | (RawWho & { handle: string })           // resolved to a person exactly as seating resolves a RawWho
     | { subject: SubjectId; handle: string }; // a subject the kit issued (cw.rooms.subjectAt), canonicalized like every other id

   interface AfterReportInput {
     roomId: string;                       // the room the conduct happened in
     roomAt: number;                       // when it happened, epoch ms (the room's time, shown to staff)
     reporter: AfterWho;
     target: AfterWho;
     reason?: string | null;               // same reasons and flows as submit
     note?: string;
     evidenceRef?: string | null;          // same rules as submit
     snapshotId?: string | null;           // a snapshot from cw.evidence.snapshot
   }
   ```
   - The `{ subject }` form exists because a game's server often no longer has a guest's raw client key once the room is gone, but it can keep the subject id it read during the game with
     `cw.rooms.subjectAt(roomId, seat)` (staff-side, never sent to a player). The two forms mix freely (a `RawWho` reporter with a `subject` target). A merged-away alias resolves to the person it was merged into
     (so it can be `self`). An empty, unknown or non-text `subject` is `not_player`, and naming a subject the kit never issued creates nothing.
   - Same refusals as `submit` (`off`, `not_player` when either side has no identity, `self`, `suspended`, `rate`, `duplicate`,
     `reason_required`, `reason_unknown`), plus **`too_late`**: `roomAt` is older than `reporting.afterWindowMs` (default 7 days)
     or in the future beyond one minute of skew.
   - Excerpt: the snapshot's lines when `snapshotId` names a stored snapshot for the same `roomId`; otherwise the room's live
     buffer if it still has one; otherwise none (the hub's existing "No chat lines were saved with this report." line).
   - The report row carries **`filedAfter: number | null`**, the `roomAt` for a report filed after the game (null for every other
     report). It reaches staff views and the hub, nothing player-facing.
   - Budget, duplicate (per reporter, target and room), suspension and the `onReport` hook behave as for `submit`.

3. **Built-in signal kinds** any game with removals can record (they sit beside `flood_triggered`):
   - `vote_removed`: "Removed by a table vote", on the person removed.
   - `removal_vote_failed`: "Started a removal vote that failed", on the person who started it.
   - `host_removed`: "Removed a player as host", on the remover.
   Negative polarity, default weight; a game may relabel or reweight them in its profile like any built-in.

4. **Hub.** The report view shows "Filed after the game" with the room's date when `filedAfter` is set. Nothing else changes:
   the evidence link (`reporting.evidenceUrl`) and the empty-excerpt line already exist.

## Settled while building it

Choices the first version of this note left open:

- **Order of refusals for `submitAfter`:** `off` (disabled, or an input that is not an object, with no room id, a non-finite `roomAt` or a side without a text `handle`), `reason_required` / `reason_unknown`, `too_late`,
  `not_player`, `self`, `suspended`, `rate`, `duplicate`. `too_late` comes before anyone is looked up, so a stale report creates no person. `roomAt` exactly `afterWindowMs` old is in time; one minute ahead is in time.
- **`reporting.afterWindowMs`** is a reporting setting like `evidenceUrl` (code, policy layer, `cw.policy`): a whole number of milliseconds from 1 hour to 30 days, default 7 days. **`retention.snapshotsMs`** is 0 or more,
  default 7 days, and is not counted in `PurgeResult` (as `purgeLinks` is not).
- **Tags and scope.** The report's room tags (and so its staff scope) come from the snapshot when one is used, and from the live roster otherwise (empty once the room is closed).
- **No follow-up window.** The answer has no `detailUntil`: the report has no seat, so `addDetail` cannot match it.
- **Privacy.** A snapshot's lines fall in the existing `report_lines` registry category (its tables, JSON columns and subject columns grow), not a category of their own; the export gains `sections.snapshots`
  (`[{ createdAt, lines: [{ ts, text }] }]`, the person's own lines only), and the erase counts a changed snapshot under `report_lines`.
- **Stores.** The three snapshot methods are optional on `Store`, like the signal methods, with `hasSnapshotMethods` as the capability check. `MemoryStore` has them directly (they are small); `SqliteStore` has them from
  migration 29 (block 1: `kit_evidence_snapshots`, block 2: `kit_reports.filed_after`).
- **Hub.** One line, "Filed after the game, {date}" (the room's own time), among the facts of the case in the Detailed view and as a quiet line on the Simple card; nothing in the queue.

## Non-goals

- No player HTTP route for `submitAfter`: the game's server is the only caller (it holds the record of who was in the room).
  A route can come later if an adopter needs one.
- No automatic snapshots: the kit cannot know which moments matter to a game.
- No change to `submit`, seating, or the live buffer's window.

## Storage

One migration for the release (29), additive: `kit_evidence_snapshots (id, room_id, created_at, excerpt, people, tags)` and
`kit_reports.filed_after INTEGER` (NULL on every existing row). Store methods are optional, like the signal methods:
`insertEvidenceSnapshot`, `loadEvidenceSnapshot`, `purgeEvidenceSnapshots`. A store without them makes `snapshot` answer null and
`submitAfter` fall back to the live buffer. Both bundled stores implement them and pass the contract suite.
