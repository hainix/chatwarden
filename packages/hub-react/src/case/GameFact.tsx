import { useHub } from '../context.js';
import { Link } from '../ui.js';
import { ActivityCheckLine } from './ActivityCheck.js';
import { useCase } from './CaseContext.js';

// The game a report cites (`report.game`, set when it was filed in a room that was recording a game, or by the game's server after the game): a "Game record" link among the facts of the case. A report with no game, and a role
// that may not read game records, show nothing.

/** The "Game record" link, as one of the facts in the case's head (Detailed). */
export function GameFact() {
  const { t, can } = useHub();
  const game = useCase().detail.data?.report.game;
  if (game === undefined || game === null || !can('games.view')) return null;
  return (
    <Link to={{ name: 'game', id: game.id }} className="cw-link">
      {t('hub.case.game.link')}
    </Link>
  );
}

/** Simple's card: one quiet block, the link to the game record and the activity check beneath it. Nothing for a report with no game and no check. */
export function GameLines() {
  const { t, can } = useHub();
  const c = useCase();
  const report = c.detail.data?.report;
  const game = report?.game;
  const link = game !== undefined && game !== null && can('games.view');
  const hasCheck = report?.activityCheck !== undefined && report.activityCheck !== null;
  if (!link && !hasCheck) return null;
  return (
    <div className="cw-gamelines">
      {link && (
        <p className="cw-evidence">
          <Link to={{ name: 'game', id: game.id }} className="cw-link">
            {t('hub.case.game.link')}
          </Link>
        </p>
      )}
      <ActivityCheckLine />
    </div>
  );
}
