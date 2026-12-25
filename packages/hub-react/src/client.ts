import type { FilterSettings } from '@chatwarden/core';
import type { Transport, TransportRequest, TransportResponse } from './transport.js';
import type {
  SettleLaneView,
  SettleStatusView,
  AiReadAgainResult,
  AppealDecided,
  AppealDecisionInput,
  AppealDetail,
  AppealRow,
  AppealStats,
  AutomationInput,
  ErasePreviewView,
  ErasureReceiptView,
  EvidenceBundleView,
  HoldCodeView,
  PrivacyExportView,
  PrivacyStatementView,
  AiActingInput,
  AiActingState,
  AiActingStep,
  AiActionsPage,
  AiGatesView,
  AiStatusView,
  BlockedDays,
  BlockedLine,
  BlockedName,
  CloseGapInput,
  CommunityApplied,
  CommunityRule,
  CommunityStatus,
  DecideInput,
  DecideResult,
  DismissOpenInput,
  DismissOpenResult,
  ReportComment,
  ReportMarkResult,
  ExceptionInput,
  ExceptionPatch,
  FilterCheckView,
  FilterStatsView,
  FilterTestView,
  GapRow,
  GuideSection,
  ListAppealsQuery,
  ListAuditQuery,
  InsightsView,
  GameChatView,
  GameRecordView,
  GameSummaryRow,
  ListGamesQuery,
  PersonLinksView,
  ContextRow,
  RoomMode,
  RoomRow,
  ListReportsQuery,
  ListSanctionsQuery,
  Me,
  Page,
  PersonHistory,
  PolicyDocs,
  PolicyFormat,
  PolicyLayer,
  PolicySamples,
  PolicySaved,
  GameKind,
  SetupState,
  PolicySection,
  PolicyState,
  ReportDetail,
  ReportSummary,
  SanctionInput,
  SanctionRow,
  AuditItem,
  Changes,
  ClaimResult,
  ConductLevel,
  NextCase,
  Reason,
  ReportCategory,
  ShareInput,
  ReportInput,
  ShareState,
  Suggestion,
  SuggestInput,
  TermDetail,
  TermInput,
  TermPatch,
  TermsList,
  TextVerdict,
} from './types.js';

/**
 * Why a call to the staff API failed. `status` is the HTTP status, or 0 when no answer arrived. `code` is the kit's error code
 * (`forbidden`, `not_found`, `already_decided`, ...), `network` for a dropped connection, `bad_response` for an answer that is
 * not the shape the hub expects, `unexpected` for anything else, and `http_<status>` when the body is not a kit error.
 * `retryAfter` is the seconds from a `retry-after` header (a 429). A `claimed` error (409: another moderator is handling the
 * case) also says who (`heldBy`) and until when (`heldUntil`, epoch ms).
 */
export class HubError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number | undefined;
  readonly heldBy: string | undefined;
  readonly heldUntil: number | undefined;
  /** For a 400 `invalid_profile`: the field the kit refused, as the kit names it (`layer.ladder[2].high.durationMs`). */
  readonly path: string | undefined;

  constructor(init: { status: number; code: string; message: string; retryAfter?: number; heldBy?: string; heldUntil?: number; path?: string }) {
    super(init.message);
    this.name = 'HubError';
    this.status = init.status;
    this.code = init.code;
    this.retryAfter = init.retryAfter;
    this.heldBy = init.heldBy;
    this.heldUntil = init.heldUntil;
    this.path = init.path;
  }
}

/**
 * A `HubError` as is; anything else (a bug in the caller's code, say) becomes status 0, code `unexpected`.
 */
export function toHubError(e: unknown): HubError {
  if (e instanceof HubError) return e;
  return new HubError({ status: 0, code: 'unexpected', message: e instanceof Error ? e.message : 'Something went wrong.' });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function retryAfterOf(headers: Record<string, string>): number | undefined {
  const raw = headers['retry-after'];
  return raw !== undefined && /^\d{1,9}$/.test(raw) ? Number(raw) : undefined;
}

function errorOf(res: TransportResponse): HubError {
  const b = res.body;
  const retryAfter = retryAfterOf(res.headers);
  const rest = retryAfter === undefined ? {} : { retryAfter };
  if (isObject(b) && typeof b.error === 'string' && typeof b.message === 'string') {
    const held =
      b.error === 'claimed'
        ? { ...(typeof b.by === 'string' ? { heldBy: b.by } : {}), ...(typeof b.until === 'number' ? { heldUntil: b.until } : {}) }
        : {};
    const where = typeof b.path === 'string' ? { path: b.path } : {};
    return new HubError({ status: res.status, code: b.error, message: b.message, ...rest, ...held, ...where });
  }
  // A proxy's HTML page, or an empty body: say the status, never echo the body.
  return new HubError({ status: res.status, code: `http_${res.status}`, message: `The server answered with status ${res.status}.`, ...rest });
}

/** What `request` hands back for a body: JSON objects only unless the caller asks for text. */
async function send(transport: Transport, req: TransportRequest): Promise<TransportResponse> {
  let res: TransportResponse;
  try {
    res = await transport(req);
  } catch (e) {
    throw new HubError({ status: 0, code: 'network', message: e instanceof Error && e.name === 'AbortError' ? 'The request was cancelled.' : 'Could not reach the server.' });
  }
  if (res.status < 200 || res.status > 299) throw errorOf(res);
  return res;
}

/** The query without its undefined entries, so a call with no filter sends no query at all. */
const q = (query: Record<string, string | number | undefined>): Record<string, string | number> =>
  Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined)) as Record<string, string | number>;
