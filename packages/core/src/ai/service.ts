import type { AuditRecordInput } from '../audit.js';
import type { Subscribe } from '../events.js';
import type { Suggestion } from '../ladder.js';
import { errorClass, safeWarn } from '../log.js';
import type { ResolvedProfile } from '../profile.js';
import { AI_DAILY_CALLS_DEFAULT } from '../profile.js';
import { evidenceOfReason, suggestedRule } from '../reporting.js';
import type { CommunityRules, RuleRef } from '../rules.js';
import { CONDUCT_LEVELS } from '../types.js';
import type { AiActionRow, AiActionState, AiReadRow } from '../types.js';
import type { AiOutcomeInsert, AiVerdict, Clock, ConductLevel, Logger, ReportRecord, SanctionKind, Store, SubjectId } from '../types.js';
import { agreementOf } from './agreement.js';
import type { StepLike } from './agreement.js';
import { Breaker } from './breaker.js';
import { emptyStats } from './inert.js';
import { CallWindow, startOfUtcDay, utcDayLabel } from './budget.js';
import { prepareCase } from './case.js';
import type { Prepared } from './case.js';
import { ActPath } from './act.js';
import { createActing } from './acting.js';
import type { ActingStore, AiActingFacade, AiActingState } from './acting.js';
import { AI_ACT_CAPS_DEFAULTS, checkActCaps } from './caps.js';
import type { AiActCaps } from './caps.js';
import type { ActStep, HoldbackHasher } from './actPlan.js';
import { aiActorOf } from './actorId.js';
import { challengeClears, readsClear } from './clear.js';
import { assertWithinCeilings, AICeilingError } from './ceilings.js';
import { actionsOnTarget, AI_EXAMPLES_MIN, pickExampleLines } from './casebook.js';
import type { AiOutcomeArgs } from './casebook.js';
import { suggest as ladderSuggest } from '../ladder.js';
import { AI_GATE_DEFAULTS, AI_RECENT_DAYS, checkGateConfig, evaluateCell } from './gates.js';
import type { AiAppealFacts, AiCellCounts, AiCellGate, AiGateConfig } from './gates.js';
import { reachOf } from './reach.js';
import type { AiReach } from './reach.js';
import { aiPolicyText } from './prompt.js';
import { sha256Hex } from '../crypto.js';
import type { ActionProposer, AIExampleInput, AIRead, AISignal, ModerationAI } from './types.js';
import { isFinalRow, Meter, runRead } from './worker.js';
import type { AiPathPatch, AiStore, ReadEnd, WorkerEnv } from './worker.js';

// The AI service (design sections 4 and 6): listens for new reports and only enqueues; a small worker pool reads them off the ack
// path; a sweeper fills the gaps; the facade (`cw.ai`) answers the hub. Everything fails soft: any error here is logged by class and
// the caller gets what it would get with the AI off. This module never imports a sanction module: the AI advises, it cannot act.

/**
 * What the code decides about the AI. The adapter and the ceilings on level and spend are code, never the hub's.
 */
export interface AiOptions {
  /** The model behind the reads. Runs on the server only. */
  adapter: ModerationAI;
  /**
   * The highest level the hub may switch to. Default 2. 3 (act, within the gates) needs `act`; 4 (watch) needs `watch` and `act`. The hub's own level stays 0 to 2: levels
   * 3 and 4 are reached through the owner's acting switch (`cw.ai.acting`), never through the settings.
   */
  maxLevel?: 1 | 2 | 3 | 4;
  /** The most the AI may spend in a UTC day, in micro-dollars (1 = $0.000001). Default 1 000 000 ($1.00). Set in code: a hub cannot raise it. */
  dailyBudgetMicros?: number;
  /** The most calls in any minute. Default 30. */
  perMinuteCalls?: number;
  /** The most reads in flight at once. Default 2. */
  concurrency?: number;
  /** The hard deadline for one call, in milliseconds. Default 30 000. */
  timeoutMs?: number;
  /**
   * `'raw'` (default) sends a line the filter touched (blocked, or starred in the room) as typed: the model needs the words to judge
   * intent. `'mask'` sends it masked instead (a starred line as the room saw it, a blocked line as stars). Read the adapter's README
   * before leaving the default: the provider receives abusive text.
   */
  blockedLines?: 'raw' | 'mask';
  /** Reserved. No room tag, and no tag value, is ever sent to a provider in this release. */
  contextTags?: string[];
  /**
   * Level 3, in code (design 6.3). Without it, and with `maxLevel` below 3, nothing here exists. In this release the AI only runs in SHADOW: every step of acting runs and
   * records "would have acted"; nothing is written to a player.
   */
  act?: AiActOptions;
  /** Level 4 (watch), design only in this release: required for `maxLevel: 4` and nothing more. */
  watch?: { disclosed: true };
}

/**
 * The code-side options of level 3 (acting). Every number is held inside its band (design 5.4) or `createChatwarden` throws; the hub cannot move any.
 */
export interface AiActOptions {
  /** Default true when `act` is given. False is the kill switch in code: the acting state is pinned to `off`, whatever the store says. */
  enabled?: boolean;
  /** The adapter for the confirming read. Default: the same adapter. A second, larger model is better. */
  confirmAdapter?: ModerationAI;
  /** The gate numbers (design 5.2) inside their bands (`AI_GATE_BANDS`). */
  gates?: Partial<AiGateConfig>;
  /** The caps, the hold, the shadow period and the holdback share inside their bands (`AI_ACT_CAPS_BANDS`). */
  caps?: Partial<AiActCaps>;
}

/** Where the AI stands, for Settings. */
export interface AiStatus {
  /** An adapter is configured. */
  available: boolean;
  /** The effective level: the lower of the hub's setting and `maxLevel`; 0 without an adapter. */
  level: 0 | 1 | 2;
  maxLevel: 0 | 1 | 2 | 3 | 4;
  state: 'ok' | 'paused_budget' | 'unavailable' | 'off';
  /** Today's spend (UTC), in micro-dollars, from the store. */
  spentMicros: number;
  capMicros: number;
  /** The owner's ceiling on calls in a UTC day (`profile.ai.dailyCalls`); `reads` is counted against it. */
  capCalls: number;
  /** The UTC day the spend is for, `YYYY-MM-DD`. */
  day: string;
  /** Calls made today (UTC), from the store. */
  reads: number;
  /** The share of input tokens the provider served from its cache, over the calls this process made; null before any. */
  cacheHitRate: number | null;
  /** Answers core refused, by validator code, since this process started. Codes only, never text. */
  invalid: Record<string, number>;
}

/**
 * One AI action as the hub lists it (design 6.3). `state` is `shadow` for "would have applied" (nothing was written to a player). Carries a person ref: staff only, never a player.
 */
export interface AiActionView {
  reportId: string;
  actionId: string;
  state: 'shadow' | 'active' | 'confirmed' | 'undone';
  rule: number;
  level: 'hostile' | 'severe';
  kind: SanctionKind;
  durationMs: number | null;
  /** When the row was made (the list is newest first by this, and the cursor is made of it). */
  createdAt: number;
  actedAt: number;
  reviewDueAt: number;
  overdue: boolean;
  reviewedAt: number | null;
  reviewedBy: string | null;
  undoCode: AiActionRow['undoCode'];
  groupId: string | null;
  person: SubjectId;
  model: string | null;
}

/**
 * `cw.ai.actions`: read-only in the shadow release (confirming and undoing arrive with acting).
 */
export interface AiActionsFacade {
  /** Newest first. `state` is one of the four states an action can be viewed in, or `all` (the default). `after` is the cursor of the last row of the previous page. Never throws. */
  list(q?: { state?: AiActionView['state'] | 'all'; limit?: number; after?: { at: number; id: string } }): AiActionView[];
  get(reportId: string): AiActionView | null;
  /** Counts for the queue chip and the review-debt gate. */
  due(): { unreviewed: number; overdue: number; oldestMs: number | null };
}

/** What the queue carries for a report: no summary, no line ids. */
export interface AiBrief {
  severity: ConductLevel;
  confidence: AIRead['confidence'];
  rule: number | 'uncovered' | null;
  /** The read was made from older rules or an older version of the case. */
  stale: boolean;
  injectionSuspected: boolean;
  /** Level 2 and a recommendation that is not `unclear`. */
  hasRecommendation: boolean;
}

/** The step the ladder gives for the AI's conduct level: what a one-click accept may fill. */
export interface SuggestionStep {
  kind: SanctionKind;
  durationMs: number | null;
  label: string;
}

/** A stored read as the case page shows it. */
export interface AiReadView {
  /** The read's id: what a decision echoes back. */
  id: string;
  severity: ConductLevel;
  rule: number | 'uncovered' | null;
  summary: string;
  /** Real line ids, at most 5. */
  evidenceLineIds: string[];
  confidence: AIRead['confidence'];
  /** From older rules, or from an older version of the case. */
  stale: boolean;
  injectionSuspected: boolean;
  model: string | null;
  /** When the read was started, epoch ms. */
  at: number;
  /** How many signal counts the read was shown (`feeds.ai`); absent when it was shown none. Only the number: the counts stay in the stored row. */
  contextSignals?: number;
  /** Level 2 only. */
  recommendation: null | {
    verdict: 'upheld' | 'noted' | 'no_action' | 'unclear';
    severity: ConductLevel;
    rule: number | 'uncovered' | null;
    evidenceLineIds: string[];
    /** `cw.suggest` for the AI's conduct level, now; null when it names no action. */
    step: SuggestionStep | null;
    /** `step` is within the ceilings (a warning, a note or a restriction of at most 24 hours, with a line by the reported person cited). */
    stepWithinCeiling: boolean;
  };
}

