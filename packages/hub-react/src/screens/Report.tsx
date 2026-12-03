import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { AiReadSlot } from '../case/AiRead.js';
import { AskedLine } from '../case/AskedLine.js';
import { BreakNote } from '../case/BreakNote.js';
import { ActivityCheckLine } from '../case/ActivityCheck.js';
import { EvidenceRow } from '../case/EvidenceRow.js';
import { GameFact } from '../case/GameFact.js';
import { FiledAfter } from '../case/FiledAfter.js';
import { SurgeLine } from '../case/SurgeLine.js';
import { HiddenExcerpt } from '../case/HiddenExcerpt.js';
import { CaseMenu } from '../case/CaseMenu.js';
import { CasePrinciples } from '../case/CasePrinciples.js';
import { ClaimBanner, Viewing } from '../case/Claim.js';
import { ContextChip, EntityRow, useCase } from '../case/CaseContext.js';
import { DecisionBar } from '../case/DecisionBar.js';
import { isWaiting } from '../decisions.js';
import { RecordItem } from '../case/Record.js';
import { Transcript } from '../case/Transcript.js';
import { UrgentStrip } from '../case/UrgentStrip.js';
import type { LinePicks } from '../case/Transcript.js';
import { useHub } from '../context.js';
import { useFeatures } from '../features.js';
import { LazyCaseHold, LazyCommentThread } from '../lazyParts.js';
import { LINES_MAX } from '../decision.js';
import { NameToggle, NameValue } from '../names.js';
import { personName } from '../excerpt.js';
import { absoluteTime, relativeTime } from '../format.js';
import { reasonSaid } from '../labels.js';
import type { ReportDetail } from '../types.js';
import { Empty, Fetched, Link, PersonChip, Tag, Time } from '../ui.js';

// The case pane: who the case is about, who is handling it, the evidence in tabs (the transcript first), and the decision bar
// docked under it. The person's record and who reported live in the pane beside it (`shell/CasePanel.tsx`).

type TabId = 'evidence' | 'reports' | 'history' | 'comments';

function Header({ detail }: { detail: ReportDetail }) {
  const { t, locale, now, can, me } = useHub();
  const { people, group, detail: read } = useCase();
  const { report } = detail;
  // Legal hold: a quiet line while the report is held (for everyone who can read it), and `...` items for a senior (hold) and the owner (release). Its own chunk.
  const held = report.hold ?? null;
  const showHold = held !== null || can('legal.hold');
  const target = people.find((p) => p.role === 'target');
  const name = target === undefined ? '' : personName(target, people, t);
  const label = report.reportedReason === null || report.reportedReason === undefined ? null : (report.reportedReasonLabel ?? report.reportedReason);
  const reasons = group === null ? [{ id: report.reportedReason ?? null, label }] : group.reasons;
  const entries = Object.entries(report.tags);
  return (
    <header className="cw-casehead">
      <div className="cw-casehead-row">
        <h2 className="cw-screen-title" tabIndex={-1}>
          <span aria-hidden="true" className="cw-casename">
            {target === undefined ? name : <NameValue text={personName(target, people, t, true)} flagged={target.handleFlagged} place="head" />}
          </span>
          <span className="cw-sr">{label === null ? t('hub.report.title.none', { who: name }) : t('hub.report.title', { category: label, who: name })}</span>
        </h2>
        {target !== undefined && <PersonChip person={target.ref} />}
        {target !== undefined && <NameToggle flagged={target.handleFlagged} place="head" />}
        <span className="cw-casecats">
          {reasons.map((r) => (
            <Tag key={r.id ?? 'none'}>{reasonSaid(t, r.label)}</Tag>
          ))}
          <ContextChip />
        </span>
        <span className="cw-casehead-gap" />
        <Viewing />
        <CaseMenu />
      </div>
      <EntityRow />
      <UrgentStrip />
      <AskedLine />
      <BreakNote />
      <SurgeLine />
      {showHold && <LazyCaseHold reportId={report.id} hold={held} canHold={can('legal.hold')} canRelease={me.role === 'owner'} onChanged={read.reload} />}
      <div className="cw-facts" role="group" aria-label={t('hub.report.facts.label')}>
        <Tag>{t(`hub.reports.tag.${report.status}`)}</Tag>
        {report.badFaith && <Tag tone="warn">{t('hub.report.tag.badFaith')}</Tag>}
        <span title={absoluteTime(report.createdAt, locale)}>{t('hub.report.fact.filed', { time: relativeTime(report.createdAt, now(), locale) })}</span>
        <FiledAfter />
        {report.roomId !== '' && <span>{t('hub.report.fact.room', { room: report.roomId })}</span>}
        <GameFact />
        {entries.map(([key, value]) => (
          <span key={key}>{t('hub.report.fact.tag', { key, value })}</span>
        ))}
        <Link to={{ name: 'reports', status: 'open' }} className="cw-link" omit>
          {t('hub.report.back')}
        </Link>
      </div>
      <CasePrinciples rule={detail.rule} />
      <EvidenceRow />
      <ActivityCheckLine />
    </header>
  );
}

