// Core types for @chatwarden/core. Organized by section; later tasks append
// their own sections below.

import type { AiActingMode, AiActingRow } from './ai/acting.js';
import type { AiCellCounts } from './ai/gates.js';
import type { AIExample, AIRead, AISignal } from './ai/types.js';
import type { AppealStatus } from './appeals.js';
import type { AuditListQuery, AuditRow } from './audit.js';
import type { HeldSet, HoldRow } from './legal.js';
import type { LinkRow, LinkSystem } from './links.js';
import type { NameReason } from './names.js';
import type { ErasePlan, ErasureCounts, ErasureRow, SubjectExport } from './privacy.js';
import type { PolicyLayer } from './profile.js';
import type { EvidenceKind } from './evidenceKind.js';
import type { RuleRef } from './rules.js';

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/**
 * Who a chat line or a sanction is attached to, in storable form.
 *
 * `clientKey` is the HASHED client key (an HMAC of the raw key; see
 * {@link Hasher}), never the raw credential. `ipHash` is the hashed IP. The
 * `accountId` is the adopter's own account id, kept as given (it is not a
 * secret and is never hashed). Any of the three is null when absent.
 *
 * None of these values may appear in anything returned to a player.
 */
export interface Identifiers {
  /** HASHED client key, or null. */
  clientKey: string | null;
  /** Raw account id as the adopter supplied it, or null. */
  accountId: string | null;
  /** HASHED IP address, or null. */
  ipHash: string | null;
}

/**
 * Who is speaking, as the adopter hands it over, before any hashing.
 *
 * `clientKey` is RAW here (the browser or client credential); `hashWho`
 * turns it into the hashed `Identifiers.clientKey`. An empty string, a missing
 * value, or an `ip` of `'unknown'` all mean "not known".
 */
export interface RawWho {
  /** RAW client key (a credential: never store or log it). */
  clientKey?: string;
  accountId?: string;
  /**
   * The REAL client address of the connection. Behind a reverse proxy, load balancer or CDN, the socket's
   * address is the proxy's, not the player's: parse `X-Forwarded-For` (or your platform's equivalent) yourself,
   * trusting only the hop you control. If you pass a proxy's address, every player appears under one IP, so
   * one IP sanction would silence them all. Hashed before it is stored; `'unknown'`, empty and null mean not
   * known.
   */
  ip?: string | null;
}

/** Stable id of a canonical subject: prefix `s_` then 22 base64url characters. */
export type SubjectId = string;

// ---------------------------------------------------------------------------
// Clock and hashing
// ---------------------------------------------------------------------------

/** Injected time source. Package code never calls `Date.now()` directly. */
export interface Clock {
  /** Current time, epoch milliseconds. */
  now(): number;
}

/** Keyed one-way hashing for client keys and IP addresses. */
export interface Hasher {
  /** Hash a RAW client key. */
  clientKey(raw: string): string;
  /** Hash a raw IP address. */
  ip(raw: string): string;
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

/**
 * Where components report failures that must not interrupt the caller (for
 * example a background store write). Defaults to `console.warn`. A log line
 * NEVER carries an identifier, hash, subject id, chat text or term: only event
 * names, counts and error class names.
 */
export interface Logger {
  warn(event: string, detail?: Record<string, string | number | boolean>): void;
}

// ---------------------------------------------------------------------------
// Subjects (storage shapes)
// ---------------------------------------------------------------------------

/** Kind of identifier a subject was seen with. */
export type SubjectIdKind = 'account' | 'key' | 'ip';

/** A stored subject. `mergedInto` is set once another subject absorbed it. */
export interface SubjectRecord {
  id: SubjectId;
  /** Epoch ms; the older subject survives a merge. */
  createdAt: number;
  mergedInto: SubjectId | null;
}

/**
 * One identifier seen on one subject. `value` is the account id as given, the
 * HASHED client key, or the hashed IP. A key or account belongs to one
 * subject; an IP may be recorded on several (it never links them).
 */
export interface SubjectIdRecord {
  subjectId: SubjectId;
  kind: SubjectIdKind;
  value: string;
  firstSeen: number;
  lastSeen: number;
}

// ---------------------------------------------------------------------------
// Sanctions (storage shapes)
// ---------------------------------------------------------------------------

/**
 * What a sanction restricts: `chat` (public chat), `area` (public areas:
 * public rooms and matchmaking), `ban` (everything), or
 * `warning` (a recorded warning: it restricts nothing, never refuses at a door
 * and is never in the sanction index; it has no end, so `endsAt === startsAt`), or
 * `note` (the Note outcome: on the record and never punishing. Stored exactly like a warning, but it also
 * tells the player nothing: no notice, no reporter feedback, and it does not move the escalation step).
 */
export type SanctionKind = 'chat' | 'area' | 'ban' | 'warning' | 'note';

/** Who or what imposed a sanction. */
export type Source = 'moderator' | 'auto_filter' | 'coop' | 'api' | 'ai';

/** A sanction row targets a canonical subject, or one hashed IP (a short speed bump). */
export type SanctionTargetType = 'subject' | 'ip';

/**
 * One stored sanction row. A sanction is a GROUP of rows sharing `groupId` and
 * `refCode`: one `subject` row, plus at most one `ip` row. `value` is a subject
 * id or a hashed IP, so a row never leaves the server. `reason` is private.
 */
export interface SanctionRow {
  id: string;
  groupId: string;
  /** `M-` plus 5 characters; the one handle a player may quote to a moderator. */
  refCode: string;
  kind: SanctionKind;
  targetType: SanctionTargetType;
  /** Subject id (target `subject`) or hashed IP (target `ip`). */
  value: string;
  startsAt: number;
  /** Epoch ms the row stops applying (it applies strictly before this); null = permanent. */
  endsAt: number | null;
  reason: string;
  /**
   * The Community Rule the sanction cites, as TEXT: the number (`'1'`..) or `'uncovered'`. Null only on a row
   * written before rules existed. `parseRuleRef` in rules.ts is the one conversion point.
   */
  rule: string | null;
  /** Private moderator note on a rule gap (a moderator sanction under `'uncovered'`); subject row only. */
  gapNote: string | null;
  /** Where that gap stands: `open` until someone makes it a rule (`ruled`) or decides it is not one. */
  gapStatus: 'open' | 'ruled' | 'not_a_rule' | null;
  /**
   * The room (game) the sanction came from, when known: a moderator decision stores the decided report's room. Null
   * for an automatic timeout, a direct `sanctions.apply` that gave none, and every row written before migration 11.
   * Private. Lets the escalation ladder count notes from distinct games.
   */
  roomId: string | null;
  actor: string;
  source: Source;
  automated: boolean;
  /** True when written while sanctions enforcement was off. Informational. */
  pending: boolean;
  /**
   * Epoch ms the group was revoked. Set only by `loadSubjectActions` (revoked rows come back there, flagged); every
   * other load leaves the property off.
   */
  revokedAt?: number | null;
  /**
   * Who revoked the group and why. Set only by `listSubjectSanctions` (null while unrevoked, and on a row revoked
   * before the actor was kept); every other load leaves the properties off.
   */
  revokedBy?: string | null;
  revokeReason?: string | null;
  /**
   * The report whose decision made this sanction (a moderator decision from 0.1.9 stores the decided report's id), so a granted appeal can
   * mark that decision reversed. Absent or null for a sanction that did not come from a report decision (an automatic timeout, a direct
   * `sanctions.apply`, and every row written before 0.1.9 that could not be linked). Optional so a store written for an older kit still
   * type-checks; read an absent value as null. Private.
   */
  reportId?: string | null;
  /**
   * The term (a blocked-term id, never its text) of the strike that tipped an automatic restriction into force, as written by the chat path; null or absent for
   * every other sanction. Optional so a store written for an older kit still type-checks; read an absent value as null. `loadSanctionSubjectRow` returns it (null
   * when none); every other load leaves the property off. Private: staff channels only.
   */
  termId?: string | null;
  /**
   * Epoch ms the sanction was overturned on appeal (a granted appeal: revoked or reduced). Set only by `loadSanctionSubjectRow`, and only when the group was
   * overturned; absent otherwise. See {@link Store.recordOverturn}.
   */
  overturnedAt?: number | null;
}

/**
 * What {@link Store.listSubjectSanctions} takes: the SUBJECT rows of sanction groups, newest first. Never an IP row.
 */
export interface SanctionListQuery {
  /** Only rows whose stored target is one of these subject ids (a person's canonical id and its aliases). Absent: everyone; empty: nobody. */
  subjects?: readonly SubjectId[];
  /** Only rows from this source. */
  source?: Source;
  /** Only rows with `startsAt >= since`. */
  since?: number;
  /**
   * Only rows in force at this instant, of any age: not revoked, and with no end or an end strictly after it. Combines
   * (AND) with the other filters.
   */
  activeAt?: number;
  /**
   * With `since`: also the rows older than `since` that are permanent (`endsAt` null) and not revoked. Ignored without
   * `since`.
   */
  alsoPermanent?: boolean;
  /** Keyset cursor: only rows older than this (`startsAt` below it, or equal with an id below `beforeId`). `beforeId` without `before` is ignored. */
  before?: number;
  beforeId?: string;
  /** Only the rows of this sanction group (its subject row: an IP row is never listed). Optional, additive (0.1.12). */
  groupId?: string;
  /**
   * Only the rows whose `reportId` names a report whose `scope` is one of these (a staff scope). A row with no report (a direct or an automatic sanction) is never matched, nor one of a report with
   * no scope. An empty list matches nothing. Absent: every row.
   */
  scope?: readonly string[];
  /** Clamped to 1..200 (a fraction is floored). */
  limit: number;
}

/** What {@link Store.reporterTally} counts over the reports a person filed. `badFaith` is the number marked bad faith. */
export interface ReporterTally {
  open: number;
  /** Reports actioned and still standing. One whose sanction was later overturned on appeal is counted in `overturned` instead (0.2.1). */
  actioned: number;
  dismissed: number;
  badFaith: number;
  /**
   * Actioned reports whose sanction was overturned on appeal (see {@link Store.recordOverturn}). Optional, and left off by the kit's own stores while it is none, so a 0.2.0 store and a
   * 0.2.0 reading of this shape are unchanged; read an absent value as 0.
   */
  overturned?: number;
}

/**
 * One reporter's decided reports (filed at or after `since`) by outcome, for {@link Store.reporterOutcomes}. `reporter` is the id
 * as stored. `actioned` is `upheld` and `noted` alike; `noAction` is a dismissal without the bad-faith mark and `badFaith` one with it.
 */
export interface ReporterOutcomeRow {
  reporter: SubjectId;
  /** Upheld or noted reports whose sanction still stands: one that was overturned on appeal is counted in `overturned` instead. */
  actioned: number;
  noAction: number;
  badFaith: number;
  /**
   * Actioned reports whose sanction was overturned on appeal (see {@link Store.recordOverturn}): neither upheld nor dismissed, never bad faith. Every first-party
   * store returns it; optional so a store written for 0.2.0 still type-checks, and an absent value reads as 0.
   */
  overturned?: number;
}

// ---------------------------------------------------------------------------
// AI reads and the casebook (AI levels 1 and 2). Rows of the optional AI Store methods.
// ---------------------------------------------------------------------------

/** Where an AI read stands. `pending` is owned by a lease; `skipped` means the daily limit (or the breaker) kept the call from being made. */
export type AiReadStatus = 'pending' | 'ok' | 'declined' | 'invalid' | 'failed' | 'skipped';

/** Why a read did not finish. `budget` belongs to a `skipped` read; `declined` and `invalid` to the statuses of the same name. */
export type AiErrorKind = 'retryable' | 'fatal' | 'declined' | 'timeout' | 'invalid' | 'budget';

/** A read about to be made: the input the lease is taken for. The store adds the id, the attempt count and the time. */
export interface AiReadPending {
  reportId: string;
  /** The input hash (design section 6); with `reportId` it is the UNIQUE key. */
  inputHash: string;
  promptVersion: number;
  /** `ModerationAI.id` (never a key). */
  adapter: string;
  /** `'confirm'` for a confirming read (a row of its own, kept apart from the case's reads); default `'read'`. */
  purpose?: 'read' | 'confirm';
}

/** What one provider call used and cost: stored on a finished read, and on a failed one that still cost something. */
export interface AiCallUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Integer micro-dollars. */
  costMicros: number;
  latencyMs: number;
}

/** The validated answer and the usage of the call that produced it. */
export interface AiReadDone extends AiCallUsage {
  read: AIRead;
  /**
   * The ids of the casebook examples that were in the prompt (`AIStoredRead.exampleIds`): the examples are not part of the input
   * hash, so the read records which ones it saw. Ids only; none by default.
   */
  exampleIds?: readonly string[];
  /**
   * The signal counts about the reported person the prompt carried (`feeds.ai`): exactly what was sent, label, polarity, distinct and window
   * only. Stored with the read (`signals_json`); none (or an empty list) is stored as null.
   */
  signals?: readonly AISignal[];
}

/**
 * One stored read, whatever its state. `read` is the validated answer, set only for `ok`; `leaseUntil` only while `pending`;
 * `retryAt` for a `failed` or `skipped` read that may be tried again. It holds no chat text but the one-line summary and no
 * identity.
 */
export interface AiReadRow {
  id: string;
  reportId: string;
  inputHash: string;
  /** `'read'` for the case's own read, `'confirm'` for the confirming read made before the AI would act. Every query for "the case's read" leaves `'confirm'` rows out. */
  purpose: 'read' | 'confirm';
  status: AiReadStatus;
  /** Calls started for this row: 1 when reserved, +1 each time a lease or a retry is taken over. */
  attempts: number;
  retryAt: number | null;
  leaseUntil: number | null;
  errorKind: AiErrorKind | null;
  adapter: string;
  model: string | null;
  promptVersion: number;
  read: AIRead | null;
  /** The ids of the casebook examples this read saw (empty when none, and for every row but an `ok` one). */
  exampleIds: readonly string[];
  /** The signal counts this read was shown (see {@link AiReadDone.signals}); null when none were sent, for every row but an `ok` one, and for a read made before signals existed. */
  signals: readonly AISignal[] | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /**
   * The cost of the attempts that finished as this row's owner, summed. Tokens are summed too; `model` and `latencyMs` are the latest
   * attempt's. A stale owner's paid call is booked only to the spend ledger, so this can be lower than the ledger: the daily cap reads the ledger.
   */
  costMicros: number;
  latencyMs: number | null;
  /** When the row was first reserved (a take-over keeps it). Spend is booked per attempt, not by this. */
  createdAt: number;
  /**
   * True once a moderator's explicit "read again" has retaken this row (see `reserveAiRead` `opts.retake`). The explicit retake
   * happens once per row, for good: it is a fact of the row, so a restart, a second process or any pruning cannot allow another.
   */
  retaken: boolean;
}

/**
 * One signal a game recorded about a player (flood control and signals, design 5.8). Staff-side data: it holds ids and numbers only, no
 * text, handle or seat. `sourceKey` is `b:<canonical by>`, `r:<roomId>` or `d:<UTC day>`; `(kind, subject, sourceKey, capBucket)` is unique,
 * which is the per-source cap.
 */
export interface SignalRow {
  id: string;
  kind: string;
  subject: SubjectId;
  /** 'b:<canonical by>' | 'r:<roomId>' | 'd:<UTC day>' */
  sourceKey: string;
  bySubject: SubjectId | null;
  roomId: string | null;
  at: number;
  /** The effective weight, stored at record time (0 or more). */
  weight: number;
  /** floor(at / perByWindowMs): the cap bucket. */
  capBucket: number;
}

/**
 * One appeal, as the store keeps it (appeals inbox, design 4.7). `statement` is the player's own text, capped at APPEAL_STATEMENT_MAX
 * characters: the only new player free text, kept here and nowhere else, nulled by retention. Private: a player sees `PlayerAppeal`, never
 * this. `rule` is the sanction's rule as TEXT (`'1'`.. or `'uncovered'`), like a sanction row.
 */
export interface AppealRow {
  /** Random, never derived. */
  id: string;
  /** The canonical subject at filing time. */
  subject: SubjectId;
  /** The sanction group appealed; one appeal per group. */
  groupId: string;
  /** The notice the player filed it from. */
  noticeId: string;
  /** The report whose decision made the sanction, when known (so a granted appeal can mark that decision reversed). */
  reportId: string | null;
  rule: string | null;
  kind: SanctionKind;
  /** The player's statement; null once retention cleared it (or it was cleared at decision). */
  statement: string | null;
  status: AppealStatus;
  createdAt: number;
  decidedAt: number | null;
  /** The staff ref that decided it (or revoked the sanction, for a moot one). */
  decidedBy: string | null;
  /** Private; never shown to the player. */
  decisionReason: string | null;
  /** The group written in place of a reduced sanction. */
  replacementGroupId: string | null;
  /**
   * The fixed reason the decision gave (one of `APPEAL_REASONS` for the outcome), as TEXT. Null or absent for an appeal not decided, a moot one, and one decided before
   * 0.2.1. Optional so a store written for 0.2.0 still type-checks; read an absent value as null. A reader accepts only a known code.
   */
  reasonCode?: string | null;
}

/**
 * One blocked name kept as evidence (only when `names.keepBlocked` is on). `subject` is null when the check could not tie the name to a
 * person; `termId` is the matcher's term id for a `name_not_allowed` hit and null for `name_profane`. Private staff data on a short clock.
 */
export interface BlockedNameRow {
  id: string;
  subject: SubjectId | null;
  name: string;
  termId: string | null;
  reason: NameReason;
  at: number;
}

