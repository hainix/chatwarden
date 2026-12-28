---
"@chatwarden/core": minor
---

Reports on a chat the game keeps itself. `cw.reports.submitAfter` takes `lines`: up to 100 lines from the game's own store (messages between friends, a guild board), where the kit's 15 minute buffer is long gone when somebody reports.

- `lines` (`{ by: 'reporter' | 'target', text, at }`) are the report's excerpt and win over `snapshotId` and the live buffer. `lineIndex` is the line reported, `tags` say what kind of room it was.
- With them the report may be up to 31 days late whatever `reporting.afterWindowMs` says, and it is not shown as filed after a game.
- Additive: a call without `lines` behaves as before. New exports: `AFTER_LINES_MAX`, `AFTER_LINES_WINDOW_MS`, the type `AfterReportLine`.