/** The casebook counts for one rule. */
export interface AiStatsRuleView {
  rule: number | 'uncovered' | null;
  decided: number;
  agree: number;
  override: number;
  none: number;
  falsePositives: number;
  /** Decisions that were a one-click accept of the AI's pre-fill. */
  oneClick: number;
}

/** The casebook, overall and per rule. */
export interface AiStatsView {
  since: number;
  decided: number;
  agree: number;
  override: number;
  none: number;
  falsePositives: number;
  oneClick: number;
  /** agree / (agree + override); null with neither. */
  agreementRate: number | null;
  /** falsePositives / (agree + override); null with neither. */
  falsePositiveRate: number | null;
  /** oneClick / (agree + override): how often a shown recommendation was accepted as it stood; null with none shown. */
  oneClickRate: number | null;
  rules: AiStatsRuleView[];
}

/** What `cw.ai.readAgain` answers. */
export type AiReadAgain =
  | AiReadView
  | 'pending'
  | 'budget'
  | 'off'
  | 'rate'
  /** The read for this input ended without an answer and a moderator already retook it once: there is nothing more to ask. */
  | 'final'
  /** The breaker is open or the call window is full: nothing can be called for `retryAfterMs`. */
  | { unavailable: { retryAfterMs: number } };

/**
 * `cw.ai`. Every method is safe to call at any time: with the AI off, without an adapter or with a failing provider or store it
 * answers as if there were no AI (null, an empty map, `'off'`), and never throws.
 */
export interface AiFacade {
  /** The effective level now: what is read and recommended, 0 to 2. Levels 3 and 4 are {@link AiFacade.effectiveLevel}. */
  level(): 0 | 1 | 2;
  /**
   * For display: 3 when the level is 2, the code allows 3 (`maxLevel`) and the owner has put acting in shadow or on (`acting.state().mode`), else `level()`. Level 4 does not exist
   * in this release. Never used to decide anything: the act path reads the acting state itself.
   */
  effectiveLevel(): 0 | 1 | 2 | 3 | 4;
  /** The owner's acting switch (design 6.3). Every method refuses when acting is not available. */
  readonly acting: AiActingFacade;
  /** What the AI did or, in shadow, would have done (design 6.3). Staff only: it names a person. Empty when the AI is off. */
  readonly actions: AiActionsFacade;
  status(): AiStatus;
  /**
   * The newest finished read of a report as the case page shows it, or null. At level 0 nothing is read from the store. With
   * `open: true` (the case page) a report with no read, or a stale one, is queued for a (re)read.
   */
  read(reportId: string, opts?: { open?: boolean }): AiReadView | null;
  /**
   * Whether a read of this report is on its way now, so the case page may wait for one: the effective level is 1 or 2, an adapter is
   * configured, the breaker is closed, neither daily cap (money, calls) is reached, the report is open and its read has not ended
   * without an answer. False otherwise, and on any failure; the page then renders exactly as with the AI off.
   */
  expected(reportId: string): boolean;
  /**
   * True when the AI is on (level 1 or 2) and does not read this report because it is about play or a name: the AI reads chat only (0.2.2). The reason comes from the
   * report's reason as it is now. False for a chat or neutral report, an unknown one, and at level 0. The case page says so in one line.
   */
  chatOnly(reportId: string): boolean;
  /**
   * "Read again": the stored read when the input has not changed (no call), else a call is queued and the answer is `'pending'`.
   * `'off'` at level 0 or for a report that is gone or decided, `'budget'` at the daily money or call cap, `'rate'` once `actor` has
   * asked 10 times in a minute (counted in this process; every answer below uses an ask), `{ unavailable }` while the breaker is open or
   * the call window is full, and `'final'` when the read for this input ended without an answer (declined, invalid twice, fatal, given
   * up) and an explicit ask has already retaken it once. The first explicit ask on such a row retakes it (`'pending'`): it is charged
   * to the spend and audited like any other read.
   */
  readAgain(reportId: string, actor: string): Promise<AiReadAgain>;
  /** The queue's brief of each report that has a read. Reports without one are absent. */
  briefs(reportIds: readonly string[]): Map<string, AiBrief>;
  /** The casebook counts for decisions at or after `since` (default: the last 30 days). */
  stats(q?: { since?: number }): AiStatsView;
  /**
   * The one function the appeals inbox calls when a decision is reversed on appeal: the report's casebook row can never teach as a
   * positive example again and loses its example text. With `{ corrective: true }` (a REVOKE: a second moderator found the decision
   * wrong) the example text is kept and becomes a corrective example, and the row counts as an AI false positive when the AI had
   * recommended action. Without it (a REDUCE: the rule applied, the sanction was too heavy) the row only stops teaching: it is not a
   * false positive and teaches nothing. True when the report has a row.
   */
  markReversed(reportId: string, opts?: { corrective?: boolean }): boolean;
  /** A senior's "don't teach" mark on a decided case: the row can never teach again and loses its example text. True when the report has a row. */
  dontTeach(reportId: string): boolean;
  /**
   * Every cell the profile could ever act on (each active rule number x the levels in `profile.aiAutoAct`), with each gate's value, its need and whether it
   * holds, and the reach preview. Read-only: it computes from the stored outcomes and the clock, never from a number a client sent, and nothing in it lets
   * the AI act (`actingAvailable` is false until the acting release). Staff only. Never throws; an empty view (no cells) with the AI off, without an
   * adapter, with a store that lacks the gate query, or on any failure.
   */
  gates(): AiGatesView;
  /** Resolves when no read is queued or running (tests, graceful shutdown). */
  idle(): Promise<void>;
  /** Run the sweeper once. The timer does this every 60 seconds. */
  sweep(): Promise<void>;
  /** Stop the sweeper and abort the calls in flight. `cw.close()` does this. */
  close(): void;
}

/**
 * What `cw.ai.gates()` answers (design 6.3). Every field is a number, a boolean, null or a fixed word: no identifier, no text, no report id.
 */
export interface AiGatesView {
  version: 1;
  /** The window every count is over, in days. */
  windowDays: number;
  /** When the view was computed (epoch ms, the kit's clock). */
  at: number;
  /** False until the acting release: an open cell here is a number on a dashboard, not a licence. */
  actingAvailable: boolean;
  cells: AiGateCell[];
  instance: {
    capHour: { used: number; max: number };
    capDay: { used: number; max: number };
    reviewDebt: { unreviewed: number; oldestMs: number | null; max: number; maxMs: number };
  };
}

/**
 * One cell of {@link AiGatesView}. `excluded` is true for a rule the owner said the AI may never act on (`ai.actExcludeRules`): it is shown, with its
 * numbers, and never open.
 */
export type AiGateCell = AiCellGate & { reach: AiReach[]; counts: AiCellCounts; appeals: AiAppealFacts; actsToday: number; excluded: boolean };

/** What {@link AiService.confirmRead} answers. */
export type ConfirmEnd = { state: 'ok'; readId: string; read: AIRead } | { state: 'none' } | { state: 'wait' };

/** How often the sweeper runs. */
export const SWEEP_EVERY_MS = 60_000;
/** The most reports one sweep queues. */
export const SWEEP_BATCH = 20;
/** The most stale reads one idle sweep queues. */
export const STALE_PER_SWEEP = 5;
/** How many times one moderator may ask for a read again in a minute. */
export const READ_AGAIN_PER_MINUTE = 10;
/** The most reports the sweeper remembers as not to be queued (and the most final reads it remembers). */
export const PARKED_MAX = 2000;
/** How many recent open reports a sweep looks at. */
const SWEEP_SCAN = 200;
const PREPARED_CACHE_MAX = 500;
const STATS_DEFAULT_WINDOW_MS = 30 * 24 * 3_600_000;

const DEFAULTS = { maxLevel: 2, dailyBudgetMicros: 1_000_000, perMinuteCalls: 30, concurrency: 2, timeoutMs: 30_000 } as const;

export { aiActorOf };

/** The AI methods a store must have, read off it by name (a static read each, so the lint's view of "no computed access" holds here too). */
function probeStore(store: Store): Record<string, unknown> {
  return {
    reserveAiRead: store.reserveAiRead,
    completeAiRead: store.completeAiRead,
    failAiRead: store.failAiRead,
    loadAiRead: store.loadAiRead,
    loadAiReads: store.loadAiReads,
    loadAiReadById: store.loadAiReadById,
    loadAiReadFor: store.loadAiReadFor,
    listAiRetries: store.listAiRetries,
    aiSpendSince: store.aiSpendSince,
    insertAiOutcome: store.insertAiOutcome,
    loadAiOutcome: store.loadAiOutcome,
    markAiOutcome: store.markAiOutcome,
    aiExamples: store.aiExamples,
    aiTeachableCount: store.aiTeachableCount,
    aiStats: store.aiStats,
  };
}

function missingAiMethods(store: Store): string[] {
  return Object.entries(probeStore(store))
    .filter(([, fn]) => typeof fn !== 'function')
    .map(([name]) => name);
}

/** The patch the AI module may send, checked at runtime too (a cast cannot widen it): refuse a queued row with a code, or record the confirming read. Anything else throws. */
function aiPathPatch(from: readonly AiActionState[], patch: unknown): AiPathPatch {
  const keys = typeof patch === 'object' && patch !== null ? Object.keys(patch) : [];
  const p = patch as Record<string, unknown>;
  if (from.length === 1 && from[0] === 'queued') {
    if (keys.length === 2 && p.state === 'refused' && typeof p.refusedCode === 'string' && keys.includes('refusedCode')) return { state: 'refused', refusedCode: p.refusedCode };
    if (keys.length === 1 && typeof p.confirmReadId === 'string') return { confirmReadId: p.confirmReadId };
  }
  throw new TypeError('the AI module may only refuse a queued action row or record its confirming read');
}

