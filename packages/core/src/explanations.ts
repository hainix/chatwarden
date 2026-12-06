// What a sanction notice tells the player happened, and what to do next time (0.4.0). Part of the subpath `@chatwarden/core/notice-copy`, so the hub's
// "What the player sees" panel, player-react and the services share one list and one default. Pure: no store, no clock, no Node built-in module.
//
// A notice used to name only the rule ("Community Rule 6: ..."), which left a player who was reported for going quiet in a game reading a rule about
// throwing games on purpose. An explanation is an id; the notice words turn it into two plain lines (`player.notice.what.<id>` and `player.notice.next.<id>`),
// so a game can reword them and a translation carries them. The rule stays on the notice as the citation.

import type { RuleRef } from './rules.js';

/**
 * Every explanation a notice can carry, in the order the hub offers them: one for each built-in report reason that names conduct (the chat reasons, a name,
 * pretending to be someone, cheating, throwing, leaving or going AFK), and one for a false report. `other` and `welfare` have none: "something else" names no
 * conduct, and nobody is sanctioned over a welfare report.
 */
export const NOTICE_EXPLANATIONS = Object.freeze([
  'harassment',
  'hate',
  'sexual',
  'threat',
  'spam',
  'personal_info',
  'name',
  'impersonation',
  'cheating',
  'griefing',
  'afk',
  'false_report',
] as const);

/** One of {@link NOTICE_EXPLANATIONS}. */
export type ExplanationId = (typeof NOTICE_EXPLANATIONS)[number];

/** True for an id in {@link NOTICE_EXPLANATIONS}, exactly. */
export const isExplanationId = (v: unknown): v is ExplanationId => typeof v === 'string' && (NOTICE_EXPLANATIONS as readonly string[]).includes(v);

/** The rule a false report breaks in the starter rules (CR 8). */
const FALSE_REPORT_RULE = 8;

/** Old reason ids that read as a new one: the same table as `LEGACY_REASON_ALIASES` in reporting (a test keeps the two equal). */
const ALIASES: Readonly<Record<string, string>> = Object.freeze({ disruption: 'griefing' });

/**
 * The explanation a decision's action gets when the moderator chose none: for the person reported, the explanation of the report's reason (an old alias
 * read as its reason, unless the reasons list defines that id itself); for anyone else acted on (the reporter, a bystander), the false-report line when the
 * action cites CR 8, else none, because the report's reason is about someone else. A reason with no explanation (`other`, a reason of your own) gives none.
 */
export function defaultExplanation(
  reasons: ReadonlyArray<{ id: string }>,
  o: { reasonId: string | null; isTarget: boolean; rule: RuleRef },
): ExplanationId | null {
  if (!o.isTarget) return o.rule === FALSE_REPORT_RULE ? 'false_report' : null;
  if (o.reasonId === null) return null;
  const id = reasons.some((r) => r.id === o.reasonId) ? o.reasonId : (ALIASES[o.reasonId] ?? o.reasonId);
  return isExplanationId(id) ? id : null;
}
