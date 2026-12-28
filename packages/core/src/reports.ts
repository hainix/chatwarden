import { analyseActivity, computeActivityCheck, publicActivityCheck } from './activityCheck.js';
import { checkRoomTags, scopeOfTags } from './contexts.js';
import { randomId } from './crypto.js';
import type { EvidenceBuffer, RoomRoster } from './evidence.js';
import { FILTER_LIMITS } from './filters.js';
import { reporterInGame, snapshotAt, targetInGame } from './gameReport.js';
import { GAME_IDLE_MS_DEFAULT, GAME_MIN_CHECK_MS_DEFAULT, isGameId } from './games.js';
import type { Limits } from './limits.js';
import { safeWarn } from './log.js';
import { checkOfReason, defaultReporting, findReason, legacyCategoryOf, OTHER_REASON_ID } from './reporting.js';
import type { ResolvedReporting } from './reporting.js';
import { hasSnapshotMethods } from './storeCapability.js';
import type { SubjectIndex } from './subjects.js';
import type {
  ActivityCheck,
  Clock,
  GameRow,
  Logger,
  RawWho,
  ReportCategory,
  ReportEntity,
  ReportExcerptLine,
  Store,
  StoredReport,
  SubjectId,
} from './types.js';

// Report intake. A player reports another from a seat; the relay snapshots the chat it witnessed itself
// (the evidence buffer) and stores it with the report. Nothing here returns an identifier to a player: a
// result carries a report id, a remaining count, or a refusal reason. Behaviour follows Moxgate's
// `handleReport`, with identities mapped onto canonical subjects.

export type { StoredReport } from './types.js';

const DAY_MS = 24 * 3_600_000;
const WEEK_MS = 7 * DAY_MS;

/** How long a game record is kept after a report cites it when the service is given no retention: 90 days (the default `retention.citedGamesMs`). */
const CITED_GAMES_DEFAULT_MS = 90 * DAY_MS;

/** How far in the future a report filed after the game may put the room time: one minute of clock skew between the game's server and the kit. */
const AFTER_SKEW_MS = 60_000;
/** The most lines `submitAfter` takes from the game (`AfterReportInput.lines`): as many as the live evidence buffer holds. */
export const AFTER_LINES_MAX = 100;
/** How old a report made from the game's own lines may be: a game that keeps messages for a month can take a report on any of them. */
export const AFTER_LINES_WINDOW_MS = 31 * DAY_MS;

// REPORTS_PER_DAY, SUSPEND_AFTER and SUSPEND_WINDOW_MS are the DEFAULTS of `limits.reports`.

/** Reports one person may file in any 24 hours. */
export const REPORTS_PER_DAY = 10;

/** Bad-faith dismissals inside the window that suspend a reporter. */
export const SUSPEND_AFTER = 3;

/** How long (30 days, from `actioned_at`) a bad-faith dismissal weighs. */
export const SUSPEND_WINDOW_MS = 30 * DAY_MS;

/** A note is trimmed, then cut to this many characters. */
export const REPORT_NOTE_MAX = 500;

/** The 0.1.1 categories. A report's stored `category` is always one of these (see `legacyCategoryOf`); they stay valid ids for `ReportInput.category`. */
export const REPORT_CATEGORIES: readonly ReportCategory[] = ['harassment', 'hate', 'cheating', 'spam', 'disruption', 'other'];

/** Why a report was not taken. In the order they are checked. */
export type ReportRefusal =
  | 'off'
  /** The `reason_required` flow, and no reason was given. */
  | 'reason_required'
  /** A reason that is not an enabled id in the profile's reporting reasons (in every flow). */
  | 'reason_unknown'
  /** `entity` is not `{ kind, ref, label }` as described by {@link ReportInput.entity}. Checked right after the reason, before anything is spent or stored. */
  | 'entity_invalid'
  | 'not_player'
  | 'self'
  | 'suspended'
  | 'rate'
  | 'duplicate'
  /** `cw.reports.submitAfter` only: the room time is older than `reporting.afterWindowMs`, or in the future by more than one minute. */
  | 'too_late';

/** How long after a report its reporter may add their one follow-up: 10 minutes. */
export const REPORT_DETAIL_WINDOW_MS = 10 * 60_000;

/** The follow-up a reporter may add to their report: a reason, a note, or both. Both are optional; a blank one is "not given". */
export interface ReportDetailInput {
  reason?: string | null;
  note?: string | null;
}

/** Why a follow-up was not taken, in the order they are checked. */
export type ReportDetailRefusal = 'off' | 'not_found' | 'not_reporter' | 'too_late' | 'already_added' | 'reason_unknown';

export type ReportDetailResult = { ok: true } | { ok: false; refused: ReportDetailRefusal };

/**
 * What only the kit's own callers may add to a report at intake. The public {@link ReportInput} has no field for them, and the facade's `cw.reports.submit` takes none, so a
 * player's body can never set them: `urgent` (a system rule that files an urgent report) and `evidenceRef` (the game's own id for the evidence behind it, read from its server
 * side, a closed alphabet with no dot or slash). A reason flagged urgent makes the report urgent whatever this says.
 * @internal
 */
export interface ReportIntakeExtras {
  urgent?: boolean;
  evidenceRef?: string | null;
}

/** An evidence ref the kit will store: 1 to 128 of `A-Z a-z 0-9 _ : -` (no dot, no slash). Anything else is dropped, never stored. */
export const EVIDENCE_REF_RE = /^[A-Za-z0-9_:-]{1,128}$/;

export interface ReportInput {
  roomId: string;
  /** The seat the reporter sits in. */
  reporterSeat: string;
  /** The seat reported. Ignored when `lineId` names a line still in the evidence buffer. */
  targetSeat: string;
  /**
   * Why the player is reporting: an enabled id from the profile's reporting reasons. Optional: with the default `one_tap` flow
   * and with `reason_first` a report with no reason (missing, null or blank) is taken; with `reason_required` it is refused
   * `reason_required`. An id that is not an enabled reason is `reason_unknown`, in every flow. It is a hint for the moderator
   * and never decides the case.
   */
  reason?: string | null;
  /**
   * The 0.1.1 name for `reason`, still accepted as an alias (the six old ids are valid; `disruption` reads as `griefing`) and still
   * lenient: an unknown, non-text or switched-off id is taken as `other`. `reason` wins when both are given; a blank `reason` falls back to this.
   */
  category?: string | null;
  note?: string;
  lineId?: string;
  /**
   * The game's own id for the evidence behind this report (a match, a replay): an opaque string of 1 to 128 of `A-Z a-z 0-9 _ : -` (no dot, no slash), given by the game's SERVER and never
   * read from a player's request (the chat route takes it from `ChatMember.evidenceRef`, set in the `join` hook). An invalid value is dropped and logged by class, and the report is
   * still taken. The kit never fetches it; staff see it as `evidence` with a link built from `reporting.evidenceUrl`. It is in no event, queue summary, webhook or Discord post.
   */
  evidenceRef?: string | null;
  /**
   * The clan, guild, team, deck or other entity the report is about: `{ kind, ref, label }`, `kind` a word of the game's (`^[a-z][a-z_]{0,23}$`), `ref` its opaque id (1 to 64 of `A-Za-z0-9_:-`), `label` its name as players see it
   * (1 to 64 characters, no control, direction or zero-width character, except a ZWNJ or ZWJ between two letters; trimmed). The report is filed against the owner's seat (`targetSeat` or the line's author) as always, so the person is the case; the entity is stored with the report and shown as one extra
   * row. Anything else (a missing key, an extra key, a bad value) is refused `entity_invalid` before the budget is touched. Omitted or null: none. No event, log line or webhook carries it.
   */
  entity?: ReportEntity | null;
}

/**
 * One side of a report filed after the game: the person as the game's server knows them, with the name they showed. Either a {@link RawWho} (`clientKey`, `accountId`, `ip`), resolved to a person
 * exactly as seating resolves one (created when the kit has not seen them), or `{ subject }`, a subject id the kit issued (`cw.rooms.subjectAt(roomId, seat)` during the game, kept by the server;
 * staff-side, never sent to a player), canonicalized through the subject index like every other id. A `RawWho` with no client key and no account, an empty, unknown or non-text `subject`, is not a person:
 * the report is refused `not_player`.
 */
export type AfterWho = (RawWho & { handle: string }) | { subject: SubjectId; handle: string };

/**
 * Who reports in the game form of `submitAfter` ({@link AfterGameReportInput}): a {@link RawWho} or `{ subject }`, found and never created. A `handle` is not needed (the record has the name).
 */
export type AfterGameWho = RawWho | { subject: SubjectId };

