import { checkScope } from './contexts.js';
import { ownLineIdsByPerson } from './notices.js';
import { publicActivityCheck } from './activityCheck.js';
import { canonicalReasonId, isReasonId, reasonOfCategory } from './reporting.js';
import type { ReportReason } from './reporting.js';
import type { SubjectIndex } from './subjects.js';
import { isOriginReport } from './types.js';
import type { ReportSurge } from './surge.js';
import type { ReportRecord, Store, SubjectId } from './types.js';

/** The page size when `limit` is missing or not a number. */
export const REPORT_PAGE_DEFAULT = 50;
/** The largest page; a bigger `limit` is clamped to this. */
export const REPORT_PAGE_MAX = 200;

const STATUSES: ReadonlyArray<ReportRecord['status']> = ['open', 'actioned', 'dismissed'];

/**
 * A report query that cannot be answered: an unknown `status`, a `before` cursor that is not one we issued, a `reason` that is
 * not a well-formed id, or a `person` that is not a subject id (or one combined with a `status` / `before` / `reason`, which a
 * person query does not take).
 */
export class ReportQueryError extends Error {
  readonly field: 'status' | 'before' | 'person' | 'reason' | 'urgent' | 'settled';
  constructor(field: 'status' | 'before' | 'person' | 'reason' | 'urgent' | 'settled') {
    super(
      field === 'status'
        ? 'reports.list: unknown status'
        : field === 'person'
          ? 'reports.list: invalid person'
          : field === 'reason'
            ? 'reports.list: invalid reason'
            : 'reports.list: invalid cursor',
    );
    this.name = 'ReportQueryError';
    this.field = field;
  }
}

/**
 * A report as the staff queue shows it: the whole {@link ReportRecord} (status, bad-faith mark, evidence and the
 * actioned fields included) plus the staff refs. A staff ref is the CANONICAL subject id of the person, read at query
 * time, so a report filed before a merge shows the surviving person. The stored `reporterSubject` / `targetSubject`
 * stay as they were filed.
 *
 * - `targetPerson`, `reporterPerson`: the canonical person.
 * - `people`: canonical, the same length and order as the stored list, so `excerpt[].p` still indexes it. After a
 *   merge two entries can name the same person.
 * - `ownLineIds`: for each distinct person in `people`, the ids of the excerpt lines they wrote themselves (the same
 *   rule as `ownLines`, without its five-line cap); an empty array when they wrote none. Offer these to the excerpt
 *   picker; `decide` accepts at most five per action.
 *
 * Carries subject ids: staff channels only, never send to a player.
 */
export interface StaffReport extends ReportRecord {
  /** When the reporter added their one follow-up, or null. Always present here. */
  detailAt: number | null;
  /** The reason the reporter gave (an id from the profile's reasons, an old category read as its new id), or null when they gave none. A hint, never the truth. */
  reportedReason: string | null;
  targetPerson: SubjectId;
  /** The canonical person who filed the report, or null for a report nobody filed (`origin` is set: a chat filter's flag). */
  reporterPerson: SubjectId | null;
  ownLineIds: Record<SubjectId, string[]>;
  /**
   * Set by `cw.reports.get` only (never by the queue listing): the game's evidence pointer as `{ ref, url }` (`url` is the owner's `reporting.evidenceUrl` with the ref filled in, or `null` with no
   * usable template) or `null` for a report with no ref.
   */
  evidence?: ReportEvidence | null;
  /**
   * Set by `cw.reports.get` only: the game record the report cites, `{ id }` (read it with `cw.games.get`), or `null` for a report with no game (a report filed before 0.4.0, or in a room that was not recording one).
   */
  game?: ReportGame | null;
  /** Set by `cw.reports.get` only, and only with `desk.surge` on and the person over its threshold: a hint, never a reason to set a report aside. */
  surge?: ReportSurge;
}

/** The evidence pointer of a case: the game's opaque ref and the staff link built from `reporting.evidenceUrl`, when there is one. */
export interface ReportEvidence {
  ref: string;
  url: string | null;
  /** What staff call the link (`reporting.evidenceLabel`, "Match or replay" by default). Set when there is a `url`. */
  label?: string;
}