const enc = encodeURIComponent;

export interface HubClient {
  // The signed-in staff member
  /** `GET /me`: who is calling and what their role may do. */
  me(): Promise<Me>;

  // Reports
  /** `GET /reports`: the queue, newest first, as summaries. */
  listReports(query?: ListReportsQuery): Promise<Page<ReportSummary>>;
  /** `GET /reports/:id`: one report with evidence, history and the ladder's suggestion. Audited. */
  getReport(id: string, options?: { level?: ConductLevel }): Promise<ReportDetail>;
  /** `POST /reports/:id/suggest`: the suggestion for another conduct level, rule or person on the report. */
  suggest(id: string, input: SuggestInput): Promise<Suggestion>;
  /** `POST /reports/:id/decide`: decide the report. A replay of the same decision applies nothing twice. */
  decide(id: string, input: DecideInput, options?: { keepalive?: boolean }): Promise<DecideResult>;
  /**
   * `POST /reports/:id/urgent` (needs `reports.urgent`, a moderator's by default): mark an open report urgent or not urgent. Rejects with `not_found` (404) or `already_decided` (409).
   */
  setUrgent(id: string, on: boolean): Promise<ReportMarkResult>;
  /** `POST /reports/:id/reopen` (needs `reports.decide`): open a report that was settled automatically. Rejects with `not_settled` (409) for any other. */
  reopenReport(id: string): Promise<{ ok: true }>;
  /** `GET /settle` (needs `policy.read`): where automatic settling stands. */
  settleStatus(): Promise<SettleStatusView>;
  /** `POST /settle/:lane` (the owner's): `off`, `trial` or `on`. Rejects with `settle_not_ready` (409) while the AI lane has not earned `on`. */
  setSettleLane(lane: SettleLaneView['lane'], mode: SettleLaneView['mode']): Promise<SettleStatusView>;
  /** `POST /settle/:lane/pause` (needs `ai.pause`). */
  pauseSettleLane(lane: SettleLaneView['lane']): Promise<SettleStatusView>;
  /** `POST /settle/:lane/resume` (the owner's). */
  resumeSettleLane(lane: SettleLaneView['lane']): Promise<SettleStatusView>;
  /**
   * `POST /reports/:id/handoff` (needs `reports.handoff`): mark the case as passed to the game's safety team (who and when, the first mark only). It honours the claim like a decision:
   * `takeOver: true` (a senior's) moves another moderator's claim. Rejects with `claimed` (409), `not_found` (404) or `already_decided` (409). It contacts no one.
   */
  handoff(id: string, options?: { takeOver?: boolean }): Promise<ReportMarkResult>;
  /**
   * `POST /reports/:id/comments` (needs `reports.comment`; 404 with `desk.workflow` off): add a staff comment of 1 to 500 characters (at most 50 entries a report). Never claim-gated.
   * Rejects with `invalid_request` (400), `not_found` (404) or `comment_limit` (409).
   */
  addComment(id: string, text: string): Promise<{ comment: ReportComment }>;
  /**
   * `DELETE /reports/:id/comments/:cid` (needs `reports.comment`): remove a comment (its author, or a senior). Another moderator's and an unknown id are the same `not_found`.
   */
  removeComment(id: string, commentId: string): Promise<ReportMarkResult>;
  /**
   * `POST /reports/:id/escalate` (needs `reports.escalate`): ask a senior or the owner for a second look, with an optional note that joins the thread. An owner asks no one (`forbidden`).
   * Rejects with `invalid_request`, `not_found`, `already_decided` or `forbidden`.
   */
  escalate(id: string, input: { to: 'senior' | 'owner'; note?: string }): Promise<ReportMarkResult>;
  /**
   * `DELETE /reports/:id/escalate` (needs `reports.escalate`): "Looked at": clear the ask (the asker, or anyone at or above the role asked; else `forbidden`).
   */
  clearEscalation(id: string): Promise<ReportMarkResult>;
  /**
   * `GET /insights?days` (needs `insights.read`; 404 with `desk.insights` off): the team's numbers over 7, 30 (the default) or 90 days. Counts and times only: never a person, a
   * staff member or any text. A median that is not there yet is `null`.
   */
  insights(days?: 7 | 30 | 90): Promise<InsightsView>;
  /**
   * `GET /rooms` (needs `rooms.read`): the rooms this server process knows (seated players, or a mode set), up to 500, the most seated first. No seat id and no handle.
   */
  rooms(): Promise<{ rooms: RoomRow[] }>;
  /**
   * `GET /policy/contexts` (needs `policy.read`; 403 for a scoped caller): the room contexts the profile declares, as `{ name, label, overrides }` (the sections each sets, names only). They are declared in code, so the hub
   * only lists them and shows the label of a case's room.
   */
  contexts(): Promise<{ contexts: ContextRow[] }>;
  /**
   * `POST /rooms/:room/mode` (needs `rooms.manage`): put the room in `normal` (at once), `locked` or `emergency` (each ends by itself after `forMs`, 60 000 to 86 400 000, else the profile's default).
   * Rejects with `invalid_mode`, `invalid_value` or `invalid_request` (400). A mode is never a sanction.
   */
  setRoomMode(room: string, mode: RoomMode, forMs?: number): Promise<{ mode: RoomMode; since: number | null; until: number | null }>;
  /**
   * `POST /rooms/:room/lines/:line/retract` (needs `rooms.manage`): take a delivered line back for everyone, keeping it as evidence; `allFromAuthor` takes back every delivered line of its author still in the
   * evidence buffer too. Answers how many were taken back; 404 `not_found` for a line that is too old or gone. Not a sanction.
   */
  retractLine(room: string, line: string, options?: { allFromAuthor?: boolean }): Promise<{ count: number }>;
  /**
   * `GET /games` (needs `games.view`; scope-aware): the game lookup, newest first, by `room` (a room id), `person` (a staff ref), `from` and `to` (epoch ms, inclusive on the start time) and `limit` (1 to 100, default 50).
   * Summaries only: counts, no people. Rejects with `invalid_query` (400) for a bad value.
   */
  games(query?: ListGamesQuery): Promise<{ games: GameSummaryRow[] }>;
  /**
   * `GET /games/:id` (needs `games.view`; scope-aware; audited `game.view`): one game record, the seats (by `person`, the staff ref) and the timeline. 404 `not_found` for an unknown, purged or out-of-scope game.
   */
  game(id: string): Promise<{ game: GameRecordView }>;
  /**
   * `GET /games/:id/chat/:snap` (needs `games.view`; scope-aware; audited `game.view`): the chat a record kept at a removal or a vote start. `snap` must be a snapshot id the game's own timeline names on a `removed` or
   * `vote_started` event (its `snapshot`); any other id is 404 `not_found`.
   */
  gameChat(id: string, snap: string): Promise<{ chat: GameChatView }>;
  /** `GET /people/:ref/games` (needs `games.view`; scope-aware): the person's recent games (a chair they left included), newest first, as summaries. `limit` 1 to 100, default 50. */
  personGames(ref: string, options?: { limit?: number }): Promise<{ games: GameSummaryRow[] }>;
  /** `GET /people/:ref/links` (needs `history.read`, audited): how many accounts and devices the kit has linked to the person, as counts only. */
  personLinks(ref: string): Promise<PersonLinksView>;
  /**
   * `POST /reports/dismiss-open` (needs `reports.decide.bulk`): dismiss every open report about one person, or from one reporter, as "nothing
   * wrong here" (the kit's standard reason; a sweep never takes one). Retrying is safe: a closed report counts as `replayed`.
   */
  dismissOpen(input: DismissOpenInput, options?: { keepalive?: boolean }): Promise<DismissOpenResult>;

