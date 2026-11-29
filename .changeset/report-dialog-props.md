---
"@chatwarden/player-react": minor
---

`ReportDialog` takes two optional props and words a refusal by its code. Additive: nothing in it breaks a 0.2.x input.

- **`defaultReason?: string`** is the reason chosen when the dialog opens. It is used only when it is an id in `reporting.reasons`, and ignored otherwise; it is read once, on open, and a reason that asks for a note opens the note.
- **`onReasonChange?: (id: string | null) => void`** is called when the player changes the reason, with its id, or `null` when they go back to none. It is not called for `defaultReason`.
- **Refusal text by code.** The dialog looks up `player.report.refused.${code}` in the active catalogue. The nine built-in codes keep their text; a host may add a key for a code of its own, and a code with no key in the active locale or English still shows `player.report.refused.unknown`.