/**
 * A report filed after the game from a game record (`cw.reports.submitAfter` with a `gameId`), the second accepted shape; the one without a `gameId` ({@link AfterReportInput}) is unchanged. The kit
 * reads the record (`cw.games`) instead of taking the game's word:
 *
 * - the reporter is an {@link AfterGameWho} that must be a person who sat in the game: the person in a seat now, or an earlier holder of one (a person who left and was replaced still counts);
 * - the reported person is whoever held `targetSeat` at the room time, so a report about a seat that changed hands names the one who was there;
 * - `roomId` is the record's room, and the room time (`roomAt`, shown to staff as "filed after the game") is the reporter's own removal or out time when the record has one, else the game's last event;
 * - the excerpt is the record's chat snapshot nearest at or before the room time (a `removed` or `vote_started` event keeps one), else what a report after the game falls back to (the room's live buffer, if
 *   it still has one);
 * - the report carries `gameId` and keeps the record `retention.citedGamesMs` (90 days by default) from the filing.
 *
 * Refusals, in this order: `off` (moderation is off, the input is malformed, the store keeps no games, or the game is unknown), `reason_required` and `reason_unknown`, `too_late` (the room time is older than
 * `reporting.afterWindowMs`), `not_player` (the reporter never sat in the game, the seat is not in the record, a bot sits in it, or its person was erased), `self`, then `suspended`, `rate` and `duplicate` as for
 * every report (a live report in the same game and a report after it are one pair).
 */
export interface AfterGameReportInput {
  /** The game record's id (`cw.games.start`). */
  gameId: string;
  /** Who is reporting. */
  reporter: AfterGameWho;
  /** The seat reported (a seat id of the record). */
  targetSeat: string;
  /** As {@link ReportInput.reason}. */
  reason?: string | null;
  /** As {@link ReportInput.note}. */
  note?: string;
  /** As {@link ReportInput.evidenceRef}. */
  evidenceRef?: string | null;
}

const lineIdAt = (index: number): string => String(index + 1);

const tagsAreValid = (tags: unknown): boolean => {
  try {
    checkRoomTags(tags);
    return true;
  } catch {
    return false;
  }
};

/** The game's own lines as a report excerpt: numbered, delivered, seen by the whole (two person) room, and the people who wrote them in first-seen order. */
function givenExcerpt(
  lines: readonly AfterReportLine[],
  sides: Pick<AfterReportInput, 'reporter' | 'target'>,
  reporter: SubjectId,
  target: SubjectId,
): { excerpt: ReportExcerptLine[]; people: SubjectId[] } {
  const people: SubjectId[] = [];
  const excerpt = lines.map((l, i): ReportExcerptLine => {
    const person = l.by === 'target' ? target : reporter;
    if (!people.includes(person)) people.push(person);
    return { lineId: lineIdAt(i), ts: l.at, seatId: '', handle: sides[l.by].handle, raw: l.text, delivered: l.text, blocked: false, audience: null, p: people.indexOf(person) };
  });
  return { excerpt, people };
}

/** One line of a chat the game keeps itself ({@link AfterReportInput.lines}): who wrote it, the text as it was delivered, and when (epoch ms). */
export interface AfterReportLine {
  by: 'reporter' | 'target';
  text: string;
  at: number;
}

/** A report filed after the room is gone, by the game's server (`cw.reports.submitAfter`). */
export interface AfterReportInput {
  /** The room the conduct happened in. */
  roomId: string;
  /** When it happened, epoch ms: the room's time, shown to staff as "filed after the game". Older than `reporting.afterWindowMs` (7 days by default) or more than a minute in the future: `too_late`. */
  roomAt: number;
  /** Who is reporting. The game vouches that this person was in the room: the kit reads no seating. */
  reporter: AfterWho;
  /** Who is reported. */
  target: AfterWho;
  /** As {@link ReportInput.reason}. */
  reason?: string | null;
  /** As {@link ReportInput.note}. */
  note?: string;
  /** As {@link ReportInput.evidenceRef}. */
  evidenceRef?: string | null;
  /**
   * A snapshot from `cw.evidence.snapshot`. Its lines become the report's excerpt when it names a stored snapshot of the SAME `roomId`; a snapshot of another room, an unknown id or one the store
   * cannot read is ignored, and the room's live buffer is used if it still has one, else the excerpt is empty.
   */
  snapshotId?: string | null;
  /**
   * The lines themselves, for a chat the game stores (messages between friends), where the kit's own buffer is long gone when somebody reports: 1 to {@link AFTER_LINES_MAX}, oldest first, only
   * what these two people wrote, given by the game's SERVER from its own store and never read from a player's request. They become the excerpt as delivered lines and win over `snapshotId` and the
   * live buffer. With them `roomAt` may be up to {@link AFTER_LINES_WINDOW_MS} old whatever `reporting.afterWindowMs` says, and the report carries no `filedAfter` (there was no game). Anything malformed is refused `off`.
   */
  lines?: readonly AfterReportLine[];
  /** The index in `lines` of the line the report is about. It must be one the target wrote. Omitted: none in particular. Ignored without `lines`. */
  lineIndex?: number;
  /** The room's tags (so the staff scope, and a word on the case), when no room or snapshot can supply them. Checked as `cw.rooms.seat` checks them; malformed is refused `off`. Omitted: the snapshot's or the live room's. */
  tags?: Record<string, string>;
}

/** The kinds, refs and labels `ReportInput.entity` may hold. */
const ENTITY_KIND_RE = /^[a-z][a-z_]{0,23}$/;
const ENTITY_REF_RE = /^[A-Za-z0-9_:-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const ENTITY_LABEL_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// Direction controls and zero-width or soft-hyphen characters: they reorder or hide what a moderator reads in the case row (as `phrases` refuses them), so a label holding one anywhere is refused, edges included.
const ENTITY_LABEL_INVISIBLE = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
// The two joiners are the exception, only between letters: Persian writes a ZWNJ between two letters, and Indic scripts put a ZWJ after a virama (a mark that belongs to the letter before it). A joiner at an edge, beside a space, a digit or another joiner is refused.
const ENTITY_LABEL_JOINER = /[\u200c\u200d]/;
const ENTITY_LABEL_JOINER_BETWEEN_LETTERS = /(?<=[\p{L}\p{M}])[\u200c\u200d](?=\p{L})/gu;
const ENTITY_LABEL_MAX = 64;

/**
 * A report's entity as the kit stores it (a new object, the label trimmed), `null` for none (`undefined` and `null`), or `'invalid'`. Exactly the own keys kind, ref and label; never echoes a value.
 * @internal
 */
export function readEntity(raw: unknown): ReportEntity | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return 'invalid';
  const keys = Object.keys(raw);
  if (keys.length !== 3 || !['kind', 'ref', 'label'].every((k) => keys.includes(k))) return 'invalid';
  const { kind, ref, label } = raw as Record<string, unknown>;
  if (typeof kind !== 'string' || !ENTITY_KIND_RE.test(kind)) return 'invalid';
  if (typeof ref !== 'string' || !ENTITY_REF_RE.test(ref)) return 'invalid';
  if (typeof label !== 'string') return 'invalid';
  const name = label.trim();
  if (name === '' || name.length > ENTITY_LABEL_MAX || ENTITY_LABEL_CONTROL.test(name) || ENTITY_LABEL_INVISIBLE.test(label) || ENTITY_LABEL_JOINER.test(label.replace(ENTITY_LABEL_JOINER_BETWEEN_LETTERS, ''))) return 'invalid';
  return { kind, ref, label: name };
}

/**
 * The `{ kind, ref }` of an entity a rename is about (a label is never part of it), `null` for none, or `'invalid'`.
 * @internal
 */
export function readEntityRef(raw: unknown): { kind: string; ref: string } | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return 'invalid';
  const keys = Object.keys(raw);
  if (keys.length !== 2 || !['kind', 'ref'].every((k) => keys.includes(k))) return 'invalid';
  const { kind, ref } = raw as Record<string, unknown>;
  if (typeof kind !== 'string' || !ENTITY_KIND_RE.test(kind) || typeof ref !== 'string' || !ENTITY_REF_RE.test(ref)) return 'invalid';
  return { kind, ref };
}

export type ReportResult =
  /**
   * `remaining` is how many more reports the reporter may file today, this one counted. `detailUntil` (epoch ms) is the last instant
   * `addDetail` still takes a follow-up (the filing time plus `REPORT_DETAIL_WINDOW_MS`); a screen can stop offering one after it.
   */
  | { ok: true; reportId: string; remaining: number; detailUntil?: number }
  /** `remaining` is present on `'rate'` (always 0). */
  | { ok: false; refused: ReportRefusal; remaining?: number };

/** What `onReport` is told about the reported person (across merged aliases) besides the report itself. */
export interface ReportCounts {
  /** Reports against the person in the last 7 days, this one included. */
  reports7d: number;
  /** Distinct rooms among those reports. */
  rooms7d: number;
  /** Distinct automatic chat restrictions (source `auto_filter`) placed on the person in the last 7 days. */
  auto7d: number;
}

