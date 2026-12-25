import { inShare } from '../ai/actPlan.js';
import type { HoldbackHasher } from '../ai/actPlan.js';
import type { NothingFound } from '../ai/service.js';
import type { AutomationFacade } from '../automation.js';
import type { KitEvent, Subscribe } from '../events.js';
import { safeWarn } from '../log.js';
import { checkOfReason } from '../reporting.js';
import type { ReportReason } from '../reporting.js';
import type { SubjectIndex } from '../subjects.js';
import { isOriginReport, SETTLE_LANES, SETTLE_MODES } from '../types.js';
import type { ActivityCheck, Clock, Logger, ReportRecord, SettleCounts, SettleLane, SettleLaneRow, SettleMode, SettleRow, Store, SubjectId } from '../types.js';
import { missRate, mustPause, SETTLE_WINDOW_MS, settleNeeds } from './numbers.js';
import type { SettleNeed } from './numbers.js';
import type { ResolvedSettle } from './options.js';
import { planSettle } from './plan.js';
import type { SettleCode, SettleFacts, SettlePlan, SettleRules } from './plan.js';

// Automatic settling (design 2026-12-25): the one place that closes a report without a person. It writes a report's close and its own row, and nothing else: no sanction, no note, no strike, no notice and no
// decision, and it imports nothing that could. Every failure leaves the report open for a person.

const DAY_MS = 86_400_000;
/** How often the timer settles what is due. */
export const SETTLE_SWEEP_MS = 60_000;
/** How many reports are read at a time, and the most one sweep asks the AI about. */
const PAGE = 200;
const AI_PER_SWEEP = 20;
/** A penalty this recent sends the person's reports to a person. */
const PENALTY_MS = 90 * DAY_MS;
/** How long a report waits for its AI reads before it is left for a person. */
const AI_WAIT_MS = 3_600_000;
/** Two reports about someone in one room this close together, with no game record to tell, are about one game. */
const SAME_GAME_MS = 2 * 3_600_000;
/** Reasons under the chat heading that are about who someone claims to be: the AI is never shown a name, so it cannot answer them. */
const NOT_IN_CHAT: readonly string[] = ['impersonation'];

/** What a settled report keeps as its private note. */
export const SETTLE_NOTES: Readonly<Record<SettleRow['rule'], string>> = Object.freeze({
  repeat: 'Filed automatically: nothing was done to the player',
  ai: 'Closed automatically: two AI reads found nothing to act on',
});

const ZERO: SettleCounts = Object.freeze({ settled: 0, trial: 0, sampled: 0, reopened: 0, left: 0, checked: 0, missed: 0, firstCheckedAt: null, lastCheckedAt: null });

/** One lane as staff see it. Counts and codes only. */
export interface SettleLaneStatus {
  lane: SettleLane;
  mode: SettleMode;
  /** `auto` when its own miss rate stopped it, `staff` when a person did. */
  paused: 'auto' | 'staff' | null;
  /** When the mode was last set, or null for a lane nobody has touched. */
  since: number | null;
  /** The last 90 days, or since the lane was last started afresh. */
  counts: SettleCounts;
  missRate: number | null;
  /** What it lacks before it may be turned on; empty when it may. */
  needs: SettleNeed[];
}

export interface SettleStatus {
  /** False when the code sets up no lane, or the store cannot keep one. */
  available: boolean;
  /** The lanes the code set up, in a fixed order. */
  lanes: SettleLaneStatus[];
  sampleShare: number;
}

export type SettleError = 'unavailable' | 'invalid' | 'not_ready';
export type SettleResult = { ok: true } | { ok: false; error: SettleError };