function Evidence({ detail }: { detail: ReportDetail }) {
  const { t, can } = useHub();
  const { people, draft, holder, entry, aiRead: ai } = useCase();
  const { report } = detail;
  const target = people.find((p) => p.role === 'target');
  const state = entry?.state.status;
  const usable = report.status === 'open' && can('reports.decide') && draft.status === 'ready' && holder.kind !== 'other' && !isWaiting(entry) && state !== 'done' && state !== 'conflict';
  const primary = draft.primary;
  const picks: LinePicks | null =
    usable && primary !== null && target !== undefined
      ? {
          person: target.ref,
          name: personName(target, people, t),
          chosen: primary.lineIds,
          max: LINES_MAX,
          onToggle: (id) => draft.toggleLine(primary.uid, id),
        }
      : null;
  return (
    <>
      <AiReadSlot read={ai} />
      {report.note === null || report.note.trim() === '' ? (
        <div className="cw-note">
          <h3>{t('hub.report.note.label')}</h3>
          <p className="cw-hint">{t('hub.report.note.none')}</p>
        </div>
      ) : (
        <HiddenExcerpt what="note">
          <div className="cw-note">
            <h3>{t('hub.report.note.label')}</h3>
            <p className="cw-note-text">{report.note}</p>
          </div>
        </HiddenExcerpt>
      )}
      {report.excerpt.length === 0 ? (
        <Transcript report={report} people={people} picks={picks} />
      ) : (
        <HiddenExcerpt what="chat" lines={report.excerpt.length}>
          <Transcript report={report} people={people} picks={picks} />
        </HiddenExcerpt>
      )}
    </>
  );
}