  // The AI (levels 1 and 2)
  /**
   * `POST /reports/:id/ai/read` (needs `reports.decide`): ask for the read again. `ready` carries the read when nothing changed (no call is
   * made); `pending` means one was queued, so read the case again in a moment. Rejects with `ai_off`, `ai_final` (409), `ai_budget` (429),
   * `rate_limited` (429) or `ai_unavailable` (503, with `retryAfter` seconds).
   */
  readAgain(id: string): Promise<AiReadAgainResult>;
  /** `GET /ai/status` (needs `policy.read`, audited like the settings): the state, today's reads and spend, and the casebook counts. */
  aiStatus(): Promise<AiStatusView>;
  /**
   * `GET /ai/gates` (needs `policy.read`, audited like the settings): the gate table's data. Read it when the table is opened, not on a timer. 404 from a server
   * before 0.1.13. Nothing in the answer lets the AI act: acting does not exist in this release.
   */
  aiGates(): Promise<AiGatesView>;
  /** `GET /ai/acting` (needs `policy.read`, audited like the settings): where acting stands (the mode, paused, the days of shadow and what it would have done). 404 from a server before 0.1.14. */
  aiActing(): Promise<AiActingState>;
  /**
   * `POST /ai/acting/shadow|start|pause|resume|off`: one step. `shadow`, `start`, `resume` and `off` are the owner's and fixed in the server's code; `pause` needs `ai.pause`. `shadow` from `off` and `start` take
   * `{ confirm: 'ACT', reason }`, the others `{ reason }`. The server checks the word and the role again. 409 `wrong_state`, `no_appeals`, `ai_level`, `acting_unavailable`; 400 `invalid_request`. In this
   * release no step applies anything to a player.
   */
  aiActingStep(step: AiActingStep, input: AiActingInput): Promise<AiActingState>;
  /** `GET /ai/actions` (needs `ai.review`): what the AI did or, in shadow, would have done, newest first. Pass `next` back as `cursor` for the following page. */
  aiActions(query?: { state?: 'shadow' | 'all'; limit?: number; cursor?: string }): Promise<AiActionsPage>;
  /** `POST /reports/:id/ai/dont-teach` (needs `reasons.write`): the decided case's example text is never used to teach the AI again. 404 when it has none. */
  dontTeach(id: string): Promise<{ ok: true }>;