/**
 * What a chat filter's `flag` files: a report nobody wrote. `originKey` is the counter key that made it (`[a-z0-9_.:-]{1,48}`, never text from a
 * line); `target` is the speaker's canonical subject (a guest has none and cannot be reported); `reportedReason` is `spam` for a link, phrase or
 * ratio hit and `personal_info` for a personal-info hit.
 */
export interface SystemReportInput {
  origin: 'filter';
  originKey: string;
  roomId: string;
  target: SubjectId;
  lineId: string | null;
  reportedReason: 'spam' | 'personal_info';
  /** The rule that files the report says it is urgent (a boolean `true`; anything else is not). Only this internal caller can: no player body reaches it. @internal */
  urgent?: boolean;
}

/**
 * What {@link ReportService.fileSystem} answered: `filed` (one open report now exists), `open_exists` (one is already open for this person and
 * room, nothing filed), `capped` (the instance already filed `flagCapPerDay` filter reports today), `no_subject` (a guest: nobody to report),
 * `off` (moderation is off, the input is malformed or the store failed).
 */
export type SystemReportResult = 'filed' | 'open_exists' | 'capped' | 'no_subject' | 'off';

const ORIGIN_KEY = /^[a-z0-9_.:-]{1,48}$/;
const SYSTEM_REASONS: readonly string[] = ['spam', 'personal_info'];

export interface ReportServiceDeps {
  roster: RoomRoster;
  buffer: EvidenceBuffer;
  subjects: SubjectIndex;
  store: Store;
  clock: Clock;
  /** Read per call, so a kill switch works live. Defaults to always on. */
  enabled?: () => boolean;
  /** The reporting settings in force, read per call so an edit applies to the next report. Defaults to the built-in reporting defaults. */
  reporting?: () => ResolvedReporting;
  /**
   * Called once for each stored report, after the result is decided. Fenced: a synchronous throw or an async
   * rejection is logged and never reaches the reporter. It receives a copy of the report.
   * Carries subject ids: staff channels only, never send to a player.
   */
  onReport?: (report: StoredReport, counts: ReportCounts) => void;
  logger?: Logger;
  /**
   * The report limits, already validated (see `resolveLimits`): reports per reporter per 24 h, bad-faith
   * dismissals that suspend a reporter, and how long a dismissal weighs. Default: 10, 3 and 30 days.
   */
  limits?: Limits['reports'];
  /** The most reports a filter may file in one UTC day, read per call. Defaults to the filters' default (50). */
  flagCap?: () => number;
  /** Told once with the id of each report `fileSystem` filed, after it is stored (the facade announces `report.created`). Fenced. */
  onSystemReport?: (reportId: string) => void;
  /**
   * The person behind a raw identity, created when the kit has not seen them (what seating does), or null when it has neither a client key nor an account. Used only by `submitAfter`; without
   * it a report filed after the game can name a person only by `subject`.
   */
  resolveWho?: (who: RawWho) => SubjectId | null;
  /** The person behind a raw identity, FOUND and never created (or null). Used by the game form of `submitAfter`: the reporter must already be a person the kit knows. Without it a raw reporter is not a person. */
  lookupWho?: (who: RawWho) => SubjectId | null;
  /** The game the room is recording now (`cw.games.current`), or null. A live report cites it. Read per call, fenced. */
  currentGame?: (roomId: string) => string | null;
  /** How long a game record is kept after a report cites it, ms (`retention.citedGamesMs`). Read per call. Default 90 days. */
  citedGamesMs?: () => number;
  /**
   * Store the seat's open idle stretch so far before a live report's activity check reads the record (`cw.games`'s open waits are in memory). Fenced: a failure is logged and the check goes on without it.
   * Without it a live check reads only what is stored.
   */
  flushActivity?: (roomId: string, seat: string, gameId?: string) => number | null;
  /** Did the seat answer, while still under `games.idleMs`, the wait that began at `since` (this process only)? What tells "they answered" from "the wait was lost" when a pending check settles. */
  waitAnswered?: (gameId: string, seat: string, since: number) => boolean;
  /** The `games.idleMs`, `games.minCheckMs` and `games.settleMs` in force, read per call (the activity check). Defaults to the built-in 60 s, 5 minutes and 90 s. */
  activitySettings?: () => { idleMs: number; minCheckMs: number; settleMs: number };
}

const newId = (): string => randomId(16);

const errName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

const present = (id: SubjectId | null | undefined): id is SubjectId => typeof id === 'string' && id !== '';

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function';

const isUniqueViolation = (err: unknown): boolean => err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

const refuse = (refused: ReportRefusal, remaining?: number): ReportResult =>
  remaining === undefined ? { ok: false, refused } : { ok: false, refused, remaining };

/** Trimmed, cut to {@link REPORT_NOTE_MAX} without splitting a surrogate pair; null when nothing is left. */
function cleanNote(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let note = raw.trim();
  if (note.length > REPORT_NOTE_MAX) {
    note = note.slice(0, REPORT_NOTE_MAX);
    const last = note.charCodeAt(note.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) note = note.slice(0, -1);
  }
  return note === '' ? null : note;
}

const copyReport = (r: StoredReport): StoredReport => ({
  ...r,
  tags: { ...r.tags },
  excerpt: r.excerpt.map((l) => ({ ...l, audience: l.audience === null ? null : [...l.audience] })),
  people: [...r.people],
  // The settle's own fields stay in storage.
  ...(r.activityCheck === undefined || r.activityCheck === null ? {} : { activityCheck: publicActivityCheck(r.activityCheck) }),
});

/**
 * When a reporter's suspension ends, or null when they are not suspended. `marks` are the `actionedAt` times of the
 * reporter's bad-faith dismissals that are still inside the window (the rows `loadBadFaithMarks` returns for it).
 * Suspended means `suspendAfter` or more of them; the suspension lifts once enough of the oldest have aged out for the
 * count to fall below `suspendAfter`, that is one millisecond after the window has passed the first mark that must go
 * (a mark counts while `actionedAt >= now - suspendWindowMs`). The single place the rule lives: intake refuses with it
 * and the staff view reports it.
 */
export function reporterSuspendedUntil(
  marks: readonly number[],
  limits: Pick<Limits['reports'], 'suspendAfter' | 'suspendWindowMs'>,
): number | null {
  if (marks.length < limits.suspendAfter) return null;
  const sorted = [...marks].sort((a, b) => a - b);
  return sorted[sorted.length - limits.suspendAfter]! + limits.suspendWindowMs + 1;
}

export class ReportService {
  private readonly roster: RoomRoster;
  private readonly buffer: EvidenceBuffer;
  private readonly subjects: SubjectIndex;
  private readonly store: Store;
  private readonly clock: Clock;
  private readonly enabled: () => boolean;
  private readonly reporting: () => ResolvedReporting;
  private readonly onReport: ReportServiceDeps['onReport'];
  private readonly logger: Logger | undefined;
  private readonly limits: Limits['reports'];
  private readonly flagCap: () => number;
  private readonly onSystemReport: ReportServiceDeps['onSystemReport'];
  private readonly resolveWho: ReportServiceDeps['resolveWho'];
  private readonly lookupWho: ReportServiceDeps['lookupWho'];
  private readonly currentGame: ReportServiceDeps['currentGame'];
  private readonly citedGamesMs: () => number;
  private readonly flushActivity: ReportServiceDeps['flushActivity'];
  private readonly waitAnswered: ReportServiceDeps['waitAnswered'];
  private readonly activitySettings: NonNullable<ReportServiceDeps['activitySettings']>;

  constructor(deps: ReportServiceDeps) {
    this.flushActivity = deps.flushActivity;
    this.waitAnswered = deps.waitAnswered;
    this.activitySettings = deps.activitySettings ?? ((): { idleMs: number; minCheckMs: number; settleMs: number } => ({ idleMs: GAME_IDLE_MS_DEFAULT, minCheckMs: GAME_MIN_CHECK_MS_DEFAULT, settleMs: GAME_IDLE_MS_DEFAULT + 30_000 }));
    this.flagCap = deps.flagCap ?? (() => FILTER_LIMITS.flagCapDefault);
    this.onSystemReport = deps.onSystemReport;
    this.resolveWho = deps.resolveWho;
    this.lookupWho = deps.lookupWho;
    this.currentGame = deps.currentGame;
    this.citedGamesMs = deps.citedGamesMs ?? ((): number => CITED_GAMES_DEFAULT_MS);
    this.roster = deps.roster;
    this.buffer = deps.buffer;
    this.subjects = deps.subjects;
    this.store = deps.store;
    this.clock = deps.clock;
    this.enabled = deps.enabled ?? (() => true);
    this.reporting = deps.reporting ?? defaultReporting;
    this.onReport = deps.onReport;
    this.logger = deps.logger;
    this.limits = deps.limits ?? {
      perDay: REPORTS_PER_DAY,
      suspendAfter: SUSPEND_AFTER,
      suspendWindowMs: SUSPEND_WINDOW_MS,
    };
  }