/** The game record a case cites (see {@link StaffReport.game}). */
export interface ReportGame {
  id: string;
}

/** What `reports.list` takes. Every field is optional. */
export interface ReportQuery {
  /** Only reports in this state. Omit for all. */
  status?: ReportRecord['status'];
  /** Page size: default 50, clamped to 1..200 (never rejected). */
  limit?: number;
  /** The `next` of the previous page. Omit or null for the first page. */
  before?: string | null;
  /**
   * Only reports filed AGAINST this person (a staff ref; a merged alias finds the same person). A person query is one
   * page, newest first: `limit` applies, `next` is always null, and it does not combine with `status` or `before`
   * (`ReportQueryError`).
   */
  person?: SubjectId;
  /**
   * Only reports whose reported reason is this id (the old `disruption` finds `griefing`), or, with `null`, only those with no
   * reason given. An id that is no reason any more still finds its old reports. A malformed id is `ReportQueryError`; a person
   * query does not take it.
   */
  reason?: string | null;
  /**
   * Only urgent reports (`true`): the urgent queue, found at any age. It means open reports, so it does not combine with another `status` or with `person` (`ReportQueryError`).
   * `false` or absent: every report.
   */
  urgent?: boolean;
  /** `true`: only reports settled automatically (`cw.settle`, 0.4.0), newest first. Not with `person` or `urgent`, nor with a `status` other than `dismissed`. */
  settled?: true;
  /**
   * Only reports filed in a room whose `scope` tag is one of these (a staff scope): applied in the store query, so the order and the cursor are the unscoped ones. A report with no scope is never
   * listed, an empty list lists nothing, and absent is every report. At most 20 well-formed labels (`RangeError` otherwise).
   */
  scope?: readonly string[];
}

/**
 * One page of the staff queue, newest first. `next` is an opaque cursor to pass back as `before`, or null when this
 * page was not full (nothing more). A full page always carries a cursor, so the page after an exactly-full last one is
 * empty with `next` null.
 */
export interface ReportPage {
  items: StaffReport[];
  next: string | null;
}

export const b64urlEncode = (text: string): string => {
  let bin = '';
  for (const byte of new TextEncoder().encode(text)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const b64urlDecode = (cursor: string): string | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor) || cursor.length % 4 === 1) return null;
  try {
    const bin = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
};

/** The opaque cursor for "older than this report": base64url of `createdAt:id`. */
export function encodeReportCursor(createdAt: number, id: string): string {
  return b64urlEncode(`${createdAt}:${id}`);
}

/** Read a cursor made by {@link encodeReportCursor}; throws {@link ReportQueryError} for anything else. */
export function decodeReportCursor(cursor: string): { createdAt: number; id: string } {
  const text = typeof cursor === 'string' ? b64urlDecode(cursor) : null;
  const at = text === null ? -1 : text.indexOf(':');
  if (text === null || at < 1 || at === text.length - 1) throw new ReportQueryError('before');
  const time = text.slice(0, at);
  const createdAt = Number(time);
  if (!/^\d{1,16}$/.test(time) || !Number.isSafeInteger(createdAt)) throw new ReportQueryError('before');
  return { createdAt, id: text.slice(at + 1) };
}

const clampLimit = (limit: unknown): number => {
  if (typeof limit !== 'number' || Number.isNaN(limit)) return REPORT_PAGE_DEFAULT;
  return Math.min(REPORT_PAGE_MAX, Math.max(1, Math.floor(limit)));
};

/** A stored record as the staff queue shows it (see {@link StaffReport}). Copies; the record is not touched. */
export function staffReport(record: ReportRecord, subjects: SubjectIndex): StaffReport {
  // A record from a store that predates `reportedReason` has none at all (not even null): its category is the reason it was filed under.
  const stored = (record as { reportedReason?: string | null }).reportedReason;
  return {
    ...structuredClone(record),
    reportedReason: stored === undefined ? reasonOfCategory(record.category) : stored,
    detailAt: record.detailAt ?? null,
    urgent: record.urgent === true,
    evidenceRef: record.evidenceRef ?? null,
    filedAfter: record.filedAfter ?? null,
    gameId: record.gameId ?? null,
    // The settle's own fields (`pendingFor`, `waitFrom`) stay in storage.
    ...(record.activityCheck === undefined || record.activityCheck === null ? {} : { activityCheck: publicActivityCheck(record.activityCheck) }),
    handoffAt: record.handoffAt ?? null,
    handoffBy: record.handoffBy ?? null,
    escalatedTo: record.escalatedTo ?? null,
    escalatedBy: record.escalatedBy ?? null,
    escalatedAt: record.escalatedAt ?? null,
    people: record.people.map((p) => subjects.canonical(p)),
    targetPerson: subjects.canonical(record.targetSubject),
    reporterPerson: isOriginReport(record) ? null : subjects.canonical(record.reporterSubject),
    origin: record.origin ?? null,
    originKey: record.originKey ?? null,
    ownLineIds: ownLineIdsByPerson(record, subjects),
  };
}

