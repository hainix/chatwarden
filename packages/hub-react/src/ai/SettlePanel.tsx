import { useState } from 'react';
import { toHubError } from '../client.js';
import { useHub } from '../context.js';
import { useHubData } from '../hooks.js';
import { errorText } from '../labels.js';
import type { SettleLaneView, SettleStatusView } from '../types.js';
import { ErrorBlock, Loading, Notice, Panel, Segmented } from '../ui.js';

// Settings > AI, "Reports closed automatically" (automatic settling, `GET /settle`). One row a lane: what it does, Off / Trial / On, and the numbers the server counted. Each change is one request and is
// saved at once; the server decides (the owner sets a lane, a senior may pause one). Shown only when the server says it is set up.

type Mode = SettleLaneView['mode'];

export function SettlePanel() {
  const { t, client } = useHub();
  const status = useHubData('settle', () => client.settleStatus());
  const [now, setNow] = useState<SettleStatusView | null>(null);
  const shown = now ?? status.data;
  return (
    <Panel title={t('hub.settle.title')}>
      <div className="cw-form cw-panel-pad">
        <p className="cw-hint">{t('hub.settle.intro')}</p>
        {shown === undefined && status.error === null && <Loading />}
        {shown === undefined && status.error !== null && <ErrorBlock error={status.error} what={t('hub.settle.title')} onRetry={status.reload} />}
        {shown?.lanes.map((lane) => <Lane key={lane.lane} lane={lane} onChanged={setNow} />)}
      </div>
    </Panel>
  );
}

function Lane({ lane, onChanged }: { lane: SettleLaneView; onChanged: (status: SettleStatusView) => void }) {
  const { t, me, can, client, locale } = useHub();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = me.role === 'owner';
  const name = t(`hub.settle.lane.${lane.lane}`);

  const run = (change: () => Promise<SettleStatusView>): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    change().then(
      (next) => {
        setBusy(false);
        onChanged(next);
      },
      (cause: unknown) => {
        setBusy(false);
        const err = toHubError(cause);
        setError(err.code === 'settle_not_ready' ? t('hub.settle.needs') : errorText(t, err));
      },
    );
  };

  const missed = lane.missRate === null ? null : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(lane.missRate);
  return (
    <div className="cw-settle-lane">
      <strong>{name}</strong>
      <p className="cw-hint">{t(`hub.settle.lane.${lane.lane}.hint`)}</p>
      {owner ? (
        <Segmented<Mode>
          label={name}
          value={lane.mode}
          options={(['off', 'trial', 'on'] as const).map((m) => ({ value: m, label: t(`hub.settle.mode.${m}`) }))}
          onChange={(mode) => {
            if (mode !== lane.mode) run(() => client.setSettleLane(lane.lane, mode));
          }}
        />
      ) : (
        <p>{t(`hub.settle.mode.${lane.mode}`)}</p>
      )}
      {lane.mode === 'trial' && <p className="cw-hint">{t('hub.settle.trial.hint')}</p>}
      {lane.mode !== 'off' && (
        <p>
          {t('hub.settle.numbers', { settled: lane.counts.settled, checked: lane.counts.checked, missed: lane.counts.missed })}
          {missed !== null && ` (${missed})`}
        </p>
      )}
      {lane.needs.length > 0 && lane.mode !== 'on' && <p className="cw-hint">{t(lane.needs.includes('ai_off') ? 'hub.settle.needs.ai' : 'hub.settle.needs')}</p>}
      {lane.paused !== null && <Notice tone="warn">{t(`hub.settle.paused.${lane.paused}`)}</Notice>}
      {lane.mode !== 'off' && lane.paused === null && can('ai.pause') && (
        <button type="button" className="cw-btn" disabled={busy} onClick={() => run(() => client.pauseSettleLane(lane.lane))}>
          {t('hub.settle.pause')}
        </button>
      )}
      {lane.paused !== null && owner && (
        <button type="button" className="cw-btn" disabled={busy} onClick={() => run(() => client.resumeSettleLane(lane.lane))}>
          {t('hub.settle.resume')}
        </button>
      )}
      {error !== null && (
        <Notice tone="warn" role="alert">
          {error}
        </Notice>
      )}
    </div>
  );
}