  /**
   * File a report. Never rejects. Refusals, checked in this order:
   *
   * - `off`: moderation is disabled, the reporter's seat has no occupant or no subject (nothing to count or
   *   dedupe their reports by), or the store failed (logged by event and error class only).
   * - `reason_required`: the flow is `reason_required` and the report names no reason (see {@link ReportInput.reason}).
   * - `reason_unknown`: `reason` is not an enabled reason, in every flow. A refused reason uses up nothing: it never counts toward
   *   the daily allowance. The 0.1.1 `category` alias is not refused for this: an id that is not an enabled reason (or not text) is
   *   taken as `other`, as it was in 0.1.1. A blank `reason` falls back to `category`.
   * - `not_player`: the target seat has no occupant, or the occupant (or the line's author) has no subject.
   * - `self`: reporter and target are the same canonical subject.
   * - `suspended`: three or more of the reporter's reports were dismissed as bad faith within 30 days.
   * - `rate`: ten reports by the reporter in the last 24 h (`remaining` is 0).
   * - `duplicate`: the same reporter reported the same target in the same room already.
   *
   * The reporter, the target and the duplicate check all match by CANONICAL subject, so merged aliases are
   * one person. The target is the author of `lineId` when that line is still in the evidence buffer (the seat may
   * have changed hands since) and the reporter could have seen it (a line sent to a limited audience that left
   * the reporter's seat out is ignored), otherwise the seat's current occupant. The excerpt is the room's evidence
   * snapshot: each line stores `p`, its writer's index in the report's `people` list, and no identity.
   */
  async submit(input: ReportInput, extras?: ReportIntakeExtras): Promise<ReportResult> {
    try {
      return this.run(input, extras);
    } catch (err) {
      this.warn('reports.submit_failed', { error: errName(err) });
      return refuse('off');
    }
  }

  /**
   * Add the reporter's one follow-up to their report: a reason, a note, or both. Never rejects. Refusals, in this order:
   *
   * - `off`: moderation is disabled, the store cannot take a follow-up (it has no `addReportDetail`), or it failed (logged by
   *   event and error class only).
   * - `not_found`: no such report.
   * - `not_reporter`: `reporterSeat` is not the seat the report was filed from, or that seat, in the report's room, no longer
   *   holds the reporter (the same canonical person; a merged alias counts). The player must still be in the room.
   * - `too_late`: more than ten minutes after the report (`REPORT_DETAIL_WINDOW_MS`; exactly ten is still in time), or the
   *   report has been decided.
   * - `already_added`: the follow-up was already taken once.
   * - `reason_unknown`: the reason is not an enabled reason.
   *
   * A reason given replaces the report's reported reason (it is only a hint); a note replaces its note (trimmed and cut like a
   * report note). One left out (missing, null or blank) keeps what the report had. A follow-up that gives neither is `ok: true`
   * and changes nothing, and does not use up the one allowed. It never changes the target, the excerpt or the line, and
   * announces nothing.
   */
  async addDetail(reportId: string, reporterSeat: string, detail: ReportDetailInput): Promise<ReportDetailResult> {
    try {
      return this.runDetail(reportId, reporterSeat, detail);
    } catch (err) {
      this.warn('reports.detail_failed', { error: errName(err) });
      return { ok: false, refused: 'off' };
    }
  }

  /**
   * File the report of a chat filter's `flag`: a report with no reporter (`reporterSubject` is `filter:<report id>`, the seat and handle are empty,
   * no note), the room's evidence snapshot as its excerpt, status open, `origin: 'filter'` and the counter key. Nothing happens to the speaker until a
   * person decides it. Never rejects. Answers, in this order:
   *
   * - `off`: moderation is disabled, the input is malformed (an origin other than `filter`, a key outside `[a-z0-9_.:-]{1,48}`, no room, a reason
   *   other than `spam` or `personal_info`), or the store failed (logged by event and error class only).
   * - `no_subject`: `target` is empty (a guest).
   * - `capped`: the instance already filed `flagCapPerDay` filter reports since the start of this UTC day (counted from the store, so every process
   *   sharing it shares the count).
   * - `open_exists`: this person already has an OPEN filter report in this room (a partial unique index backs the check).
   * - `filed`.
   *
   * The report is announced like any other (`onReport`, then `onSystemReport`).
   */
  async fileSystem(input: SystemReportInput): Promise<SystemReportResult> {
    try {
      return this.runSystem(input);
    } catch (err) {
      if (isUniqueViolation(err)) return 'open_exists';
      this.warn('reports.system_failed', { error: errName(err) });
      return 'off';
    }
  }

  /**
   * Copy the room's evidence buffer as it is now into the store (`cw.evidence.snapshot`) and return the snapshot id: the same lines and people a live report would take, kept for
   * `retention.snapshotsMs`. Never throws. Null when moderation is off, the room id is not text, the store keeps no snapshots, the buffer is empty (nothing is stored), the store refused
   * the row or failed (logged by event and error class only).
   */
  snapshot(roomId: string): string | null {
    try {
      if (!this.enabled()) return null;
      if (typeof roomId !== 'string' || roomId === '') return null;
      const store = this.store;
      if (!hasSnapshotMethods(store)) return null;
      const { excerpt, people } = this.snapshotOf(roomId);
      if (excerpt.length === 0) return null;
      const id = newId();
      const row = { id, roomId, createdAt: this.clock.now(), excerpt, people, tags: this.roster.tags(roomId) };
      const written = store.transaction(() => store.insertEvidenceSnapshot?.(row));
      return written === true ? id : null;
    } catch (err) {
      this.warn('evidence.snapshot_failed', { error: errName(err) });
      return null;
    }
  }

  // --- internals -----------------------------------------------------------

  private runSystem(input: SystemReportInput): SystemReportResult {
    if (!this.enabled()) return 'off';
    if (typeof input !== 'object' || input === null) return 'off';
    if (input.origin !== 'filter' || typeof input.originKey !== 'string' || !ORIGIN_KEY.test(input.originKey)) return 'off';
    if (typeof input.roomId !== 'string' || input.roomId === '') return 'off';
    if (typeof input.reportedReason !== 'string' || !SYSTEM_REASONS.includes(input.reportedReason)) return 'off';
    if (!present(input.target)) return 'no_subject';
    const person = this.subjects.canonical(input.target);
    const now = this.clock.now();
    const { roomId } = input;

    const { excerpt, people } = this.snapshotOf(roomId);
    const tags = this.roster.tags(roomId);
    const line = typeof input.lineId === 'string' ? this.buffer.get(roomId, input.lineId) : undefined;
    // The seat and handle the person last spoke from in this room, when the buffer still shows one: for the staff view, never for a player.
    let seen: { seatId: string; handle: string } | undefined = line === undefined ? undefined : { seatId: line.seatId, handle: line.handle };
    if (seen === undefined) {
      for (const l of this.buffer.snapshot(roomId)) {
        if (present(l.subject) && this.subjects.canonical(l.subject) === person) seen = { seatId: l.seatId, handle: l.handle };
      }
    }
    const id = newId();
    const row: StoredReport = {
      id,
      createdAt: now,
      roomId,
      tags,
      reporterSubject: `filter:${id}`,
      reporterSeat: '',
      reporterHandle: '',
      targetSubject: person,
      targetSeat: seen?.seatId ?? '',
      targetHandle: seen?.handle ?? '',
      category: legacyCategoryOf(input.reportedReason),
      reportedReason: input.reportedReason,
      note: null,
      lineId: line === undefined ? null : line.lineId,
      excerpt,
      people,
      status: 'open',
      origin: 'filter',
      originKey: input.originKey,
      urgent: input.urgent === true,
      evidenceRef: null,
      scope: scopeOfTags(tags),
    };
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
    const cap = this.flagCap();
    const outcome = this.store.transaction((): SystemReportResult => {
      if (this.store.countOriginReports('filter', dayStart) >= cap) return 'capped';
      return this.store.insertReport(row) ? 'filed' : 'open_exists';
    });
    if (outcome !== 'filed') return outcome;
    this.notify(row, person, now);
    this.systemFiled(id);
    return 'filed';
  }

  /** The room's evidence snapshot as a report excerpt, and the distinct canonical people who wrote in it (first seen first). The one builder a report and a stored snapshot share. */
  snapshotOf(roomId: string): { excerpt: ReportExcerptLine[]; people: SubjectId[] } {
    const people: SubjectId[] = [];
    const index = new Map<SubjectId, number>();
    const excerpt: ReportExcerptLine[] = this.buffer.snapshot(roomId).map((l) => {
      let p: number | null = null;
      if (present(l.subject)) {
        const person = this.subjects.canonical(l.subject);
        const seen = index.get(person);
        if (seen === undefined) {
          p = people.length;
          index.set(person, p);
          people.push(person);
        } else {
          p = seen;
        }
      }
      return { lineId: l.lineId, ts: l.ts, seatId: l.seatId, handle: l.handle, raw: l.raw, delivered: l.delivered, blocked: l.blocked, audience: l.audience, p, ...(l.retracted === true ? { retracted: true as const } : {}) };
    });
    return { excerpt, people };
  }

