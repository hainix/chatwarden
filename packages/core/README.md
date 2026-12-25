# @chatwarden/core

The moderation engine of Chatwarden, the open-source chat moderation kit for games. You give it your chat lines, your reports
and a small description of how to tell players apart. It decides what to deliver, what to refuse, who to time out, and what a
moderator sees. It does not open sockets, serve HTTP or touch a disk: those are the other packages.

What it does:

- **Chat.** Checks each line against your matcher, a length and rate limit, and the sanctions in force. A line is delivered, or
  refused with a reason.
- **Reports.** Players report each other. The kit keeps the evidence, limits abuse of the report button, and builds the
  moderators' queue.
- **Decisions and sanctions.** A moderator decides a report. The kit writes the warnings, timeouts and bans, with a notice for
  the player and an audit row for the staff.
- **A written standard.** One preset (`relaxed`, `standard` or `strict`) sets the ladder, the starter Community Rules and the
  code of conduct players read.
- **Identity without identifiers.** Client keys and IP addresses are hashed on the way in, and people are tracked by an opaque
  subject id.

It has no runtime dependencies and imports no `node:` module, so it also runs in a browser.

Status: pre-release, as-is, no support promise.

## Install

```sh
npm install @chatwarden/core
```

Core stores nothing itself. To run the quick start below you also need a store and a matcher:

```sh
npm install @chatwarden/core @chatwarden/store-sqlite @chatwarden/matcher
```