/**
 * What `listSignalSources` answers: one row per source of a kind about a subject. Rows are bounded by distinct sources, not by volume.
 */
export interface SignalSourceRow {
  subject: SubjectId;
  kind: string;
  sourceKey: string;
  /** The source's `by` (the smallest, when rows of one source name more than one); null for a room or day source. */
  bySubject: SubjectId | null;
  /** The highest weight among the source's rows in range. */
  weight: number;
  firstAt: number;
  lastAt: number;
}

/**
 * The answer to a reserve: this caller owns the read now (`id`), or a row already exists for that report and input. `lease` is the
 * caller's fence token (the row's `attempts` after this reserve): `completeAiRead` and `failAiRead` must be given it, and do nothing
 * once another caller has taken the row over.
 */
export type AiReserveResult = { reserved: true; id: string; lease: number } | { reserved: false; existing: AiReadRow };

/** The human's verdict, and the AI's recommendation, in the casebook's three classes. */
export type AiVerdict = 'upheld' | 'noted' | 'no_action';

/**
 * The finer facts of one outcome (design section 11): whether the verdict and the rule matched the AI, how many cited lines
 * matched, whether the human step was the same, milder or harsher than the pre-fill (`none` when there was no pre-fill), and
 * whether it was a one-click accept. Booleans, a count and a word: no text can be written into a row that outlives its report.
 */
export interface AiOutcomeDetail {
  verdict: boolean;
  rule: boolean;
  lines: number;
  outcome: 'same' | 'milder' | 'harsher' | 'none';
  oneClick: boolean;
}

/**
 * One casebook row to insert: a decided report that had an AI read, computed by the server in the transaction of the decision.
 * Ids, counts and the human's final choices; the only chat text is `example`, pseudonymised, kept on its own shorter clock.
 */
export interface AiOutcomeInsert {
  reportId: string;
  /** The read the moderator was shown, or null when there was none. */
  readId: string | null;
  decidedAt: number;
  /** The AI level in force when decided (1 or 2). */
  level: number;
  /** The human's final verdict. */
  verdict: AiVerdict;
  /** The human's final rule on the reported person (`'3'`, `'uncovered'`), or null. */
  rule: string | null;
  /** The conduct level the human settled on, when the form had one. */
  severity: ConductLevel | null;
  /** What the AI recommended, or null (level 1, or `unclear`). */
  aiVerdict: AiVerdict | null;
  agreement: 'agree' | 'override' | 'none';
  detail: AiOutcomeDetail;
  /** The report was dismissed as bad faith: excludes the row from examples. */
  badFaith: boolean;
  /** Up to 6 pseudonymised lines, or null for none. A store stores null for a `badFaith` row: it can never teach. */
  example: AIExample | null;
  /**
   * The rule the AI's own recommendation named (`'3'`, `'uncovered'`), or null. The gates' cell is `(aiRule, aiSeverity)`, not the human's `rule` and
   * `severity` above: the read is purged at 90 days and the outcome lives 365, so the AI's side is kept on the row. Private; staff only.
   */
  aiRule: string | null;
  /** The conduct level the AI's recommendation named, or null. */
  aiSeverity: ConductLevel | null;
  /** The AI's confidence in the read, or null: a read flagged as an injection leaves it out, so the row can never qualify for a gate. */
  aiConfidence: 'low' | 'medium' | 'high' | null;
  /** The staff ref of the moderator who decided the report (an audit-class identifier), or null for none. Never returned by a player route. */
  decidedBy: string | null;
  /**
   * Where the decision came from: `human` (a person decided with the AI's read in front of them), `holdback` (a case the AI would have acted on and
   * a person decided instead), `review` (a person confirming an action the AI took), `service` (an integration decided: the api, the coop bridge or the
   * auto filter; there is no deciding moderator). The earn gates read `human` and `holdback` only.
   */
  source: 'human' | 'holdback' | 'review' | 'service';
}

/** A stored outcome: what was inserted, and the two marks a later action sets. */
export interface AiOutcomeRow extends AiOutcomeInsert {
  /** Set by a granted appeal. Excludes the row from standard examples; drops its example text unless the row is `corrective`. */
  reversed: boolean;
  /**
   * Set by a REVOKED appeal (a second moderator found the decision wrong): the example text is kept and teaches the opposite sign, and the
   * row counts as an AI false positive when the AI had recommended action. A reduced appeal sets `reversed` only. Never cleared.
   */
  corrective: boolean;
  /** A senior's mark. Excludes the row from examples. */
  dontTeach: boolean;
}

/**
 * One cell of the gate query: the AI's own rule (`'3'`; never a number the client sent) and conduct level, with the counts of the qualifying
 * decisions (see {@link Store.aiGateRows}). No identifier and no text.
 */
/**
 * Where an AI action stands (AI levels 3 and 4, design 6.5). `queued` waits for its hold and its confirming read; `shadow` is "would have acted" (nothing was written to a player);
 * `held_back` is a case the 20% holdback left to a person; `refused` carries a closed code; `active`, `confirmed` and `undone` belong to the acting release.
 */
export type AiActionState = 'queued' | 'shadow' | 'active' | 'confirmed' | 'undone' | 'refused' | 'held_back';

/**
 * One row of `kit_ai_actions`: one per report, ever. Ids, a cell (the AI's rule and conduct level), a state, a closed code and times; no text but a reviewer's private undo note (at most
 * 500 characters, cleared with the report). Staff only: it names a report, so it never reaches a player.
 */
export interface AiActionRow {
  id: string;
  reportId: string;
  /** The case's read the action is about. */
  readId: string;
  /** The confirming read, once there is one. */
  confirmReadId: string | null;
  /** The AI's rule (`'3'`) and conduct level: the cell the gates read. */
  rule: string;
  severity: ConductLevel;
  state: AiActionState;
  /** A code of `AiActRefusal` (never text) for a `refused` row. */
  refusedCode: string | null;
  /** The earliest time the AI may act (the report's creation plus the hold). */
  notBefore: number;
  createdAt: number;
  groupId: string | null;
  /** The step the AI would apply (shadow) or applied. */
  kind: SanctionKind | null;
  durationMs: number | null;
  /** When it acted, or in shadow when it would have. The caps count by this. */
  actedAt: number | null;
  reviewDueAt: number | null;
  reviewedAt: number | null;
  reviewedBy: string | null;
  undoCode: 'not_a_violation' | 'wrong_rule' | 'too_heavy' | 'already_handled' | null;
  undoNote: string | null;
  adapter: string | null;
  promptVersion: number | null;
}

/** What `transitionAiAction` may change: every field but the row's id, report and creation time. */
export type AiActionPatch = Partial<Omit<AiActionRow, 'id' | 'reportId' | 'createdAt'>>;

export interface AiGateRow {
  rule: string;
  severity: ConductLevel;
  counts: AiCellCounts;
}

/** One teachable casebook example, newest first from {@link Store.aiExamples}. The human's final decision is the label. */
export interface AiExampleRow {
  /** `'corrective'` for a decision a granted (revoked) appeal found wrong; absent for an ordinary example. */
  kind?: 'corrective';
  reportId: string;
  decidedAt: number;
  agreement: 'agree' | 'override';
  example: AIExample;
}

/**
 * The casebook counts for one rule (the human's final rule; `null` for none), for decisions at or after a time. `decided` is every
 * outcome; `falsePositives` those where the AI recommended `upheld` or `noted` and the human settled on `no_action`, or the
 * decision was later reversed.
 */
export interface AiStatsRow {
  rule: string | null;
  decided: number;
  agree: number;
  override: number;
  none: number;
  falsePositives: number;
  /** Decisions that were a one-click accept of the AI's pre-fill (the outcome detail's `oneClick`). */
  oneClick: number;
}

/**
 * One decided report a person filed that carried a reason, with what its decision did: for the reporter's accuracy. `reason` is
 * the report's stored `reportedReason`; `target` the reported subject as stored; `actions` one entry per sanction group the
 * decision wrote (its subject row: who, and the rule cited, `'uncovered'` included). A dismissal with no actions has an empty list.
 */
export interface ReporterDecision {
  reportId: string;
  status: 'actioned' | 'dismissed';
  reason: string;
  target: SubjectId;
  actions: Array<{ subject: SubjectId; rule: RuleRef }>;
}

/**
 * How serious a piece of behaviour is, as the AI read (K3) or a moderator rates it. The shared vocabulary of every
 * report, in order from mildest to worst:
 * - `banter`: trash talk, salt, profanity not aimed at a person.
 * - `rude`: a personal insult or profanity aimed at a player, isolated.
 * - `hostile`: sustained or repeated aggression.
 * - `severe`: threats, hate or slurs, sexual harassment, doxxing, serious harassment.
 *
 * The escalation ladder reads it; `banter` reads the same column as `rude` and `hostile` (the profiles added later
 * decide what each level costs). Replaces the K2 `Severity` (none / low / medium / high, mapped one to one).
 */
export type ConductLevel = 'banter' | 'rude' | 'hostile' | 'severe';

/** Every {@link ConductLevel}, ordered from mildest to worst. */
export const CONDUCT_LEVELS: readonly ConductLevel[] = Object.freeze(['banter', 'rude', 'hostile', 'severe'] as const);

// ---------------------------------------------------------------------------
// Mutes (storage shape)
// ---------------------------------------------------------------------------

/**
 * One lasting mute: `viewer` does not want to see `target`. Both are subject ids
 * exactly as the caller gave them (possibly merged away since); matching goes
 * through the canonical subject at query time. `createdAt` is epoch ms and is
 * refreshed when the viewer mutes the same person again.
 */
export interface MuteRow {
  viewer: SubjectId;
  target: SubjectId;
  createdAt: number;
  /**
   * True for a block: a mute that is also two-way and never expires (the retention purge, the 180 day cut of `loadMutes` and the per-viewer cap all leave it alone). A mute never
   * downgrades a block: a store keeps `block` true when a row for the pair is written again with false.
   */
  block: boolean;
}

// ---------------------------------------------------------------------------
// Strikes (storage shape)
// ---------------------------------------------------------------------------

/**
 * One slur strike: the filter blocked a line `subject` typed. `subject` is the
 * canonical subject at write time (a later merge is resolved at query time).
 * `rawLine` is the line the subject typed themselves, kept for K2's
 * automatic-timeout notice; it is private and purged after 30 days. Never keyed
 * by IP.
 */
export interface StrikeRow {
  id: string;
  /** Epoch ms. */
  at: number;
  subject: SubjectId;
  roomId: string;
  termId: string;
  rawLine: string;
}

/**
 * What `Store.recordOverturn` is given for one granted appeal (0.2.1): the sanction group that was overturned, when, whose it was, where it came from and what
 * it was made from, so the strikes and the report behind it can be set aside and the counts (which term, which filter) can be read later. `aliases` is every
 * subject id of the person, `subject` included. Staff channels only: it names a person.
 */
export interface OverturnInput {
  groupId: string;
  /** Epoch ms of the decision. */
  at: number;
  /** The canonical subject of the person. */
  subject: SubjectId;
  /** Every subject id that folds into the person (the canonical one included): the strikes of any of them are set aside. */
  aliases: readonly SubjectId[];
  /** The source of the sanction that was overturned. */
  source: Source;
  /** The term of the strike that tipped an automatic restriction, or null. */
  termId: string | null;
  /** The counter key of the filter report the decision came from, or null. */
  filterKey: string | null;
  /** The report whose decision made the sanction, or null. */
  reportId: string | null;
  /** The window (inclusive, epoch ms) of the person's strikes to set aside, or null for none. */
  strikes: { from: number; to: number } | null;
}

// ---------------------------------------------------------------------------
// Reports (storage shapes)
// ---------------------------------------------------------------------------

/**
 * A "do not automate" mark as stored (AI levels 3 and 4, design 6.4). `setBy` is the senior's staff ref (audit-class: staff channels only, never a player).
 */
export interface NoAutomationRow {
  subject: string;
  /** One of the closed codes (`AUTOMATION_CODES`). */
  code: string;
  setBy: string;
  /** Epoch ms. */
  setAt: number;
}

/**
 * A Discord forum thread kept for one person by `@chatwarden/discord`. `label` is the neutral name the thread was
 * created with (`Case 7K2QX`): random, never derived from an id, hash or handle.
 *
 * Staff-only (`subject` is a subject id), and NOT purged by `purge()`: rows live as long as the table does. Subjects are not
 * purged either today; whatever starts deleting subjects must delete their rows here too.
 */
export interface DiscordThreadRow {
  subject: string;
  threadId: string;
  label: string;
  /** Epoch ms. */
  createdAt: number;
}

/**
 * What a player could report another for in 0.1.1. A report's `category` is still one of these (derived from its reason, so
 * code that reads `category` keeps working), but the reason a player picks is now `reportedReason`, an id from the profile's
 * reporting reasons. `ReportInput.category` stays accepted as an alias of `reason`.
 */
export type ReportCategory = 'harassment' | 'hate' | 'cheating' | 'spam' | 'disruption' | 'other';

/**
 * One chat line inside a report's excerpt. It carries no identity of its own: `p` is the writer's index in the
 * report's `people` list, or null when the writer had no subject.
 */
export interface ReportExcerptLine {
  lineId: string;
  /** When the line was sent, epoch ms. */
  ts: number;
  seatId: string;
  handle: string;
  raw: string;
  delivered: string | null;
  blocked: boolean;
  /** Seat ids that could see the line; null means the whole room. */
  audience: string[] | null;
  p: number | null;
  /** A moderator had taken the line back for everyone when this report was filed (`cw.rooms.retract`). Present and true only then; a report filed earlier is never rewritten. */
  retracted?: true;
}

/**
 * One stored report. `reporterSubject` and `targetSubject` are the CANONICAL subject ids at submit time (a later
 * merge is resolved at query time). `people` lists the distinct canonical subjects who wrote a line in the
 * excerpt, in first-seen order. Private: only moderation tools read it, and it never reaches a player.
 * Carries subject ids: staff channels only, never send to a player.
 */
export interface StoredReport {
  id: string;
  /** Epoch ms. */
  createdAt: number;
  roomId: string;
  /** The room's tags when the report was filed. */
  tags: Record<string, string>;
  reporterSubject: SubjectId;
  reporterSeat: string;
  reporterHandle: string;
  targetSubject: SubjectId;
  targetSeat: string;
  targetHandle: string;
  /** The 0.1.1 category this report is kept under, derived from `reportedReason` (`'other'` when none). Prefer `reportedReason`. */
  category: ReportCategory;
  /**
   * The reason the reporter gave: an id from the profile's reporting reasons, or null when they gave none. A HINT, never the
   * truth: the case is settled by the moderator's decision. Optional on a row a store is given (missing reads as null); a
   * store returns it on every record.
   */
  reportedReason?: string | null;
  note: string | null;
  lineId: string | null;
  excerpt: ReportExcerptLine[];
  people: SubjectId[];
  /**
   * Who made the report when it was not a player: `'filter'` (a chat filter's `flag`, `cw.reports.fileSystem`) or `'watch'` (the AI watch,
   * later). Omitted or null for an ordinary player report. An origin report has `reporterSubject` of the form `filter:<report id>`, an empty
   * seat and handle, and is not counted as anyone's reporting: the reporter readers (tally, outcomes, accuracy, bulk dismissal, notices on a
   * decision, suspension, ranking) leave it out. A store refuses (`insertReport` answers false) a second OPEN `'filter'` report for one
   * (target, room).
   */
  origin?: 'filter' | 'watch' | null;
  /** For an origin report, the counter key that made it (a closed shape `[a-z0-9_.:-]{1,48}`, never text from a line); omitted or null otherwise. */
  originKey?: string | null;
  /**
   * The report is urgent: a snapshot taken when it was filed (its reason is flagged urgent, or a system filter said so), changed afterwards only by a moderator
   * (`setReportUrgent`). Omitted reads as false. A store returns it on every record.
   */
  urgent?: boolean;
  /**
   * An opaque id the game gave for the evidence of the gameplay behind the report (a match, a replay): a closed alphabet with no dot or slash, supplied by the server
   * and never by a player. The kit never fetches it. Omitted or null reads as null. A store returns it on every record.
   */
  evidenceRef?: string | null;
  /**
   * The room's staff `scope` tag when it was filed (`^[a-z0-9][a-z0-9:_.-]{0,63}$`, for example `creator:alice`), or null/omitted when the room had none. A moderator whose `Authz` carries a
   * scope sees only the reports whose scope is one of theirs; a report with no scope is invisible to such a caller. Stamped by the kit from the room's tag, never from a player. A store returns
   * it on every record.
   */
  scope?: string | null;
  /**
   * The clan, guild, team, deck or other entity this report is about, as the game described it at filing: `{ kind, ref, label }`. The report is still filed against the owner's seat; the entity is what the case shows as one
   * extra row. Omitted or null reads as null. A store returns it on every record. The label may be a name a player chose: it goes with the report when the report is erased.
   */
  entity?: ReportEntity | null;
  /**
   * For a report filed after the game (`cw.reports.submitAfter`): the time the conduct happened in the room (epoch ms, the room's time as the game gave it; `createdAt` is when it was filed).
   * Omitted or null for every other report. Shown to staff only (the hub says "Filed after the game"); never to a player. A store returns it on every record, and refuses (throws on insert)
   * one that is not a finite number.
   */
  filedAfter?: number | null;
  /**
   * The game record this report cites (`cw.games`): the room's current game when a player filed it, or the game it was filed after (`cw.reports.submitAfter` with a `gameId`). Omitted or null reads as
   * null (no game, or a report filed before 0.4.0). A report that cites a game keeps the record `retention.citedGamesMs` from the filing. A store returns it on every record.
   */
  gameId?: string | null;
  /**
   * The activity check made when the report was filed (see {@link ActivityCheck}): present only for a report under a reason with `check: 'activity'`, and then always (a report with no game carries
   * `unclear` / `no_game`). Made when the report is filed, and once more when a `pending` check settles (never after that). Omitted reads as none. A store returns it on the record when it has one.
   */
  activityCheck?: ActivityCheck | null;
  status: 'open';
}

