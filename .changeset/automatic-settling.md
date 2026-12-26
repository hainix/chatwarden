---
"@chatwarden/core": minor
"@chatwarden/store-memory": minor
"@chatwarden/store-sqlite": minor
"@chatwarden/http": minor
"@chatwarden/discord": minor
"@chatwarden/hub-react": minor
---

Automatic settling: close the reports that need nobody. Most reports end with nothing done to a player, and a person still opened every one. `createChatwarden({ settle })` lets the kit close or file those itself and keeps a measured sample for people. Off for everyone who upgrades.

- **Two lanes, each off until an owner turns it on.** `record` rests on facts the server witnessed; `ai` on two reads that agree nothing breaks a rule, the second asked to find the breach. Nothing is ever done to a player, a settled report says nothing about its reporter, and any of them can be reopened.
- **What closes is yours to set.** `record.games` and `record.windowDays` (how many games are filed before a person looks), `record.reasons` (more reasons on the same count, such as throwing), `record.silent` (chat reports with no line by the reported person) and `ai: { trial: false }` for a server that measured the lane on its own past reports.
- **The person who gets the next report is told.** `suggest` takes a `reportId`: once the filings are used up it names the earlier games, says how many the game record backs, and suggests the repeat step.
- **An AI summary over 160 characters is cut**, where the whole answer was refused before.
- **The hub** has the switches in Settings > AI, an "Automatic" choice in the reports list and Reopen on the case. The **Discord feed** posts a report only once it needs a person.
- **The activity check can disagree.** It no longer counts conceding as leaving, and it needs `games.supportIdleMs` (3 minutes in all, by default) of waiting or time away to support a report; less is unclear.
- **Fixed:** a longer `games.idleMs` over a preset was refused, because the preset's own `settleMs` stayed behind. The numbers that follow from it now move with it.
- **Migration 32 (SQLite)** adds `kit_reports.settled`, `kit_settle_lanes` and `kit_settles`. It is one way: back up the file before upgrading.
