import { safeWarn } from './log.js';
import type { AppealOutcome, AppealReasonCode } from './appeals.js';
import type { HoldCode } from './legal.js';
import type { RoomMode } from './roomSettings.js';
import type { RuleRef } from './rules.js';
import type { Logger, ReportCategory, SanctionKind, SettleLane, Source, SubjectId } from './types.js';

// The kit's events: what a staff channel (a webhook, a Discord post, a dashboard) hears when moderation state
// changes. They are announced from the facade AFTER the operation has committed, never for a refused or failed
// one, and a listener can never hurt the operation that raised them.

/**
 * The canonical subject id of a person, as staff tools see it. Events are staff-only: a StaffRef is an identifier,
 * so an event must never be forwarded to a player.
 */
export type StaffRef = SubjectId;

/**
 * Something that happened in the kit. Staff only: `target` is a {@link StaffRef}. An event carries ids, codes,
 * rule numbers and times; it never carries chat text, a moderator's reason, evidence, a reporter's note or a rule-gap
 * note.
 */
export type KitEvent =
  /** A report was stored. `roomTags` are the adopter's own room tags at the time, not player text. */
  | {
      type: 'report.created';
      reportId: string;
      createdAt: number;
      /** The 0.1.1 category the report is kept under (derived from the reason; `'other'` when none). */
      category: ReportCategory;
      /** The reason id the reporter gave, or null when they gave none. A hint, never the truth. Never the note. */
      reportedReason: string | null;
      /** The report is urgent (its reason is flagged urgent, or a system filter said so): a snapshot taken when it was filed. A boolean only: never the reason's words, a note or a handle. */
      urgent: boolean;
      /** Present only for a report nobody filed: `'filter'` for a chat filter's flag (`'watch'` later). Absent for a player's report. An id-class field, never text. */
      origin?: 'filter' | 'watch';
      roomTags: Readonly<Record<string, string>>;
    }
  /** A decision closed a report. Emitted once per decision, never for a replay. */
  | { type: 'report.closed'; reportId: string; verdict: 'upheld' | 'noted' | 'no_action' | 'bad_faith'; at: number }
  /**
   * A report was settled without a person (`cw.settle`, 0.4.0): closed, with nothing done to anyone. It is not `report.closed`, which says what a person decided. Ids, the lane and a time only.
   */
  | { type: 'report.settled'; reportId: string; lane: SettleLane; at: number }
  /** A person opened a settled report again (`cw.settle.reopen`). */
  | { type: 'report.reopened'; reportId: string; at: number }
  /**
   * A report that might have been settled needs a person after all. Emitted once, and only for a report `cw.settle.defers` answered true for when it was filed: a feed that held its post back sends it now.
   */
  | { type: 'report.needs_person'; reportId: string; at: number }
  /** A settling lane stopped itself: people acted on too many of the reports it would have settled. */
  | { type: 'settle.paused'; lane: SettleLane; at: number }
  /**
   * A sanction group was written (by `decide` or `sanctions.apply`, a note included). `until` is when it ends, or
   * null for a permanent one and for a warning or note (read `kind`). The automatic slur timeout is
   * `auto.restricted`, not this.
   * Carries subject ids: staff channels only, never send to a player.
   */
  | {
      type: 'sanction.applied';
      groupId: string;
      refCode: string;
      kind: SanctionKind;
      until: number | null;
      rule: RuleRef;
      source: Source;
      automated: boolean;
      target: StaffRef;
    }
  /**
   * A sanction group was revoked by this call. `subject` is the person it was about (canonical at emit time) and `rule`
   * the Community Rule it cited (null for 'uncovered' or a row written before rules existed), so a consumer can place and
   * filter a lift without remembering the apply.
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'sanction.revoked'; groupId: string; refCode: string; at: number; subject: StaffRef; rule: number | null }
  /**
   * A moderator filed a sanction under `'uncovered'` and a rule-gap row now exists for the group. `subject` is the person
   * (canonical at emit time).
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'gap.created'; groupId: string; refCode: string; at: number; subject: StaffRef }
  /**
   * A blocked line earned an automatic timeout that was stored; `second` is true for the 24 h repeat. It is raised
   * inside `chat.accept`, on the chat hot path, so its listeners must be cheap or defer their work. `subject` is the
   * person who was timed out (canonical at emit time).
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'auto.restricted'; groupId: string; refCode: string; second: boolean; subject: StaffRef }
  /**
   * A player filed an appeal against a sanction. `target` is the person (canonical at emit time), `kind` the sanction's kind and `rule`
   * the Community Rule it cited. Like `report.created` it carries ids, codes and times, never the statement or the player's handle.
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'appeal.created'; appealId: string; createdAt: number; target: StaffRef; kind: SanctionKind; rule: RuleRef | null }
  /**
   * A moderator decided an appeal: `outcome` is uphold, reduce or revoke, and `reason` the fixed reason code of the decision (0.2.1: `context_considered` when
   * the decision gave none). Never the moderator's free text, the statement or a handle; an appeal made moot by someone else's revoke announces nothing.
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'appeal.decided'; appealId: string; at: number; target: StaffRef; outcome: AppealOutcome; rule: RuleRef | null; reason: AppealReasonCode }
  /**
   * A granted appeal (a reduction or a revocation) overturned a sanction (0.2.1): `source` is where the sanction came from, `termId` the blocked term that
   * tipped an automatic restriction and `filterKey` the counter key of the filter report a decision came from, each only when known. Emitted once, after the
   * commit, for a granted appeal only (an upheld one, a refused one and a decision that lost a race announce nothing). It carries no subject and no text, so it
   * can feed a count by term or by filter. Staff channels only.
   */
  | { type: 'sanction.overturned'; groupId: string; at: number; source: Source; termId?: string; filterKey?: string }
  /**
   * A moderator required a rename. It names no name and no reason: the game learns who to rename through `cw.people.accountIds(target)`
   * or a webhook that opted in to accounts. With `entity` the rename is of something the target owns (a clan, guild, team: `kind` and the game's opaque `ref`, never its label): the kit made no notice for it, and the game tells the owner in its own UI.
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'rename.required'; at: number; target: StaffRef; rule: RuleRef | null; entity?: { kind: string; ref: string } }
  /**
   * A report was held for legal reasons (`cw.legal.hold`): the game's own process takes it from here. It carries the report id, the time, the closed hold `code`
   * and the person the report is about (canonical at emit time), never text. The kit forwards it to no one; the game finds the player through
   * `cw.people.accountIds(target)` or a webhook that opted in to accounts. It is emitted once, after the hold is stored, and never for a refusal or a release.
   * Carries subject ids: staff channels only, never send to a player.
   */
  | { type: 'report.escalated'; reportId: string; at: number; code: HoldCode; target: StaffRef }
  /**
   * A moderator marked a report as passed to the game's safety team (once per report, never for a repeat): a note for colleagues and for the game's own process. It carries the
   * report id and the time and nothing else, no staff id and no text; the kit contacts no one.
   */
  | { type: 'report.handoff'; reportId: string; at: number }
  /**
   * A moderator asked for a second look at a report (a senior's or the owner's): the desk escalation, not the legal hold (`report.escalated`). Ids, the target role and a time only;
   * the note stays in the staff thread.
   */
  | { type: 'case.escalated'; reportId: string; to: 'senior' | 'owner'; at: number }
  /**
   * A room's mode changed (a lock, an emergency, or back to normal), or expired (`expired: true`, noticed on the next line or read). `until` is when it ends, or null for normal. Who
   * changed it is in the audit row, not here. Raised inside the chat path when it is an expiry, so listeners must be cheap.
   */
  | { type: 'room.mode'; roomId: string; mode: RoomMode; until: number | null; expired?: true; at: number }
  /**
   * Lines were taken back for everyone (`cw.rooms.retract`). The ids are the room's own line ids; no text, no author. The room broadcaster and a game's own socket listen to it.
   */
  | { type: 'line.retracted'; roomId: string; lineIds: readonly string[]; at: number }
  /**
   * The Insights digest, raised by `cw.insights.emitDigest()`: counts and times only, no names and no text.
   */
  | { type: 'insights.digest'; at: number; digest: InsightsDigest };