/**
 * A copy of a room's evidence buffer taken at a moment that matters (`cw.evidence.snapshot`): the same lines and people a live report would take, as a report excerpt. `excerpt` lines carry
 * no identity of their own: `p` is the writer's index in `people`, or null for a writer with no subject. `tags` are the room's tags when it was taken. Private: only the kit and staff
 * tools read it, and it never reaches a player. Carries subject ids: staff channels only, never send to a player.
 */
export interface EvidenceSnapshotRow {
  id: string;
  roomId: string;
  /** Epoch ms. */
  createdAt: number;
  excerpt: ReportExcerptLine[];
  people: SubjectId[];
  tags: Record<string, string>;
}

/** Why a seat's player is out by their own doing or the rules (a `GameEventInput` of kind `out`). */
export type SeatOutReason = 'conceded' | 'left' | 'timed_out' | 'forfeit' | 'lost';

/** Why a bot took over a person's seat (a `GameEventInput` of kind `bot_took_over`). */
export type BotCause = 'left' | 'conceded' | 'away' | 'host' | 'other';

/**
 * What a game's server tells the kit it witnessed (`cw.games.note`). Seats are the game's own seat ids (`p1`, `p2`, ...); a person is never named here, the kit reads who sat where from the
 * roster. A reason is a code (`^[a-z0-9_]{1,32}$`), never free text. The kit checks every field before it stores an event; a store keeps what it is given.
 */
export type GameEventInput =
  | { kind: 'joined'; seat: string }
  | { kind: 'out'; seat: string; reason: SeatOutReason }
  | { kind: 'removed'; seat: string; how: 'host' | 'vote' | 'staff' | 'server'; by?: string | null; reason?: string }
  | { kind: 'disconnected'; seat: string }
  | { kind: 'reconnected'; seat: string }
  | { kind: 'bot_took_over'; seat: string; cause: BotCause; by?: string | null }
  | { kind: 'seat_reclaimed'; seat: string }
  | { kind: 'vote_started'; vote?: string; starter: string; target: string; reason?: string; voters: string[] }
  | { kind: 'ballot'; vote?: string; seat: string; allow: boolean }
  | { kind: 'vote_ended'; vote?: string; result: 'passed' | 'failed' | 'cancelled' | 'void'; reason?: string }
  | { kind: 'custom'; id: string; seat?: string; by?: string | null }
  | { kind: 'idle'; seat: string; ms: number; connected?: boolean };

/**
 * An event as a game record keeps it: the input and the time (`at`, epoch ms), and what the kit adds where it helps a reader. `connected` (on `out` and `removed`) is whether the seat was connected;
 * `standing` (on `removed` and `vote_started`) the seats of the people not out, removed or bot-played as things stand once the event is in (so a removed seat is not in it, a vote's target is); `snapshot` (on `removed` and `vote_started`) the id of a chat snapshot the kit took
 * then, or null when it could not; `awayMs` (on `reconnected`) how long the seat was away when that was longer than a blip. A null `by` and an absent `vote` or `reason` are left out of the stored event.
 *
 * An `idle` event says the table waited on the seat for `ms` (1 to 24 hours, a whole number of milliseconds): its `at` is the START of the stretch and its `connected` is always there: false when the seat
 * was disconnected at any time during the stretch (the kit's own disconnect state when the game left it out). The kit stores one for each stretch it measured itself (`cw.games.waiting` / `acted`) that
 * lasted at least `games.idleMs`; a game whose engine measures the stretch elsewhere notes it.
 */
export type StoredGameEvent = GameEventInput & {
  at: number;
  connected?: boolean;
  standing?: string[];
  snapshot?: string | null;
  awayMs?: number;
};

/**
 * One seat of a game record. `subject` is the person who sat there, null for a bot and for an erased person; `handle` is the name the seat showed (`[erased]` once the person was erased). A seat a bot
 * took over stays the person's, with `botSince` (the time it was taken over). `blips` counts the disconnects shorter than a blip that were folded away. `won` is set on a winner when the game ends.
 * `erased` is set when the person was erased: the seat keeps its place in the timeline and names nobody.
 */
export interface GameSeatRow {
  seatId: string;
  handle: string;
  subject: SubjectId | null;
  bot: boolean;
  botSince?: number;
  blips?: number;
  won?: true;
  erased?: true;
  /**
   * The people who sat in this chair before the one in it now, oldest first, each with `until` (epoch ms): when they were replaced (the `at` of the `joined` that replaced them). An event of this seat
   * with `at < until` is theirs (see `holderAt`). Every subject here is findable like the holder now, exported and erased like it (the entry becomes `{ subject: null, handle: '[erased]', until }`).
   * Absent while the chair never changed hands.
   */
  held?: GameSeatHolder[];
}

/** A person who held a seat before the one in it now (`GameSeatRow.held`): who, the handle they showed, and when they were replaced. A person who was erased has a null subject and the handle `[erased]`. */
export interface GameSeatHolder {
  subject: SubjectId | null;
  handle: string;
  /** Epoch ms: the person was replaced at this time. */
  until: number;
}

/**
 * The record of one game: what the game's server witnessed (`cw.games`), kept for moderators. `scope` is the room's staff scope tag when the game started (null when it had none) and `tags` the room's
 * tags. `endedAt` is null while the game runs. `lastAt` is the time of the last event; `keepUntil` is when the record may be deleted (`retention.gamesMs` after `lastAt`, longer once a report cites it) and
 * it never decreases. `cut` says later events were dropped at the cap. Carries subject ids and handles: staff channels only, never send to a player.
 *
 * Seat ids are UNIQUE within a record: `seats` holds one row per seat id, and every seat field of an event names one of them. When a chair changes hands (a `joined` event for a seat id the record
 * already has, and a different person in it) the row is kept and names the person in the chair now, and the earlier person moves to the row's `held` (with the time they were replaced), so they are
 * still found, exported and erased as a person of the game; their `out` or `removed` stays in the timeline under the same seat id, and `holderAt(seat, at)` says whose it was.
 */
export interface GameRow {
  id: string;
  roomId: string;
  scope: string | null;
  tags: Record<string, string>;
  /** Epoch ms. */
  startedAt: number;
  /** Epoch ms, or null while the game runs. */
  endedAt: number | null;
  /** Epoch ms of the last event. */
  lastAt: number;
  /** Epoch ms: the record is deleted by the retention pass once this is past. Never decreases. */
  keepUntil: number;
  seats: GameSeatRow[];
  events: StoredGameEvent[];
  cut: boolean;
  /**
   * How the game said, at `start`, that it tracks activity (`GameStart.activity`): `true` when the kit measures (the server calls `waiting` and `acted`), `'engine'` when the game's engine measures and
   * notes the `idle` stretches (possibly late). Only a tracked record can show that someone never kept the table waiting, because without tracking the absence of `idle` events proves nothing. Set once at
   * the start; absent reads as not tracked.
   */
  activity?: true | 'engine';
  /**
   * True once the kit heard a well-formed `cw.games.waiting` call for this game (written once). A kit-measured record whose server never said whom it waits on has no idle events because nobody looked, so
   * it can never clear anyone.
   */
  waited?: true;
}

/**
 * What a game passes to `cw.games.start`. `id` is the game's own id (1 to 128 of `A-Za-z0-9_.:-`), generated when absent; starting with an id the store already has, and not ended, re-attaches it (a
 * server restart). `at` is epoch ms (default the kit clock, at most one minute ahead). `bots` are the seats a bot plays from the start: a bot has no identity (`seatId` 1 to 64 of `A-Za-z0-9_.:-`, `handle`
 * 1 to 64 characters); the people come from the room's roster.
 */
export interface GameStart {
  id?: string;
  at?: number;
  bots?: Array<{ seatId: string; handle: string }>;
  /**
   * Whether, and who, measures activity. `true` (the same as `'kit'`): the game's server says whose input it waits on (`cw.games.waiting`) and when a seat acts (`cw.games.acted`) and the kit measures.
   * `'engine'`: the game's engine measures elsewhere and the server notes each stretch (`note({ kind: 'idle' })`), possibly late. Only a tracked record lets an activity check say that a report is not
   * supported (no idle stretch is evidence only when the game was looking). Default not tracked. Re-attaching a game that is already recorded keeps what it was started with.
   */
  activity?: boolean | 'kit' | 'engine';
}

/** What `cw.games.list` takes. All optional; `limit` is held to 1..100 (default 50). `scope` is a staff scope (as `GameListQuery.scope`). A malformed field reads `[]`. */
export interface GameListRequest {
  roomId?: string;
  subject?: SubjectId;
  from?: number;
  to?: number;
  limit?: number;
  scope?: readonly string[] | null;
}

/** A seat of a game record as staff read it: the stored seat, with its counts filled in and how it ended (`outcome`, the words of `gameSeatOutcome`: `won`, `conceded`, `removed_vote`, `bot_left`, `played`...). */
export interface StaffGameSeat {
  seatId: string;
  handle: string;
  /** The person, canonical; null for a bot and for an erased person. */
  subject: SubjectId | null;
  bot: boolean;
  /** Epoch ms a bot took the seat over, while it plays it. */
  botSince?: number;
  /** Disconnects shorter than a blip that were folded away. */
  blips: number;
  won: boolean;
  erased: boolean;
  /** How the seat ended for the holder now (`won`, `conceded`, `removed_vote`, `bot_left`, `played`...). */
  outcome: string;
  /** What the record witnessed of the holder now's activity; absent for a bot's seat. Computed when read, never stored. */
  activity?: SeatActivity;
  /** The people who sat here before the holder now, oldest first, with when each was replaced (canonical subjects). Absent when the chair never changed hands. Use `holderAt` to attribute an event. */
  held?: GameSeatHolder[];
}

/**
 * What a record witnessed of one seat's holder, computed when it is read up to the end of the game (or now while it runs). `tracked` is the record's own flag (`GameStart.activity`). Idle stretches count only
 * those of at least `games.idleMs`; `disconnects` and `awayMs` count the disconnects that outlasted a blip (a blip is folded away: `blips`); `playedMs` is the time they held the seat and played it:
 * not out, not removed and not played by a bot.
 */
export interface SeatActivity {
  tracked: boolean;
  idleStretches: number;
  longestIdleMs: number;
  totalIdleMs: number;
  disconnects: number;
  awayMs: number;
  blips: number;
  playedMs: number;
}

/**
 * What an activity check found (`reporting.reasons[].check: 'activity'`), computed when the report is filed from the game record and stored with it. A check that could still change is first `pending` and
 * is settled ONCE after `settleAt` (see `settleAt`); a settled check is never recomputed. See `computeActivityCheck`. `verdict` is `supports` (the target kept the table waiting at least `games.idleMs`, was away
 * that long, went out by leaving, timing out or forfeiting, or a bot took the seat because they were gone), `contradicts` (the record is complete, tracked activity for at least `games.minCheckMs` of their play and
 * none of that happened), `unclear` or `pending` (`why: 'checking'`). `why` is the strongest reason: `left` (also a forfeit) and `timed_out` (out), then `idle`, then `away`; `active` for `contradicts`;
 * `removed` (they were removed inside the window: the moderator reads the record), `not_tracked` (not tracked, cut at the event cap, or a kit-measured game the server never called `waiting` for), `too_short` and
 * `no_game` for `unclear` (`no_game`: the report has no game, or the game has no seat of the target). The counts are the target's own,
 * over the window: `idleStretches` and `longestIdleMs` of the stretches of at least `games.idleMs`, `awayMs` all the time they were disconnected past a blip, `playedMs` the time they played.
 */
export interface ActivityCheck {
  verdict: 'supports' | 'contradicts' | 'unclear' | 'pending';
  why: 'idle' | 'away' | 'left' | 'timed_out' | 'active' | 'not_tracked' | 'too_short' | 'no_game' | 'removed' | 'checking';
  idleStretches: number;
  longestIdleMs: number;
  awayMs: number;
  playedMs: number;
  /**
   * The `games.idleMs` the check was made with (ms): how long the table had to wait on them for it to count, so staff can be told "never kept the table waiting a minute" in the number that was in force. Absent from a check
   * with no game (there is no threshold to speak of) and from one stored before this field existed.
   */
  idleMs?: number;
  /** The target's time in the game up to the filing (epoch ms): from their first stint's start to the filing time (live) or the room time (after the game). */
  window: { from: number; to: number };
  /**
   * Only on a `pending` check (`why: 'checking'`): the epoch ms after which a staff read settles it (the filing time plus `games.settleMs`). A check is pending when it could still change: the target has an open
   * wait or an open disconnect at the filing, or the game's engine measures and may report late. Settling recomputes with the SAME window and counts what arrived since, once; a settled check has no `settleAt`.
   */
  settleAt?: number;
  /**
   * @internal Only on a `pending` check: why it is pending (`'wait'`: the kit was measuring an open wait of the target, `'away'`: an open disconnect, `'engine'`: the game's engine reports late). Staff
   * tools must not read it; the settle does. A settled check has none.
   */
  pendingFor?: 'wait' | 'away' | 'engine';
  /** @internal Only with `pendingFor: 'wait'`: when the open wait began (epoch ms), so the settle can tell a wait that was answered from one that was lost (the room closed, a restart). */
  waitFrom?: number;
}

/** A game record as staff read it (`cw.games.get`): the seats with their people and how each ended, and the timeline, oldest first as it was noted. Staff only: it names people. */
export interface StaffGameRecord {
  id: string;
  roomId: string;
  scope: string | null;
  tags: Record<string, string>;
  startedAt: number;
  endedAt: number | null;
  lastAt: number;
  /** Later events were dropped at the cap of 500. */
  cut: boolean;
  seats: StaffGameSeat[];
  events: StoredGameEvent[];
}

/**
 * The chat a game record kept at a removal or a vote start (`cw.games.chat`): the lines and the people who wrote them, as a report's excerpt carries them (`lines[].p` indexes `people`, canonical
 * subjects; null for a writer with no subject). `snapshot` is the snapshot id, `at` when it was taken. Staff only: it carries chat text and subject ids.
 */
export interface StaffGameChat {
  snapshot: string;
  roomId: string;
  at: number;
  lines: ReportExcerptLine[];
  people: SubjectId[];
}

/** One line of a game list (`cw.games.list`): no people, no timeline. `people` counts the seats that are not bots. */
export interface StaffGameSummary {
  id: string;
  roomId: string;
  scope: string | null;
  startedAt: number;
  endedAt: number | null;
  lastAt: number;
  people: number;
  bots: number;
  events: number;
  cut: boolean;
  /**
   * Only in a list by person (`cw.games.list({ subject })`): the seat id they held and how it went for them (`gameSeatOutcome`'s words: `won`, `conceded`, `removed_vote`, `bot_away`, `played`...; for a chair they left, up to the
   * moment they were replaced, `replaced` when nothing ended it). A list that is not by person names no seat and no outcome.
   */
  seat?: string;
  outcome?: string;
}

/** What `listGames` reads. `from` and `to` are inclusive bounds on `startedAt`. `limit` is clamped to 1..100 (default 50). */
export interface GameListQuery {
  roomId?: string;
  from?: number;
  to?: number;
  limit?: number;
  /** Only games whose `scope` is one of these (a staff scope). An empty list matches nothing and a game with no scope is never matched. `null` or absent: every game. */
  scope?: readonly string[] | null;
}

/**
 * What a report says it is about when it is not a player alone: a clan, guild, team, deck, pet or item. `kind` is a word of the game's (`^[a-z][a-z_]{0,23}$`), `ref` the game's opaque id for the entity (1 to 64 of `A-Za-z0-9_:-`),
 * `label` its name as the players see it (1 to 64 characters, no control character, trimmed).
 */
export interface ReportEntity {
  kind: string;
  ref: string;
  label: string;
}

/** The origins a report can have besides a player. */
export type ReportOrigin = 'filter' | 'watch';

/** Is this a report nobody filed (a chat filter's flag, the AI watch)? True for any origin; a record with none (or from an older custom store) is a player's report. */
export const isOriginReport = (report: { origin?: ReportOrigin | null }): boolean => report.origin !== undefined && report.origin !== null;

/**
 * One row of the chat-filter hit counters: a UTC day number (epoch ms divided by one day, rounded down), a counter key, the action applied
 * (`flag_capped` when the daily cap turned a flag into a count) and how many times. No person, room or text.
 */
export interface FilterHitRow {
  day: number;
  key: string;
  action: 'count' | 'flag' | 'mask' | 'refuse' | 'flag_capped';
  hits: number;
}

/**
 * A stored report as the moderator tools see it: the intake fields plus where a decision left it. `status` is
 * `open` until `closeReport` moves it to `actioned` or `dismissed`; the `actioned*` and `modNote` fields are null
 * until then. `badFaith` marks a dismissal as the reporter's bad faith (it counts toward their suspension).
 * Private: moderator tools only.
 */