/** The reports in this case: every open report about the person, newest first, and which one this is. */
function Reports({ detail }: { detail: ReportDetail }) {
  const { t } = useHub();
  const { group } = useCase();
  const own = detail.report;
  const list =
    group === null
      ? [{ id: own.id, reasonLabel: own.reportedReason == null ? null : (own.reportedReasonLabel ?? own.reportedReason), createdAt: own.createdAt }]
      : group.entries;
  return (
    <ul className="cw-case-reports" aria-label={t('hub.case.reports.label')}>
      {list.map((e) => (
        <li key={e.id} className="cw-case-report">
          <Tag>{reasonSaid(t, e.reasonLabel)}</Tag>
          <span className="cw-hint">
            <Time at={e.createdAt} />
          </span>
          {e.id === detail.report.id ? (
            <span className="cw-hint">{t('hub.case.reports.current')}</span>
          ) : (
            <Link to={{ name: 'report', id: e.id }} className="cw-link" omit>
              {t('hub.case.reports.open')}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The person's whole record, newest first: the same cards as the pane beside it, with the moderator's reason. */
function History() {
  const { t } = useHub();
  const { history, people } = useCase();
  const target = people.find((p) => p.role === 'target');
  if (history === null || target === undefined) return null;
  return (
    <Fetched state={history} what={t('hub.state.what.record')}>
      {(h) =>
        h === null || h.sanctions.length === 0 ? (
          <Empty>{t('hub.record.empty')}</Empty>
        ) : (
          <ul className="cw-recs" aria-label={t('hub.record.label', { name: personName(target, people, t) })}>
            {h.sanctions.map((s) => (
              <RecordItem key={s.groupId} s={s} withReason />
            ))}
          </ul>
        )
      }
    </Fetched>
  );
}

function Tabs({ detail }: { detail: ReportDetail }) {
  const { t, can } = useHub();
  const { group } = useCase();
  const { workflow } = useFeatures();
  const id = useId();
  const [tab, setTab] = useState<TabId>('evidence');
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabs: Array<{ id: TabId; label: string }> = [
    { id: 'evidence', label: t('hub.case.tab.evidence') },
    { id: 'reports', label: t('hub.case.tab.reports', { count: group === null ? 1 : group.reports }) },
    ...(can('history.read') ? [{ id: 'history' as const, label: t('hub.case.tab.history') }] : []),
    ...(workflow ? [{ id: 'comments' as const, label: t('hub.desk.tab', { count: detail.report.comments?.length ?? 0 }) }] : []),
  ];
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    const at = tabs.findIndex((x) => x.id === tab);
    const to = e.key === 'ArrowRight' ? (at + 1) % tabs.length : e.key === 'ArrowLeft' ? (at - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const next = tabs[to] as (typeof tabs)[number];
    setTab(next.id);
    refs.current[next.id]?.focus();
  };
  return (
    <>
      <div className="cw-tabs" role="tablist" aria-label={t('hub.case.tabs.label')}>
        {tabs.map((x) => (
          <button
            key={x.id}
            ref={(el) => {
              refs.current[x.id] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${x.id}`}
            aria-selected={tab === x.id}
            aria-controls={`${id}-panel-${x.id}`}
            tabIndex={tab === x.id ? 0 : -1}
            onClick={() => setTab(x.id)}
            onKeyDown={onKeyDown}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div className="cw-case-scroll">
        <div className="cw-tabpanel" role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`}>
          {tab === 'evidence' && <Evidence detail={detail} />}
          {tab === 'reports' && <Reports detail={detail} />}
          {tab === 'history' && <History />}
          {tab === 'comments' && <LazyCommentThread />}
        </div>
      </div>
    </>
  );
}

/** `#/reports/:id`: the case pane. The report is read once, by the case provider the hub wraps this in. */
export function Report() {
  const { t } = useHub();
  const { detail, left: gone } = useCase();
  // A decision that is waiting or sent takes the case off the screen at once: only the decision bar stays, as the notice that
  // says so (with Undo). Undo, a failed send or a conflict bring the case back; the bar keeps its place in the tree, so its own
  // state (the sheet, what was being edited) survives.
  const root = useRef<HTMLDivElement>(null);
  // The loading title and the case header are different elements: when the title had keyboard focus (the hub puts it there on
  // arrival), the new one takes it, so focus does not fall to the page.
  const titleFocused = useRef(false);
  const loaded = detail.data !== undefined;
  useEffect(() => {
    if (loaded && titleFocused.current) {
      titleFocused.current = false;
      root.current?.querySelector<HTMLElement>('.cw-casehead .cw-screen-title')?.focus();
    }
  }, [loaded]);
  return (
    <div className="cw-casepane" ref={root} {...(gone ? { 'data-gone': 'true' } : {})}>
      {detail.data === undefined ? (
        <div className="cw-screen">
          <h2 className="cw-screen-title" tabIndex={-1} onFocus={() => (titleFocused.current = true)}>
            {t('hub.report.heading')}
          </h2>
          <Fetched state={detail} what={t('hub.state.what.report')}>
            {() => null}
          </Fetched>
        </div>
      ) : (
        <>
          {!gone && (
            <>
              <Header detail={detail.data} />
              <ClaimBanner />
              <Tabs detail={detail.data} />
            </>
          )}
          <DecisionBar />
        </>
      )}
    </div>
  );
}
