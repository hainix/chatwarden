import { checkOfReason } from '../reporting.js';
import type { ReportReason } from '../reporting.js';
import type { ReportRecord, Store, SubjectId } from '../types.js';

// How many different games a person was reported for under the reasons that are filed by count (design 2026-12-25, section 6). One count for two readers: automatic settling, which hands the next
// report to a person once it is reached, and the suggestion that person then sees. Reads only.

const DAY_MS = 86_400_000;
/** Two reports about someone in one room this close together, with no game record to tell, are about one game. */
const SAME_GAME_MS = 2 * 3_600_000;

/** The part of the `record` lane's options the count needs. */
export interface FiledRule {
  games: number;
  windowMs: number;
  reasons: readonly string[];
}

/** Whether reports under this reason are filed by count: the reason asks for the activity check, or the lane names it. */
export function filedReason(reasons: readonly ReportReason[], reason: string | null, rule: Pick<FiledRule, 'reasons'> | null): boolean {
  return checkOfReason(reasons, reason) === 'activity' || (reason !== null && rule !== null && rule.reasons.includes(reason));
}

/**
 * The OTHER games in the window up to this report. A report a person dismissed does not count, nor an AFK report whose record says they were playing: neither says anything against them. (A record of
 * play clears nobody of the other reasons, so there it is not looked at.) A report with no game record counts as a game of its own, unless it is about the same room at about the same time: a room can be
 * used for weeks. `backed` is how many of them the game record supports.
 */
export function earlierGames(store: Pick<Store, 'listReportsByPerson'>, report: ReportRecord, aliases: SubjectId[], reasons: readonly ReportReason[], rule: FiledRule): { games: number; backed: number } {
  const sameGame = (a: ReportRecord, b: ReportRecord): boolean =>
    a.gameId !== null && b.gameId !== null ? a.gameId === b.gameId : a.roomId === b.roomId && Math.abs(a.createdAt - b.createdAt) < SAME_GAME_MS;
  const seen: Array<{ report: ReportRecord; backed: boolean }> = [];
  const from = report.createdAt - rule.windowMs;
  for (const r of store.listReportsByPerson(aliases, 200)) {
    if (r.id === report.id || r.createdAt > report.createdAt || r.createdAt < from) continue;
    const reason = r.reportedReason ?? null;
    // What was filed counts, under whatever reason.
    if (r.settled !== 'record' && !filedReason(reasons, reason, rule)) continue;
    const verdict = checkOfReason(reasons, reason) === 'activity' ? r.activityCheck?.verdict : undefined;
    if (verdict === 'contradicts' || (r.status === 'dismissed' && r.settled === undefined) || sameGame(report, r)) continue;
    const same = seen.find((s) => sameGame(s.report, r));
    if (same === undefined) seen.push({ report: r, backed: verdict === 'supports' });
    else if (verdict === 'supports') same.backed = true;
  }
  return { games: seen.length, backed: seen.filter((s) => s.backed).length };
}

/** What the suggestion may say of the filings: null until they are used up, so a report kept back as a sample looks like any other. */
export interface FiledGames {
  games: number;
  backed: number;
  windowDays: number;
}

export function filedGames(store: Pick<Store, 'listReportsByPerson'>, report: ReportRecord, aliases: SubjectId[], reasons: readonly ReportReason[], rule: FiledRule): FiledGames | null {
  if (!filedReason(reasons, report.reportedReason ?? null, rule)) return null;
  const { games, backed } = earlierGames(store, report, aliases, reasons, rule);
  return games < rule.games ? null : { games, backed, windowDays: Math.round(rule.windowMs / DAY_MS) };
}