/**
 * What the owner's switch needs of the store: the acting state, its conditional write and the probes that say the action rows are kept. It is the acting facade's own handle (frozen,
 * four calls through), apart from {@link AiStore}: the AI module that reads and queues has no way to write the state the owner's switch holds.
 */
function actingStoreOf(store: Store): ActingStore {
  return Object.freeze({
    ...(typeof store.aiActingState === 'function' ? { aiActingState: () => store.aiActingState!() } : {}),
    ...(typeof store.setAiActingState === 'function' ? { setAiActingState: (...a: Parameters<NonNullable<Store['setAiActingState']>>) => store.setAiActingState!(...a) } : {}),
    ...(typeof store.insertAiAction === 'function' ? { insertAiAction: () => undefined } : {}),
    ...(typeof store.loadAiAction === 'function' ? { loadAiAction: () => undefined } : {}),
    ...(typeof store.transitionAiAction === 'function' ? { transitionAiAction: () => undefined } : {}),
    ...(typeof store.dueAiActions === 'function' ? { dueAiActions: () => undefined } : {}),
  });
}

/**
 * The store as the AI module may hold it: a frozen plain object with ONLY the AI methods, `loadReport`, `listReports`, `aiGateRows` and the acting state, each a call through to the
 * real store (so a spy on the store still sees it); throws a plain error when the store has not got the AI methods. This is the runtime half of the seam (the `AiStore` type is the compile-time half
 * and the lint the third): a cast, a computed key or `Reflect` on this object finds no writer, because the object has none.
 */
export function requireAiStore(store: Store): AiStore {
  const missing = missingAiMethods(store);
  if (missing.length > 0) {
    throw new Error(`createChatwarden: the AI needs a store with the AI methods (${missing.join(', ')}); use the memory or SQLite store, or leave the "ai" option out`);
  }
  const narrow: AiStore = {
    reserveAiRead: (...a) => store.reserveAiRead!(...a),
    completeAiRead: (...a) => store.completeAiRead!(...a),
    failAiRead: (...a) => store.failAiRead!(...a),
    loadAiRead: (...a) => store.loadAiRead!(...a),
    loadAiReads: (...a) => store.loadAiReads!(...a),
    loadAiReadById: (...a) => store.loadAiReadById!(...a),
    loadAiReadFor: (...a) => store.loadAiReadFor!(...a),
    listAiRetries: (...a) => store.listAiRetries!(...a),
    aiSpendSince: (...a) => store.aiSpendSince!(...a),
    insertAiOutcome: (...a) => store.insertAiOutcome!(...a),
    loadAiOutcome: (...a) => store.loadAiOutcome!(...a),
    markAiOutcome: (...a) => store.markAiOutcome!(...a),
    aiExamples: (...a) => store.aiExamples!(...a),
    aiTeachableCount: (...a) => store.aiTeachableCount!(...a),
    aiStats: (...a) => store.aiStats!(...a),
    loadReport: (...a) => store.loadReport(...a),
    listReports: (...a) => store.listReports(...a),
    ...(typeof store.aiGateRows === 'function' ? { aiGateRows: (...a) => store.aiGateRows!(...a) } : {}),
    ...(typeof store.aiActingState === 'function' ? { aiActingState: () => store.aiActingState!() } : {}),
    loadClaims: (...a) => store.loadClaims(...a),
    ...(typeof store.insertAiAction === 'function' ? { insertAiAction: (...a) => store.insertAiAction!(...a) } : {}),
    ...(typeof store.loadAiAction === 'function' ? { loadAiAction: (...a) => store.loadAiAction!(...a) } : {}),
    ...(typeof store.transitionAiAction === 'function' ? { transitionAiAction: (id, from, patch) => store.transitionAiAction!(id, from, aiPathPatch(from, patch)) } : {}),
    ...(typeof store.dueAiActions === 'function' ? { dueAiActions: (...a) => store.dueAiActions!(...a) } : {}),
    ...(typeof store.listAiActions === 'function' ? { listAiActions: (...a) => store.listAiActions!(...a) } : {}),
    ...(typeof store.aiActionCounts === 'function' ? { aiActionCounts: (...a) => store.aiActionCounts!(...a) } : {}),
    ...(typeof store.aiActedCount === 'function' ? { aiActedCount: (...a) => store.aiActedCount!(...a) } : {}),
    ...(typeof store.aiActionsOnSubjects === 'function' ? { aiActionsOnSubjects: (...a) => store.aiActionsOnSubjects!(...a) } : {}),
    ...(typeof store.aiUnreviewed === 'function' ? { aiUnreviewed: (...a) => store.aiUnreviewed!(...a) } : {}),
  };
  return Object.freeze(narrow);
}

/**
 * Check the AI option before anything is started (throws a plain error for a bad one) and name the AI methods the store lacks. A store that
 * lacks some leaves the AI inert: `createChatwarden` says so once and carries on, as it does for any optional Store method.
 */
export function checkAiSetup(store: Store, options: AiOptions): string[] {
  checkOptions(options);
  return missingAiMethods(store);
}

/** `ai.act` after checking: the kill switch, the confirming adapter, and the gate numbers and caps, each inside its band. */
interface CheckedAct {
  enabled: boolean;
  confirmAdapter: ModerationAI;
  gates: AiGateConfig;
  caps: AiActCaps;
}

const isAdapter = (a: unknown): a is ModerationAI =>
  typeof a === 'object' && a !== null && typeof (a as ModerationAI).id === 'string' && (a as ModerationAI).id !== '' && typeof (a as ModerationAI).read === 'function';

function checkAct(o: AiOptions, primary: ModerationAI): CheckedAct | null {
  const act: unknown = o.act;
  if (act === undefined) {
    if (o.maxLevel === 3 || o.maxLevel === 4) throw new TypeError('createChatwarden: ai.maxLevel 3 or more needs the ai.act option');
    return null;
  }
  if (typeof act !== 'object' || act === null || Array.isArray(act)) throw new TypeError('createChatwarden: ai.act must be an object');
  const a = act as AiActOptions;
  for (const key of Object.keys(a)) if (!['enabled', 'confirmAdapter', 'gates', 'caps'].includes(key)) throw new RangeError(`createChatwarden: ai.act.${key} is not an acting option`);
  if (a.enabled !== undefined && typeof a.enabled !== 'boolean') throw new TypeError('createChatwarden: ai.act.enabled must be true or false');
  if (a.confirmAdapter !== undefined && !isAdapter(a.confirmAdapter)) throw new TypeError('createChatwarden: ai.act.confirmAdapter must be a ModerationAI ({ id, read })');
  return { enabled: a.enabled !== false, confirmAdapter: a.confirmAdapter ?? primary, gates: checkGateConfig(a.gates), caps: checkActCaps(a.caps) };
}

function checkOptions(o: AiOptions): Required<Omit<AiOptions, 'adapter' | 'contextTags' | 'act' | 'watch'>> & { contextTags: string[]; act: CheckedAct | null } {
  const a: unknown = o?.adapter;
  if (typeof a !== 'object' || a === null || typeof (a as ModerationAI).id !== 'string' || (a as ModerationAI).id === '' || typeof (a as ModerationAI).read !== 'function') {
    throw new TypeError('createChatwarden: ai.adapter must be a ModerationAI ({ id, read })');
  }
  const maxLevel = o.maxLevel ?? DEFAULTS.maxLevel;
  if (maxLevel !== 1 && maxLevel !== 2 && maxLevel !== 3 && maxLevel !== 4) throw new RangeError('createChatwarden: ai.maxLevel must be 1, 2, 3 or 4');
  const act = checkAct(o, a as ModerationAI);
  if (maxLevel === 4) {
    const w: unknown = o.watch;
    if (typeof w !== 'object' || w === null || (w as { disclosed?: unknown }).disclosed !== true) throw new TypeError('createChatwarden: ai.maxLevel 4 needs ai.watch ({ disclosed: true })');
  }
  if (o.watch !== undefined && (typeof o.watch !== 'object' || o.watch === null || (o.watch as { disclosed?: unknown }).disclosed !== true)) {
    throw new TypeError('createChatwarden: ai.watch must be { disclosed: true }');
  }
  const whole = (v: unknown, name: string, min: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v < min) throw new RangeError(`createChatwarden: ai.${name} must be a whole number of at least ${min}`);
    return v;
  };
  const dailyBudgetMicros = whole(o.dailyBudgetMicros ?? DEFAULTS.dailyBudgetMicros, 'dailyBudgetMicros', 0);
  const perMinuteCalls = whole(o.perMinuteCalls ?? DEFAULTS.perMinuteCalls, 'perMinuteCalls', 1);
  const concurrency = whole(o.concurrency ?? DEFAULTS.concurrency, 'concurrency', 1);
  const timeoutMs = whole(o.timeoutMs ?? DEFAULTS.timeoutMs, 'timeoutMs', 1);
  const blockedLines = o.blockedLines ?? 'raw';
  if (blockedLines !== 'raw' && blockedLines !== 'mask') throw new RangeError("createChatwarden: ai.blockedLines must be 'raw' or 'mask'");
  const contextTags = o.contextTags ?? [];
  if (!Array.isArray(contextTags) || contextTags.some((t) => typeof t !== 'string')) throw new TypeError('createChatwarden: ai.contextTags must be a list of strings');
  return { maxLevel, dailyBudgetMicros, perMinuteCalls, concurrency, timeoutMs, blockedLines, contextTags: [...contextTags], act };
}

