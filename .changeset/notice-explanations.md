---
"@chatwarden/core": minor
"@chatwarden/store-memory": minor
"@chatwarden/store-sqlite": minor
"@chatwarden/http": minor
"@chatwarden/hub-react": minor
"@chatwarden/player-react": minor
---

What happened, and what to do next time. A sanction notice used to name only the rule it cites, so a player warned for going quiet in a game read "No throwing, stalling or ruining games on purpose" and nothing else. A notice now says what happened in one plain line and what to do instead in another, above the rule. Additive, with two starter rule titles reworded (see below).

**API**

- **Explanations** (`@chatwarden/core`, also on `@chatwarden/core/notice-copy`): `NOTICE_EXPLANATIONS` is the closed list (`harassment`, `hate`, `sexual`, `threat`, `spam`, `personal_info`, `name`, `impersonation`, `cheating`, `griefing`, `afk`, `false_report`), with `isExplanationId` and `defaultExplanation(reasons, { reasonId, isTarget, rule })`.
- **Decisions:** a decision action takes `explain` (an explanation id, or `null` for none). Left out, the person reported gets the explanation of the report's reason and anyone else acted on gets `false_report` under CR 8, otherwise none. Any other value is refused (`invalid`, 400 on the staff route). Not part of the decision key. A note sends no notice, so it carries none. An appeal that lightens a sanction keeps the explanation of the notice it replaces.
- **Notices:** `PlayerNotice.explain` and `NoticeRow.explain` (absent when there is none). `noticeView` gains `what`, `next`, `whatLabel` and `nextLabel`; `what` is null for a notice without one, for a message or a report outcome, and for an id the words do not have. The words are `player.notice.what.<id>`, `player.notice.next.<id>`, `player.notice.whatLabel` and `player.notice.nextLabel`, in English, Spanish and Portuguese (machine drafts). A game can reword any of them; a translation that lacks them shows no explanation rather than English. The notice email carries the same two lines. `planNotices` takes `explain` on a decision action and on an appeal's original.
- **Player** (`@chatwarden/player-react`): the notice dialog draws the two lines in a labelled group between the body and the facts; "My record" shows the "what happened" line. The dialog's scrim pads its top by `--cw-inset-top` (default `0px`): a page that keeps a fixed header above its dialogs sets it to the header's height, and no kit dialog's top is hidden under it.
- **Hub** (`@chatwarden/hub-react`): "What the player sees" shows the two lines, and the full action editor has "What the player is told happened" (the default follows the report's reason; "Nothing more (the rule only)" sends `null`). The hub always sends the explanation it previewed.

**Rules**

- CR 6 is now "No stalling, throwing or abandoning games" ("on purpose" told a player who had lost their connection that they threw the game), and its text names leaving or stopping play while others are still in it.
- The relaxed CR 2 title is now "No harassing or threatening other players" (the old "No harassment or threats" read as cut off when it was all a notice said). Its text is unchanged.

**Store**

- `@chatwarden/store-sqlite` migration 31 adds `kit_notices.explain` (nullable text, no default, no check). Additive and one way. It is a migration of its own because 30 already shipped in a 0.4.0 pre-release.
