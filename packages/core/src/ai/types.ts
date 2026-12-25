import type { ConductLevel } from '../types.js';
import type { AiGateName } from './gates.js';

// The provider-free AI contract (design 2026-11-11, section 3). Core defines the shapes, the prompt, the redaction, the validation
// and the ceilings; an adapter only sends the rendered prompt to a model and returns what came back. Nothing here imports a
// provider SDK, `fetch` or a sanction module: the AI reads and advises, it never acts.

/**
 * The prompt version. Bumped when the prompt or the output schema changes; part of the input hash, so a bump makes every stored
 * read stale. 2 added the full-stop spacing line; 3 added the stable paragraph about signal counts; 4 added the stable paragraph about
 * appeal cautions and corrective examples; 5 added the confirming read's prompt (`purpose: 'confirm'`) beside it, so every stored read is stale once; 6 added the
 * moderation principles and team notes to the stable text (and the line that explains them), so every stored read is stale once more.
 */
export const AI_PROMPT_VERSION = 6;

/**
 * The version of the confirming read's own prompt (`purpose: 'confirm'`): a counter apart from {@link AI_PROMPT_VERSION}, so a confirming read is never mistaken for a read
 * of the same version. Bumped when the confirming prompt changes: 2 added the same principles block and explanatory line as the read's version 6.
 */
export const AI_CONFIRM_PROMPT_VERSION = 2;

/**
 * The version of the challenge read's prompt (`purpose: 'challenge'`, 0.4.0): the second read before a report is settled without a person. It asks for the breach, where the confirming read asks for the
 * innocent reading.
 */
export const AI_CHALLENGE_PROMPT_VERSION = 1;

/**
 * One signal count about the reported person (P1), as the model is shown it: the adopter's own short label, whether it counts for or
 * against, how many DIFFERENT players, and over how many days. Nothing else about a signal ever leaves the process.
 */
export interface AISignal {
  label: string;
  polarity: 'negative' | 'positive';
  distinct: number;
  windowDays: number;
}

/**
 * One speaker in a read: an alias (`P1` is the reported person, `P2` the reporter, the rest `P3...` in order of first appearance)
 * and the part they play. No identifier ever travels with it.
 */
export interface AIPerson {
  alias: string;
  role: 'reported' | 'reporter' | 'other';
}

/**
 * A pseudonymised casebook example: a decided case, as aliases and redacted lines only (at most 6), with the human's final
 * verdict as its label. It sits in the variable part of the prompt.
 */
export interface AIExample {
  /**
   * `'corrective'` for a decision a second moderator found wrong on appeal (revoked): shown with fixed wording, as an example of what is
   * NOT a violation. Absent (or `'standard'`) for every other example, and then the example reads exactly as before.
   */
  kind?: 'standard' | 'corrective';
  rule: number | 'uncovered' | null;
  severity: ConductLevel;
  /** What the human settled on. */
  verdict: 'upheld' | 'noted' | 'no_action';
  lines: Array<{ who: string; text: string }>;
}

/**
 * A casebook example as the store hands it over: the {@link AIExample} and its row id. The id never reaches the provider; the read
 * stores the ids of the examples it used (`AIStoredRead.exampleIds`).
 */
export type AIExampleInput = AIExample & { id: string };

/**
 * Everything an adapter may use to read one report. The lines and the note are already redacted and carry aliases and refs
 * only; no identifier is in here.
 */
/** What the AI is told of the activity check (see {@link AIReadInput.activity}): the verdict, why, and the counts, with no window and no ids. */
export interface AIActivity {
  verdict: 'supports' | 'contradicts' | 'unclear';
  why: 'idle' | 'away' | 'left' | 'timed_out' | 'active' | 'not_tracked' | 'too_short' | 'no_game' | 'removed';
  idleStretches: number;
  longestIdleMs: number;
  awayMs: number;
  playedMs: number;
}

/** Why a read is made: the case's own (`read`), the one before a penalty (`confirm`) or the one before a report is settled without a person (`challenge`). */
export type AIPurpose = 'read' | 'confirm' | 'challenge';

export interface AIReadInput {
  /** Bumped when the prompt or schema changes; part of the cache key and of the invalidation hash. */
  promptVersion: number;
  /**
   * `'confirm'` for the confirming read (design 3 ruling 8): the same lines asked a different way (look for the innocent reading), with no signal counts, no casebook examples and no
   * cautions. `'challenge'` is the same clean input before a report is settled without a person, and looks for the breach instead. Absent for the case's own read (`'read'`). Part of the input hash, so a confirming read is a row of its own and is never the case's read.
   */
  purpose?: AIPurpose;
  /** The structured facts, for an adapter that wants to render its own prompt. */
  report: { reason: { id: string; label: string } | null; note: string | null };
  /** `P1` reported, `P2` reporter, `P3...` the rest. */
  people: AIPerson[];
  /** `L1...Ln`, redacted, in time order. */
  lines: Array<{ ref: string; secondsIn: number; who: string; text: string; blocked: boolean; filtered: boolean }>;
  /** The ref the reporter pointed at, or null. */
  reportedLine: string | null;
  /** True when lines were left out of the 40 kept. */
  truncated: boolean;
  /** Active rules only, in number order. */
  rules: Array<{ number: number; title: string; text: string }>;
  levels: Array<{ level: ConductLevel; meaning: string; examples: string[] }>;
  /** `profile.aiContext`. */
  standard: string;
  /** Casebook, at most 2, pseudonymised. */
  examples: AIExample[];
  /**
   * Counts of signals about P1 (`feeds.ai`), a snapshot taken when the read is made; absent with the feed off or nothing to say. Rendered as
   * the last row of `prompt.variable`; the input hash leaves it out.
   */
  signals?: AISignal[];
  /**
   * The rules under which moderators' decisions were often reversed on appeal (the revoke-only rate at the `elevated` or `high` band, over
   * 90 days): rule numbers and bands only, never a number or a person. A snapshot taken when the read is made, rendered as the row after
   * the signal counts; the input hash leaves it out. Absent when appeals are off or no rule qualifies.
   */
  cautions?: Array<{ rule: number; band: 'elevated' | 'high' }>;
  /**
   * The activity check made when the report was filed (the game server's attendance record of P1: did they keep the table waiting, were they away, did they leave), as enumerated words and whole
   * numbers. Part of the case's own input, so the hash keeps it; absent when the report has none, and always absent for the confirming read.
   */
  activity?: AIActivity;
  /** The same content rendered by core. An adapter should use it as is. */
  prompt: { stable: string; variable: string; schema: object };
}