  // People and sanctions
  /** `GET /people/:ref/history`. */
  personHistory(ref: string, options?: { limit?: number }): Promise<PersonHistory>;
  /** `GET /sanctions`: every person's sanctions, newest first. */
  listSanctions(query?: ListSanctionsQuery): Promise<Page<SanctionRow>>;
  /** `POST /sanctions`: a direct sanction. */
  applySanction(input: SanctionInput): Promise<{ groupId: string; refCode: string }>;
  /** `POST /sanctions/:groupId/revoke`. */
  revokeSanction(groupId: string, reason: string): Promise<{ ok: true }>;

  // Appeals (needs `features.appeals` and `appeals.read`; every route is a 404 while appeals are off)
  /** `GET /appeals`: the inbox, oldest first, `open` unless asked. No statement is in a list. */
  appeals(query?: ListAppealsQuery): Promise<Page<AppealRow>>;
  /** `GET /appeals/:id`: one appeal in full, the player's statement included. Audited. */
  appeal(id: string): Promise<{ appeal: AppealDetail }>;
  /**
   * `POST /appeals/:id/decide` (needs `appeals.decide`): keep the decision, make it lighter (`to`) or remove it, with a private reason. Rejects with
   * `already_decided`, `same_decider` or `gone` (409), `duration_not_offered` or another 400 for a `to` the profile does not allow.
   */
  decideAppeal(id: string, input: AppealDecisionInput): Promise<AppealDecided>;
  /** `GET /appeals/stats`: the per-rule counts over the last 30, 90 (default) or 365 days. Audited. */
  appealStats(options?: { days?: 30 | 90 | 365 }): Promise<AppealStats>;

  // Names
  /**
   * `POST /people/:ref/rename` (needs `sanctions.apply`, and `features.renames`): ask the player for a new name, with no sanction. The reason is checked
   * and kept by the audit trail only. Rejects with `pending_rename` (409) while one is waiting, `claimed` (409) like a sanction.
   */
  rename(ref: string, input: { reason: string; rule: number; takeOver?: boolean; entity?: { kind: string; ref: string } }): Promise<{ ok: true }>;
  /**
   * `PUT /people/:id/automation` (needs `automation.write`, a senior's by default): mark a person "do not automate" with one of the closed reason codes, or clear the mark.
   * Rejects with 403 below the role, 400 for a code the server does not know, 404 for an unknown person or a store that cannot keep the mark.
   */
  setAutomation(person: string, input: AutomationInput): Promise<{ ok: true }>;

  // Privacy requests and legal hold (0.2.0). The owner's routes (fixed on the server); the hub only offers them to the owner and reads the answer.
  /** `POST /privacy/find`: the person's ref for an account id, or `{ ref: null }`. Creates no one. Owner only. */
  privacyFind(accountId: string): Promise<{ ref: string | null }>;
  /** `GET /people/:ref/privacy/export`: the export of one person. The route audits before it answers, so a failed audit rejects and nothing is returned. Owner only. */
  privacyExport(ref: string): Promise<PrivacyExportView>;
  /** `POST /people/:ref/privacy/erase`: with `dryRun` the preview (nothing written), otherwise the receipt. `confirm` must be the person's ref. Owner only. */
  privacyErase(ref: string, input: { keep: 'safety' | 'none'; confirm: string; dryRun?: boolean }): Promise<ErasePreviewView | ErasureReceiptView>;
  /** `GET /privacy/statement`: what the kit keeps and for how long. Owner only. */
  privacyStatement(): Promise<PrivacyStatementView>;
  /** `PUT /reports/:id/hold` (needs `legal.hold`, a senior's by default): hold a report for one of the closed codes. 409 `already_held`. */
  holdReport(id: string, code: HoldCodeView): Promise<{ ok: true }>;
  /** `DELETE /reports/:id/hold`: release a hold. Owner only. */
  releaseHold(id: string): Promise<{ ok: true }>;
  /** `GET /reports/:id/bundle` (owner only): the report's evidence bundle, signed when the kit has a `bundleSecret`. Account ids only with `accounts: true`. The route audits before it answers. */
  reportBundle(id: string, options?: { accounts?: boolean }): Promise<EvidenceBundleView>;

  // Rule gaps
  /** `GET /gaps`. */
  listGaps(): Promise<{ items: GapRow[] }>;
  /** `POST /gaps/:groupId/close` (owner). */
  closeGap(groupId: string, input: CloseGapInput): Promise<{ ok: true }>;