export interface ReportRecord extends Omit<StoredReport, 'status' | 'reportedReason' | 'origin' | 'originKey' | 'urgent' | 'evidenceRef' | 'scope' | 'entity' | 'filedAfter' | 'gameId'> {
  /** Where the report came from: `'filter'`, `'watch'`, or null for a player's report. Every first-party store returns it. See {@link StoredReport.origin}. */
  origin: ReportOrigin | null;
  /** The counter key of an origin report; null otherwise. */
  originKey: string | null;
  /**
   * The reason the reporter gave (a reason id), or null. Rows stored before 0.1.2 carry their old category here (`disruption` as
   * `griefing`). Every store returns it (a custom `Store` must).
   */
  reportedReason: string | null;
  /**
   * When the reporter added their one follow-up (`cw.reports.addDetail`), epoch ms, or null. At most one per report, and only
   * while the report is open. Every store returns it.
   */
  detailAt: number | null;
  /** Urgent now (see {@link StoredReport.urgent}). Every store returns it (a custom `Store` must). */
  urgent: boolean;
  /** The game's evidence id, or null (see {@link StoredReport.evidenceRef}). Every store returns it. */
  evidenceRef: string | null;
  /** The staff scope the room carried when the report was filed (see {@link StoredReport.scope}), or null. Every store returns it. */
  scope: string | null;
  /** The entity the report is about (see {@link StoredReport.entity}), or null. Every store returns it (a custom `Store` must). */
  entity: ReportEntity | null;
  /** When the conduct happened, for a report filed after the game (see {@link StoredReport.filedAfter}), or null. Every store returns it (a custom `Store` must). */
  filedAfter: number | null;
  /** The game record this report cites (see {@link StoredReport.gameId}), or null. Every store returns it (a custom `Store` must). */
  gameId: string | null;
  /** When a moderator marked the case as passed to the game's safety team, and who: the first mark only. Null until then. Staff ids, not players. */
  handoffAt: number | null;
  handoffBy: string | null;
  /** A second look was asked of this role (`'senior'` or `'owner'`), by whom and when; all three null while none is asked, and cleared when the report is decided. */
  escalatedTo: 'senior' | 'owner' | null;
  escalatedBy: string | null;
  escalatedAt: number | null;
  status: 'open' | 'actioned' | 'dismissed';
  badFaith: boolean;
  actionedAt: number | null;
  actionedBy: string | null;
  modNote: string | null;
  /**
   * The moderator's written evidence for a `bad_faith` dismissal (trimmed, 1..500 characters); null on every other
   * report. Staff only: it is never part of a notice or any other player-facing value.
   */
  badFaithEvidence: string | null;
  /** The lane that settled the report automatically (0.4.0). Absent on every other report: nobody judged this one, so its `dismissed` says nothing about the reporter. */
  settled?: SettleLane;
}

/** The two kinds of automatic settling (0.4.0): `record` rests on facts the server witnessed, `ai` on two reads that agree. */
export type SettleLane = 'record' | 'ai';
export const SETTLE_LANES: readonly SettleLane[] = Object.freeze(['record', 'ai'] as const);
/** `off`; `trial` records what would be settled and leaves the report open; `on` settles. */
export type SettleMode = 'off' | 'trial' | 'on';
export const SETTLE_MODES: readonly SettleMode[] = Object.freeze(['off', 'trial', 'on'] as const);

/** A lane's switch as it is stored. */
export interface SettleLaneRow {
  lane: SettleLane;
  mode: SettleMode;
  /** Who paused it: a staff ref, or `'auto'` when its own miss rate did. Null while it is not paused. */
  pausedBy: string | null;
  /** When `mode` was last set, epoch ms. */
  since: number;
  setBy: string;
  /** The miss rate counts rows from here (a lane that starts again after a pause is measured afresh). */
  countsSince: number;
}

/**
 * What became of a report in automatic settling. `waiting` is a new report whose hold is running. `settled` closed it. The others left it open: `trial` (would have been settled), `sampled` (kept for a person, to measure the misses), `left` (a
 * person is needed: the code says why) and `reopened` (settled, then opened again by a person).
 */
export type SettleState = 'waiting' | 'settled' | 'trial' | 'sampled' | 'left' | 'reopened';

/** One report's settling: at most one row a report, ever. Staff only; ids and codes, no text. */
export interface SettleRow {
  reportId: string;
  lane: SettleLane;
  rule: 'repeat' | 'ai';
  state: SettleState;
  /** Why a `left` report needs a person: a closed code (`SettleCode`). Null for the others. */
  code: string | null;
  /** Epoch ms. */
  at: number;
  /** The AI reads it rests on (the `ai` lane). */
  readId: string | null;
  secondReadId: string | null;
  /** Who reopened it and when. */
  changedAt: number | null;
  changedBy: string | null;
  /** Staff have not been told of this report yet: a feed held its post back because it might settle. Kept in the store, so no restart or change of the lanes can lose it. */
  owed: boolean;
}

/** One lane's rows since a time. `checked` is the trial and sampled reports a person has decided, `missed` those of them where a person did something that reached the player: a warning or more (not a note) in the decision, or by a moderator within three days of the report. A `waiting` row is in none. */
export interface SettleCounts {
  settled: number;
  trial: number;
  sampled: number;
  reopened: number;
  left: number;
  checked: number;
  missed: number;
  /** The `at` of the first and the last checked row. */
  firstCheckedAt: number | null;
  lastCheckedAt: number | null;
}

/** What {@link Store.listReports} takes. */
export interface ReportListQuery {
  status?: 'open' | 'actioned' | 'dismissed';
  /** Epoch ms; only reports created before this (exclusive), or at it with an id below `beforeId`. */
  before?: number;
  beforeId?: string;
  /** Only reports whose `reportedReason` is this id; null keeps only those with none. Omit for all. */
  reason?: string | null;
  /** Only urgent reports when true; false or omitted keeps all. */
  urgent?: boolean;
  /** True keeps only reports settled automatically (0.4.0), false leaves them out; omit for all. A store with the settling methods must apply it. */
  settled?: boolean;
  /**
   * Only reports whose `scope` is one of these (a staff scope): applied in the query, so paging and the cursor are the unscoped ones. An empty list matches nothing and a report with no scope is
   * never matched. Absent: every report. A store MUST apply it (the contract suite fails one that does not).
   */
  scope?: readonly string[];
  limit: number;
}

/** What {@link Store.listOpenReports} takes: the take-next scan, oldest first. */
export interface OpenReportQuery {
  /** Only reports of this category. */
  category?: ReportCategory;
  /** Only reports whose `reportedReason` is this id; null keeps only those with none. Omit for all. A store must apply it. */
  reason?: string | null;
  /** Only urgent reports when true (the urgent pass of "take next" and `GET /reports?urgent=1`); false or omitted keeps all. */
  urgent?: boolean;
  /** Keyset cursor: only reports newer than this (`createdAt` above it, or equal with an id above `afterId`). `afterId` without `after` is ignored. */
  after?: number;
  afterId?: string;
  /** Only reports whose `scope` is one of these: see {@link ReportListQuery.scope}. */
  scope?: readonly string[];
  /** Clamped to 1..200 (a fraction is floored). */
  limit: number;
}

/**
 * One entry of the staff thread on a report: a comment, an ask for a second look (`ask`), an escalation to the owner (`escalate`) or the note that a look was done
 * (`clear`). Staff only: `actor` is a staff ref, never a player. `text` is null for an entry with no note. Deleted with its report.
 */
export interface CommentRow {
  id: string;
  reportId: string;
  /** Epoch ms. */
  at: number;
  actor: string;
  role: 'moderator' | 'senior' | 'owner';
  kind: 'comment' | 'ask' | 'escalate' | 'clear';
  text: string | null;
}

/**
 * One entry of the staff thread as the staff API shows it: `author` is a staff ref, `kind` says what it is (`comment`, `ask` for a senior, `escalate` for the owner, `clear` for "looked at")
 * and `text` is null for an entry with no note. Staff only.
 */
export interface ReportComment {
  id: string;
  reportId: string;
  at: number;
  author: string;
  role: 'moderator' | 'senior' | 'owner';
  kind: 'comment' | 'ask' | 'escalate' | 'clear';
  text: string | null;
}

/** The most entries one report's thread holds: the store refuses the next. */
export const COMMENTS_PER_REPORT_MAX = 50;

/**
 * The shared pacer's state for one player in one room (`createChatwarden({ sharedPacing: true })`): the same things the in-memory pacer keeps, so two processes can judge one player's
 * lines. Times and fingerprints only; never a line's text. `who` is the canonical subject id, or `seat:<seatId>` for a guest.
 */
export interface PaceStateRow {
  roomId: string;
  who: string;
  /** The time of the last committed line, epoch ms. */
  lastAt: number;
  /** The times of the last committed lines (at most the burst's `lines`), oldest first. */
  stamps: number[];
  /** The 16-hex-character fingerprints of the last 8 committed lines with their times, oldest first. */
  recent: Array<{ h: string; at: number }>;
  /** When a flood signal was last sent for this player in this room, or null. */
  floodSignalAt: number | null;
  /** When the row was last written: the sweep deletes rows not touched for an hour. */
  touchedAt: number;
}

/** One day of line counts (`desk.insights`): the UTC date as `YYYY-MM-DD` and two counts. No player, room or text. */
export interface ChatDayRow {
  day: string;
  delivered: number;
  refused: number;
}

/**
 * One report as Insights reads it: times, status, the reason id the reporter gave and two flags. No text, no subject, no handle, no actor.
 */
export interface InsightRow {
  createdAt: number;
  actionedAt: number | null;
  status: 'open' | 'actioned' | 'dismissed';
  reportedReason: string | null;
  urgent: boolean;
  badFaith: boolean;
  /** Settled automatically (0.4.0): it was filed, and nobody decided it. */
  settled?: boolean;
}

// ---------------------------------------------------------------------------
// Team workbench (storage shapes): soft claims and saved reasons
// ---------------------------------------------------------------------------

/** How long a claim lasts after the last claim or heartbeat: 10 minutes. */
export const CLAIM_TTL_MS = 10 * 60 * 1000;

/**
 * A soft claim on a person's case: `by` (a staff actor) is handling it from `since` until `until` (epoch ms). It is live
 * strictly before `until`; an expired claim reads as absent. Staff only: `person` is a subject id.
 */
export interface ClaimRow {
  person: SubjectId;
  by: string;
  since: number;
  until: number;
}

/**
 * How {@link Store.claimCase} treats a claim that someone else holds:
 * - `claim`: wins when the case is free or the caller already holds it (a heartbeat).
 * - `free`: wins only when nobody holds a live claim, the caller included (take next uses it to skip what it holds).
 * - `takeover`: wins always (a senior moving a claim to themselves).
 */
export type ClaimMode = 'claim' | 'free' | 'takeover';

/**
 * What {@link Store.claimCase} answers. A win carries the claim now in force and `from`, the other actor whose LIVE claim
 * this one replaced (null for a fresh claim, a heartbeat or an expired claim). A loss carries the live claim that stands.
 */
export type ClaimAttempt = { won: true; claim: ClaimRow; from: string | null } | { won: false; claim: ClaimRow };

/** A saved decision reason: a short label for the picker and the text it fills in. */
export interface ReasonRow {
  id: string;
  label: string;
  text: string;
  active: boolean;
}

/**
 * One recorded moderator decision, kept so the same decision sent twice is a replay and not a second action.
 * `key` is a hash of the report and the decision; `resultJson` is what the first call answered.
 */
export interface DecisionRow {
  key: string;
  reportId: string;
  /** Epoch ms. */
  at: number;
  resultJson: string;
}

/** How long an incoming-webhook idempotency key is remembered: 24 hours. */
export const WEBHOOK_KEY_TTL_MS = 24 * 60 * 60 * 1000;

/** What {@link Store.reserveWebhookKey} answers: this call took the key, or the row that already holds it. */
export type WebhookKeyReservation =
  | { reserved: true }
  | { reserved: false; state: 'pending'; resultJson: null; fingerprint: string }
  | { reserved: false; state: 'done'; resultJson: string; fingerprint: string };

/** The light projection of a report the intake rules count: who reported whom, where and when. */
export interface ReportActivity {
  reporter: SubjectId;
  target: SubjectId;
  roomId: string;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Notices (storage shape)
// ---------------------------------------------------------------------------

/**
 * What a player notice is about: a sanction of that kind, the outcome of a report the player filed, or one of four messages (a rename
 * is required, an appeal was upheld, reduced or revoked). The messages are not sanctions: they have no group, no end and no excerpt,
 * never appear on "My record" and never need an acknowledgement.
 */
export type NoticeKind =
  | 'warning'
  | 'chat'
  | 'area'
  | 'ban'
  | 'report_outcome'
  | 'rename_required'
  | 'appeal_upheld'
  | 'appeal_reduced'
  | 'appeal_revoked';

/**
 * One stored player notice. `subject` is the CANONICAL subject at write time (a later merge is resolved at query
 * time). `excerpt` is already the player-safe text (own lines only, blocked terms masked, day only): the raw line is
 * never stored here. `rule` is the cited rule as TEXT (`'1'`.. or `'uncovered'`), like a sanction row. Private: the
 * only shape that reaches a player is `PlayerNotice`.
 */
export interface NoticeRow {
  /** Random, never derived. */
  id: string;
  subject: SubjectId;
  /** The sanction group this notice is about; null for a report outcome and for the four message kinds. */
  groupId: string | null;
  kind: NoticeKind;
  rule: string | null;
  /** Epoch ms the sanction ends; null = permanent (or a warning, or a report outcome). */
  until: number | null;
  refCode: string | null;
  excerpt: Array<{ text: string; day: string }>;
  /** Epoch ms. */
  createdAt: number;
  ackedAt: number | null;
  withdrawnAt: number | null;
  /**
   * What the sanction was about, so the notice is worded for it: `chat`, `play` or `name` (0.2.2). Absent for a notice made before then, for a report outcome and a message,
   * and when the decision had no kind (neutral). A store keeps it as given; an unknown stored value reads as absent.
   */
  evidence?: EvidenceKind;
  /**
   * The explanation id the player reads (0.4.0, see `NOTICE_EXPLANATIONS`): what happened and what to do next time. Absent for a notice made before then, for a report
   * outcome and a message, and when the decision chose none. A store keeps it as given (any non-empty text, so a newer id survives an older reader).
   */
  explain?: string;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Persistence for the kit. An adapter package (for example
 * `@chatwarden/store-sqlite`) implements it.
 *
 * Later tasks add the domain methods (subjects, sanctions, evidence, reports,
 * mutes ...) in this interface. They are async (`Promise`) so a non-SQLite
 * adapter can be remote; the chat hot path never awaits them, it reads
 * in-memory indexes instead. Add each new group of methods under the marker
 * below and keep the lifecycle methods above it.
 */
/**
 * The first-run setup flag a store may keep (see `Store.getSetupState`): when the owner dismissed the setup panel, or null while it has not been
 * dismissed. Never holds a person.
 */
export interface SetupState {
  dismissedAt: number | null;
}

export interface Store {
  /** Latest applied kit schema version (0 when no migration has run). */
  schemaVersion(): number;

  /**
   * Run `fn` atomically: every write inside commits together, or none does
   * if `fn` throws (the error is rethrown). Calls nest: an inner failure
   * that the outer `fn` catches rolls back only the inner part. `fn` must be
   * synchronous; a returned promise is not awaited.
   */
  transaction<T>(fn: () => T): T;

  /** Release resources the store owns. A database handed in by the host stays open. */
  close(): void;

  // --- Domain methods (async) are added below by later tasks. ---

  // Subjects

  /** Insert a subject; a subject that already exists is left unchanged. */
  saveSubject(subject: SubjectRecord): Promise<void>;

  /**
   * Upsert one identifier row (keyed by subject, kind and value): `firstSeen`
   * is kept from the first write, `lastSeen` only moves forward. A subject that
   * does not exist (erased, perhaps by another process) writes nothing and does not
   * throw, so a stale writer can never recreate an identifier.
   */
  saveIdentifier(record: SubjectIdRecord): Promise<void>;

  /** Mark `id` as absorbed into `into`. */
  markMerged(id: SubjectId, into: SubjectId): Promise<void>;

  /** Every subject and identifier row, for rebuilding the in-memory index. */
  loadSubjects(): Promise<{ subjects: SubjectRecord[]; ids: SubjectIdRecord[] }>;

  // Sanctions. SYNCHRONOUS on purpose (like the term store): `applySanction` must
  // write, see the outcome and update the in-memory index in one tick, so the chat
  // path sees an automatic timeout at once. They run SQL inside `transaction`.

  /**
   * Insert every row of one sanction group atomically. Returns false, having
   * written nothing, when the group's `refCode` is already taken by another
   * group; any other failure throws and also leaves nothing written.
   */
  insertSanctionGroup(rows: readonly SanctionRow[]): boolean;

  /**
   * Revoke every unrevoked row of the group; rows already revoked keep their
   * first revoker, time and reason. Returns how many rows this call revoked.
   */
  revokeSanctionGroup(groupId: string, actor: string, at: number, reason: string): number;

  /**
   * The player-quotable ref code of a sanction group, or null for an unknown group. Revoked and ended groups are
   * still found: the code never changes. For the `sanction.revoked` event.
   */
  sanctionRefCode(groupId: string): string | null;

  /**
   * OPTIONAL (0.1.12). The sanction group that holds this exact ref code (`M-` plus five characters, already
   * normalised: upper case), or null. Revoked and ended groups are found: the code never changes. A store that implements it MUST also honour
   * `SanctionListQuery.groupId` (`cw.sanctions.byRef` reads the group's rows with it; a store that ignores the filter returns other groups'
   * rows and the code is silently missed). A store without it makes
   * `cw.sanctions.byRef` read the newest 1 000 groups through {@link Store.listSubjectSanctions} instead.
   */
  sanctionGroupByRef?(refCode: string): string | null;

