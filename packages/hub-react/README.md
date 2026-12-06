# @chatwarden/hub-react

The moderator hub for Chatwarden, the open-source chat moderation kit for games: a React UI over the kit's staff HTTP API, built
as a workbench for a team of moderators. The queue of open cases is always at the left, the case or screen in the middle; a
moderator takes the next case, sees who else is on what, reads a report and decides it, sanctions
people, edits the blocked terms, closes rule gaps and reads the audit trail and the guide. It talks to the API through a small injected transport, so the
same hub runs against a real server (`fetch`) or against the real staff routes running in the page (a demo).

Status: pre-release, as-is, no support promise.

## Install

```sh
npm install @chatwarden/hub-react @chatwarden/core @chatwarden/http react react-dom
```

The server that mounts the staff routes (the Express example under "Quick start" below) also needs Express, with its types in a TypeScript project:

```sh
npm install @chatwarden/http express @types/express
```

`react` and `react-dom` (18.3 or 19) are peer dependencies, so your app has one copy of React (they are optional only if you import just
`@chatwarden/hub-react/headless`; see "Four ways to adopt"). The hub uses only APIs that exist in
18.3 (`useSyncExternalStore`, `useId`). The unit and interaction tests run on React 19; the consumer smoke test installs React 18.3, type-checks against
`@types/react` 18 and renders the hub and the headless entry on the server, but clicks and focus have not been exercised on 18. `@chatwarden/core` and
`@chatwarden/http` are peers too (`^0.2.2` for both, raised from 0.2.1 because the hub shows `PolicyState.promptExcluded`, `TeamNote`, the whole-form principles and the evidence kind from core, and the `/setup` routes and the `evidenceKind` of a decision from http, after 0.2.1 had raised them from 0.2.0 for `AppealDetail.cause` and the fixed reason; every other `@chatwarden/*` peer stays `^0.2.0`: the hub reads the appeal and name fields, the desk, privacy and room routes and `MeFeatures`): the hub imports types from both, and these values from core (constants and defaults, so the hub
and the kit cannot drift apart): `LADDER_TABLE`, `DEFAULT_DURATIONS`, `DEFAULT_AREA_RULES`, `DEFAULT_SEVERE_RULES`, `AUDIT_ACTIONS`,
`MAX_REASON_RULES`, `MAX_REPORT_REASONS`, `OTHER_REASON_ID`, `defaultReporting`, `evidenceOfRule` (the rule that suggests play or a name, so a decision never sends a chat line the server refuses), `NOTICE_EXPLANATIONS`, `defaultExplanation` and `isExplanationId` (what the player is told happened: the action editor lists the explanations and the hub sends the one its preview showed), `LEGACY_REASON_ALIASES`, `REPORTER_RANK_LAPSE_MS`, `isDefaultNoActionReason`, `BUILTIN_SIGNAL_KINDS`, `PACE_SUGGESTIONS` (the signal kinds the kit records itself, and the slow mode values the Advanced screen suggests), `APPEAL_STATEMENT_MAX` (the fixed limit on an appeal statement, which the Appeals panel states), `APPEAL_REASONS` (the three fixed reasons each appeal outcome offers, which the decision bar lists) `DEFAULT_SAFETY_GUIDANCE` (the guidance an urgent case's "What to do" panel shows when the owner wrote none), `SAFETY_GUIDANCE_MAX`, `SAFETY_CONTACT_MAX`, `SAFETY_LABEL_MAX`, `SAFETY_DETAIL_MAX`, `SAFETY_URL_MAX` and `SAFETY_RESOURCES_MAX` (the limits the Safety panel checks before it sends) `FILTER_LIMITS`, `FILTER_RULE_DEFAULTS`, `FILTER_SUGGESTIONS`, `PERSONAL_KINDS`, `RATIO_DEFAULTS`, `checkFilters`, `resolveFilters` and `ProfileError` (the chat filters' own limits, defaults, suggestions and check, so the Chat filters panel refuses what the server refuses, in the same words of the same field), `assertWithinCeilings` (the one check the AI's pre-fill is held to, from the kit itself), `looksLikeInjection` (the one screen the kit uses for text that reads like an instruction to the AI, so the principles editor can mark the field that is flagged), and `MAX_TIER_TITLE`, `MAX_TIER_DESCRIPTION`, `MAX_TIER_EXAMPLES`, `MAX_TIER_EXAMPLE`, `MAX_GUIDELINE_OUTCOME`, `MAX_AI_CONTEXT`, `TEAM_NOTES_MAX` and `TEAM_NOTE_MAX` (the limits the Moderation principles, Team notes and AI standard editors check before they send). Its own type declarations name
both packages. Node 22.13 or newer
for the tooling; the hub itself runs in a browser and imports no `node:` module.

## Quick start

On the server you already mount the kit's staff routes (see `@chatwarden/http`). In the page, create a client once and render the hub.

```ts
import { createHubClient, fetchTransport } from '@chatwarden/hub-react';

// The staff routes are mounted at /admin on this origin. Cookies go along with each call.
export const client = createHubClient(fetchTransport({ baseUrl: '/admin', credentials: 'same-origin' }));

const me = await client.me(); // who is signed in, and what their role may do
console.log(me.role, me.can['reports.read']);
```

```tsx
import '@chatwarden/hub-react/styles.css';
import { Hub } from '@chatwarden/hub-react';
import { client } from './client';

export function ModeratorPage() {
  return <Hub client={client} />;
}
```

The hub asks `GET /me` first and shows only what the signed-in role can use. A signed-out visitor (401) or a signed-in account
with no access (403) gets a plain full-page message instead.

### Run the real routes in the page

For a demo, or a tool that talks to the kit directly, `routerTransport` calls the staff routes in the same process, with no
network. The hub cannot tell the difference.

```ts
import { createChatwarden, type RawWho } from '@chatwarden/core';
import { adminRoutes, createRouter } from '@chatwarden/http/admin';
import { createHubClient, routerTransport } from '@chatwarden/hub-react';
import { createMemoryStore } from '@chatwarden/store-memory';

const cw = await createChatwarden({
  store: createMemoryStore(),
  secret: 'demo-secret-0000-not-for-production',
  platform: { identify: (ctx) => ctx as RawWho },
});
const handle = createRouter(adminRoutes(cw, { authorize: () => ({ actor: 'demo-mod', role: 'owner' }) }));

export const client = createHubClient(routerTransport(handle));
```

## Put it on your server

The hub is a page and the kit's staff API. The simplest way to run it is to **serve the built page and the staff API under one
origin**: the page's calls then go to the same host, cookies and sessions work as they do for the rest of your admin pages, and there is
no CORS to set up.

With Express, mount the staff routes with the adapter from `@chatwarden/http`, then the folder your bundler wrote for the page that renders
`<Hub>`:

```ts
import express from 'express';
import { adminRoutes } from '@chatwarden/http';
import { toExpress } from '@chatwarden/http/express';

// `cw` is your createChatwarden(...) instance; `yourModeratorLogin` is your own sign-in check (see "Signing moderators in").
const app = express();
// The kit's routes read the raw body themselves: mount them before any body parser.
app.use('/admin', toExpress(adminRoutes(cw, { authorize: yourModeratorLogin }), { fallthrough: false }));
app.use('/mod', express.static('dist/mod')); // the built page: an index.html and the script and stylesheet it loads
app.listen(3000);
```

The page itself is a few lines (Vite, webpack or any bundler; the stylesheet is imported once):

```ts
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createHubClient, fetchTransport, Hub } from '@chatwarden/hub-react';
// Import '@chatwarden/hub-react/styles.css' once at the top of your entry file (your bundler handles it).

declare const rootElement: Parameters<typeof createRoot>[0]; // document.getElementById('root') in a page

const client = createHubClient(fetchTransport({ baseUrl: '/admin' }));
createRoot(rootElement).render(createElement(Hub, { client }));
```

Any other server works the same way, because the staff API is plain HTTP (`createRouter(adminRoutes(...))` gives you a function from a
request to a response for any framework; see `@chatwarden/http`): answer `/admin/*` from the router and the built files from `/mod`.
If you have no React build at all, `@chatwarden/hub-element` serves the same hub as one script tag (way 4 below), and the `tiny-chat`
example in this repository does exactly that, behind its own sign-in.

**Another origin** needs three more things: the staff API answers CORS for the page's origin, with credentials; the transport sends
cookies (`credentials: 'include'`); and any header you rely on is allowed. Keep the staff API on the same origin where you can.

## Signing moderators in

The hub has no login screen. Who may use it is decided on the server, by the `authorize` function you give `adminRoutes`: it reads the
request and answers `{ actor, role }` for a signed-in moderator or `null` for nobody (a 401), and the kit checks the role's permissions
on every route (a 403). The hub asks `GET /me` first and shows only what that role can do. Two ways to carry the credential:

- **Cookies.** On the same origin the browser sends the page's cookies with every call (`credentials: 'same-origin'` is the default), so
  whatever signs your moderators in to the rest of your admin pages signs them in here. `authorize` reads the session from `req.headers.cookie`.
- **A header.** `fetchTransport({ baseUrl, headers })` adds the headers to every call: a CSRF token, an API key your proxy checks, or a
  bearer token. The headers are fixed when the transport is made. For a token that rotates, make the headers fresh on each call:

```ts
import { createHubClient, fetchTransport } from '@chatwarden/hub-react';
import type { Transport } from '@chatwarden/hub-react';

declare function currentToken(): string;

// A new fetchTransport per call, so the Authorization header is always the current token.
const rotating: Transport = (req) => fetchTransport({ baseUrl: '/admin', headers: { authorization: `Bearer ${currentToken()}` } })(req);

export const client = createHubClient(rotating);
```

Cookie sign-in needs the usual care for a cookie-authenticated API: set the cookie `SameSite=Strict` or `Lax` (or require a CSRF header
from the transport), and keep staff answers out of shared caches (the kit sends `cache-control: no-store`). `authorize` must not trust
the page: the hub hides what a role cannot use, but only the server refuses it.

## Content Security Policy

The hub needs no `'unsafe-inline'` and no `'unsafe-eval'`. It injects no `<style>`, sets no inline `style` attribute, uses no
`dangerouslySetInnerHTML` and loads no third-party resource. Allow:

- `script-src`: where your bundle is served from (`'self'`).
- `style-src`: where `styles.css` is served from (`'self'`, or a hash if you inline it yourself). Add the origin of `font.css` and its font
  files to `style-src` and `font-src` only if you use the optional self-hosted font.
- `connect-src`: the origin of the staff API (`'self'` when it is under the same origin, as above).

```text
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'
```

(Add `img-src 'self' data:` if your own page needs images.) `@chatwarden/hub-element` has its own notes: its CSS is inside the script and adopted as a constructable stylesheet.

## Four ways to adopt

Start with the first. Each later one is optional and builds on the one above it, so nothing you wrote for an earlier way is thrown away. The fourth is for a page with no React build at all.

### 1. Drop in `<Hub>`

The whole moderator hub, in a few lines. Simple mode by default.

```tsx
import '@chatwarden/hub-react/styles.css';
import { Hub } from '@chatwarden/hub-react';
import { client } from './client';

export const ModeratorPage = () => <Hub client={client} />;
```

The settings and admin screens (Terms, Blocked, Rule gaps, Audit, the Guide, Steps and ladder, Reporting and All actions) are loaded when a moderator
first opens them, so the hub's first load is the part everyone uses: your bundler (Vite, webpack, Rollup) writes each as its own file from the
`import()` in the package, and the skeleton shows while it comes. If the file cannot be fetched, the screen shows the hub's error block with Try again (it takes the focus and is announced, as the screen would have been; after Try again has failed twice it suggests reloading the page).
The pieces of the same names (`TermsManager`, `BlockedList`, `RuleGaps`, `AuditLog`, `Guide`, `LadderSettings`, `ReportingSettings`, `RecentActions`)
load the same way. A bundler that does not split (and `<chatwarden-hub>`, which is one file) keeps them in the one file, and server rendering
is unchanged: the first screens are not loaded on demand.

When your page knows something just changed (it filed a report through the same kit), it can have the hub read its queue now instead of at the
next poll (every 5 seconds, 30 while the tab is hidden). `<Hub onController={(controller) => { hub = controller; }} />` hands over the hub's own
controller once it exists, and again if the `client` changes; `hub.refresh()` then reads the change token at once (and the queue, if it moved). It
only reads: it sends nothing that writes, and it adds no audit entry beyond what a poll already does. It does nothing before the queue has started,
while the browser is offline, or after the hub has gone. It reads at most once a second: a call made while a read is on its way is ignored, and one
made within a second of the last is held and sent once when the second is up. Do not call it in a loop; it is for "something just changed", and the
hub polls by itself. Do not `dispose()` that controller: the hub owns it. Keep the latest controller `onController` gives you: calls made after the hub
has unmounted do nothing, and under React's StrictMode (development) you may first be given a controller that is then disposed, followed by the one
that stays. Both `onController` and `refresh` are part of the API.

### 2. Pieces in your own dashboard

Already have an ops page? Put single parts of the hub in it. `HubProvider` is the one thing every piece needs above it. The pieces need
no router, no shell and no nav, and they never navigate by themselves: you say where a case, a person or a report opens with a callback,
and a piece that is not told shows it as plain text.

```tsx
import '@chatwarden/hub-react/styles.css';
import { useState } from 'react';
import { CaseCard, CaseList, HubProvider, RecentActions } from '@chatwarden/hub-react';
import { client } from './client';

export function Moderation() {
  const [open, setOpen] = useState<string | null>(null); // the report your page is showing
  return (
    <HubProvider client={client}>
      <CaseList selected={open} onOpenCase={(_person, reportId) => setOpen(reportId)} />
      {open !== null && <CaseCard reportId={open} onOpenReport={setOpen} />}
      <RecentActions />
    </HubProvider>
  );
}
```

| Piece | What it is | Needs | Tell it where things open |
| --- | --- | --- | --- |
| `CaseList` | The queue: one row per reported person, who is on it, Take next | `reports.read` | `onOpenCase(person, reportId)`; `selected` marks the open row |
| `CaseCard` | One case as the Simple card: what they said, the suggestion, three buttons | `reports.read` (`reports.decide` to answer) | `onOpenReport(reportId)` for the next report of the same person; also `onOpenCase`, `onOpenPerson` |
| `CaseWorkbench` | One case as the Detailed workbench: tabs, transcript, decision bar, the record beside it | `reports.read` | `onOpenPerson(person)`, `onOpenReport(reportId)`, `onOpenCase` |
| `PersonRecord` | One person: in force now, timeline, Revoke, the sanction and note forms | `history.read` | `onOpenReport`, `onOpenPerson` |
| `TermsManager` | Blocked terms and exceptions, with the dry run | `terms.read` | none |
| `BlockedList` | The lines the filter refused, masked until shown | `blocked.read` | `onOpenPerson`; `onOpenTerms()` shows its two Terms buttons |
| `AuditLog` | Who did what | `audit.read` | `onOpenPerson`, `onOpenReport` |
| `RuleGaps` | Cases no rule covered | `gaps.read` | none |
| `Guide` | The guide the kit generates from your rules | `policy.read` | none |
| `RecentActions` | Everything done to anyone, a page at a time | `history.read` | `onOpenPerson` |
| `LadderSettings` | The steps and ladder, editable, with a preview of each change | `policy.read` (changing needs `policy.write`) | none |
| `ReportingSettings` | How players report, the reasons they can give and the thank-you, editable, with a picture of what players see | `policy.read` (changing needs `policy.write`) | none |

Every piece takes `className` for its root element. A role without the permission sees one plain line ("Your role can't open this.")
and nothing is asked of the server.

`HubProvider` takes exactly one of `client` or `controller`, then `mode`, `t`, `locale`, `now`, `theme` and `shortcuts` (the same as on
`<Hub>`), `className`, and `bare`. (`primary` is `<Hub>`'s alone: a piece answers keys only while focus is inside it.)

- **`client`**: the provider makes the controller (the live queue, claims, the Undo hold and the toasts) and disposes it when it unmounts. A
  new client makes a new controller.
- **`controller`**: yours, from `createHubController` (see "Headless" below). The provider uses it and never disposes it. The pieces
  take their own hold on its queue (the queue runs while any hold is unreleased), so a `controller.start()` of yours keeps it running
  after they unmount; `start()` now returns `{ ok, value | error, release }` and `release()` lets go of yours. What the controller
  starts by itself (the "Open the case" toast after a failed decision, Undo of a case you left) goes to the `host` you gave it; what a
  piece does itself (Take next, decide and next) calls the piece's callback, exactly as with a `client`. With a `client`, the toasts
  open through the pieces' callbacks too (never for a case a piece is already showing).
- **`bare`**: by default the provider draws the `.cw-hub` theme root around its children, so the pieces are styled where they sit. With
  `bare` it draws none, and you place an element with the classes `cw-hub cw-hub--embed` (and `data-cw-theme="dark"` to force a theme).
- Until `GET /me` answers, the provider shows a plain message (loading, signed out, no access, or a failed start with Try again), so a
  piece never renders for someone who is not signed in.

Pieces under one provider share one controller. That is one poll of the change token however many pieces show the queue, and one claim
and one heartbeat per case however many pieces show it. The hub holds one case at a time (the one most recently shown or entered by
focus): with cards for different people on one page, the other cards are shown unclaimed, with no heartbeat, so another moderator can
take them; reading and deciding on them still work, and a decision on a card affects only that card's case. In development the hub
warns once when two different people are shown at once. A card with neither `onOpenCase` nor `onOpenReport` has nowhere to show a next
case, so Ctrl or Cmd+Enter only decides. A page
that shows only `TermsManager` asks the server for no cases. The keys of a piece (1, 2 and Ctrl or Cmd+Enter on a `CaseCard`; 1, 2, 3 and
Ctrl or Cmd+Enter on a `CaseWorkbench`) work only while keyboard focus is inside that piece, so several can share a page.
`shortcuts={false}` turns them off.

### 3. Headless hooks, or the controller

Draw it yourself and keep the behaviour: the Undo hold, claims, heartbeat and the live queue are the hub's own. Under a `HubProvider`
(or a `<Hub>`) these hooks work with no markup. Each answers with a value for what it expects (a 409, a 404, a role without the permission,
a dropped connection), never a throw.

```tsx
import { HubProvider, useCases, useDecide } from '@chatwarden/hub-react';
import { client } from './client';

function Queue() {
  const { cases, status, takeNext } = useCases();
  const { decide } = useDecide();
  if (status !== 'ready') return <p>Loading the cases</p>;
  return (
    <>
      <ul>
        {cases.map((c) => (
          <li key={c.person}>
            {c.handleFlagged ? 'A hidden name' : (c.handle ?? 'Someone')}: {c.open} open
            <button
              type="button"
              onClick={() => decide({ reportId: c.reportIds[0] as string, person: c.person, input: { verdict: 'no_action', reason: 'Banter.', actions: [] } })}
            >
              No action
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => takeNext()}>
        Take next
      </button>
    </>
  );
}

export const Dashboard = () => (
  <HubProvider client={client} bare>
    <Queue />
  </HubProvider>
);
```

| Hook | Gives you |
| --- | --- |
| `useMe()` | `{ me, can(permission) }`: who is signed in and what the role may do |
| `useCases()` | The open cases, kept fresh: `cases`, `status`, `incoming`, `connection`, `filter`, `setFilter`, `showIncoming`, `reload`, `takeNext()` |
| `useCase(reportId, { claim })` | One case: `report`, `detail` (with the suggestion), `holder`, `decision`. It claims the case while in use unless `claim` is `false` |
| `useDecide()` | `decide(command, { hold })`, `undo`, `retry`, `dismiss`, `entry(reportId)`. An outcome is `done`, `failed`, `conflict` or `undone`, never a throw |
| `useClaim(person)` | `holder`, and `claim()`, `takeOver()`, `release()` as `{ ok, value }` or `{ ok: false, error }` |
| `usePolicy()` | The steps and ladder: `{ allowed, canEdit, data, error, loading, busy, reload, preview(layer, rule?), save(layer, reason), reset(sections, reason) }`. `data` is `{ effective, base, layer, version, canSave }`. It reads `GET /policy/profile` (audited on every call) once, and again after a save or a reset, never on a timer |
| `useTerms()`, `useBlocked({ days })`, `usePerson(ref)` | `{ allowed, data, error, loading, reload }`; nothing is asked of a role without the permission |
| `useHubController()` | The provider's controller, for the headless API next to your pieces |

Past the hooks, `@chatwarden/hub-react/headless` is the same controller with no React at all (see "Headless" below), for Vue, Svelte, Solid
or plain code. Below all of it, the HTTP routes and `createHubClient` are the contract for anyone who wants none of the UI.

`react` and `react-dom` are optional peer dependencies of this package for one reason only: the `/headless` entry needs no React. `<Hub>`,
`HubProvider`, the pieces and the hooks do need React at runtime (18.3 or 19), so a project that imports any of them installs both.

### 4. One script tag: the custom element

No React build, no framework: `@chatwarden/hub-element` is the same hub as `<chatwarden-hub>`, in one self-contained script with React inside.
It is the way for a plain HTML page, Vue, Svelte or a server-rendered admin page, and it reads the page's cookies like `<Hub>` does.

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@chatwarden/hub-element@0.3/dist/hub-element.js"></script>
<chatwarden-hub base-url="/admin"></chatwarden-hub>
```

Its attributes (`mode`, `theme`, `locale`, `game-name`, `shortcuts`, `primary`, `router`), the `client` and `t` properties, the `cw-navigate`
and `cw-decided` events and its Content Security Policy are in the [hub-element README](https://github.com/hainix/chatwarden/tree/main/packages/hub-element).
`primary` there is the same idea as `<Hub primary>`.

### The embedding API

`test/api.test.ts` locks every export name of each entry point, so any change shows up as a snapshot diff and the changeset says which way. The embedding names are:

- `HubProvider`, `useHubController`, and the types `HubProviderProps`, `HubProviderOptions` and `HubControllerSource`
- the pieces `CaseList`, `CaseCard`, `CaseWorkbench`, `PersonRecord`, `TermsManager`, `BlockedList`, `AuditLog`, `RuleGaps`, `Guide`,
  `RecentActions`, `LadderSettings` and `ReportingSettings`, their `*Props` types, `PieceProps` and `PieceLinks`
- the hooks `useMe`, `useCases`, `useCase`, `useDecide`, `useClaim`, `useTerms`, `useBlocked`, `usePerson` and `usePolicy`, and the types `HubRead`,
  `UseMe`, `UseCases`, `UseCase`, `UseCaseOptions`, `UseDecide`, `UseClaim` and `UsePolicy`
- the privacy and legal-hold wire types `PrivacyExportView`, `PrivacyStatementView`, `ErasePreviewView`, `ErasureReceiptView`, `EvidenceBundleView`, `HoldCodeView` and `HoldView`, and the client methods `HubClient.privacyFind`, `HubClient.privacyExport`, `HubClient.privacyErase`, `HubClient.privacyStatement`, `HubClient.holdReport` and `HubClient.releaseHold`
- the urgent lane and the desk (0.2.0): the types `ReportMarkResult`, `ReportComment`, `ReportEscalation`, `InsightsView`, `RoomRow` and `PersonLinksView`, the client methods `HubClient.insights`, `HubClient.rooms`, `HubClient.setRoomMode`, `HubClient.retractLine`, `HubClient.personLinks`, `HubClient.setUrgent`, `HubClient.handoff`, `HubClient.addComment`, `HubClient.removeComment`, `HubClient.escalate` and `HubClient.clearEscalation`, and the fields `ListReportsQuery.urgent`, `Changes.urgent`, `Changes.asked`, `ReportSummary.urgent`, `ReportSummary.handoffAt`, `ReportSummary.escalatedTo`, `QueueGroup.urgent`, `QueueGroup.asked`, `QueueFilter.asked`, `StaffReport.evidence`, `StaffReport.surge`, `PolicyLayer.desk`, `PolicyLayer.safety`, `PolicyLayer.rooms` and `Session.safety`
- the rooms types and client method (0.2.0): `ContextRow` and `HubClient.contexts` (`GET /policy/contexts`), the read-only list of room contexts
- the game record types and client methods (0.4.0): `GameSummaryRow`, `GameRecordView`, `GameSeatView`, `GameSeatHolderView`, `GameChatView` and `ListGamesQuery`, and `HubClient.games`, `HubClient.game`, `HubClient.gameChat` and `HubClient.personGames` (`GET /games`, `GET /games/:id`, `GET /games/:id/chat/:snap`, `GET /people/:ref/games`; they need `games.view`)
- the game screens (0.4.0): the **Game record** (`#/games/:id`: seats with how each ended, the timeline with a vote as one block, the chat the kit captured), the **Games** lookup (`#/games?room=&person=&from=&to=`, behind More in Simple and in the Detailed rail), "Recent games" on the Person page, and on a case the **Game record** link and the **Activity check** (on the Simple card a check that shows the person was playing makes the suggestion a one-tap dismissal with that reason; when the check settles to that while the card is open, the quick-act wait starts again, so a tap meant for the ladder's step cannot land on the dismissal). All need `games.view`; the Games tab, the More entry and the Person panel are drawn only where `GET /me` says `features.games` (the server holds game records, so a chat-only deployment shows none), the Person panel also needs `history.read` (a list of one person's games is a read of their history) and draws nothing for a person with no games. The screens, the Person panel and their words are lazy chunks.
- every export of `@chatwarden/hub-react/headless`: the controller, the stores and their types, the constants and the pure helpers. That
  includes `HubController.configure`, `HubController.refresh`, `LiveQueueStore.refresh`, `HubControllerOptions.host`, `HubClient.dismissOpen`, `HubClient.aiGates`, `HubClient.aiActing`, `HubClient.aiActingStep`, `HubClient.aiActions`, `HubClient.setAutomation`, `HubClient.reportBundle` (the owner's signed evidence bundle of a report, `GET /reports/:id/bundle`),
  `DecisionStore.undoLatest`, `DecisionStore.dismissOpen`, `DecisionStore.previewDismiss`, `ReporterRecord.accuracy`, the signal and pace fields `PersonHistory.signals`, `PersonHistory.automation`, `PolicyLayer.filters`, `PolicyLayer.appeals`, `PolicyLayer.names`, `PolicyLayer.pace`, `PolicyLayer.signals`, `ReportSummary.boosted` and `Suggestion.signals`, the AI methods `HubClient.readAgain`, `HubClient.aiStatus` and `HubClient.filterCheck`, `HubClient.filterStats`, `HubClient.filterTest`, `HubClient.dontTeach`, and the appeals and names fields and methods `Changes.appeals`, `PersonHistory.appeals`, `PersonHistory.renames`, `HubClient.appeals`, `HubClient.appeal`, `HubClient.decideAppeal`, `HubClient.appealStats`, `HubClient.rename` and `HubClient.listBlockedNames`, and the rename fields `DecideInput.rename`, `DecideResult.rename` and `DecisionForm.rename` (0.2.0). The names are the same declarations the main entry re-exports (`createHubClient`,
  `fetchTransport`, `HubError`, the staff types and so on), so they belong to the API there too. The kit's own types that `/headless` passes through
  (`Role`, `Me`, `StaffReport` and the other types declared in `@chatwarden/core` and `@chatwarden/http`) follow those packages.
  - functions, values and classes:
    `absoluteTime`, `actorInitial`, `actorName`, `browserPage`, `browserTimers`, `createAction`, `createCaseStore`,
    `createDecisionStore`, `createHubClient`, `createHubController`, `createLiveQueue`, `createPagedList`, `createResource`,
    `createSession`, `createStore`, `createT`, `createToastStore`, `displayName`, `emptyForm`, `en`, `fetchAll`, `fetchTransport`, `filterGroups`,
    `formatDuration`, `groupQueue`, `hasLeft`, `holderOf`, `HubError`, `isWaiting`, `liveClaim`, `nextOpenReport`, `personTag`,
    `queueStats`, `relativeTime`, `routerTransport`, `teamOf`, `toHubError`, `visibleRows`, `waitTone`
  - constants:
    `CLAIM_BEAT_MS`, `QUEUE_MAX_PAGES`, `QUEUE_PAGE`, `SESSION_REPORTERS_MAX`, `SESSION_TTL_MS`, `TAKE_COOLDOWN_MS`,
    `TOAST_ERROR_MS`, `TOAST_HELD_MAX`, `TOAST_MAX`, `TOAST_MS`, `UNDO_MS`, `VIEWING_BEAT_MS`
  - types:
    `ActionResult`, `ActionState`, `ActionStore`, `AiActingInput`, `AiActingState`, `AiActingStep`, `AiActionView`, `AiActionsPage`, `AiGateCell`, `AiGatesView`, `AiReadAgainResult`, `AiStatusView`, `AppealDecided`, `AppealDecisionInput`, `AppealDetail`, `AppealOutcome`,
    `AppealRow`, `AppealRuleStats`, `AppealStats`, `AppealStatus`, `AppealSummary`, `AutomationCode`, `AutomationInput`, `BlockedDays`, `BlockedLine`, `BlockedName`, `CaseStore`, `CaseStoreOptions`, `Changes`, `Claim`,
    `ClaimResult`, `CloseGapInput`, `CommunityApplied`, `CommunityStatus`, `CommunitySummary`, `Connection`, `ContinueOutcome`, `DecideCommand`, `DecideInput`, `DecideOptions`, `DecideResult`,
    `DecisionEntry`, `DecisionForm`, `DecisionHost`, `DecisionOutcome`, `DecisionState`, `DecisionStore`, `DecisionStoreOptions`,
    `DismissOpenInput`, `DismissOpenOutcome`, `DismissOpenRequest`, `DismissOpenResult`,
    `ExceptionInput`, `ExceptionPatch`, `ExceptionRow`, `FetchTransportOptions`, `FilterCheckView`, `FilterStatsView`, `FilterTestView`, `FlaggedReport`, `GameKind`, `Handoff`, `Hold`, `HoldInput`, `Holder`,
    `HubCatalog`, `HubClient`, `HubController`, `HubControllerOptions`, `HubControllerSettings`, `HubHost`, `HubParams`, `HubT`,
    `HubText`, `ListAppealsQuery`, `ListAuditQuery`, `ListReportsQuery`, `ListSanctionsQuery`, `LiveQueueOptions`, `LiveQueueState`, `LiveQueueStore`,
    `MeFeatures`, `NextCase`, `NextReport`, `OpenCase`, `Page`, `PageSource`, `PagedListStore`, `PagedState`, `PersonHistory`, `PolicyDocs`,
    `PolicyFormat`, `PolicySamples`, `PolicySaved`, `PolicyState`, `PromptExcluded`, `QueueFilter`, `QueueGroup`, `QueueHold`, `QueueSort`, `QueueStats`, `RankSignals`, `Reason`,
    `ReportDetail`, `ReportInput`, `ReportKind`, `ReportStatus`, `ResourceState`, `ResourceStore`, `RouterTransportOptions`, `SanctionInput`, `SanctionRow`,
    `SanctionSource`, `Session`, `SetupOption`, `SetupState`, `ShareCategory`, `ShareInput`, `ShareReason`, `ShareState`, `ShareTarget`, `SignalCountView`, `StartResult`, `Store`, `SubmitDecision`, `SuggestInput`, `TakeOutcome`, `TeamMember`, `TeamNote`, `TermDetail`, `TermInput`,
    `TermPatch`, `TermRow`, `TermsList`, `TextVerdict`, `Timers`, `ToastInput`, `ToastRecord`, `ToastStore`, `ToastStoreOptions`,
    `Toasts`, `Transport`, `TransportRequest`, `TransportResponse`, `WritableStore`
- the `<Hub>` prop `HubProps.onController`
- in the main entry, the helpers it keeps for the hub's own screens: `tabOf`, `shortcutFor`, `normalizePath`, `buildPath` and `parseRoute`, `loadAiWords` (the English of the AI's parts, see "Words and languages") and `loadPrivacyWords` (the English of the privacy and legal-hold parts, `hub.privacy.*` and `hub.legal.*`) and `loadAiRank` (the AI's queue ranking: `priorityScore`, `RANK_WEIGHTS`, `reporterSignal`, and the `priority` sort of `groupQueue`; also exported from `/headless`)

## Options

### `<Hub>` props

| Prop | Type | What it does |
| --- | --- | --- |
| `client` | `HubClient` | Required. Create it once, outside render. A new client reloads `GET /me`. |
| `t` | `HubT` | The words. Default: the English catalog in `locale`. See "Words and languages". |
| `locale` | `string` | BCP 47 tag for dates, numbers and plural rules. Default `en`. |
| `router` | `HubRouter` | Where the hub is and how it moves. Default: the URL hash (`#/reports`). See "Routing". |
| `theme` | `'light' \| 'dark' \| 'auto'` | Forces a colour scheme. `auto` (default) follows `prefers-color-scheme`. |
| `onNavigate` | `(route, path) => void` | Called when the hub first shows and each time the route changes. |
| `now` | `() => number` | The clock for "5 minutes ago". Default `Date.now`. Tests pass their own. |
| `className` | `string` | Extra class names for the root element, handy for theming. |
| `gameName` | `string` | Your game's name, shown beside the product name in the top bar. Default: none. |
| `shortcuts` | `boolean` | Set `false` to turn every keyboard shortcut off (J, K, the arrow keys, N, 1, 2, 3, U, ?, Ctrl or Cmd+K, Ctrl or Cmd+Enter, Escape), for a page that has its own. Default `true`. |
| `primary` | `boolean` | Which hub answers keys when nothing on the page has focus, as after load. The only hub with shortcuts on always does; with several, only the one marked `primary`; with none marked, none. A hub always answers keys pressed while focus is inside it. Default `false`. |
| `onController` | `(controller) => void` | Called with the hub's controller once it exists, and again if the `client` changes. Keep it and call `controller.refresh()` to have the hub read its queue now. Do not `dispose()` it. |
| `mode` | `'simple' \| 'detailed'` | Fixes the view and hides the Simple/Detailed switch. Left out, each moderator's last choice is kept in their browser (`localStorage`, key `chatwarden.hub.mode`), and a browser that cannot keep it gets `simple`. |

### Simple mode

Simple is the default view: one card per case, for a team of one or two. The card holds the person's name, what they were reported
for and by whom, what they said (only their own lines, the reported one marked, with "Show the whole chat" for the rest; blocked words
stay hidden until shown), their record in one line, and the ladder's suggestion as a referee card with three buttons: the suggested step
("Restrict chat, 24 hours"), "No action needed", and "Something else…", which opens the full decision bar in place. One click sends
Fair, the suggested rule, the rule's title as the reason and the person's own lines (up to five) as what the player is shown. "No action
needed" sends Not a problem and **no reason at all**: the moderator types nothing, and the kit stores its standard reason (core's
`NO_ACTION_DEFAULT_REASON`, "No action needed"), which the hub shows in the moderator's language as "No reason given". Both go through the
same five-second Undo as Detailed, the same claims and the same send, and **both go on to the next case at once** (the same person's next
report, else Take next, else the team view); Undo still takes the decision back after the move. The keys are `1`, `2` and Ctrl or Cmd+Enter
(the suggested step, then the next case), `3` for the light tap below, and `U` to undo. When no rule covers the report, or the role
cannot apply the step, the card says so and offers "Something else…" instead.

**The light tap.** When the suggestion is harsher than a warning, the card also offers "Send a warning" (key `3`): the same one click, the same
Undo, a warning under the same rule with the rule's title as the reason. Key `3` does nothing while "Something else…" is open, while a decision is
waiting, or while you are typing.

What Simple hides stays one click away in Detailed: claims are still taken and released quietly, and only a case someone else holds shows
it ("maya is on it", read-only, with Take over for a role holding `claims.override`). A reporter's record shows only as a warning when they
have three or more reports and fewer than a third were upheld. The menu is Cases, Words, Blocked and More (Recent actions, Audit, Rule gaps, Guide and Steps and
ladder, each by permission); the command bar and every route still work. The switch in the top bar keeps the open case, and a decision waiting
for its Undo survives it.

### Screens

| Route | Screen | Needs |
| --- | --- | --- |
| `#/` | Overview, the team view: people waiting, open reports, the longest wait, unclaimed cases, who is on and what each is holding, recent actions | any signed-in role (panels follow `reports.read` and `history.read`) |
| `#/reports`, `#/reports?status=actioned` | Reports: every report, grouped by reported person, filtered by status (the queue pane beside it is always the open cases) | `reports.read` |
| `#/reports/:id` | The case: header and claim, Evidence (the transcript), Reports and History tabs, the decision bar docked under them, and beside it the person's record, blocked attempts and who reported | `reports.read`; deciding needs `reports.decide`, actions need `sanctions.apply` |
| `#/people/:ref` | The person page, in the middle pane (the queue stays at the left): what is in force now (each with a Revoke that asks for a reason), the timeline of reports about them and every sanction (kind, rule, time left, ref code, who, where it came from, revoked), how the reports they filed have gone, and buttons to Sanction them or add a note. A sanction is a kind, a length, a rule (or "No rule covers this" with a note for the rules review), a reason and "also block their IP address for up to 24 hours"; a permanent ban needs `sanctions.apply.ban_permanent`. Nothing is sent to the player from here. Opening it writes one `history.view`; a write reads the history once more | `history.read`; Sanction and Add a note need `sanctions.apply`, Revoke needs `sanctions.revoke` |
| `#/appeals`, `#/appeals/:id` | Appeals (0.1.9, only with appeals on and `appeals.read`): the queue pane swaps to the open appeals behind a **Reports \| Appeals (N)** switch beside the filters (in Simple, one quiet line on the Cases page, "1 appeal waiting", opens the same view), and a row opens the appeal card in the middle pane: the sanction's referee card, the rule, when it was given and (Detailed) who gave it, the player's statement as plain text in a block of its own (hidden until shown when it trips the term filter), the lines the player was shown, a link to their record and to the original report (Detailed; one line of their record in Simple), and a choice with one required private reason (0.2.0; 0.1.9 had three immediate buttons; 0.2.1 adds, once an outcome is chosen, a radio group of the three fixed reasons the person is shown, the first already chosen, and in Detailed a closed **What caused this** disclosure: the term of an automatic restriction hidden until **Show** and read only with `terms.read`, the filter, the report or the other source, each with its link): **Keep the decision**, **Make it lighter** (kinds below the original, then the profile's lengths below the original's; unavailable for a warning; a custom length is never offered, even when the profile allows one: do that by hand from the Person page) and **Remove it** are a radio group, and nothing is sent until **Send decision**. "What the player sees" sits above that button and follows the choice and the lighter picker: the "kept" notice with the original reference, or the replacement sanction's notice and then the "changed" notice (with the new end and the old, or "already run its course"), or the "removed" notice; the statement the player wrote and the private reason are never in it. A refusal (`same_decider`, `already_decided`, `gone`, a length the profile does not offer) comes back in words with everything typed kept. There is no claim and no Undo hold; deciding returns to the Appeals list. The Person page timeline shows "Appeal: reduced" style entries. | `appeals.read`; deciding needs `appeals.decide` (a senior by default) |
| `#/actions` | All actions: everyone's sanctions, newest first, 25 at a time, with an "Automatic only" filter (the kit's `auto_filter` source). The Overview's Recent actions links here with "See all" | `history.read` |
| `#/terms` | Terms and exceptions by language (named by `Intl.DisplayNames`, the code where it has no name): word, note, last changed by and when, blocks in the last 30 days (0.2.1: a term whose restrictions were overturned on appeal at least twice in 90 days carries one quiet line, "Overturned on appeal 3 times in 90 days", with a Review button that takes the focus to the row's Edit action; nothing is reordered or edited by it), and an Active switch. The words are hidden until "Show words" is on. Add or edit a term (a dry run first: `POST /terms/check`), add or edit an exception, and "Test a message" | `terms.read`; Add, Edit and the switches need `terms.write` |
| `#/blocked` | The lines the term filter refused, over 24 hours, 7 or 30 days: time, the person (their handle when a report named them, and the short tag), room, the term and the blocked text, both hidden until shown (per line, with Show beside the text, or "Show blocked words"). "Add exception" opens the exception form on Terms, filled in; "View term" opens Terms at that term. With `names.keepBlocked` on, a **Names** choice joins the filter row (`GET /blocked?source=name`): the blocked names kept as evidence, each hidden until shown, with when, who, why (not allowed, or swearing) and the word it hit. Opening it, and each change of window, writes one `blocked.view`; showing a word reads nothing | `blocked.read`; the term needs `terms.read`; Add exception needs `terms.write` |
| `#/gaps` | Rule gaps: open gaps with their note and ref code, closed ones below. An owner closes one as "Made it rule N" (the rules in force) or "Not a rule" | `gaps.read`; closing needs `gaps.close` |
| `#/audit` | The audit trail, newest first, 50 at a time: time, staff member, role, action and target, filtered by staff member and action | `audit.read` (a senior and up) |
| `#/settings/ladder` | Steps and ladder (under Settings in Detailed, and More in Simple): the lengths moderators can pick, the ladder grid (six steps by a lighter and a harsher column, each a kind and a length), the first offence per conduct level, the repeat rule, the area and severe rules, and the outcome text of the written guidelines. The owner edits a local draft and sees a preview (400 ms after the last edit) of what it would suggest for sample records. Saving asks for a reason; a 409 reads "Someone else changed these settings" with Reload; a 400 puts keyboard focus on the field the kit named. Each section has a Reset, and so has the whole screen, both with an in-page confirm that asks why. Leaving with unsaved edits asks in the page (links, the command bar and buttons) and closing the tab asks the browser to confirm; the browser's Back button and an address typed by hand are not guarded. A role that cannot write (or a store that cannot save settings) sees it read-only with one sentence saying why; `usePolicy().save` and `reset` refuse with `not_allowed` for a role that cannot write, and a reset of several sections that fails part way answers `partial: true` (what did go through is already applied) | `policy.read`; changing needs `policy.write` |
| `#/settings/reporting` | Reporting (beside Steps and ladder): how players report (one tap, pick a reason first, or reason required, each with a plain line), the reasons (add, rename, hint, group, move up and down with buttons, switch on and off, map to Community Rules with a rule multi-picker, ask for a note; "Something else" can be renamed and mapped but never removed or switched off), the thank-you, and a "What players see" picture drawn from the draft. It saves, conflicts, refuses, resets (Reset reporting) and guards leaving exactly as Steps and ladder does; each screen's save keeps what the other saved, and "Reset steps and ladder" leaves reporting alone (it names only its own sections). The reason a reporter gives is only a hint: Detailed shows "Reported as X" or "No reason given" as the chip beside the case name and beside each report, and the queue (and Take next) can be filtered by it; the Simple card asks "Which rule does this break?" when no rule is clear (no reason, "Something else", a reason with no single rule) and suggests once one is picked, and preselects the rule when the reason maps to exactly one. A reporter's page says "Their reasons matched the decision 3 of 4 times" once three reports are decided. A reason's id is what a report stores, and a new reason's id comes from its name: reusing a removed reason's id relabels its old reports (removing "Spam" and adding "Spam" again gives the id `spam` again, so reports filed under the old one read as the new one), so rename a reason rather than remove and re-add it when the meaning is the same | `policy.read`; changing needs `policy.write` |
| `#/settings/community` | Community list (only when the server wired `community`): the version in use, what is waiting, per-language counts, Check now, Apply (an owner) and Find a word. |
| `#/settings/advanced` | Advanced (last in the settings list; not in Simple's menu): power settings, each panel off until the owner turns it on and a lazy chunk of its own. **Slow mode and flooding**: slow mode, "N messages in W seconds" and repeats, in seconds, with a "Use suggested values" button that only fills the draft (never saved, never a default), a hint when a burst is looser than the built-in 3 per 5 seconds, and a line saying the settings apply per process and to every room unless the game overrides a room. **Signals**: the kinds your game declared (read only, with weight and "counts against" or "counts for" in words), and four small forms, each off until switched on: show on a person's record, put these people sooner in the queue (kinds that count against a person only), add to the suggested step (rules: kinds, players, days, add a note or suggest one step higher), and give the AI read as background (only when the AI is available); windows are 1 to 90 days. A saved feed the kit had to drop (the game stopped declaring its kind) is listed in words with why, and a save removes it. **Appeals**: the switch, how many a player may file a week (1 to 20), "Allow the moderator who made the decision to decide it" (off), how long an appeal link works (days), the support contact shown on the appeal page, "We email the person when it is decided" (the game's own hook sends it; the kit never does; the landing address and the game's own words are set in code, not here), the statement limit (read only) and, behind a **Mistakes by rule** disclosure, the per-rule table from `GET /appeals/stats` (sanctions, appealed, removed on appeal, "made lighter on appeal" beside it and never in the rate, and the band in words: usually fine, often reversed, frequently reversed, not enough decisions yet; no colour and no number outside the table). **Names**: four switches with one sentence each (check swearing in names, keep blocked names as evidence for 30 days unless the server sets another time, let moderators ask a player for a new name, hide flagged names until shown). **Chat filters** (0.2.0): four cards, each a switch that is off: Links (allowed and denied domains as chips, `=name` for one host only, what to do with a link on neither, the invite and shortener lists, and a new-account rule that carries a hint when the kit cannot read an account's age), Personal info (phone numbers, emails, card numbers, "add me on" lines and a street address that can only count or go to the queue), Shouting and repeats (capitals, repeated characters, emoji, mentions) and Phrases (up to 20 rules, patterns one to a line). Each card has the action in words (Only count, Send to the queue, Hide the part, Don't send the line) with one sentence for what it means, and a Community Rule. Each field is checked as the server checks it, and a problem is named in words ("Denied domains, entry 2"; a shared host reads "list the exact name with ="). Under the cards: **Test a message** (the unsaved form against one line, matched parts marked), **Check my changes** (the form over recent lines, with a confirm when refusing or hiding touches over 5 percent) and **What the filters did** (a collapsed table of counts as numbers, "Not filed (daily limit)" for a flag the cap stopped, and, from 0.2.1, a line "Overturned on appeal (90 days): N" in the row of a rule whose reports were overturned; the two tools and the table need `filters.read`). "Use suggested values" only fills the draft. A report a filter filed shows one neutral chip "Filter: Links" (or the phrase rule's name) in the queue and on the case, in place of a reporter, and `reporterPerson` is null for it. All five panels use the same save, conflict, refusal and reset machinery as the other settings; the owner edits, others read. **Privacy requests** (0.2.0, the owner's panel, a lazy chunk of its own): a find box that takes the account id your game gave you and opens that person's page (an unknown id says so and creates nothing), and a table of what the kit keeps, by category, with the retention in days (`GET /privacy/statement`). On the Person page the owner also gets one quiet "Data requests" button with "Export data..." (one click saves the JSON; the server audits first) and "Erase data..." (a dialog that counts in words first, preselects "Keep what is needed to enforce a ban or hold a report", shows a stronger warning for "Keep only held reports", needs the word ERASE and ends with a downloadable receipt). On the case, a held report shows a quiet "Held for legal reasons" line, and `...` offers "Hold for legal..." (`legal.hold`, a closed list of reasons and no free text) and, for the owner, "Release hold...". All of it says it is not legal advice. | `policy.read`; changing needs `policy.write` |
| `#/guide` | The Community Rules and the escalation ladder (the profile's own, else the kit's `LADDER_TABLE`) from the policy data, then the generated moderator guide (`GET /policy?format=markdown`) through a safe renderer | `policy.read` |

The tabs a role cannot use are not shown: Audit appears for a senior and above, and every tab follows the permission table the
server reports in `GET /me` (so a `permissions` override on the server is respected).

**What a granted appeal shows the hub (0.2.1).** The hub reads four additions of the staff API, all optional, so an older server renders exactly as before. The decision bar sends `reasonCode` (one of the three fixed reasons the player is shown, the first chosen; an `invalid_reason` refusal is read out in words). The appeal card's **What caused this** disclosure reads `cause`. `GET /terms` carries `reviewFlags` (the Terms screen's quiet flag and Review button) and `GET /filters/stats` carries `overturned` (the count under a rule, over a fixed 90 days). A person's reporter record carries `overturned` when it is above zero. The hub never changes a term by itself: the flag is a line, and Review moves the focus to the row's own Edit action, where the word is dry-run before it is saved.

**Hidden names (0.1.9).** A player's handle the word list flags is hidden the way a blocked chat line is, while `names.maskInHub` is on (the default):
the server marks it (`handleFlagged`, `targetHandleFlagged` and so on, `true` or absent), and the hub draws "Blocked words, hidden" in its place. Where a
moderator is reading a case (a transcript line, the people list, the case and person titles, an appeal) the label has a **Show** beside it, one place at a
time, or the case's own "Show blocked words" for all of them; a new case starts hidden. Lists, toasts, the command bar and every label show the hidden label
and no control: the name is a click away in the case. An older server flags nothing, so names read as before. `displayName(t, { handle, flagged, revealed })`
is the one helper that turns a handle into text; if you draw handles yourself (`useCases`, the headless controller), use it or check `handleFlagged`.

**Asking for a new name (0.1.9).** With `names.renames` on (and the store able to release a rename), the Sanction form on a person's page gains a last
choice, "Ask for a new name (no sanction)": it hides the length and the IP, keeps the rule (a numbered rule is required: a rename always cites one, and "No rule covers this" is not offered) and the reason, and calls
`POST /people/:ref/rename` with the same claim rules and take-over as a sanction. The person's timeline then reads "Asked to choose a new name", with
"Waiting for a new name" until they have. The choice shows on the Person page in Simple too, because that page is the same in both modes; Simple's menu and its Cases list are unchanged. With renames off the form is what it was.

### The workbench

Three panes from 1200px wide: the queue (left), the case or screen (middle), and, beside an open case, the person's record, what they tried to say that was
blocked and how the people who reported have fared. Two panes from 820px (the panel moves under the case); narrower, everything stacks and the page
scrolls as one, with no horizontal scroll down to 360px. A slim rail of sections sits at the far left, and a top bar holds the
product, your game's name, whether the queue is live, the command bar and who is on. The hub fills `--cw-hub-height` (the viewport
by default; set it to fit under your own header). Everything async is quiet: skeletons while loading (no spinners), a toast for news,
a banner when the connection is lost.

**Claims are soft locks.** Opening a case claims it if nobody holds it (`POST /cases/:ref/claim`), and while it stays open and the
tab is visible the hub renews the claim every 60 seconds and a "viewing" hint every 20. The server releases a claim after 10 minutes
without a renewal. A case someone else holds opens to read, with a notice; the server refuses a decision on it unless a senior
takes it over: the decision bar is read-only and names the holder, with "Take over" for a role holding `claims.override`. A decision sent anyway
(someone took the case after you opened it) is refused (409 `claimed`); the bar turns read-only and keeps what you entered. Each queue row shows who handles it (you in blue, others by name, or Unclaimed) and who is viewing; your own row has
a Release button (the toast offers Undo). "Take next case" (N) claims the oldest unclaimed case that matches the "Reported as" filter (the kit gets the same reason, or `none`) and
opens it. Leaving a case (another case, another screen, closing the hub) releases your claim (`POST /cases/:ref/release`) unless a decision
on it is waiting: sending that releases it. A tab that is killed cannot be sure to send a release, so then the claim lapses on its own after 10 minutes.

**The queue stays still.** The queue is read once, then the hub asks `GET /changes` every 5 seconds while the tab is visible and every
30 while it is hidden, never while the browser is offline, and reads the queue again only when the token changed. New cases wait behind
an "N new cases" pill; a claim arrives in place; a case that closes while the pointer or keyboard focus is in the list (or while it is
the open case) stays in its place, marked "No longer open", until you move away. After two failed polls in a row a banner says the
connection is lost (and polling slows to every 15 seconds); a toast says "Back online." when it recovers. A 401 or 403 is not a lost connection: the
hub stops asking, says "You are signed out" (or "Your role cannot do this") in the banner, and offers Try again. A 429 waits its
`retry-after`. A minute tick (while visible) redraws waits, the 24-hour overdue flip and lapsed claims, which move no token. Viewing and claim lapses
move no change token, so a row's viewers refresh whenever the queue does and your own open case's viewers refresh every 20 seconds.

**Keyboard.** Shortcuts never fire while you are typing in a field, a select or an editable region, or with Ctrl, Cmd or Alt held
(except Ctrl or Cmd+K), and `shortcuts={false}` turns them all off. The hub listens on its own root element, not on the page: it
answers a key pressed while keyboard focus is inside it (a click on its empty space puts focus on the root, so that counts). Two hubs on
one page each answer only their own keys, a key pressed in your own controls is never taken, and the same holds in a shadow root.
With nothing focused (a page that has just loaded), the page's hub answers: the only hub with shortcuts on, or, among several, the one
with `primary`; among several and none marked, none does. Escape is only ever the hub's own, when focus is inside it.

| Key | What it does |
| --- | --- |
| `J` / Down arrow | Move to the next case in the queue. With Quick keys on it also opens that case a moment later (200 ms, so a held key opens only the last one it stops on); with them off it moves focus and Enter opens. |
| `K` / Up arrow | The same, to the previous case. |
| `N` | Take the next case. A held key takes one. |
| `1` | The suggested step, then the next case. In Detailed with Quick keys off it selects the "Fair" verdict instead. |
| `2` | "Nothing wrong here", then the next case. In Detailed with Quick keys off it selects "Not a problem" (Ctrl or Cmd+Enter then dismisses with no reason typed). |
| `3` | A warning, then the next case (offered only when the ladder suggests more than a warning). In Detailed with Quick keys off it selects "Bad faith", which needs written evidence and never acts at once. |
| `Ctrl+Enter` (`⌘Enter`) | The suggested step, then the next case. Works while typing in the reason box; in Detailed it decides the form as you filled it in. |
| `U` | Undo the newest waiting decision and show its case. |
| `Ctrl+K` (`⌘K` on a Mac) | Open the command bar: jump to a person or report in the queue, a term, a screen, or run Take next. |
| `?` | List the shortcuts. |
| `Esc` | Close the window that is open; otherwise go back to the queue. |

The arrow keys move cases only while focus is on a queue row or on the case's title (where the hub puts focus on arrival), and never inside
the transcript, a field, a menu or a window; anywhere else they scroll the page as usual. `J` and `K` work wherever the other keys do.

**Quick keys.** A per-moderator switch in the `?` sheet (`role="switch"`, kept in the browser under `chatwarden.hub.quickKeys`, like the
mode). With it on, `1`, `2` and `3` act at once and `J`, `K` and the arrow keys open the case they move to. It is **on in Simple and off in
Detailed**, because Detailed's `1`, `2` and `3` have always selected a verdict, and the hub does not change that by surprise. In Detailed
the "Nothing wrong here" button and Ctrl or Cmd+Enter work either way. A `CaseCard` piece, which has no mode above it, keeps its digits
on by default.

**Guards on the act keys.** An act key (`1`, `2`, `3`, Ctrl or Cmd+Enter) and every quick button act only when it is safe to:
- A held key is one action (`e.repeat` is ignored), and a case accepts an act key only 300 ms (`QUICK_ACT_COOLDOWN_MS`) after it appeared,
  so the second tap of a double tap, meant for the case just closed, cannot act on the next one. That wait runs on the browser's
  monotonic clock, `performance.now()`, not on the hub's `now`: a frozen `now` (a test, a replay) does not lock the keys out, and a
  `now` that jumps forward does not skip the wait.
- Keys pressed while a case is loading, while the next case is being taken, or while a window is opening or open (the command bar, the
  shortcut sheet, the bulk confirm) are dropped without a message: nothing happens and nothing is said. This is on purpose, so a late key
  cannot land on a case nobody read. The buttons show the wait with `aria-disabled` and are not dimmed for it.
- Not while typing (except Ctrl or Cmd+Enter, and a digit on the rule select, which a digit cannot type into), not with Ctrl, Cmd or Alt
  held, not on a case someone else holds, a closed case, or for a role without `reports.decide`, and not while a decision for the same
  report is already waiting.
- `U` undoes the newest waiting decision first, then, pressed again, the one before it. Older held decisions are never undone out of
  order.

Every key has a button. Screen readers' browse mode swallows single keys, so the keys are an accelerator only, and `shortcuts={false}`
turns them all off.

**Toasts and Undo.** Toasts pause while the pointer or focus is on them. `useToasts()` (exported) gives `push`, `dismiss` and `hold`:
`hold({ text, run, onUndo })` waits 5 seconds with an Undo button and a progress bar, then runs `run` once; Undo cancels it, and it
runs at once if the toast is dismissed early or the page is closing (`pagehide`, the tab becoming hidden, or the hub unmounting). Releasing a claim uses
`push` with an action; decisions use `hold`.

Quick actions stack decisions faster than five seconds each. The newest held decision shows in full with its Undo (the button names `U`
as its shortcut), and the ones before it collapse into one line, "N earlier decisions waiting." Their timers keep running and each comes
back into view as the ones after it end or are undone. A screen reader hears that line once, when the count rises, not every time a
timer ends. At most `TOAST_HELD_MAX` (10) decisions wait at once; the oldest is sent early beyond that.

**Limits.** "On now" lists the people who hold or are viewing a case, and you: the kit has no presence route, so someone signed in and idle is
not shown. Recent actions is read again whenever the queue is read because the change token moved.

**What the player sees (0.2.0).** Every action that sends or withholds a notice shows one quiet panel, "What the player sees", as the last thing above its button: the notice as the
player will read it (built from the same words as `@chatwarden/player-react`, through `@chatwarden/core/notice-copy`), or one plain line saying none is sent, who else is told, and
what else changes for them. It follows the form as it changes, reads the clock each minute, makes no request, and is English whatever the hub's language (its caption says so). Nothing
in it takes focus (the buttons are drawn as words), and no reason, gap note, reference or other moderator-only field is ever an input. On the Person page it sits above Apply for a sanction, a
note and a rename (a direct sanction sends no notice, so it says so and shows the line the chat box will show) and above Confirm revoke (what lifts for the player). It is a lazy chunk, so the
first load does not carry it. If a game words its notices differently, the player sees the game's words, not these.

**Asking for a new name in a decision (0.2.0).** With renames on, the decision bar has one quiet row after the actions, "Ask for a new name": shown at once on a report whose reason is
`name`, and behind the action editor ("Change") for any other reason; unticked to start, only with the verdict "Fair" and only for the reported person, with one rule to cite (a numbered
rule: it starts on the first action's rule, else the report's, and "No rule covers this" is not offered). Choosing "Not a problem" or "Bad faith" takes it off and says so. Ticked, the
decision is sent with `rename: { rule }` after the usual five-second hold; the server writes the decision first and then asks, in the same request, and the result block says which: asked,
"They have already been asked to choose a new name", or "Decision recorded, but asking for a new name did not go through" with a way to their page (the decision stands). With renames off, a
`name` report shows one plain line where the row would be: the setting is off (a link to Settings, Advanced, Names for the owner, the words for everyone else), or this setup's store cannot
release a rename (words only). The headless controller carries the same: `DecisionForm.rename`, `DecideInput.rename`, and `rename?: 'asked' | 'already' | 'failed'` on a finished
decision (`DecisionState.done`, `DecisionOutcome.done`). Simple's card shows "What the player sees" for the primary one-tap step in place of its old one-sentence preview, and each other
one-tap button describes itself in one line.

### The case and the decision

**The case pane.** A header (the reported person, their short tag, the categories, who is viewing), a claim banner (you, someone else, or
nobody), and tabs. Evidence opens first: the reporter's note and the transcript. The reported line has a red rail, the reported person's
own lines a neutral tint, and **blocked words are hidden until shown**: a bar stands in for the line (and a screen reader hears "Blocked
words, hidden", never the words), with a Show button per line and a "Show blocked words" switch for the case. "Only <name>" filters the
transcript to one person. A box in the margin of the reported person's lines picks which of them the player is shown (up to five). The
AI read has a slot above the transcript (`AiReadSlot`); it renders nothing until a read exists, and none is built yet. Reports lists
every report in the case; History lists the person's record, newest first.

**The context pane** (beside the case): the person's last 90 days with a referee card for each action (yellow warning, half yellow and
half red restriction, red ban, dashed note), the lines they tried to send in the last 7 days that were blocked (hidden until shown; needs
`blocked.read`), how the people who reported have fared (reports filed, how many were upheld, bad faith, suspension; at most five are read)
and who is in the case.

**The decision bar** is docked under the evidence and opens **pre-filled**: the ladder's suggestion as the reported person's action, the
report's Community Rule, and their own lines chosen (never a verdict: that is yours). Keys: `1` Fair, `2` Not a problem, `3` Bad faith
(these select a verdict, and with **Quick keys** on they act at once, see Keyboard); Ctrl or Cmd with Enter decides and takes the next case. A saved reason (`GET /reasons`) is one chip. "Change" opens the full action editor
(the conduct level, every field, more actions, up to 20), and the menu is built from your profile's own ladder (`GET /policy`
`profile`), with the suggestion always on it; a length the form cannot send is said so, not hidden. It refuses what the server would
refuse before sending: no action on the reported person unless the report is fair, bad-faith evidence of 1 to 500 characters, a gap note
for an uncovered rule, at most five lines that are the person's own, one action of a kind per person. Only a permanent **ban** needs
`sanctions.apply.ban_permanent`, as on the server. The role's `can` map decides what is offered, never the role name. Without
`policy.read`, or when the rules cannot be loaded, the bar still decides: verdict, reason and no actions.