  // Terms and exceptions
  /** `GET /terms`. */
  listTerms(): Promise<TermsList>;
  /** `POST /terms/check`: a dry run of a new term. */
  checkTerm(input: { term: string; language: string; matchMode?: 'word' | 'segment' | 'contains' }): Promise<{ hits: string[]; matchMode?: 'segment' | 'contains' }>;
  /** `GET /filters/stats?days=` (needs `filters.read`): what the chat filters did over the last 7 or 30 days. */
  filterStats(days: 7 | 30): Promise<FilterStatsView>;
  /** `POST /filters/test` (needs `filters.read`): the verdict for one line under `candidate` (filter settings not saved) or the settings in force. */
  filterTest(input: { text: string; candidate?: FilterSettings }): Promise<FilterTestView>;
  /** `POST /filters/check` (needs `filters.read`): `candidate` over the adopter's recent lines. */
  filterCheck(input: { candidate: FilterSettings }): Promise<FilterCheckView>;
  /** `POST /terms/test`: would the live list block this line? */
  testText(text: string): Promise<{ verdict: TextVerdict; termId: string | null }>;
  /** `POST /terms`. */
  addTerm(input: TermInput): Promise<{ id: string }>;
  /** `PATCH /terms/:id`. */
  updateTerm(id: string, patch: TermPatch): Promise<{ ok: true }>;
  /** `POST /terms/:id/active`. */
  setTermActive(id: string, active: boolean): Promise<{ ok: true }>;
  /** `POST /exceptions`. */
  addException(input: ExceptionInput): Promise<{ id: string }>;
  /** `PATCH /exceptions/:id`. */
  updateException(id: string, patch: ExceptionPatch): Promise<{ ok: true }>;
  /** `POST /exceptions/:id/active`. */
  setExceptionActive(id: string, active: boolean): Promise<{ ok: true }>;

  // The shared term list (K7; needs `community` on the server, otherwise every one of these is a 404)
  /** `GET /community`: the state of the shared list. */
  community(): Promise<CommunityStatus>;
  /** `POST /community/refresh`: check now. */
  refreshCommunity(): Promise<CommunityStatus>;
  /** `POST /community/apply`: apply the verified version (an owner). */
  applyCommunity(): Promise<CommunityApplied>;
  /** `GET /terms/:id`: one row, a hidden community row too. */
  getTerm(id: string): Promise<TermDetail>;
  /** `POST /terms/lookup`: the row for an exact word. The word is in the body, never the address. */
  lookupTerm(word: string): Promise<TermDetail>;
  /** `POST /terms/:id/share`: send one term of the adopter's own to the community list. */
  shareTerm(id: string, input: ShareInput): Promise<{ status: 'received' | 'known' | 'duplicate' }>;
  /** `POST /terms/:id/report`: report a problem with a term of the community list (a term id and a closed kind; never the word). */
  reportTerm(id: string, input: ReportInput): Promise<{ status: 'received' }>;
  /** `GET /terms/:id/share`: where the last share of this term stands, or null when it was never shared. */
  shareStatus(id: string): Promise<ShareState | null>;

  // The team: claims, take next, viewing, the change token, saved reasons
  /** `GET /changes`: the token for the queue and claims, and whether it differs from `since`. One cheap read. */
  changes(since?: string): Promise<Changes>;
  /** `POST /cases/:ref/claim`: claim an open case, or beat your own claim (a heartbeat). A 409 `claimed` says who holds it. */
  claimCase(person: string, options?: { takeOver?: boolean }): Promise<ClaimResult>;
  /** `POST /cases/:ref/release`: release your own claim. `released` is false when there was nothing of yours to release. */
  releaseCase(person: string): Promise<{ released: boolean }>;
  /**
   * `POST /cases/next`: claim and return the oldest open case nobody holds, or `{ case: null }`. `reason` limits it to cases with an open report
   * that gave that reason id (`null`: gave none); `category` still works and is deprecated, since the reason is what a reporter chose.
   */
  takeNext(options?: { category?: ReportCategory; reason?: string | null }): Promise<{ case: NextCase | null }>;
  /** `POST /cases/:ref/viewing`: say you have the case open (a hint for 30 seconds); answers who else has. */
  viewing(person: string): Promise<{ viewers: string[] }>;
  /** `GET /reasons`: the saved reasons, switched-off ones included. */
  listReasons(): Promise<{ reasons: Reason[] }>;
  /** `POST /reasons` (senior). */
  addReason(input: { label: string; text: string }): Promise<{ reason: Reason }>;
  /** `PATCH /reasons/:id` (senior). */
  updateReason(id: string, patch: { label?: string; text?: string }): Promise<{ reason: Reason }>;
  /** `POST /reasons/:id/active` (senior). */
  setReasonActive(id: string, active: boolean): Promise<{ reason: Reason }>;

  // Blocked lines, policy, audit
  /** `GET /blocked`: the lines the term filter refused (default the last 7 days). */
  listBlocked(options?: { days?: BlockedDays }): Promise<{ items: BlockedLine[] }>;
  /** `GET /blocked?source=name` (needs `blocked.read`): the blocked names kept as evidence (`names.keepBlocked`), default the last 7 days. Empty (still 200) when none was kept. */
  listBlockedNames(options?: { days?: BlockedDays }): Promise<{ items: BlockedName[] }>;
  /** `GET /policy`: the profile, rules and generated documents. */
  policy(options?: { format?: PolicyFormat; omit?: readonly GuideSection[] }): Promise<PolicyDocs>;
  /**
   * `GET /policy/rules` (0.2.0): the Community Rules alone, for a scoped moderator, who cannot read `GET /policy` and needs the list to act on a case. A caller with no scope may use it too (it needs `policy.read` for them).
   * Read-only; no profile and no documents.
   */
  rules(): Promise<{ rules: CommunityRule[] }>;
  /** `GET /audit` (senior). */
  listAudit(query?: ListAuditQuery): Promise<Page<AuditItem>>;