/** What the service needs from the kit around it. */
export interface AiServiceDeps {
  options: AiOptions;
  store: Store;
  clock: Clock;
  logger: Logger | undefined;
  /** The profile in force now (never kept across calls). */
  profile: () => ResolvedProfile;
  rules: CommunityRules;
  /** `cw.suggest`. */
  suggest: (subject: SubjectId, level: ConductLevel | null, rule: RuleRef, ctx: { roomId: string | null }) => Suggestion;
  subscribe: Subscribe;
  /** `cw.audit.record`. */
  audit: (input: AuditRecordInput) => boolean;
  /** How long the text of a casebook example is kept (`retention.aiExamplesMs`); 0 keeps none. */
  exampleRetentionMs: () => number;
  /** The signal counts about a person for the AI read (`feeds.ai`): empty with the feed off. Without it no signals are sent. */
  signals?: (subject: SubjectId) => AISignal[];
  /** The rules with an elevated or high revoke-on-appeal rate (90 days): empty with appeals off. Without it no cautions are sent. */
  cautions?: () => Array<{ rule: number; band: 'elevated' | 'high' }>;
  /**
   * The appeals facts of the cells given (rule number and conduct level), one answer each in the same order: the rule-wide sanctions and revokes over 90 days,
   * and the newest revoke on appeal of an AI sanction in the cell. Without it, or when it throws, every cell reads "appeals not available".
   */
  appealFacts?: (cells: ReadonlyArray<{ rule: number; level: 'hostile' | 'severe' }>) => AiAppealFacts[];
  /** The gate numbers, already checked against their bands (`checkGateConfig`). Default: `ai.act.gates` (checked), else {@link AI_GATE_DEFAULTS}. */
  gateConfig?: AiGateConfig;
  /** Whether in-kit appeals are enabled now (`cw.appeals.enabled()`). Without it acting cannot start: appeals must exist first (ruling 16). */
  appealsEnabled?: () => boolean;
  /**
   * The actor's `propose` (design 6.1): the AI module calls it with three ids and never learns what it does. Without it the AI module queues and confirms nothing, and acting is
   * unavailable.
   */
  propose?: ActionProposer;
  /**
   * `cw.people.automation.get(person).allowed`, false for a store that cannot keep the mark (design 6.4, ruling 17). Every act call site passes it to `automationAllowed`; without one nobody
   * may be acted on.
   */
  automationAllowed?: (person: SubjectId) => boolean;
  /** The reporter's record (design 4.2 check 10): a habitual false reporter, or one with a bad-faith mark. Without it every reporter reads as both, so nothing is acted on. */
  reporter?: (subject: SubjectId) => { habitual: boolean; badFaith: boolean };
  /** A person's canonical id and every merged alias (claims and the marks follow a merge). Default: the person alone. */
  aliases?: (subject: SubjectId) => SubjectId[];
  /** The keyed hash behind the deterministic holdback (the kit's secret is the key). Without it every candidate is held back for a person. */
  holdbackHash?: HoldbackHasher;
}

const DAY_MS = 86_400_000;

/** What a cell with no decision reads: every count zero, no first or last time. */
const emptyCounts = (): AiCellCounts => ({
  qualifying: 0,
  cleanAgree: 0,
  hardOverride: 0,
  reduced: 0,
  deciders: 0,
  firstAt: null,
  lastAt: null,
  recent: { n: 0, cleanAgree: 0 },
  reviewed: { n: 0, confirmed: 0, hardUndo: 0, lastHardUndoAt: null, secondLastHardUndoAt: null },
});
const UNAVAILABLE_APPEALS: AiAppealFacts = Object.freeze({ available: false, ruleSanctions: 0, ruleRevokes: 0, ruleReduces: 0, actRevokeAt: null });

