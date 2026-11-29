import { useHub } from '../context.js';
import { absoluteTime } from '../format.js';
import { useCase } from './CaseContext.js';

// A report the game's server filed after the room was gone (`cw.reports.submitAfter`): "Filed after the game, {date}", the date being the room's own time (`report.filedAfter`), not the time the
// report was made. One line of fact, nothing to act on. Nothing at all for an ordinary report, and for a server that does not send the field (an older one). `block` is the Simple view's own line,
// styled as the match-or-replay pointer beside it; without it the fact sits among the others in the case head.

export function FiledAfter({ block = false }: { block?: boolean }) {
  const { t, locale } = useHub();
  const at = useCase().detail.data?.report.filedAfter;
  if (typeof at !== 'number') return null;
  const text = t('hub.report.fact.filedAfter', { date: absoluteTime(at, locale) });
  return block ? (
    <p className="cw-evidence">
      <span className="cw-hint">{text}</span>
    </p>
  ) : (
    <span>{text}</span>
  );
}