  /**
   * The person a sanction group is about and the rule it cites, for the `sanction.revoked` event: the group's SUBJECT row
   * (its IP row is not a person) and its stored rule text (`'1'`.., `'uncovered'`, or null on a row written before rules
   * existed). Revoked and ended groups are still found. Null for an unknown group. `subject` is the id as stored; the
   * facade makes it canonical.
   */
  sanctionGroupTarget(groupId: string): { subject: SubjectId; rule: string | null } | null;

  /** Every unrevoked row that has not ended by `now`, for rebuilding the sanction index. */
  loadSanctions(now: number): SanctionRow[];

  /**
   * Every SUBJECT row (never an IP row) with `startsAt >= since`, revoked and ended ones included, oldest write first.
   * Each row carries `revokedAt` (null when unrevoked). The history behind the escalation ladder.
   */
  loadSubjectActions(since: number): SanctionRow[];

  /**
   * The SUBJECT rows of sanction groups (never an IP row), newest first (`startsAt` descending, then `id` descending, so a
   * tie is stable), revoked and ended ones included. Every row carries `revokedAt`, `revokedBy` and `revokeReason` (all
   * null while unrevoked). See {@link SanctionListQuery}.
   */
  listSubjectSanctions(q: SanctionListQuery): SanctionRow[];

  /** Every subject row that carries a rule-gap note (any status, revoked or not), newest `startsAt` first. */
  listGaps(): SanctionRow[];

  /**
   * Close an open rule gap: set its status (`ruled` with the new rule number as `ref`, or `not_a_rule` with a null
   * `ref`). Returns true when this call closed it; false for an unknown group, a group with no note, or a gap that
   * is already closed.
   */
  closeGap(groupId: string, status: 'ruled' | 'not_a_rule', ref: string | null, actor: string, at: number): boolean;

  // Mutes. SYNCHRONOUS on purpose (like sanctions): `MuteService.set` writes inside
  // `transaction`, then updates its in-memory index in the same tick.

  /** Insert the (viewer, target) mute or block, or set its `createdAt` when it already exists. `block` becomes true when either the stored row or this one has it (a mute never downgrades a block). */
  upsertMute(row: MuteRow): void;

  /** Delete the (viewer, target) mute exactly as stored. Returns whether a row was removed. */
  deleteMute(viewer: SubjectId, target: SubjectId): boolean;

  /** Every mute created at or after `since` (epoch ms) and every block whatever its age: the live ones, for rebuilding the index. */
  loadMutes(since: number): MuteRow[];

  /**
   * Keep only the `keep` newest rows of this stored viewer id (by `createdAt`; on a
   * tie the one written last survives) and delete the rest, but never a block: only mutes are dropped (oldest first), so more than `keep`
   * rows can remain when blocks fill the list. Returns the target ids of the deleted rows, oldest first.
   */
  pruneMutes(viewer: SubjectId, keep: number): SubjectId[];

  // Strikes. SYNCHRONOUS on purpose (like sanctions): `StrikeService.record` writes inside `transaction`,
  // then updates its in-memory tally in the same tick.

  /** Append one strike row. */
  insertStrike(row: StrikeRow): void;

  /**
   * Every strike at or after `since` (epoch ms), oldest first, for rebuilding the tally. A strike set aside by `recordOverturn` (its restriction was
   * overturned on appeal) is left out: `listStrikes` and `countStrikesByTerm` still show it, as they show what the filter blocked.
   */
  loadStrikes(since: number): StrikeRow[];

  /**
   * For each subject id a `chat` sanction from source `auto_filter` was written against: the latest
   * `startsAt` of those rows, revoked or expired ones included. Subject rows only (never IP rows). A group overturned on appeal
   * (`recordOverturn`) is left out.
   */
  loadAutoChatStarts(): Array<{ subject: SubjectId; startsAt: number }>;

  /**
   * Strikes at or after `since` (epoch ms), newest first (`at` descending, then `id` descending), at most `limit`
   * (clamped to 1..500). The staff "blocked messages" view.
   */
  listStrikes(since: number, limit: number): StrikeRow[];

  /** For each term id, how many strikes at or after `since` it earned (terms with none are absent). Order is unspecified. */
  countStrikesByTerm(since: number): Array<{ termId: string; count: number }>;

  // Reports. SYNCHRONOUS on purpose (like sanctions): `ReportService.submit` runs these inside `transaction`.
  // Subject ids come back exactly as stored (canonical at write time, possibly merged since); the service folds
  // aliases. The table also carries `status`, `bad_faith` and `actioned_at` for K2's moderator tools.

  /**
   * Insert one report. Returns false, having written nothing, when a report by the same reporter subject
   * against the same target subject in the same room already exists (the UNIQUE backstop), or when the row has
   * `origin: 'filter'` and an OPEN `'filter'` report against the same target in the same room already exists (one
   * open filter report for a person and room); any other failure throws.
   */
  insertReport(row: StoredReport): boolean;

  /** One report with its decision columns, or null when there is none by that id. */
  loadReport(id: string): ReportRecord | null;

  /** {@link Store.loadReport}, but null unless the report's `scope` is one of `scope` (an empty list matches nothing; a report with no scope is never matched). The read behind a scoped moderator's case. */
  loadReportInScope(id: string, scope: readonly string[]): ReportRecord | null;

  /**
   * How many reports with this origin were filed (`createdAt`) at or after `since`, whatever their status. The read behind the filters' daily
   * cap, so processes sharing one store share the count.
   */
  countOriginReports(origin: ReportOrigin, since: number): number;

  /**
   * Add to the chat-filter hit counters: each row's `hits` is added to the stored row for its (day, key, action), made when there is none. A
   * list that holds the same (day, key, action) twice adds both. Synchronous, one transaction.
   */
  addFilterHits(rows: readonly FilterHitRow[]): void;

  /** The counter rows for the UTC days `sinceDay` to `untilDay` inclusive, ordered by day, key, then action. Copies. */
  listFilterHits(sinceDay: number, untilDay: number): FilterHitRow[];

  /** Delete the counter rows of days strictly before `beforeDay`. Returns how many rows were deleted. */
  purgeFilterHits(beforeDay: number): number;

  /**
   * Reports newest first (`created_at` descending, then `id` descending, so a tie is stable), whole records. `status`
   * filters; `reason` filters on `reportedReason` (an id, or null for none; a store must apply it, so paging stays right); `before` keeps only reports older than that instant (exclusive), and with `beforeId` also the ones filed
   * AT that instant whose id sorts below it (keyset paging: pass the last row's `createdAt` and `id`). `beforeId`
   * without `before` is ignored. `limit` is clamped to 1..200 (a fraction is floored).
   */
  listReports(q: ReportListQuery): ReportRecord[];

  /**
   * Reports filed AGAINST any of the given subjects (`targetSubject` as stored: pass the person's canonical id and every
   * alias merged into it), newest first (`created_at` descending, then `id` descending), whole records. `limit` is
   * clamped to 1..200 (a fraction is floored). An empty list matches nothing. With `scope`, only reports whose scope is one of these (an empty scope list matches nothing).
   */
  listReportsByPerson(subjects: readonly SubjectId[], limit: number, scope?: readonly string[]): ReportRecord[];

  /**
   * Reports that are still `open`, OLDEST first (`createdAt` ascending, then `id` ascending, so a tie is stable), whole
   * records. `category` filters; `after` keeps only reports newer than that instant (exclusive), and with `afterId` also
   * the ones filed AT that instant whose id sorts above it (keyset paging: pass the last row's `createdAt` and `id`).
   * `limit` is clamped to 1..200 (a fraction is floored); a limit that is not finite, or is below 1, counts as 1. The scan behind "take next".
   */
  listOpenReports(q: OpenReportQuery): ReportRecord[];

  /**
   * The OPEN reports filed AGAINST any of the given subjects (`targetSubject` as stored: pass the person's canonical id
   * and every alias merged into it), newest first (`createdAt` descending, then `id` descending), whole records. `limit` is
   * clamped to 1..201 (a fraction is floored; 201 so a caller can ask for 200 and one more to learn whether there is more, as
   * `dismissMany` does: a custom store that clamps at 200 only makes it under-report `more`). An empty list matches nothing. With `scope`, only reports whose scope is one of these.
   */
  listOpenReportsByPerson(subjects: readonly SubjectId[], limit: number, scope?: readonly string[]): ReportRecord[];

  /**
   * OPTIONAL. The OPEN reports FILED BY any of the given subjects (`reporterSubject` as stored: pass the person's canonical id
   * and every alias merged into it), newest first (`createdAt` descending, then `id` descending), whole records. `limit` is
   * clamped to 1..201 (a fraction is floored). An empty list matches nothing. The read behind a bulk dismissal of one reporter's
   * reports; a store that leaves it out is scanned through `listOpenReports` instead (bounded).
   */
  listOpenReportsByReporter?(reporters: readonly SubjectId[], limit: number): ReportRecord[];

  /**
   * How the reports FILED BY any of the given subjects stand (`reporterSubject` as stored: pass the person's canonical id
   * and every alias merged into it): how many are still open, actioned or dismissed, and how many carry the bad-faith
   * mark. An empty list counts nothing.
   */
  reporterTally(reporters: readonly SubjectId[]): ReporterTally;

  /**
   * OPTIONAL. The DECIDED reports (`actioned` or `dismissed`) filed by any of the given subjects (`reporterSubject` as stored)
   * that carry a `reportedReason`, each with the sanction groups its decision wrote (the group's subject row: the person and
   * the rule it cited). The reporter-accuracy read behind `reasonMatched` / `reasonDecided`. A store that leaves it out
   * reports 0 and 0. An empty list matches nothing; open reports and reports with no reason are never returned. At most the newest
   * 200 (newest first). A decision row that cannot be read is a decision with no actions, never an error.
   */
  loadReporterDecisions?(reporters: readonly SubjectId[]): ReporterDecision[];

  /**
   * OPTIONAL. How the reports FILED BY any of the given subjects (`reporterSubject` as stored) that are no longer `open` and were
   * filed (`createdAt`) at or after `since` turned out, one row per stored reporter id that has at least one: `actioned` (upheld
   * or noted), `noAction` (dismissed, not marked bad faith) and `badFaith` (dismissed with the mark). The one grouped read behind
   * reporter accuracy. An empty list gives `[]`; a repeated id counts once. A store that leaves it out shows no reporter accuracy.
   */
  reporterOutcomes?(reporters: readonly SubjectId[], since: number): ReporterOutcomeRow[];

  /**
   * OPTIONAL. Attach the reporter's one follow-up to an `open` report that has none yet: set `reportedReason` and `note` (the
   * FINAL values; the caller has merged them with what the report had) and `detailAt`, atomically. Returns true when this call
   * did it, false (nothing changed) for an unknown report, one that is no longer `open`, or one that already has a follow-up.
   * Never touches the target, the excerpt or the line. A store that leaves it out cannot take a follow-up: `addDetail` answers
   * `off`. `category` is the 0.1.1 category to keep beside the reason.
   */
  addReportDetail?(id: string, detail: { reportedReason: string | null; category: ReportCategory; note: string | null; at: number }): boolean;

  /**
   * Close a report that is still `open`: set its status, bad-faith mark, `actionedAt`, `actionedBy` and `modNote`,
   * and the bad-faith `evidence` (null or omitted when there is none). Returns true when this call closed it; false
   * (nothing changed, the first closer's evidence kept) for an unknown report or one already closed.
   */
  closeReport(
    id: string,
    status: 'actioned' | 'dismissed',
    badFaith: boolean,
    actor: string,
    at: number,
    note: string,
    evidence?: string | null,
  ): boolean;

  // Automatic settling (0.4.0, `cw.settle`). OPTIONAL, all or none: a store without them never settles anything. SYNCHRONOUS on purpose (like claims).

  /** OPTIONAL. The lanes that were ever set. */
  settleLanes?(): SettleLaneRow[];
  /** OPTIONAL. Write a lane's switch (one row a lane). Throws for an unknown lane or mode. */
  putSettleLane?(row: SettleLaneRow): void;
  /** OPTIONAL. Record a row that leaves the report as it is, or move a `waiting` one on (its `owed` is kept). False (nothing written) when the report is unknown or its row is past waiting. */
  insertSettle?(row: SettleRow): boolean;
  /**
   * OPTIONAL. Settle an `open` report, atomically: `dismissed` with the `settled` mark (`actionedAt` is the row's `at`), and the row, whose `owed` is cleared. False (nothing written) for a report that is unknown, closed or
   * has a row past `waiting`. It moves the change token and records no decision, so a person can still make any decision once it is reopened.
   */
  settleReport?(row: SettleRow, close: { actor: string; note: string }): boolean;
  /** OPTIONAL. Open a report that was settled, exactly as it was before, and mark its row `reopened`. False for any other report. Moves the change token. */
  reopenReport?(id: string, by: { by: string; at: number }): boolean;
  /** OPTIONAL. The rows of these reports, in the order the ids first appear. A row is deleted with its report. */
  loadSettles?(reportIds: readonly string[]): SettleRow[];
  /** OPTIONAL. Open reports created at or before `until` with no row or a `waiting` one, oldest first, after the cursor. However many open reports are past waiting, none of them is in the way. */
  dueSettles?(q: { until: number; limit: number; after?: number; afterId?: string }): ReportRecord[];
  /** OPTIONAL. The rows that owe an announcement and whose report is open, oldest first; `waiting` ones only when asked for. */
  owedSettles?(q: { waiting: boolean; limit: number }): SettleRow[];
  /** OPTIONAL. The announcement was made. */
  clearSettleOwed?(reportId: string): void;
  /** OPTIONAL. A lane's rows made at or after `since`, counted (see {@link SettleCounts}). */
  settleCounts?(lane: SettleLane, since: number): SettleCounts;

  /** Record a decision. A `key` that is already recorded throws (nothing is written). */
  insertDecision(key: string, reportId: string, at: number, resultJson: string): void;

  /** The recorded decision for `key`, or null. */
  findDecision(key: string): DecisionRow | null;

  /** Who reported whom (light rows, no excerpt) for every report created at or after `since`, oldest first. */
  loadReportActivity(since: number): ReportActivity[];

  /** Who reported whom in one room, all time. */
  loadRoomReportPairs(roomId: string): Array<{ reporter: SubjectId; target: SubjectId }>;

  /** The reporter and `actioned_at` of every report marked bad-faith and actioned at or after `since`. */
  loadBadFaithMarks(since: number): Array<{ reporter: SubjectId; actionedAt: number }>;

  /**
   * One row per `chat` sanction GROUP from source `auto_filter` that starts at or after `since`, naming the
   * subject row's stored target (revoked and expired groups included). Never IP rows.
   */
  loadAutoChatGroups(since: number): Array<{ subject: SubjectId; groupId: string }>;

  // Team workbench (K4 Task 4b). SYNCHRONOUS on purpose (like sanctions): they run inside `transaction`.

  /**
   * The change token: an opaque string that is different after every change a moderator's queue shows, and the same
   * otherwise. It persists with the store (a restart does not rewind it) and is shared by every process on the same
   * database. An adapter must move it INSIDE the same transaction as the write, so an undone write leaves it as it was,
   * on exactly these events: `insertReport` (true), `closeReport` (true), `insertSanctionGroup` (true),
   * `revokeSanctionGroup` (more than 0), `closeGap` (true), `claimCase` (a win that changes the owner of the case, so a
   * heartbeat does not), `releaseClaim` (true), `insertReason`, and `updateReason` / `setReasonActive` when a value changes.
   * Nothing else moves it, and reading it never does.
   */
  changeToken(): string;

  /**
   * Claim a person's case for `by` at `now`, the claim ending at `until`, as ONE atomic conditional write: of two callers
   * racing for the same free case, exactly one wins, even from two processes on one database. See {@link ClaimMode} and
   * {@link ClaimAttempt}. A claim is live strictly before its `until`; an expired one is replaced as if absent. `since` is
   * kept across a heartbeat and set to `now` otherwise. The token moves when the owner of the case changes.
   */
  claimCase(person: SubjectId, by: string, now: number, until: number, mode: ClaimMode): ClaimAttempt;

  /**
   * Release `by`'s claim on the person. True only when it removed a LIVE claim held by `by`; someone else's claim, no claim
   * and an expired claim (already absent) answer false and the first two are left alone.
   */
  releaseClaim(person: SubjectId, by: string, now: number): boolean;

  /** The claims in force at `now` (not expired) among these people, ordered by person. An empty list matches nobody. */
  loadClaims(persons: readonly SubjectId[], now: number): ClaimRow[];

  /** Every saved reason (active or not), in the order they were added. */
  listReasons(): ReasonRow[];

  /** Add a reason. A duplicate `id` throws and writes nothing. */
  insertReason(row: ReasonRow): void;

  /** Change a reason's label and/or text. False for an unknown id; true otherwise (also when nothing differs). */
  updateReason(id: string, patch: { label?: string; text?: string }): boolean;

  /** Switch a reason on or off. False for an unknown id; true otherwise (also when it already was so). */
  setReasonActive(id: string, active: boolean): boolean;

  // The editable moderation profile (K4 Task 7f). OPTIONAL: a store without both methods still works, and `cw.policy.save`
  // then answers `unsupported` while the profile stays code-only. SYNCHRONOUS on purpose (like sanctions).