/**
 * A read as it is stored: the validated answer plus the ids of the casebook examples that were in its prompt. The examples are not part
 * of the input hash (a growing casebook must not make every stored read look stale), so the read records which ones it saw.
 */
export interface AIStoredRead extends AIRead {
  exampleIds: string[];
}

/**
 * What an adapter returns. No outcome, no sanction: `output` is the model's JSON, which core validates.
 */
export interface AIReadResult {
  /** Parsed JSON as the model produced it. Core validates it; the adapter does not need to. */
  output: unknown;
  usage: AIUsage;
}

/**
 * What one call cost. Core only sums it.
 */
export interface AIUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Integer micro-dollars (1 = $0.000001), computed by the adapter from its own price table. */
  costMicros: number;
}

/**
 * The part of an `AbortSignal` that core and an adapter use, written out so core's published declarations need no DOM or Node lib: a real
 * `AbortSignal` is one. It says whether the call was given up on, and tells a listener once when it is.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

/**
 * Implemented outside core. Runs on the server only. No method may hold or return a credential.
 */
export interface ModerationAI {
  /** Stable label for audit and logs, e.g. `anthropic:claude-haiku-5-5`. Never a key. */
  readonly id: string;
  read(input: AIReadInput, options: { signal: AbortSignalLike }): Promise<AIReadResult>;
}

/**
 * What an adapter throws. Core never inspects a provider error type.
 * `declined` means the provider refused to answer.
 */
export class AIError extends Error {
  readonly kind: 'retryable' | 'fatal' | 'declined' | 'timeout';
  constructor(kind: AIError['kind'], message?: string) {
    super(message ?? kind);
    this.name = 'AIError';
    this.kind = kind;
  }
}

/**
 * The validated output core stores and the hub shows. The recommendation never carries an outcome (no kind, no duration): the
 * hub asks the ladder for one. It can never be `bad_faith`.
 */
export interface AIRead {
  /** banter | rude | hostile | severe, as the profile defines them. */
  severity: ConductLevel;
  /** The Community Rule it falls under. */
  rule: number | 'uncovered' | null;
  /** One line, at most 160 characters, plain text. */
  summary: string;
  /** Line refs, at most 5. */
  evidence: string[];
  confidence: 'low' | 'medium' | 'high';
  /** A line tried to instruct the AI. */
  injectionSuspected: boolean;
  /** Exposed at level 2 only; always computed. */
  recommendation: null | {
    verdict: 'upheld' | 'noted' | 'no_action' | 'unclear';
    severity: ConductLevel;
    rule: number | 'uncovered' | null;
    evidence: string[];
  };
}

/**
 * Why an AI action was refused: a closed code, never text (design 4.2). `gate_failed:<name>` names the gate that does not hold.
 */
export type AiActRefusal =
  | 'acting_off'
  | 'paused'
  | 'no_appeals'
  | 'not_open'
  | 'too_old'
  | 'too_new'
  | 'claimed'
  | 'read_not_usable'
  | 'confirm_disagrees'
  | 'cell_not_allowed'
  | 'ceiling_kind'
  | 'ceiling_duration'
  | 'ceiling_evidence'
  | 'evidence_missing'
  | 'do_not_automate'
  | 'person_protected'
  | 'reporter_habitual'
  | 'system_report'
  | 'cap_hour'
  | 'cap_day'
  | 'review_debt'
  | 'held_back'
  | `gate_failed:${AiGateName}`;

/**
 * What the AI module hands the actor: ids, never a step (design 6.1). The actor recomputes everything from the store; a proposal that disagrees with what it computes is refused,
 * never corrected.
 */
export interface AiActionProposal {
  reportId: string;
  readId: string;
  confirmReadId: string;
}

/**
 * What the actor answers. `mode` is `shadow` when it only recorded "would have acted"; `acted` belongs to the acting release. `replay` is true when the action was already recorded.
 */
export type AiActResult = { ok: true; actionId: string; mode: 'shadow' | 'acted'; replay: boolean } | { ok: false; refused: AiActRefusal };

/**
 * Injected by the kit: the AI module calls it with ids and never learns what it does.
 */
export type ActionProposer = (p: AiActionProposal) => Promise<AiActResult>;