  /** Tell the facade a system report is stored. Fenced: nothing here can change the answer. */
  private systemFiled(reportId: string): void {
    const hook = this.onSystemReport;
    if (hook === undefined) return;
    try {
      const told: unknown = hook(reportId);
      if (isThenable(told)) {
        told.then(undefined, (err: unknown) => {
          this.warn('reports.on_report_failed', { error: errName(err) });
        });
      }
    } catch (err) {
      this.warn('reports.on_report_failed', { error: errName(err) });
    }
  }

  /**
   * The reason a report names: `{ id }` (an enabled one; null for none), or why it cannot be taken. A blank reason is none; the
   * `category` alias is read when there is no `reason`. A match is exact, after trimming; an old `disruption` finds `griefing`.
   */
  private readReason(input: { reason?: unknown; category?: unknown }): { id: string | null } | 'required' | 'unknown' {
    const reporting = this.reporting();
    const none = reporting.flow === 'reason_required' ? 'required' : { id: null };
    const blank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    if (!blank(input.reason)) {
      // The new field is strict: anything that is not an enabled reason is refused.
      if (typeof input.reason !== 'string') return 'unknown';
      const found = findReason(reporting.reasons, input.reason.trim());
      return found !== undefined && found.enabled ? { id: found.id } : 'unknown';
    }
    if (blank(input.category)) return none;
    // The 0.1.1 alias keeps its 0.1.1 behaviour: an id that is not an enabled reason (or not text at all) is taken as `other`.
    const found = typeof input.category === 'string' ? findReason(reporting.reasons, input.category.trim()) : undefined;
    return found !== undefined && found.enabled ? { id: found.id } : { id: OTHER_REASON_ID };
  }

  private runDetail(reportId: string, reporterSeat: string, detail: ReportDetailInput | null | undefined): ReportDetailResult {
    if (!this.enabled()) return { ok: false, refused: 'off' };
    const store = this.store;
    if (typeof store.addReportDetail !== 'function') return { ok: false, refused: 'off' };
    const report = typeof reportId === 'string' && reportId !== '' ? store.loadReport(reportId) : null;
    if (report === null) return { ok: false, refused: 'not_found' };

    // The reporter, in the room and the seat the report was filed from. Looked up in the report's own room.
    const occ = typeof reporterSeat === 'string' && reporterSeat === report.reporterSeat ? this.roster.occupant(report.roomId, reporterSeat) : null;
    if (occ === null || !present(occ.subject) || this.subjects.canonical(occ.subject) !== this.subjects.canonical(report.reporterSubject)) {
      return { ok: false, refused: 'not_reporter' };
    }
    const now = this.clock.now();
    if (report.status !== 'open' || now - report.createdAt > REPORT_DETAIL_WINDOW_MS) return { ok: false, refused: 'too_late' };
    if ((report.detailAt ?? null) !== null) return { ok: false, refused: 'already_added' };

    const d: ReportDetailInput = typeof detail === 'object' && detail !== null ? detail : {};
    const picked = this.readReason({ reason: d.reason });
    if (picked === 'unknown') return { ok: false, refused: 'reason_unknown' };
    // In the `reason_required` flow a follow-up with no reason is not a refusal: the report has its reason already.
    const reason = picked === 'required' || picked.id === null ? null : picked.id;
    const note = cleanNote(d.note);
    if (reason === null && note === null) return { ok: true };

    const finalReason = reason ?? report.reportedReason ?? null;
    const written = store.transaction(() =>
      store.addReportDetail?.(report.id, {
        reportedReason: finalReason,
        category: legacyCategoryOf(finalReason),
        note: note ?? report.note,
        at: now,
      }),
    );
    return written === true ? { ok: true } : { ok: false, refused: 'already_added' };
  }

  private run(input: ReportInput, extras?: ReportIntakeExtras): ReportResult {
    if (!this.enabled()) return refuse('off');

    const { roomId } = input;
    const reporterOcc = this.roster.occupant(roomId, input.reporterSeat);
    if (reporterOcc === null || !present(reporterOcc.subject)) return refuse('off');
    const reporter = this.subjects.canonical(reporterOcc.subject);

    const given = this.readReason(input);
    if (given === 'required') return refuse('reason_required');
    if (given === 'unknown') return refuse('reason_unknown');
    // The entity is checked before anything is read, spent or stored: a malformed one is the game's bug, and the report is not taken.
    const entity = readEntity(input.entity);
    if (entity === 'invalid') return refuse('entity_invalid');

    let line = typeof input.lineId === 'string' ? this.buffer.get(roomId, input.lineId) : undefined;
    // A reporter cannot cite a line they never saw: one sent to a limited audience that left their seat out is
    // ignored, and the target falls back to the targetSeat occupant.
    if (line !== undefined && line.audience !== null && !line.audience.includes(input.reporterSeat)) line = undefined;
    let target: { subject: SubjectId | null; seat: string; handle: string };
    if (line !== undefined) {
      target = { subject: line.subject, seat: line.seatId, handle: line.handle };
    } else {
      const occ = this.roster.occupant(roomId, input.targetSeat);
      if (occ === null) return refuse('not_player');
      target = { subject: occ.subject, seat: input.targetSeat, handle: occ.handle };
    }
    if (!present(target.subject)) return refuse('not_player');
    const targetPerson = this.subjects.canonical(target.subject);
    if (targetPerson === reporter) return refuse('self');

    const gameId = this.liveGame(roomId);
    return this.intake({
      roomId,
      reporter,
      targetPerson,
      reasonId: given.id,
      note: input.note,
      evidenceRef: extras?.evidenceRef ?? input.evidenceRef,
      urgentExtra: extras?.urgent === true,
      entity,
      reporterSeat: input.reporterSeat,
      reporterHandle: reporterOcc.handle,
      targetSeat: target.seat,
      targetHandle: target.handle,
      lineId: line === undefined ? null : line.lineId,
      filedAfter: null,
      gameId,
      evidence: () => ({ ...this.snapshotOf(roomId), tags: this.roster.tags(roomId) }),
      activity: this.wantsActivity(given.id) ? () => this.liveActivity(roomId, target.seat, targetPerson, gameId) : undefined,
    });
  }

  /** Does the reason ask for the activity check? */
  private wantsActivity(reasonId: string | null): boolean {
    return checkOfReason(this.reporting().reasons, reasonId) === 'activity';
  }

  /**
   * The activity check of a live report, made when it is filed: the target's open idle stretch is stored first (so "idle right now for 3 minutes" counts), then the record the report cites is read and
   * the check computed up to now. A report with no game is `unclear` / `no_game`. Null (no check is stored) when the record cannot be read: a store failure never refuses a report.
   *
   * A check that could still change is not made final: when the target has an open wait the kit is measuring (of any length) or an open disconnect at the filing, or the record's activity is measured
   * by the game's engine (which may report a stretch late), and the check does not support the report already, it is stored `pending` with `settleAt` (see {@link ReportService.settleActivity}). A check that
   * supports can only keep supporting, so it is final at once. A store that cannot settle never gets a pending check.
   */
  private liveActivity(roomId: string, seat: string, target: SubjectId, gameId: string | null): ActivityCheck | null {
    const now = this.clock.now();
    if (gameId === null) return computeActivityCheck(null, target, now, this.activitySettings(), (s) => this.subjects.canonical(s));
    return this.unsettledActivity(roomId, [seat], target, gameId, now, now);
  }

  /**
   * The check of a report whose record may still change (a live report, or the game form on a game that is running or an engine game that only just ended): the open waits of the target's `seats` are
   * stored first, then the check is made up to `to` (the filing, or the room time of the report) with an open disconnect followed to `awayUntil`, and stored `pending` when it could still change (see
   * {@link ReportService.liveActivity}). `settleAt` is always `settleMs` after now.
   */
  private unsettledActivity(roomId: string, seats: readonly string[], target: SubjectId, gameId: string, to: number, awayUntil: number): ActivityCheck | null {
    const now = this.clock.now();
    const settings = this.activitySettings();
    const canonical = (s: SubjectId): SubjectId => this.subjects.canonical(s);
    try {
      let waitFrom: number | null = null;
      for (const seat of seats) {
        try {
          const open = this.flushActivity?.(roomId, seat, gameId) ?? null;
          if (open !== null && (waitFrom === null || open < waitFrom)) waitFrom = open;
        } catch (err) {
          this.warn('reports.activity_failed', { error: errName(err) });
        }
      }
      const game = this.store.loadGame?.(gameId) ?? null;
      const { check, openAway } = analyseActivity(game, target, to, settings, canonical, awayUntil);
      if (game === null || check.verdict === 'supports' || check.why === 'no_game') return check;
      if (!(waitFrom !== null || openAway || game.activity === 'engine')) return check;
      // It could still change. A store that cannot settle it cannot be trusted to clear anyone on what is known now: unclear, never contradicts.
      if (typeof this.store.settleActivityCheck !== 'function') return { ...check, verdict: 'unclear', why: 'not_tracked' };
      const base = { ...check, verdict: 'pending' as const, why: 'checking' as const, settleAt: now + settings.settleMs };
      if (waitFrom !== null) return { ...base, pendingFor: 'wait', waitFrom };
      return { ...base, pendingFor: openAway ? 'away' : 'engine' };
    } catch (err) {
      this.warn('reports.activity_failed', { error: errName(err) });
      return null;
    }
  }