/** One page of the staff queue. Throws {@link ReportQueryError} for an unknown status or a bad cursor. */
export function listStaffReports(store: Store, subjects: SubjectIndex, q: ReportQuery = {}, reasons: readonly ReportReason[] = []): ReportPage {
  const scope = q.scope === undefined ? undefined : checkScope(q.scope, 'reports.list: scope');
  // Applied in the store query; applied again to what comes back, so a store that ignored it still cannot show another scope's report (the page may then be short, never wrong).
  const inScope = (r: { scope: string | null }): boolean => scope === undefined || (r.scope !== null && scope.includes(r.scope));
  if (q.person !== undefined) {
    if (typeof q.person !== 'string' || q.person === '') throw new ReportQueryError('person');
    if (q.status !== undefined) throw new ReportQueryError('status');
    if (q.reason !== undefined) throw new ReportQueryError('reason');
    if (q.urgent !== undefined) throw new ReportQueryError('urgent');
    if (q.settled !== undefined) throw new ReportQueryError('settled');
    if (q.before !== undefined && q.before !== null) throw new ReportQueryError('before');
    const rows = store.listReportsByPerson(subjects.aliasesOf(q.person), clampLimit(q.limit), scope);
    return { items: rows.filter(inScope).map((r) => staffReport(r, subjects)), next: null };
  }
  if (q.status !== undefined && !STATUSES.includes(q.status)) throw new ReportQueryError('status');
  if (q.reason !== undefined && q.reason !== null && !isReasonId(q.reason)) throw new ReportQueryError('reason');
  if (q.urgent !== undefined && typeof q.urgent !== 'boolean') throw new ReportQueryError('urgent');
  // The settled list is closed reports, so an open or acted-on status is a contradiction, and so is urgent.
  if (q.settled !== undefined && (q.settled !== true || q.urgent === true || (q.status !== undefined && q.status !== 'dismissed'))) throw new ReportQueryError('settled');
  // The urgent queue is the open urgent reports: another status is a contradiction, not an empty page.
  if (q.urgent === true && q.status !== undefined && q.status !== 'open') throw new ReportQueryError('urgent');
  const cursor = q.before === undefined || q.before === null ? null : decodeReportCursor(q.before);
  const limit = clampLimit(q.limit);
  const reason = q.reason === undefined || q.reason === null ? q.reason : canonicalReasonId(reasons, q.reason);
  const urgentOnly = q.urgent === true;
  const rows = store.listReports({
    ...(urgentOnly ? { status: 'open' as const, urgent: true } : q.status === undefined ? {} : { status: q.status }),
    ...(cursor === null ? {} : { before: cursor.createdAt, beforeId: cursor.id }),
    ...(reason === undefined ? {} : { reason }),
    ...(scope === undefined ? {} : { scope }),
    ...(q.settled === true ? { settled: true } : {}),
    limit,
  });
  const last = rows[rows.length - 1];
  // The cursor and "is there more" follow the rows the store gave; the filter is applied again to what it returned, so a store
  // that does not know `reason` still cannot show the wrong reports.
  const items = rows.filter(inScope).map((r) => staffReport(r, subjects)).filter((r) => (!urgentOnly || r.urgent) && (q.settled !== true || r.settled !== undefined));
  return {
    items: reason === undefined ? items : items.filter((r) => r.reportedReason === reason),
    next: rows.length === limit && last !== undefined ? encodeReportCursor(last.createdAt, last.id) : null,
  };
}