`@chatwarden/store-sqlite` and `@chatwarden/matcher` (and the other kit packages) list `@chatwarden/core` as a peer dependency,
so your project has exactly one copy of it. Node 22.13 or newer. The package is ESM only; a CommonJS app can `require()` it on
Node 22.13 or newer (see the [root README](https://github.com/hainix/chatwarden#commonjs)).

## Quick start

Copy this, then change `platform.identify` to read your own connections.

```ts
import { createChatwarden, type Platform } from '@chatwarden/core';
import { LiveTerms } from '@chatwarden/matcher';
import { syntheticTermPack } from '@chatwarden/matcher/fixtures';
import { openStore } from '@chatwarden/store-sqlite';

// What one of your connections looks like. Yours may be a socket, a session or a request.
interface Connection {
  playerToken: string; // a stable, secret per-player value (not shown to other players)
  remoteAddress: string; // the REAL client address; behind a proxy, parse X-Forwarded-For yourself
}

// How to find out who is behind a connection. Give raw values: the kit hashes them before it stores anything.
const platform: Platform = {
  identify: (ctx) => {
    const conn = ctx as Connection;
    return { clientKey: conn.playerToken, ip: conn.remoteAddress };
  },
};

const store = openStore({ path: './chatwarden.db' });

// The slur matcher. This demo uses the invented test words; use your own term pack in production.
const matcher = new LiveTerms({ store, pack: syntheticTermPack(), clock: { now: () => Date.now() } });
await matcher.load();

const cw = await createChatwarden({
  store,
  secret: process.env.CHATWARDEN_SECRET!, // 32+ random characters; keep it stable and private
  platform,
  matcher,
  profile: 'standard', // 'relaxed', 'standard' or 'strict'
});

// A player connects: seat them in a room under a display name.
const connection: Connection = { playerToken: 'token-from-your-login', remoteAddress: '203.0.113.7' };
cw.rooms.seatConnection('lobby', 'seat-1', connection, 'Ada');
cw.rooms.seat('lobby', 'seat-2', { clientKey: 'another-players-token', ip: '198.51.100.4' }, 'Bo'); // or by raw identity

// A chat line arrives: ask the kit what to do with it.
const result = cw.chat.accept('lobby', 'seat-1', 'hello everyone');
if ('deliver' in result) {
  console.log('send to the room:', result.deliver.text); // may be starred if you turned profanity starring on
} else {
  console.log('tell this player only:', result.refuse.reason); // 'blocked', 'rate', 'restricted', ...
}

// Ada reports Bo from inside your game.
const filed = await cw.reports.submit({
  roomId: 'lobby',
  reporterSeat: 'seat-1',
  targetSeat: 'seat-2',
  reason: 'harassment', // optional: a one-tap report with no reason is fine (see "Reporting settings")
  note: 'kept at it after I asked them to stop',
});
console.log(filed.ok ? `report ${filed.reportId} filed` : `not filed: ${filed.refused}`);

await cw.close(); // flushes background writes and closes the store; call it on shutdown
```

For the moderators' screens and the player's notices, mount the routes in
[`@chatwarden/http`](https://github.com/hainix/chatwarden/tree/main/packages/http) rather than calling the facade by hand.

## What you get back

`createChatwarden` resolves to one object, `cw`, with these parts (the TypeScript types are the full reference):

| Part | What it is for |
| --- | --- |
| `cw.rooms` | `seat`, `seatConnection`, `unseat`, `close`: who is in which seat of which room. `setPace(roomId, pace)` and `pace(roomId)` give one room its own slow mode, burst limit and repeat rule, in this process only. See "Slow mode and flood control". |
| `cw.chat.accept(room, seat, text)` | The answer for one line: `{ deliver }` or `{ refuse: { reason } }`. `visibleTo` applies a viewer's mutes; `hiddenFor(room, senderSeat)` lists the seats it is false for, at a cost of the people who muted or blocked the sender rather than the seats in the room. `restricted(who)` says whether a person is chat-restricted, for typing indicators; `restrictedBySubject(subject)` says the same for a subject id from `cw.rooms.subjectAt`, so a server that keeps a connection open need not keep the player's key to ask again. |
| `cw.mutes` | A player mutes another player for themselves only. |
| `cw.signals` | What your game records about a player, counted by distinct source: `record`, `counts`, `kinds`, `boosted`, `forRecord`. See "Signals". |
| `cw.evidence` | `snapshot(roomId)` copies a room's chat as it is now and returns an id you can keep past the room (0.3.0). See "Reports after the game". |
| `cw.games` | The record of one game in a room, written by your server: `start`, `note`, `end`, `current`, `waiting` and `acted` (your server), `get`, `list` and `chat` (staff). Reports carry the game and an AFK report is checked against its activity (0.4.0). See "Game records". |
| `cw.reports` | `submit` and `addDetail` (players; see "Reporting settings"), `submitAfter` (your server, once the room is gone; see "Reports after the game"), `list`, `get` and `reporterRecord` (staff). `reporterRecord(person)` is how the reports a person filed stand: `{ reports, open, actioned, dismissed, badFaith, suspendedUntil, reasonMatched, reasonDecided, accuracy }`. `reporterAccuracy(people)` is how often each person's recent reports turned out to be unfounded (see "Reporter accuracy"). |
| `cw.decide(input)` | A moderator closes a report and writes the sanctions and notices in one transaction. Safe to send twice. `reason` is required, except for a `no_action` with no actions (a one-click dismissal): leave it out and the standard reason `NO_ACTION_DEFAULT_REASON` (`No action needed`) is stored. |
| `cw.sanctions` | `apply` and `revoke`, for a moderator who acts without a report. `forPerson(subject)` and `list({ cursor?, limit?, source? })` (staff) read sanctions as `SanctionGroupView`s: one per group, built from the person's own row, so no IP, hash or stored value is in them. |
| `cw.blocked` | `list({ days })` and `countsByTerm({ days })` (staff), with `days` 1, 7 or 30: the lines the slur filter blocked, with the raw text, and the strikes per term. `names({ days })` lists the blocked names kept as evidence with `names.keepBlocked`. |
| `cw.reports.dismissMany(input)` | Staff. "Nothing wrong here" for every open report about one person (`scope: { person }`, merged aliases included) or from one reporter (`scope: { reporter }`) in one call: at most 200 (`BULK_DISMISS_MAX`), `more: true` when there are more. Each report is closed like a single `no_action` decision with no actions and the standard reason (its own transaction, its own `report.closed` event); a bulk never marks bad faith and never counts toward a suspension. A case another moderator holds is skipped and counted unless `ignoreClaims`; `dryRun` counts and writes nothing. It writes no audit row: the staff layer does. Safe to run again. |
| `cw.cases` | The team workbench (staff): `claim(person, actor, { takeOver? })` and `release` a soft claim on a person's case (`releaseWhenDone` is what a decision does: it ends the claim only when the person has no other open report, so one case per person is held until its last report is decided), `next(actor, { category?, reason?, rankDownHabitual? })` to claim the oldest open case nobody holds (with `rankDownHabitual`, a case whose open reports all come from habitual false reporters and none has waited 24 hours is served after the ordinary ones, never skipped for good), `holder` / `holders` to read claims, and `view` / `viewers` for who has a case open. A claim lasts 10 minutes from the last beat on your clock, lives in the store (so several server processes on one database agree, and two moderators racing for one case never both win), and is a courtesy: the core never refuses a decision because of one (the HTTP routes do). Viewing is a 30 second hint kept in this process's memory and never stored; it tracks only people with an open report, and one actor keeps at most 20 cases open. A claimer that loses a database lock race to another process is retried (3 attempts) and gets the normal "claimed" answer. |
| `cw.changes.token()` | A cheap, opaque change token for the queue. It differs after any report filed or decided, sanction applied or revoked, rule gap closed, claim taken, taken over or released, or saved reason changed, and is the same otherwise (a claim heartbeat does not move it). It is kept in the store, so a restart does not rewind it (the in-memory store is the exception: it starts again at "0"). |
| `cw.reasons` | Saved decision reasons (staff): `list`, `add({ label, text })`, `update(id, patch)` and `setActive(id, active)`. A label is up to 40 characters, a text up to 500 (counted as characters, an emoji is one), at most 200 reasons; a label holds no control character, a text none but a newline. |
| `cw.notices` | A player's pending notices, acknowledgements and "My record". Built so no identifier can leak. |
| `cw.doors` | `check` a person at the door (login, join) against bans. |
| `cw.names` | `check(text, opts?)`: may a player use this as a name? (`name_not_allowed`, and `name_profane` with `names.profanity`). new in 0.1.9: `flagged`, `requireRename`, `pendingRename`, `renamed`, `renamesEnabled`, `renamesOf`. See "Names". |
| `cw.appeals` | Appeals against sanctions: `file`, `mine` (players), `list`, `get`, `decide`, `stats`, `openCount`, `forPerson` (staff). Off until `appeals.enabled`. See "Appeals". |
| `cw.people` | `canonical`, `aliases`, and `accountIds(subject)` (staff, server side only): the account ids you passed as `RawWho.accountId` for that person, so a game can find the player to rename. `automation` (new in 0.1.13): `get(subject)` and `set(subject, { allowed, code?, actor })`, a senior's "do not automate" mark. See "AI levels 3 and 4: the seams and the gate dashboard". |
| `cw.history`, `cw.suggest` | A person's recent record, and what the preset suggests as the next step. |
| `cw.rules`, `cw.profile`, `cw.limits`, `cw.summary`, `cw.documents` | The rules, standard and numbers in force, and the written code of conduct and guides. `cw.profile` and `cw.summary` are read live: the profile in force is your code's profile with the owner's stored edits on top (see "The editable profile"), so read it when you need it and never keep it. |
| `cw.policy` | The editable profile: `get` (it also reports `limits`, read only: the chat rate in force and the signals retention), `save`, `preview`, `reset` and `refresh`. The lengths a moderator is offered, the ladder, the first offences, the repeat rule, the area and severe rules and the guideline outcome texts can be edited at runtime and are stored in your store. |
| `cw.gaps`, `cw.audit` | Rule gaps for the periodic review, and the staff audit trail. |
| `cw.on(type, listener)` | Events: `report.created`, `report.closed`, `sanction.applied`, `sanction.revoked`, `gap.created`, `auto.restricted`, and, new in 0.1.9, `appeal.created`, `appeal.decided` and `rename.required` (ids, codes and times only, never a statement, a reason or a name). |
| `cw.privacy` | Privacy requests: `find`, `export`, `erase` (a receipt, a dry run, a stated safety remainder) and `statement`. The owner's, and on no player route. See "Privacy requests and legal hold". |
| `cw.legal` | Legal hold: `hold` a report for a closed code, `release`, `status` and a signed evidence `bundle`; `hold` emits `report.escalated`. See "Privacy requests and legal hold". |
| `cw.purge`, `cw.ready`, `cw.flush`, `cw.close` | Housekeeping. |

## Deciding a report

A moderator reads a report and decides it with one call. `cw.decide` closes the report, writes the sanction, writes the player's
notice and tells the people involved, all in one transaction, and sending the same decision twice applies nothing twice.

```ts
import type { DecisionResult } from '@chatwarden/core';

// The moderator decides the open report: a warning that shows the player their latest line.
const report = cw.reports.list({ status: 'open' }).items[0]!;
const decided: DecisionResult = await cw.decide({
  reportId: report.id,
  verdict: 'upheld', // 'noted', 'no_action' and 'bad_faith' are the others
  actor: 'moderator@example.com', // who decided, for the audit trail
  reason: 'kept insulting a teammate', // private: a player never sees it
  actions: [{ subject: report.targetPerson, kind: 'warning', durationMs: null, rule: 2, lineIds: report.ownLineIds[report.targetPerson]?.slice(-1) }],
});
console.log(decided.ok ? `applied ${decided.groups.length} action` : `not applied: ${decided.error}`);
```

`subject` is the staff reference the report names (`report.targetPerson`); it never goes to a player. `rule` must be an active Community
Rule, or `'uncovered'` with a `gapNote`. `lineIds` picks up to five of that player's own lines in the report to quote in their notice,
with blocked words starred out. A timeout is `kind: 'chat'` with `durationMs`. `cw.suggest(subject, level, rule)` says what the preset
would do next, for a moderator who wants a starting point. A failing store rejects the call, so catch it.

## Testing your own rules

To test your policy in your own tests, use the test kit in `@chatwarden/store-memory/testing`: a fake clock and a scripted chat over the memory store (see [store-memory](https://github.com/hainix/chatwarden/tree/main/packages/store-memory), "The test kit").
To wire a server quickly, after `npm install @chatwarden/http`, run `npx chatwarden init` (see [http](https://github.com/hainix/chatwarden/tree/main/packages/http), "The init command").

## The editable profile

The profile you give `createChatwarden` (a preset and `overrides`) is the **base**. An owner can change part of it while the game
runs: the lengths a moderator is offered (`durations`, and whether `customDuration` is allowed), the escalation `ladder`, the
`firstOffense` per conduct level, the `repeat` rule, `areaRules` and `severeRules`, and the outcome text of each written guideline
tier, and the reporting settings (see "Reporting settings"). The edits are a validated, versioned **layer** kept in your store, and `cw.profile` is the base with that layer on top.
Profanity handling is not editable: it stays in your code. Sanctions already given are not touched.

```ts
import { createChatwarden, type Platform } from '@chatwarden/core';
import { createMemoryStore } from '@chatwarden/store-memory';

const platform: Platform = { identify: (ctx) => ctx as { clientKey: string } };
const cw = await createChatwarden({ store: createMemoryStore(), secret: 'a-long-random-secret', platform, retention: false });

const HOUR = 3_600_000;
const { version } = cw.policy.get(); // 0 until something is saved

// What would this suggest for a clean record, a warning, a 24 hour restriction and a 7 day ban? Nothing is saved.
const layer = { durations: [HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR], firstOffense: { rude: { kind: 'chat' as const, durationMs: 6 * HOUR } } };
const preview = cw.policy.preview(layer);
if (preview.ok) console.log(preview.samples.clean.rude); // { label: 'Restrict chat 6 hours', kind: 'chat', durationMs: 21600000 }

// Save it. `version` is the one you loaded: if someone saved since, the answer is { ok: false, error: 'conflict' }.
const saved = cw.policy.save(layer, { version, actor: 'owner@example.com', reason: 'offer shorter timeouts' });
if (saved.ok) console.log(cw.profile.durations, saved.changed); // in force at once, here

cw.policy.reset('durations'); // put one section back to the base; reset() puts everything back
```

- **`cw.policy.get()`** returns `{ effective, base, layer, version, canSave }`. `layerError` (`{ path, kind }`) is also there when the stored layer
  cannot be used: it is then ignored, the base stays in force, and one `chatwarden.policy_layer_invalid` line is logged. `kind` is `'unreadable'`
  when the stored text could not be read at all (corrupted, not JSON, not an object), so the owner's edits are gone until they save again, and
  `'invalid'` when it was read but a setting is not valid (a field from a newer kit, say). A save or a full `reset()` repairs either.
  `layer` is the layer in force: a stored signal feed that can no longer be used (its kind is no longer declared in code, or its window is longer
  than `retention.signalsMs` now allows) is dropped alone, the rest of the layer stays, and `dropped` (`[{ feed, reason }]`, a feed name and a reason
  code, never a kind or a rule id) says what went. Send `layer` back to `save` and it is accepted and repairs the stored row.
- **`save(layer, { version, actor, reason })`** stores the whole layer: a section you leave out goes back to the base. It answers
  `{ ok: true, version, changed }`, `{ ok: false, error: 'conflict' }` for a stale `version` (nothing is written),
  `{ ok: false, error: 'invalid', path }` for a layer that touches a setting that is not editable or would make the profile invalid
  (`path` names the field, such as `layer.profanity` or `layer.ladder[2].high.durationMs`; no value), and
  `{ ok: false, error: 'unsupported' }` when the store has no `loadPolicyLayer` and `savePolicyLayer`. `actor` and `reason` are
  checked here; `@chatwarden/http` writes them to the audit trail.
- **`guidelines` has two shapes (0.2.2).** The whole form `{ tiers }` replaces the profile's tiers (see "Moderation principles" below); this older, positional shape still works. Positional: entry `i` of the layer's `guidelines` list is the new `outcome` text for tier `i` of the profile's
  own `guidelines` (`null` leaves a tier alone). If you reorder or add tiers in the profile in your code, stored texts keep their
  positions, so they land on the wrong tiers: reset `guidelines` (or save it again) after such a change. A stored list longer than the
  profile's tiers is unusable and reported as `layerError`.
- **Whole outcomes.** An outcome written as an object in a layer (`firstOffense`, `repeat.outcome`) needs both `kind` and `durationMs`, so a
  stored layer never changes meaning when your base profile does. `areaRules` and `severeRules` list at most 100 rule numbers each.
- **Types.** `ModerationProfile` is what you write; `durations` and `customDuration` are optional in it, so a profile written for 0.1.1 still
  compiles and works everywhere (`validateProfile`, the document functions, `defineProfile`, `createChatwarden`). What the kit hands back
  (`cw.profile`, `cw.policy.get()`, `defineProfile`, `resolveProfile`) is a `ResolvedProfile` with both filled in, and `cw.documents.policyJson()`'s
  `profile` therefore has the two keys even for a profile that had none.
- **Audit.** A save and a reset are recorded by `@chatwarden/http` as `policy.update` and `policy.reset` rows whose `detail` is
  `{ sections, reason? }`. If you write your own `Store`, keep and return that `detail` from `insertAudit` and `listAudit`.
- **A ladder cell without a `label`** gets one from its kind and length: "Restrict chat 6 hours", "Ban from public rooms 12 hours",
  "Full ban 3 days", "Full ban permanent".
- **`durations`** is a sorted list of lengths, each from 1 millisecond to 365 days, at most 50. It is only the list a moderator is offered:
  `cw.decide` and `cw.sanctions.apply` still accept any valid length. The staff routes in `@chatwarden/http` refuse a length outside
  the list (400 `duration_not_offered`) when `customDuration` is false.
- **Other processes** see a save within 10 seconds: a read of the profile looks at the stored version at most that often, on your
  `clock`. `cw.policy.refresh()` looks now.
- **Your own store.** `loadPolicyLayer()` and `savePolicyLayer(layer, expectedVersion)` are optional on `Store`. The second must be
  one atomic conditional write that returns the new version, or `null` when the stored version is not `expectedVersion`. A store
  without them still works; `save` and `reset` answer `unsupported` and the profile stays code-only.

## Moderation principles, team notes and a recommended setup (0.2.2)

New in 0.2.2 and additive: every field here is optional, and a 0.2.1 profile, layer and store run unchanged.

**The principles are a list the team controls.** `guidelines` in a layer takes the whole form `{ tiers: GuidelineTier[] }` (`PolicyGuidelinesWhole`): each tier has a `title`, a `description`, up to eight `examples`, the `covers` it owns and an `outcome`. A whole-form layer must place each of the six covers (`banter`, `rude`, `hostile`, `severe`, `repeated`, `after_warning`) in exactly one tier, so there are one to six tiers, and the text is capped (`MAX_TIER_TITLE` 80, `MAX_TIER_DESCRIPTION` 600, `MAX_TIER_EXAMPLES` 8, `MAX_TIER_EXAMPLE` 120, `MAX_GUIDELINE_OUTCOME` 1000 characters). A profile you write in code is not held to those caps or to six covers (a 0.2.1 profile with four covers still works). The positional `guidelines` list of 0.2.1 is still read, and the hub writes the whole form the first time someone edits the principles.

**Team notes** are staff-only working guidance: `teamNotes` in a profile or a layer is a list of `TeamNote` (`{ text, rule? }`, at most `TEAM_NOTES_MAX` 30 notes of `TEAM_NOTE_MAX` 500 characters), each optionally tied to a Community Rule (a rule that does not exist is refused at the field, `layer.teamNotes[i].rule`). They are in the moderator guide and the agent brief and in the AI prompt, and never in anything a player sees: no notice, record, appeal, rules page or code of conduct carries one. `ResolvedProfile.teamNotes` is always a list. `aiContext` (the standard the AI is given, `MAX_AI_CONTEXT` 2000 characters) can now be set in a layer too.

**What the AI is given.** `promptPrinciples(profile)` builds the principles block of the prompt: a line per principle that covers a conduct level (`- <title> (covers: <levels>): <description> Examples: <examples>`, at most `PRINCIPLES_LINE_MAX` 400 characters), then a `- Team note:` line per note, the whole block at most `PRINCIPLES_BLOCK_MAX` 4000 characters (principles are always kept, notes are cut from the end). It never holds an outcome, a ladder step, an id or a time. Every value is cleaned and screened by `looksLikeInjection`: a principle that reads like an instruction to the AI keeps only its title and levels (its name too, when the name is the flagged part), a flagged note is left out, and a flagged `aiContext` drops the whole standard. `cw.policy.get().promptExcluded` (`PromptExcluded`: `tiers`, `notes`, `capped` and `aiContext`) says which, so the hub can mark them. Nothing is refused for being flagged.

**A recommended setup by kind of game.** `GAME_KINDS` is `competitive`, `social`, `kids` and `creator`; `GAME_PRESET` maps each to a preset (relaxed, standard, strict, standard); `recommendFor(game)` returns a `Recommendation` (`game`, `preset` and the layer to save: the principles, first offences, repeat rule, ladder and `aiContext`, plus one team note, `CREATOR_TEAM_NOTE`, for a creator community); `isGameKind` checks a string. `cw.policy.setup()` returns `PolicySetup` (`show`, `dismissedAt`, `persists`): the first-run panel is shown to the owner until `cw.policy.dismissSetup()` or an apply. `cw.policy.applyRecommendation(game, { version, actor, reason })` saves the recommendation like `save` does (same answers; `changed` lists the sections whose stored value the apply really changed, so a customised section it resets is listed, and a creator apply adds its note once). The flag is kept by the optional `Store.getSetupState` and `saveSetupState` (`SetupState`: `dismissedAt`); in SQLite it is one row of the key-value table the store already has (the key `setup_state`), so there is no new table, and a store without the pair keeps the dismissal for this process only (`persists` is false).

### Evidence kind: what a report and a decision are about

A report about play (cheating, griefing, leaving) or a name is not about chat, and the words and defaults should not pretend it is. `ReportReason.evidence` is `chat`, `play` or `name` (`EvidenceKind`, `EVIDENCE_KINDS`, `isEvidenceKind`). The built-in reasons have theirs; "something else" and a custom reason from a 0.2.1 layer have none and read neutral until one is set. A decision's kind is `DecisionInput.evidenceKind` when given, else the report's reason (`evidenceOfReason`, `evidenceKindOf`), else the rule (`evidenceOfRule`: Community Rules 5 and 6 are play, 7 is name); `null` means neutral. The kind is stored on the notice (SQLite migration 28 adds the nullable `kit_notices.evidence`; it is **one-way**, so back up the database file first), carried as `PlayerNotice.evidence` and `NoticeView.evidence`, and worded by `@chatwarden/core/notice-copy` (`bodyKey(kind, evidence)`): "for something you wrote", "for how you played", "about your name", or "for breaking a community rule" when there is no kind. The delivery email, the appeal reasons, the starter rules for CR 2, 3 and 4, the code of conduct and the moderator guide follow it, in `en`, `es` and `pt`. The ladder's suggestion (`suggest(..., { evidence })`) names the conduct as gameplay or a name, reads a missing level as `rude` for play and names (so a first report about leaving a match is a warning under standard and a note under relaxed), never suggests restricting chat for them (a ban from public rooms instead), and gives an offensive name at least a warning. A 0.2.2 server takes chat lines on a decision about play or a name (an older hub attaches its default lines to every decision): they are stored and shown under a neutral heading. The AI reads chat only: a report about play or a name is not read at all (`cw.ai.chatOnly(reportId)`, no call, no row, no spend).

## Reporting settings

How players report is part of the profile, so it has defaults and an owner can edit it with the rest (`cw.policy`, section `reporting`). Nothing
is required: a profile that says nothing about reporting gets the defaults.

- **`flow`**: `'one_tap'` (the default: one step, where the player may pick a reason and add a note in the same dialog and neither is needed), `'reason_first'`
  (the screen asks for a reason first; the kit takes a report with no reason all the same, only the screen differs) or `'reason_required'`
  (a report with no reason is refused `reason_required`).
- **`reasons`**: the ordered list a player picks from, 1 to 20 of them. Each is `{ id, label, hint, group, rules, asksNote, enabled }`; only
  `id` (a unique lowercase slug) and `label` are needed when you write one. `rules` are the Community Rule numbers the reason usually
  means: the first citable one is the rule a moderator is suggested, and a decision under any of them counts as "matched" for the reporter's
  accuracy. At least one reason must be on, and `other` can be relabelled and re-mapped but not removed or switched off. The defaults, in
  order: **Chat**: `harassment` (Insults or harassment, CR 2), `hate` (Hate, CR 1), `sexual` (Sexual content, CR 3), `threat` (Threats, CR 2),
  `spam` (Spam or ads, CR 4), `personal_info` (Sharing personal info, CR 2), `name` (Inappropriate name, CR 7); **Gameplay**: `cheating` (Cheating, CR 5), `griefing` (Throwing or
  griefing, CR 6), `afk` (Leaving or AFK, CR 6); then `other` (Something else, asks for a note).
- **`thanks`**: what the reporter is told afterwards. Default "Thanks for the report. We'll look into it."
- **`afterWindowMs`** (0.3.0): how long after the conduct a report may still be filed after the game with `cw.reports.submitAfter` (see "Reports after the game"). A whole number of milliseconds from 1 hour to 30 days; default 7 days. A player's report from a seat is not limited by it.
- **`evidenceLabel`** (0.4.0): what staff call the evidence link (`evidenceUrl`), plain text of 1 to 40 characters; default "Match or replay". A reason's **`check`** (0.4.0) is `'activity'` or `null`: a report under it is checked against the game's activity record (the built-in `afk` has it). See "Game records".

```ts
// One tap, no reason: accepted. (This is the default flow.)
await cw.reports.submit({ roomId: 'lobby', reporterSeat: 'seat-1', targetSeat: 'seat-2' });

// A reason the studio did not list, or switched off, is refused in every flow.
await cw.reports.submit({ roomId: 'lobby', reporterSeat: 'seat-1', targetSeat: 'seat-3', reason: 'not_a_reason' }); // { ok: false, refused: 'reason_unknown' }

// A follow-up of your own (the kit's dialog sends the reason and note with the report): add them to an existing report.
const res = await cw.reports.addDetail(reportId, 'seat-1', { reason: 'cheating', note: 'speed hacking in the last round' });
// { ok: true }, or { ok: false, refused: 'not_found' | 'not_reporter' | 'too_late' | 'already_added' | 'reason_unknown' | 'off' }
```

- **The reason is a hint, never the truth.** It is stored as `reportedReason` (a reason id, or null). What settles a case is the moderator's decision,
  or later the AI read. The staff views show it as "Reported as ..." or "No reason given", and a report with no reason shows the lines and asks the
  moderator which rule applies.
- **`submit` refusals**, in order: `off`, `reason_required`, `reason_unknown`, `not_player`, `self`, `suspended`, `rate`, `duplicate`. A refused reason
  counts against nothing. The reason is read from the profile at that moment, so an edit applies to the next report.
- **`addDetail(reportId, reporterSeat, { reason?, note? })`** attaches the follow-up to the report. Only the reporter can add it: `reporterSeat` must be
  the seat the report was filed from and must still hold the reporter in that room. It works once, within ten minutes of the report (exactly ten is
  in time), and only while the report is open. It never changes the target or the excerpt. A reason given replaces the reported reason; a note replaces the
  note; one left out keeps what was there. Refusals: `off` (the kit is off, your store does not support follow-ups because it has no `addReportDetail`, or the store failed), `not_found`, `not_reporter`,
  `too_late`, `already_added`, `reason_unknown`. A call that gives neither a reason nor a note answers `ok: true` and does not use up the one allowed.
- **The kit has no player report route.** You call `cw.reports.submit` from your own route, and you do the same for `addDetail`: take the reporter's
  seat from your own session (never from the request body) and the report id from what `submit` answered, and pass the player's choice through. The
  player route `GET /rules` in `@chatwarden/http` hands the report screen its flow, enabled reasons and thank-you.
- **Reporter false-report rate.** `cw.reports.reporterAccuracy(people)` (and `reporterRecord(person).accuracy`) reads the reports a person filed in the last 30 days (by filing time) that are no longer open: `decided` is upheld or noted (`actioned`) plus dismissed (`noAction`) plus dismissed with the bad-faith mark (`badFaith`), `unfounded` is `noAction + badFaith`, and `falseRate` is `unfounded / decided`, or null below 5 decided reports. `noticeable` is a rate of 0.6 or more and `habitual` 0.8 or more. It is one grouped store read for up to 200 people (a store that leaves out `reporterOutcomes` shows none). It is a ranking hint and a line on the case, never a reason to refuse a report or to suspend anyone, and it is staff only: it never reaches a player.
- **Reporter accuracy.** `cw.reports.reporterRecord(person)` adds `reasonDecided` (decided reports they filed that named a reason) and `reasonMatched` (those
  where the decision cited, against the reported person, a rule in the reason's `rules`). A dismissal never matches. A reason that is no longer in the
  list, and one that maps to no rule (`other` by default, so an honest "Something else" is never counted as inaccurate), cannot be judged and are left out; a
  switched-off one still counts. It reads the newest 200 decided reports. It is read against the reasons in force now. It is a signal for moderators
  and is never used to refuse a report.
- **From 0.1.1.** `ReportInput.category` is still accepted as an alias of `reason` (the six old ids are valid reasons, `disruption` reads as `griefing`),
  and `reason` wins when both are given; a blank `reason` falls back to `category`. A report's stored `category` is still one of the six old ids, derived from its reason (`'other'` when none), so
  code that reads it keeps working; `ReportCategory` is unchanged. The alias keeps its 0.1.1 leniency: a `category` that is not an enabled reason (unknown, not text, or switched off) is taken and stored as
  `'other'`, as before. Only the new `reason` field is refused (`reason_unknown`). Reports stored before 0.1.2 read their old category as their `reportedReason`.
  **Upgrading:** `ReportRefusal` has two new members (`reason_required`, `reason_unknown`), `addDetail` has its own result type, and `layerError` gains a required
  `kind`; an exhaustive `Record<ReportRefusal, ...>` or a `switch` with a `never` check over them needs the new cases to compile.
- **Your own store.** `addReportDetail` and `loadReporterDecisions` are optional on `Store`. Without the first, `addDetail` answers `off`; without the
  second, the accuracy counts are 0. `insertReport` must keep `reportedReason`, and `listReports` must apply the `reason` filter (`null` means none).

### Reports after the game, and evidence snapshots (0.3.0)

The player most likely to have a complaint is the one a table vote or a host removed, and they are out of the room by the time they want to report. `cw.reports.submit` needs the reporter
seated in the live room, and the evidence buffer (100 lines, 15 minutes, memory only) is soon gone. Three additions close that gap; none of them changes `submit`, seating or the buffer.

```ts
// At a moment that matters (a kick, a removal vote), keep the room's chat. Null when moderation is off, the store keeps no snapshots, the buffer is empty or the store failed.
const snapshotId = cw.evidence.snapshot('table-42');

// Later, from your own server, once the room is gone. Each side is a raw identity, or the subject id you kept from cw.rooms.subjectAt during the game.
const kept = cw.rooms.subjectAt('table-42', 'seat-3'); // staff-side: keep it on your server, never send it to a player
const res = await cw.reports.submitAfter({
  roomId: 'table-42',
  roomAt: Date.now() - 20 * 60_000, // when it happened, in the room's time
  reporter: { clientKey: 'the-removed-players-key', handle: 'Fenrisk' },
  target: { subject: kept ?? 's_unknown', handle: 'Tarvo' },
  reason: 'harassment',
  snapshotId: snapshotId ?? undefined,
});
// { ok: true, reportId, remaining } or { ok: false, refused: 'too_late' | 'not_player' | 'self' | 'duplicate' | ... }
```

- **`cw.evidence.snapshot(roomId): string | null`** copies the room's evidence buffer as it is now (the same lines and people a live report would take) into the store and returns the snapshot id. It never
  throws. It is kept `retention.snapshotsMs` (7 days by default, 0 or more; swept with the other tables). The kit cannot know which moments matter to a game, so there are no automatic snapshots.
- **`cw.reports.submitAfter(input)`** files the report. Your server vouches that both people were there, so the kit reads no seating. `reporter` and `target` are each either a `RawWho` plus `handle`
  (resolved to a person exactly as seating resolves one, created when the kit has not seen them) or `{ subject, handle }`, a subject id the kit issued (canonicalized through the subject index like every
  other id). A side with no client key and no account, or an empty, unknown or non-text `subject`, is `not_player`. The excerpt is the snapshot named by `snapshotId` when it is a snapshot of the same
  `roomId`; a snapshot of another room is never used. Otherwise it is the room's live buffer if the room still has one, otherwise none, and the case shows its "No chat lines were saved" line.
  `reason`, `note` and `evidenceRef` are read as for `submit`.
- **Refusals** are those of `submit` (`off`, `reason_required`, `reason_unknown`, `not_player`, `self`, `suspended`, `rate`, `duplicate`) in the same order, plus **`too_late`**: `roomAt` is older than
  `reporting.afterWindowMs` (default 7 days, 1 hour to 30 days; exactly that old is still in time) or more than a minute in the future. `too_late` is checked before anyone is looked up. The daily budget, the
  duplicate check (per reporter, target and room: a live report and an after-report of the same pair in one room are `duplicate`), suspension, `onReport` and `report.created` are as for `submit`. There is no
  follow-up window: `detailUntil` is absent, because there is no seat to add one from.
- **`filedAfter`.** A report filed this way carries `filedAfter`, the `roomAt` you gave (`null` on every other report), on `StoredReport`, the staff views (`cw.reports.get` and `list`) and the admin
  report body. The hub shows "Filed after the game, {date}" on the case, in the Detailed and Simple views. It is never shown to a player.
- **No player route.** Only your server calls `submitAfter`: it holds the record of who was in the room.
- **A snapshot is chat text and people**, the same kind of data as a report's excerpt. `cw.privacy.export` lists the lines the person wrote in each snapshot (`sections.snapshots`) and `erase` replaces them
  with the marker `[erased]`, exactly as for a report's excerpt (counted under `report_lines`). A report that cites a snapshot copies its lines, so the report's own clock governs from then on.
- **Your store.** `insertEvidenceSnapshot`, `loadEvidenceSnapshot` and `purgeEvidenceSnapshots` are optional on `Store`, as the signal methods are; `hasSnapshotMethods(store)` says whether a store has them.
  Without them `snapshot` answers `null` and `submitAfter` uses the live buffer. Both bundled stores have them (SQLite migration 29, additive: `kit_evidence_snapshots` and `kit_reports.filed_after`;
  back up the database file before upgrading). A custom store's `insertReport` must keep `filedAfter` and its record reads must return it (`null` when none).

## Game records (0.4.0)

A moderator reading a report about a game with tables, hosts and bots keeps asking the same things. Did this person concede, walk away, drop, get kicked by the host or get voted out? Did a bot take their seat, and why? Who was still at the table? A game's own log is written for players, so a seat that left and was handed to a bot can read as "conceded" and then "AI". `cw.games` is the record of one game in one room, written by the game's server (the only party that knows what happened), kept with retention, linked to the reports about it and read in the hub.

```ts
import type { GameEventInput } from '@chatwarden/core';

// The game starts: the kit takes every seat the roster holds for the room, plus the seats a bot plays from the start.
const gameId = cw.games.start('table-42', { id: 'game-9001', activity: true, bots: [{ seatId: 'b1', handle: 'Table bot' }] });

const note = (event: GameEventInput) => cw.games.note('table-42', event);
// The host kicks a seat (the kit takes a snapshot of the chat at that moment), and a bot plays the chair.
note({ kind: 'removed', seat: 'seat-3', how: 'host', by: 'seat-1', reason: 'host_choice' });
note({ kind: 'bot_took_over', seat: 'seat-3', cause: 'host', by: 'seat-1' });
// The server tells the kit whose input the table waits on, and when a seat acts.
cw.games.waiting('table-42', ['seat-2']);
cw.games.acted('table-42', 'seat-2');

cw.games.end('table-42', { winners: ['seat-2'] });

// Staff side (it names people: keep it on your server).
const record = gameId === null ? null : cw.games.get(gameId);
const recent = cw.games.list({ roomId: 'table-42', limit: 10 });
```

- **The calls.** `start(roomId, opts?)` returns the game id or `null`. `note(roomId, event, at?)` and `end(roomId, { winners?, at? }?)` return whether the record changed. After `end`, an engine-measured game still takes `idle` notes for `games.settleMs` (its engine reports the last stretch after your relay ended the game); every other event is refused until the next `start`. `current(roomId)` is the room's open game in this process. `get(gameId)`, `list({ roomId?, subject?, from?, to?, limit? })` and `chat(gameId, snapshotId)` are staff reads. Nothing here throws on the game path: a store error logs one line by class and the call answers `false` or `null`. A store without the game methods (see "Your store") leaves `start` answering `null`, and a report carries no game.
- **Start.** `id` is the game's own id, 1 to 128 of `A-Za-z0-9_.:-`, generated when you leave it out. `at` is epoch ms (default the kit clock, at most a minute ahead). `bots` are seats a bot plays from the start; a bot has no identity. The people come from the roster (`cw.rooms.seat`): their subject and handle at that moment. `games.minPeople` (default 2): a game with fewer people seated is not recorded and `start` answers `null`, because with one person and some bots there is nobody to wrong. A `start` in a room whose game has not ended ends that one first, with no winner. The room's open game lives in this process, like the roster, and `cw.rooms.close` drops it.
- **A restart.** `start` with an id the store already has, not ended and of the same room, re-attaches it as the room's current game and changes nothing else. It does not end another open game of the same room: if a room had a game open under another id, that record stays unended until its retention ends it, so end it yourself (`end`) before you re-attach. An ended game's id, or another room's, is refused.
- **Seats.** A seat is `{ seatId, handle, subject | null, bot }`. A `joined` event adds a person who took a seat mid-game. When a chair changes hands (a `joined` for a seat id the record has, with a different person) the row names the person in the chair now and the earlier one moves to the seat's `held` with the time they were replaced, so they are still found, exported and erased as a person of the game. `holderAt(seat, at)` (exported) says whose an event was. A seat a bot took over stays the person's seat (`botSince`).
- **Events** (`GameEventInput`). Every seat field must be a seat id of the record, a reason a code of `^[a-z0-9_]{1,32}$`, a vote id 1 to 64 of `A-Za-z0-9_.:-`; an event that fails any check answers `false` and stores nothing.

| `kind` | Fields | Says |
| --- | --- | --- |
| `joined` | `seat` | A person took a seat mid-game (their identity comes from the roster). |
| `out` | `seat`, `reason`: `conceded`, `left`, `timed_out`, `forfeit` or `lost` | The seat's player is out by their own doing or the rules. |
| `removed` | `seat`, `how`: `host`, `vote`, `staff` or `server`, `by?`, `reason?` | The seat's player was removed. |
| `disconnected`, `reconnected` | `seat` | The connection dropped and came back. |
| `bot_took_over` | `seat`, `cause`: `left`, `conceded`, `away`, `host` or `other`, `by?` | A bot plays the seat. It stays the person's. |
| `seat_reclaimed` | `seat` | The person took the seat back from the bot. |
| `vote_started`, `ballot`, `vote_ended` | `vote?`, `starter`, `target`, `reason?`, `voters` / `seat`, `allow` / `result`: `passed`, `failed`, `cancelled` or `void` | A vote. `vote` ties a ballot and the end to their start; without it they belong to the last open vote. |
| `custom` | `id`, `seat?`, `by?` | A kind you declared in `games.kinds`. |
| `idle` | `seat`, `ms`, `connected?` | The table waited on the seat that long (see "Activity" below). |

  An undeclared custom id is refused. A state change must be real: a `disconnected` for a seat that is disconnected, a `reconnected` for one that is not, a ballot with no open vote and a second ending for a seat that already ended are all refused. At most 500 events per game: later ones are dropped (`note` answers `false`) and the record says it was cut short. The cap counts every event, the `idle` events the kit measures itself included, and a cut record reads `not_tracked` (it lost events, so it proves nothing). A game that runs long should note what it needs, not everything.
- **Seat ids and vote ids are never player names.** The kit checks their shape (1 to 64 of `A-Za-z0-9_.:-`), not what they mean, and it cannot erase what the game puts in them: a seat id like `Zorbak` would outlive an erase and sit in every export. Use `p1`, `seat-3`, `v2`.
- **What the kit adds to a stored event.** `at`; `connected` on `out` and `removed` (from the kit's own disconnect events); `standing` on `removed` and `vote_started` (the person seats not out, removed or played by a bot at that moment); and `snapshot` on `removed` and `vote_started`, a chat snapshot taken at that moment (`cw.evidence.snapshot`). The kit infers nothing from seating calls: the game says what happened.
- **Blips.** A `reconnected` within `games.blipMs` (default 15 seconds) of its `disconnected` deletes that disconnect and counts one blip on the seat; a longer absence is stored with `awayMs`. The disconnect is stored at once, so a server that dies mid-absence still leaves it.
- **Custom kinds and reason words.** `games.kinds: { [id]: { label } }` declares the kinds the game may note; the label is 1 to 80 characters of plain text, with `{seat}` and `{by}` replaced by handles ("{seat} was muted by the table"). `games.reasons: { [code]: 'Label' }` gives the hub words for your reason codes; a code with no entry shows as the code with spaces. Both are code only, like `contexts`.
- **The removal signals.** With `games.signals` on (the default) and a store that keeps signals, the kit records the three removal signals from the events: `vote_removed` on a seat removed `how: 'vote'` (the source is the starter of the vote that targeted it, when known), `removal_vote_failed` on the starter of a vote that ended `failed`, and `host_removed` on `by` for `how: 'host'`. A game that records them itself with `cw.signals.record` should stop (see "Signals" and the upgrade notes), or turn `games.signals` off.

### Activity, and checking "they went AFK" reports

People leave, idle and drop in every game, and an AFK report is hard to judge after the fact. A game can tell the kit what it saw of each seat's activity, and the kit checks an AFK report against it. It never acts on the result: the moderator reads it and decides.

- **Tracking is declared.** `start({ activity })`: `true` or `'kit'` (the server calls `waiting` and `acted` and the kit measures) or `'engine'` (the game's engine measures somewhere else and the server relays `idle` notes, possibly late; the engine vouches for them). An idle stretch notes the same seat and start as a stored one replaces it when it is longer, so an engine can send a provisional record at the threshold and the final one later. An untracked record cannot show that someone was playing: no idle events proves nothing when nobody was looking. A game that skips an idle player on its own before `idleMs` makes them read as active: the check measures how long the table waited, so make the game wait at least `idleMs` (or lower `games.idleMs`) before it auto-skips.
- **`cw.games.waiting(roomId, seats)`** says whose input the game waits on now (an empty list for nobody) and **`cw.games.acted(roomId, seat)`** marks a seat's action. Both are in memory, cheap and never throw. **List only the seats whose input is still needed**: a seat that has answered must be dropped from the list or marked `acted`, because a seat left in the list keeps counting as waited on. When the table waited on a seat for `games.idleMs` (default 60 seconds) or more, the kit stores one `idle` event for that stretch once it ends (the seat acts, the wait moves on, the seat goes out or is removed, the game ends, or a report flushes it). A malformed list is ignored whole.
- **`idle` event.** `{ seat, ms, connected }`, stamped at the start of the stretch. `connected` tells "idle at the keyboard" from "dropped"; the kit fills it from its own disconnect events when the game leaves it out.
- **A seat's activity** (`StaffGameRecord.seats[].activity`, computed when read): whether it was tracked, the idle stretches, the longest and total idle time, disconnects past a blip and the time away, blips, and the time the seat was played (not out, not removed, not played by a bot).
- **The check.** A reason can ask for it: `reporting.reasons[].check: 'activity'`. The built-in `afk` reason has it (`check: null` turns it off). A report under such a reason, filed live or with the game form of `submitAfter`, stores an `ActivityCheck` computed from the record:

```ts
interface ActivityCheck {
  verdict: 'supports' | 'contradicts' | 'unclear' | 'pending';
  why: 'idle' | 'away' | 'left' | 'timed_out' | 'active' | 'removed' | 'checking' | 'not_tracked' | 'too_short' | 'no_game';
  idleStretches: number; longestIdleMs: number; awayMs: number; playedMs: number;
  idleMs?: number; // the threshold the check used, so staff can be told "a minute" in the number that was in force
  window: { from: number; to: number };
  settleAt?: number; // only while pending
}
```

- **`supports`:** the table's waits on the target (stretches of at least `games.idleMs`) and their time away (disconnected past blips) come to `games.supportIdleMs` in all; or they went out by leaving, timing out or forfeiting (`out` with `lost` or `conceded` is not leaving and does not support); or a bot took their seat because they left or were away. Less waiting than that is `unclear`: most games hold one long think. This needs no tracking, because the events are the game's word.
- **`contradicts`** needs complete data. The record must be tracked, not cut short and (in kit mode) fed: the kit must have heard at least one `waiting` call for the game. The target must have been played for at least `games.minCheckMs` (default 5 minutes), and none of the above happened. A false "does not support" would clear an idle player and dismiss a valid report in one click, so anything less is `unclear`.
- **`unclear`:** no game, a game with no seat of the target, not tracked, too short, or the target was removed in the window (the moderator reads the record).
- **Checking, then settled.** A check that cannot be sure yet is stored `pending` (`why: 'checking'`, with `settleAt`) when, at the filing, the target has an open wait or an open disconnect, or the record's mode is `'engine'`. A hub may therefore show "checking" for about `games.settleMs` (default `idleMs` + 30 seconds). It settles once, over the same window (idle stretches that began before the filing count, late ones included), when staff read it after `settleAt` or in the retention pass, and a settled check never changes. A report filed with the game form of `submitAfter` after the game has ended is final at once, with one exception: it is as unsettled as a live report while the game is still running, or when it is engine-measured and ended less than `games.settleMs` ago (the engine's last `idle` note may still be on its way), and takes the same pending path. A finished record is read whole: a disconnect open at the room time is followed to the end of the game. When a wait was lost (a restart, a room close) before it could settle, it settles `unclear`, never `contradicts`. A store without the settle methods never gets a pending check: it stores `unclear` instead.
- **Staff and players.** The hub shows the check as a fact on the case, in plain words, linked to the game record. On the Simple card, a check that contradicts makes the suggestion a one-tap dismissal ("The game's activity record shows they were playing"); a check that supports adds a line. Dismissing counts toward the reporter's false-report rate as any dismissal does. The AI read, when it reads that report, gets the check in its case context. The report dialog tells the player that a checked reason (`check: 'activity'`, the only part of the check a player sees) will be checked against the game's activity record: honest, and it discourages a spite report. `playerReporting(reporting, safety?, { games })` carries `check` only with `games: true`, which the staff and player routes set from `cw.games.recorded()` (the store keeps games and one has been recorded, kept for five minutes): a host that records no games tells its players nothing of a check, and shows no Games screens (`GET /me` `features.games` is the same answer). The words are editable like the other reason texts (`player.report.check.activity`).

### Reports carry the game

- **`submit`** takes the room's current game, when it has one: the report carries `gameId` and `StaffReport.game` is `{ id }` (`null` otherwise).
- **`submitAfter`** has a game form: `{ gameId, reporter, targetSeat, reason?, note?, evidenceRef? }`. The kit vouches for both sides from the record. `reporter` is a `RawWho` or `{ subject }` and must resolve to a person who sat in the game, a past holder of a seat included (`not_player` otherwise). The target is the person who held `targetSeat` at the room time (`not_player` for a bot or an erased seat). The room and the room time come from the record: `roomAt` is the reporter's own removal or out time when there is one, else the game's last event. The excerpt is the game's snapshot nearest at or before `roomAt`. An unknown game is `off`. The 0.3.0 form (no `gameId`) works unchanged. Refusals run in the order of `submit`, with `too_late` after the reason checks.
- **Retention.** A report that cites a game keeps the record `retention.citedGamesMs` (default 90 days) from the citation, the later of that and `gamesMs`.
- **The evidence link.** `reporting.evidenceLabel` (plain text, 1 to 40 characters, default "Match or replay") names `reporting.evidenceUrl` in the hub, so a game can call its link what it is ("Player logs"). The case read's `evidence` is `{ ref, url, label }` when a URL is set.

### Settings

| Setting | Default | Notes |
| --- | --- | --- |
| `games.minPeople` | 2 | 1 to 20. Fewer people seated at `start`: not recorded. |
| `games.blipMs` | 15 000 | 0 to 120 000. A reconnect this soon is folded away. |
| `games.idleMs` | 60 000 | 10 000 to 600 000. A wait this long counts as idle. |
| `games.supportIdleMs` | 180 000 | `games.idleMs` to 3 600 000. Waits and time away must come to this, in all, to support a report. |
| `games.minCheckMs` | 300 000 | 60 000 to 3 600 000. Play needed before a check may say `contradicts`. |
| `games.settleMs` | `supportIdleMs` + 30 000 | 10 000 to 900 000, and never less than `idleMs` (the profile fails to resolve otherwise: a wait still running when the check settles would otherwise clear the player). How long a check may stay pending. |
| `games.kinds`, `games.reasons` | none | Code only. Custom event kinds and the words for reason codes. |
| `games.signals` | `true` | The kit records the removal signals from the events. |
| `retention.gamesMs` | 7 days | From the game's last event. 0 or more. |
| `retention.citedGamesMs` | 90 days | From the citation by a report. 0 or more. |
| `reporting.evidenceLabel` | "Match or replay" | What the evidence link is called. |
| `reporting.reasons[].check` | `afk`: `'activity'` | `'activity'` or `null`. |

The `games` section is part of the profile in code (`overrides: { games: { idleMs: 90_000 } }`), like `contexts`; the owner does not edit it in the hub, and a stored layer that touches it is refused. A bad value throws at creation with its path and never echoes the value. `reporting.evidenceLabel` and `reporting.reasons[].check` are ordinary reporting settings and can be edited in the hub with the rest.

### Staff reads, and what is not shared

- **Staff only.** `cw.games.get`, `list` and `chat` name people (`get` carries subject ids): they belong on your server and the staff routes, never on a player route. There is no player-facing view of a record: players have their own game logs. `@chatwarden/http` serves them as `GET /games`, `GET /games/:id`, `GET /games/:id/chat/:snapshot` and `GET /people/:ref/games`, with the permission `games.view` (a moderator's by default), scoped by the room's `scope` tag stamped at `start`. The two person-keyed lists (`GET /games?person=` and `GET /people/:ref/games`) also need `history.read`, like every other read of one person's history, and write a `history.view` audit row. The activity check's numbers (the verdict, the counts and the window) also ride on a report's detail, which needs only `reports.read`, below `games.view`: the check is part of the case a moderator is already allowed to see, and it names no one but the reported person. The hub shows the **Game record** screen, a **Games** lookup behind More, the case facts and "Recent games" on the Person page (see the `@chatwarden/hub-react` README).
- **`cw.games.chat(gameId, snapshotId, scope?)`** reads a chat snapshot of the record, only when that id is on a `removed` or `vote_started` event of this game, the snapshot is of the game's own room and still stored (else `null`). Chat lines carry the speaker's seat id and the line's audience. A person erased since reads as `[erased]`.
- **`cw.audit.gameRef(gameId)`** is the audit ref for a `game.view` row: the game id itself when it fits an audit ref (1 to 64 characters) and does not already look like a hashed ref (`h-` and 16 hex characters), else `h-` and 16 hex characters of a keyed hash. An id is hashed when it is too long or when it already looks like a hashed ref. The key is the kit's own secret, so the same id gives the same ref across restarts, and a ref cannot be reversed to a game id (the id of a long game never reaches the trail).
- **Odd ids.** A game id of `.` or `..` is valid in core (it fits the alphabet), but the staff routes never match an id made only of dots, so such a game cannot be opened in the hub. Give games an id with a letter or digit in it.
- **A person's games.** `list({ subject })` reads the games of the person's whole alias set, with `roomId`, `from` and `to` applied before the limit when the store supports it (see "Your store").

### Privacy

A new registry category `game_records` (tables `kit_games` and `kit_game_seats`). **Erase:** the person's seats keep their place in the timeline with the handle `[erased]` and no subject (a past holder's entry too), and the lookup rows go. **Export:** the games the person sat in (`sections.games`: when it began and ended, their seat, how it ended for them), one entry for each seat they held. **Identity age-out** keeps a person while a game record names them, like every registry table. A record holds no chat text itself, only snapshot ids; a snapshot is chat and is erased and exported as in "Reports after the game". The runbook is [docs/privacy-requests.md](https://github.com/hainix/chatwarden/blob/main/docs/privacy-requests.md).

### Your store

- **Game methods.** `insertGame`, `loadGame`, `updateGame`, `listGames`, `listGamesBySubject`, `purgeGames` and `citeGame` are optional on `Store` (`hasGameMethods(store)`, `missingGameMethods(store)`, `GAME_STORE_METHODS`). Without any of them `cw.games.start` answers `null` (the kit says so once, `chatwarden.games_store_unsupported`), `note` and `end` answer `false`, and a report carries no game. Both bundled stores have them and pass a shared contract suite. `updateGame(id, fn)` is a read, change and write that the service wraps in `store.transaction`.
- **`listGamesBySubject`'s fourth argument.** Newer than the rest: `filter` (`roomId`, `from`, `to`) is applied before the limit, so a person with many games still finds an old one. A third-party store that ignores it still answers correctly, because the core filters the rows again, but only within its newest 100 games of that person.
- **Activity check methods.** `settleActivityCheck(reportId, check)` (replace a check only while it is still pending; answers whether it did) and `listPendingActivityChecks(since, now, limit)` are optional too. Without them a live check is never pending and a pending one reads `unclear`. A custom store's `insertReport` must keep `gameId` and `activityCheck`, and its report reads must return them.
- **SQLite migration 30 is one-way.** Back up the database file first: a 0.3.x build refuses a database at version 30. It adds `kit_games`, `kit_game_seats`, `kit_reports.game_id` and `kit_reports.activity_check`; no existing row is touched.


## What 0.1.8 added

These are the names 0.1.8 added: `PaceSettings`, `ResolvedPace`, `resolvePace`, `mergePace`, `checkPace`,
`PACE_SUGGESTIONS`, `cw.rooms.setPace`, `cw.rooms.pace`, `cw.signals` and every signal type (`SignalInput`, `SignalCount`, `SignalSettings`, the feeds,
`PolicyDropped`, `PolicyLimits`, `PolicyState.limits` and `.dropped`), `SuggestContext.hideSignalText`, `Suggestion.signals`, `signalBoost` in
`cw.cases.next`, `BUILTIN_SIGNAL_KINDS`, `withMemorySignals`, the `pace` prop of `RestrictedChatLine` and `secondsLeft` in `@chatwarden/player-react`.

## What 0.1.9 added

These are the names 0.1.9 added: `AppealSettings`, `ResolvedAppeals`, `resolveAppeals`, `cw.appeals` and every appeal type
(`PlayerAppeal`, `AppealFileResult`, `AppealRefusal`, `AppealDecision`, `AppealDecideResult`, `AppealSummary`, `AppealDetail`, `AppealPage`, `AppealStats`,
`AppealRuleStats`, `AppealRow`), `normalizeStatement`, `NameSettings`, `ResolvedNames`, `resolveNames`, `cw.names.flagged`, `cw.names.requireRename`,
`cw.names.pendingRename`, `cw.names.renamed`, `cw.names.renamesEnabled`, `cw.names.renamesOf`, `cw.blocked.names`, `BlockedNameRow`, `cw.people.accountIds`,
the `appeals` and `names` profile sections, the events `appeal.created`, `appeal.decided` and `rename.required`, the optional `Store` methods for appeals,
blocked names and `withdrawNotice`, `withMemoryAppeals` and `withMemoryNames`, and, in the other packages, `AppealDialog`, `nameReasonText` and the
`appeals` prop of `NoticeQueue` and `MyRecord` in `@chatwarden/player-react`, `appealsRateLimit` and `includeAccounts` in `@chatwarden/http`, and the
Appeals and Names screens of `@chatwarden/hub-react`. The names a game already used (`cw.names.check` and its reasons, `cw.notices`, `cw.sanctions`) are
unchanged in contract, but some of their unions are wider now: see "Upgrading to 0.1.9".

Also new in 0.2.0: the `desk`, `safety` and `rooms` profile sections (`DeskSettings`, `ResolvedDesk`, `resolveDesk`, `SurgeSettings`, `SafetySettings`,
`ResolvedSafety`, `SafetyResource`, `SafetyResourceInput`, `resolveSafety`, `DEFAULT_SAFETY_GUIDANCE`, `RoomsSettings`, `ResolvedRooms`, `resolveRooms`, `EmergencySettings`,
`ProbationSettings`, `UnknownAge`), the reporting reason fields `urgent`, `thanks` and `showResources`, `reporting.evidenceUrl`, the default `welfare` reason (switched off;
`threat` is urgent by default), and the retention fields `welfareReportsMs` (30 days, never less than 1 day) and `chatCountsMs` (400 days, never less than 31).
The vocabulary of this release: the audit actions `report.urgent`, `report.handoff`, `report.comment`, `report.comment_remove`, `report.escalate`, `room.mode`,
`room.retract` and `insights.view`, the `room` audit target and `roomAuditRef` (a room id that is not a valid audit ref is recorded as `h-` and a keyed hash), and the events
`report.handoff`, `case.escalated` (the desk's second look; the legal hold stays `report.escalated`), `room.mode`, `line.retracted` and `insights.digest` (`InsightsDigest`, `RoomMode`,
`ROOM_MODES`). `report.created` now carries `urgent` and always a `reportedReason` (`string | null`).
The store side: `StoredReport` gains optional `urgent` and `evidenceRef`; `ReportRecord` returns them, the hand-off and escalation fields (`handoffAt`, `handoffBy`, `escalatedTo`,
`escalatedBy`, `escalatedAt`) and now always `reportedReason` and `detailAt` (a custom `Store` must supply them). `OpenReportQuery` and `ReportListQuery` take `urgent`. The optional
`Store` methods `setReportUrgent`, `setHandoff`, `setEscalation`, `countOpenUrgent`, `countOpenEscalated`, `insertComment`, `listComments`, `deleteComment`, `countComments`,
`purgeReportsByReason`, `addChatCounts`, `chatCounts`, `purgeChatCounts` and `insightRows` (with `CommentRow`, `ChatDayRow`, `InsightRow`, `COMMENTS_PER_REPORT_MAX`) back the urgent lane,
the staff thread and Insights; `purgeReports` also deletes the staff comments of the reports it deletes.
The urgent lane: `cw.cases.setUrgent`, `cw.cases.handoff` (`report.handoff`) and `cw.cases.urgentCount` (`CaseWorkflow`, `CaseMarkResult`); `cw.cases.next` serves the oldest free urgent case first
(under the same `category` and `reason`, ignoring `rankDownHabitual` and `signalBoost`, never over a claim); `cw.reports.dismissMany` leaves urgent reports open and counts them in
`skipped.urgent`; a `welfare` report refuses `bad_faith` and `upheld`, writes no rule gap and is left out of a reporter's accuracy; `retention.welfareReportsMs` deletes welfare
reports on their own clock (`PurgeResult.welfareReports`).
The staff workflow (`desk.workflow`, off by default): `cw.comments` (`add`, `list`, `remove`; `CommentService`, `ReportComment`, `COMMENT_MAX`) keeps a staff-only thread on each report (1 to 500 characters, at
most 50 entries, deleted with the report); `cw.cases.escalate` and `clearEscalation` ask a senior or the owner for a second look (a flag and a thread entry; `case.escalated`; deciding clears it; the claim,
the queue order and take next are untouched); `cw.cases.askedCount()` and `cw.desk.workflowEnabled()`. `createChatwarden` throws a plain message when the setting is on and the store lacks the thread methods.

Insights (`desk.insights`, off by default): `cw.insights` (`enabled`, `read(days)`, `digest(days)`, `emitDigest(days)`, `flush`) reads how the team is doing over 7, 30 (default for `read`) or 90 days from rows the kit already holds, plus a daily count of lines delivered and refused (`kit_chat_days`: a date and two numbers, written at most once a minute and only while the setting is on; `retention.chatCountsMs` deletes old days and `PurgeResult.chatCounts` counts them). Counts and times only: the median and the 90th percentile of the time to a decision (`null` below 5 decided reports), the longest open wait and its backlog bands, volume by reason, outcome and Community Rule, and reports per 1 000 lines. Never a per-person figure. `partial` is true when the read hit its row cap inside the window or when an open report is older than the rows it took (the longest wait still counts it, the open count does not); `byRule` is `null`, not empty, when the store cannot count sanctions by rule. `computeInsights`, `INSIGHTS_DAYS`, `INSIGHTS_MIN_DECIDED`, `INSIGHTS_MIN_URGENT`, `INSIGHTS_READ_DAYS`, `INSIGHTS_ROW_CAP`, `InsightsResult` and `InsightsBacklog` are exported; `insights.digest` (`InsightsDigest`) is raised by `emitDigest`. The kit has no scheduler: call `emitDigest` (or the Discord feed's `postDigest`) from your own timer.

Room modes (new in 0.2.0): `cw.rooms.setMode(roomId, mode, { forMs? })` puts a room in `normal`, `locked` or `emergency`; `cw.rooms.mode(roomId)` reads it, `cw.rooms.list()` lists up to 500 rooms (tags, seats held, mode, end; no seat id or handle) and `cw.rooms.postingState(roomId, seatId)` says `ok`, `locked` or `new_account` for a chat box. A locked room takes lines from staff only (`cw.chat.accept(roomId, seatId, text, { staff: true })`: the flag is your server's word, never a field of the line); an emergency room paces every player at the stricter of the room's own slow mode and `rooms.emergency.slowModeMs` (30 s) and makes accounts younger than `rooms.emergency.newAccountDays` (7; 0 is off) read-only, an account whose age is unknown following `rooms.unknownAge`. A refused line answers `locked` or `new_account` with `until`. The check runs after the person's own restriction and the length, before pacing, the rate budget and the matcher, so a refused line earns no strike and is not kept. Every mode but normal ends by itself (60 s to 24 h, default `rooms.defaultModeMs`, 30 minutes), per process and in memory like the pace; `room.mode` is raised on every change and expiry; `rooms.close` clears it. A mode is never a sanction. `cw.rooms.retract(roomId, lineId, { allFromAuthor? })` takes a delivered line (or, with `allFromAuthor`, every delivered line still in the buffer by the same person) back for everyone while it is in the evidence buffer (15 minutes, 100 lines a room): the line stays there with its text, flagged `retracted`, a report filed afterwards carries the flag on its excerpt line, a report already filed is not rewritten and a report on a retracted line is still valid; it answers `{ ok: true, lineIds }` or `{ ok: false, refused: 'not_found' }` and raises `line.retracted` (the room, the ids and a time). It is not a sanction: no notice, no strike, nothing said to the author.

Probation, the surge hint, linked accounts and the evidence pointer (new in 0.2.0). `rooms.probation` (off by default) paces accounts younger than `ageDays` at `slowModeMs` or more between lines, whatever the room's own pace says (the stricter wins; the refusal is `probation` with `retryAfterMs` when the floor is what is longer): a pause, not a sanction, so no strike, notice, audit row, signal or record and nothing on "My record". The account age is your `signals.accountAgeDays` hook, asked at most once per person per ten minutes; an age the hook cannot give follows `rooms.unknownAge` (`allow` by default). `desk.surge` (off by default) lets `cw.reports.get(id)` carry `surge: { reports, reporters, windowMinutes, newAccounts, newAccountDays }` when at least `reports` reports reached the person inside `windowMinutes` (`newAccounts` is `null` with no age hook): a hint computed on read from at most 200 reports and 100 reporters, never an event, an order or a reason to set a report aside. `cw.people.links(subject)` answers counts only (`accounts`, `devices`, `merged`, `inForceOnLinked: { ban, area, chat }`: sanctions in force on a merged subject rather than the person's own), never an id, a key, a hash or an address, and never reads IPs; a shared device can link two different people, so it is a hint, not proof. `ReportInput.evidenceRef` (1 to 128 of `A-Za-z0-9_:-`, given by your game's server, never a player) is kept with the report; a bad one is dropped and logged by class and the report is still taken. `cw.reports.get` returns `evidence: { ref, url } | null`, `url` being `reporting.evidenceUrl` (an `https` template with one `{ref}`) with `encodeURIComponent(ref)` filled in (`evidenceLink`).

## Slow mode and flood control

Optional and off until you set it, new in 0.1.8. Three checks pace one player's lines in one room: **slow mode**
(at least `slowModeMs` between lines, 500 to 600 000), a **burst limit** (at most `burst.lines` lines in any `burst.windowMs`: 2 to 100 lines
in 1 000 to 600 000 ms) and **repeats** (the same line again inside `duplicateWindowMs`, 1 000 to 3 600 000, is refused). Set them in code with
`overrides.pace`, or the owner sets them in the hub (Settings, Advanced, "Slow mode and flooding"); the stored layer wins over code. The presets set
nothing, so no install changes by itself.

```ts
import { createChatwarden } from '@chatwarden/core';
import { createMemoryStore } from '@chatwarden/store-memory';

const cw = await createChatwarden({
  store: createMemoryStore(),
  secret: 'a-long-random-secret',
  platform: { identify: (ctx) => ctx as { clientKey: string } },
  overrides: { pace: { slowModeMs: 2000, burst: { lines: 6, windowMs: 10_000 }, duplicateWindowMs: 15_000 } },
});

// One room that differs, in this process, until the room closes: a tournament final is slower, a practice room is not paced at all.
cw.rooms.setPace('tournament:final', { slowModeMs: 3000 });
cw.rooms.setPace('practice', { slowModeMs: null, burst: null, duplicateWindowMs: null });
console.log(cw.rooms.pace('tournament:final')); // the pace in force there: the defaults with the override on top
```

- **A refusal, not a sanction.** `cw.chat.accept` answers `{ refuse: { reason, retryAfterMs } }` with `reason` `'slow_mode'`, `'flood'` or
  `'duplicate'`, and `retryAfterMs` (at least 1) is when the same player may try again, in milliseconds from now. There is no rule, no notice and no
  text with it. **A new refusal reason**: a `switch (reason)` that ends in `assertNever` will not compile until it handles the three, though a kit
  can only send them after you turn pacing on. The staff routes and the chat box carry them through (`@chatwarden/http`, `@chatwarden/player-react`).
- **The order.** After the length check and before the fixed rate limit, so a player hammering a slow-mode room reads "slow mode" and not "too fast". A
  line the fixed rate refuses does not count toward pacing, and a refusal never changes pacing state (repeating a refused line cannot extend its own
  block). Repeats compare the line with letters and digits only, case and width folded and combining marks kept, so `gg` and `ok` (under three
  characters) are never repeats; only a short digest is kept, never the text.
- **Per process.** Pacing state lives in memory in the process that serves the room and is lost on restart, like the fixed rate limit. Route a room's
  chat to one process for the full effect; send one player's lines to several and the effective limit is up to that many times looser. Nothing is shared
  or written, by design: a store round trip per line is the cost this exists to avoid. At most 50 000 (room, player) states are kept (`PACE_KEYS_MAX`).
  `cw.rooms.setPace` is per process as well: call it where you create the room, in each process that serves it.
- **A burst looser than the fixed limit never triggers.** `limits.chatRate` (3 per 5 seconds by default) answers first inside the same window; the hub
  says so beside the field, with the real numbers (`cw.policy.get().limits.chatRate`).
- **Flooding is remembered.** When the burst limit trips, the built-in signal `flood_triggered` ("Flooded the chat") is recorded for that player in that
  room, at most once a window, whether or not you declared any signals (see "Signals"). It needs a store with the signal methods, else it is skipped.
- **Suggested values.** `PACE_SUGGESTIONS` (relaxed: burst 10 in 10 s, repeats 10 s; standard: 6 in 10 s, 15 s; strict: slow mode 2 s, 5 in 10 s, 30 s) is
  what the hub's "Use suggested values" button fills in; nothing applies them by itself. `resolvePace`, `mergePace` and `checkPace` validate and merge.
- **To try it**, run `examples/tiny-chat` with `CW_DEMO_PACE=1` (a 2 second slow mode) and open the page.

## Shared pacing

Slow mode, the burst limit and repeat refusal (see Slow mode and flood control above) keep their state in the process. With several processes on one store, a player who alternates their lines between two of them is judged by each on its own half. `createChatwarden({ sharedPacing: true })` keeps that state in the store instead, so two processes judge one player's lines together. It is a property of how the game is deployed, not a moderation setting: it is not in the profile or the hub, and off it is the in-memory pacer exactly as before.

- **The store.** It needs four optional methods, which the memory and SQLite stores have: `paceLoad(roomId, who)`, `paceUpdate(roomId, who, fn)` (read, run `fn` once, write, as one atomic step: in SQLite one `BEGIN IMMEDIATE` transaction, so two processes updating one player serialise and no update is lost), `paceDropRoom(roomId)` and `paceSweep(before)`. `createChatwarden` throws a plain message naming the first missing one. The row is `PaceStateRow`: the times of the player's last lines, the 16-character digests of the last eight (never their text), the last flood signal time and `touchedAt`; `who` is the canonical person, or `seat:<id>` for a guest. Migration 26 adds `kit_pace` (swept after an hour, and erased with the person: the privacy export counts the rooms, never the digests).
- **What it costs.** One indexed read per line in a room where a check is on, one write per accepted line, and nothing at all for a room with every check off. The same pure functions (`decide` and `commitState`) decide for both pacers, and a test runs one script through both and compares every verdict.
- **A flood is signalled once per burst window** across processes. `cw.rooms.close` drops the room's rows; `cw.purge` sweeps rows nobody touched for an hour and reports them in `PurgeResult.pace` (0 for a store without the methods).
- **Honest limits.** A check and its commit are two steps, so two processes judging one player's lines in the same millisecond can both pass the check; the commit merges both and the next line is judged on both (the same strength as the in-memory pacer between its own two steps). A store failure fails open: the line goes on and `chatwarden.pace_failed` is logged by class, at most once a minute. `cw.rooms.setPace` overrides stay per process, so with several processes call it in each or rely on the profile's pace. The fixed `rate` window (3 lines per 5 seconds per seat) and the automatic-timeout memory stay in the process. A person first seen by another process after this one started is a person of its own here until the next start, as for every table keyed by person.

## Signals

Optional, new in 0.1.8. A signal is one fact your game records about a player ("muted by another player", "kicked from a
room", "left mid-game"). The kit counts them by distinct source and shows the counts where a profile rule says so. **A signal never acts on its own: it
never writes a sanction, a mute or a notice, and a person always decides.** Nothing is recorded or shown until you declare kinds and switch a feed on.

```ts
import { createChatwarden } from '@chatwarden/core';
import { openStore } from '@chatwarden/store-sqlite';

const cw = await createChatwarden({
  store: openStore({ path: './chatwarden.db' }),
  secret: process.env.CHATWARDEN_SECRET!,
  platform: { identify: (ctx) => ctx as { clientKey: string } },
  overrides: {
    signals: {
      kinds: {
        muted_by_player: { label: 'Muted by other players', polarity: 'negative' },
        kicked_from_room: { label: 'Kicked from a room', polarity: 'negative', weight: 2 },
        commended: { label: 'Commended by other players', polarity: 'positive' },
      },
      feeds: { record: { kinds: '*', windowDays: 14 } },
    },
  },
});

// From the game's own events, never from every chat line: one small write each.
const player = { clientKey: 'a-client-key' };
const muter = { clientKey: 'another-client-key' };
cw.signals.record({ kind: 'muted_by_player', subject: player, by: muter, roomId: 'lobby-7' });
console.log(cw.signals.counts(cw.rooms.subjectAt('lobby-7', 'p1') ?? 's_unknown'));
```

- **Kinds are code.** A kind id is a lower-case slug (`muted_by_player`); the label is plain text, 1 to 60 characters; `polarity` is `'negative'` or `'positive'`;
  `weight` is 0 to 10 (default 1). The kit declares four itself (see "Built-in kinds" below), which you may relabel or re-weight but not make positive.
- **`cw.signals.record(input)`** is synchronous, fenced and never throws: it returns `true` when a row was written and `false` for any refusal
  (logged by reason code, at most once a minute, never an id). `subject` and `by` are a subject id the kit already knows or a `RawWho`
  (`{ clientKey?, accountId?, ip? }`, each under 513 characters) that it has already seen: a stranger is refused, never created. `by`, `roomId` and `at`
  may be left out or `null`. A player cannot signal themselves (also across a merge), `at` may not be more than 5 minutes ahead or older than the
  retention, and `roomId` is the game's own id: 1 to 64 of `A-Z a-z 0-9 _ . : -` (the built-in flood row uses a digest of a room id that does not fit).
- **Events, not lines.** Record what happens in your game (a mute, a kick), not every chat line: each record is a store write.
- **Counting is by distinct source.** A source is the `by` player; with no `by`, the room; with neither, the UTC day. A thousand mutes from one
  player are one source. At most one row per kind, subject and source per `guards.perByWindowMs` (a day by default): the cap is a calendar bucket
  (`floor(at / perByWindowMs)`), not a rolling window, so two rows a millisecond apart across a bucket edge both count, and changing the window later
  re-buckets old rows. The optional `signals.accountAgeDays` hook (asked at most once a minute per player) with `guards.newAccount` makes a new account
  count for a fraction of one. What this cannot stop is several real accounts that agree to signal one player: that is why a signal never acts.
- **Four feeds** (`profile.signals.feeds`, each off until set, editable in the hub: Settings, Advanced, "Signals"; a layer's `feeds` replaces the code's
  wholesale): **`record`** (counts on the Person page), **`queue`** (a person who meets a threshold is taken ahead of older ordinary cases, capped, and an
  overdue case still comes first), **`ladder`** (rules that add a sentence to the suggested step, or raise it one step; negative kinds only for a raise)
  and **`ai`** (the counts as background for the AI read). A threshold is `kinds`, `minDistinct` (1 to 50), `windowDays` (1 to 90 and not above
  `retention.signalsMs`) and an optional `minWeight`.
- **Retention.** Signal rows are kept 90 days by default (`retention.signalsMs`, never less than 14); a feed window longer than that is refused, in code
  and in the hub, which reads the number from `cw.policy.get().limits.signalsMs`. A stored feed that can no longer be used (its kind is gone, or its window
  is now too long) is dropped alone and reported as `dropped` on `cw.policy.get()`; the rest of the layer stays.
- **Your store needs the signal methods** (`insertSignal`, `listSignalSources`, `purgeSignals`, optional on `Store`). The SQLite store has them (migration 21,
  one-way: back up the database before upgrading, since 0.1.7 and older tools cannot read a database 0.1.8 has opened); the in-memory store has them only through
  `withMemorySignals(store)`. Without them `record` answers `false` and logs `chatwarden.signals_store_unsupported` once, and declaring kinds or feeds throws at
  creation. The kit loads the signal code only for a store that has the methods.
- **Reads** (staff only, never to a player): `cw.signals.counts(subject, { windowDays?, kinds? })`, `kinds()`, `boosted(people)` and `forRecord(subject)`.
  The `@chatwarden/http` routes read them for you and show a count only to a role that holds `history.read`.

### Built-in kinds

The kit declares four kinds itself (`BUILTIN_SIGNAL_KINDS`), all negative with weight 1. Since 0.4.0 the kit records the last three itself from the events of a game record (`cw.games.note`, when `games.signals` is on, the default; see "Game records"), so a game that keeps game records should not record them too. A game without game records records them with `cw.signals.record` from its own events, with no declaration:

| Kind | Label | Record it on |
| --- | --- | --- |
| `flood_triggered` | Flooded the chat | the person flood control tripped on (the kit records it) |
| `vote_removed` | Removed by a table vote | the person removed |
| `removal_vote_failed` | Started a removal vote that failed | the person who started it |
| `host_removed` | Removed a player as host | the person who removed the player |

A profile may relabel or re-weight any of them by declaring the same key (the polarity must stay negative), and a feed may name them like any other kind, so "removed by a table vote three times this week" can
show on the Person page (`record` feed) or add a sentence to the suggested step (`ladder` feed). Declaring one with its own label or weight counts as declaring signals, so it needs a store with the signal methods;
leaving them as they are does not.

## Appeals

Optional and off until you turn it on, new in 0.1.9. A player who thinks a sanction was a mistake asks for a second look from
the notice they were sent. A moderator reads what they wrote and keeps the decision, makes it lighter or removes it, and the player gets a plain message with
the outcome. Appeals are not a second queue: in the hub they are a view of the Cases screen.

```ts
import { createChatwarden, type RawWho } from '@chatwarden/core';
import { openStore } from '@chatwarden/store-sqlite';

const cw = await createChatwarden({
  store: openStore({ path: './chatwarden.db' }),
  secret: process.env.CHATWARDEN_SECRET!,
  platform: { identify: (ctx) => ctx as RawWho },
  overrides: { appeals: { enabled: true, perPlayerPerWeek: 3 } },
});

// The player files from one of their own sanction notices. `who` is what your game knows about them.
const who: RawWho = { clientKey: 'a-client-key' };
const notice = cw.notices.pending(who).find((n) => n.kind === 'chat');
if (notice !== undefined) {
  const filed = cw.appeals.file(who, { noticeId: notice.id, statement: 'It was a joke between friends, and we had stopped.' });
  console.log(filed.ok ? 'sent' : filed.refused);
}

// A different moderator decides: uphold, reduce (with the lighter outcome in `to`) or revoke. The reason is private.
const waiting = cw.appeals.list({ status: 'open' }).items[0];
if (waiting !== undefined) {
  const result = await cw.appeals.decide({
    appealId: waiting.id,
    outcome: 'reduce',
    actor: 'second.moderator@example.com',
    reason: 'A warning is enough for a first offence.',
    to: { kind: 'warning', durationMs: null },
  });
  console.log(result.ok ? result.status : result.error);
}
```

- **Turning it on.** `overrides.appeals` takes `enabled` (default `false`), `perPlayerPerWeek` (1 to 20, default 3) and `allowSelfReview` (default `false`), or
  the owner sets them in the hub (Settings, Advanced). With appeals off every appeal route answers as if it did not exist, a notice keeps the old
  `appealUrl` link if you gave one, and no response body changes. `appeals.enabled: true` in the profile or `overrides` over a store with no appeal methods throws when the kit is created; the owner's saved setting never does: saving it on such a store is refused (`invalid_profile`, path `layer.appeals.enabled`), and one already stored leaves appeals off and warns `chatwarden.appeals_unsupported_store`.
- **What can be appealed.** A warning, a chat restriction, an area ban or a full ban that is in the player's record (the same 90-day rule "My record" uses), from
  its notice. A report outcome, a note and the four message notices (below) cannot. There is one appeal for each sanction for as long as it is kept. A sanction
  made lighter on appeal is a new sanction with its own notice, and can be appealed once.
- **The statement.** It is the one new free text a player writes: at most `APPEAL_STATEMENT_MAX` (1000) characters, refused when over and never cut. The kit
  cleans it first (`normalizeStatement`: control, bidirectional, zero-width and other invisible characters and stray surrogates are removed, blank-line runs
  collapse, the text is trimmed) and counts what is left in code points. It is kept in the appeal row and nowhere else: never in an event, a webhook, a
  Discord post, a log line, an audit row or an AI prompt. Staff read it only through `cw.appeals.get`, which the staff routes audit, and the hub masks it
  when it trips the term filter. It is cleared 90 days after the decision (`retention.appealStatementsMs`; 0 clears it at the decision) and the row is deleted
  after 365 days (`retention.appealsMs`, never less than 90). An open appeal keeps its statement until it is decided.
- **Filing.** `cw.appeals.file(who, { noticeId, statement })` answers `{ ok: true, appeal }` or `{ ok: false, refused }`, with `refused` one of `off`,
  `not_found` (one answer for a notice that is not theirs and one that does not exist), `not_appealable`, `statement_invalid`, `already_appealed` and `rate`
  (with `retryAfterMs`), checked in that order. A refusal writes nothing. `cw.appeals.mine(who)` lists the player's own appeals, newest first. What a player
  gets back is an id, the notice id, a status and two times: no staff ref, no reason and no sanction or person id.
- **Deciding.** `cw.appeals.decide({ appealId, outcome, actor, reason, to? })` is one transaction. `uphold` keeps the sanction. `revoke` lifts it and withdraws
  its notice. `reduce` needs `to`: a lower kind, or the same kind and shorter (permanent is the longest), and the replacement keeps the original start time, so
  the ladder's 90-day lookback does not restart. Each outcome tells the player through a notice of kind `appeal_upheld`, `appeal_reduced` or `appeal_revoked`
  (`reduce` also sends the replacement's own notice). It answers `{ ok: true, status, replacementGroupId? }` or `{ ok: false, error }` with `error` one of
  `not_found`, `already_decided` (a second call, or the loser of a race, writes nothing), `invalid`, `same_decider` and `gone`. An appeal whose sanction someone
  else revoked while it was open is closed as `moot`: nobody ruled on it, the player is sent nothing more, and a decide on it answers `gone`.
- **One login per person.** The kit refuses `same_decider` when `actor` is the staff ref that made the original decision, unless `appeals.allowSelfReview` is on.
  It compares staff refs, so a team that shares one login looks like a team of one and the rule cannot hold: give each moderator their own login and `actor`.
  A sanction the kit gave by itself (an automatic timeout) has no human decider and any holder of the permission may decide its appeal. A team of one sets
  `allowSelfReview`, or lowers who may decide with `permissions` in `@chatwarden/http`.
- **The mistake rate.** `cw.appeals.stats({ days })` (30, 90 or 365; 90 by default) gives, for each rule, the sanctions given, the appeals filed, how many were
  revoked (`granted`), how many were reduced (`lightened`), a `rate` and a `band`. **A reduction is not a false positive**: it disputes how severe a sanction
  was, not whether it was right, so it is counted as `lightened`, shown beside the rate and never inside it. `rate` is `granted` over `sanctions`, and is
  `null` below `APPEAL_STATS_MIN_SANCTIONS` (10) sanctions. The band is `elevated` from `APPEAL_RATE_ELEVATED` (0.15) and `high` from `APPEAL_RATE_HIGH` (0.30). The
  hub shows it only behind Settings, Advanced, "Mistakes by rule", never on a queue or a card.
- **What a decided appeal teaches the AI.** All of it is a no-op without `ai`. A reduce or a revoke marks the original decision reversed, so it stops being a
  standard example. A revoke also keeps the decision's pseudonymised lines as one corrective example (the opposite sign: "a moderator acted on this, and a
  second moderator decided on appeal that it was not a violation"). The stats of `cw.ai.stats()` change with it: **an AI false positive is a recommendation to
  act where the moderator chose no action or a revoke corrected it; a reduce is not one.** Rules at the elevated or high band are given to the read as a caution
  (the rule number and the band word, never a rate, a count or a person), outside the input hash. The statement never reaches the AI. This changes the prompt
  (version 4): see "The AI (levels 1 and 2)" for what that costs once, on upgrade.
- **Events.** `appeal.created` and `appeal.decided` are announced after the commit, never for a refusal and never for a `moot` closure. Like `report.created`
  they carry ids, codes and times, and never the statement, the reason or the player's handle. `@chatwarden/http` can send them as webhooks and
  `@chatwarden/discord` posts them.
- **Your store needs the appeal methods.** The SQLite store has them (migration 22, which is one-way: back up the database before upgrading, since 0.1.8
  and older tools cannot read a database 0.1.9 has opened); the in-memory store has them only through `withMemoryAppeals(store)`. For a store you wrote:
  every appeal method is optional on `Store`. Also optional, and worth adding: `closeOrphanAppeals` (without it an appeal whose sanction rows retention removed
  stays open and cannot be decided), the trailing `clearStatement` argument of `decideAppeal` and `closeAppealsForGroup` (without it a statement is cleared at
  the next purge, not at the decision), and the second argument of `purgeNotices(before, unseen?)`, the ceiling for an unseen message notice (a store that
  ignores it keeps an unseen appeal outcome or rename request until the player sees it).

## Appeal links, delivery and feedback (0.2.1)

New in 0.2.1 and additive: nothing here changes a 0.2.0 contract, and every new option, field and `Store` method is optional. A sanction can carry a signed link to a page where the player reads the decision and files one appeal; the kit hands your game the words
of the message (`notices.deliver`) so it can email them; and a granted appeal teaches the kit what to stop counting. **The kit never sends email and never stores an email address.** The guide for the person who runs moderation is
[docs/recipes/appeal-emails.md](https://github.com/hainix/chatwarden/blob/main/docs/recipes/appeal-emails.md).

Appeals must be enabled in the profile (`appeals.enabled`) for any of the link calls to answer: with appeals off `link` returns `null` and the page routes answer as if they did not exist.

```ts
import { createChatwarden } from '@chatwarden/core';
import type { NoticeDelivery, RawWho } from '@chatwarden/core';
import { openStore } from '@chatwarden/store-sqlite';

declare function enqueueMail(d: NoticeDelivery): Promise<void>;

const cw = await createChatwarden({
  store: openStore({ path: './chatwarden.db' }),
  secret: process.env.CHATWARDEN_SECRET as string,
  platform: { identify: (ctx) => ctx as RawWho },
  overrides: { appeals: { enabled: true, contact: 'support@game.example' } },
  appeals: { landingUrl: 'https://game.example/appeal' },
  notices: { deliver: (d) => enqueueMail(d) },
});
```

- **The link.** `cw.appeals.link(noticeId, { ttlMs? })` is the signed address of the appeal page for one sanction notice, or `null` (appeals off, no `appeals.landingUrl`, a notice that does not exist, is not a sanction, has ended, or was withdrawn with no decided appeal; it never throws for a bad id). It is `appeals.landingUrl` plus `?t=<token>`. The token holds the notice id and an expiry and nothing else, and is checked in constant time before it is read. The link is a capability for one sanction, not a login: whoever holds it can read that sanction and file one appeal, so never log it or post it in a public channel, and keep query strings out of your access logs. It works until `min(now + appeals.linkTtlMs, the end of the appealable window)`; `ttlMs` replaces the setting (one hour to 365 days, else `RangeError`). A sanction notice from `cw.notices.pending` and `cw.notices.record` carries it as `PlayerNotice.appealUrl`, and a refused door carries it as `DoorRefusal.appealUrl`; both are left off when there is no link.
- **The calls behind the page.** `cw.appeals.openLink(token)` checks a token's signature and expiry and reads nothing. `cw.appeals.caseByLink(token)` answers `{ ok: true, case }` or `{ ok: false, reason: 'invalid' }` (one identical answer for a forged, expired, gone or moot link and for appeals off). `cw.appeals.fileByLink(token, { statement })` files through the same rules as `cw.appeals.file` and answers an `AppealFileResult` (the same refusals, with `not_found` for any bad link). `AppealCase` (and `AppealCaseResult`) is built field by field: the notice as the player was shown it (kind, rule and its label, end, reference code, time, the lines they were shown), `canAppeal`, the appeal (status, times, the fixed reason), `standing` (the sanction as it stands now: `{ kind, until, state: 'active' | 'ended' | 'lifted' }`, or `null`), `expiresAt`, `emailsOutcome`, `contact` and `statementMax`. It holds no notice id, group, person, moderator, private reason or statement. `cw.appeals.landingOrigins()` is the one list of origins (frozen, exact origins) a script may read the case from; `@chatwarden/http` serves the page and the json from these calls.
- **The options.** `ChatwardenOptions.appeals` takes `landingUrl` and `landingOrigins` (code or environment, never the profile; `resolveLandingOptions` is the check `createChatwarden` runs, and `chatwarden serve` runs it on its variables). The profile's `appeals` section gains `appeals.linkTtlMs` (default 30 days), `appeals.contact` (one line of up to 200 characters, shown on the page), `appeals.emailsOutcome` (default `false`: the page then tells the player to come back instead of promising an email; set it only when your hook really emails) and `appeals.words` (your own wording by language, over the built-in `en`, `es` and `pt`). The origin list above is the `landingOrigins` option of `createChatwarden`'s `appeals` (named `appeals.landingOrigins` in errors), not a profile key.
- **The delivery hook.** `ChatwardenOptions.notices` takes `deliver`, `localeOf` and `deliverAutomatic`. The hook is `notices.deliver`: it is called after the commit, fenced and never awaited, once per notice: for a moderator's decision, for the automatic restriction, and for the outcome of an appeal (once, also for a reduction; a replay delivers nothing). `d` is a `NoticeDelivery`: `kind`, `noticeId` (the key for your dedupe and retry), `to.accountId` (the account id the person was most recently seen with: never a key, an address or a subject id), `locale`, `subject`, `text`, `html` (no chat line, no excerpt, no moderator, no private reason), `appealUrl`, the `sanction` and, for an outcome, `outcome`. With no account id nothing is delivered and `chatwarden.delivery_skipped_no_account` is logged at most once a minute with a count. A throw or a rejection is logged by class (`chatwarden.delivery_failed`) and never fails the sanction. `notices.localeOf` (given `{ accountId }`) picks the language. `notices.deliverAutomatic` (0.2.3, default `true`) decides whether the kit's own automatic restrictions are delivered: with `false` the hook is not called for a sanction whose `sanction.automated` is true, while a moderator's decision and every appeal outcome (even for an automatic sanction, because a person filed it and waits for the answer) are always delivered. The notice, the restriction and "My record" are unchanged.
- **The words.** `@chatwarden/core/notice-locales` holds the notice, reason, page and delivery words in English, Spanish and Portuguese (`noticeWordsFor`, `chooseLocale`, `APPEAL_WORDS` and the rest); `@chatwarden/http` and `@chatwarden/player-react` read them from there. Spanish and Portuguese are machine-drafted (by an AI model) and have not been reviewed by a person: have someone who speaks the language read them, the nine reasons below first.

### Fixed reasons

A decision now carries one of three fixed reasons for its outcome, in addition to the private reason a moderator writes (which is never shown). `cw.appeals.decide({ ..., reasonCode })` takes an `AppealReasonCode` from `APPEAL_REASONS[outcome]`; a code that is not one of the outcome's three is refused `invalid_reason`, and a decision without one is stored with `context_considered`, the default, so a 0.2.0 caller is unchanged. The code is what the player reads (`player.appeal.reason.<outcome>.<code>` in the words), it is in the `appeal.decided` event as `reason` (a code, never the moderator's text) and in `AppealDetail.decided.reasonCode`.

| Outcome | Code | The player reads (English) |
| --- | --- | --- |
| `uphold` | `rule_applies` | The rule applies to what happened. |
| `uphold` | `evidence_clear` | The record shows the rule was broken. |
| `uphold` | `context_considered` | We looked at the whole situation, and the decision stands. |
| `reduce` | `first_offence` | We lightened it because this was a first offence. |
| `reduce` | `lighter_fits` | A lighter action fits what happened. |
| `reduce` | `context_considered` | We looked at the whole situation and lightened it. |
| `revoke` | `mistake` | This was our mistake. We are sorry. |
| `revoke` | `not_a_violation` | What happened does not break the rules. |
| `revoke` | `context_considered` | We looked at the whole situation and lifted it. |

### What a granted appeal teaches the kit

A revoke or a reduction overturns the original decision. The kit records it (one row in `kit_overturns`: the sanction group, the time, the person, the source, and the term id or filter key that made the decision, no text), then:

- **Strikes.** An overturned automatic restriction no longer counts toward the next restriction: the strikes that earned it stop counting and the person's last automatic start is put back. Strike forgiveness is per process, like the strike tally itself: the process that decides the appeal forgives at once; another process serving chat over the same database keeps counting until it restarts, so its next restriction for that person can be the longer repeat length. Route one person's chat to one process, as pacing already advises.
- **The event.** `sanction.overturned` is announced once after the commit: `{ groupId, at, source, termId?, filterKey? }`, ids and codes only (`KIT_EVENT_TYPES` lists it, so a webhook endpoint may subscribe to it, and `@chatwarden/discord` posts one line for it).
- **Terms and filters.** `cw.terms.reviewFlags({ days?, min? })` lists the terms whose restrictions were overturned at least `min` times (default 2) in `days` (default 90): `{ termId, overturned, lastAt }`, a term id and never the term text. `cw.filters.overturned({ days? })` counts overturns by filter key over 7, 30 or 90 days. The hub shows both, quietly. The kit never changes a term by itself: a person reads the flag and decides.
- **The reporter.** A report whose decision was overturned is counted in `ReporterAccuracy.overturned`, not as confirmed and never as a false report; `ReporterRecord.actioned` leaves it out.
- **The cause.** `AppealDetail.cause` (an `AppealCause`) says why the sanction was made, for the staff read only: a report (decided by a human or by the AI), a term (its id, never its text), a chat filter report, or another source (`coop` or `api`).

**Upgrading from 0.2.0.** SQLite migration 27 (one-way: back up first; the full list is in the `@chatwarden/store-sqlite` README) adds `kit_overturns` and a few columns; a store you wrote needs none of it, because every new `Store` method (`recordOverturn`, `loadAppealByGroup`, `latestAutoChatStart`, `overturnedTermCounts`, `overturnedFilterCounts`, `purgeOverturns` and `loadNotice` reads) is optional and the kit falls back without it. `SubjectExport.appeals` rows gain optional `overturnedAt` and `reasonCode`. New public names: `AppealCase`, `AppealCaseResult`, `AppealCause`, `AppealReasonCode`, `APPEAL_REASONS`, `APPEAL_REASON_CODES`, `APPEAL_REASON_DEFAULT`, `NoticeDelivery`, `NoticeDeliveryOptions`, `OverturnInput`, `resolveLandingOptions`, `LandingOptions`, the subpath `@chatwarden/core/notice-locales`, `cw.appeals.link`, `.openLink`, `.caseByLink`, `.fileByLink` and `.landingOrigins`, `cw.terms.reviewFlags`, `cw.filters.overturned`, the event `sanction.overturned`, and the fields `PlayerNotice.appealUrl`, `DoorRefusal.appealUrl`, `ReporterAccuracy.overturned` and `AppealSettings.linkTtlMs`, `.contact`, `.emailsOutcome` and `.words`.

## Names

Optional, new in 0.1.9, except that `cw.names.check` has been here since 0.1.0 and keeps its contract. This part checks a name
more closely, can keep a blocked name as evidence, lets a moderator ask a player to choose a new name, and hides a name the word list flags in the hub.

```ts
import { createChatwarden, type RawWho } from '@chatwarden/core';
import { openStore } from '@chatwarden/store-sqlite';

const cw = await createChatwarden({
  store: openStore({ path: './chatwarden.db' }),
  secret: process.env.CHATWARDEN_SECRET!,
  platform: { identify: (ctx) => ctx as RawWho },
  overrides: { names: { profanity: true, keepBlocked: true, renames: true } },
});

// At sign-up: may this be a name? `who` is only used to tie kept evidence to a person; it never changes the answer.
const who: RawWho = { clientKey: 'a-client-key', accountId: 'acct-1042' };
const checked = cw.names.check('big_snerp_99', { who });
if (!checked.ok) console.log(checked.reason, checked.rule); // 'name_not_allowed' or 'name_profane', and the Community Rule

// A moderator asked for a new name. The game hears it, finds its player and sends them to its own rename screen.
cw.on('rename.required', (event) => {
  for (const accountId of cw.people.accountIds(event.target)) console.log('rename screen for', accountId);
});

// At login: is the player still held at the rename screen? After they chose a new name, say so.
if (cw.names.pendingRename(who)) console.log('hold at the rename screen');
cw.names.renamed(who);
```

- **Settings.** `overrides.names` takes `profanity` (default `false`), `keepBlocked` (default `false`), `renames` (default `false`) and `maskInHub` (default
  `true`), or the owner sets them in the hub (Settings, Advanced, Names).
- **The check.** `cw.names.check(text, opts?)` is synchronous, keeps no state and never echoes the name. The answer is `{ ok: true }` or
  `{ ok: false, reason, rule }`, with `reason` `'name_not_allowed'` (the matcher's name rules) or `'name_profane'` (the profanity filter, only with
  `names.profanity`, on the name and on the name with underscores and digits read as spaces). A matcher or filter that throws lets the name through. `name_profane` is
  a new value of `reason`: a `switch` that ends in `assertNever` will not compile until it handles it, though a kit never sends it with `names.profanity` off.
  `cw.names.flagged(text)` is the staff-side read that asks only the matcher and stores nothing.
- **Evidence, only if you opt in.** With `names.keepBlocked` a blocked name is kept with the term it hit and, when `who` finds one, the person: at most 5 an hour
  per person and 200 an hour overall (in memory, per process), after which the check still answers and keeps nothing more. An allowed name is never stored and a
  name is never logged. Kept names are deleted after 30 days (`retention.blockedNamesMs`) and read by staff with `cw.blocked.names({ days })`. They need a store
  with the blocked-name methods (SQLite, or `withMemoryNames(store)`).
- **Asking for a new name.** `cw.names.requireRename({ subject, actor, reason, rule })` is for staff and needs `names.renames`. A rename always cites a Community Rule: `rule` is required and must be an active whole-number rule (a missing or retired one is `invalid`; there is no default). It writes one notice of kind
  `rename_required` (it names no name, no reason and no excerpt; it is not a sanction, is not on "My record" and needs no acknowledgement) and then emits
  `rename.required`. It answers `{ ok: true, noticeId }` or `{ ok: false, error }` with `error` `off`, `not_found`, `pending` (a request is already waiting) or
  `invalid`. `cw.names.renamesEnabled()` says whether it can work now (the setting is on and the store can release a rename), and `cw.names.renamesOf(subject)`
  lists a person's requests for the hub.
- **Seeing what a player would read.** `cw.notices.lineText(line)` (staff side) is the text a sanction notice stores for one report excerpt line: the delivered form, or the raw line with only the matched terms starred (all stars when the matcher cannot say where). It is never the raw text of a blocked line.
- **A game must act on `rename.required` and call `renamed`.** The kit cannot make a game rename anyone. It never learns the new name and never checks that one was
  chosen. Listen for the event (or take it by webhook with `includeAccounts`, see `@chatwarden/http`), find the player with `cw.people.accountIds(event.target)`
  (the account ids you passed as `RawWho.accountId`; a guest has none; server side only), hold them with `cw.names.pendingRename(who)` at login, and call
  `cw.names.renamed(who)` when they have a new name. That withdraws the notice and answers `true`. A game that ignores the event leaves a notice nobody acts on,
  and a player stays pending until the game calls `renamed`.
- **Hiding names in the hub is on by default.** This is the one default-on display change of 0.1.9. With `names.maskInHub` (default `true`), a handle the matcher
  flags is shown in the hub as "Blocked words, hidden" until a moderator chooses Show, in queue rows, the case, the Person page, the transcript, the command bar and
  the appeals. It changes only what the hub shows, only for flagged handles. To show names as before, set `overrides.names.maskInHub: false` or switch it off in
  Settings, Advanced, Names. `@chatwarden/http` marks a flagged handle with `handleFlagged` in its staff bodies.
- **Your store.** The blocked-name methods are optional on `Store`. So is `withdrawNotice(id, at)`, which releases a rename notice (it has no sanction group): a
  store without it cannot release a rename, `renamesEnabled()` is `false` and `requireRename` answers `off`. The SQLite store has all of them; the in-memory store
  has `withdrawNotice` built in and the blocked-name methods through `withMemoryNames(store)`.

### Reserved names and entity reports

- **Reserved names.** `names.reserved` (under `overrides`) lists names the game protects (`admin`, `moderator`, `game master`, the first name a staff member plays under): at most 200 entries of 2 to 32 characters. A name that reads as one of them is refused with the third reason `name_reserved`, after `name_not_allowed` and `name_profane`, and it cites `names.reservedRule` (an active Community Rule; default 2). It is compared by `skeleton` over the whole words of the name (`Mod_Anna`, `M0derator` and `game master` match `moderator` and `game master`; `xXmodXx` does not), so a look-alike letter, a digit for a letter and a separator do not hide it. `names.reservedAllow` lists the exact names that pass although they read as a reserved one (a real player who is called like staff; at most 200, compared whole by skeleton). Both are empty until the owner says so, and they are checked on names only, never on chat. The answer never says which entry matched. Keep entries long and specific: a short one such as `mod` makes every name that holds that word (`Mod Squad`, `Mod_Anna`), or its letters spaced out (`M o D`), unavailable, while `Mad`, `Mood` and `xXmodXx` still pass; `reservedAllow` is the cure for a real player caught that way. Matching is Latin-only in 0.2.0: an entry in another script (Han, Cyrillic that does not fold to Latin letters) protects nothing, and the kit says so once in its log (`chatwarden.names_reserved_inert`, with how many and the position of the first, never the entry). `NameSettings` and `ResolvedNames` gain the three keys, `NameReason` gains `name_reserved`, and `checkNameRules` is the validation the profile uses.
- **A name for an entity.** `cw.names.check(text, { kind: 'entity' })` is the same check for the name of a clan, guild, team, deck, pet or item (`NameKind` is `'player'` or `'entity'`; the default is `'player'`). A blocked entity name is kept as evidence only when the caller passes `who`.
- **A report about an entity.** `ReportInput.entity` is `{ kind, ref, label }`: `kind` a word of the game's (`^[a-z][a-z_]{0,23}$`), `ref` its opaque id (1 to 64 of `A-Za-z0-9_:-`) and `label` its name (1 to 64 characters). The report is still filed against the owner's seat, so the person is the case; the entity is stored beside it (`StoredReport.entity`, `ReportRecord.entity`, in the privacy registry as `kit_reports.entity_json`) and shown to staff. A malformed entity is refused `entity_invalid` before anything is spent. No event, log line or webhook carries it. The reporting reason `impersonation` (CR 2) ships switched off: the owner turns it on in Settings, Reporting, and it then appears in the report dialog.
- **A rename for an entity.** `cw.names.requireRename({ ..., entity: { kind, ref } })` asks for a new name for something the player owns. It is an entity rename: the kit writes no notice and sets no pending flag, so it never answers `pending` and may repeat; it emits `rename.required` with the `entity` (a `kind` and a `ref`, never the label), and the game tells the owner in its own UI. Audited like any rename.

### The words of a notice: `@chatwarden/core/notice-copy`

The text a player reads in a notice lives in one small module, so the game's notice card and a hub's preview of it cannot word a notice differently.
Import it from the subpath (`import { noticeView, NOTICE_WORDS } from '@chatwarden/core/notice-copy'`); it is plain code with no Node module and no React,
and a bundler that reads `sideEffects: false` takes only this file. It exports `NOTICE_WORDS` (69 keys: 36 notice words, the three restricted-chat words, the four evidence words and the 26 explanation words), the English words, keyed as `@chatwarden/player-react` keys
them: `player.notice.title.warning`, `player.notice.gotIt`, `player.restricted.moderator.until`, and the rest, with `englishWords()` (a copy to spread under your
own translation) and the types `NoticeWordKey` and `NoticeWords`; `titleKey`, `bodyKey`, `isSanction` and `WARNING_DAYS` (90); `dayText`, `untilText` and `timeLeft`;
`noticeView(notice, { words, locale, timeZone?, now, record? })`, which returns a `NoticeView` (`kind`, `title`, `body`, `facts`, `refHint`, `linesLabel`, `lines`,
`mustAcknowledge`, `todo`, `button`, `sanction`, and from 0.4.0 `what`, `next`, `whatLabel` and `nextLabel`: what happened and what to do next time, from the notice's `explain`) as plain text, with the time passed in; `NOTICE_EXPLANATIONS` (the explanation ids), `isExplanationId` and `defaultExplanation(reasons, { reasonId, isTarget, rule })` (the explanation a decision's action gets when the moderator chose none); `communityRuleLabel(ref, title?)`, the one place "Community Rule 2: Title"
is built (`CommunityRules.label` calls it); and `restrictedChatText(say, { until, byModerator, now, locale, timeZone? })`, the one line that stands in place of a chat box that is
turned off (who did it, until when and how long is left, or that it has ended), which the player kit's `RestrictedChatLine` and a hub's preview both draw. Its three extra words
(`player.restricted.filter.until`, `player.restricted.filter.noEnd` and `player.restricted.ended`) are in `NOTICE_WORDS` too.

The same subpath carries `planNotices(op, ctx)`: what a moderator's action sends to the player, worked out from the form alone, so a screen can show "What the
player sees" before the action is taken. `op` is one of `{ op: 'decide', verdict, target, reporter, actions, rename }`, `{ op: 'sanction', kind, durationMs }`,
`{ op: 'note' }`, `{ op: 'rename', rule }`, `{ op: 'revoke', kind }`, `{ op: 'appeal', outcome, original, to? }` and `{ op: 'dismiss' }` (the types are `NoticeOp`, `PlanAction`
and `PlanLine`); `ctx` is `{ now, ruleLabel, reporterFeedback, appeals, refCode }` (`PlanContext`). It returns a `NoticePlan`: `notices` (the `PlayerNotice`s the services
would write, each with its recipient `to`, in the order they are written: people and kinds in the core's order, then the reporter's thank-you, then a rename),
`effects` (`EffectCode`s: what else changes for the player, for a screen to put into words) and `nothing` (`'note'`, `'dismissal'` or `'direct'`, why no notice is sent).
The input types have no field for a reason, evidence, a gap note, an actor, a staff reference, a group id, the IP flag, an AI read or an appeal statement. It never
throws: a malformed op is an empty plan. A test runs the real services over a matrix of decisions, direct sanctions, renames, revokes and appeal decisions and checks
that what they write equals the plan. `appealReplacementEnd(original, to)` is the end of the sanction a reduction on appeal writes (never later than the original's end);
the appeals service and the plan share it.

## Chat filters

A small, declarative rule set that sees a chat line after the slur matcher and before profanity (`profile.filters`, an editable policy section). Nothing is
on until an owner turns a block on, and a filter never writes a strike, a sanction or a timeout. Four blocks, each with an action (`count`, `flag`, `mask`,
`refuse`) and the Community Rule it cites:

- `links`: a link candidate is found by its shape (a scheme, `www.`, a bare host ending in a link ending, an IPv4 address) and judged against `allow`, `deny`,
  the built-in invite and shortener packs and `unlisted`. Nothing is fetched or resolved.
- `personalInfo`: phone numbers, email addresses, card numbers (Luhn), "add me on" lines and, as a heuristic that can only count or flag, a street address.
- `phrases`: up to 20 rules of patterns written in a fixed vocabulary (a word, `a|b`, `word*`, `*`, `~`), never a regular expression.
- `ratio`: caps, one character repeated, too many emoji, too many mentions; `mask` softens the line.

A refused author is told the kind (`link`, `personal_info`, `filter`) and the rule, never the matched part. Filters fail open: a throw inside them is logged by class and
the line goes on. `cw.filters.test(text, candidate?)` tries a line, `cw.filters.check(candidate, lines)` runs candidate settings over recent lines, and
`cw.filters.stats({ days: 7 | 30 })` reads what the filters did (counts by counter key and applied action, held in memory and written to the store every 30 seconds and on `close()`: a crash loses at most 30 seconds of counts, and the counts are for tuning, not for evidence). A day's rows are kept `retention.filterHitsMs` (90 days, at least 30).

A `flag` files one report with no reporter through `cw.reports.fileSystem({ origin: 'filter', originKey, roomId, target, lineId, reportedReason })`: an ordinary open report (the room's evidence as its excerpt, `reporterPerson` null in the staff views, `report.created` with `origin: 'filter'`) that a person decides, and that touches no reporter machinery (no accuracy, notice, suspension, bulk dismissal or AI act). There is at most one open filter report for a person in a room, and at most `flagCapPerDay` (default 50) filter reports a UTC day across the instance, counted from the store so processes sharing it share the count. It answers `filed`, `open_exists`, `capped`, `no_subject` (a guest) or `off`, and the counters say what came of each flag: `flag`, `flag_capped` or `count`. A `Store` you write yourself needs `addFilterHits`, `listFilterHits`, `purgeFilterHits` and `countOriginReports`, and its `insertReport` answers false for a second open `'filter'` report against one person in one room (SQLite: migration 26, `kit_filter_hits` and the `origin` and `origin_key` columns of `kit_reports`).

**New in 0.2.0:** `FilterSettings`, `LinkSettings`, `PersonalInfoSettings`, `PhraseRuleSettings`, `RatioSettings`, `ResolvedFilters` and its parts,
`resolveFilters`, `checkFilters`, `mergeFilters`, `overlayFilters`, `FILTER_SUGGESTIONS`, `FILTER_ACTIONS`, `FILTER_LIMITS`, `SHARED_HOSTING_SUFFIXES`,
`FilterVerdict`, `FilterHit`, `FilterRefusal`, `FilterStats`, `FilterTestResult`, `FilterCheckResult`, `FilterHitRow`, `ReportOrigin`, `SystemReportInput`, `SystemReportResult`, `cw.filters`, `cw.reports.fileSystem`, `ChatServiceDeps.filters` and the three new
`RefuseReason` values `link`, `personal_info` and `filter` (an exhaustive `switch` over the reasons needs the new cases to compile).

## Room contexts

Rules per room, declared in code (`profile.contexts`, never in the stored layer, never in the hub) and picked by a room tag: `cw.rooms.seat(room, seat, who, handle, { context: 'kids' })`.

```ts
const cw = await createChatwarden({
  // ...
  overrides: {
    contexts: {
      kids: { label: 'Kids rooms', profanity: { mode: 'refuse' }, pace: { slowModeMs: 3000 } },
      whisper: { chat: { minAccountAgeDays: 7 } },
    },
  },
});
```

A context overrides only the chat-time sections (`CONTEXT_SECTIONS`: `profanity`, `pace`, `chat`, `filters`); the ladder, durations, reporting, appeals, signals and names stay the game's one policy. The precedence for a room is the profile in code, the stored layer, the context, then `cw.rooms.setPace`. A tag the profile does not declare refuses every line `gate` and logs one `chatwarden.context_unknown` per room, so a typo in a kids room fails shut. `chat.minAccountAgeDays` refuses a younger account, a guest or an age the game cannot tell with `account_too_new`. `cw.contexts.names()`, `of(roomId)` and `effective(name | null)` read it. The room tags `context` and `scope` are validated at `seat` (`checkRoomTags`, `RangeError`): at most 8 tags, a key that starts with a letter, a value of at most 64 characters, and a room's `context` and `scope` cannot change while it is open. Names: `ContextSettings`, `ResolvedContexts`, `EffectiveContext`, `CONTEXT_SECTIONS`, `ROOM_TAG_KEYS`, `checkRoomTags`, `resolveContexts`, `RefuseReason` gains `account_too_new`.

### Phrase-only rooms

A room for young players can allow only things the game wrote. Declare the books in code, point a context at one, and tag the room:

```ts
const cw = await createChatwarden({
  // ...
  phrases: { junior: [{ id: 'gg', text: 'Good game!' }, { id: 'help', text: 'Can you help me?', group: 'Ask' }] },
  overrides: { contexts: { kids: { label: 'Kids rooms', chat: { phrases: 'junior' } } } },
});
cw.rooms.seat('room-1', 'seat-1', who, 'Mia', { context: 'kids' });
cw.chat.acceptPhrase('room-1', 'seat-1', 'gg'); // { deliver: { lineId, text: 'Good game!', phrase: 'gg' } }
```

- **What it does.** `cw.chat.acceptPhrase(room, seat, id)` runs the accept pipeline without the text steps: the occupant and the gate, a restriction, the room's mode, the context's `minAccountAgeDays`, pace and the fixed rate, then deliver. There is no length check, matcher, filter or profanity step, because a book is trusted text. The line is kept as evidence with `raw` equal to the phrase's text, and `deliver.phrase` carries the id. Typed text in a phrase room (`cw.chat.accept`) is refused `phrases_only` and spends nothing. An id the book lacks is `phrase_unknown`; a room that is not phrase-only answers `gate`. Both are new `RefuseReason` values, so a `switch` that ends in `assertNever` must handle them.
- **What it checks at start.** A book id is `^[a-z][a-z0-9_-]{0,31}$` (at most `MAX_PHRASE_BOOKS`, 20); a phrase id is `^[A-Za-z0-9_-]{1,32}$` and unique in its book; a book holds at most `MAX_PHRASES_PER_BOOK` (300) phrases of at most `PHRASE_TEXT_MAX` (100) characters, with an optional `group` of at most `PHRASE_GROUP_MAX` (24); no control or bidirectional character; an unknown key is refused. Every phrase is also run through the matcher and every profanity filter in force, and a hit (or a screen that throws) stops the start with a `PhraseBookError` that names the book and the phrase id, never the text. A context that names a book you did not declare stops the start too. `checkPhraseBooks(input, screens?)` is the same check, exported for a service or a test.
- **Reading the books.** `cw.phrases.names()` lists the declared books and `cw.phrases.book(roomId)` returns the room's phrases (or `null` for a room that is not phrase-only). The kit ships no phrase text: the words and their translations are the game's own (`@chatwarden/player-react` shows a viewer's `phrase.<id>` catalogue entry in place of the text).
- **Over HTTP.** `POST /rooms/:room/phrases` in `@chatwarden/http` calls it, and `hello.phrases` carries the book to the chat box. See the recipe `docs/recipes/kids-rooms.md`.

### Staff scope

A room can carry one more reserved tag, `scope` (`creator:alice`), and a report stores it (`ReportRecord.scope`, null when the room had none). The staff hook in `@chatwarden/http` may return `scope: string[]` for a caller who may see only those rooms; the reads take it: `cw.reports.list({ scope })`, `cw.reports.get(id, { scope })`, `cw.cases.next(actor, { scope })`, `cw.cases.claim(person, actor, { scope })`, `cw.cases.view(person, actor, scope)`, `cw.cases.inScope(person, scope, { open? })`, `cw.cases.urgentCount(scope)`, `cw.scopedHistory(person, scope)`, `cw.suggest(..., { scope })`, `cw.sanctions.list({ scope })`, `forPerson(person, { scope })` and `revoke(groupId, actor, reason, { scope, within })`, where `within: { kinds, maxDurationMs }` (a scoped moderator's limits) makes a revoke of a sanction outside them throw a `SanctionError` once the group is known to be in scope. The filter is part of the store query (`ReportListQuery.scope`, `OpenReportQuery.scope`, `SanctionListQuery.scope`, `Store.loadReportInScope`, and a `scope` argument on `listReportsByPerson`, `listOpenReportsByPerson` and `countOpenUrgent`), a report with no scope is never matched and an empty list matches nothing. A `Store` you write yourself must apply it: `test/contract` fails one that does not. `cw.sanctions.apply(input, { forReport })` stores the report on the sanction, so a scoped caller finds it. SQLite: migration 26 adds `kit_reports.scope` and `kit_reports_by_scope`, and copies the tag from the reports already stored.

### Block

`cw.blocks.set(room, viewerSeat, targetSeat, on)` blocks or unblocks: a mute that is also two-way and never expires (it shares the mute's row, `kit_mutes.block`; the retention purge and the 500 per viewer cap leave it alone, and with 500 blocks a new mute or block is refused with `limit`). `cw.chat.visibleTo` is false when either blocked the other. `cw.mutes.set` answers `ok`, `limit` or `none`, and muting a blocked pair changes nothing. `cw.mutes.blockedSeats(room, viewerSeat)` lists the seats a viewer blocked. `cw.blocks.between(whoA, whoB)` and `anyBetween(who, others)` (at most 50) tell a game whether any two players it is about to put together blocked each other; players are found, never created. There is no call that lists who blocked whom. A `Store` you write yourself reads `MuteRow.block`: `upsertMute` never turns a block into a mute, `loadMutes` returns every block whatever its age, and `purgeMutes` and `pruneMutes` never delete one. An export counts the blocks a person placed but never one placed on them.

## Privacy requests and legal hold

> Not legal advice, not a compliance claim. This describes what the kit stores and does. The adopter checks who is asking and decides what to answer; the kit never does either, never tells the player and never reports to anyone. The runbook is [docs/privacy-requests.md](https://github.com/hainix/chatwarden/blob/main/docs/privacy-requests.md).

Optional, new in 0.2.0, and used only when you or a staff owner call it. `cw.privacy` finds a person by an account id or a client key (`find`, read-only: it creates no one),
exports what the kit holds about them (`export`: one JSON-safe object, no hash, no other player, no reporter or staff reference, each section cut at 5 000 rows), erases them (`erase(person,
{ keep: 'safety' | 'none', actor, dryRun? })` in one store transaction, then in memory, with a receipt of counts and words) and says what the kit keeps (`statement()`, from the registry and the
retention in force; for the three report categories it also carries `retentionWelfareMs`, the shorter clock of a report filed under the `welfare` reason, never more than `retentionMs`). With `keep: 'safety'` a person with a sanction in force keeps their subject, identifiers and that sanction until retention removes it, and `purge()` then finishes the erase
by itself (a sanction row a legal hold keeps does not hold the finish back once it is no longer in force). Every table the kit has is in `PRIVACY_REGISTRY` or `NO_PERSON_TABLES`, and every `_json` column that can carry a person is named in a rule's `jsonColumns` (the rest are in `NO_PERSON_JSON_COLUMNS`); a test fails when a migration adds a table or a JSON column that is in neither. The export says only how many held reports there are (`holds: { reports }`), never why. `cw.legal` holds one report (`hold` with one of five codes,
no free text), releases it, and produces its evidence bundle (`bundle`), signed with `bundleSecret` when you give one. A hold keeps the report and what hangs on it out of every retention purge and
every erase and emits `report.escalated` (ids and the code, never text). `canonicalJson`, `signBundle` and `verifyBundle` let anyone check a bundle.

```ts
import { createChatwarden, verifyBundle } from '@chatwarden/core';
import { openStore } from '@chatwarden/store-sqlite';

const cw = await createChatwarden({
  store: openStore({ path: 'chatwarden.db' }),
  secret: process.env.CHATWARDEN_SECRET as string,
  platform: { identify: (ctx) => ctx as { clientKey: string } },
  bundleSecret: process.env.BUNDLE_SECRET, // at least 32 characters; without one bundles are unsigned
});

const person = cw.privacy.find({ accountId: 'acct-123' });
if (person !== null) {
  const data = await cw.privacy.export(person);
  const preview = await cw.privacy.erase(person, { keep: 'safety', actor: 'owner_ann', dryRun: true });
  console.log(data, preview);
}
const held = await cw.legal.hold('report-id', { code: 'legal_proceeding', actor: 'senior_gus' });
if (held.ok) {
  const bundle = await cw.legal.bundle('report-id', { actor: 'owner_ann' });
  if (!('ok' in bundle)) console.log(verifyBundle(bundle, process.env.BUNDLE_SECRET)); // { sha256: true, hmac: true }
}
```

Retention: an erasure receipt lives on `retention.auditMs`; `purge()` also finishes pending erasures and drops stray rows (a strike, signal, notice or kept name whose subject does not exist and that is
older than ten minutes): `PurgeResult.erasuresFinished` and `strayRows`. A held report, its decisions, its sanction groups (address rows too), their notices and appeals, its AI rows and its audit rows are
skipped by every purge. Several processes on one database: an erase moves an epoch each process reads at most every 30 seconds.

**Overturned appeals (0.2.1).** `kit_overturns` holds one row for each decision overturned on appeal: the sanction group, the time, the source, the person's subject id, and the term id or filter key that made the decision, never a word, a line or a statement. The export shows the time of the overturn on the appeal (`overturnedAt`, with its fixed `reasonCode`), an erase removes the person's overturn rows, and retention deletes them on the appeals clock (`retention.appealsMs`); an overturn on a sanction group held for legal reasons stays with the hold.

**Upgrading:** `Store` gains required methods (`exportSubjects`, `eraseSubjects`, `insertErasure`, `loadPendingErasures`, `finishErasure`, `erasureEpoch`, `purgeStrayRows`, `placeHold`, `releaseHold`,
`loadHold`, `listHolds`, `heldSet`, `sanctionGroupsOfReport`) and `AuditListQuery` gains `targets`; a custom store implements them, and `saveIdentifier` for a subject that does not exist must write nothing and
not throw. `AUDIT_ACTIONS` gains `privacy.find`, `privacy.export`, `privacy.erase`, `legal.hold`, `legal.release` and `legal.bundle`; `KIT_EVENT_TYPES` gains `report.escalated`; `PurgeResult` gains
`erasuresFinished` and `strayRows`. SQLite migration 26 (shared by the whole release, one-way: back up first; the full list is in the `@chatwarden/store-sqlite` README) adds the tables `kit_filter_hits`, `kit_legal_holds`, `kit_erasures`, `kit_report_comments`, `kit_chat_days` and `kit_pace`, the columns for filter origin, urgent, hand-off, escalation, evidence, scope, entity, blocks and match modes, the erasure epoch and the lookup indexes.

**New in 0.2.2 (identity age-out):** `retention.subjectsMs` (400 days, never under 90): a person with no record anywhere (`PRIVACY_REGISTRY`'s `subjectColumns` and `subjectJsonColumns`, listed by `registrySubjectColumns()`; `NO_SUBJECT_COLUMNS` names the columns that look like a person and are not read) loses their subject and identifier rows once last seen before the window; `PurgeResult.idleSubjects`; the optional `Store.purgeIdleSubjects(before)`; the `subjects` and `identifiers` categories of the privacy statement now carry the clock. See `docs/privacy-requests.md`, section 3a.

**New in 0.2.0:** `cw.privacy`, `cw.legal`, `PrivacyService`, `PrivacyStatement`, `PrivacyRefusal`, `PRIVACY_CATEGORIES`, `PRIVACY_REGISTRY`, `NO_PERSON_TABLES`, `NO_PERSON_JSON_COLUMNS`, `PrivacyCategory`, `PrivacyRule`, `PrivacyClock`, `PrivacyExport`,
`SubjectExport`, `EraseMode`, `ErasePlan`, `ErasePreview`, `ErasureCounts`, `ErasureReceipt`, `ErasureRemoved`, `ErasureRow`, `PRIVACY_DISCLAIMER`, `ERASED_LINE`, `EXPORT_SECTION_MAX`, `erasedReporter`, `isNonPersonReporter`,
`isRestrictingKind`, `LegalService`, `HoldCode`, `HOLD_CODES`, `isHoldCode`, `HoldRow`, `HeldSet`, `HoldResult`, `EvidenceBundle`, `BundlePerson`, `BundleIntegrity`, `BUNDLE_DISCLAIMER`, `CANONICALIZATION`,
`canonicalJson`, `signBundle`, `verifyBundle`, the `bundleSecret` option, `retention`'s receipt clock, `PurgeResult.erasuresFinished` and `.strayRows`, the `report.escalated` event and the new required `Store` methods above.

## Urgent cases, the desk and rooms under attack (0.2.0)

Every switch in this section is off until an owner turns it on (the one exception: `threat` is an urgent reason out of the box).

### What the kit does and does not do for safety

The kit **does**: mark a report urgent from its reason (or by a moderator), sort it first, show one chip while any is open, post a role mention in the Discord feed if you set one, emit
`report.created` with `urgent: true` (ids and the reason id only), show the moderator your own guidance and studio contact text, show the reporter your own thank-you and resource list,
record when a moderator marked the case as passed to your safety team, and keep welfare reports for a shorter time.

The kit **does not**: decide whether anyone is at risk or a threat is real; message the person reported or anyone else; ring, email or post anywhere by itself except the staff channels you
wired; report to any authority; store, copy, fetch or forward images, link targets or media; or promise a response time. It is not a pager: for round-the-clock cover, route `report.created`
with `urgent: true` into your own on-call tool. If anything involves a child in danger or sexual material involving minors, the moderator is told to stop, not to save, copy or forward it,
and to follow your studio's legal procedure. The default guidance is a safe floor, not legal advice. The adopter guide is `docs/recipes/urgent-and-welfare.md`.

### Where each part is

- **The urgent lane.** The reason flag `reporting.reasons[].urgent`, `cw.cases.setUrgent`, `cw.cases.handoff` (an ids-only `report.handoff`), take next, the bulk dismissal and the `welfare`
  reason are described under "What 0.1.9 added" below. Settings: `safety.guidance` (at most 1 500 characters), `safety.contact` (staff only, 300) and `safety.resources`
  (at most five, https links only). A custom store written before the lane may lack `setReportUrgent`, `setHandoff` and `countOpenUrgent`: the kit warns once at start (`chatwarden.store_no_urgent_lane`,
  naming them), `cw.cases.setUrgent` and `cw.cases.handoff` throw a `StoreCapabilityError` (not a `TypeError`; `hasUrgentMethods` and `missingUrgentMethods` tell a store apart) and the staff API answers 501
  `not_supported`.
- **The desk.** `desk.workflow` (comments, a second look, escalation: `cw.comments`, `cw.cases.escalate`), `desk.insights` (`cw.insights`) and `desk.surge`. The Insights numbers are team
  numbers only: counts and times, never a per-person figure.
- **Rooms under attack.** `cw.rooms.setMode`, `mode`, `list`, `postingState` and `retract`, `rooms.probation`, `rooms.emergency`, `cw.people.links` and `ReportInput.evidenceRef`. A mode is
  per process, in memory, and always expires (see `docs/recipes/raids.md`). A retraction keeps the line as evidence and writes no sanction.
- **Events.** `report.handoff`, `case.escalated`, `room.mode`, `line.retracted` and `insights.digest`. None carries a chat line, a comment, a note, a handle, an evidence ref or the studio contact.
- **Retention.** `retention.welfareReportsMs` (30 days, never under 1 day) and `retention.chatCountsMs` (400 days, never under 31): see `docs/recipes/urgent-and-welfare.md`.
- **A digest on a timer.** The kit has no scheduler: call `cw.insights.emitDigest()` from your own timer or cron (`docs/recipes/digest.md`).

## Upgrading to 0.1.9

- **From 0.1.8.** SQLite migration 22 is one-way: a database it has run on cannot be opened by 0.1.8 or older. Back it up first.
- **Unions are wider.** `NoticeKind` gains `rename_required`, `appeal_upheld`, `appeal_reduced` and `appeal_revoked`; `NameReason` gains `name_profane`;
  `AUDIT_ACTIONS` gains `appeal.view`, `appeal.decide` and `name.rename_required` and `AUDIT_TARGET_TYPES` gains `appeal`; `KIT_EVENT_TYPES` gains
  `appeal.created`, `appeal.decided` and `rename.required`. Code with a `switch` that ends in `assertNever` will not compile until it handles them, though none
  of the new values is sent until you turn the feature on.
- **Types you build by hand.** `RetentionPolicy` gains `appealStatementsMs`, `appealsMs` and `blockedNamesMs`; `PurgeResult` gains `appeals`, `appealStatements`,
  `blockedNames` and `appealsClosed`; `ResolvedProfile` gains `appeals` and `names`; `POLICY_SECTIONS` gains `appeals` and `names`; `AiOutcomeRow` gains `corrective`.
- **A false positive means something different.** A reduction on appeal is not a false positive. `AppealRuleStats.granted` counts revokes only, and the AI's
  `falsePositives` counts a recommendation to act that the moderator dismissed, or that a revoke corrected.
- **The AI re-reads once.** The prompt version is now 4, with appeals on or off: every stored read is marked stale and read again, once per open report. See "The AI
  (levels 1 and 2)".
- **A custom `Store`.** Everything new is optional and its absence turns the feature off (appeals need their methods, renames need `withdrawNotice`, kept names need the
  blocked-name methods). `purgeNotices` has an optional second argument.

## The AI (levels 1 and 2)

Optional help for the moderator, new in 0.1.7. With an adapter, the kit reads each new report after the player's
ack, in the background, and the hub shows what it found (level 1, Read); at level 2 (Recommend) the decision form opens pre-filled with a mild
suggestion that the moderator accepts or edits. It is off until you give it an adapter, and the level is then the owner's to set in the hub
(Settings > AI): 0 by default, held to the `maxLevel` you pass.

```ts
import { createChatwarden, createFakeModerationAI } from '@chatwarden/core';
import { openStore } from '@chatwarden/store-sqlite';

// A scripted fake for a first look: it reads a report by simple rules, with no key and no network.
// A real adapter is any object with an `id` and a `read` function (the `ModerationAI` type).
const adapter = createFakeModerationAI([], { id: 'demo-fake' });

const cw = await createChatwarden({
  store: openStore({ path: './chatwarden.db' }),
  secret: process.env.CHATWARDEN_SECRET!,
  platform,
  ai: { adapter, maxLevel: 2, dailyBudgetMicros: 1_000_000 },
});
console.log(cw.ai.status()); // { available: true, level: 0, maxLevel: 2, state: 'ok', ... }
```

- **The adapter only sends.** The kit chooses and redacts the lines, renders the prompt, checks the model's answer against the rules and
  the ceilings, and stores it. Your `read(input, { signal })` sends `input.prompt` and returns `{ output, usage }`; anything it throws must
  be an `AIError` (`'declined'`, `'fatal'`, `'timeout'`, `'retryable'`). `examples/ai-anthropic` is a copy-and-own adapter for Anthropic, and
  `docs/adoption/moxgate.md` has the steps for turning it on.
- **It advises; it never acts.** The AI never writes a sanction, a strike, a mute or a notice: nothing under `core/src/ai` imports the modules
  that do (a lint rule and a test hold that). The one-key accept never fills in a ban, an area ban or anything longer than 24 hours
  (`AI_MAX_PREFILL_MS`), and a suggestion to uphold or note needs a cited line by the reported person.
- **What leaves your server.** Only the chosen lines of the report with the speakers replaced by `P1`, `P2`, ..., the reporter's reason and
  note (redacted), your Community Rules and the standard. Flags, mutes and report counts are never sent, nor any id, handle, IP, hash, room or
  tag. The one exception is the signal feed `feeds.ai` (`profile.signals`, off unless you set it): the counts you chose about the reported player
  only are sent as one last row, a label, a number of players and a number of days, and the read records what it was shown (shown to moderators as
  "Context included: N signal counts"). The prompt version is 4 for everyone (3 in 0.1.8), whether or not you use signals or appeals: the stable part of the prompt gained a short paragraph about appeal cautions and corrective examples, so it changes the input hash, and after upgrading from 0.1.8 every stored read is marked stale and read again, once per open report, the first time its case is opened or when the background sweep reaches it. Those reads spend your daily call and money caps, and your provider's prompt cache starts cold. A line the word filter blocked is sent as typed unless you set `blockedLines: 'mask'`: the model needs the words to judge intent.
- **What it costs.** `dailyBudgetMicros` (default $1.00 a UTC day) is set in code and a hub cannot raise it. The owner also sets a ceiling on
  calls a day (`profile.ai.dailyCalls`, default 5 000), so an adapter that reports no cost still cannot run unbounded. There are at most 30 calls
  a minute and 2 at once, a hard deadline per call (`timeoutMs`) and a breaker that opens after repeated failures. At a limit, reads pause. A call that a shutdown aborts books nothing, so a restart loop around a slow provider can under-count the day's money; the call ceiling still bounds it.
- **Learning.** With `profile.ai.learn` off no example is sent and no new example text is kept, but text already stored stays until its 180 days are up or
  a senior marks the case "don't teach".
- **It cannot get in the way.** A failing, slow, refusing or garbage-returning provider changes nothing else: the player's ack does not wait for
  the provider, the queue and the case page answer exactly as with the AI off, and a read that fails shows nothing.
- **Your store needs the AI methods.** The SQLite store has them (it adds three tables in migration 20, which is one-way: back up the database before upgrading); the in-memory store has them only
  through `withMemoryAi(store)`. A store without them leaves the AI inert: `createChatwarden` logs `chatwarden.ai_store_unsupported` once and
  carries on (a bad `ai` option still throws).
- **`cw.ai`** is always there: `level()`, `status()`, `read(reportId)`, `expected(reportId)` (whether a read of that report is on its way now: the level is 1 or 2, an adapter is set up, the breaker is closed, neither daily limit is reached and its read has not ended without an answer), `readAgain(reportId, actor)`, `stats()` (the casebook counts) and `idle()`.
  Without an adapter it answers as if the AI were off. The kit loads the AI code only when you pass `ai`, so a bundler can leave it out of a
  browser build that never does.
- **To try it with no key**, run `examples/tiny-chat` with `CW_DEMO_AI=1`; tests use `createFakeModerationAI` and never need a network.

- **Prompt version 6 (0.2.2): every AI-enabled kit reads its open reports once more, and that costs money.** `AI_PROMPT_VERSION` is 6 and `AI_CONFIRM_PROMPT_VERSION` is 2, because both prompts changed: the case read and the confirming read are told to weigh the team's principles and notes, and the policy text gains a `MODERATION PRINCIPLES` block between the conduct levels and the standard (see "Moderation principles" above). Every stored read is stale once after the upgrade; the sweeper reads the open reports again, five a sweep, inside your daily call and spend caps, and the provider's prompt cache starts cold. The prompt holds no outcome, ladder step, id or time, so editing the ladder or an outcome never changes it, and a principle, note or standard that reads like an instruction is left out of it (never refused at save).

## AI levels 3 and 4: the seams and the gate dashboard

New in 0.1.13. **Nothing in this release lets the AI act.** It lays the seams that acting will need, and shows the numbers that would decide it. The AI still never writes a sanction, a strike, a mute or a notice.

- **The seam.** Only code in `packages/core/src/aiActor` may write a sanction with `source: 'ai'` (in 0.1.14 it writes none: see the next section). A lint rule limits `packages/core/src/ai` to its own files and ten read-only modules, and forbids the store's writers there. The source `ai` is refused by `cw.decide` and `cw.sanctions.apply`, and by `applySanction`, `writeSanction` and `validateSanctionInput`, unless the kit's own actor holds a private key you cannot import. A decision made through the `api`, `coop` or `auto_filter` source is filed in the casebook as `service`, not as a person's decision.
- **`cw.ai.gates()`** returns `AiGatesView`: one cell for each rule and conduct level your profile lists in `aiAutoAct`, each with every gate's number against its need (volume, breadth, agreement, overrides, recency, appeals on the rule, appeals on AI actions, and the keep gate), whether the cell is open, any cooling date, and what your ladder gives for a clean record (the reach). It is computed from the store and the clock, never from a client, and carries no id, no text and no staff ref. `actingAvailable` is false. The pure parts are exported: `evaluateCell`, `wilsonLower`, `wilsonUpper`, `checkGateConfig`, `AI_GATE_DEFAULTS`, `AI_GATE_BANDS`, `reachOf`, `AI_ACT_KINDS` and `stepWithinActCeilings`. The keep gate (G8) is a loss test: a cell loses its licence when the lower 95% bound of its "undone as not a violation" rate is above 0.05.
- **`cw.people.automation`**. A senior marks a person "do not automate" with one of five reason codes (`AUTOMATION_CODES`: `vulnerable`, `under_review`, `staff`, `sensitive_case`, `other`) and no free text. `get(subject)` answers `{ allowed, code, at }`; `set(subject, { allowed: false, code, actor })` marks and `set(subject, { allowed: true, actor })` clears. The mark is kept under the canonical person and follows a merge. Reads and drafts are still produced for a marked person. `automationAllowed(person, lookup?)` answers false for a marked person and fails closed if the lookup throws.
- **Store and migration 24 (SQLite).** Five new columns and an index on the casebook (`kit_ai_outcomes`), and one new table, `kit_ai_noauto`. It is **one-way** (a 0.1.12 or older store refuses a database at version 24): **back up the file before upgrading**. The `Store` interface gains the optional `aiGateRows`, `setNoAutomation` and `loadNoAutomation`, and `AiOutcomeInsert` gains `aiRule`, `aiSeverity`, `aiConfidence`, `decidedBy` and `source`. The in-memory store has them through `withMemoryAi(store)`. A store without them yields an empty gate view and `{ ok: false, error: 'unsupported' }` from `set`; the AI still reads. `AUDIT_ACTIONS` gains `person.automation` (a person target, no detail): a `switch` over the audit actions needs a new case.
- **Names:** `cw.ai.gates`, `AiGatesView`, `AiGateCell`, `AiReach`, `evaluateCell`, `wilsonLower`, `wilsonUpper`, `checkGateConfig`, `AI_GATE_DEFAULTS`, `AI_GATE_BANDS`, `reachOf`, `AI_ACT_KINDS`, `stepWithinActCeilings`, `cw.people.automation`, `AUTOMATION_CODES`, `AutomationCode`, `AutomationFacade`, `AutomationMark`, `NoAutomationRow` and the optional `Store` methods above.

## AI levels 3 and 4: shadow mode

New in 0.1.14. **Nothing in this release writes a sanction.** The AI still never writes a sanction, a strike, a mute, a notice or a decision. Shadow mode lets it read, decide what it would have done, ask a second reader and record "would have acted" in a table of its own, so a person can read that list before a later release lets it act.

- **Switch it on in code first.** Set `ai.maxLevel: 3` and give an `ai.act` block: `{ enabled?, confirmAdapter?, gates?, caps? }`. Every number is held to its band (`AI_GATE_BANDS`, `AI_ACT_CAPS_BANDS`) or `createChatwarden` throws, and `enabled: false` pins the acting state to `off` whatever the store holds. `maxLevel: 3` without `act` throws; `4` needs `watch: { disclosed: true }`. The hub's `ai.level` is still 0 to 2: a policy layer that says 3 or 4 is refused with "use the acting switch", and no layer can move the acting state. `cw.ai.effectiveLevel()` answers 0 to 4 for display; `cw.ai.level()` still answers 0 to 2.
- **`cw.ai.acting`**. `state()` answers `{ mode, paused, modeSince, shadowDaysDone, shadowWouldHaveActed, maxLevel }`, read from the store at every call, so a pause is seen by the very next act. `startShadow(actor, { confirm: 'ACT', reason })` needs level 2, `maxLevel` 3 or more, an adapter, `ai.act` enabled, a store with the acting methods and enabled appeals; the word is `ACT` and any other case is refused. `startActing` needs shadow to have run `ai.act.caps.shadowDays` (14 by default, 7 to 60) and the word again. `pause` takes effect before the next act; `resume` and `off` need a reason. A refusal is one of `invalid`, `unsupported`, `no_appeals`, `not_allowed`, `too_early` or `wrong_state`. An actor that starts with `ai:` is refused. Of two processes taking one step, exactly one moves the state. **In this release `on` records what the AI would have done exactly as `shadow` does.**
- **What the AI module does with a read.** After a usable read it queues a candidate for the hold (10 minutes), or records it as held back (about one case in five, chosen by a keyed hash of the report id, so it is the same in every process; the share is `ai.act.caps.holdbackShare`, 10 to 50%), or records a hard stop as refused: a person marked do-not-automate, a reporter with a bad-faith mark or a habitual false reporter, a system report, a report marked bad faith. When the hold has run it asks a second reader (`confirmAdapter`, a clean prompt: no signals, no examples, no cautions, the instruction to look for the innocent reading) and hands the actor three ids. The actor, `packages/core/src/aiActor`, loads everything from the store again, runs every check, and records one `shadow` row and one `ai.act` audit row, or refuses with a closed code. A proposal that disagrees with what it recomputes is refused, never corrected. Any error leaves the report in the human queue as at level 2.
- **`cw.ai.actions`** (read-only): `list`, `get` and `due`, returning `AiActionView` (the rule, the level, the step, the times and the person; staff only). `cw.ai.gates().instance` now shows the caps and the review debt in use; `actingAvailable` stays false.
- **Store and migration 25 (SQLite).** One column, `kit_ai_reads.purpose` (`read` for every existing row), and two tables, `kit_ai_acting` (one row) and `kit_ai_actions` (one row per report, ever), with five indexes. It is **one-way** (a 0.1.13 or older store refuses a database at version 25): **back up the file before upgrading**. The `Store` interface gains the optional `aiActingState`, `setAiActingState`, `insertAiAction`, `loadAiAction`, `transitionAiAction`, `dueAiActions`, `listAiActions`, `aiActionCounts`, `aiActedCount`, `aiActionsOnSubjects`, `aiUnreviewed` and `purgeAiActions`, and the types `AiActingRow`, `AiActionRow`, `AiActionState` and `AiActionPatch`. The in-memory store has them through `withMemoryAi(store)`. A store without them leaves acting off.
- **Retention.** `retention.aiActionsMs` (365 days by default, at least 90) and `purge()` returns `aiActions`. A reviewer's private note on a row goes with the report window and the row stays.
- **Audit.** `AUDIT_ACTIONS` gains `ai.act`, `ai.acting` and `ai.undo_all` (reserved). The `ai:` actor may record `ai.read` and `ai.act` and nothing else.
- **Prompt version 5: every AI-enabled kit reads its open reports once more.** `AI_PROMPT_VERSION` is 5 and the input hash includes the read's purpose, so every stored read is stale once after the upgrade. The sweeper brings them up to date at 5 a sweep, inside your daily call and spend caps. The case read's prompt text is unchanged; the confirming read has its own prompt (`AI_CONFIRM_PROMPT_VERSION` 1).
- **Names:** `cw.ai.acting`, `cw.ai.actions`, `cw.ai.effectiveLevel`, `AiActingFacade`, `AiActingState`, `AiActingMode`, `AiActingResult`, `AiActingError`, `AiActingRow`, `AiActionsFacade`, `AiActionView`, `AiActionRow`, `AiActionState`, `AiActionPatch`, `AiActOptions`, `AiActCaps`, `AI_ACT_CAPS_DEFAULTS`, `AI_ACT_CAPS_BANDS`, `checkActCaps`, `ACT_WORD`, `AI_SHADOW_DAYS_BAND`, `AI_SHADOW_DAYS_DEFAULT`, `retention.aiActionsMs`, `PurgeResult.aiActions`, `AiOptions.maxLevel`, `AiOptions.act`, `AiOptions.watch`, `AIReadInput.purpose`, the profile's `ai.actExcludeRules` and the optional `Store` methods above.

## Automatic settling

New in 0.4.0. Most reports end with nothing done to a player. `settle` lets the kit close or file those reports itself, so people see the ones that need them. **It never does anything to a player**: no
sanction, no note, no strike and no notice.

```ts
import type { SettleOptions } from '@chatwarden/core';

// Pass it as `createChatwarden({ settle, ... })`.
export const settle: SettleOptions = {
  record: { games: 2, windowDays: 30 }, // facts the server witnessed
  ai: true, // two AI reads that agree; needs the `ai` option
  sampleShare: 0.1,
};
```

- **Two lanes, each off until an owner turns it on** (Settings > AI in the hub, or `cw.settle.set(lane, mode, actor)`): `off`, `trial` (records what would be settled and leaves the report open) and `on`.
- **`record`** files repeats: under a reason with the activity check, the first `games` distinct games in `windowDays` are filed and the next goes to a person.
- **`ai`** closes a report when the case's read finds nothing with high confidence and a second read, asked to look for the breach, finds nothing either. It is asked only when the report holds lines by the
  reported person, and it closes only when every one of them was read. It may be turned on after a trial with 50 checked reports over 7 days and at most 5% missed.
- **A share is sampled.** `sampleShare` of what would be settled stays open for a person, and nothing about settling is shown on an open report. A *miss* is one of those on which they did something that reaches the
  player, or gave them a warning or more another way within three days. A lane whose misses are clearly above 5% stops itself (`settle.paused`).
- **Always a person:** an urgent report, one a filter filed, a claimed or escalated case, a report on hold, someone marked "do not automate", someone with an open appeal or a penalty in the last 90 days,
  and, in the `record` lane, a report with a note.
- **Nobody judged it.** A settled report is `dismissed` with `settled` set to its lane. It is not in the reporter's accuracy, it teaches the AI nothing, and `cw.settle.reopen(reportId, actor)` gives it back
  to people, who may then decide anything.
- **It waits** 10 minutes (`holdMs`), so the reporter's follow-up is in, and it fails towards people: any error leaves the report open.
- **Events:** `report.settled`, `report.reopened`, and `report.needs_person` for a feed that held its post back while `cw.settle.defers(reportId)` was true (the Discord feed does).

## Typing indicators

Do not show a "typing..." indicator for a player who cannot chat. `cw.chat.restricted(who, { roomId, seatId })` runs the
same decision as `accept` (a chat restriction, a ban, or the automatic timeout), without sending a line. It is
synchronous and has no side effects: it spends no rate budget and writes no evidence, strike, event or notice.

```ts
import type { Chatwarden, RawWho } from '@chatwarden/core';

// Call it when a client says "I am typing", after `cw.rooms.seat` for that seat. `who` is what your platform's
// `identify` returned for this connection on the server, never a key or account the client sent.
function relayTyping(cw: Chatwarden, who: RawWho, roomId: string, seatId: string, tell: () => void): void {
  const { restricted, until, kind } = cw.chat.restricted(who, { roomId, seatId });
  if (restricted) return; // drop it quietly: do not broadcast their typing
  tell();
  void until; // epoch ms when it ends (null = permanent), only for the person's own sanction
  void kind; // 'chat', 'ban' or 'auto' (the automatic timeout), only for their own sanction
}
```

With both `roomId` and `seatId` the answer equals what `accept` would say for that seat. Leave them out and an
automatic timeout that was kept only in memory (the store could not take it, or a guest with no key and no account earned
it) is looked up by person instead; a guest cannot be found that way, because one guest cannot be told from another.
The `gate` option is not consulted: a gate refusal is not a restriction.

It is safe to answer a player about themselves from their own client, because it reveals nothing about anyone else. A
player who is restricted only because they share an address with someone else's sanction gets
`{ restricted: true, until: null, kind: null }`: they cannot chat, and they are told nothing about the other person. The
address checked is the one `seat` last recorded for the person (as in `accept`), not `who.ip`, and an address alone finds
nobody. A lookup that fails reads as `restricted: false` and is logged at most once a minute (error class only, with a count of
the failures held back).

## Browser support

The package imports no `node:` module, so a bundler (esbuild, Vite, webpack) builds it for a browser with nothing external and no
polyfill. Pair it with [`@chatwarden/store-memory`](https://github.com/hainix/chatwarden/tree/main/packages/store-memory), which
is also browser-safe, and with `@chatwarden/matcher` for the live matcher. That is what the repository's CI bundles and runs,
in a context with no `process`, `Buffer` or `require`, through a full report, decision and notice flow.

The hashing of client keys and IP addresses uses `node:crypto` when the runtime offers it (looked up at run time through
`process.getBuiltinModule`, never imported) and a small pure-JS SHA-256 and HMAC-SHA256 where it does not. Both give the same
bytes, and they match the hashes of 0.1.0, so moving a store between a server and a browser build never unlinks a stored hash.
The pure-JS path is slower, which only matters for a very large number of lookups. A browser build is meant for tests, demos and
tools; the kit still decides on a server you control, because anything running on a player's machine can be changed by that
player. `cw.chat.restricted(who, { roomId, seatId })` (see "Typing indicators") is a plain synchronous call and works the same
in a browser.

## Options

`createChatwarden(options)`. Only `store`, `secret` and `platform` are required.

| Option | What it does |
| --- | --- |
| `store` | Where moderation state lives, for example `openStore(...)` from `@chatwarden/store-sqlite`. |
| `secret` | Keys the client-key and IP hashes. Keep it stable: changing it unlinks every stored hash. |
| `platform` | `identify(ctx)` returns `{ clientKey?, accountId?, ip? }` for a connection; optional `notify(subject, event)` tells you a player has notices waiting. |
| `matcher` | Your slur matcher (`LiveTerms` from `@chatwarden/matcher`). Without one, nothing is ever blocked. |
| `profanity` | A ready profanity filter. What happens to a profane line is the profile's call (`allow`, `star` or `refuse`). |
| `phrases` | Phrase books for phrase-only rooms: `{ junior: [{ id: 'gg', text: 'Good game!' }, { id: 'help', text: 'Can you help me?', group: 'Ask' }] }`. A context with `chat: { phrases: 'junior' }` makes its rooms phrase-only: `cw.chat.acceptPhrase(room, seat, 'gg')` sends one (the same pipeline as `accept` without the text steps; the line is kept as evidence as its canonical text) and typed text is refused `phrases_only`. At most 20 books of 300 phrases; ids, texts (1 to 100 characters, no control or bidi character) and groups are checked at start-up, and each phrase goes through the matcher and the profanity filter: a hit throws `PhraseBookError` naming the book and the phrase id, never the text. A context naming a book that is not declared is a `ProfileError`. |
| `sharedPacing` | `true` keeps the pacer's state (slow mode, the burst limit and repeat refusal) in the store, so several processes on one store judge one player's lines together; default `false`, the in-memory pacer exactly as before. It is a property of how the game is deployed, not a moderation setting, so it is not in the profile or the hub. The store needs `paceLoad`, `paceUpdate`, `paceDropRoom` and `paceSweep` (memory and SQLite have them); otherwise `createChatwarden` throws a plain message naming the missing one. One indexed read per line in a room where a check is on, one write per accepted line, nothing at all for a room with every check off. A store failure fails open (the line goes on) and is logged by class at most once a minute. `cw.rooms.setPace` overrides stay per process. A person first seen by another process after this one started is a person of its own here until the next start (as for every table keyed by person). |
| `appeals` | `{ landingUrl?, landingOrigins? }`: where the appeal page lives (0.2.1). `landingUrl` is its address (an `http:` or `https:` URL of at most 2000 characters, no credentials, no fragment, no query string); the kit adds `?t=<token>` to make a signed link for one sanction (`cw.appeals.link`, `appealUrl` on a sanction notice and on a door refusal). `landingOrigins` lists the origins a script may read `GET /appeal/case` from (at most 20, each exactly an origin such as `https://game.example`: no path, no trailing slash, never `*`); `cw.appeals.landingOrigins()` is the one list the HTTP layer reads. Code or environment only, never the profile. Without `landingUrl` no link is made and nothing else changes. A bad value is a `RangeError` naming the option and never echoing it. The link lives `appeals.linkTtlMs` (profile, default 30 days), never longer than the sanction stays appealable. |
| `notices` | `{ deliver?, localeOf?, deliverAutomatic? }`: tell the game what a person was told (0.2.1), so it can send it by email or any channel. `deliver(d)` is called after the commit, fenced and never awaited, once per notice: when a sanction is given (a moderator's decision, the automatic restriction) and when an appeal is decided (once, also for a reduction). `d` is a `NoticeDelivery`: `kind`, `noticeId` (the stable key for dedupe and retry), `to.accountId` (the account id the person was most recently seen with, never an address hash), `locale`, `subject`, `text`, `html` (no line the person wrote), `appealUrl` and the `sanction`. Without an account id nothing is delivered and `chatwarden.delivery_skipped_no_account` is logged at most once a minute with a count. A throw or rejection is logged by class (`chatwarden.delivery_failed`) and never fails the sanction. `localeOf({ accountId })` picks the language (`es-MX`; nothing is English). `deliverAutomatic` (0.2.3, default `true`): `false` leaves out the automatic restriction (`sanction.automated`); a moderator's sanction and every appeal outcome are still delivered. The kit has no email address and sends nothing itself. Code only. A `deliver` or `localeOf` that is not a function, or a `deliverAutomatic` that is not a boolean, is a `TypeError` at creation. |
| `profanityPackage` | `{ createProfanityFilter }` from `@chatwarden/profanity`; the kit builds the filter from the profile. Not used when `profanity` is given. |
| `clock` | `{ now() }`. Defaults to the system clock; tests pass their own. |
| `enabled` | A kill switch, read on every call. Return false to stop enforcement and report intake. |
| `gate` | `(roomId, subject) => boolean`: who may chat. False refuses the line with `'gate'`. |
| `onReport` | Told once for each stored report. It carries subject ids and the evidence: staff channels only. |
| `onAutoRestrict` | Told when a blocked line earned an automatic timeout. The same moment is also the `auto.restricted` event. |
| `retention` | How long rows are kept and how often the purge runs (every 6 hours by default), or `false` to run `purge()` yourself. Defaults: reports 90 days, strikes 30, notices 90, audit 365, signals 90 (`signalsMs`, never less than 14), appeal statements 90 (`appealStatementsMs`, may be 0), appeals 365 (`appealsMs`, never less than 90), kept blocked names 30 (`blockedNamesMs`, may be 0), game records 7 days (`gamesMs`) and 90 days once a report cites one (`citedGamesMs`), both 0 or more. Floors apply. |
| `profile` | `'relaxed'`, `'standard'` (default), `'strict'`, or your own profile from `defineProfile`. |
| `overrides` | Changes to the profile, merged onto it (`{ profanity: { mode: 'allow' } }`). A list you give replaces the preset's list. |
| `limits` | The numbers the kit enforces: line length and rate, strikes and timeouts, report limits. Each must be a whole number above 0. |
| `logger` | `{ warn(event, detail?) }`. Defaults to `console.warn`. It only ever receives an event name and an error class. |
| `rules` | The numbered Community Rules, from `defineRules`. Defaults to the preset's starter set. |
| `autoRestrictRule` | The rule number the automatic slur filter cites (default 1). Must be an active rule. |
| `ai` | `{ adapter, maxLevel?, dailyBudgetMicros?, ... }`: turns on AI reads (levels 1 and 2). Off without it. See "The AI (levels 1 and 2)" below. |
| `settle` | `{ record?, ai?, sampleShare?, holdMs? }`: lets the kit close or file reports that need nobody. Off without it, and each lane stays off until an owner turns it on. See "Automatic settling" below. |
| `signals` | `{ accountAgeDays? }`: the one hook the profile cannot hold (how old a player's account is, for the new-account guard). The kinds, guards and feeds are in `profile.signals`. Needs a store with the signal methods (SQLite; `withMemorySignals(store)` for the in-memory store). |
| `bundleSecret` | At least 32 characters: signs the evidence bundle of a held report (`cw.legal.bundle`) with an HMAC. Never logged, never echoed. Without one the bundle is produced unsigned (`hmacSha256: null`). A shorter one throws at creation. |

Bad options throw at creation (`ProfileError`, `RangeError`), before the store is touched.

## Security notes

- **What is hashed.** A client key and an IP address are hashed with HMAC-SHA256 under your `secret` (the first 128 bits, with a
  separate key space for each kind) before they are stored or compared. The raw values are never written. An account id is not
  hashed: it is stored exactly as you give it, so pass an opaque id, never an email address or a name.
- **The secret.** Keep `secret` out of your repository and your logs. Anyone who holds both the secret and the database can
  test a guessed IP address against the stored hashes. Changing it unlinks everyone's history, so rotate it on purpose, not by accident.
- **What is never logged.** The kit never logs chat text, a client key, an IP address, a hash, a subject id, a term or a reason.
  A log line carries an event name and, at most, the error class (`chatwarden.purge_failed`, `error: 'Error'`). A logger that
  throws is swallowed and never breaks chat.
- **Subject ids are staff-only.** A subject id names a person. It appears in staff reads (`cw.reports`, `cw.decide`, `cw.history`,
  `cw.on` events, `onReport`) and in `platform.notify`, where you use it only on the server to find that player's connection.
  Never send a subject id to a player, a public channel or a browser. Everything meant for a player (`cw.notices`, the code of
  conduct, a refusal) is built without one.
- **Chat text is kept in two places only.** An evidence buffer in memory (the last 100 lines or 15 minutes of each room), and the
  excerpt copied into a report or a notice when one is made. Reports and notices are deleted by retention. A player's notice
  quotes only their own lines.
- **Two more kinds of player text, both opt-in.** An appeal statement (at most 1000 characters, only when appeals are on) is kept in the appeal row and cleared 90 days after
  the decision. A blocked name (only with `names.keepBlocked`) is kept for 30 days. Neither is ever logged, sent in an event, a webhook or a Discord post, or shown to
  another player, and a statement never reaches the AI.
- **Moderators' words stay with moderators.** A decision's reason, a gap note, a reporter's note and a moderator's identity are
  never shown to a player.
- **The kit enforces nothing about who may call it.** It has no login. Put your own authentication in front of every staff read,
  which is what the `authorize` hook of `@chatwarden/http` is for.

## Links

- [Chatwarden on GitHub](https://github.com/hainix/chatwarden) and the [root README](https://github.com/hainix/chatwarden#readme)
- [`@chatwarden/http`](https://github.com/hainix/chatwarden/tree/main/packages/http): routes for moderators and players, health probes, webhooks
- [`@chatwarden/store-sqlite`](https://github.com/hainix/chatwarden/tree/main/packages/store-sqlite), [`@chatwarden/matcher`](https://github.com/hainix/chatwarden/tree/main/packages/matcher), [`@chatwarden/profanity`](https://github.com/hainix/chatwarden/tree/main/packages/profanity), [`@chatwarden/discord`](https://github.com/hainix/chatwarden/tree/main/packages/discord)
- [Report a problem](https://github.com/hainix/chatwarden/issues)
- [Licence: Apache-2.0](https://github.com/hainix/chatwarden/blob/main/LICENSE)