  /**
   * Settle a report's pending activity check once it is due (`settleAt` has passed): the check is made again with the SAME window (up to the filing) from the record as it is now, so what the game's engine
   * reported since counts, the target's open wait the kit is measuring is stored first (only when it reached `games.idleMs`) and a disconnect that began by the filing is followed up to `settleAt`. The result
   * is final, written once (a store that has the method refuses to overwrite a settled check) and returned; null when the check is not pending, not due yet, or the settle failed (it stays pending and is
   * tried on the next read). A record that is gone, or a store without `settleActivityCheck`, settles to `unclear` / `no_game`. Never throws.
   */
  settleActivity(r: { id: string; roomId: string; targetSubject: SubjectId; gameId?: string | null; activityCheck?: ActivityCheck | null }): ActivityCheck | null {
    try {
      const c = r.activityCheck;
      if (c === undefined || c === null || c.verdict !== 'pending') return null;
      const to = c.window.to;
      const settleAt = typeof c.settleAt === 'number' ? c.settleAt : to;
      if (this.clock.now() < settleAt) return null;
      const store = this.store;
      const settings = this.activitySettings();
      const canonical = (s: SubjectId): SubjectId => this.subjects.canonical(s);
      if (typeof store.settleActivityCheck !== 'function') return computeActivityCheck(null, null, to, settings, canonical);
      let result: ActivityCheck;
      try {
        let game = r.gameId === undefined || r.gameId === null ? null : (store.loadGame?.(r.gameId) ?? null);
        if (game === null) result = computeActivityCheck(null, null, to, settings, canonical);
        else {
          const person = canonical(r.targetSubject);
          const seats: string[] = [];
          let stillOpen = false;
          for (const seat of game.seats) {
            if (seat.bot || seat.subject === null || canonical(seat.subject) !== person) continue;
            seats.push(seat.seatId);
            try {
              // Only the wait that was filed keeps the check open: a NEW wait on the seat (the room came back after a close or a restart) began after the filing and says nothing of it.
              if (this.flushActivity?.(r.roomId, seat.seatId, game.id) === c.waitFrom && typeof c.waitFrom === 'number') stillOpen = true;
            } catch (err) {
              this.warn('reports.activity_failed', { error: errName(err) });
            }
          }
          game = store.loadGame?.(game.id) ?? game;
          result = analyseActivity(game, person, to, settings, canonical, settleAt).check;
          // The check waited for a wait the kit was measuring. If that wait is no longer open, was not stored and was not answered in this process (the room closed, a restart), nobody knows how long it
          // lasted: a lost wait never clears the target.
          if (c.pendingFor === 'wait' && result.verdict === 'contradicts' && typeof c.waitFrom === 'number' && !stillOpen) {
            const from = c.waitFrom;
            const stored = game.events.some((e) => e.kind === 'idle' && e.at === from && seats.includes(e.seat));
            const answered = seats.some((s) => this.waitAnswered?.(game!.id, s, from) === true);
            if (!stored && !answered) result = { ...result, verdict: 'unclear', why: 'not_tracked' };
          }
        }
        if (store.settleActivityCheck(r.id, result)) return result;
      } catch (err) {
        this.warn('reports.activity_failed', { error: errName(err) });
        return null;
      }
      // Somebody settled it first: theirs stands.
      const now = store.loadReport(r.id)?.activityCheck;
      return now !== undefined && now !== null && now.verdict !== 'pending' ? now : null;
    } catch (err) {
      this.warn('reports.activity_failed', { error: errName(err) });
      return null;
    }
  }

  /** Settle the reports whose pending check came due (the retention pass): the ones filed in the last 7 days, at most `limit`. A check older than that is still settled by the read that finds it. Returns how many. */
  settleDue(limit = 50): number {
    try {
      const store = this.store;
      if (typeof store.listPendingActivityChecks !== 'function' || typeof store.settleActivityCheck !== 'function') return 0;
      const now = this.clock.now();
      let n = 0;
      for (const r of store.listPendingActivityChecks(now - WEEK_MS, now, limit)) if (this.settleActivity(r) !== null) n += 1;
      return n;
    } catch (err) {
      this.warn('reports.activity_failed', { error: errName(err) });
      return 0;
    }
  }

  /**
   * The activity check of a report filed from a game record: up to the room time. A finished record is complete: it is read whole (a disconnect open at the room time is followed to the end of the game)
   * and the check is final. A record that is still running, or an engine-measured one that ended less than `settleMs` ago (its engine may still be reporting the last stretch), takes the live path: the
   * target's open waits are stored, and a check that could still change is `pending` and settles like a live one. Null (no check is stored) when it cannot be computed.
   */
  private gameActivity(game: GameRow, target: SubjectId, roomAt: number): ActivityCheck | null {
    try {
      const settings = this.activitySettings();
      const canonical = (s: SubjectId): SubjectId => this.subjects.canonical(s);
      const { endedAt } = game;
      if (endedAt === null || (game.activity === 'engine' && this.clock.now() - endedAt < settings.settleMs)) {
        const seats = game.seats.filter((s) => !s.bot && s.subject !== null && canonical(s.subject) === target).map((s) => s.seatId);
        return this.unsettledActivity(game.roomId, seats, target, game.id, roomAt, endedAt ?? roomAt);
      }
      return analyseActivity(game, target, roomAt, settings, canonical, endedAt).check;
    } catch (err) {
      this.warn('reports.activity_failed', { error: errName(err) });
      return null;
    }
  }

  /**
   * File a report after the room is gone (`cw.reports.submitAfter`): the game's server vouches that both people were there, so the kit reads no seating; it resolves each side from a raw
   * identity or a kept subject id ({@link AfterWho}). Never rejects. Refusals, in this order:
   *
   * - `off`: moderation is disabled, the input is malformed (not an object, no room id, a room time that is not a finite number, a side that is not an object, a handle that is not text), or the
   *   store failed (logged by event and error class only).
   * - `reason_required` and `reason_unknown`: as for `submit`.
   * - `too_late`: `roomAt` is older than `reporting.afterWindowMs` (7 days by default; exactly that old is still in time) or more than one minute in the future. Checked before anyone is looked up, so a stale report creates no person.
   * - `not_player`: either side is not a person (see {@link AfterWho}). Nothing is spent.
   * - `self`, `suspended`, `rate`, `duplicate`: as for `submit` (the same budget, the same per reporter, target and room check, live reports and these counted together).
   *
   * The excerpt is the stored snapshot named by `snapshotId` when it is a snapshot of this `roomId`; else the room's live buffer if it still has one; else none. The report carries `filedAfter`
   * (`roomAt`) and the snapshot's room tags (so its staff scope), has no seat, and has no follow-up window (`detailUntil` is absent). It is announced and handed to `onReport` like any report.
   *
   * With `lines` the excerpt is what the game stored, for a chat it keeps itself: no snapshot, no buffer, no `filedAfter`, and a longer time limit ({@link AfterReportInput.lines}).
   *
   * A second form, told apart by a `gameId`, reads the people, the room, the time and the chat from a game record ({@link AfterGameReportInput}).
   */
  async submitAfter(input: AfterReportInput | AfterGameReportInput): Promise<ReportResult> {
    try {
      return this.runAfter(input);
    } catch (err) {
      this.warn('reports.submit_failed', { error: errName(err) });
      return refuse('off');
    }
  }