  // The steps and ladder
  /** `GET /policy/profile`: the profile in force, the one in code, the saved layer and its version. Audited on every call: read it once, not on a timer. */
  policyProfile(): Promise<PolicyState>;
  /** `PUT /policy/profile` (owner): replace the whole saved layer. A stale `version` is a 409 `conflict`; a layer the kit refuses is a 400 `invalid_profile` with a `path`. */
  savePolicyProfile(input: { layer: PolicyLayer; version: number; reason: string }): Promise<PolicySaved>;
  /** `POST /policy/profile/preview`: what a layer would suggest for sample records, saving nothing. `rule` is a Community Rule number. */
  previewPolicyProfile(input: { layer: PolicyLayer; rule?: number }): Promise<{ samples: PolicySamples }>;
  /** `DELETE /policy/profile` (owner): reset one section, or everything. Always give a `reason`. */
  resetPolicyProfile(input: { section?: PolicySection; reason: string; version?: number }): Promise<PolicySaved>;

  // The first-run setup (0.2.2), owner only
  /** `GET /setup` (owner): whether to offer the first-run panel, the version to apply against, and what each kind of game would set up (empty once `show` is false). */
  setup(): Promise<SetupState>;
  /** `POST /setup/dismiss` (owner): "Keep the current ones". The panel is not offered again; no setting changes. */
  dismissSetup(): Promise<{ ok: true; show: false; dismissedAt: number; persists: boolean }>;
  /** `POST /setup/apply` (owner): save the recommendation for a kind of game. Answers like `savePolicyProfile`; a stale `version` is a 409 `conflict`. */
  applySetup(input: { game: GameKind; version: number }): Promise<PolicySaved>;
}


/**
 * The hub's view of the staff API: one method per route, each resolving with the parsed answer or rejecting with a
 * {@link HubError}. It knows nothing about how the call travels: that is the {@link Transport}.
 */