  /**
   * The stored policy layer and its version, or null when none was ever saved (version 0). `layer` is whatever was saved,
   * unvalidated: the kit checks it against the profile and ignores one it cannot use. A row that cannot be read at all (its text is
   * not JSON) still answers its version, with a `layer` of null, which the kit reports as unusable. Returns a copy.
   */
  loadPolicyLayer?(): { layer: PolicyLayer; version: number } | null;

  /**
   * Replace the stored layer with `layer` IF the stored version is still `expectedVersion` (0 when none is stored), as ONE
   * atomic conditional write: of two callers (two processes on one database included) that pass the same version, exactly
   * one wins. Returns the new version (`expectedVersion + 1`), or null on a version conflict, which writes nothing. Runs
   * inside `transaction`, so an undone transaction undoes it. It does not move the change token.
   */
  savePolicyLayer?(layer: PolicyLayer, expectedVersion: number): number | null;

  // The first-run setup flag (0.2.2): whether the owner dismissed the "set up your moderation" panel. OPTIONAL, like the policy pair: a store without
  // both methods still works, and the dismissal is then kept for this process only (`cw.policy.setup().persists` is false). SYNCHRONOUS on purpose.

  /**
   * The stored setup state, or null when none was ever saved or it cannot be read (a damaged value reads as never saved; it never throws).
   * Returns a copy.
   */
  getSetupState?(): SetupState | null;

  /**
   * Replace the stored setup state. Runs inside `transaction`, so an undone transaction undoes it. It does not move the change token.
   */
  saveSetupState?(state: SetupState): void;

  // AI reads and the casebook (AI levels 1 and 2, design section 5). OPTIONAL: a store without them works as before, and
  // `createChatwarden({ ai })` leaves the AI inert with one (and logs it once). SYNCHRONOUS on purpose (like claims); they run inside `transaction`.

  /**
   * OPTIONAL. Take the right to make one read, as ONE atomic conditional write: of two callers (two processes on one database
   * included) for the same `reportId` and `inputHash`, exactly one gets `{ reserved: true }`; the other gets the existing row. A new
   * row is `pending`, owned until `leaseUntil`, with `attempts` 1. An existing row is taken over (same id, `attempts` + 1, a new
   * lease, `retryAt` and `errorKind` cleared, `createdAt` kept) only when it is `pending` and its lease has ended (`leaseUntil <= now`),
   * or `failed` or `skipped` with a `retryAt` that has come (`retryAt <= now`), or `ok` with a stored answer that cannot be read. An
   * `ok` (readable), `declined` or `invalid` row, a `failed` or `skipped` one with no `retryAt`, and a live lease are returned as
   * `existing` (a copy). A win carries the fence token `lease` (= `attempts`), and opens one spend-ledger entry at `now` (one call
   * started); `aiSpendSince` reads that ledger, so every attempt is booked to the time it was made. Does not move the change token.
   * With `opts.retake` (a moderator's explicit "read again") a FINAL row (`declined`, `invalid`, or `failed` with no `retryAt`) is
   * taken over too, once: the take-over sets the row's `retaken` marker and a row already marked is never retaken again. A `failed` row
   * still waiting for its own retry time (`retryAt` set), an `ok` read and a live lease never are, so the three automatic attempts
   * hold; the one explicit retake is the single extra attempt (a given-up row's is its fourth). A `skipped` row made no call and gave its
   * attempt back, so an explicit ask takes it at once, whatever its `retryAt`, without using the marker.
   */
  reserveAiRead?(row: AiReadPending, leaseUntil: number, now: number, opts?: { retake?: boolean }): AiReserveResult;

  /**
   * OPTIONAL. Store the validated read and the usage on a `pending` row: status `ok`, the lease cleared; cost and tokens are added to
   * the row, and the cost to this attempt's ledger entry. `lease` is the token `reserveAiRead` returned. True only when this call did
   * it; false (nothing changed) for an unknown row, one that is not `pending`, or one whose `attempts` is no longer `lease` (another
   * caller took it over: a stale owner can neither finish nor fail the new owner's row). A stale owner's call was still paid for: its
   * `result` cost is booked to its own attempt's ledger entry (once), and nothing else is touched. Moves the change token only on true.
   */
  completeAiRead?(id: string, lease: number, result: AiReadDone): boolean;

  /**
   * OPTIONAL. End a `pending` row without a read: `failed`, `declined`, `invalid` or `skipped`, with the kind of failure and, for
   * a retry, the time it may be taken again (`retryAt`; null is final). The lease is cleared. `usage`, when the provider still
   * charged for the call (a refusal, an invalid answer, a failure after tokens were billed), is added to the row and to this attempt's
   * ledger entry, so it counts toward `aiSpendSince`. A `skipped` read was never a call: its ledger entry is removed and the attempt is given back (a skip does not use up the three-attempt budget). `lease` fences as
   * in `completeAiRead`, including the booking of a stale owner's `usage`. True when this call did it; false for an unknown row, one that
   * is not `pending`, or a stale `lease`. Does not move the change token.
   */
  failAiRead?(
    id: string,
    lease: number,
    status: 'failed' | 'declined' | 'invalid' | 'skipped',
    errorKind: AiErrorKind,
    retryAt: number | null,
    usage?: AiCallUsage,
  ): boolean;

  /**
   * OPTIONAL. The newest `ok` read of the report with purpose `read` (`createdAt` descending, then `id` descending), whatever its input hash (a confirming
   * read is never the case's read); null when there is none. A row whose stored answer cannot be read is skipped. Pending, failed, declined, invalid and skipped rows
   * are never returned.
   */
  loadAiRead?(reportId: string): AiReadRow | null;

  /**
   * OPTIONAL. The newest `ok` read of purpose `read` of each of these reports (one row per report that has one), in the order the ids first appear.
   * At most the first 200 distinct ids are looked at; unknown ids give nothing.
   */
  loadAiReads?(reportIds: readonly string[]): AiReadRow[];

  /**
   * OPTIONAL. One read by its id, whatever its state (a copy), or null for an unknown id. The decision's echo names the read the
   * moderator was shown; the caller checks that it belongs to the report and is `ok`.
   */
  loadAiReadById?(id: string): AiReadRow | null;

  /**
   * OPTIONAL. The row for this report and this input hash (the pair is unique), whatever its state (a copy), or null. "Read again"
   * looks at it to tell a final row, which an explicit ask may retake once (`retaken`), from one still waiting for its own retry.
   */
  loadAiReadFor?(reportId: string, inputHash: string): AiReadRow | null;

  /**
   * OPTIONAL. The rows the sweeper should pick up at `now`, oldest first (`createdAt`, then `id`), at most `limit` (clamped to
   * 1..200): `failed` or `skipped` rows whose `retryAt` has come (`retryAt <= now`), and `pending` rows whose lease has ended
   * (`leaseUntil <= now`: the process that held them died). Rows of reports that have been decided are left out: nobody will read them. `limit` is clamped to 1..200 (a fraction is floored); one that is omitted, not finite or below 1 is the default of 20 (what the sweeper enqueues at a time).
   */
  listAiRetries?(now: number, limit: number | undefined): AiReadRow[];

  /**
   * OPTIONAL. What the attempts made at or after `since` cost: the sum of their `costMicros` (a failed attempt with usage included),
   * and the number of calls (every attempt but a skipped one, a `pending` one included). Each attempt counts at the time it was
   * reserved, so a retry that crosses UTC midnight books each attempt to its own day. The daily cap is this with `since` = the UTC
   * midnight.
   */
  aiSpendSince?(since: number): { micros: number; calls: number };

  /**
   * OPTIONAL. Record the outcome of a decided report. False, nothing written, when the report already has one. A `badFaith` row is
   * stored without its example (it can never teach). Does not move the change token (the decision it belongs to does).
   */
  insertAiOutcome?(row: AiOutcomeInsert): boolean;

  /** OPTIONAL. The report's outcome, or null. Returns a copy; an unreadable `detail` reads as `{}` and an unreadable example as null. */
  loadAiOutcome?(reportId: string): AiOutcomeRow | null;

  /**
   * OPTIONAL. Set the marks on an outcome (a mark is never cleared) and drop its example text in the same write: a reversed or marked
   * row can never teach, so its chat text goes now, EXCEPT a `corrective` one (a revoked appeal), which keeps its text to teach the opposite
   * sign (a `dontTeach` mark still drops it). False for an unknown report. Moves the change token when the report has an outcome.
   */
  markAiOutcome?(reportId: string, patch: { reversed?: true; dontTeach?: true; corrective?: true }): boolean;

  /**
   * OPTIONAL. The gate counts (AI levels 3 and 4, design 5.1): one row for every cell `(aiRule, aiSeverity)` that has at least one QUALIFYING
   * outcome decided at or after `since`, in one indexed read. Qualifying: `aiVerdict` `upheld`, `aiConfidence` `high`, `agreement` not `none`,
   * `source` `human` or `holdback` (never `review`), not bad faith, and both `aiRule` and `aiSeverity` present. Of those, a clean agree is
   * `agreement` `agree` with the same rule (`detail.rule`), not a milder step (`detail.outcome`), and not reversed; a hard override is a dismissal
   * (`override` with verdict `no_action`) or a row reversed by a revoke (`reversed` and `corrective`); reduced is reversed without `corrective`
   * and not a hard override. `recent` counts the same rows decided at or after `recentSince` (30 days before now: the store has no clock).
   * `reviewed` is all zero until the acting release. Rows are ordered by rule (numbers by number, then other text) then conduct level, mildest first.
   * Returns copies. Does not move the change token.
   */
  aiGateRows?(since: number, recentSince: number): AiGateRow[];

  /**
   * OPTIONAL. Teachable examples with this human rule (`'3'`, `'uncovered'`) and conduct level, decided at or after `since`, newest
   * first (`decidedAt` descending, then `reportId` descending), at most `limit`. Teachable: an example is
   * stored, the AI recommended something (`agree` or `override`, not `none`), and the row is not `reversed`, `dontTeach` or `badFaith`.
   * Besides these the answer may hold ONE corrective row (`kind: 'corrective'`: still has its example, not `dontTeach` or `badFaith`) of the
   * same rule and level, the newest; it comes after the ordinary rows are cut to `limit` and is not counted by `aiTeachableCount`.
   * `limit` is clamped to 1..200 (a fraction is floored); one that is omitted, not finite or below 1 is the default of 2 (the prompt takes at most two
   * examples).
   */
  aiExamples?(rule: string, severity: string, limit: number | undefined, since: number): AiExampleRow[];

  /** OPTIONAL. How many teachable examples (see `aiExamples`) were decided at or after `since`. */
  aiTeachableCount?(since: number): number;

  /**
   * OPTIONAL. The casebook counts per rule for decisions at or after `since`: numbered rules in number order, then `'uncovered'`,
   * then no rule. A rule with no decision is left out.
   */
  aiStats?(since: number): AiStatsRow[];

  /**
   * OPTIONAL. Retention for the AI rows, all strict (`<`): reads created before `readsBefore` (any status), outcomes decided before
   * `outcomesBefore`, and the example of every outcome decided before `examplesBefore` (set to none; the counts stay); spend-ledger
   * entries made before `readsBefore` go with the reads. Returns how many reads and outcomes were deleted. `purgeReports` deletes the reads of the reports it deletes itself.
   */
  purgeAi?(readsBefore: number, outcomesBefore: number, examplesBefore: number): { reads: number; outcomes: number };

  /**
   * OPTIONAL. Retention for the action rows (AI levels 3 and 4, design 6.5), strict (`<`): every row created before `before` is deleted, in whatever state; a reviewer's private
   * `undo_note` on a row created before `undoNotesBefore` is set to none and the row stays. Returns how many rows were deleted.
   */
  purgeAiActions?(before: number, undoNotesBefore: number): number;

  /**
   * OPTIONAL. Set (a row) or clear (`null`) the "do not automate" mark of one person (AI levels 3 and 4, design 6.4). One row per subject: a second
   * set replaces it, clearing a person with no mark is not an error. `code` is one of the closed codes the service checks; the store keeps what it
   * is given. Not purged by `purge()`: a mark lives until it is cleared. Does not move the change token.
   */
  setNoAutomation?(subject: string, mark: { code: string; setBy: string; setAt: number } | null): void;

  /** OPTIONAL. The "do not automate" mark of this subject (a copy), or null. A store reads only the subject it is given; the service asks for each alias. */
  loadNoAutomation?(subject: string): NoAutomationRow | null;

  /**
   * OPTIONAL. Insert one action row as ONE conditional write (`UNIQUE (report_id)`): true when written, false, nothing changed, when the report already has one (someone acted or queued
   * it first). Does not write a sanction, a notice or a decision; it records what the AI module or the actor did. Does not move the change token.
   */
  insertAiAction?(row: AiActionRow): boolean;

  /** OPTIONAL. The report's action row (a copy), or null. */
  loadAiAction?(reportId: string): AiActionRow | null;

  /**
   * OPTIONAL. Move an action row, but only from a state the caller names: `from` is the states it may be in now. True when this call changed the row; false (nothing changed) for an unknown
   * id or a row already somewhere else, so of two processes moving the same row exactly one does. `patch` changes only the fields it names; the row's id, report and creation time never move.
   */
  transitionAiAction?(id: string, from: readonly AiActionState[], patch: AiActionPatch): boolean;

  /** OPTIONAL. The `queued` rows whose `notBefore` has come (`notBefore <= now`), oldest first (`notBefore`, then `id`), at most `limit` (clamped to 1..200; omitted, not finite or below 1 is 200). Copies. */
  dueAiActions?(now: number, limit: number | undefined): AiActionRow[];

  /**
   * OPTIONAL. Action rows newest first (`createdAt` descending, then `id` descending), filtered by `state` (one or several; none is every state), at most `limit` (clamped to 1..200; omitted,
   * not finite or below 1 is 200). `after` is the keyset cursor: the `createdAt` (as `at`) and `id` of the last row of the previous page; that row is not repeated. Copies.
   */
  listAiActions?(q: { state?: AiActionState | readonly AiActionState[]; limit: number | undefined; after?: { at: number; id: string } }): AiActionRow[];

  /** OPTIONAL. How many rows were created at or after `since`, by state, and how many of the `refused` ones by code. A state or code with none is absent. */
  aiActionCounts?(since: number): { byState: Partial<Record<AiActionState, number>>; refused: Record<string, number> };

  /** OPTIONAL. How many rows acted (or, in shadow, would have) at or after `since`: `actedAt >= since` and the state `shadow`, `active`, `confirmed` or `undone`. The hourly and daily caps read this. */
  aiActedCount?(since: number): number;

  /**
   * OPTIONAL. The actions on a person, as their report's target (the person's canonical id and aliases): `acted` is the rows that acted (as `aiActedCount`) at or after `since`, `undone` the rows
   * undone as `not_a_violation` and reviewed at or after `undoneSince`. No subjects: both 0.
   */
  aiActionsOnSubjects?(subjects: readonly string[], since: number, undoneSince: number): { acted: number; undone: number };

  /** OPTIONAL. The `active` rows (acted, not yet reviewed): how many, and the oldest `actedAt` (null with none). The review-debt cap reads this. */
  aiUnreviewed?(): { n: number; oldestActedAt: number | null };

  /**
   * OPTIONAL. The acting state (AI levels 3 and 4, design 6.5): one row, `off` and not paused until something sets it. A copy. Read at every act (it is
   * never cached), so a pause is seen by the very next act. Does not move the change token.
   */
  aiActingState?(): AiActingRow;

  /**
   * OPTIONAL. Move the acting state, but only when it still is what the caller read: `expect` is the `mode` and `paused` flag the caller planned from.
   * True when this call changed the row; false (nothing changed) when another caller got there first, so of two processes starting acting exactly one
   * does. Does not move the change token.
   */
  setAiActingState?(expect: { mode: AiActingMode; paused: boolean }, next: AiActingRow): boolean;

  // Signals (flood control and signals, design 5.8). OPTIONAL: a store without them cannot keep signals, and `createChatwarden` refuses a
  // profile that declares kinds or feeds with one. SYNCHRONOUS on purpose (like claims); they run inside `transaction`. They do not move
  // the change token.

  /**
   * OPTIONAL. Insert one signal as ONE atomic statement: false, and nothing written, when a row with the same `(kind, subject, sourceKey,
   * capBucket)` exists (the per-source cap; of two callers, two processes on one database included, exactly one writes) or the id is
   * taken. True when a row was written.
   */
  insertSignal?(row: SignalRow): boolean;

  /**
   * OPTIONAL. One row per `(subject, kind, sourceKey)` that has a row at or after `since`, for these subjects (a person's canonical id and
   * aliases): the highest weight, the earliest and the latest `at` among the rows in range. No subjects: `[]`. Returns copies.
   */
  listSignalSources?(subjects: readonly SubjectId[], since: number): SignalSourceRow[];

  /** OPTIONAL. Delete rows with `at < before` (a row exactly on the line is kept); returns how many. */
  purgeSignals?(before: number): number;

  // Evidence snapshots (0.3.0, `cw.evidence.snapshot`). OPTIONAL: a store without them cannot keep a snapshot, so `snapshot` answers null and `submitAfter` uses the live buffer.
  // SYNCHRONOUS on purpose (like signals); they run inside `transaction`. They do not move the change token. A snapshot holds chat lines and the people who wrote them, so the
  // privacy erase and export (`eraseSubjects`, `exportSubjects`) reach it exactly as they reach a report's excerpt.

  /**
   * OPTIONAL. Insert one snapshot as ONE atomic statement: false, and nothing written, when the id is taken (the first row stays). True when a row was written. The row is stored as
   * given: a later change to the object the caller holds changes nothing in the store.
   */
  insertEvidenceSnapshot?(row: EvidenceSnapshotRow): boolean;