  private runAfter(raw: AfterReportInput | AfterGameReportInput): ReportResult {
    if (!this.enabled()) return refuse('off');
    if (typeof raw !== 'object' || raw === null) return refuse('off');
    // The game form is told apart by the presence of a `gameId`; a `gameId` that is not a game id is a malformed one (off), never the 0.3.0 form.
    if ((raw as { gameId?: unknown }).gameId !== undefined) return this.runAfterGame(raw as AfterGameReportInput);
    const input = raw as AfterReportInput;
    const { roomId, roomAt } = input;
    if (typeof roomId !== 'string' || roomId === '' || typeof roomAt !== 'number' || !Number.isFinite(roomAt)) return refuse('off');
    const sides = [input.reporter, input.target];
    if (!sides.every((w) => typeof w === 'object' && w !== null && !Array.isArray(w) && typeof (w as { handle?: unknown }).handle === 'string')) return refuse('off');
    const lines = this.readLines(input);
    if (lines === 'invalid' || !tagsAreValid(input.tags)) return refuse('off');

    const given = this.readReason(input);
    if (given === 'required') return refuse('reason_required');
    if (given === 'unknown') return refuse('reason_unknown');

    const now = this.clock.now();
    if (roomAt < now - (lines === null ? this.reporting().afterWindowMs : AFTER_LINES_WINDOW_MS) || roomAt > now + AFTER_SKEW_MS) return refuse('too_late');

    const reporter = this.personOf(input.reporter);
    if (reporter === null) return refuse('not_player');
    const targetPerson = this.personOf(input.target);
    if (targetPerson === null) return refuse('not_player');
    if (targetPerson === reporter) return refuse('self');

    return this.intake({
      roomId,
      reporter,
      targetPerson,
      reasonId: given.id,
      note: input.note,
      evidenceRef: input.evidenceRef,
      urgentExtra: false,
      entity: null,
      reporterSeat: '',
      reporterHandle: input.reporter.handle,
      targetSeat: '',
      targetHandle: input.target.handle,
      lineId: lines === null || input.lineIndex === undefined ? null : lineIdAt(input.lineIndex),
      filedAfter: lines === null ? roomAt : null,
      evidence: () => {
        const found = lines === null ? this.afterEvidence(roomId, input.snapshotId) : { ...givenExcerpt(lines, input, reporter, targetPerson), tags: this.roster.tags(roomId) };
        return input.tags === undefined ? found : { ...found, tags: { ...input.tags } };
      },
      // No game record to read: a check reason says so (unclear, no game) rather than saying nothing.
      activity: this.wantsActivity(given.id) ? () => computeActivityCheck(null, targetPerson, roomAt, this.activitySettings(), (s) => this.subjects.canonical(s)) : undefined,
      withDetailWindow: false,
    });
  }

  /** The game's own lines, copied and checked; null for none given, `'invalid'` for anything malformed. */
  private readLines(input: AfterReportInput): AfterReportLine[] | null | 'invalid' {
    const given: unknown = input.lines;
    if (given === undefined) return null;
    if (!Array.isArray(given) || given.length === 0 || given.length > AFTER_LINES_MAX) return 'invalid';
    const latest = this.clock.now() + AFTER_SKEW_MS;
    const out: AfterReportLine[] = [];
    for (const raw of given as unknown[]) {
      if (typeof raw !== 'object' || raw === null) return 'invalid';
      const { by, text, at } = raw as { by?: unknown; text?: unknown; at?: unknown };
      if ((by !== 'reporter' && by !== 'target') || typeof text !== 'string' || text === '') return 'invalid';
      if (typeof at !== 'number' || !Number.isFinite(at) || at > latest) return 'invalid';
      out.push({ by, text, at });
    }
    const pick: unknown = input.lineIndex;
    if (pick !== undefined && (!Number.isInteger(pick) || out[pick as number]?.by !== 'target')) return 'invalid';
    return out;
  }

  /**
   * The game form of `submitAfter`. The refusal order is the 0.3.0 one with the record in front: an unknown game (off), the reason, the time (against the room time the record gives), then the people.
   * The reporter is only FOUND (never created): they must already be a person of the game, so a stale or unknown report creates nobody.
   */
  private runAfterGame(input: AfterGameReportInput): ReportResult {
    const store = this.store;
    const { gameId, targetSeat } = input;
    if (!isGameId(gameId) || typeof store.loadGame !== 'function' || typeof store.citeGame !== 'function') return refuse('off');
    if (typeof targetSeat !== 'string') return refuse('off');
    const who: unknown = input.reporter;
    if (typeof who !== 'object' || who === null || Array.isArray(who)) return refuse('off');
    const game = store.loadGame(gameId);
    if (game === null) return refuse('off');

    const given = this.readReason(input);
    if (given === 'required') return refuse('reason_required');
    if (given === 'unknown') return refuse('reason_unknown');

    const canonical = (s: SubjectId): SubjectId => this.subjects.canonical(s);
    const reporter = this.findPerson(who as AfterGameWho);
    const seen = reporterInGame(game, reporter, canonical);
    const roomAt = seen.roomAt;
    const now = this.clock.now();
    if (roomAt < now - this.reporting().afterWindowMs || roomAt > now + AFTER_SKEW_MS) return refuse('too_late');

    if (reporter === null || !seen.seated) return refuse('not_player');
    const target = targetInGame(game, targetSeat, roomAt, canonical);
    if (target === null) return refuse('not_player');
    if (target.subject === reporter) return refuse('self');

    return this.intake({
      roomId: game.roomId,
      reporter,
      targetPerson: target.subject,
      reasonId: given.id,
      note: input.note,
      evidenceRef: input.evidenceRef,
      urgentExtra: false,
      entity: null,
      reporterSeat: '',
      reporterHandle: seen.handle,
      targetSeat: '',
      targetHandle: target.handle,
      lineId: null,
      filedAfter: roomAt,
      gameId: game.id,
      evidence: () => this.gameEvidence(game, roomAt),
      activity: this.wantsActivity(given.id) ? () => this.gameActivity(game, target.subject, roomAt) : undefined,
      withDetailWindow: false,
    });
  }

  /** The canonical person behind the reporter of the game form, FOUND and never created, or null when it is not a person the kit knows. */
  private findPerson(who: AfterGameWho): SubjectId | null {
    if (Object.hasOwn(who, 'subject')) {
      const subject = (who as { subject?: unknown }).subject;
      return typeof subject === 'string' && present(subject) && this.subjects.knows(subject) ? this.subjects.canonical(subject) : null;
    }
    const found = this.lookupWho?.(who as RawWho) ?? null;
    return present(found) ? this.subjects.canonical(found) : null;
  }

  /**
   * What a report filed from a game record keeps of the room: the record's chat snapshot nearest at or before the room time (when it names a stored snapshot of this room), else what a 0.3.0 report after the game
   * falls back to, the live buffer, but only while it is this game's chat: the room's current game, or the room's latest game when it has ended and none started since. After another game has started in the room the
   * buffer is not this game's chat: no excerpt. The tags are the record's (stamped
   * when the game started, so its staff scope is the game's and not whatever the room holds now), else the snapshot's, else the room's.
   */
  private gameEvidence(game: GameRow, roomAt: number): { excerpt: ReportExcerptLine[]; people: SubjectId[]; tags: Record<string, string> } {
    const kept = (t: Record<string, string>): boolean => Object.keys(t).length > 0;
    const id = snapshotAt(game, roomAt);
    if (id !== null && hasSnapshotMethods(this.store)) {
      try {
        const snap = this.store.loadEvidenceSnapshot?.(id) ?? null;
        if (snap !== null && snap.roomId === game.roomId) return { excerpt: snap.excerpt, people: snap.people, tags: kept(game.tags) ? game.tags : kept(snap.tags) ? snap.tags : this.roster.tags(game.roomId) };
      } catch (err) {
        this.warn('reports.snapshot_load_failed', { error: errName(err) });
      }
    }
    const tags = kept(game.tags) ? game.tags : this.roster.tags(game.roomId);
    return this.isLatestGame(game) ? { ...this.snapshotOf(game.roomId), tags } : { excerpt: [], people: [], tags };
  }

  /**
   * Is this game the room's latest, so the room's live chat is its chat (and a little after)? True while it is the room's current game, or when the room has no current game and it is the newest game
   * recorded for the room (it ended and nothing started since). False once another game has started in the room, or when the store cannot say.
   */
  private isLatestGame(game: GameRow): boolean {
    const current = this.currentGameOf(game.roomId);
    if (current !== null) return current === game.id;
    try {
      return this.store.listGames?.({ roomId: game.roomId, limit: 1 })[0]?.id === game.id;
    } catch (err) {
      this.warn('reports.game_failed', { error: errName(err) });
      return false;
    }
  }

  /** The game the room is recording now, or null (also when the lookup fails or the service was given none). */
  private currentGameOf(roomId: string): string | null {
    try {
      return this.currentGame?.(roomId) ?? null;
    } catch (err) {
      this.warn('reports.game_failed', { error: errName(err) });
      return null;
    }
  }

  /** The game a live report cites: the room's current game when the store still has its record (and can keep a citation), else null. Fenced: a failure is logged by class and the report simply carries no game. */
  private liveGame(roomId: string): string | null {
    try {
      const id = this.currentGame?.(roomId) ?? null;
      if (id === null) return null;
      const store = this.store;
      if (typeof store.loadGame !== 'function' || typeof store.citeGame !== 'function') return null;
      return store.loadGame(id) === null ? null : id;
    } catch (err) {
      this.warn('reports.game_failed', { error: errName(err) });
      return null;
    }
  }