/** `cw.settle`. Staff only: nothing here is for a player. */
export interface SettleFacade {
  status(): SettleStatus;
  /** Set a lane's mode. The staff layer allows owners. `not_ready`: the `ai` lane has not earned `on` (see `needs`). */
  set(lane: SettleLane, mode: SettleMode, actor: string): SettleResult;
  /** Stop a lane at once, whatever its mode. */
  pause(lane: SettleLane, actor: string): SettleResult;
  /** Start a paused lane again. One that stopped itself is measured afresh, and the `ai` lane goes back to its trial. */
  resume(lane: SettleLane, actor: string): SettleResult;
  /** What became of a CLOSED report, or null. Nothing at all while it is open: even "left for a person" would tell a sampled report from the rest, and whoever decides it must not be led. */
  of(reportId: string): SettleRow | null;
  /** Open a settled report again for a person. False for any other report. */
  reopen(reportId: string, actor: string): boolean;
  /** True while a new report may still be settled without a person: a feed that would announce it can wait for `report.needs_person`. */
  defers(reportId: string): boolean;
  /** Settle what is due. The timer runs it every minute. */
  sweep(): Promise<void>;
  /** Stop the timer. `cw.close()` does it. */
  close(): void;
}

type SettleStore = Store & Required<Pick<Store, 'settleLanes' | 'putSettleLane' | 'insertSettle' | 'settleReport' | 'reopenReport' | 'loadSettles' | 'settleCounts' | 'dueSettles' | 'owedSettles' | 'clearSettleOwed'>>;

/** Whether a store can keep settling: every method, or none counts. */
export function storeSettles(store: Store): store is SettleStore {
  return (['settleLanes', 'putSettleLane', 'insertSettle', 'settleReport', 'reopenReport', 'loadSettles', 'settleCounts', 'dueSettles', 'owedSettles', 'clearSettleOwed'] as const).every((m) => typeof store[m] === 'function');
}

export interface SettleDeps {
  store: Store;
  clock: Clock;
  options: ResolvedSettle;
  subjects: SubjectIndex;
  automation: Pick<AutomationFacade, 'get'>;
  automationKept: boolean;
  reasons: () => readonly ReportReason[];
  enabled: () => boolean;
  /** Settle a pending activity check that is due, as a staff read does. */
  settleActivity: (report: ReportRecord) => ActivityCheck | null;
  /** The AI, when the kit has one. */
  ai: () => { on(): boolean; reads(report: ReportRecord): boolean; nothingFound(reportId: string): Promise<NothingFound> } | null;
  hash: HoldbackHasher;
  subscribe: Subscribe;
  emit: (event: KitEvent) => void;
  logger?: Logger | undefined;
}

export class SettleService implements SettleFacade {
  private readonly deps: SettleDeps;
  private readonly store: SettleStore;
  private timer: ReturnType<typeof setInterval> | undefined;
  private sweeping: Promise<void> | null = null;
  private closed = false;
  private readonly unsubscribe: () => void;