/**
 * The numbers of an Insights digest: counts and times in milliseconds (`null` where there are too few reports for a figure). Nothing else.
 */
export interface InsightsDigest {
  /** The window length in days, and its ends (epoch ms). */
  days: number;
  from: number;
  to: number;
  /** Reports filed and decided in the window, and how many are open now. */
  filed: number;
  decided: number;
  open: number;
  /** Urgent reports filed in the window, and how many are open now. */
  urgentFiled: number;
  urgentOpen: number;
  /** The team's time to a decision: the median and the 90th percentile; `null` below five decided reports. */
  medianMs: number | null;
  p90Ms: number | null;
  /** The longest wait of a report still open. */
  longestOpenMs: number;
}

/** Every event type, for checking a subscription. */
export const KIT_EVENT_TYPES: readonly KitEvent['type'][] = [
  'report.created',
  'report.closed',
  'sanction.applied',
  'sanction.revoked',
  'gap.created',
  'auto.restricted',
  'appeal.created',
  'appeal.decided',
  'rename.required',
  'report.escalated',
  'report.handoff',
  'case.escalated',
  'room.mode',
  'line.retracted',
  'insights.digest',
  'sanction.overturned',
  'report.settled',
  'report.reopened',
  'report.needs_person',
  'settle.paused',
];