  /** OPTIONAL. The snapshot with this id, or null. A copy: changing it changes nothing in the store. */
  loadEvidenceSnapshot?(id: string): EvidenceSnapshotRow | null;

  /** OPTIONAL. Delete rows with `createdAt < before` (a row exactly on the line is kept); returns how many. */
  purgeEvidenceSnapshots?(before: number): number;

  // Game records (0.4.0, `cw.games`). OPTIONAL: a store without them cannot keep a game, so `games.start` answers null and a report carries no game. SYNCHRONOUS on purpose (like signals and
  // snapshots); they run inside `transaction`. They do not move the change token. A game holds the seats of the people in it, so the privacy erase and export (`eraseSubjects`, `exportSubjects`)
  // reach it: an erase blanks the person's seats (handle `[erased]`, no subject), an export lists the games the person sat in. Every read returns copies.

  /**
   * OPTIONAL. Insert one game as ONE atomic statement: false, and nothing written, when the id is taken (the first row stays). True when a row was written. The row is stored as given (a later change
   * to the object the caller holds changes nothing in the store), and so is the lookup of its people: a seat with a subject is findable by `listGamesBySubject`. Throws when `startedAt`, `lastAt` or
   * `keepUntil` is not a finite number.
   */
  insertGame?(row: GameRow): boolean;

  /** OPTIONAL. The game with this id, or null. A copy: changing it changes nothing in the store. */
  loadGame?(id: string): GameRow | null;

  /**
   * OPTIONAL. Read, change and write one game in ONE call (the service runs it inside `store.transaction`, so the read and the write are one unit). `fn` is handed a COPY of the stored row and
   * returns the row to store, or null to change nothing (a copy it altered is dropped). The stored row keeps its id whatever `fn` returns, and its `keepUntil` never decreases (the larger of the old
   * and the returned value stays). The seat lookup is rewritten to match the returned seats. Answers a copy of what is now stored, or null when the id is unknown (`fn` is not called) or `fn`
   * returned null. When `fn` throws nothing is written and the error comes out.
   */
  updateGame?(id: string, fn: (row: GameRow) => GameRow | null): GameRow | null;

  /**
   * OPTIONAL. Games newest first by `startedAt` (the larger id first among equal times), at most `limit` of them: clamped to 1..100 (a fraction is floored, anything that is not a number is 50).
   * See {@link GameListQuery} for the filters. Copies.
   */
  listGames?(q: GameListQuery): GameRow[];

  /**
   * OPTIONAL. The games a person sat in, newest first by `startedAt` (same order and limit as `listGames`, `limit` is the third argument), each once however many seats the person held. `subject` is
   * one subject or a whole alias set. Found through the seats that hold a subject: a bot, and a person who was erased, are nobody. `scope` as in {@link GameListQuery.scope}. Copies.
   * `filter` (0.4.0, optional) holds the same `roomId`, `from` and `to` as {@link GameListQuery} and is applied BEFORE the limit, so the newest `limit` of the games that match come back, however many newer
   * games the person has. A store written before it ignores the argument; the core filters the rows again, so an older store still answers correctly within its own newest 100.
   */
  listGamesBySubject?(subject: SubjectId | readonly SubjectId[], scope?: readonly string[] | null, limit?: number, filter?: Pick<GameListQuery, 'roomId' | 'from' | 'to'>): GameRow[];

  /** OPTIONAL. Delete the games with `keepUntil < now` (a game exactly on the line is kept) and their seat lookup; returns how many games. */
  purgeGames?(now: number): number;

  /**
   * OPTIONAL. Keep a game longer because a report cites it: `keepUntil` becomes the larger of its value and `until`. True when the game exists (even when `until` changed nothing), false when it does
   * not. Throws when `until` is not a finite number.
   */
  citeGame?(id: string, until: number): boolean;

  // Appeals (appeals inbox, design 4.7). OPTIONAL: a store without them cannot keep appeals, and `createChatwarden` refuses a profile with
  // `appeals.enabled` for one. SYNCHRONOUS on purpose (like claims and notices); they run inside `transaction`. Every insert, decide and moot
  // moves the change token. Only `loadAppeal` and `listAppeals` return a statement (staff reads); `AppealRow` is private and never reaches
  // a player.

  /**
   * OPTIONAL. Insert one appeal as ONE atomic statement: false, and nothing written, when an appeal for the group already exists (one
   * appeal per sanction for its lifetime, whatever its status) or the id is taken. True when a row was written.
   */
  insertAppeal?(row: AppealRow): boolean;

  /** OPTIONAL. One appeal by id, a copy, or null. A `moot` one is returned too. */
  loadAppeal?(id: string): AppealRow | null;

  /**
   * OPTIONAL. Appeals oldest first (`createdAt` ascending, then `id`): `open` is the ones waiting, `decided` the upheld, reduced and
   * revoked ones, `all` (the default) both. A `moot` appeal (nobody ruled on it) is never listed. `after` is the keyset cursor: the
   * `createdAt` and `id` of the last row of the previous page, and the row it names is not repeated. `limit` is floored and clamped to
   * 1..200. Returns copies.
   */
  listAppeals?(q: { status?: 'open' | 'decided' | 'all'; limit: number; after?: { createdAt: number; id: string } }): AppealRow[];

  /**
   * OPTIONAL (0.2.1). The appeal filed for one sanction group, whatever its status (a `moot` one too), or null. One lookup by the unique group, so it never depends on how many appeals the
   * person has (`listAppealsBy` stops at a limit and leaves moot ones out). Returns a copy. Without it the signed appeal link reads the person's newest appeals instead.
   */
  loadAppealByGroup?(groupId: string): AppealRow | null;

  /**
   * OPTIONAL. How many appeals these subjects (a person's canonical id and its aliases) filed at or after `since`, whatever their status
   * (a moot or decided one still counts against the weekly cap), and the oldest `createdAt` among them. None: `{ count: 0, oldestAt: null }`.
   */
  countAppealsBy?(subjects: readonly SubjectId[], since: number): { count: number; oldestAt: number | null };

  /** OPTIONAL. How many appeals are `open`. */
  countOpenAppeals?(): number;

  /**
   * OPTIONAL. These subjects' (a person's canonical id and aliases) appeals, newest first (`createdAt` descending, then `id` descending),
   * up to `limit` (floored, clamped to 1..200); a `moot` appeal is not listed. Returns copies. For "my appeals" on the player side.
   */
  listAppealsBy?(subjects: readonly SubjectId[], limit: number): AppealRow[];

  /**
   * OPTIONAL. Decide an appeal, ONLY from `open`, as ONE atomic statement: false, and nothing changed, for an unknown id or an appeal that
   * is decided or moot. True when it moved. `clearStatement` also nulls the statement (retention with `appealStatementsMs` at 0). `reasonCode`
   * (0.2.1) is the fixed reason, stored as given (the closed list is the core's check); left out, the row keeps none.
   */
  decideAppeal?(
    id: string,
    patch: { status: 'upheld' | 'reduced' | 'revoked'; at: number; by: string; reason: string; replacementGroupId: string | null; clearStatement?: boolean; reasonCode?: string },
  ): boolean;

  /**
   * OPTIONAL. The sanction group was revoked by someone else: move its appeal, if still `open`, to `moot` (`decidedAt` and `decidedBy`
   * set, no reason). Returns how many moved (0 or 1); a decided or moot appeal is untouched.
   */
  closeAppealsForGroup?(groupId: string, by: string, at: number, clearStatement?: boolean): number;

  /**
   * OPTIONAL. Retention removed the sanction rows of a group that still has an `open` appeal (or the group never had a subject row): move
   * each such appeal to `moot` (`decidedAt` = `at`, `decidedBy` = `by`, no reason), so it leaves the inbox and its statement goes on
   * the decided clock. A group that is only REVOKED still has its row and is not an orphan. `clearStatement` also nulls the statement
   * (retention with `appealStatementsMs` at 0). Returns how many moved; moves the change token when it is above 0.
   */
  closeOrphanAppeals?(by: string, at: number, clearStatement?: boolean): number;

  /**
   * OPTIONAL. Per rule, the appeals FILED at or after `since`: `appealed` (every status, a moot one included), `granted` (revoked ONLY) and
   * `lightened` (reduced: a reduction is not a false positive, so it is never counted as granted). `'uncovered'` and a null rule read as
   * one null rule. A rule with no appeal has no row. In no promised order.
   */
  appealCountsByRule?(since: number): Array<{ rule: string | null; appealed: number; granted: number; lightened: number }>;

  /**
   * OPTIONAL. Per rule, the distinct sanction GROUPS whose subject row is a warning, chat, area or ban (never a note, never an IP row)
   * starting at or after `since`, revoked ones included, EXCLUDING a group that is some appeal's `replacementGroupId` (a reduction is one
   * sanction, not two). `'uncovered'` and a null rule read as one null rule. In no promised order.
   */
  countSanctionsByRule?(since: number): Array<{ rule: string | null; count: number }>;

  /**
   * OPTIONAL. The SUBJECT row of a sanction group (kind, actor, source, automated, start, end, rule, room, `reportId`), revoked or not, as
   * a copy; null for an unknown group or one with only an IP row. `reportId` and `revokedAt` (when the group was revoked) are present only
   * when set: this is the one read that carries them.
   */
  loadSanctionSubjectRow?(groupId: string): SanctionRow | null;

  /**
   * OPTIONAL. Null the statement of every appeal decided (or closed) before `before` (strict: one exactly on the line keeps it). The row
   * stays. Returns how many statements were cleared. An open appeal is never touched.
   */
  clearAppealStatements?(before: number): number;

  /**
   * OPTIONAL. Delete appeals decided (or closed) before `before` (strict), EXCEPT one whose sanction group is still in force: a chat, area or
   * ban, not revoked, that has no end or whose end is after `before` (`before` stands for "now less the retention": a sanction that ended
   * before it is over). That row is what stops the player appealing a live sanction a second time. An open appeal is never deleted.
   * Returns how many were deleted.
   */
  purgeAppeals?(before: number): number;

  // Overturns (0.2.1, appeals landing). OPTIONAL: a kit that never grants an appeal never calls them, and a store that leaves them out records nothing (strikes
  // stay in the tally, the reporter counts do not move). SYNCHRONOUS like the appeal methods, so they run inside the decision's transaction; a write that changes
  // something moves the change token.

  /**
   * OPTIONAL. Record that the sanction group `o.groupId` was overturned on appeal (revoked or reduced), in ONE transaction: write the overturn row (one per
   * group), mark every row of the group overturned (`overturnedAt` on `loadSanctionSubjectRow`; `loadAutoChatStarts` and `latestAutoChatStart` leave it out),
   * and, when `o.strikes` is set, mark the strikes of `o.aliases` with `at` in that window (inclusive) so `loadStrikes` leaves them out, and, when `o.reportId` is
   * set, mark that report overturned (`reporterOutcomes` and `reporterTally` count it in `overturned`, not `actioned`; no read of the report itself returns the mark). Returns false, changing nothing else, when the group already
   * has an overturn row. A group or report that is not there is not an error. Moves the change token.
   */
  recordOverturn?(o: OverturnInput): boolean;

  /**
   * OPTIONAL. The latest `startsAt` of an automatic (`auto_filter`) `chat` sanction of any of the given subjects that is not overturned, revoked and ended
   * rows included; null when there is none or the list is empty. Subject rows only.
   */
  latestAutoChatStart?(subjects: readonly SubjectId[]): number | null;

  /**
   * OPTIONAL. Overturned groups per term, from the overturn rows (never from strikes, so a purge of strikes does not change it): one row per term that has at
   * least one overturn with `at >= since`, `overturned` counting groups, `lastAt` the latest, ordered by term id. A row with no term is left out.
   */
  overturnedTermCounts?(since: number): Array<{ termId: string; overturned: number; lastAt: number }>;

  /** OPTIONAL. The same by filter key (the counter key of the filter report the decision came from), ordered by key. */
  overturnedFilterCounts?(since: number): Array<{ filterKey: string; overturned: number }>;

  /** OPTIONAL. Delete overturn rows with `at < before` (strict). Returns how many. Moves the change token when above 0. */
  purgeOverturns?(before: number): number;

  // Blocked names (offensive names, design 5.2 and 6.3). OPTIONAL: a kit with `names.keepBlocked` needs them. Synchronous. They do not move
  // the change token: a kept name is evidence on a short clock, not a queue item.

  /** OPTIONAL. Keep one blocked name. */
  insertBlockedName?(row: BlockedNameRow): void;

  /** OPTIONAL. Kept names at or after `since`, newest first (ties newest-inserted first), at most `limit` (floored, clamped to 1..200). Copies. */
  listBlockedNames?(since: number, limit: number): BlockedNameRow[];

  /** OPTIONAL. Delete names with `at < before` (a row exactly on the line is kept); returns how many. */
  purgeBlockedNames?(before: number): number;

  // Links (K5 design 5.1, `cw.links`). OPTIONAL: a store without all four has `cw.links.supported` false, and an adapter that needs links
  // refuses it at construction. SYNCHRONOUS (like notices); they run inside `transaction` and are undone with it. They take a row the
  // facade has already validated, keep it as it is and return copies. A link write is not a queue change: it does not move the change token.

  /** OPTIONAL . The row for `(system, ref)`, a copy, or null. */
  getLink?(system: LinkSystem, ref: string): LinkRow | null;

  /** OPTIONAL . Insert the row, or replace the one with the same `(system, ref)`. */
  putLink?(row: LinkRow): void;

  /**
   * OPTIONAL . The `system`'s rows, oldest `at` first and then by `ref` (code point order), only this `state` when given,
   * at most `limit` (floored, clamped to 1..500; NaN is 1). The state filter applies before the limit. Copies.
   */
  listLinks?(system: LinkSystem, q: { state?: string; limit: number }): LinkRow[];

  /**
   * OPTIONAL . Delete rows with `at < before` (a row exactly on the line is kept); returns how many. A row that says it is live
   * is never deleted by age: an `eos-sanction` row in state `active` (a lift long after the push must still find it) and every `eos-cursor`
   * row. Once such a row is marked `removed` (or `failed`) its `at` is new and it ages out like any other.
   */
  purgeLinks?(before: number): number;

  // Staff audit trail. SYNCHRONOUS on purpose (like sanctions). The trail also holds the rows `closeGap` and the term
  // editor write; none of these methods ever returns the json columns those carry (they may hold term text).

  /**
   * Insert one audit entry. A duplicate id throws (nothing is written). Both json columns are written NULL. A policy row
   * (`policy.update`, `policy.reset`) also carries `detail` (the sections changed and the owner's reason): a store MUST keep it
   * and return it from `listAudit`, or the trail silently loses what changed and why. A row without one has no `detail` key.
   */
  insertAudit(row: AuditRow): void;

  /**
   * Audit entries newest first (`at` descending, then `id` descending, so a tie is stable). `actor` and `action`
   * filter by equality. `before` keeps only entries older than that instant (exclusive), and with `beforeId` also the
   * ones AT that instant whose id sorts below it (keyset paging: pass the last row's `at` and `id`). `beforeId`
   * without `before` is ignored. `limit` is clamped to 1..200 (a fraction is floored).
   *
   * Rows written before roles existed read with `role: null`. A legacy term-editor row is mapped into the
   * {@link AuditRow} action union (`add` -> `term.add` or `exception.add`, `edit` -> `*.update`, `enable` / `disable` ->
   * `*.toggle`); any other action it does not recognise reads as `term.update`, and a target type outside the union
   * reads as no target. The `action` filter matches the mapped name.
   */
  listAudit(q: AuditListQuery): AuditRow[];

  /** Delete audit entries with `at < before`. Returns how many. */
  purgeAudit(before: number): number;

  // Retention. SYNCHRONOUS on purpose: `purge` runs all six inside one `transaction`. Each deletes rows
  // strictly older than the cutoff (epoch ms) and returns how many it deleted.

  /**
   * Delete reports with `createdAt < before`, except a bad-faith dismissal still inside its window
   * (`bad_faith = 1` and `actionedAt >= keepBadFaithSince`): the reporter's suspension reads it. Also deletes the
   * recorded decisions of reports that no longer exist, the staff comments of the reports it deletes, and the AI reads of the reports it deletes (not their casebook outcomes: those
   * have their own clock, see `purgeAi`). Returns how many reports it deleted.
   */
  purgeReports(before: number, keepBadFaithSince: number): number;

  /**
   * Delete sanction rows that ended (`endsAt` set and `< before`) or were revoked (`revokedAt < before`).
   * A permanent, unrevoked row is never deleted, and neither is a row whose rule gap is still `open`: the gap
   * is the moderators' to-do and needs its note.
   */
  purgeSanctions(before: number): number;

  /** Delete strikes with `at < before`. */
  purgeStrikes(before: number): number;

  /** Delete mutes with `createdAt < before`. */
  purgeMutes(before: number): number;

