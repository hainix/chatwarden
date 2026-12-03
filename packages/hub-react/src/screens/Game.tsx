import { EvidenceLink, evidenceLabelOf } from '../case/EvidenceRow.js';
import { useHub } from '../context.js';
import { SeatList } from '../game/SeatList.js';
import { Timeline } from '../game/Timeline.js';
import { absoluteTime, preciseDuration } from '../format.js';
import { useHubData } from '../hooks.js';
import { LocalReveal } from '../names.js';
import type { GameRecordView } from '../types.js';
import { Fetched, Link, Notice, Panel } from '../ui.js';

// The Game record (`#/games/:id`): what the game's server witnessed at one table, for a moderator who has to say what happened. Who sat where and how each seat ended (conceded, left, timed out, removed by the host or a
// vote, a bot playing it), what the record saw of each person's activity, and the timeline with each vote as one block and the chat the kit captured at a removal or a vote. The record is staff only.

function Header({ game }: { game: GameRecordView }) {
  const { t, locale } = useHub();
  const tags = Object.entries(game.tags);
  return (
    <>
      <div className="cw-facts" role="group" aria-label={t('hub.game.facts.label')}>
        <span>{t('hub.game.room', { room: game.roomId })}</span>
        {tags.map(([key, value]) => (
          <span key={key}>{t('hub.report.fact.tag', { key, value })}</span>
        ))}
        <span>{t('hub.game.started', { time: absoluteTime(game.startedAt, locale) })}</span>
        {game.endedAt === null ? <span>{t('hub.game.running')}</span> : <span>{t('hub.game.ended', { time: absoluteTime(game.endedAt, locale) })}</span>}
        {game.endedAt !== null && <span>{t('hub.game.length', { length: preciseDuration(game.endedAt - game.startedAt, locale) })}</span>}
      </div>
      {game.cut && <Notice tone="warn">{t('hub.game.cut')}</Notice>}
      {game.evidence !== undefined && game.evidence !== null && (
        <EvidenceLink label={evidenceLabelOf(game.evidence, t('hub.case.evidence'))} evidenceRef={game.evidence.ref} url={game.evidence.url} />
      )}
    </>
  );
}

export function Game({ id }: { id: string }) {
  const { client, t } = useHub();
  const state = useHubData(`game:${id}`, () => client.game(id).then((r) => r.game));
  return (
    <LocalReveal>
      <div className="cw-screen">
        <div className="cw-bar">
          <h2 className="cw-screen-title" tabIndex={-1}>
            {t('hub.game.title')}
          </h2>
          <Link to={{ name: 'games' }} className="cw-link">
            {t('hub.game.back')}
          </Link>
        </div>
        <Fetched state={state} what={t('hub.state.what.game')}>
          {(game) => (
            <>
              <Header game={game} />
              <Panel title={t('hub.game.seats.title')}>
                <SeatList game={game} />
              </Panel>
              <Panel title={t('hub.game.timeline.title')}>
                <Timeline game={game} />
              </Panel>
            </>
          )}
        </Fetched>
      </div>
    </LocalReveal>
  );
}