/** The event of a type. */
export type KitEventOf<T extends KitEvent['type']> = Extract<KitEvent, { type: T }>;

/** A listener. It may be async; a throw or a rejection is logged by class and ignored. */
export type KitListener<E extends KitEvent = KitEvent> = (event: E) => void | Promise<void>;

/** `cw.on`: subscribe to one event type, or `'*'` for all; returns the unsubscribe function. */
export interface Subscribe {
  <T extends KitEvent['type']>(type: T, listener: KitListener<KitEventOf<T>>): () => void;
  (type: '*', listener: KitListener): () => void;
}

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (typeof v === 'object' || typeof v === 'function') && v !== null && typeof (v as { then?: unknown }).then === 'function';

const errName = (err: unknown): string => {
  try {
    return err instanceof Error ? err.name : typeof err;
  } catch {
    return 'unknown';
  }
};

interface Entry {
  type: KitEvent['type'] | '*';
  listener: KitListener;
  active: boolean;
}

/** Freeze an event, and the tag map inside it, so no listener can change what the next one sees. */
function freezeEvent<E extends KitEvent>(event: E): E {
  if (event.type === 'report.created') Object.freeze(event.roomTags);
  if (event.type === 'line.retracted') Object.freeze(event.lineIds);
  if (event.type === 'insights.digest') Object.freeze(event.digest);
  return Object.freeze(event);
}

/**
 * The listeners of one kit. Listeners run in registration order, synchronously, in the emitter's call. Each is fenced:
 * a sync throw or an async rejection is logged (`chatwarden.listener_failed`, error class only) and nothing else
 * happens, so no listener can fail the operation or starve the others.
 */
export class EventBus {
  private entries: Entry[] = [];
  private readonly logger: Logger | undefined;

  constructor(logger?: Logger) {
    this.logger = logger;
  }

  readonly on: Subscribe = ((type: KitEvent['type'] | '*', listener: KitListener): (() => void) => {
    if (type !== '*' && !KIT_EVENT_TYPES.includes(type)) throw new TypeError('on: unknown event type');
    if (typeof listener !== 'function') throw new TypeError('on: the listener must be a function');
    const entry: Entry = { type, listener, active: true };
    this.entries = [...this.entries, entry];
    return () => {
      entry.active = false;
      this.entries = this.entries.filter((e) => e !== entry);
    };
  }) as Subscribe;

  /** Announce an event. Never throws. */
  emit(event: KitEvent): void {
    try {
      const frozen = freezeEvent(event);
      // The list is replaced on every (un)subscribe, so this snapshot is stable while listeners run.
      for (const entry of this.entries) {
        if (!entry.active || (entry.type !== '*' && entry.type !== frozen.type)) continue;
        try {
          const out: unknown = entry.listener(frozen);
          if (isThenable(out)) out.then(undefined, (err: unknown) => this.failed(err));
        } catch (err) {
          this.failed(err);
        }
      }
    } catch (err) {
      this.failed(err);
    }
  }

  private failed(err: unknown): void {
    safeWarn(this.logger, 'chatwarden.listener_failed', { error: errName(err) });
  }
}
