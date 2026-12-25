import { isDefaultNoActionReason } from '@chatwarden/core';
import { useHub } from '../context.js';
import { useHubAction } from '../hooks.js';
import { errorText } from '../labels.js';
import { absoluteTime, relativeTime } from '../format.js';
import type { ReportDetail } from '../types.js';
import { Notice, Tag } from '../ui.js';

/** What was decided, for a report that is closed. */
export function Decided({ detail, onReopened }: { detail: ReportDetail; onReopened: () => void }) {
  const { t, locale, now } = useHub();
  const r = detail.report;
  if (r.settled !== undefined) return <Settled detail={detail} onReopened={onReopened} />;
  return (
    <div className="cw-decided">
      <div className="cw-decided-head">
        <Tag>{t(`hub.reports.tag.${r.status}`)}</Tag>
        {r.badFaith && <Tag tone="warn">{t('hub.report.tag.badFaith')}</Tag>}
      </div>
      {r.actionedBy !== null && r.actionedAt !== null && (
        <p title={absoluteTime(r.actionedAt, locale)}>{t('hub.decide.decided.by', { actor: r.actionedBy, time: relativeTime(r.actionedAt, now(), locale) })}</p>
      )}
      <dl className="cw-decided-notes">
        {r.modNote !== null && (
          <>
            <dt>{t('hub.decide.decided.reason')}</dt>
            <dd>{isDefaultNoActionReason(r.modNote) ? t('hub.decided.reason.default') : r.modNote}</dd>
          </>
        )}
        {r.badFaithEvidence !== null && (
          <>
            <dt>{t('hub.decide.decided.evidence')}</dt>
            <dd>{r.badFaithEvidence}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

/** A report that closed by itself: nobody judged it, and one click gives it back to people. */
function Settled({ detail, onReopened }: { detail: ReportDetail; onReopened: () => void }) {
  const { t, locale, now, client, can } = useHub();
  const r = detail.report;
  const reopen = useHubAction(async (): Promise<void> => {
    await client.reopenReport(r.id);
    onReopened();
  });
  const at = r.actionedAt ?? r.createdAt;
  return (
    <div className="cw-decided">
      <p title={absoluteTime(at, locale)}>{t('hub.settle.closed', { time: relativeTime(at, now(), locale) })}</p>
      <p className="cw-hint">{t(r.settled === 'ai' ? 'hub.settle.closed.ai' : 'hub.settle.closed.record')}</p>
      {can('reports.decide') && (
        <button type="button" className="cw-btn" disabled={reopen.busy} onClick={() => void reopen.run()}>
          {t('hub.settle.reopen')}
        </button>
      )}
      {reopen.error !== null && (
        <Notice tone="bad" role="alert">
          {errorText(t, reopen.error)}
        </Notice>
      )}
    </div>
  );
}
