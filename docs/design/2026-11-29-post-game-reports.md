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
   interface AfterReportInput {
     roomId: string;                       // the room the conduct happened in
     roomAt: number;                       // when it happened, epoch ms (the room's time, shown to staff)
     reporter: RawWho & { handle: string }; // resolved to a person exactly as seating resolves a RawWho
     target: RawWho & { handle: string };
     reason?: string | null;               // same reasons and flows as submit
     note?: string;
     evidenceRef?: string | null;          // same rules as submit
     snapshotId?: string | null;           // a snapshot from cw.evidence.snapshot
   }
   ```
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
