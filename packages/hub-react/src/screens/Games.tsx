import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useHub } from '../context.js';
import { absoluteTime, personTag } from '../format.js';
import { useHubData } from '../hooks.js';
import type { Route } from '../router.js';
import type { GameSummaryRow } from '../types.js';
import { Empty, Fetched, Link, Notice, Panel, Tag } from '../ui.js';

// The Games lookup: find a game by room, by person (a link from the Person page: there is no search of people to ask) and by day, newest first. A search is a move to an address (`#/games?room=...`), so Back returns to the
// last search and a search can be sent to a teammate. Results are summaries; the record opens from a row.

/** How many games one search asks for (the server's default). A full page says the search may hold older ones. */
export const GAMES_PAGE = 50;

type Filters = Extract<Route, { name: 'games' }>;

/** The first moment of a day (`2026-12-03`) in the viewer's time zone, epoch ms. */
export function startOfDay(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getTime();
}

/** The last millisecond of a day in the viewer's time zone (the server's `to` is inclusive on a game's start). */
export function endOfDay(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d + 1).getTime() - 1;
}

function GameRow({ game }: { game: GameSummaryRow }) {
  const { t, locale } = useHub();
  return (
    <li className="cw-rec cw-rec--report">
      <div className="cw-rec-body">
        <p className="cw-rec-head">
          <strong>{t('hub.game.room', { room: game.roomId })}</strong>
          {game.endedAt === null && <Tag>{t('hub.games.row.running')}</Tag>}
          {game.cut && <Tag tone="warn">{t('hub.games.row.cut')}</Tag>}
        </p>
        <p className="cw-facts cw-rec-meta">
          <time dateTime={new Date(game.startedAt).toISOString()}>{absoluteTime(game.startedAt, locale)}</time>
          <span>{t('hub.games.row.people', { count: game.people })}</span>
          {game.bots > 0 && <span>{t('hub.games.row.bots', { count: game.bots })}</span>}
          <span>{t('hub.games.row.events', { count: game.events })}</span>
          <Link to={{ name: 'game', id: game.id }} className="cw-link" aria-label={t('hub.games.row.openLabel', { room: game.roomId })}>
            {t('hub.games.row.open')}
          </Link>
        </p>
      </div>
    </li>
  );
}

export function Games(filters: Omit<Filters, 'name'>) {
  const { client, t, go } = useHub();
  const id = useId();
  const { room = '', person = '', from = '', to = '' } = filters;
  const [draft, setDraft] = useState({ room, from, to });
  // A move (Back, a link from a person) puts its own filters in the form.
  useEffect(() => setDraft({ room, from, to }), [room, from, to]);

  const inverted = from !== '' && to !== '' && startOfDay(from) > endOfDay(to);
  const filtered = room !== '' || person !== '' || from !== '' || to !== '';
  const key = inverted ? 'games:idle' : `games:${room}\n${person}\n${from}\n${to}`;
  const state = useHubData<GameSummaryRow[]>(key, () =>
    inverted
      ? Promise.resolve([])
      : client
          .games({
            limit: GAMES_PAGE,
            ...(room === '' ? {} : { room }),
            ...(person === '' ? {} : { person }),
            ...(from === '' ? {} : { from: startOfDay(from) }),
            ...(to === '' ? {} : { to: endOfDay(to) }),
          })
          .then((r) => r.games),
  );

  const search = (e: FormEvent): void => {
    e.preventDefault();
    const next: Filters = {
      name: 'games',
      ...(draft.room.trim() === '' ? {} : { room: draft.room.trim() }),
      ...(person === '' ? {} : { person }),
      ...(draft.from === '' ? {} : { from: draft.from }),
      ...(draft.to === '' ? {} : { to: draft.to }),
    };
    go(next);
  };

  return (
    <div className="cw-screen">
      <div className="cw-bar">
        <h2 className="cw-screen-title" tabIndex={-1}>
          {t('hub.games.title')}
        </h2>
      </div>
      <p className="cw-hint">{t('hub.games.intro')}</p>
      <Panel title={t('hub.games.filter')}>
        <form className="cw-form cw-panel-pad cw-audit-filter" onSubmit={search}>
          <div className="cw-field">
            <label htmlFor={`${id}-room`}>{t('hub.games.room')}</label>
            <input id={`${id}-room`} type="text" className="cw-input" autoComplete="off" spellCheck={false} maxLength={128} value={draft.room} onChange={(e) => setDraft({ ...draft, room: e.target.value })} />
          </div>
          <div className="cw-field">
            <label htmlFor={`${id}-from`}>{t('hub.games.from')}</label>
            <input id={`${id}-from`} type="date" className="cw-input" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          </div>
          <div className="cw-field">
            <label htmlFor={`${id}-to`}>{t('hub.games.to')}</label>
            <input id={`${id}-to`} type="date" className="cw-input" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </div>
          <div className="cw-bar-actions">
            <button type="submit" className="cw-btn cw-btn--primary">
              {t('hub.games.search')}
            </button>
            {filtered && (
              <button type="button" className="cw-btn" onClick={() => go({ name: 'games' })}>
                {t('hub.games.clear')}
              </button>
            )}
          </div>
        </form>
        {person !== '' && (
          <p className="cw-panel-pad cw-facts">
            <Tag tone="accent">{t('hub.games.person', { tag: personTag(person) })}</Tag>
            <button type="button" className="cw-linkbtn" onClick={() => go({ name: 'games', ...(room === '' ? {} : { room }), ...(from === '' ? {} : { from }), ...(to === '' ? {} : { to }) })}>
              {t('hub.games.person.remove')}
            </button>
          </p>
        )}
      </Panel>
      {inverted ? (
        <Notice tone="bad" role="alert">
          {t('hub.games.badRange')}
        </Notice>
      ) : (
        <Fetched state={state} what={t('hub.state.what.games')}>
          {(games) =>
            games.length === 0 ? (
              <Empty>{t(filtered ? 'hub.games.empty.filtered' : 'hub.games.empty')}</Empty>
            ) : (
              <Panel title={t('hub.games.list')}>
                <p className="cw-hint cw-panel-pad">{t('hub.games.shown', { count: games.length })}</p>
                <ul className="cw-recs cw-panel-pad" aria-label={t('hub.games.list')}>
                  {games.map((g) => (
                    <GameRow key={g.id} game={g} />
                  ))}
                </ul>
                {games.length >= GAMES_PAGE && <p className="cw-hint cw-panel-pad">{t('hub.games.limit', { count: GAMES_PAGE })}</p>}
              </Panel>
            )
          }
        </Fetched>
      )}
    </div>
  );
}
