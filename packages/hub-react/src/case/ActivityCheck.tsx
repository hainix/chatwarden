import { useEffect } from 'react';
import { useHub } from '../context.js';
import { activityCheckText, activityVerdictOf } from './activityText.js';
import { useCase } from './CaseContext.js';

// The case's "Activity check" fact: what the game's own activity record says about an AFK or leaving report, in plain words. The way to the game record is the "Game record" link among the case's facts (one link, not
// two). A report under a reason with no check has none, and says nothing here. It is a fact for the moderator to weigh, never an action: on the Simple card it shapes the suggestion (see useQuickActions).
// A check that is still pending is read once more when it is due (the server settles it on a staff read), so a card left open shows the answer.

/** A little after the time the server settles it, so the read is not a hair early on a clock that is a little off. */
const SLACK_MS = 500;
/** Never wait longer than this for a check to settle (its own limit is 15 minutes); a longer time is a clock that is wrong. */
const LONGEST_WAIT_MS = 20 * 60_000;

export function ActivityCheckLine() {
  const { t, locale, now } = useHub();
  const c = useCase();
  const report = c.detail.data?.report;
  const check = report?.activityCheck;
  const settleAt = check?.verdict === 'pending' && typeof check.settleAt === 'number' && Number.isFinite(check.settleAt) ? check.settleAt : null;
  const { reload } = c.detail;
  // One timer for one `settleAt`: the read that settles it brings a check with none, and a check that is still pending after it (a store that cannot settle) is not read again for the same time.
  useEffect(() => {
    if (settleAt === null) return undefined;
    const wait = Math.min(LONGEST_WAIT_MS, Math.max(0, settleAt - now()) + SLACK_MS);
    const id = setTimeout(reload, wait);
    return () => clearTimeout(id);
  }, [settleAt]);
  if (report === undefined || check === undefined || check === null || activityVerdictOf(check) === null) return null;
  const words = activityCheckText(t, locale, check, now());
  return (
    <div role="group" aria-label={t('hub.activity.label')} data-verdict={activityVerdictOf(check)}>
      <p className="cw-evidence cw-activity">
        <strong>{words.head}</strong>
        {words.body !== '' && ` ${words.body}`}
      </p>
    </div>
  );
}