  constructor(deps: SettleDeps) {
    this.deps = deps;
    if (!storeSettles(deps.store)) throw new Error('settle: the store has no settling methods');
    this.store = deps.store;
    // Registered while the kit is made, so before any feed: a report is marked as waiting before a feed asks whether to hold its post back.
    this.unsubscribe = deps.subscribe('report.created', (e) => this.await(e.reportId));
    this.timer = setInterval(() => void this.sweep(), SETTLE_SWEEP_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  // --- the switches --------------------------------------------------------------------------------------------------------------

  status(): SettleStatus {
    const now = this.deps.clock.now();
    const rows = this.lanes();
    return {
      available: true,
      sampleShare: this.deps.options.sampleShare,
      lanes: this.configured().map((lane) => {
        const row = rows.get(lane);
        const counts = this.counts(lane, row, now);
        return {
          lane,
          mode: row?.mode ?? 'off',
          paused: row === undefined || row.pausedBy === null ? null : row.pausedBy === 'auto' ? 'auto' : 'staff',
          since: row?.since ?? null,
          counts,
          missRate: missRate(counts),
          needs: settleNeeds(lane, counts, this.aiOn()),
        };
      }),
    };
  }

  set(lane: SettleLane, mode: SettleMode, actor: string): SettleResult {
    if (!SETTLE_LANES.includes(lane) || !SETTLE_MODES.includes(mode) || !isActor(actor)) return { ok: false, error: 'invalid' };
    if (!this.configured().includes(lane)) return { ok: false, error: 'unavailable' };
    const now = this.deps.clock.now();
    return this.change((rows) => {
      const row = rows.get(lane);
      const from = row?.mode ?? 'off';
      if (mode === 'on' && from !== 'on' && settleNeeds(lane, this.counts(lane, row, now), this.aiOn()).length > 0) return { ok: false, error: 'not_ready' };
      // A lane that starts from nothing is measured from now; a trial that is turned on keeps what it has shown.
      this.store.putSettleLane({ lane, mode, pausedBy: row?.pausedBy ?? null, since: now, setBy: actor, countsSince: row === undefined || from === 'off' ? now : row.countsSince });
      return { ok: true };
    });
  }

  pause(lane: SettleLane, actor: string): SettleResult {
    if (!isActor(actor)) return { ok: false, error: 'invalid' };
    return this.change((rows) => {
      const row = rows.get(lane);
      if (row === undefined) return { ok: false, error: 'unavailable' };
      if (row.pausedBy === null) this.store.putSettleLane({ ...row, pausedBy: actor });
      return { ok: true };
    });
  }

  resume(lane: SettleLane, actor: string): SettleResult {
    if (!isActor(actor)) return { ok: false, error: 'invalid' };
    const now = this.deps.clock.now();
    return this.change((rows) => {
      const row = rows.get(lane);
      if (row === undefined) return { ok: false, error: 'unavailable' };
      if (row.pausedBy === null) return { ok: true };
      const lost = row.pausedBy === 'auto';
      const mode: SettleMode = lost && lane === 'ai' && row.mode === 'on' ? 'trial' : row.mode;
      this.store.putSettleLane({ ...row, mode, pausedBy: null, since: now, setBy: actor, countsSince: lost ? now : row.countsSince });
      return { ok: true };
    });
  }

  // --- a report --------------------------------------------------------------------------------------------------------------------

  of(reportId: string): SettleRow | null {
    try {
      const row = this.store.loadSettles([reportId])[0] ?? null;
      return row === null || this.store.loadReport(reportId)?.status === 'open' ? null : row;
    } catch (err) {
      this.warn('settle.read_failed', err);
      return null;
    }
  }

  reopen(reportId: string, actor: string): boolean {
    if (!isActor(actor)) return false;
    const at = this.deps.clock.now();
    const done = this.store.reopenReport(reportId, { by: actor, at });
    if (done) this.deps.emit({ type: 'report.reopened', reportId, at });
    return done;
  }

  defers(reportId: string): boolean {
    try {
      const row = this.store.loadSettles([reportId])[0];
      return row !== undefined && row.state === 'waiting' && row.owed;
    } catch (err) {
      this.warn('settle.read_failed', err);
      return false;
    }
  }

  // --- the sweep -----------------------------------------------------------------------------------------------------------------

  sweep(): Promise<void> {
    // One at a time in this process; between processes the store lets one row a report win.
    this.sweeping ??= this.run().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  close(): void {
    this.closed = true;
    this.unsubscribe();
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async run(): Promise<void> {
    try {
      if (this.closed || !this.deps.enabled()) return;
      this.pauseWhatMisses();
      if (this.running(this.lanes()).length > 0) await this.settleDue();
    } catch (err) {
      this.warn('settle.sweep_failed', err);
    }
    this.announce();
  }

  /** Every report whose hold is over and that nothing was decided about, oldest first, a page at a time. */
  private async settleDue(): Promise<void> {
    const until = this.deps.clock.now() - this.deps.options.holdMs;
    let cursor: { after?: number; afterId?: string } = {};
    let asked = 0;
    for (;;) {
      const page = this.store.dueSettles({ until, limit: PAGE, ...cursor });
      for (const report of page) {
        if (this.closed) return;
        try {
          if (this.settleOne(report) !== 'ask_ai' || asked >= AI_PER_SWEEP) continue;
          asked += 1;
          await this.askAi(report.id);
        } catch (err) {
          this.warn('settle.failed', err);
        }
      }
      const last = page[page.length - 1];
      if (page.length < PAGE || last === undefined) return;
      cursor = { after: last.createdAt, afterId: last.id };
    }
  }

  private settleOne(report: ReportRecord): 'ask_ai' | 'done' {
    const lanes = this.lanes();
    const plan = this.plan(report, lanes);
    if (plan.do === 'ask_ai') return 'ask_ai';
    if (plan.do === 'person') this.leave(report, 'record', plan.code);
    if (plan.do === 'settle') this.finish(report, { lane: 'record', rule: plan.rule, readId: null, secondReadId: null }, lanes, 'settle');
    return 'done';
  }

  private plan(report: ReportRecord, lanes: ReadonlyMap<SettleLane, SettleLaneRow>): SettlePlan {
    return planSettle(this.facts(report), this.rules(lanes));
  }

  private async askAi(reportId: string): Promise<void> {
    const found = await (this.deps.ai()?.nothingFound(reportId) ?? Promise.resolve({ state: 'none' } as const));
    // Everything may have changed while the model was reading: the report, the lanes and the facts are read again.
    const report = this.store.loadReport(reportId);
    if (report === null || report.status !== 'open' || this.closed) return;
    const lanes = this.lanes();
    if (this.plan(report, lanes).do !== 'ask_ai') return;
    if (found.state === 'wait') {
      const start = Math.max(report.createdAt + this.deps.options.holdMs, lanes.get('ai')?.since ?? 0);
      if (this.deps.clock.now() - start > AI_WAIT_MS) this.leave(report, 'ai', 'ai_none');
      return;
    }
    if (found.state === 'clear') return this.finish(report, { lane: 'ai', rule: 'ai', readId: found.readId, secondReadId: found.secondReadId }, lanes, 'ask_ai');
    const reads = { readId: 'readId' in found ? found.readId : null, secondReadId: 'secondReadId' in found ? found.secondReadId : null };
    this.leave(report, 'ai', found.state === 'none' ? 'ai_none' : found.state === 'unsure' ? 'ai_unsure' : 'ai_disagrees', reads);
  }

  /** The rule says settle: do it, or keep the report for a person because the lane is on trial or the report is in the sample. */
  private finish(report: ReportRecord, by: Pick<SettleRow, 'lane' | 'rule' | 'readId' | 'secondReadId'>, lanes: ReadonlyMap<SettleLane, SettleLaneRow>, expected: SettlePlan['do']): void {
    const at = this.deps.clock.now();
    const row = (state: SettleRow['state']): SettleRow => ({ reportId: report.id, ...by, state, code: null, at, changedAt: null, changedBy: null, owed: false });
    const trial = lanes.get(by.lane)?.mode !== 'on';
    if (trial || inShare(`settle-sample:${report.id}`, this.deps.hash, this.deps.options.sampleShare)) {
      this.store.insertSettle(row(trial ? 'trial' : 'sampled'));
      return;
    }
    // Checked once more inside the write: another process may have claimed, held or marked it urgent a moment ago. What changed is looked at again by the next sweep.
    const settled = this.store.transaction(() => {
      const live = this.store.loadReport(report.id);
      if (live === null || live.status !== 'open' || this.plan(live, this.lanes()).do !== expected) return false;
      return this.store.settleReport(row('settled'), { actor: `auto:${by.lane}`, note: SETTLE_NOTES[by.rule] });
    });
    if (settled) this.deps.emit({ type: 'report.settled', reportId: report.id, lane: by.lane, at });
  }

  private leave(report: ReportRecord, lane: SettleLane, code: SettleCode, reads: Pick<SettleRow, 'readId' | 'secondReadId'> = { readId: null, secondReadId: null }): void {
    this.store.insertSettle({ reportId: report.id, lane, rule: lane === 'ai' ? 'ai' : 'repeat', state: 'left', code, at: this.deps.clock.now(), ...reads, changedAt: null, changedBy: null, owed: false });
  }

  // --- who hears about a report ----------------------------------------------------------------------------------------------------

  /** A new report. While a lane that settles is on, staff are not told of it yet: the row says they are owed that. An urgent report and one nobody filed never wait. */
  private await(reportId: string): void {
    try {
      const report = this.store.loadReport(reportId);
      if (report === null || report.urgent === true || isOriginReport(report) || !this.deps.enabled() || !this.settling()) return;
      this.store.insertSettle({ reportId, lane: 'record', rule: 'repeat', state: 'waiting', code: null, at: this.deps.clock.now(), readId: null, secondReadId: null, changedAt: null, changedBy: null, owed: true });
    } catch (err) {
      // Not marked, so nothing holds the post back: it is announced at once.
      this.warn('settle.failed', err);
    }
  }

  /**
   * `report.needs_person` for every report staff are owed: the ones left for a person, and, when nothing settles any more (every lane off or paused, the AI off, the kit switched off), the ones still waiting. The
   * mark is cleared after the event, so a crash between the two repeats an announcement and never loses one.
   */
  private announce(): void {
    try {
      const waiting = !this.deps.enabled() || !this.settling();
      for (;;) {
        const rows = this.store.owedSettles({ waiting, limit: PAGE });
        for (const row of rows) {
          if (row.state === 'waiting') this.store.insertSettle({ ...row, state: 'left', code: 'lane_off', at: this.deps.clock.now() });
          this.deps.emit({ type: 'report.needs_person', reportId: row.reportId, at: this.deps.clock.now() });
          this.store.clearSettleOwed(row.reportId);
        }
        if (rows.length < PAGE) return;
      }
    } catch (err) {
      this.warn('settle.announce_failed', err);
    }
  }

  /** Is any lane settling reports now (on, not paused, and for the `ai` lane the AI on)? */
  private settling(): boolean {
    return this.running(this.lanes()).some((r) => r.mode === 'on');
  }

  // --- the facts -----------------------------------------------------------------------------------------------------------------

  private facts(report: ReportRecord): SettleFacts {
    const { store, subjects, clock } = this.deps;
    const now = clock.now();
    const person = subjects.canonical(report.targetSubject);
    const aliases = subjects.aliasesOf(person);
    const reasons = this.deps.reasons();
    const reason = report.reportedReason ?? null;
    const activity = checkOfReason(reasons, reason) === 'activity';
    // A check still pending is settled now when it is due (a staff read would do the same).
    const check = activity && report.activityCheck?.verdict === 'pending' ? (this.deps.settleActivity(report) ?? report.activityCheck) : report.activityCheck;
    const writers = report.excerpt.map((l) => {
      const who = typeof l.p === 'number' ? report.people[l.p] : undefined;
      return who === undefined ? null : subjects.canonical(who);
    });
    return {
      urgent: report.urgent === true,
      system: isOriginReport(report),
      escalated: (report.escalatedTo ?? null) !== null,
      held: store.loadHold(report.id) !== null,
      claimed: store.loadClaims(aliases, now).length > 0,
      doNotAutomate: !this.deps.automationKept || !this.deps.automation.get(person).allowed,
      openAppeal: (store.listAppealsBy?.(aliases, 200) ?? []).some((a) => a.status === 'open'),
      penalty: this.hasPenalty(aliases, now),
      note: (report.note ?? '').trim() !== '',
      activity: !activity ? 'none' : check?.verdict === 'pending' ? 'pending' : 'settled',
      earlierGames: activity ? this.earlierGames(report, aliases, reasons) : 0,
      // A line whose writer nobody can name may be theirs.
      transcript: writers.includes(person) && !writers.includes(null),
      aiReads: (reason === null || !NOT_IN_CHAT.includes(reason)) && this.deps.ai()?.reads(report) === true,
    };
  }

  private hasPenalty(aliases: SubjectId[], now: number): boolean {
    return this.deps.store.listSubjectSanctions({ subjects: aliases, limit: 200 }).some((s) => {
      if (s.kind === 'note' || (s.revokedAt ?? null) !== null) return false;
      return s.startsAt >= now - PENALTY_MS || (s.kind !== 'warning' && (s.endsAt === null || s.endsAt > now));
    });
  }

  /**
   * How many OTHER distinct games the person was reported for, under a reason with the activity check, in the window up to this report. A report a person dismissed does not count, nor one whose record says
   * they were playing: neither says anything against them. A report with no game record counts as a game of its own, unless it is about the same room at about the same time: a room can be used for weeks.
   */
  private earlierGames(report: ReportRecord, aliases: SubjectId[], reasons: readonly ReportReason[]): number {
    const seen: ReportRecord[] = [report];
    const sameGame = (a: ReportRecord, b: ReportRecord): boolean =>
      a.gameId !== null && b.gameId !== null ? a.gameId === b.gameId : a.roomId === b.roomId && Math.abs(a.createdAt - b.createdAt) < SAME_GAME_MS;
    const from = report.createdAt - (this.deps.options.record?.windowMs ?? 0);
    for (const r of this.deps.store.listReportsByPerson(aliases, 200)) {
      if (r.id === report.id || r.createdAt > report.createdAt || r.createdAt < from) continue;
      if (checkOfReason(reasons, r.reportedReason ?? null) !== 'activity' || r.activityCheck?.verdict === 'contradicts') continue;
      if (r.status === 'dismissed' && r.settled === undefined) continue;
      if (!seen.some((s) => sameGame(s, r))) seen.push(r);
    }
    return seen.length - 1;
  }

  // --- the lanes -----------------------------------------------------------------------------------------------------------------

  private configured(): SettleLane[] {
    return SETTLE_LANES.filter((l) => (l === 'record' ? this.deps.options.record !== null : this.deps.options.ai));
  }

  private lanes(): Map<SettleLane, SettleLaneRow> {
    const known = this.configured();
    return new Map(this.store.settleLanes().filter((r) => known.includes(r.lane)).map((r) => [r.lane, r]));
  }

  private running(lanes: ReadonlyMap<SettleLane, SettleLaneRow>): SettleLaneRow[] {
    return [...lanes.values()].filter((r) => r.mode !== 'off' && r.pausedBy === null && (r.lane !== 'ai' || this.aiOn()));
  }

  private rules(lanes: ReadonlyMap<SettleLane, SettleLaneRow>): SettleRules {
    const running = new Set(this.running(lanes).map((r) => r.lane));
    const record = this.deps.options.record;
    return { record: record !== null && running.has('record') ? { games: record.games } : null, ai: running.has('ai') };
  }

  /** Change the lanes, then tell staff of what was waiting when nothing settles any more. */
  private change(write: (rows: Map<SettleLane, SettleLaneRow>) => SettleResult): SettleResult {
    const result = this.store.transaction(() => write(this.lanes()));
    if (result.ok) this.announce();
    return result;
  }

  private pauseWhatMisses(): void {
    const now = this.deps.clock.now();
    for (const row of this.running(this.lanes())) {
      // A trial settles nothing, so its misses hurt nobody: they only keep the lane from being turned on.
      if (row.mode !== 'on' || !mustPause(this.counts(row.lane, row, now))) continue;
      this.change((rows) => {
        const live = rows.get(row.lane);
        if (live !== undefined && live.pausedBy === null) this.store.putSettleLane({ ...live, pausedBy: 'auto' });
        return { ok: true };
      });
      safeWarn(this.deps.logger, 'chatwarden.settle_paused', { lane: row.lane });
      this.deps.emit({ type: 'settle.paused', lane: row.lane, at: now });
    }
  }

  private counts(lane: SettleLane, row: SettleLaneRow | undefined, now: number): SettleCounts {
    return row === undefined ? { ...ZERO } : this.store.settleCounts(lane, Math.max(row.countsSince, now - SETTLE_WINDOW_MS));
  }

  private aiOn(): boolean {
    return this.deps.ai()?.on() === true;
  }

  private warn(event: string, err: unknown): void {
    safeWarn(this.deps.logger, `chatwarden.${event}`, { error: err instanceof Error ? err.name : typeof err });
  }
}

const isActor = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v !== 'auto';