**"Nothing wrong here".** The bar's row of buttons has one more, in every mode: "Nothing wrong here" closes the report with no action and no
typed reason, then goes on to the next case. Nobody is told and nobody is marked. It is for the most common case of all, a report that
should not have been made. A "Not a problem" decision with no actions needs no reason in the bar either (the reason box says "Optional for
'Not a problem'"); every other verdict, and any decision that acts on someone, still needs a real one. The server is `@chatwarden/http`
0.1.5 or later (an older one answers 400 to a dismissal with no reason).

**Closing more reports at once.** Under the decision bar (in Simple, inside "Something else…") a closed disclosure, "Close more reports at once",
offers two sweeps: all open reports about this person, and all open reports from this reporter. It is shown only to a role holding both
`reports.decide` and `reports.decide.bulk` (moderator by default), and a server that does not list `reports.decide.bulk` in `can` hides it.
Choosing one opens a window that counts the open reports live (a dry run: it writes nothing), says how many another moderator holds (they
stay open), and asks "Dismiss N reports". Confirming holds the request for the same five-second Undo as a decision, then sends one
`POST /reports/dismiss-open`. At most 200 reports are closed a call (`more` offers "Dismiss more"). A sweep closes each report as
"Nothing wrong here" and **never marks bad faith**: nobody is told, nobody is marked, and every report keeps its own audit row beside one
summary row. A person's case held by someone else is never read as "nothing to do": the window names the holder, and a role holding
`claims.override` can take over and dismiss. After the send there is no undo: the kit has no reopen.

**The reporter's record.** The case shows how the reporter's recent reports turned out: "{name}: most of their recent reports were
dismissed (X of Y in the last 30 days)." appears once at least five of their reports were decided and 60% or more were dismissed, and
when 80% or more were, a second line says "Their reports are listed lower in the queue. None is hidden." In the queue such a reporter's
rows sort after the rest (`data-ranked="low"`, one screen-reader-only phrase, no badge and no colour) unless the report is older than 24
hours or the person has more than 200 open reports. It is a hint for ordering, never a reason to ignore a report; nothing is hidden and
nobody is suspended by it. The figure comes from the staff route and shows only to a role with `history.read`, only for a reporter on the
case, and never on a player screen (there is no per-person list, by design).

**Held for five seconds.** Pressing Decide does not send. The decision waits for `UNDO_MS` (5 s) with an Undo toast, the case leaves the
queue at once, and the bar shows "Decision queued". Undo cancels with nothing sent and gives the form back. The decision is sent at once
if the page hides, the tab is hidden or the hub unmounts, and it always goes with `keepalive` (`fetchTransport` sets it on `fetch`; do the
same in your own transport). If the send fails, the case comes back with the error and what you entered (when you have moved on to
another case, a toast says so, with a button that opens it). "Decide and take next" queues the decision, takes the next case
(`POST /cases/next`) and opens it; with none left it opens the team view. A decision does not read the report, the person or the rules
again.

There is no idempotency key to send: the server recognises a repeated decision by its content and answers `replay: true`, which the
bar shows as a success. A `409 already_decided` reloads the report and says someone else decided it. A network failure keeps everything
typed and offers "Try again", which sends the same body at once. A 400 names no field on the server, so the message is one sentence per
code (`invalid_request`, `invalid_sanction`, `invalid_excerpt`); the form's own checks, which hold the server's rules, give field-level
messages first. Results are announced in a polite live region.

**What a case costs in audited reads.** Opening a case writes `report.view` once for that report, `history.view` for the reported person
and for each reporter shown (a reporter's record is kept for 5 minutes, so a reporter in several cases is read once), `blocked.view`
when the role can read blocked lines (kept 5 minutes), and `policy.view` once per session (the rules are kept until the hub closes).
Deciding writes `report.decide` and nothing else about the case. The queue list is one `report.view` row with no target, as before.

**What the Overview and All actions cost in audited reads.** `GET /sanctions` writes one `history.view` row with no target each time it is read. The Overview's Recent actions is read once when the Overview opens and not again by itself: it does not follow the live queue, so a teammate's decision shows there the next time the Overview is opened, or in "See all". All actions reads when it opens, once for each page a moderator asks for with "Load more", and once more when the filter changes. Nothing reads on a timer: the only repeating call is `GET /changes`, which is not audited.

### The AI (levels 1 and 2)

When the server runs the kit's AI (`ai` option, a provider adapter in your code) the hub shows what it read and, at level 2, what it
suggests. Nothing here decides: a moderator does, and every part is lazy, so a hub with the AI off loads none of it.

- **Level 1, Read.** A neutral strip with a dashed outline (it is machine-written) sits between the case header and the transcript: an `AI`
  tag, the conduct level in words, the rule and a one-line summary, shown as plain text. The lines the AI cited carry a small tick. One
  `⋯` menu holds the model, when it read, how sure it was, the two plain notes (older rules; a line that tried to instruct the AI), Read
  again and Hide the AI on this case (kept for this browser session, per moderator). While the server says a read is expected (`aiExpected` on the case answer: the AI is on, an adapter is set up, the breaker is closed, neither daily limit is reached and the read has not ended without an answer) a skeleton holds for up to
  20 seconds and reads the case again at about 5 and 15 seconds (at most three audited reads of the case per open); then it leaves one
  quiet line, "The AI has not answered yet", with a Check again action, and never an error banner. When no read is expected (the AI off or degraded) the case looks exactly as with the AI off: no skeleton, no extra reads of the case. Read again that is not answered can be
  asked again after the wait. A case that is closed shows no strip. The queue gets one neutral chip with the level word, and orders cases by the
  `priority` sort when the server sends reads: wait, open reports, the read and the reporter's record, as a weight and never a filter. Its code
  loads on its own then, in the React hub and in the headless controller alike. While the queue is in that order the top of the list is what Take
  next takes (its button says "Take next: highest priority" and `controller.takeNext()` and `continueFrom()` claim the first case on the list as shown
  that nobody holds, passing over one that was claimed a moment before; `queue.getSnapshot().ranked` says which order it is in), and in the
  longest-wait order it is the server's oldest unclaimed case as before. For `groupQueue(items, { sort: 'priority', signals })` on your own,
  `await loadAiRank()` first (from the main entry or `/headless`; it returns `priorityScore`, `RANK_WEIGHTS`, `reporterSignal` and `conductSignal`, with `SIGNAL_BOOST`), or the sort is the longest wait.
  The queue signal feed adds one more weight: a person the server marks `boosted` (`QueueGroup.boosted`, new in 0.1.8) gets +0.5, never a filter. A host that passes its own
  `signals` to `groupQueue` must add `RankSignals.conduct` to keep that boost; the default signals include it.
- **Level 2, Recommend.** The decision bar opens pre-filled from the recommendation, labelled "Suggested by AI" (it says "Edited" once
  anything changes). `A` accepts it into the usual five-second Undo hold and goes on to the next case; `E` opens the editor. Both act where
  Quick keys act (on in Simple, off in Detailed), through the same act guard as `1`, `2` and `3`, and never while typing. In Simple mode the
  primary button reads "Accept AI suggestion" with the step in words. The hub fills the AI's step only when it is a warning, a note or a
  chat restriction of 24 hours or less, whatever the server says (`AI_MAX_PREFILL_MS` in core); a ban, an area ban or anything longer is
  left to the ladder's own "Add suggested step". Every decision tells the server which read the moderator was shown and whether it is that
  read's pre-fill as it stood (`DecideInput.ai`).
- **Settings > AI.** Off, Read or Recommend, a status line (Working, Paused, Unavailable, Not set up on this server) and one Advanced
  disclosure: reads and spend against the limits, the cache hit rate, "Learn from our decisions", agreement and one-click rates and a
  per-rule table. Saving asks for a reason, like the steps and ladder; only the owner can save. The daily spending limit and the adapter are set in
  your server code and are read-only here; the ceiling on calls a day is the owner's, set in Advanced. "Learn from our decisions" off sends no examples
  and keeps no new text, but example text already stored stays until its 180 days are up (or a senior marks the case "don't teach").

The words of these parts are not in `en` (they load with the parts); `loadAiWords()` returns them, see "Words and languages". To see the whole
flow with no key and no network, run `examples/tiny-chat` with `CW_DEMO_AI=1` (a scripted fake AI at level 2) and open `/mod`.

### Terms, Blocked, Rule gaps, Audit and the Guide

**Words stay hidden.** A blocked word is hidden until a moderator chooses to see it, on every screen that holds one. On Terms, "Show words" (off by default)
shows the words, and until then each row is named by its place ("Edit term 3", never by the word) so a screen reader hears none. On Blocked, the term and the
blocked text of a line show behind that line's Show button, or all at once with "Show blocked words". A hidden word is not in the page at all (a test checks
the markup), and showing one reads nothing again. A word that is already in a form (an edit, or a blocked line sent over to add an exception) is held in the form's state and
shown as a mask with its own Show button until that is pressed or Show words is on; saving works without showing it, and the lines a dry run finds hide behind the same Show. A note is
staff text, so it shows as written (it can mention a word; that is the owner's ruling, not an oversight).

**Adding a term.** The form asks for the word, its language and an optional note. A new or changed word is first checked with a dry run (`POST /terms/check`,
which writes nothing). If it would also block lines that are fine today, the lines are listed (twenty, then a count) and the save waits for "Save anyway", an
in-page confirm. Turning a term back on runs the same dry run, and its hits ask for the same confirm inline on that row. An exception is saved at once, since it only lets things through. A flat 400 `invalid_term` reads "The list refused this word (it may be a
duplicate, malformed, or the last active word)." The same sentence covers a switch that would turn off the last active term. A network failure keeps what you typed and offers Try again.

**Blocked to Terms.** "Add exception" and "View term" go to Terms through the hub's session, not the address, so nothing but `#/terms` is in the URL. The exception
form opens with the blocked line (cut to 200 characters) and its language filled in; cut it down to the phrase that should be allowed.

**What they cost in audited reads.** Terms writes nothing to the trail by reading (the kit audits each change: `term.add`, `term.update`, `term.toggle` and the
exception forms). Blocked writes one `blocked.view` each time it opens and each time the window changes. Rule gaps reads no rules until an owner opens a close form
(then the session reads them once: one `policy.view`). The Guide reads the policy once per hub session. Audit writes nothing.

**Audit shows ids, not text.** A person or report is a short tag and a link; a term or exception is only "A term" or "An exception", because the id of a row can be
the word itself. The trail never holds chat text.

**The Guide draws each thing once.** The Community Rules and the ladder (with the notes on which rules turn a restriction into a ban and which always read the High column) are drawn from the
policy data. The generated guide is asked for without those two sections (`GET /policy?format=markdown&omit=rules,ladder`; `omitSections` in core's `moderatorGuide`), so nothing is shown twice and the rest keeps the kit's order.

**The guide is rendered safely.** `Markdown` (internal) draws headings, paragraphs, lists, emphasis, code, tables and links, and nothing else. Raw HTML, images,
quotes and entities are shown as the text they are. A link is drawn only for `https:` or a relative address on this site (no backslash, no `//` or `/ ` start, no whitespace or control character); any other link keeps its words and loses its address. A line is read for block syntax in its first 2,000 characters only, and the scans are linear, so a hostile guide cannot stall the page.
No string is ever turned into HTML.

### The Community list (0.1.11)

The shared term list reaches the hub in two quiet places and nowhere else. **There is no new always-visible control, badge or counter
on the Terms screen.** A community row looks like any other row; its Changed cell reads "Community list 2026.12" where another row
shows a person. Everything below appears only when the server wired `community` into `adminRoutes` (see the `@chatwarden/http`
README); `GET /me` says so with `features.community`, and a server that did not wire it is never asked.

- **Settings, "Community list"** (beside Steps and ladder and Reporting): the version in use and whether a newer one is waiting; per
  language, how many terms are in use (never a term); the last check and, in words, the last problem; **Check now**; for an owner,
  **Apply version X**, with the summary shown before ("Add 12, switch off 2, switch on 1, your 4 changes kept"); and a "Find a word"
  box that opens that one row in Terms. The word goes in a request body, never in an address. There is no list of the words and no
  export.
- **The term editor.** Below the fields of a row of your own, a closed disclosure **"Share with the community list"**, when
  `GET /community` says `sharing` is on. Opened, it shows exactly what will be sent: the word (masked until Show words is on), its
  language, the category, the target for a slur, the note, the day (never a time), the Chatwarden version and a random key for this
  server. It also shows the consent text. Below the fields of a community row, a closed disclosure **"Report a problem with this
  community term"**, when `reporting` is on. It sends the term's number on the list and one problem from a closed list ("It blocks
  ordinary words", "It is in the wrong category", "It should not be on the list"). It sends no word and no free text.

The browser never contacts the service: it asks its own server (`POST /terms/:id/share`, `POST /terms/:id/report`), which signs and
sends. A hidden community row that a blocked line or the Tester points at is fetched by its id (`GET /terms/:id`), only when the
list is wired. A moderator switches a wrongly blocking community term off there (the row is then the adopter's own) and may report it
from the same editor. Every string goes through `t()` and none holds a term. Both disclosures are loaded the first time they are
needed, so the hub's first load does not carry them. `HubClient` has `community`, `refreshCommunity`, `applyCommunity`, `getTerm`,
`lookupTerm`, `shareTerm`, `shareStatus` and `reportTerm`. `CommunityStatus`, `ShareInput`, `ReportInput` and `ReportKind` are
part of the API.

### `HubClient`

`createHubClient(transport)` returns one method per staff route. Each resolves with the parsed answer or rejects with a `HubError`
(`status`, `code`, `message`, `retryAfter`; for a 409 `claimed`, also `heldBy` and `heldUntil`; for a 400 `invalid_profile`, the `path` of the field). Codes are the kit's (`forbidden`, `not_found`, `already_decided`, ...), plus `network`
(no answer), `bad_response` and `unexpected`.

| Method | Route |
| --- | --- |
| `me()` | `GET /me` |
| `listReports({ status?, cursor?, limit? })` | `GET /reports` |
| `getReport(id, { level? })` | `GET /reports/:id` |
| `suggest(id, { level, rule?, person? })` | `POST /reports/:id/suggest` |
| `decide(id, { verdict, reason, actions, evidence?, takeOver? })` | `POST /reports/:id/decide` |
| `personHistory(ref, { limit? })` | `GET /people/:ref/history` |
| `listSanctions({ cursor?, limit?, source? })` | `GET /sanctions` |
| `applySanction({ subject, kind, durationMs, rule, ... })` | `POST /sanctions` |
| `revokeSanction(groupId, reason)` | `POST /sanctions/:groupId/revoke` |
| `listGaps()` | `GET /gaps` |
| `closeGap(groupId, { status, ref? })` | `POST /gaps/:groupId/close` |
| `listTerms()` | `GET /terms` |
| `checkTerm({ term, language, matchMode? })` | `POST /terms/check` |
| `testText(text)` | `POST /terms/test` |
| `addTerm(input)`, `updateTerm(id, patch)`, `setTermActive(id, active)` | `POST /terms`, `PATCH /terms/:id`, `POST /terms/:id/active` |
| `addException(input)`, `updateException(id, patch)`, `setExceptionActive(id, active)` | `POST /exceptions`, `PATCH /exceptions/:id`, `POST /exceptions/:id/active` |
| `listBlocked({ days? })` | `GET /blocked` |
| `policy({ format?, omit? })` | `GET /policy` (`omit`: `['rules', 'ladder']` leaves those sections out of the generated guide) |
| `listAudit({ cursor?, limit?, actor?, action? })` | `GET /audit` |
| `policyProfile()` | `GET /policy/profile` (audited on every call) |
| `savePolicyProfile({ layer, version, reason })` | `PUT /policy/profile` (a stale `version` is a 409 `conflict`; a refused layer is a 400 `invalid_profile` with `error.path`) |
| `previewPolicyProfile({ layer, rule? })` | `POST /policy/profile/preview` |
| `resetPolicyProfile({ section?, reason, version? })` | `DELETE /policy/profile?section=` |
| `setup()`, `dismissSetup()`, `applySetup({ game, version })` | `GET /setup`, `POST /setup/dismiss`, `POST /setup/apply` (the owner's first-run panel, new in 0.2.2; the answer of `applySetup` is the fresh policy state, as `savePolicyProfile` answers) |
| `changes(since?)` | `GET /changes` |
| `claimCase(person, { takeOver? })` | `POST /cases/:ref/claim` |
| `releaseCase(person)` | `POST /cases/:ref/release` |
| `takeNext({ reason?, category? })` | `POST /cases/next` (`reason` is an id, or `null` for reports that gave none; `category` still works and is deprecated: the queue has no Category filter any more) |
| `viewing(person)` | `POST /cases/:ref/viewing` |
| `listReasons()`, `addReason(input)`, `updateReason(id, patch)`, `setReasonActive(id, active)` | `GET /reasons`, `POST /reasons`, `PATCH /reasons/:id`, `POST /reasons/:id/active` |

`fetchAll(loadPage, { maxPages? })` follows `next` for you and joins the pages.

### Transports

A transport is `(request) => Promise<{ status, headers, body }>`. It resolves for any HTTP status and rejects only when no answer
arrived.

- `fetchTransport({ baseUrl, headers?, credentials?, fetch? })`: `fetch` against the routes your server mounts.
- `routerTransport(handle, { headers? })`: calls `createRouter(adminRoutes(...))` in the same process.

### Routing

The default router uses the URL hash, so the hub drops into any page without touching your routes. To use your own router, pass
`{ path, navigate, href? }`: `path` is the current hub path (`/reports/abc`, no `#`), `navigate` moves there, and `href` gives a link its
address (default `#` plus the path). Render the hub again when the path changes, or add `subscribe(listener)` and the hub follows
by itself. `memoryRouter(initial)` keeps the path in memory, for tests and demos. `parseRoute` and `buildPath` convert between a
path and a route.

### Words and languages

Every word the hub shows is a key in the English catalog (`en`), named `hub.<area>.<thing>`. Plural forms add the plural category
last (`hub.reports.row.reports.one`, `.other`) and are chosen by `Intl.PluralRules` for the `locale`. To translate, spread English
under your text so a gap falls back to English instead of showing a key:

```ts
import { createT, en } from '@chatwarden/hub-react';

const de = { 'hub.nav.reports': 'Meldungen', 'hub.nav.overview': 'Übersicht' };
export const t = createT({ ...en, ...de }, 'de');
```

Pass it as `<Hub t={t} locale="de" />`. Times and numbers use `Intl` with the same locale.

**The privacy and legal-hold words.** The Person page's Data requests, the erase dialog, Settings > Advanced > Privacy requests and the case's Legal hold are loaded when first needed, so their English (`hub.privacy.*`
and `hub.legal.*`) is not in `en`. Spread `await loadPrivacyWords()` in the same way as `loadAiWords()` to translate them. They describe what the kit stores and does; they are not legal advice and make no claim that any law is met.

**The AI's words.** The parts that show the AI (the read on a case, its menu, the pre-filled decision and Settings > AI) are loaded only
when they are first needed, so their English is not in `en` and costs the first load nothing. A key your `t` has no text for reads in
English there. To translate them, spread them in with `loadAiWords()`, which returns the keys (named `hub.ai.*` and `hub.settings.ai.*`):

```ts
import { createT, en, loadAiWords } from '@chatwarden/hub-react';

const de = { 'hub.nav.reports': 'Meldungen' };
export const t = createT({ ...en, ...(await loadAiWords()), ...de }, 'de');
```

**Translators: words new in 0.1.9.** `en` gains 136 keys, for the Appeals screen and card (`hub.appeals.*`), the Person page (`hub.person.appeal.*`, `hub.person.rename*`), Settings, Advanced (`hub.settings.appeals.*`, `hub.settings.names.*`), the Names list on the Blocked screen (`hub.blocked.names.*`), hiding names (`hub.mask.*`) and the three new audit labels (`hub.audit.label.*`). A key you leave out falls back to English, so nothing breaks, but those screens read English until you add them.

**Translators: add these words for 0.1.5.** A key you leave out falls back to English (it never shows as a key), so nothing breaks, but
the faster-triage screens read English until you add them. A plural pair is listed by its base name and needs `.one` and `.other`
(and any other category your language has). Nothing was removed: `hub.simple.noAction.reason` stays in the catalogue, deprecated, and is
no longer sent (a dismissal with no reason sends none).
- Quick dismissal and the decided view: `hub.quick.dismiss`, `hub.quick.dismiss.hint`, `hub.quick.held`, `hub.decided.reason.default`,
  `hub.decide.reason.hint.dismissal`, `hub.toast.undone`, `hub.toast.waiting` (`.one`, `.other`), `hub.window.failed`.
- Keys and the shortcut sheet: `hub.key.up`, `hub.key.down`, `hub.command.undo`, `hub.shortcuts.group.move`, `hub.shortcuts.group.act`,
  `hub.shortcuts.group.general`, `hub.shortcuts.primary`, `hub.shortcuts.dismiss`, `hub.shortcuts.warning`, `hub.shortcuts.decide`,
  `hub.shortcuts.or`, `hub.shortcuts.undo`, `hub.shortcuts.quickKeys.label`, `hub.shortcuts.quickKeys.hint`,
  `hub.shortcuts.quickKeys.on`, `hub.shortcuts.quickKeys.off`, `hub.shortcuts.quickKeys.only`.
- Bulk dismiss: `hub.bulk.open`, `hub.bulk.person` (`.one`, `.other`), `hub.bulk.reporter`, `hub.bulk.reporter.habitual`,
  `hub.bulk.confirm.counting`, `hub.bulk.confirm.title.person` (`.one`, `.other`), `hub.bulk.confirm.title.reporter` (`.one`, `.other`),
  `hub.bulk.confirm.body`, `hub.bulk.confirm.claimed` (`.one`, `.other`), `hub.bulk.confirm.heldBy`, `hub.bulk.confirm.takeOver`
  (`.one`, `.other`), `hub.bulk.confirm.none`, `hub.bulk.confirm.go` (`.one`, `.other`), `hub.bulk.confirm.cancel`, `hub.bulk.confirm.close`,
  `hub.bulk.held` (`.one`, `.other`), `hub.bulk.done` (`.one`, `.other`), `hub.bulk.skipped.claimed` (`.one`, `.other`), `hub.bulk.more`,
  `hub.bulk.more.again`, `hub.bulk.failed`, `hub.bulk.failed.claimed`.
- The reporter's record and the audit log: `hub.reporter.rate.line`, `hub.reporter.rate.ranked`, `hub.queue.row.rankedLow`,
  `hub.audit.label.report.dismissCase`, `hub.audit.label.report.dismissReporter`.

### Troubleshooting

- **"Could not open this window. Try again."** The command bar, the shortcut sheet and the bulk-dismiss window load on demand, a moment
  after the hub's first paint. If that file could not be fetched (a flaky network, a deploy that replaced it, a CSP that blocks it), the
  hub closes the window, says so in a toast and asks again the next time you open it. A window or screen that failed to load may stay
  failed until the page reloads: browsers keep a failed module request in memory, so a second try can fail the same way. Reload the page.
- **A dismissal with no reason is answered 400.** The server is older than the hub. The reasonless "Nothing wrong here" and the bulk
  dismiss need `@chatwarden/http` 0.1.5 or later (hub-react 0.1.5 says so in its peer range), and a server that does not list
  `reports.decide.bulk` in `can` simply hides the bulk window.
- **A key does nothing.** See "Guards on the act keys" above: a case that has just appeared, one still loading, an open window, a field
  with focus and a case someone else holds all ignore the act keys on purpose, and none of them says so.

## AI levels 3 and 4, release 1 (0.1.13)

Read-only: **nothing in this release lets the AI act.** Settings > AI > Advanced gains "Where the AI may act", a table of what `GET /ai/gates` says: a row for each rule and conduct level the profile could ever act on, each gate shown as a tick or a cross with its number against the need, what the ladder gives for a clean record, and any cooling date. Cells the AI can never act on (the step is over what it may ever apply) are collapsed under "Never acted on by the AI" with the reason. The hub computes no gate; it shows what the server sent. The page says "Acting is not available in this version", offers no Act option, and adds nothing to Simple mode, the case card or the queue. On the Person page a senior (`automation.write`) gets a `...` item "Do not automate" with a reason picker, and everyone who can read the page sees a quiet line while the person is marked. The client gains `aiGates()` and `setAutomation(person, input)`, the types `AiGatesView`, `AiGateCell`, `AutomationCode` and `AutomationInput`, and `PersonHistory.automation`. A server older than 0.1.13 answers the gate table with "This server does not have the gate view yet". The new words are in the AI catalog (`aiEn`, loaded with `loadAiWords()`), and the audit label for `person.automation` is in the hub's catalog. `@chatwarden/hub-react` now peers on `@chatwarden/core` and `@chatwarden/http` `^0.1.13`.

## AI levels 3 and 4, release 2 (0.1.14)

**Nothing in this release lets the AI act on a player**: shadow mode only records what it would have done. Settings > AI gets an Act option, but only for the owner and only when the server's code allows acting: for anyone else, and for an owner whose server's code does not allow it, there is no Act option on the screen at all (no disabled radio, no line). For an owner who could use it but is missing something (appeals are off, or the level is below Recommend) it is shown off with that one reason in words; otherwise it opens one dialog. The dialog, titled "Start shadow mode", begins with a sentence saying what this release does (the AI only records what it would have done, and nothing reaches a player) and then lists, in order, what the AI will do, what it will not, what the player is told, what the team must do and that the first days are shadow, then asks for the word `ACT` and a reason; the button stays off until both are right, and the server checks the word and the role again, so a forced click gets the same refusal, shown in words. A status line says where acting stands ("Shadow since 3 Dec: would have acted 9 times", "Acting is paused."); a senior can Pause in one click (no typed word), and the owner can Resume or switch acting off (each sends one fixed English reason, never a translated one, so the audit trail reads the same in every language). Under Advanced, "Would have acted" lists what the AI would have applied, newest first: the exact time, the person (the usual short tag), the rule and level, the step, and a link to the case (each link's name carries the rule and the time, so a list of links is not a list of identical names). There are no buttons in a row, no export and no download. The hub computes nothing: every word and number is what `GET /ai/acting` and `GET /ai/actions` sent, and the Act option is absent against a server from before 0.1.14. Nothing is added to Simple mode, the case card or the queue. The client gains `aiActing()`, `aiActingStep(step, input)` and `aiActions(query)`, and the types `AiActingState`, `AiActionView`, `AiActionsPage`, `AiActingStep` and `AiActingInput`. The new words are in the AI catalog (`aiEn`, loaded with `loadAiWords()`), and the audit labels for `ai.act`, `ai.acting` and `ai.undo_all` are in the hub's catalog. `@chatwarden/hub-react` now peers on `@chatwarden/core` `^0.1.14` (the new types and audit actions); its peer on `@chatwarden/http` stays at `^0.1.13`.

## Moderation principles, team notes and the first-run panel (0.2.2)

New in 0.2.2 and additive: the screens below are behind doors the hub already had, nothing is added to the queue, the Simple card or the case card, and a 0.2.1 layer shows and saves as it did. Needs `@chatwarden/http` `^0.2.2` (the `/setup` routes) and `@chatwarden/core` `^0.2.2`.

- **Moderation principles** (Settings > Steps and ladder). Each principle's name, what it covers, examples (one per line) and outcome are always on the screen, each with its counter. Which of the six levels each principle covers, removing a principle and adding one sit behind one closed disclosure, "Change which levels each principle covers"; a level no principle holds (a 0.2.1 profile in code may leave `repeated` and `after a warning` out) shows as an unchecked box and can be placed. The hub saves the whole form (`guidelines: { tiers }`), only when the principles were edited: saving another section sends a layer saved by an older hub back as it is stored. A principle that reads like an instruction to the AI is marked next to the field that is flagged ("the AI sees only the title and levels"), and saving is never refused for it.
- **Team notes** (the same screen). Staff-only notes, each for any rule or one Community Rule, with a counter and the same screening. Players never see them.
- **The AI's standard** (Settings > Advanced, collapsed, the owner's). The text the AI is given about your community; a standard equal to the profile's is not stored.
- **The first-run panel** (the owner's home screen, once). Four choices by kind of game with a preview of the first offences and the last step, then "Use these principles" or "Keep the current ones". It is not rendered for anyone but an owner who can write the policy, nothing is fetched for anyone else, and it is gone once used or dismissed.
- **Principles for this case** (the Detailed case header, a closed disclosure, with `policy.read`): the principle that matches the case's conduct level, in the team's own words, and the notes tied to the case's rule. The level is the one the moderator picked, else the AI's, else `hostile` for chat and `rude` for a report about play or a name.
- **Evidence kind.** Each report reason says what it is about (chat, play or a name) behind the reason's existing disclosure, and the case follows it: no chat line is attached to a report about play or a name unless the moderator asks ("Add a line"), the transcript and the level words are worded for it, and the AI says it reads chat only.

All of it is in `en`, `es` and `pt` (the last two are machine drafts, as before). `GameKind`, `PromptExcluded`, `SetupOption`, `SetupState` and `TeamNote` are new exported types; the first-run panel and the editors are not exported on their own.

## The urgent lane, the desk, rooms and the careful view (0.2.0)

The core screen stays as it was: the only new always-visible element is the **urgent chip** in the queue's header, and it exists
only while an urgent report is open ("2 urgent, oldest 14m"; one button that opens the oldest urgent case nobody else holds, and says who holds it when every one is held). Everything
else sits behind a door that already existed.

- **Urgent.** Urgent cases sit above every other group in every sort (the habitual-reporter mark never applies to one), carry the word "Urgent", and show a strip with "What to do": your
  guidance as plain text, the studio contact, "I passed this to our safety team" and "Mark as not urgent", and one line of what the kit does not do. A new urgent report is announced once, politely.
- **The case's `...` menu** (`CaseMenu`) renders nothing when it has no item for the caller. It holds Mark as urgent, Ask a senior to look and Escalate to the owner (with `desk.workflow`),
  Lock this room and Emergency mode (with `rooms.manage`, for the report's room). A line's own menu holds Remove from the room (only a line the server says is still removable).
- **The desk** (with `desk.workflow`): a staff comment thread on the case, "Asked for a look by <name>, <time>" with "Looked at", one row word and one option in the queue filters, and one
  Overview line. **Insights** (`#/insights`, with `desk.insights` and `insights.read`) is a read-only page of team numbers in captioned tables, reached from the Overview and the command bar.
- **Settings, Advanced.** First "Your own view" (below), then the existing panels, then **Safety and urgent cases**, **The desk** and **Rooms** (the last for a role that may read rooms). Each
  is a lazy chunk; the owner edits and everyone else reads. Under each reporting reason a "More" disclosure holds Urgent, the thank-you for that reason and Show help resources.
- **On a case:** the report-surge hint (never in the queue), a "Match or replay" row (a link only for an https address), and on the Person page's `...` menu "Linked accounts" (counts only).
- **The careful view** is a personal, browser-only setting (Settings, Advanced, "Your own view", or the command bar): while it is on, the chat, the reporter's note, the AI's read and an
  appeal statement are not rendered at all until you open them (one button says how much is behind it; opening is for that case and that visit). It can count what you opened today and
  offer a break at 10, 25 or 50. It is stored in `localStorage` in a `try/catch`, sent nowhere, and unreadable by the owner. It is care, not protection: the server still sends the same body.
  It is off by default in every mode and for urgent cases.
- **Client methods:** `setUrgent`, `handoff`, `addComment`, `removeComment`, `escalate`, `clearEscalation`, `insights`, `rooms`, `setRoomMode`, `retractLine` and `personLinks`.

## Rooms, names for entities and terms without spaces (0.2.0)

Each part sits behind a door that already existed: nothing new is always visible.

- **The context chip.** A case from a room that carried a `context` tag shows one quiet line, "Room type: Kids rooms" (the label the profile gave the context, or its name), when the caller may read the policy and at least one context is declared. A report from a room with no context shows nothing.
- **Room contexts.** Settings, Advanced, **Room contexts** is a read-only, lazy list of the contexts the profile declares, each with the sections it sets (`profanity`, `pace`, `chat`, `filters`, names only, never a value) and the line that contexts are declared in code, not here (`client.contexts()`, `GET /policy/contexts`). A scoped moderator is offered neither the chip nor the list: the server answers 403 and `can[]` hides them.
- **Staff scope.** A scoped moderator (the `authorize` hook returned `scope`) sees the queue, the case, the person's history, sanctions, the reasons and `GET /me` of their rooms only, and the hub hides every screen the server would refuse. A scoped moderator acts from a case: the decision bar reads the rule list alone (`client.rules()`, `GET /policy/rules`; `session.rules()`), trimmed to their limits, and the Person page offers them no Sanction or Note button (a scoped sanction needs the case's report id). See `docs/recipes/creator-channels.md`.
- **The entity row.** A report about a clan, guild, team, deck, pet or item shows "Clan: {label}" (`EntityRow`, with `entityWord` for the kind; any other word of the game's reads "Entity:") under the person it is filed against. The label is a name a player chose, so it is masked like a handle while the server flags it (`entityLabelFlagged`), with the same Show control. In the sanction form, "Ask for a new name" offers "What to rename": the player's own name, or one of the open entities that report names (at most five, from the person's history; `POST /people/:ref/rename` with `entity`). An entity rename writes no notice and the game tells the owner.
- **Protected names.** Settings, Advanced, Names gains "Protected names" and "Allowed exceptions" (one name per line, at most 200 each); the owner edits, everyone else reads. A name that reads as a protected one, ignoring look-alike letters, digits and punctuation, is refused `name_reserved`.
- **Match.** Add or edit a term in Chinese, Japanese, Thai, Lao, Khmer or Burmese and a "Match" choice appears, only once such a word is typed: "Whole words (recommended)" or "Anywhere in the text", each with a line on what it catches (`matchMode`: `segment` or `contains`; a plain a-z term has no choice). A term that matches anywhere carries the tag "Matches anywhere" in the list, and the dry run (`checkTerm({ term, language, matchMode })`) reads it the same way, so the lines it would have blocked are the ones the saved term blocks.

## Languages

Spanish and Portuguese are machine-drafted (by an AI model) and have not been reviewed by a person. Read the words with someone who speaks the language before you turn one on for your team: the notice, refusal, appeal and sanction words matter most.

- **What ships.** `@chatwarden/hub-react/locales/es` and `/pt` (neutral Latin American Spanish with `tu`, Brazilian Portuguese with `voce`; `pt-PT` is matched to it). Each file exports the hub's words (`es`, 1,955 keys), the AI parts' (`esAi`, 202), the privacy parts' (`esPrivacy`, 104) and a `meta` that says `machine-draft`. They are lazy chunks: the first load carries none of their words.
- **Turn one on.** Give `locale` and no `t`: `<Hub client={client} locale="es" />`. The hub loads the catalogue, shows its quiet loading state until the words arrive (no flash of English), and keeps English if the chunk cannot load. A `t` you give always wins, and any other language reads English. `matchLocale(locale)` answers `'es'`, `'pt'` or `null`; `loadHubCatalog(locale)` returns the merged catalogue to hand to `createT` when you build your own `t`.
- **Review them.** The keys to read first (notices, refusals, appeals, the words for sanctions) are listed in [the translator's guide](https://github.com/hainix/chatwarden/blob/main/docs/recipes/translations.md), with the test to run, the allowlist and how `meta` changes in a pull request.
- **Add a language.** Copy a locale file, translate every key, add the tag to `locales/match.ts` and `locales/load.ts`, and add it to the loops of the locale tests. The guide has the steps.

## Theming

The hub ships one stylesheet, `@chatwarden/hub-react/styles.css`. Import it once (a bundler, or a `<link>`). Every colour, size,
radius, font and space is a `--cw-*` custom property, with a light and a dark value, and every rule is scoped under `.cw-hub`.

- **Light and dark.** By default the hub follows the visitor's `prefers-color-scheme`. The `theme` prop (or `data-cw-theme="light"`
  or `"dark"` on `.cw-hub` or any ancestor) forces one.
- **Re-theme it.** Set a token on any element above the hub (`body`, a wrapper, the `<chatwarden-hub>` element), on `.cw-hub`, or on
  the `className` you pass: `body { --cw-accent: #7a2e8a }` themes a `<Hub>`, every piece and the element alike. The stylesheet never
  declares a public `--cw-*` name on `.cw-hub` (that would hide what you set above it): its defaults sit under private `--cwd-*` names
  at zero specificity (`:where(.cw-hub)`), and every rule reads `var(--cw-x, var(--cwd-x))`, your value if there is one, ours if not.
  Set `--cw-*` names only; the `--cwd-*` ones are not part of the contract.
- **A host page's headings.** Under `.cw-hub`, `h1` to `h6` set their own font (`--cw-font`), `text-transform: none`, `letter-spacing:
  normal` and weight, at (0,1,1), so a site that styles its own `h1`/`h2` (a display font, capitals) does not restyle the hub. To change
  them on purpose, use a more specific selector (`.my-theme .cw-hub h2`), a rule in a sheet that loads after this one, or the tokens.
- **Strict CSP.** The stylesheet is a file. The hub injects no `<style>`, sets no inline `style` and uses no
  `dangerouslySetInnerHTML`.
- **Browsers.** The colours use `light-dark()` (Chrome 123, Firefox 120, Safari 17.5, all 2024), and the line-height unit `lh`.
  Older browsers that lack `light-dark()` get the light colours from a fallback block in the stylesheet, so the hub keeps its
  colours; they follow neither the visitor's dark setting nor the `theme` prop.

```css
.cw-hub.acme {
  --cw-accent: light-dark(#7a2e8a, #d9a3e6);
  --cw-accent-ink: light-dark(#ffffff, #2a0f31);
  --cw-radius-m: 2px;
  --cw-font: 'Acme Sans', system-ui, sans-serif;
}
```

The look is a calm, dense workbench in the style of a professional triage tool. Neutrals carry the screen, and the chrome and
navigation recede. **Colour only where it means something:**

| Colour | It means |
| --- | --- |
| Blue (`--cw-accent`) | You, and your next action: the primary button, a selection, your own claims, the focus ring. |
| Red (`--cw-red`) | Overdue (a wait over 24 hours), the reported line, a ban, a failure. |
| Yellow (`--cw-yellow`) | A warning. |
| Green (`--cw-live`) | The small dot that says the queue is live. Nothing else. |
| Everything else | Neutral. No colour per category, per speaker or per person. |

The one signature detail is the referee card, shown wherever a sanction is: a yellow card for a warning, half yellow and half red
for a restriction, red for a ban, and a dashed outline for a note. The words always say the same as the colour, so colour is never
the only signal. Every text token is at least 4.5:1 against every surface it is drawn on, in both themes; a test computes it from the
values below, and another keeps the colour tokens to exactly this list.

The tokens:

| Token | Default (light, dark) | Used for |
| --- | --- | --- |
| `--cw-bg` | `#f4f5f8`, `#0e131c` | The page behind every pane. |
| `--cw-surface` | `#ffffff`, `#151c28` | Panels, the queue, the top bar, buttons. |
| `--cw-surface-sunken` | `#eef0f4`, `#111722` | Hover fill, wells, the filter tray. |
| `--cw-border` | `#e0e3ea`, `#242d3c` | Hairlines between rows and around panels. |
| `--cw-border-strong` | `#7a8397`, `#6b7893` | The border of a field, a select or a checkbox (3:1 against the surface). |
| `--cw-ink` | `#151b27`, `#e8ebf1` | Body text. |
| `--cw-ink-muted` | `#4f5a6e`, `#9ba4b6` | Secondary text, labels. |
| `--cw-ink-faint` | `#5b657a`, `#8f98ad` | Tags, times, the rail labels (still 4.5:1 on every surface). |
| `--cw-accent` | `#2950d3`, `#7d9bff` | You and your next action: the primary button, a selection, your claims, the focus ring. |
| `--cw-accent-ink` | `#ffffff`, `#0e131c` | Text on an accent background. |
| `--cw-accent-soft` | `#e7ecfb`, `#1d2847` | The open case in the queue, a selected card. |
| `--cw-red` | `#c42f3b`, `#ff6b74` | Overdue (a wait over 24 hours), the reported line, a ban, a failure. |
| `--cw-red-soft` | `#fbe4e6`, `#3a1a1f` | The background of a reported line or an error. |
| `--cw-yellow` | `#e5ad00`, `#f2c84b` | A warning: the yellow referee card, the connection banner. |
| `--cw-yellow-soft` | `#fdf3d3`, `#33290d` | The background of a warning. |
| `--cw-yellow-ink` | `#6b4a00`, `#f2d37a` | Text on a warning background. |
| `--cw-live` | `#17804f`, `#4cc38a` | The small dot that says the queue is live. Nothing else is green. |
| `--cw-shadow-ink` | `#151b27`, `#000000` | What every shadow and the dimmed backdrop are made from. |
| `--cw-font` | `'Instrument Sans', ui-sans-serif, system-ui, -apple-syste...` | Text font stack. Instrument Sans first, so it applies once `font.css` is loaded; then the system UI font. |
| `--cw-font-mono` | `ui-monospace, 'Cascadia Mono', 'SF Mono', Consolas, 'Libe...` | Times in a transcript. |
| `--cw-text-s` | `0.78125rem` | Small text: labels, facts, tags. |
| `--cw-text-m` | `0.875rem` | Body text. |
| `--cw-text-l` | `1.0625rem` | Screen titles. |
| `--cw-text-xl` | `1.25rem` | The title on a gate screen. |
| `--cw-text-stat` | `2rem` | The big numbers on the Overview. |
| `--cw-weight-medium` | `500` | Labels. |
| `--cw-weight-strong` | `600` | Headings, names, buttons. |
| `--cw-leading` | `1.45` | Body line height. |
| `--cw-leading-tight` | `1.2` | Heading line height. |
| `--cw-radius-s` | `6px` | Buttons, tags, fields. |
| `--cw-radius-m` | `10px` | Panels and windows. |
| `--cw-border-width` | `1px` | Every border. |
| `--cw-wait-width` | `4px` | The left edge of a case, a reported line and a suggestion. |
| `--cw-space-1` | `0.25rem` | Smallest gap. |
| `--cw-space-2` | `0.5rem` | Small gap. |
| `--cw-space-3` | `0.75rem` | Medium gap. |
| `--cw-space-4` | `1rem` | Standard padding. |
| `--cw-space-5` | `1.5rem` | Large gap. |
| `--cw-space-6` | `2.5rem` | Largest gap (page bottom, gate screens). |
| `--cw-nav-width` | `3.5rem` | Width of the section rail. |
| `--cw-queue-width` | `21rem` | Width of the queue pane. |
| `--cw-context-width` | `17rem` | Width of the case panel beside an open case. |
| `--cw-hub-height` | `100dvh` | The height the hub fills (a phone-width page grows past it). Set it to fit below your own header. |
| `--cw-control-height` | `2.25rem` | Minimum height of buttons and filters. |

### The font

The hub uses your system UI font and loads nothing. For the intended look, load the optional `font.css` next to the stylesheet:

```ts
import '@chatwarden/hub-react/styles.css';
import '@chatwarden/hub-react/font.css'; // optional: Instrument Sans, self-hosted
```

It is the latin subset of the variable font (weights 400 to 700, about 30 KB), served from your own origin, never from a third
party. Instrument Sans is licensed under the SIL Open Font License 1.1; the licence text ships as `fonts/OFL.txt`. A strict
Content-Security-Policy needs `font-src 'self'` for it.

## Headless (any framework)

`@chatwarden/hub-react/headless` is the hub's behaviour with no React: the live queue, claims, the Undo hold on a
decision and the toasts. The React hub is built on it, so a Vue, Svelte or Solid dashboard, or a plain script, gets the same
behaviour. Every store has `subscribe(listener)` and `getSnapshot()`, and a snapshot is the same object until something changes
(so it works with `useSyncExternalStore`, a Vue `shallowRef`, a Svelte store, or a bare callback).

The headless entry needs no React. `react` and `react-dom` are optional peer dependencies of this package (`peerDependenciesMeta`),
so a Vue, Svelte or plain-JS project that imports only `@chatwarden/hub-react/headless` installs without them, and its bundle holds
no React. It does need the kit peers, `@chatwarden/core` and `@chatwarden/http` (types).

The controller's timers and page awareness default to `browserTimers` and `browserPage`, which use `document` and `window` when they run
(the page's visibility, `pagehide`, online and offline events); where there is no `document` they say the page is visible and online. They
are optional and injectable: pass your own `schedule` and `page` to `createHubController` for a worker, Node or a native shell. Its type
declarations need no DOM lib, so a project with `lib: ["ES2023"]` and no `@types/node` compiles an import of it.

```ts
import { createHubClient, createHubController, fetchTransport, personTag } from '@chatwarden/hub-react/headless';

const controller = createHubController({ client: createHubClient(fetchTransport({ baseUrl: '/admin' })) });

// Asks GET /me, then loads the queue and keeps it fresh (it asks GET /changes every 5 seconds, 30 while the tab is hidden).
const started = await controller.start();
if (!started.ok) throw new Error(`Not signed in: ${started.error.code}`);

// List the cases. New ones wait behind `incoming` until you call `controller.queue.showIncoming()`.
const stopList = controller.queue.subscribe(() => {
  const { visible, incoming } = controller.queue.getSnapshot();
  console.log(visible.map((row) => `${personTag(row.group.person)}: ${row.group.open} open`), `${incoming} new`);
});
const first = controller.queue.getSnapshot().visible[0];

if (first !== undefined) {
  const reportId = first.group.reportIds[0] as string;

  // Open one. You become its handler if nobody is, the claim is renewed while the tab is visible, and it is let go on leave().
  await controller.open(reportId); // resolves once the first claim has answered

  // Toasts are plain records: draw them yourself. A held decision has one, with the Undo.
  controller.toasts.subscribe(() => console.log(controller.toasts.getSnapshot().map((toast) => toast.text)));

  // Decide it. The decision is held for 5 seconds (the toast offers Undo), then sent; the promise says how it ended.
  const outcome = controller.decide({
    reportId,
    person: first.group.person,
    input: { verdict: 'no_action', reason: 'Banter between friends.', actions: [] },
  });
  controller.undo(reportId); // changed my mind: nothing is sent, the case comes back
  console.log(await outcome); // { status: 'undone' }
}

// Done: stops every timer and listener, lets the open case go, and sends a decision that is still held.
stopList();
controller.dispose();
```

`controller.start()` is a hold on the queue: its answer carries `release`, and `controller.queue.acquire()` takes another (`{ release, ready }`). The
queue loads and polls while any hold is unreleased, so several parts can share it and none stops it from under another; `queue.start()` and
`queue.stop()` still work (`start()` is a hold that only `stop()` lets go of, and `stop()` ends every hold).

Nothing in it throws for an outcome it expects: `start`, `decide`, `retry`, `claim`, `takeOver`, `release` and `takeNext` answer a
typed result (a 409, a 404 or a dropped connection is `{ ok: false, error }` or `{ status: 'failed' | 'conflict' }`).

| Part | What it is |
| --- | --- |
| `controller.queue` | The live queue: `status`, `rows`, `visible`, `incoming`, `connection` (`live`, `lost`, `offline`, `signedOut`), filters, and `showIncoming()`, `reload()`, `retryNow()`. |
| `controller.decisions` | One entry per report in flight (`held`, `sending`, `done`, `failed`, `conflict`, `undone`), with the form to give back on a failure. |
| `controller.opened` | The case that is open, and the person it is about. |
| `controller.refresh()` | Reads the change token now instead of at the next poll (and the queue, if it moved). Only reads; at most one read a second (do not call it in a loop); does nothing before `start()`, offline, or after `dispose()`. |
| `controller.toasts` | The toast records and their timers. How they look is yours. |
| `decide(command, { hold })`, `undo(id)`, `retry(id)` | `hold` is `true` (5 s, the default), a number of milliseconds, or `false` (send at once). `retry` sends a failed decision again with the same body. |
| `open(id)`, `leave()`, `takeNext()`, `claim(person)`, `takeOver(person)`, `release(person)` | Claims. Leaving a case releases it, unless a decision on it is waiting or the claim is someone else's. |
| `dispose()` | Safe to call twice. A closing page sends a held decision at once (`pagehide`, a hidden tab, `dispose`), and only once. |

A dashboard with its own router tells the controller where the moderator is looking, so that an Undo (or a failed decision) on a
case they have left can bring them back to it. This is part of the API, and
may change before 0.2:

```ts
import { createHubClient, createHubController, fetchTransport } from '@chatwarden/hub-react/headless';

let looking: string | null = null; // the report your own router shows, or null

const show = (reportId: string): void => {
  looking = reportId;
  // ...and tell your router to open it.
};

export const controller = createHubController({
  client: createHubClient(fetchTransport({ baseUrl: '/admin' })),
  host: { openReport: () => looking, show },
});
```

Without `host`, "what is open" is the case opened with `controller.open(id)`, and `show` does nothing. `controller.configure({ t })`
changes the words the toasts use; it is the only thing `configure` takes.

To run it without a DOM (a test, a worker, Node), hand it the timers and the page: `createHubController({ client, schedule, page })`.
`schedule` is `{ setTimeout, clearTimeout, setInterval, clearInterval, now }` and `page` is `{ visible, online, onVisibilityChange,
onPageHide, onOnline, onOffline }`; both default to the browser's, and outside a browser the page is always visible and online.
Keys, focus and the toasts' markup are the UI's, so they are not in it.

## Security notes

- **No identifiers reach the page beyond the staff API's own.** The hub shows a person as the first 8 characters of their opaque
  ref and never the full ref. It shows a reported person's handle (staff only, from the queue) and a reporter's handle where a report recorded one (the case's Who reported list), else their tag.
- **The full person ref is in the link.** The page shows only the 8 character tag, but a link to a person (`#/people/:ref`) has to
  carry the whole ref, because the server route needs it. It is staff-only, like the queue, but the address bar, the history and the
  paths `onNavigate` receives all hold it, so do not forward those to analytics.
- **The case shows chat as typed, with blocked words hidden by default.** The excerpt is for staff: it holds the raw lines and the
  reporter's note. Blocked words are hidden until a moderator shows them (and never put in a screen-reader label). That is for the
  moderator's sake, not a privacy boundary: the raw text is in the answer the hub already has. What a player sees is only the lines the moderator chose for them, as the server masks them.
- **Polling.** Each open tab asks `GET /changes` every 5 seconds (30 while hidden). It is one cheap read with no audit row; allow for
  it in any rate limit. Claims and the viewing hint write no audit row (a senior's takeover does); viewing is in memory on the
  server process, so behind several processes a moderator sees only the viewers that reached the same one.
- **The queue shows staff names.** Who holds or views a case is a staff actor from your `authorize` hook (an email shows as the part
  before the `@`). It is shown to staff only; players never see it.
- **Opening a report is an audited read.** The Overview and the queue are built from the queue list alone and never open a single
  report, so no `report.view` row names a report just because someone looked at the Overview.
- **Authorization stays on the server.** The hub hides what the role cannot use, but the server still refuses it (403). Mount the
  staff routes behind your own login (`authorize` in `@chatwarden/http`). A 401 or 403 from `GET /me` shows a plain message.
- **No caching of staff answers.** The kit sends `cache-control: no-store` on every staff response; keep that through your proxy.
- **Content-Security-Policy.** Nothing is injected at run time. Allow the stylesheet file and, if the hub calls another origin,
  that origin in `connect-src`.
- **Blocked words are not in the page until shown.** The Terms and Blocked screens do not put a term or a blocked line in the markup, a label or a screen-reader
  name until a moderator shows it. That is for the moderator's sake, not a privacy boundary: the words are in the answer the hub already has.
- **Opening Blocked is an audited read.** It writes one `blocked.view` each time it opens and each time the window changes. Term text needs `terms.read`
  (without it the term column says so). Add exception and View term pass a handoff in memory, never in the address.
- **Server text is not echoed.** Error messages come from the hub's own catalog, not from the response body.

## Links

- [Apache-2.0 license](https://github.com/hainix/chatwarden/blob/main/LICENSE)
- [Staff API routes](https://github.com/hainix/chatwarden/tree/main/packages/http#the-routes)
- [Source and other packages](https://github.com/hainix/chatwarden)
- [Issues](https://github.com/hainix/chatwarden/issues)