  /**
   * Delete a notice when it was withdrawn and has `createdAt < before`; or was seen, is a `warning` or
   * `report_outcome`, and has `createdAt < before`; or its end is past (`until` set and `< before`). A notice for a
   * permanent or still-running sanction is never deleted while it applies, and an unseen warning is kept until it
   * is seen or withdrawn.
   *
   * The four message kinds (`rename_required`, `appeal_upheld`, `appeal_reduced`, `appeal_revoked`) follow the `report_outcome`
   * rule when seen (deleted with `createdAt < before`). An UNSEEN one is kept, but not for ever: `unseen`, when given, is a ceiling.
   * An unseen appeal outcome goes with `createdAt < unseen.appealBefore`, an unseen `rename_required` with
   * `createdAt < unseen.renameBefore`. Without `unseen` (an older caller) an unseen message notice is kept. A warning and a report
   * outcome are not affected by it.
   *
   * A store written outside this repo that ignores the second argument simply has no ceiling (an unseen message notice is then kept until
   * it is seen); that is the safe direction, and the release notes say so. The same goes for the optional `closeOrphanAppeals` and for the
   * trailing `clearStatement` argument of `closeAppealsForGroup`: a store without them keeps an orphaned appeal open and clears a moot
   * statement on the next purge instead of at once.
   */
  purgeNotices(before: number, unseen?: { appealBefore: number; renameBefore: number }): number;

  // Webhook idempotency keys (K3b). SYNCHRONOUS on purpose (like sanctions): they run inside `transaction`.

  /**
   * Reserve an idempotency key for an incoming webhook. A row with `createdAt < notBefore` is expired and is replaced.
   * Otherwise: no row yet inserts a `pending` one holding `fingerprint` (a hash of the request, so a key reused for a
   * different request can be told apart) and answers `{ reserved: true }`; an existing row is returned as it is, with
   * the fingerprint it was stored with (`pending` carries no result, `done` carries the stored response body). Never
   * carries chat text.
   */
  reserveWebhookKey(key: string, now: number, notBefore: number, fingerprint: string): WebhookKeyReservation;

  /** Mark a `pending` key `done` with the response body it answered. True only when this call did it. */
  completeWebhookKey(key: string, resultJson: string): boolean;

  /** Delete a key that is still `pending` (the apply failed, so a retry may proceed). A `done` key is never deleted. True when it did. */
  releaseWebhookKey(key: string): boolean;

  /** Delete idempotency keys with `createdAt < before`, done or pending. Returns how many. */
  purgeWebhookKeys(before: number): number;

  // Discord thread map (K3b). SYNCHRONOUS on purpose (like sanctions): they run inside `transaction`.

  /**
   * The forum thread the Discord feed keeps for a person, or null. `subject` is a canonical subject id, or the
   * feed's reserved shared-thread key (`__unattributed__`). Holds no chat text.
   */
  getDiscordThread(subject: string): DiscordThreadRow | null;

  /** Store (or replace, to repoint) a person's forum thread. One row per `subject`; two subjects may share a thread. */
  putDiscordThread(row: DiscordThreadRow): void;

  // Notices. SYNCHRONOUS on purpose (like sanctions): `NoticeService` runs these inside `transaction`.

  /** Insert one notice. A duplicate id throws. */
  insertNotice(row: NoticeRow): void;

  /**
   * Every notice (seen, unseen and withdrawn) stored under any of these subject ids, oldest first (`createdAt`, then
   * write order). The caller passes a person's stored ids (a canonical subject and the ones merged into it).
   */
  loadNotices(subjects: readonly SubjectId[]): NoticeRow[];

  /**
   * OPTIONAL (0.2.1). One notice by its id alone, whatever its owner or state (seen, unseen or withdrawn), as a copy; null for an unknown id. The appeal page reads it
   * to show a person the notice behind a signed link.
   */
  loadNotice?(id: string): NoticeRow | null;

  /** Mark a notice seen at `at`. Returns true only when this call did it: not when already seen, withdrawn or unknown. */
  ackNotice(id: string, at: number): boolean;

  /** Withdraw every not-yet-withdrawn notice of the group at `at`. Returns how many this call withdrew. */
  withdrawNoticeGroup(groupId: string, at: number): number;

  /**
   * OPTIONAL. Withdraw one notice by id at `at`, seen or not, whatever its group: for a notice that has no group (a required rename), which
   * `withdrawNoticeGroup` cannot reach. True only for the call that did it (false for an unknown or an already withdrawn id; the first time
   * is kept). Touches no other row. A kit over a store without it cannot release a rename, so `names.requireRename` answers `off`.
   */
  withdrawNotice?(id: string, at: number): boolean;

  /**
   * The newest notice of a sanction group that is not withdrawn (newest by `createdAt`, then write order), or null
   * when the group has none. Seen or not. `subject` is the stored (possibly since merged) subject the notice is for,
   * so a caller can check it is the asking person's own. Private: never shown to a player.
   */
  findNoticeForGroup(
    groupId: string,
  ): { id: string; subject: SubjectId; ackedAt: number | null; withdrawnAt: number | null } | null;

  // Privacy requests (0.2.0). REQUIRED: a custom store implements them too. `cw.privacy` and `cw.legal` are the only callers.

  /**
   * One person's data, read for an export: `subjects` is the canonical subject and every alias merged into it. Reads only; returns copies. Never a hash, a
   * raw key, an address, another player's id, handle or line, a reporter identity or a staff ref (see {@link SubjectExport}); each section is capped at
   * 5 000 rows and the cut sections are named in `truncated`. `found` is false when none of the subjects exists.
   */
  exportSubjects(subjects: readonly SubjectId[]): SubjectExport;

  /**
   * Erase one person as ONE transaction (see the registry in `privacy.ts` for what each category does in each mode). Synchronous. `plan.subjects` is expanded to every
   * subject merged into any of them. It never touches a row of a held report (`plan.heldReportIds`) or anything a hold protects, sets `sanction.report_id` NULL where its
   * report was deleted, replaces an erased reporter by `erased:<report id>` and the person's lines in other players' reports by a marker, rewrites the person's audit
   * refs to `plan.receiptId` when nothing keeps the subject, and moves the erasure epoch (only when something was erased and not on a dry run). With `mode: 'safety'` and a
   * restricting sanction in force it keeps exactly the subject, identifier and in-force sanction rows (and that notice, its lines cleared). `dryRun` returns the counts a
   * real run would and writes nothing. An unknown subject erases nothing (`found: false`).
   */
  eraseSubjects(plan: ErasePlan): ErasureCounts;

  /** Write a receipt row. `pendingSubject` is set only while a remainder is kept. A duplicate id throws. */
  insertErasure(row: ErasureRow): void;

  /** Every receipt whose `pendingSubject` is set (the erases waiting for their sanctions to go), oldest first. */
  loadPendingErasures(): ErasureRow[];

  /**
   * Finish a pending erase when nothing keeps the person any more: no sanction row of theirs is left, except rows a legal hold keeps that are not in force at `at`
   * (a held row that has ended or was revoked stays, and does not hold the erase back; one still in force does). Then delete the subject and identifier rows,
   * rewrite the audit refs to the receipt id, clear `pendingSubject` and move the erasure epoch. Returns true when this call finished it; false (nothing changed)
   * for an unknown or already finished receipt or while a sanction row keeps the person.
   */
  finishErasure(id: string, at: number): boolean;

  /**
   * Delete the strike, signal, notice and kept-name rows whose subject has no subject row (written by a process that had not yet learned the person was erased, or in
   * the moment between a row and its subject): those with a time before `before`, or, with `only`, those of exactly those subjects at any age. A row of a subject that
   * exists is never touched, nor the notice of a sanction group a hold protects. Returns how many rows went. One transaction; journaled.
   */
  purgeStrayRows(before: number, only?: readonly SubjectId[]): number;

  /**
   * OPTIONAL (0.2.2, the identity age-out: `retention.subjectsMs`). Delete the subject and identifier rows (account id, key hash, address hash) of every person who was last
   * seen before `before` and has no record anywhere. A person is a subject and every subject merged into it; "last seen" is the newest `lastSeen` over their identifier rows
   * (a subject with none counts from its `createdAt`); the cutoff is strict, so a person last seen exactly at `before` stays. "No record" means that no id of the person
   * appears in any column `registrySubjectColumns()` lists (a sanction row of any age, a notice, a report as reporter, target or line writer, a decision, a strike, a mute
   * or block either way, a kept name, an appeal, an overturn, a signal either way, a "do not automate" mark, a claim, a Discord thread, an audit row, pacer state): derive the
   * check from that list so a table added to the registry is covered, and a report a legal hold keeps keeps the people it names. Returns how many SUBJECT rows went. One
   * transaction. When it deleted anything it moves the erasure epoch, so another process forgets those people. A store without it never ages identities out.
   */
  purgeIdleSubjects?(before: number): number;

  /** A counter that moves on every erase (and the finish of one, and an identity age-out that deleted someone) and on nothing else; persists with the store and is shared by every process on the database. Starts at 0. */
  erasureEpoch(): number;

  // Legal hold (0.2.0). REQUIRED. `cw.legal` is the only caller. A hold protects one report and what hangs on it (see {@link HeldSet}): while it is open, EVERY purge
  // (`purgeReports`, `purgeSanctions`, `purgeNotices`, `purgeAppeals`, `clearAppealStatements`, `purgeAi`, `purgeAiActions`, `purgeAudit`) and `eraseSubjects` leave its rows alone,
  // whatever their age and whatever the caller passed: the store consults its own holds, so no caller can forget one.

  /**
   * Place a hold. Returns true when this call placed it; false (nothing changed) while the report is already held. A report whose earlier hold was released can be held
   * again (the released row is replaced). The store does not check that the report exists: the caller does.
   */
  placeHold(row: HoldRow): boolean;

  /** Release the open hold of a report at `at`, by `by`. True only when this call released one. The row stays, with its release. */
  releaseHold(reportId: string, by: string, at: number): boolean;

  /** The hold row of a report (open or released), or null when it was never held. A copy. */
  loadHold(reportId: string): HoldRow | null;

  /** The open holds, oldest first (`heldAt`, then report id). Copies. */
  listHolds(): HoldRow[];

  /** The report ids and sanction groups the open holds protect (see {@link HeldSet}). */
  heldSet(): HeldSet;

  /** The sanction groups whose rows cite this report (`report_id`), oldest first by first write: what a decision of the report wrote. Empty for an unknown report. */
  sanctionGroupsOfReport(reportId: string): string[];

  // The urgent lane, the staff workflow and Insights (0.2.0). OPTIONAL: a store without them cannot run `desk.workflow` (`createChatwarden` says so) and the urgent lane
  // and Insights degrade to nothing. All SYNCHRONOUS, in `transaction` like every report write. A write that changes the open count, the urgent count, an escalation, a
  // hand-off or a comment moves `changeToken()` inside the same transaction; an undone transaction leaves it as it was. Counts of lines (`addChatCounts`) never move it.
  // Both first-party stores implement them.

  /** Set an OPEN report's urgent flag. True when this call changed it; false (nothing changed) for an unknown or decided report or when it already had that value. */
  setReportUrgent?(id: string, on: boolean): boolean;

  /**
   * Settle a report's PENDING activity check (see `ActivityCheck`): replace it with `check` only while the stored one is pending, in one update. True when it did; false (nothing changed) for an unknown
   * report, one with no check or one already settled. OPTIONAL: a store without it never gets a pending check. Both first-party stores implement it.
   */
  settleActivityCheck?(id: string, check: ActivityCheck): boolean;

  /**
   * The reports filed at or after `since` whose activity check is pending and due (`settleAt <= now`), oldest first, at most `limit` (the retention pass settles them). OPTIONAL like
   * `settleActivityCheck`.
   */
  listPendingActivityChecks?(since: number, now: number, limit: number): ReportRecord[];

  /** Record the hand-off of a report (any status). The FIRST call wins: true when it recorded `by` and `at`, false (nothing changed) afterwards or for an unknown report. */
  setHandoff?(id: string, by: string, at: number): boolean;

  /**
   * Ask for a second look at an OPEN report (`patch`), replacing an earlier ask, or clear it (`null`). True when this call changed it; false for an unknown or decided report
   * or when there was nothing to change. `to` must be `'senior'` or `'owner'`: anything else throws and writes nothing.
   */
  setEscalation?(id: string, patch: { to: 'senior' | 'owner'; by: string; at: number } | null): boolean;

  /** How many reports are open and urgent; with `scope`, only those whose scope is one of these (an empty list counts none). */
  countOpenUrgent?(scope?: readonly string[]): number;

  /** How many open reports are escalated, by the role asked. */
  countOpenEscalated?(): Record<'senior' | 'owner', number>;

  /**
   * Add an entry to a report's thread. False (nothing written) when the report does not exist or already holds {@link COMMENTS_PER_REPORT_MAX} entries; a clashing id or an
   * unknown `kind` or `role` throws. The report may be decided: a thread outlives the decision.
   */
  insertComment?(row: CommentRow): boolean;

  /** A report's thread, oldest first (`at`, then `id`). Copies. Empty for an unknown report. */
  listComments?(reportId: string): CommentRow[];

  /** Delete one entry. True when it removed one. */
  deleteComment?(id: string): boolean;

  /** How many entries a report's thread holds. */
  countComments?(reportId: string): number;

  /**
   * Delete reports whose `reportedReason` is `reason` and whose `createdAt < before` (strict), with their staff comments, recorded decisions and AI reads, in one
   * transaction; a report held for legal reasons is skipped. The welfare retention clock. Returns how many reports it deleted.
   */
  purgeReportsByReason?(reason: string, before: number): number;

  /** Add to the line counts of a UTC day (`YYYY-MM-DD`), made when there is none: additive, so two connections add correctly. Never moves the change token. */
  addChatCounts?(day: string, delivered: number, refused: number): void;

  /** The line counts of the days `fromDay` to `toDay` inclusive, ordered by day. Copies. */
  chatCounts?(fromDay: string, toDay: string): ChatDayRow[];

  /** Delete the line counts of days strictly before `beforeDay`. Returns how many rows went. */
  purgeChatCounts?(beforeDay: string): number;

  /** The shared pacer's row for (`roomId`, `who`), or null for none. A copy. */
  paceLoad?(roomId: string, who: string): PaceStateRow | null;

  /**
   * Read the row (null for none), run `fn(prev)` exactly once, store what it returns for this (`roomId`, `who`) and return it, as one atomic step: two processes updating one key
   * serialise (SQLite: one `BEGIN IMMEDIATE` transaction) and none of the two updates is lost. A throw from `fn` stores nothing and rethrows. `fn` is synchronous and must not call the store.
   */
  paceUpdate?(roomId: string, who: string, fn: (prev: PaceStateRow | null) => PaceStateRow): PaceStateRow;

  /** Delete one room's rows. Returns how many went. */
  paceDropRoom?(roomId: string): number;

  /** Delete the rows whose `touchedAt` is strictly before `before`. Returns how many went. */
  paceSweep?(before: number): number;

  /** The reports created at or after `since`, newest first, at most `limit` (clamped to at least 1), as {@link InsightRow}s: no text, subject, handle or actor. */
  insightRows?(since: number, limit: number): InsightRow[];
}

// ---------------------------------------------------------------------------
// Matcher (structural; the real one lives in @chatwarden/matcher)
// ---------------------------------------------------------------------------

/**
 * What core needs from a profanity filter: given chat text, whether it holds ordinary swearing, and the text with
 * that swearing masked. Declared here so core carries no word data and never imports `@chatwarden/profanity`,
 * whose `createProfanityFilter` returns one. `text` equals the input when there is no hit. It is never a slur
 * check (the {@link Matcher} does that) and a hit is never a rule violation.
 */
export interface ProfanityFilter {
  apply(text: string): { hit: boolean; text: string };
}

/**
 * What core needs from a term matcher: given chat text, the id of the term it hit, or null.
 * Declared here so core never imports `@chatwarden/matcher`; the matcher package's own
 * `Matcher` and `LiveTerms` satisfy it structurally. The term id is for strike records only
 * and never goes to a player.
 */
export interface Matcher {
  match(text: string): { termId: string } | null;
  /**
   * Every match as a range on the ORIGINAL text (`end` exclusive), for masking a blocked line in a player
   * notice. Optional: a matcher without it simply cannot mask, and the caller must then withhold the line.
   * Empty exactly when `match` is null.
   */
  spans?(text: string): Array<{ start: number; end: number; termId: string }>;
  /**
   * The same check for a NAME (a handle, a table or deck name) rather than a chat line: the matcher also reads the
   * name split into words (underscores, camel-case humps, digit runs), so `Zorbak_99` is caught. Optional: without
   * it `names.check` falls back to `match`.
   */
  matchName?(name: string): { termId: string } | null;
  /**
   * Is this NAME one of the protected `entries` (`names.reserved`)? Read as whole words by skeleton (look-alikes and leetspeak folded, a space, underscore, hump or digit run a word break); a name whose whole skeleton is
   * one of `allow` is never a match. Optional: without it `names.reserved` does nothing and the kit says so once (`chatwarden.names_reserved_unsupported`). The kit hands over the same frozen arrays until the settings change.
   */
  matchReserved?(name: string, entries: readonly string[], allow: readonly string[]): boolean;
}

// ---------------------------------------------------------------------------
// Platform
// ---------------------------------------------------------------------------

/**
 * What the adopter game or chat server supplies. `identify` reads whatever a connection looks like in the
 * adopter stack (a request, a socket, a session) and returns who is behind it, RAW (see {@link RawWho}).
 * `notify` is optional: it is how the kit tells your client that a player has notices waiting.
 */
export interface Platform {
  identify(ctx: unknown): RawWho;
  /**
   * Told after a notice is written, with the person's SUBJECT ID and how many notices are pending. The subject id is
   * an identifier: use it only to find that player's live connection on your server, then send the client the
   * notices (`notices.pending`), never the id. Map back from the subject on the server only. Fenced: a throw or a
   * rejection is logged (`notices.notify_failed`) and never reaches the caller. Called with the platform as `this`.
   */
  notify?(who: SubjectId, event: { type: 'notice_pending'; count: number }): void | PromiseLike<unknown>;
}
