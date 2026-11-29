---
"@chatwarden/core": minor
"@chatwarden/store-memory": minor
"@chatwarden/store-sqlite": minor
"@chatwarden/hub-react": minor
---

Reports after the game, evidence snapshots and removal signals. Additive: nothing in it breaks a 0.2.3 input.

- **`cw.evidence.snapshot(roomId)`** (`@chatwarden/core`) copies a room's evidence buffer as it is now (the lines and people a live report would take) into the store and returns the snapshot id, or `null` when moderation is off, the store keeps no snapshots, the buffer is empty or the store failed. It never throws. A snapshot is kept `retention.snapshotsMs` (default 7 days, 0 or more). The kit takes no snapshot by itself: your game calls it at a moment that matters (a kick, a removal vote).
- **`cw.reports.submitAfter(input)`** files a report once the room is gone. It is for your server only (there is no player route): the server vouches that both people were there, and the kit reads no seating. `reporter` and `target` are each a `RawWho` plus `handle`, resolved to a person as seating resolves one, or `{ subject, handle }`, a subject id the kit issued (`cw.rooms.subjectAt`, kept from the game; canonicalized like every other id). `roomAt` is when it happened; `snapshotId` supplies the chat lines when it is a snapshot of the same room (a snapshot of another room is never used), else the room's live buffer is used if it still has one. The refusals are those of `submit` plus `too_late` (`roomAt` older than `reporting.afterWindowMs`, default 7 days, 1 hour to 30 days, or more than a minute in the future). Budget, duplicate check, suspension, `onReport` and `report.created` are as for `submit`. The answer has no `detailUntil`.
- **`StoredReport.filedAfter`** is the `roomAt` of a report filed this way, `null` on every other report. It is in the staff views (`cw.reports.get` and `list`) and the admin report body, never in anything a player sees. **`@chatwarden/hub-react`** shows "Filed after the game, {date}" on the case (Detailed and Simple views, English, Spanish and Portuguese).
- **Three built-in signal kinds** join `flood_triggered`, all negative with weight 1: `vote_removed` ("Removed by a table vote", on the person removed), `removal_vote_failed` ("Started a removal vote that failed", on the person who started it) and `host_removed` ("Removed a player as host", on the remover). A game records them with `cw.signals.record` with no declaration, and may relabel or re-weight them in its profile.
- **Settings.** `reporting.afterWindowMs` (a whole number of milliseconds from 1 hour to 30 days, default 7 days) and `retention.snapshotsMs` (default 7 days, 0 or more).
- **Privacy.** A snapshot is chat text and people, the same kind of data as a report's excerpt: `cw.privacy.export` lists the lines the person wrote in each snapshot (`sections.snapshots`), and `erase` replaces them with the marker `[erased]` (counted under `report_lines`). The registry's `report_lines` category now claims `kit_evidence_snapshots`.

Upgrade notes:

- **SQLite migration 29 is one-way: back up the database file before upgrading.** It is the one migration of the release and only adds `kit_evidence_snapshots` and `kit_reports.filed_after`; no row is touched. A 0.2.3 or older build refuses a database at version 29.
- **New optional `Store` methods:** `insertEvidenceSnapshot`, `loadEvidenceSnapshot` and `purgeEvidenceSnapshots` (`hasSnapshotMethods(store)` checks them). Without them `snapshot` answers `null` and `submitAfter` uses the live buffer. A custom store's `insertReport` must keep `filedAfter`, and its report reads should return it (`ReportRecord.filedAfter`, `null` when none); a store that omits it reads as `null` in the staff views.
- **Type changes to watch for in exhaustive code:** `ReportRefusal` has a new member, `too_late`; `ResolvedReporting` has a new field, `afterWindowMs`; `BUILTIN_SIGNAL_KINDS` has four keys (`BuiltinSignalKind`), so `cw.signals.kinds()` lists four built-in kinds; `PrivacyExport.sections` and `SubjectExport` have an optional `snapshots`.
- **Peer ranges.** 0.3.0 falls outside every `^0.2.x` peer range: set every `@chatwarden/*` peer range to `^0.3.0` by hand before `npm run version` (RELEASING.md, "Each release"). `@chatwarden/hub-react` needs a `@chatwarden/core` that sends `filedAfter` to show the line; with an older server it shows nothing and works as before.