export function createHubClient(transport: Transport): HubClient {
  const call = async <T>(req: TransportRequest): Promise<T> => {
    const res = await send(transport, req);
    if (!isObject(res.body)) throw new HubError({ status: res.status, code: 'bad_response', message: 'The server answered with something the hub cannot read.' });
    return res.body as T;
  };
  const get = <T>(path: string, query?: Record<string, string | number | undefined>) => call<T>({ method: 'GET', path, ...(query === undefined ? {} : { query }) });
  const post = <T>(path: string, body: unknown, extra: { keepalive?: boolean } = {}) =>
    call<T>({ method: 'POST', path, body, ...(extra.keepalive === true ? { keepalive: true } : {}) });
  const patch = <T>(path: string, body: unknown) => call<T>({ method: 'PATCH', path, body });

  return {
    me: () => get<Me>('/me'),

    listReports: (query = {}) =>
      get<Page<ReportSummary>>('/reports', q({ status: query.status, reason: query.reason === null ? 'none' : query.reason, urgent: query.urgent === true ? '1' : undefined, settled: query.settled === true ? '1' : undefined, cursor: query.cursor, limit: query.limit })),
    getReport: (id, options = {}) => get<ReportDetail>(`/reports/${enc(id)}`, q({ level: options.level })),
    suggest: (id, input) => post<Suggestion>(`/reports/${enc(id)}/suggest`, input),
    decide: (id, input, options = {}) => post<DecideResult>(`/reports/${enc(id)}/decide`, input, options),
    reopenReport: (id) => post<{ ok: true }>(`/reports/${enc(id)}/reopen`, undefined),
    settleStatus: () => get<SettleStatusView>('/settle'),
    setSettleLane: (lane, mode) => post<SettleStatusView>(`/settle/${lane}`, { mode }),
    pauseSettleLane: (lane) => post<SettleStatusView>(`/settle/${lane}/pause`, undefined),
    resumeSettleLane: (lane) => post<SettleStatusView>(`/settle/${lane}/resume`, undefined),
    setUrgent: (id, on) => post<ReportMarkResult>(`/reports/${enc(id)}/urgent`, { on }),
    handoff: (id, options = {}) => post<ReportMarkResult>(`/reports/${enc(id)}/handoff`, options.takeOver === true ? { takeOver: true } : undefined),
    addComment: (id, text) => post<{ comment: ReportComment }>(`/reports/${enc(id)}/comments`, { text }),
    removeComment: (id, commentId) => call<ReportMarkResult>({ method: 'DELETE', path: `/reports/${enc(id)}/comments/${enc(commentId)}` }),
    escalate: (id, input) => post<ReportMarkResult>(`/reports/${enc(id)}/escalate`, { to: input.to, ...(input.note === undefined ? {} : { note: input.note }) }),
    clearEscalation: (id) => call<ReportMarkResult>({ method: 'DELETE', path: `/reports/${enc(id)}/escalate` }),
    insights: (days) => get<InsightsView>('/insights', q({ days })),
    rooms: () => get<{ rooms: RoomRow[] }>('/rooms'),
    contexts: () => get<{ contexts: ContextRow[] }>('/policy/contexts'),
    setRoomMode: (room, mode, forMs) => post(`/rooms/${enc(room)}/mode`, { mode, ...(forMs === undefined ? {} : { forMs }) }),
    retractLine: (room, line, options = {}) => post<{ count: number }>(`/rooms/${enc(room)}/lines/${enc(line)}/retract`, options.allFromAuthor === true ? { allFromAuthor: true } : undefined),
    games: (query = {}) => get<{ games: GameSummaryRow[] }>('/games', q({ room: query.room, person: query.person, from: query.from, to: query.to, limit: query.limit })),
    game: (id) => get<{ game: GameRecordView }>(`/games/${enc(id)}`),
    gameChat: (id, snap) => get<{ chat: GameChatView }>(`/games/${enc(id)}/chat/${enc(snap)}`),
    personGames: (ref, options = {}) => get<{ games: GameSummaryRow[] }>(`/people/${enc(ref)}/games`, q({ limit: options.limit })),
    personLinks: (ref) => get<PersonLinksView>(`/people/${enc(ref)}/links`),
    dismissOpen: (input, options = {}) => post<DismissOpenResult>('/reports/dismiss-open', input, options),
    readAgain: (id) => post<AiReadAgainResult>(`/reports/${enc(id)}/ai/read`, undefined),
    aiStatus: () => get<AiStatusView>('/ai/status'),
    aiGates: () => get<AiGatesView>('/ai/gates'),
    aiActing: () => get<AiActingState>('/ai/acting'),
    aiActingStep: (step, input) => post<AiActingState>(`/ai/acting/${step}`, input),
    aiActions: (query = {}) => get<AiActionsPage>('/ai/actions', q({ state: query.state, limit: query.limit, cursor: query.cursor })),
    dontTeach: (id) => post<{ ok: true }>(`/reports/${enc(id)}/ai/dont-teach`, undefined),

    appeals: (query = {}) => get<Page<AppealRow>>('/appeals', q({ status: query.status, cursor: query.cursor, limit: query.limit })),
    appeal: (id) => get<{ appeal: AppealDetail }>(`/appeals/${enc(id)}`),
    decideAppeal: (id, input) => post<AppealDecided>(`/appeals/${enc(id)}/decide`, input),
    appealStats: (options = {}) => get<AppealStats>('/appeals/stats', q({ days: options.days })),
    rename: (ref, input) => post<{ ok: true }>(`/people/${enc(ref)}/rename`, input),
    setAutomation: (person, input) => call<{ ok: true }>({ method: 'PUT', path: `/people/${enc(person)}/automation`, body: input }),
    privacyFind: (accountId) => post<{ ref: string | null }>('/privacy/find', { accountId }),
    privacyExport: (ref) => get<PrivacyExportView>(`/people/${enc(ref)}/privacy/export`),
    privacyErase: (ref, input) => post<ErasePreviewView | ErasureReceiptView>(`/people/${enc(ref)}/privacy/erase`, input),
    privacyStatement: () => get<PrivacyStatementView>('/privacy/statement'),
    holdReport: (id, code) => call<{ ok: true }>({ method: 'PUT', path: `/reports/${enc(id)}/hold`, body: { code } }),
    releaseHold: (id) => call<{ ok: true }>({ method: 'DELETE', path: `/reports/${enc(id)}/hold` }),
    reportBundle: (id, options) => get<EvidenceBundleView>(`/reports/${enc(id)}/bundle`, options?.accounts === true ? { accounts: '1' } : undefined),

    personHistory: (ref, options = {}) => get<PersonHistory>(`/people/${enc(ref)}/history`, q({ limit: options.limit })),
    listSanctions: (query = {}) => get<Page<SanctionRow>>('/sanctions', q({ cursor: query.cursor, limit: query.limit, source: query.source })),
    applySanction: (input) => post<{ groupId: string; refCode: string }>('/sanctions', input),
    revokeSanction: (groupId, reason) => post<{ ok: true }>(`/sanctions/${enc(groupId)}/revoke`, { reason }),

    listGaps: () => get<{ items: GapRow[] }>('/gaps'),
    closeGap: (groupId, input) => post<{ ok: true }>(`/gaps/${enc(groupId)}/close`, input),

    listTerms: () => get<TermsList>('/terms'),
    checkTerm: (input) => post<{ hits: string[]; matchMode?: 'segment' | 'contains' }>('/terms/check', input),
    testText: (text) => post<{ verdict: TextVerdict; termId: string | null }>('/terms/test', { text }),
    filterStats: (days) => get<FilterStatsView>('/filters/stats', q({ days })),
    filterTest: (input) => post<FilterTestView>('/filters/test', input),
    filterCheck: (input) => post<FilterCheckView>('/filters/check', input),
    addTerm: (input) => post<{ id: string }>('/terms', input),
    updateTerm: (id, p) => patch<{ ok: true }>(`/terms/${enc(id)}`, p),
    setTermActive: (id, active) => post<{ ok: true }>(`/terms/${enc(id)}/active`, { active }),
    addException: (input) => post<{ id: string }>('/exceptions', input),
    updateException: (id, p) => patch<{ ok: true }>(`/exceptions/${enc(id)}`, p),
    setExceptionActive: (id, active) => post<{ ok: true }>(`/exceptions/${enc(id)}/active`, { active }),

    community: () => get<CommunityStatus>('/community'),
    refreshCommunity: () => post<CommunityStatus>('/community/refresh', undefined),
    applyCommunity: () => post<CommunityApplied>('/community/apply', undefined),
    getTerm: (id) => get<TermDetail>(`/terms/${enc(id)}`),
    lookupTerm: (word) => post<TermDetail>('/terms/lookup', { word }),
    shareTerm: (id, input) => post<{ status: 'received' | 'known' | 'duplicate' }>(`/terms/${enc(id)}/share`, input),
    reportTerm: (id, input) => post<{ status: 'received' }>(`/terms/${enc(id)}/report`, input),
    shareStatus: async (id) => {
      const answer = await get<{ status: ShareState['status'] | null; reason?: ShareState['reason'] }>(`/terms/${enc(id)}/share`);
      return answer.status === null ? null : (answer as ShareState);
    },

    changes: (since) => get<Changes>('/changes', q({ since })),
    claimCase: (person, options = {}) => post<ClaimResult>(`/cases/${enc(person)}/claim`, options.takeOver === true ? { takeOver: true } : undefined),
    releaseCase: (person) => post<{ released: boolean }>(`/cases/${enc(person)}/release`, undefined),
    takeNext: (options = {}) => {
      const body = { ...(options.category === undefined ? {} : { category: options.category }), ...(options.reason === undefined ? {} : { reason: options.reason === null ? 'none' : options.reason }) };
      return post<{ case: NextCase | null }>('/cases/next', Object.keys(body).length === 0 ? undefined : body);
    },
    viewing: (person) => post<{ viewers: string[] }>(`/cases/${enc(person)}/viewing`, undefined),
    listReasons: () => get<{ reasons: Reason[] }>('/reasons'),
    addReason: (input) => post<{ reason: Reason }>('/reasons', input),
    updateReason: (id, p) => patch<{ reason: Reason }>(`/reasons/${enc(id)}`, p),
    setReasonActive: (id, active) => post<{ reason: Reason }>(`/reasons/${enc(id)}/active`, { active }),

    listBlocked: (options = {}) => get<{ items: BlockedLine[] }>('/blocked', q({ days: options.days })),
    listBlockedNames: (options = {}) => get<{ items: BlockedName[] }>('/blocked', q({ days: options.days, source: 'name' })),
    policy: (options = {}) => get<PolicyDocs>('/policy', q({ format: options.format, omit: options.omit === undefined || options.omit.length === 0 ? undefined : options.omit.join(',') })),
    rules: () => get<{ rules: CommunityRule[] }>('/policy/rules'),
    policyProfile: () => get<PolicyState>('/policy/profile'),
    savePolicyProfile: (input) => call<PolicySaved>({ method: 'PUT', path: '/policy/profile', body: input }),
    previewPolicyProfile: (input) => post<{ samples: PolicySamples }>('/policy/profile/preview', input),
    resetPolicyProfile: ({ section, ...body }) => call<PolicySaved>({ method: 'DELETE', path: '/policy/profile', ...(section === undefined ? {} : { query: { section } }), body }),
    setup: () => call<SetupState>({ method: 'GET', path: '/setup' }),
    dismissSetup: () => call<{ ok: true; show: false; dismissedAt: number; persists: boolean }>({ method: 'POST', path: '/setup/dismiss', body: {} }),
    applySetup: (input) => call<PolicySaved>({ method: 'POST', path: '/setup/apply', body: input }),
    listAudit: (query = {}) => get<Page<AuditItem>>('/audit', q({ cursor: query.cursor, limit: query.limit, actor: query.actor, action: query.action })),
  };
}

/**
 * Follows `next` until the list ends, joining the pages in order. At most `maxPages` pages (default 20); when it stops early
 * the result's `next` is where to carry on. A cursor that repeats ends the loop, so a server that never finishes cannot hold
 * the page. A failed page rejects: the caller still has what it had before.
 */
export async function fetchAll<T>(
  loadPage: (cursor: string | undefined) => Promise<Page<T>>,
  options: { maxPages?: number } = {},
): Promise<Page<T>> {
  const maxPages = Math.max(1, options.maxPages ?? 20);
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let next: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const got = await loadPage(cursor);
    items.push(...got.items);
    next = got.next;
    if (next === null || seen.has(next)) return { items, next: next !== null && seen.has(next) ? null : next };
    seen.add(next);
    cursor = next;
  }
  return { items, next };
}
