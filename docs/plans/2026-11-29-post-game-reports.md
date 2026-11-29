# Reports after the game (0.3.0) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A game's server can snapshot a room's chat at a moment that matters, file a report after the room is gone, and record removal signals; staff see the report marked "filed after the game".

**Architecture:** Snapshots reuse the report excerpt shape (`ReportService.snapshotOf`), stored through new OPTIONAL store methods (like signals). `submitAfter` shares `submit`'s reason, limits, duplicate, store and notify path; only identity resolution (RawWho, not seats) and the excerpt source differ. Signal kinds are three rows in `BUILTIN_SIGNAL_KINDS`.

**Tech Stack:** TypeScript ESM, vitest, node:sqlite store, React hub.

**Spec:** `docs/design/2026-11-29-post-game-reports.md`.

## Global Constraints

- Never run a full suite: `npx vitest run <file paths>`; a package once at the end of a task (`npx vitest run packages/<pkg>`).
- Test first: failing test seen red, then the change; variants and edge cases.
- Synthetic terms only (zorbak, vlemmo, quissel, drakkuun, fenrisk, tarvo, snerp, glarn). Never a real game's name.
- `git commit -s` (DCO), pathspec commits with several agents in the worktree; `git add` new files first.
- One migration for the release: version 29, labelled blocks, additive only (`packages/store-sqlite/src/migrations.ts`).
- Every hub string through `t()`, with the hub's existing locales.
- Public API additions are locked by the existing API tests (find them: `packages/*/test/api*.test.ts`, the core export lock); update them deliberately.
- Release 0.3.0 via changesets; npm publish is the maintainer's call, not part of this plan.

## Review Focus

1. A snapshot id from ANOTHER room passed to `submitAfter`: never used (falls back to the live buffer or none).
2. An erased person: their lines in a stored snapshot are erased like report excerpt lines, and an export includes snapshots.
3. `submitAfter` with a reporter or target that resolves to no person (guest with no key): `not_player`, budget untouched.
4. The same reporter reports the same target live and then after the game: `duplicate`.
5. A store without the snapshot methods: `snapshot` is null, `submitAfter` still works on the live buffer.

---

### Task 1: snapshot storage (store contract, memory, sqlite, retention, privacy)

**Files:** `packages/core/src/types.ts` (Store: optional `insertEvidenceSnapshot(row: EvidenceSnapshotRow): boolean`, `loadEvidenceSnapshot(id: string): EvidenceSnapshotRow | null`, `purgeEvidenceSnapshots(before: number): number`; `EvidenceSnapshotRow { id; roomId; createdAt; excerpt: ReportExcerptLine[]; people: SubjectId[]; tags: Record<string,string> }`), `packages/core/src/retention.ts` (`snapshotsMs`, default `7 * DAY_MS`, swept with the others), privacy registry + `eraseSubjects`/`exportSubjects` in both stores, `packages/store-memory/src/*`, `packages/store-sqlite/src/{migrations.ts,sqliteStore.ts,privacy.ts}` (migration 29 block 1), `test/contract/snapshots.contract.ts` (new, registered in `test/contract/index.ts`).

- [ ] Failing contract tests: insert/load round trip (deep copies: mutating the returned row changes nothing); unknown id null; purge by `createdAt` strictly before; retention sweep purges at 7 days and keeps at 7 days minus 1 ms; erase replaces an erased person's lines exactly as report excerpts are treated; export lists the person's snapshot lines; a store without the methods is detected (capability check like `hasSignalMethods`).
- [ ] Run `npx vitest run test/contract/...` for memory and sqlite → red.
- [ ] Implement; migration 29 block 1.
- [ ] Green; `npx vitest run packages/store-memory packages/store-sqlite`.
- [ ] Commit `feat(core,stores): evidence snapshots storage`.

### Task 2: `cw.evidence.snapshot`

**Files:** `packages/core/src/reports.ts` (export the excerpt builder `snapshotOf` as a method usable by both), `packages/core/src/chatwarden.ts` (facade `evidence: { snapshot(roomId: string): string | null }`), core API lock test.

- [ ] Failing tests (`packages/core/test/evidenceSnapshot.test.ts`): returns an id and stores the buffer's lines with `p` indexes and people; empty buffer → null and nothing stored; moderation off → null; store without methods → null; store throws → null and one logged event by class; the stored excerpt does not change when later lines arrive.
- [ ] Red, implement, green. Commit `feat(core): cw.evidence.snapshot`.

### Task 3: `cw.reports.submitAfter` and `filedAfter`

**Files:** `packages/core/src/reports.ts` (`AfterReportInput`, `submitAfter`, refusal `too_late` added to `ReportRefusal`), `packages/core/src/types.ts` (`StoredReport.filedAfter: number | null`), `packages/core/src/reporting.ts` (`afterWindowMs`, default 7 days, validated like other reporting settings), both stores + migration 29 block 2 (`kit_reports.filed_after`), staff report views (`staffReports.ts`: carry `filedAfter`), `packages/core/src/chatwarden.ts` (facade; announce like `submit`), contract `reports.contract.ts` (column round trip).

- [ ] Failing tests (`packages/core/test/reportsAfter.test.ts`): files with the snapshot's excerpt; a snapshot of another room is ignored (live buffer used); no snapshot and no buffer → empty excerpt; live buffer used when no snapshot id; `too_late` past the window and for a future `roomAt` beyond 60 s; `not_player` for either side without identity (budget untouched); `self` for the same person by different keys merged; `duplicate` after a live report of the same pair in the room; `rate`, `suspended`, `reason_required`, `reason_unknown` as `submit`; `evidenceRef` rules as `submit`; `filedAfter` is `roomAt` on the row and null on `submit`'s rows; `onReport` called once.
- [ ] Red, implement (share `run`'s path: factor the part after identity resolution so both call it), green; `npx vitest run packages/core packages/store-memory packages/store-sqlite`.
- [ ] Commit `feat(core): reports after the game (submitAfter, filedAfter)`.

### Task 4: built-in removal signal kinds

**Files:** `packages/core/src/signals.ts` (`BUILTIN_SIGNAL_KINDS` gains `vote_removed` "Removed by a table vote", `removal_vote_failed` "Started a removal vote that failed", `host_removed` "Removed a player as host", polarity negative), signal docs.

- [ ] Failing tests: each kind records without a profile declaration; labels and polarity in `kinds()`; a profile may relabel/reweight them; counts reach `forRecord`.
- [ ] Red, implement, green. Commit `feat(core): built-in removal signal kinds`.

### Task 5: hub marker

**Files:** `packages/hub-react/src/screens/Report.tsx` (a meta row "Filed after the game, {date}" when `filedAfter` is set), `packages/hub-react/src/i18n.ts` (+ the hub's other locales), hub tests.

- [ ] Failing test: marker shown with the date for a `filedAfter` report and absent otherwise; the existing empty-excerpt line shows for an after-report with no lines.
- [ ] Red, implement, green; check in a real browser at desktop and 360 px, light and dark (preview harness). Commit `feat(hub): filed after the game marker`.

### Task 6: docs and release prep

- [ ] Docs: the reporting guide (after-game reports, snapshots), the signals guide (three kinds), `docs/status.md`. A changeset (minor: 0.3.0). No publish.
- [ ] Package gates for core, both stores, hub-react; open the PR; merge once CI is green.
