// The settling plan (design 2026-12-25, sections 2 and 3). Pure: facts in, what to do out. No store, no clock and no writer, so the order of the rules is written once and tested alone. Everything here
// fails towards a person: the only way to `settle` is through a rule that names itself.

/** Why a report was left for a person: a closed set, never text. */
export const SETTLE_CODES = [
  'urgent',
  'system',
  'escalated',
  'held',
  'claimed',
  'do_not_automate',
  'appeal',
  'penalty',
  'note',
  'repeat_limit',
  'no_transcript',
  'no_rule',
  'ai_none',
  'ai_unsure',
  'ai_disagrees',
  'lane_off',
] as const;
export type SettleCode = (typeof SETTLE_CODES)[number];

/** What the planner needs to know of one open report. Each fact is a yes, a no or a count that the service worked out from the store. */
export interface SettleFacts {
  urgent: boolean;
  /** Nobody filed it (a chat filter's flag). */
  system: boolean;
  escalated: boolean;
  /** On legal hold. */
  held: boolean;
  /** A person has the case open. */
  claimed: boolean;
  /** A senior marked the person "do not automate", or the store cannot say. */
  doNotAutomate: boolean;
  openAppeal: boolean;
  /** A warning or more on the person in the last 90 days, or still running. */
  penalty: boolean;
  /** The reporter wrote a note. */
  note: boolean;
  /** The reason is filed by count (it asks for the activity check, or the lane names it); `pending` while a check has not settled. */
  activity: 'none' | 'pending' | 'settled';
  /** For a reason filed by count: how many OTHER distinct games the person was reported for in the window. */
  earlierGames: number;
  /** The report holds chat lines by the reported person, and every line in it has a known writer. */
  transcript: boolean;
  /** A chat report that holds no line by the reported person, under a reason that may be filed for it. */
  silent: boolean;
  /** The AI reads reports with this reason, and chat can answer it. */
  aiReads: boolean;
}

/** Which rules may run now. */
export interface SettleRules {
  /** The `record` lane is running: how many distinct games are filed before a person looks. */
  record: { games: number; silent: boolean } | null;
  /** The `ai` lane is running. */
  ai: boolean;
}

export type SettlePlan = { do: 'wait' } | { do: 'person'; code: SettleCode } | { do: 'settle'; rule: 'repeat' } | { do: 'ask_ai' };

const person = (code: SettleCode): SettlePlan => ({ do: 'person', code });

/** The first protection that holds, or null: what always goes to a person, whatever the lane. */
export function protectedBy(f: SettleFacts): SettleCode | null {
  if (f.urgent) return 'urgent';
  if (f.system) return 'system';
  if (f.escalated) return 'escalated';
  if (f.held) return 'held';
  if (f.claimed) return 'claimed';
  if (f.doNotAutomate) return 'do_not_automate';
  if (f.openAppeal) return 'appeal';
  if (f.penalty) return 'penalty';
  return null;
}

/** What to do with an open report whose hold is over. */
export function planSettle(f: SettleFacts, rules: SettleRules): SettlePlan {
  const code = protectedBy(f);
  if (code !== null) return person(code);
  if (f.activity !== 'none' || (f.silent && rules.record?.silent === true)) {
    if (rules.record === null) return person('no_rule');
    // Filing is not a finding: what counts is how many different games someone is reported for, so any settled verdict is filed.
    if (f.note) return person('note');
    if (f.earlierGames >= rules.record.games) return person('repeat_limit');
    return f.activity === 'pending' ? { do: 'wait' } : { do: 'settle', rule: 'repeat' };
  }
  if (!rules.ai || !f.aiReads) return person('no_rule');
  // Nothing the person wrote is in the report: what it is about may be older than the kept chat, or not chat at all. "Nothing found" would only say that nothing was there to read.
  return f.transcript ? { do: 'ask_ai' } : person('no_transcript');
}