/** The rules the owner said the AI may never act on (`ai.actExcludeRules`, a restrict-only list): whole rule numbers only; anything else is ignored. */
function excludedRules(profile: ResolvedProfile): Set<number> {
  const raw: unknown = (profile.ai as unknown as { actExcludeRules?: unknown }).actExcludeRules;
  return new Set(Array.isArray(raw) ? raw.filter((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1) : []);
}

const ruleOfText = (rule: string | null): number | 'uncovered' | null => (rule === null ? null : /^\d+$/.test(rule) ? Number(rule) : rule === 'uncovered' ? 'uncovered' : null);

/** A suggestion's outcome as a step: a note, a warning or a restriction; none is no step. */
function stepOf(s: Suggestion): SuggestionStep | null {
  const o = s.outcome;
  if (o === 'none') return null;
  if (o === 'note' || o === 'warning') return { kind: o, durationMs: null, label: s.label };
  return { kind: o.kind, durationMs: o.durationMs, label: s.label };
}

/** What {@link AiService.nothingFound} answers. */
export type NothingFound =
  | { state: 'clear' | 'disagrees'; readId: string; secondReadId: string }
  | { state: 'unsure'; readId: string }
  | { state: 'none' | 'wait' };

export class AiService implements AiFacade {
  protected readonly store: AiStore;
  protected readonly clock: Clock;
  protected readonly adapter: ModerationAI;
  protected readonly actor: string;
  protected readonly opts: ReturnType<typeof checkOptions>;
  protected readonly meter = new Meter();
  protected readonly breaker: Breaker;
  protected readonly window: CallWindow;

  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private readonly running = new Map<string, { dirty: boolean }>();
  private readonly parked = new Map<string, number>();
  private readonly retakes = new Set<string>();
  private readonly controllers = new Set<{ abort(): void }>();
  private readonly cache = new Map<string, Prepared>();
  private readonly asked = new Map<string, number[]>();
  private pumpTimer: ReturnType<typeof setTimeout> | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private unsubscribe: (() => void) | undefined;
  private waiters: Array<() => void> = [];
  private policyText: { profile: ResolvedProfile; text: string } | null = null;
  private lastStable = '';
  private stableKey = '';
  private isClosed = false;
  /** The owner's acting switch (`cw.ai.acting`). */
  readonly acting: AiActingFacade;
  readonly actions: AiActionsFacade;
  private readonly act: ActPath;

  /** The dependencies WITHOUT the store: the service reads the store only through `this.store`, the narrow {@link AiStore} (design 6.1), never the full one. */
  protected readonly deps: Omit<AiServiceDeps, 'store'>;

  constructor(deps: AiServiceDeps) {
    const { store, ...rest } = deps;
    this.deps = rest;
    this.store = requireAiStore(store);
    this.clock = deps.clock;
    this.opts = checkOptions(deps.options);
    this.adapter = deps.options.adapter;
    this.actor = aiActorOf(this.adapter.id);
    this.acting = createActing({
      store: actingStoreOf(store),
      clock: deps.clock,
      level: () => this.deps.profile().ai.level,
      maxLevel: this.opts.maxLevel,
      actEnabled: this.opts.act?.enabled === true,
      adapter: true,
      appealsEnabled: () => this.deps.appealsEnabled?.() === true,
      shadowDays: this.opts.act?.caps.shadowDays ?? AI_ACT_CAPS_DEFAULTS.shadowDays,
      shadowCount: (since) => this.shadowCount(since),
    });
    this.actions = this.makeActions();
    this.act = new ActPath({
      store: this.store,
      clock: deps.clock,
      adapterId: this.adapter.id,
      caps: this.opts.act?.caps ?? AI_ACT_CAPS_DEFAULTS,
      available: () => this.actAvailable(),
      level: () => this.level(),
      acting: () => this.actingState(),
      profile: () => this.deps.profile(),
      rules: deps.rules,
      prepare: (report) => this.prepare(report),
      stepOf: (report, rec) => this.actStep(report, rec),
      gates: () => this.gates(),
      confirmRead: (id) => this.confirmRead(id),
      propose: deps.propose,
      appealsEnabled: () => deps.appealsEnabled?.() === true,
      automationAllowed: deps.automationAllowed,
      reporter: deps.reporter,
      aliases: deps.aliases,
      holdback: deps.holdbackHash,
      warn: (event, err) => this.warn(event, err),
    });
    this.breaker = new Breaker(deps.clock);
    this.window = new CallWindow(this.opts.perMinuteCalls);
    // Only enqueue: no await, no store read, so the player's ack never waits for the AI.
    this.unsubscribe = deps.subscribe('report.created', (e) => {
      this.enqueue(e.reportId);
    });
    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    (this.sweepTimer as { unref?: () => void }).unref?.();
  }

  // --- the facade ------------------------------------------------------------------------------------------------------------

  level(): 0 | 1 | 2 {
    try {
      return Math.min(this.deps.profile().ai.level, this.opts.maxLevel) as 0 | 1 | 2;
    } catch (err) {
      this.warn('ai.level_failed', err);
      return 0;
    }
  }

  effectiveLevel(): 0 | 1 | 2 | 3 | 4 {
    try {
      const level = this.level();
      // 3 is a display of "level 2 plus acting in shadow or on"; the act path never asks this, it reads the acting state itself.
      if (level === 2 && this.opts.maxLevel >= 3 && this.actingState().mode !== 'off') return 3;
      return level;
    } catch (err) {
      this.warn('ai.level_failed', err);
      return 0;
    }
  }

  /** The acting state, never throwing: `off` when the store or the clock fails. */
  protected actingState(): AiActingState {
    try {
      return this.acting.state();
    } catch (err) {
      this.warn('ai.acting_failed', err);
      return { mode: 'off', paused: false, modeSince: null, shadowDaysDone: 0, shadowWouldHaveActed: 0, maxLevel: this.opts.maxLevel };
    }
  }

  /** How many reports shadow mode recorded as "would have acted" at or after `since`. */
  protected shadowCount(since: number): number {
    try {
      return this.store.aiActionCounts?.(since).byState.shadow ?? 0;
    } catch (err) {
      this.warn('ai.acting_failed', err);
      return 0;
    }
  }

  /** The act path is on offer: the code allows level 3 (`maxLevel` 3 or more and `ai.act` not disabled), the store keeps action rows, and the kit gave the AI module an actor to propose to. */
  private actAvailable(): boolean {
    const aiStore = this.store;
    return (
      this.opts.act?.enabled === true &&
      this.opts.maxLevel >= 3 &&
      this.deps.propose !== undefined &&
      typeof aiStore.insertAiAction === 'function' &&
      typeof aiStore.loadAiAction === 'function' &&
      typeof aiStore.transitionAiAction === 'function' &&
      typeof aiStore.dueAiActions === 'function'
    );
  }

  /** The ladder's step now for the AI's own rule and conduct level, as a kind and a length; null when it names none or the ladder throws. */
  private actStep(report: ReportRecord, rec: NonNullable<AIRead['recommendation']>): ActStep | null {
    try {
      if (typeof rec.rule !== 'number') return null;
      const step = stepOf(this.deps.suggest(report.targetSubject, rec.severity, rec.rule, { roomId: report.roomId === '' ? null : report.roomId }));
      return step === null ? null : { kind: step.kind, durationMs: step.durationMs };
    } catch (err) {
      this.warn('ai.step_failed', err);
      return null;
    }
  }

  private makeActions(): AiActionsFacade {
    const states: ReadonlyArray<AiActionView['state']> = ['shadow', 'active', 'confirmed', 'undone'];
    const reviewWithin = (): number => (this.opts.act?.caps ?? AI_ACT_CAPS_DEFAULTS).reviewWithinMs;
    const view = (row: AiActionRow): AiActionView | null => {
      if (!states.includes(row.state as AiActionView['state']) || row.kind === null || row.actedAt === null) return null;
      const report = this.store.loadReport(row.reportId);
      const read = this.store.loadAiReadById(row.readId);
      const due = row.reviewDueAt ?? row.actedAt + reviewWithin();
      return {
        reportId: row.reportId,
        actionId: row.id,
        state: row.state as AiActionView['state'],
        rule: Number(row.rule),
        level: row.severity === 'severe' ? 'severe' : 'hostile',
        kind: row.kind,
        durationMs: row.durationMs,
        createdAt: row.createdAt,
        actedAt: row.actedAt,
        reviewDueAt: due,
        overdue: row.state === 'active' && this.clock.now() > due,
        reviewedAt: row.reviewedAt,
        reviewedBy: row.reviewedBy,
        undoCode: row.undoCode,
        groupId: row.groupId,
        person: report?.targetSubject ?? '',
        model: read?.model ?? null,
      };
    };
    return {
      list: (q) => {
        try {
          if (this.level() === 0) return [];
          const state = q?.state === undefined || q.state === 'all' ? states : [q.state];
          return (this.store.listAiActions?.({ state, limit: q?.limit, ...(q?.after === undefined ? {} : { after: q.after }) }) ?? []).flatMap((r) => view(r) ?? []);
        } catch (err) {
          this.warn('ai.actions_failed', err);
          return [];
        }
      },
      get: (reportId) => {
        try {
          const row = typeof reportId === 'string' && this.level() > 0 ? (this.store.loadAiAction?.(reportId) ?? null) : null;
          return row === null ? null : view(row);
        } catch (err) {
          this.warn('ai.actions_failed', err);
          return null;
        }
      },
      due: () => {
        try {
          const u = this.store.aiUnreviewed?.() ?? { n: 0, oldestActedAt: null };
          const now = this.clock.now();
          const overdue = u.n === 0 ? 0 : (this.store.listAiActions?.({ state: 'active', limit: 200 }) ?? []).filter((r) => r.actedAt !== null && now > (r.reviewDueAt ?? r.actedAt + reviewWithin())).length;
          return { unreviewed: u.n, overdue, oldestMs: u.oldestActedAt === null ? null : Math.max(0, now - u.oldestActedAt) };
        } catch (err) {
          this.warn('ai.actions_failed', err);
          return { unreviewed: 0, overdue: 0, oldestMs: null };
        }
      },
    };
  }

  status(): AiStatus {
    const level = this.level();
    let spent = { micros: 0, calls: 0 };
    try {
      spent = this.store.aiSpendSince(startOfUtcDay(this.clock.now()));
    } catch (err) {
      this.warn('ai.status_failed', err);
    }
    const cap = this.opts.dailyBudgetMicros;
    const capCalls = this.dailyCalls();
    let state: AiStatus['state'] = 'ok';
    if (level === 0) state = 'off';
    else if (this.breaker.state() !== 'closed') state = 'unavailable';
    else if (spent.micros >= cap || spent.calls >= capCalls) state = 'paused_budget';
    return {
      available: true,
      level,
      maxLevel: this.opts.maxLevel,
      state,
      spentMicros: spent.micros,
      capMicros: cap,
      capCalls,
      day: utcDayLabel(this.clock.now()),
      reads: spent.calls,
      cacheHitRate: this.meter.cacheHitRate(),
      invalid: { ...this.meter.invalid },
    };
  }

  read(reportId: string, o?: { open?: boolean }): AiReadView | null {
    try {
      const level = this.level();
      if (level === 0 || typeof reportId !== 'string') return null;
      const report = this.store.loadReport(reportId);
      if (report === null) return null;
      const row = this.store.loadAiRead(reportId);
      const open = o?.open === true && report.status === 'open';
      if (row === null || row.read === null) {
        if (open && !this.skips(report)) this.enqueue(reportId);
        return null;
      }
      const prepared = this.prepare(report);
      const view = this.view(row, report, prepared, level);
      if (open && view.stale) this.enqueue(reportId);
      return view;
    } catch (err) {
      this.warn('ai.read_view_failed', err);
      return null;
    }
  }

  /** A report about play or a name: not read (the AI reads chat only). */
  private skips(report: ReportRecord): boolean {
    const kind = evidenceOfReason(this.deps.profile().reporting.reasons, report.reportedReason ?? null);
    return kind === 'play' || kind === 'name';
  }

  chatOnly(reportId: string): boolean {
    try {
      if (this.level() === 0 || typeof reportId !== 'string' || reportId === '') return false;
      const report = this.store.loadReport(reportId);
      return report !== null && this.skips(report);
    } catch (err) {
      this.warn('ai.chat_only_failed', err);
      return false;
    }
  }

  expected(reportId: string): boolean {
    try {
      if (this.level() === 0 || typeof reportId !== 'string') return false;
      if (this.status().state !== 'ok') return false;
      const report = this.store.loadReport(reportId);
      if (report === null || report.status !== 'open') return false;
      if (this.skips(report)) return false;
      const own = this.store.loadAiReadFor(reportId, this.prepare(report).hash);
      return !(own !== null && isFinalRow(own));
    } catch (err) {
      this.warn('ai.expected_failed', err);
      return false;
    }
  }

  readAgain(reportId: string, actor: string): Promise<AiReadAgain> {
    try {
      const level = this.level();
      if (level === 0 || typeof reportId !== 'string') return Promise.resolve('off');
      const report = this.store.loadReport(reportId);
      if (report === null || report.status !== 'open' || this.skips(report)) return Promise.resolve('off');
      if (!this.allowAsk(actor)) return Promise.resolve('rate');
      const prepared = this.prepare(report);
      const row = this.store.loadAiRead(reportId);
      if (row !== null && row.read !== null && row.inputHash === prepared.hash) return Promise.resolve(this.view(row, report, prepared, level));
      const own = this.store.loadAiReadFor(reportId, prepared.hash);
      const now = this.clock.now();
      const today = this.store.aiSpendSince(startOfUtcDay(now));
      if (today.micros >= this.opts.dailyBudgetMicros || today.calls >= this.dailyCalls()) return Promise.resolve('budget');
      // Nothing can be called now: say so, with the wait, rather than queue a job that cannot run.
      if (!this.breaker.available()) {
        const reopens = this.breaker.reopensAt() ?? now;
        return Promise.resolve({ unavailable: { retryAfterMs: Math.max(1000, reopens - now) } });
      }
      if (!this.window.peek(now)) return Promise.resolve({ unavailable: { retryAfterMs: Math.max(1000, this.window.nextFree(now) - now) } });
      // A moderator's explicit ask retakes a FINAL row (one that ended without an answer and will not be tried again by itself) once;
      // the store keeps that on the row, so asking again has nothing left to try, whichever process or restart comes between. A row
      // still waiting for its own retry is not retaken: the ask just makes sure it is queued, and the call waits for its time.
      if (own !== null && isFinalRow(own)) {
        if (own.retaken) return Promise.resolve('final');
        this.retakes.add(reportId);
      } else if (own?.status === 'skipped') {
        // A skipped read made no call: the ask takes it now instead of at its retry time (the caps were checked above).
        this.retakes.add(reportId);
      }
      this.enqueue(reportId, { force: true });
      return Promise.resolve('pending');
    } catch (err) {
      this.warn('ai.read_again_failed', err);
      return Promise.resolve('off');
    }
  }

  /** A sliding minute per actor. Held in memory: it guards the provider's bill from one eager hand, not a security boundary. */
  private allowAsk(actor: string): boolean {
    const now = this.clock.now();
    const key = String(actor);
    const recent = (this.asked.get(key) ?? []).filter((t) => t > now - 60_000);
    if (recent.length >= READ_AGAIN_PER_MINUTE) {
      this.asked.set(key, recent);
      return false;
    }
    recent.push(now);
    this.asked.set(key, recent);
    if (this.asked.size > 1000) this.asked.delete(this.asked.keys().next().value as string);
    return true;
  }

  briefs(reportIds: readonly string[]): Map<string, AiBrief> {
    const out = new Map<string, AiBrief>();
    try {
      const level = this.level();
      if (level === 0 || !Array.isArray(reportIds) || reportIds.length === 0) return out;
      for (const row of this.store.loadAiReads(reportIds)) {
        const read = row.read;
        if (read === null) continue;
        const report = this.store.loadReport(row.reportId);
        if (report === null) continue;
        const rec = read.recommendation;
        out.set(row.reportId, {
          severity: read.severity,
          confidence: read.confidence,
          rule: read.rule,
          stale: this.prepare(report).hash !== row.inputHash,
          injectionSuspected: read.injectionSuspected,
          hasRecommendation: level >= 2 && rec !== null && rec.verdict !== 'unclear',
        });
      }
    } catch (err) {
      this.warn('ai.briefs_failed', err);
      return new Map();
    }
    return out;
  }

  stats(q?: { since?: number }): AiStatsView {
    const since = typeof q?.since === 'number' && Number.isFinite(q.since) ? q.since : this.clock.now() - STATS_DEFAULT_WINDOW_MS;
    try {
      const rows = this.store.aiStats(since);
      const view = emptyStats(since);
      for (const r of rows) {
        view.decided += r.decided;
        view.agree += r.agree;
        view.override += r.override;
        view.none += r.none;
        view.falsePositives += r.falsePositives;
        view.oneClick += r.oneClick;
        view.rules.push({ rule: ruleOfText(r.rule), decided: r.decided, agree: r.agree, override: r.override, none: r.none, falsePositives: r.falsePositives, oneClick: r.oneClick });
      }
      const shown = view.agree + view.override;
      view.agreementRate = shown === 0 ? null : view.agree / shown;
      view.falsePositiveRate = shown === 0 ? null : view.falsePositives / shown;
      view.oneClickRate = shown === 0 ? null : view.oneClick / shown;
      return view;
    } catch (err) {
      this.warn('ai.stats_failed', err);
      return emptyStats(since);
    }
  }

  markReversed(reportId: string, opts?: { corrective?: boolean }): boolean {
    return this.mark(reportId, opts?.corrective === true ? { reversed: true, corrective: true } : { reversed: true });
  }

  dontTeach(reportId: string): boolean {
    return this.mark(reportId, { dontTeach: true });
  }

  private mark(reportId: string, patch: { reversed?: true; dontTeach?: true; corrective?: true }): boolean {
    try {
      return typeof reportId === 'string' && this.store.markAiOutcome(reportId, patch);
    } catch (err) {
      this.warn('ai.mark_failed', err);
      return false;
    }
  }

  // --- the gates (read-only) ---------------------------------------------------------------------------------------------------

  gates(): AiGatesView {
    // `now` is read inside the try below: a clock that throws gives the empty view (at 0), never an exception.
    let now = 0;
    const cfg = this.deps.gateConfig ?? this.opts.act?.gates ?? AI_GATE_DEFAULTS;
    const view = (cells: AiGateCell[]): AiGatesView => ({
      version: 1,
      windowDays: cfg.windowDays,
      at: now,
      // Release 1 never acts: an open cell is a number on a dashboard, not a licence.
      actingAvailable: false,
      cells,
      instance: this.instanceUse(now),
    });
    try {
      now = this.clock.now();
      if (this.level() === 0 || typeof this.store.aiGateRows !== 'function') return view([]);
      const profile = this.deps.profile();
      const levels = CONDUCT_LEVELS.filter((l): l is 'hostile' | 'severe' => (l === 'hostile' || l === 'severe') && profile.aiAutoAct.includes(l));
      const excluded = excludedRules(profile);
      const rules = this.deps.rules
        .active()
        .map((r) => r.number)
        .sort((a, b) => a - b);
      const grid = rules.flatMap((rule) => levels.map((level) => ({ rule, level })));
      if (grid.length === 0) return view([]);
      const rows = new Map<string, AiCellCounts>();
      for (const r of this.store.aiGateRows(now - cfg.windowDays * DAY_MS, now - AI_RECENT_DAYS * DAY_MS)) rows.set(`${r.rule}/${r.severity}`, r.counts);
      const appeals = this.appealFactsFor(grid);
      const cells = grid.map(({ rule, level }, i): AiGateCell => {
        const counts = rows.get(`${rule}/${level}`) ?? emptyCounts();
        const facts = appeals[i] ?? UNAVAILABLE_APPEALS;
        const verdict = evaluateCell(counts, facts, cfg, now);
        const out = excluded.has(rule);
        // An excluded rule is shown with its numbers and is never open: the owner said the AI may not act on it, whatever the numbers say.
        return { rule, level, ...verdict, open: verdict.open && !out, reach: reachOf(profile, rule, level, ladderSuggest), counts, appeals: facts, actsToday: 0, excluded: out };
      });
      return view(cells);
    } catch (err) {
      this.warn('ai.gates_failed', err);
      return view([]);
    }
  }

  /** The instance-wide caps and review debt: what is used now against the numbers in force (design 5.2 G9). Zeros when the store keeps no action rows. */
  private instanceUse(now: number): AiGatesView['instance'] {
    const caps = this.opts.act?.caps ?? AI_ACT_CAPS_DEFAULTS;
    let hour = 0;
    let day = 0;
    let unreviewed = 0;
    let oldestMs: number | null = null;
    try {
      if (now > 0) {
        hour = this.store.aiActedCount?.(now - 3_600_000) ?? 0;
        day = this.store.aiActedCount?.(startOfUtcDay(now)) ?? 0;
        const u = this.store.aiUnreviewed?.() ?? { n: 0, oldestActedAt: null };
        unreviewed = u.n;
        oldestMs = u.oldestActedAt === null ? null : Math.max(0, now - u.oldestActedAt);
      }
    } catch (err) {
      this.warn('ai.gates_failed', err);
    }
    return {
      capHour: { used: hour, max: caps.perHour },
      capDay: { used: day, max: caps.perDay },
      reviewDebt: { unreviewed, oldestMs, max: caps.reviewDebtMax, maxMs: caps.reviewWithinMs },
    };
  }

  /** The appeals facts of each cell, in order; every cell reads "not available" when the kit has no appeals or the read fails. */
  private appealFactsFor(grid: ReadonlyArray<{ rule: number; level: 'hostile' | 'severe' }>): AiAppealFacts[] {
    try {
      const facts = this.deps.appealFacts?.(grid);
      if (Array.isArray(facts) && facts.length === grid.length) return facts.map((f) => ({ ...f }));
    } catch (err) {
      this.warn('ai.gates_appeals_failed', err);
    }
    return grid.map(() => ({ ...UNAVAILABLE_APPEALS }));
  }

  /**
   * The confirming read of a report (design 3 ruling 8): a second read with a clean prompt (the same lines, a request for the innocent reading, no signals, no examples, no
   * cautions), reserved, called, validated and stored like a read but as a row of its own that the case never shows. It is asked once: a finished one is returned as it stands, with no
   * call. `ok` carries the stored read (its evidence as line ids); `none` is no confirmation (declined, invalid, failed for good, the report gone or decided, or the AI off); `wait`
   * means no call was made or the row is waiting for its lease or retry (a cap, the breaker, another process): ask again later. It costs against the same daily caps as a read and
   * leaves no audit row of its own. Never throws.
   */
  async confirmRead(reportId: string): Promise<ConfirmEnd> {
    try {
      if (this.isClosed || typeof reportId !== 'string' || this.level() < 2) return { state: 'none' };
      const end = await runRead(this.env(), reportId, { purpose: 'confirm' });
      if (end.ended === 'none') return { state: 'none' };
      if (end.ended === 'ok' && end.readId !== undefined) {
        const row = this.store.loadAiReadById(end.readId);
        return row !== null && row.purpose === 'confirm' && row.status === 'ok' && row.read !== null ? { state: 'ok', readId: row.id, read: row.read } : { state: 'none' };
      }
      return { state: 'wait' };
    } catch (err) {
      this.warn('ai.confirm_failed', err);
      return { state: 'wait' };
    }
  }

  /**
   * Whether two reads agree that a report shows nothing to act on (automatic settling, design 2026-12-25): the case's own read, then the challenge read, which is asked for the breach. `clear` carries both
   * ids. `unsure` is a finished first read that is not sure of it, `disagrees` a second read that found something or could not say, `none` no usable read (the AI off, a reason it does not read, a read that
   * ended without an answer), and `wait` a read still to come. It costs against the same daily caps. Never throws.
   */
  async nothingFound(reportId: string): Promise<NothingFound> {
    try {
      if (this.isClosed || this.level() === 0) return { state: 'none' };
      const report = this.store.loadReport(reportId);
      if (report === null || report.status !== 'open' || this.skips(report)) return { state: 'none' };
      const prepared = this.prepare(report);
      const own = this.store.loadAiReadFor(reportId, prepared.hash);
      if (own === null || own.read === null) return own !== null && isFinalRow(own) ? { state: 'none' } : { state: 'wait' };
      // Both reads get the same chosen lines (40 at most). When any line by the reported person is not among them, "nothing found" would be about a part of what they wrote.
      const wrote = report.excerpt.filter((l) => typeof l.p === 'number' && this.samePerson(report.people[l.p], report.targetSubject)).length;
      if (prepared.ownLineIds.size < wrote || !readsClear(own.read, prepared.injection)) return { state: 'unsure', readId: own.id };
      const end = await runRead(this.env(), reportId, { purpose: 'challenge' });
      if (end.ended === 'none') return { state: 'none' };
      if (end.ended !== 'ok' || end.readId === undefined) return { state: 'wait' };
      const second = this.store.loadAiReadById(end.readId);
      if (second === null || second.read === null) return { state: 'none' };
      return { state: challengeClears(second.read, prepared.injection) ? 'clear' : 'disagrees', readId: own.id, secondReadId: second.id };
    } catch (err) {
      this.warn('ai.challenge_failed', err);
      return { state: 'wait' };
    }
  }

  private samePerson(a: SubjectId | undefined, b: SubjectId): boolean {
    return a !== undefined && (a === b || this.deps.aliases?.(b).includes(a) === true);
  }

  /** Whether the AI reads this report at all: on, and not a report about play or a name. */
  readsReport(report: ReportRecord): boolean {
    return this.level() > 0 && !this.skips(report);
  }

  idle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise<void>((resolve) => void this.waiters.push(resolve));
  }

  close(): void {
    this.isClosed = true;
    if (this.sweepTimer !== undefined) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    if (this.pumpTimer !== undefined) clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.queue.length = 0;
    this.queued.clear();
    for (const c of this.controllers) c.abort();
    this.settleIdle();
  }

  // --- the queue -------------------------------------------------------------------------------------------------------------

  /**
   * Put a report on the queue. Synchronous and cheap: no store read, no await. Does nothing at level 0. `force` is for a case that
   * changed or was asked for (it forgets any wait the sweeper was keeping).
   */
  enqueue(reportId: string, o?: { force?: boolean }): boolean {
    try {
      if (this.isClosed || typeof reportId !== 'string' || this.level() === 0) return false;
      if (o?.force === true) this.parked.delete(reportId);
      const job = this.running.get(reportId);
      if (job !== undefined) {
        // A change arrived while it was being read: read once more when this one ends.
        job.dirty = true;
        return false;
      }
      if (this.queued.has(reportId)) return false;
      this.queued.add(reportId);
      this.queue.push(reportId);
      this.schedulePump();
      return true;
    } catch (err) {
      this.warn('ai.enqueue_failed', err);
      return false;
    }
  }

  /** The reporter's follow-up changed the case: read it again once. Called by the facade's `reports.addDetail`. */
  caseChanged(reportId: string): void {
    this.enqueue(reportId, { force: true });
  }

  private schedulePump(): void {
    if (this.pumpTimer !== undefined || this.isClosed) return;
    this.pumpTimer = setTimeout(() => {
      this.pumpTimer = undefined;
      this.pump();
    }, 0);
    (this.pumpTimer as { unref?: () => void }).unref?.();
  }

  private pump(): void {
    while (!this.isClosed && this.running.size < this.opts.concurrency && this.queue.length > 0) {
      const id = this.queue.shift() as string;
      this.queued.delete(id);
      this.running.set(id, { dirty: false });
      void this.runOne(id);
    }
    this.settleIdle();
  }

  private async runOne(id: string): Promise<void> {
    try {
      const retake = this.retakes.delete(id);
      const end: ReadEnd = await runRead(this.env(), id, retake ? { retake: true } : undefined);
      if (end.park !== null) this.park(id, end.park);
      else this.parked.delete(id);
      // A finished read may make the report a candidate for acting (it only queues it; nothing is written to a person here).
      try {
        this.act.consider(id);
      } catch (err) {
        this.warn('ai.consider_failed', err);
      }
    } catch (err) {
      this.warn('ai.job_failed', err);
    } finally {
      const job = this.running.get(id);
      this.running.delete(id);
      if (job?.dirty === true && !this.isClosed) this.enqueue(id, { force: true });
      this.pump();
    }
  }

  /** Remember not to queue `reportId` before `until`. Bounded: the oldest entry goes when the list is full. */
  private park(reportId: string, until: number): void {
    this.parked.delete(reportId);
    if (this.parked.size >= PARKED_MAX) this.parked.delete(this.parked.keys().next().value as string);
    this.parked.set(reportId, until);
  }

  /** How many reports the sweeper is holding back (tests). */
  parkedSize(): number {
    return this.parked.size;
  }

  private isIdle(): boolean {
    return this.queue.length === 0 && this.running.size === 0 && this.pumpTimer === undefined;
  }

  private settleIdle(): void {
    if (!this.isIdle()) return;
    const waiting = this.waiters;
    this.waiters = [];
    for (const resolve of waiting) resolve();
  }

  // --- the sweeper -----------------------------------------------------------------------------------------------------------

  async sweep(): Promise<void> {
    try {
      if (this.isClosed || this.level() === 0 || !this.breaker.available()) return;
      const now = this.clock.now();
      const quiet = this.isIdle();
      let added = 0;
      const room = (): number => SWEEP_BATCH - added;

      // 1. Reads whose retry has come, and reads whose owner died.
      for (const row of this.store.listAiRetries(now, 200)) {
        if (room() <= 0) break;
        const report = this.store.loadReport(row.reportId);
        if (report === null || report.status !== 'open' || this.prepare(report).hash !== row.inputHash) continue;
        if (this.enqueue(row.reportId, { force: true })) added += 1;
      }

      // 2. Open reports with no usable read, newest first.
      const page = this.store.listReports({ status: 'open', limit: SWEEP_SCAN });
      const ids = page.map((r) => r.id);
      const read = new Map(this.store.loadAiReads(ids).map((r) => [r.reportId, r]));
      // Forget what is held back for reports that are decided or no longer open: the list only keeps the live ones.
      const open = new Set(ids);
      for (const id of [...this.parked.keys()]) if (!open.has(id)) this.parked.delete(id);
      for (const report of page) {
        if (room() <= 0) break;
        if (read.has(report.id) || this.isParked(report.id, now)) continue;
        if (this.enqueue(report.id)) added += 1;
      }

      // 3. When there is nothing new, bring a few stale reads up to date (rules or case changed), at the pace of the budget.
      if (added === 0 && quiet) {
        let stale = 0;
        for (const report of page) {
          if (stale >= STALE_PER_SWEEP) break;
          const row = read.get(report.id);
          if (row === undefined || this.isParked(report.id, now)) continue;
          if (this.prepare(report).hash !== row.inputHash && this.enqueue(report.id)) stale += 1;
        }
      }

      // 4. The act path: open reports with a read and no action row are considered (a restart, a pause that ended), then the queued rows that are due advance (the confirming read,
      // then the proposal). In this release the actor only records "would have acted".
      this.act.considerAll(page);
      await this.act.advanceDue(now);
    } catch (err) {
      this.warn('ai.sweep_failed', err);
    }
  }

  private isParked(reportId: string, now: number): boolean {
    const until = this.parked.get(reportId);
    return until !== undefined && until > now;
  }

  // --- views -----------------------------------------------------------------------------------------------------------------

  /** A report made ready for a read, cached by what it is made from. */
  protected prepare(report: ReportRecord): Prepared {
    const profile = this.deps.profile();
    const policy = { profile, rules: this.deps.rules };
    // The text is rendered once per profile in force (the resolved profile is deep-frozen and replaced, never edited, on a change; the rules
    // are fixed for the kit's life): a queue poll asks about 200 reports and each call would otherwise validate and render the policy again.
    let stable: string;
    if (this.policyText !== null && this.policyText.profile === profile) stable = this.policyText.text;
    else {
      stable = aiPolicyText(policy);
      this.policyText = { profile, text: stable };
    }
    if (stable !== this.lastStable) {
      // The rules, the level meanings or the standard changed: what was waiting for a retry may now read differently.
      this.lastStable = stable;
      this.stableKey = sha256Hex(stable);
      this.parked.clear();
    }
    const reasons = profile.reporting.reasons;
    const label = report.reportedReason === null || report.reportedReason === undefined ? '' : (reasons.find((r) => r.id === report.reportedReason)?.label ?? '');
    const key = [report.id, report.detailAt ?? 0, this.stableKey, label].join('|');
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const made = prepareCase({ report, policy, reasons, adapterId: this.adapter.id, mask: this.opts.blockedLines === 'mask' });
    if (this.cache.size >= PREPARED_CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(key, made);
    return made;
  }

  private view(row: { id: string; read: AIRead | null; inputHash: string; model: string | null; createdAt: number; signals?: readonly AISignal[] | null }, report: ReportRecord, prepared: Prepared, level: number): AiReadView {
    const read = row.read as AIRead;
    const rec = read.recommendation;
    return {
      id: row.id,
      severity: read.severity,
      rule: read.rule,
      summary: read.summary,
      evidenceLineIds: [...read.evidence],
      confidence: read.confidence,
      stale: row.inputHash !== prepared.hash,
      injectionSuspected: read.injectionSuspected,
      model: row.model,
      at: row.createdAt,
      ...(row.signals === null || row.signals === undefined ? {} : { contextSignals: row.signals.length }),
      recommendation: level >= 2 && rec !== null ? { verdict: rec.verdict, severity: rec.severity, rule: rec.rule, evidenceLineIds: [...rec.evidence], ...this.stepFor(report, prepared, rec) } : null,
    };
  }

  /** The step the ladder gives for the recommendation, and whether it is within the ceilings. */
  private stepFor(report: ReportRecord, prepared: Prepared, rec: NonNullable<AIRead['recommendation']>): { step: SuggestionStep | null; stepWithinCeiling: boolean } {
    if (rec.verdict === 'no_action' || rec.verdict === 'unclear') return { step: null, stepWithinCeiling: true };
    try {
      const profile = this.deps.profile();
      const ruleRef = typeof rec.rule === 'number' ? rec.rule : suggestedRule(profile.reporting.reasons, report.reportedReason ?? null, this.deps.rules);
      const step =
        rec.verdict === 'noted'
          ? ({ kind: 'note', durationMs: null, label: 'Note' } satisfies SuggestionStep)
          : stepOf(this.deps.suggest(report.targetSubject, rec.severity, ruleRef, { roomId: report.roomId === '' ? null : report.roomId }));
      if (step === null) return { step: null, stepWithinCeiling: true };
      try {
        assertWithinCeilings(step, { cited: rec.evidence, ownRefs: prepared.ownLineIds });
        return { step, stepWithinCeiling: true };
      } catch (err) {
        if (!(err instanceof AICeilingError)) throw err;
        return { step, stepWithinCeiling: false };
      }
    } catch (err) {
      this.warn('ai.step_failed', err);
      return { step: null, stepWithinCeiling: false };
    }
  }

  // --- the worker's environment ----------------------------------------------------------------------------------------------

  private env(): WorkerEnv {
    return {
      store: this.store,
      clock: this.clock,
      adapter: this.adapter,
      timeoutMs: this.opts.timeoutMs,
      capMicros: this.opts.dailyBudgetMicros,
      breaker: this.breaker,
      window: this.window,
      meter: this.meter,
      level: () => this.level(),
      dailyCalls: () => this.dailyCalls(),
      closed: () => this.isClosed,
      prepare: (report) => this.prepare(report),
      skips: (report) => this.skips(report),
      confirmAdapter: () => this.opts.act?.confirmAdapter ?? this.adapter,
      examplesFor: (report, prepared) => this.examplesFor(report, prepared),
      signalsFor: (report) => this.deps.signals?.(report.targetSubject) ?? [],
      cautionsFor: () => this.deps.cautions?.() ?? [],
      track: (c) => void this.controllers.add(c),
      untrack: (c) => void this.controllers.delete(c),
      auditRead: (reportId) => {
        try {
          this.deps.audit({ actor: this.actor, role: null, action: 'ai.read', target: { type: 'report', ref: reportId } });
        } catch (err) {
          this.warn('ai.audit_failed', err);
        }
      },
      warn: (event, detail) => safeWarn(this.deps.logger, event, detail),
    };
  }

  /**
   * Casebook examples for a read: none unless learning is on, example text is kept at all, the case names a reason that maps to a rule,
   * and at least 30 teachable decisions exist. Then the two newest of that rule at the conduct level the AI gave this report before
   * (or, for a first read, at any level), newest first. Each is pseudonymised already; the row's report id is its id.
   */
  protected examplesFor(report: ReportRecord, prepared: Prepared): AIExampleInput[] {
    void prepared;
    const profile = this.deps.profile();
    const keepMs = this.deps.exampleRetentionMs();
    if (!profile.ai.learn || !(keepMs > 0)) return [];
    const rule = suggestedRule(profile.reporting.reasons, report.reportedReason ?? null, this.deps.rules);
    if (typeof rule !== 'number') return [];
    const since = this.clock.now() - keepMs;
    if (this.store.aiTeachableCount(since) < AI_EXAMPLES_MIN) return [];
    const known = this.store.loadAiRead(report.id)?.read?.severity;
    const levels: readonly ConductLevel[] = known === undefined ? CONDUCT_LEVELS : [known];
    const newest = (a: { decidedAt: number; reportId: string }, b: { decidedAt: number; reportId: string }): number => b.decidedAt - a.decidedAt || (a.reportId < b.reportId ? 1 : -1);
    const rows = levels.flatMap((level) => this.store.aiExamples(String(rule), level, 2, since));
    // At most one of the two slots goes to a corrective example (the newest one); the standard examples fill the rest. The corrective row
    // never counted toward the 30 above, and is only asked for once that threshold is met.
    const corrective = rows.filter((r) => r.kind === 'corrective').sort(newest).slice(0, 1);
    const standard = rows.filter((r) => r.kind !== 'corrective').sort(newest).slice(0, 2 - corrective.length);
    return [...standard, ...corrective]
      .sort(newest)
      .map((row): AIExampleInput => ({ ...row.example, ...(row.kind === 'corrective' ? { kind: 'corrective' as const } : {}), id: row.reportId }));
  }

  // --- the casebook ----------------------------------------------------------------------------------------------------------

  /**
   * The casebook row for a decision (the hook `DecisionService` calls inside its transaction), computed here from the stored read and
   * the decision. The server always records it when a read exists at level 1 or 2, whichever way the decision came (the hub, `cw.decide`,
   * a webhook, a bulk dismissal); the echo, when there is one, only names the read the moderator saw, says whether they clicked accept
   * (kept only when the decision is the pre-fill) and gives the conduct level of their form (kept only when it fits the verdict).
   * With no echo there is no example text. Null at level 0 and when the report has no read. Fenced by the caller.
   */
  outcomeOf(args: AiOutcomeArgs): AiOutcomeInsert | null {
    const level = this.level();
    if (level === 0) return null;
    const { report, verdict, ai } = args;
    // The read the moderator saw when the echo names one of this report's finished reads, else the newest.
    const named = ai.readId === null ? null : this.store.loadAiReadById(ai.readId);
    const row: AiReadRow | null = named !== null && named.purpose === 'read' && named.reportId === report.id && named.status === 'ok' && named.read !== null ? named : this.store.loadAiRead(report.id);
    if (row === null) return null;
    const read = row.read;
    const rec = read?.recommendation ?? null;
    const own = actionsOnTarget(args.actions, args.target);

    // What the ladder would have pre-filled for the AI's conduct level: the step the human's is compared with.
    let prefill: StepLike | null = null;
    if (level >= 2 && rec !== null && (rec.verdict === 'upheld' || rec.verdict === 'noted')) {
      const step = this.stepFor(report, this.prepare(report), rec).step;
      prefill = step === null ? null : { kind: step.kind, durationMs: step.durationMs };
    }
    const verdictClass: AiVerdict = verdict === 'bad_faith' ? 'no_action' : verdict;
    const result = agreementOf(
      read,
      { verdict, rule: own.rule, lineIds: own.lineIds, step: own.step, prefill, others: own.others, oneClick: ai.accepted },
      level,
    );

    // The conduct level the human settled on: their form's when it fits the verdict (a dismissal carries none; an action is not
    // banter), else the AI's on an agreement, else banter for a dismissal.
    const claimed = verdict === 'upheld' || verdict === 'noted' ? (ai.severity !== null && ai.severity !== 'banter' ? ai.severity : null) : null;
    const severity: ConductLevel | null =
      claimed ?? (result.agreement === 'agree' && rec !== null ? rec.severity : verdict === 'no_action' ? 'banter' : null);
    const badFaith = verdict === 'bad_faith';
    // The row is filed under the rule the human cited; a dismissal cites none, so it goes under the rule the AI cited (that is where its
    // false positive belongs), else the rule of the reporter's reason.
    const reasonRule = suggestedRule(this.deps.profile().reporting.reasons, report.reportedReason ?? null, this.deps.rules);
    const filedUnder: number | 'uncovered' | null = own.rule ?? rec?.rule ?? read?.rule ?? (typeof reasonRule === 'number' ? reasonRule : null);

    // A case whose read flagged an injection, or whose chat tripped the tripwire, is never taught and never earns trust.
    const injected = read?.injectionSuspected === true || this.prepare(report).injection;
    // The AI's own side, kept on the row for the gates (the read is purged at 90 days, the outcome lives 365): what its recommendation named, or the
    // read's own rule and level when it made none (level 1). Computed here from the stored read, never from the echo.
    const aiRuleRef = rec !== null ? rec.rule : (read?.rule ?? null);
    const aiSeverity: ConductLevel | null = rec !== null ? rec.severity : (read?.severity ?? null);

    const profile = this.deps.profile();
    const teachable =
      ai.readId !== null &&
      (result.agreement === 'agree' || result.agreement === 'override') &&
      !badFaith &&
      profile.ai.learn &&
      this.deps.exampleRetentionMs() > 0 &&
      severity !== null &&
      own.rule !== null;
    let example: AiOutcomeInsert['example'] = null;
    // An injected case is never taught: its lines would be replayed into later prompts.
    if (teachable && !injected && severity !== null && own.rule !== null) {
      const cited = new Set([...own.lineIds, ...(rec?.evidence ?? []), ...(read?.evidence ?? [])]);
      const lines = pickExampleLines(this.prepare(report).chosen, cited);
      if (lines.length > 0) example = { rule: own.rule, severity, verdict: verdictClass, lines };
    }

    return {
      reportId: report.id,
      readId: row.id,
      decidedAt: args.now,
      level,
      verdict: verdictClass,
      rule: filedUnder === null ? null : String(filedUnder),
      severity,
      aiVerdict: result.aiVerdict,
      agreement: result.agreement,
      detail: result.detail,
      badFaith,
      example,
      aiRule: aiRuleRef === null ? null : String(aiRuleRef),
      aiSeverity,
      aiConfidence: injected || read === null ? null : read.confidence,
      // Only a person at the desk is a human decision (design: "a person decided"): an integration's decision is filed as `service`, with no deciding moderator,
      // so it never earns trust and never counts toward the breadth of distinct deciders.
      decidedBy: args.source === 'moderator' ? args.actor : null,
      // A person's decision of a case the 20% holdback left to them files as `holdback` (it measures automation bias and keeps the earn gates fed); any other person's is `human`.
      source: args.source !== 'moderator' ? 'service' : this.heldBack(report.id) ? 'holdback' : 'human',
    };
  }

  /** Whether this report is in the holdback: its action row says `held_back`. A store that fails answers no (a person's decision is then `human`). */
  private heldBack(reportId: string): boolean {
    try {
      return this.store.loadAiAction?.(reportId)?.state === 'held_back';
    } catch (err) {
      this.warn('ai.actions_failed', err);
      return false;
    }
  }

  /** The owner's most calls in a UTC day, read live from the profile. */
  private dailyCalls(): number {
    try {
      return this.deps.profile().ai.dailyCalls;
    } catch (err) {
      this.warn('ai.level_failed', err);
      return AI_DAILY_CALLS_DEFAULT;
    }
  }

  protected warn(event: string, err: unknown): void {
    safeWarn(this.deps.logger, event, { error: errorClass(err) });
  }
}