  /** The canonical person behind one side of a report filed after the game, or null when it is not a person (see {@link AfterWho}). */
  private personOf(who: AfterWho): SubjectId | null {
    if (Object.hasOwn(who, 'subject')) {
      const subject = (who as { subject?: unknown }).subject;
      return typeof subject === 'string' && present(subject) && this.subjects.knows(subject) ? this.subjects.canonical(subject) : null;
    }
    const resolved = this.resolveWho?.(who as RawWho) ?? null;
    return present(resolved) ? this.subjects.canonical(resolved) : null;
  }

  /**
   * What a report filed after the game keeps of the room: the stored snapshot when `snapshotId` names one of this room (its excerpt, people and tags), else the live buffer and the roster's tags
   * (empty once the room is closed). A snapshot of another room, an unknown id, or a store that cannot read it falls through to the live buffer; an unreadable one is logged by class.
   */
  private afterEvidence(roomId: string, snapshotId: unknown): { excerpt: ReportExcerptLine[]; people: SubjectId[]; tags: Record<string, string> } {
    if (typeof snapshotId === 'string' && snapshotId !== '' && hasSnapshotMethods(this.store)) {
      try {
        const snap = this.store.loadEvidenceSnapshot?.(snapshotId) ?? null;
        if (snap !== null && snap.roomId === roomId) return { excerpt: snap.excerpt, people: snap.people, tags: snap.tags };
      } catch (err) {
        this.warn('reports.snapshot_load_failed', { error: errName(err) });
      }
    }
    return { ...this.snapshotOf(roomId), tags: this.roster.tags(roomId) };
  }

  /**
   * The part of intake every report shares, after identity and the reason are settled: the limits (suspended, rate, duplicate), the row, the one insert, the announcement and the answer. `evidence`
   * is read only once the limits pass, so a refused report reads nothing.
   */
  private intake(a: {
    roomId: string;
    reporter: SubjectId;
    targetPerson: SubjectId;
    reasonId: string | null;
    note: unknown;
    evidenceRef: unknown;
    urgentExtra: boolean;
    entity: ReportEntity | null;
    reporterSeat: string;
    reporterHandle: string;
    targetSeat: string;
    targetHandle: string;
    lineId: string | null;
    filedAfter: number | null;
    /** The game record the report cites, already read from the store (live: the room's current game; after the game: the record named). It is kept longer in the same transaction as the insert. */
    gameId?: string | null;
    evidence: () => { excerpt: ReportExcerptLine[]; people: SubjectId[]; tags: Record<string, string> };
    /** The activity check of the report, for a reason that asks for it (read only once the limits pass, like `evidence`). Absent for a reason with none; null: it could not be made. */
    activity?: () => ActivityCheck | null;
    /** Default true: the reporter may add one follow-up from their seat. A report filed after the game has no seat. */
    withDetailWindow?: boolean;
  }): ReportResult {
    const now = this.clock.now();
    let row: StoredReport;
    let remaining: number;
    try {
      const limits = this.checkLimits(a.reporter, a.targetPerson, a.roomId, now);
      if ('refusal' in limits) return limits.refusal;
      remaining = Math.max(0, this.limits.perDay - limits.used - 1);

      const { excerpt, people, tags } = a.evidence();
      const activityCheck = a.activity === undefined ? null : a.activity();

      row = {
        id: newId(),
        createdAt: now,
        roomId: a.roomId,
        tags: { ...tags },
        reporterSubject: a.reporter,
        reporterSeat: a.reporterSeat,
        reporterHandle: a.reporterHandle,
        targetSubject: a.targetPerson,
        targetSeat: a.targetSeat,
        targetHandle: a.targetHandle,
        category: legacyCategoryOf(a.reasonId),
        reportedReason: a.reasonId,
        note: cleanNote(a.note),
        lineId: a.lineId,
        excerpt,
        people,
        status: 'open',
        // A snapshot: the reason's flag as it is now, or the kit's own caller said so. Never from the player's input.
        urgent: (a.reasonId !== null && findReason(this.reporting().reasons, a.reasonId)?.urgent === true) || a.urgentExtra,
        evidenceRef: this.cleanEvidenceRef(a.evidenceRef),
        scope: scopeOfTags(tags),
        entity: a.entity,
        ...(a.filedAfter === null ? {} : { filedAfter: a.filedAfter }),
        ...(a.gameId === undefined || a.gameId === null ? {} : { gameId: a.gameId }),
        ...(activityCheck === null ? {} : { activityCheck }),
      };
      const toStore = row;
      // The citation (the game record is kept `retention.citedGamesMs` from now) is made in the same transaction as the report: both happen or neither.
      const written = this.store.transaction(() => {
        const inserted = this.store.insertReport(toStore);
        if (inserted && toStore.gameId !== undefined && toStore.gameId !== null) this.store.citeGame?.(toStore.gameId, now + this.citedGamesMs());
        return inserted;
      });
      // The UNIQUE index is the backstop for a repeat the pair check missed.
      if (!written) return refuse('duplicate');
    } catch (err) {
      if (isUniqueViolation(err)) return refuse('duplicate');
      this.warn('reports.store_failed', { error: errName(err) });
      return refuse('off');
    }

    this.notify(row, a.targetPerson, now);
    return a.withDetailWindow === false
      ? { ok: true, reportId: row.id, remaining }
      : { ok: true, reportId: row.id, remaining, detailUntil: row.createdAt + REPORT_DETAIL_WINDOW_MS };
  }

  /**
   * Suspended, rate, duplicate, in that order: the refusal, or how many reports the reporter filed in the last
   * 24 h when the report may go ahead. Throws on a store failure.
   */
  private checkLimits(
    reporter: SubjectId,
    target: SubjectId,
    roomId: string,
    now: number,
  ): { refusal: ReportResult } | { used: number } {
    const marks = this.store.loadBadFaithMarks(now - this.limits.suspendWindowMs);
    const bad: number[] = [];
    for (const m of marks) if (this.subjects.canonical(m.reporter) === reporter) bad.push(m.actionedAt);
    if (reporterSuspendedUntil(bad, this.limits) !== null) return { refusal: refuse('suspended') };

    const used = this.reportsByInLastDay(reporter, now);
    if (used >= this.limits.perDay) return { refusal: refuse('rate', 0) };

    for (const pair of this.store.loadRoomReportPairs(roomId)) {
      if (this.subjects.canonical(pair.reporter) === reporter && this.subjects.canonical(pair.target) === target) {
        return { refusal: refuse('duplicate') };
      }
    }
    return { used };
  }

  /** Reports this person filed after `now - 24 h` (a report exactly 24 h old no longer counts). */
  private reportsByInLastDay(reporter: SubjectId, now: number): number {
    let n = 0;
    for (const a of this.store.loadReportActivity(now - DAY_MS)) {
      if (a.createdAt > now - DAY_MS && this.subjects.canonical(a.reporter) === reporter) n++;
    }
    return n;
  }

  /** Counts about the reported person, then the hook. Fenced: nothing here can affect the result. */
  private notify(row: StoredReport, targetPerson: SubjectId, now: number): void {
    const hook = this.onReport;
    if (hook === undefined) return;
    let counts: ReportCounts;
    try {
      const since = now - WEEK_MS;
      let reports7d = 0;
      const rooms = new Set<string>();
      for (const a of this.store.loadReportActivity(since)) {
        if (a.createdAt < since || this.subjects.canonical(a.target) !== targetPerson) continue;
        reports7d++;
        rooms.add(a.roomId);
      }
      const groups = new Set<string>();
      for (const g of this.store.loadAutoChatGroups(since)) {
        if (this.subjects.canonical(g.subject) === targetPerson) groups.add(g.groupId);
      }
      counts = { reports7d, rooms7d: rooms.size, auto7d: groups.size };
    } catch (err) {
      this.warn('reports.counts_failed', { error: errName(err) });
      return;
    }
    try {
      const told: unknown = hook(copyReport(row), counts);
      // An async hook is type-legal against `=> void`; its rejection must not escape as an unhandled one.
      if (isThenable(told)) {
        told.then(undefined, (err: unknown) => {
          this.warn('reports.on_report_failed', { error: errName(err) });
        });
      }
    } catch (err) {
      this.warn('reports.on_report_failed', { error: errName(err) });
    }
  }

  /** The evidence ref to store: a valid one as it is, else null (a bad one, not a string, is logged by class only and never echoed). */
  private cleanEvidenceRef(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value === 'string' && EVIDENCE_REF_RE.test(value)) return value;
    this.warn('reports.evidence_ref_dropped', { reason: 'invalid' });
    return null;
  }

  private warn(event: string, detail: Record<string, string | number | boolean>): void {
    safeWarn(this.logger, event, detail);
  }
}
