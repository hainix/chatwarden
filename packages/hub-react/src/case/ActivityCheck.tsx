import { useHub } from '../context.js';
import { Link } from '../ui.js';
import { activityCheckText, activityVerdictOf } from './activityText.js';
import { useCase } from './CaseContext.js';

// The case's "Activity check" fact: what the game's own activity record says about an AFK or leaving report, in plain words, with the way to the record. A report under a reason with no check has none, and says nothing here. It is a fact
// for the moderator to weigh, never an action: on the Simple card it shapes the suggestion (see useQuickActions), and the moderator still decides.

/** The check's words as one paragraph, with a link to the game record when the report cites one and the role may read it. */
export function ActivityCheckLine() {
  const { t, locale, now, can } = useHub();
  const report = useCase().detail.data?.report;
  const check = report?.activityCheck;
  if (report === undefined || check === undefined || check === null || activityVerdictOf(check) === null) return null;
  const words = activityCheckText(t, locale, check, now());
  const game = report.game?.id;
  return (
    <p className="cw-evidence cw-activity" role="group" aria-label={t('hub.activity.label')} data-verdict={activityVerdictOf(check)}>
      <span>
        <strong>{words.head}</strong>
        {words.body !== '' && ` ${words.body}`}
      </span>
      {typeof game === 'string' && can('games.view') && (
        <Link to={{ name: 'game', id: game }} className="cw-link">
          {t('hub.case.game.open')}
        </Link>
      )}
    </p>
  );
}
