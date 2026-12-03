import { useHub } from '../context.js';
import { absoluteTime } from '../format.js';
import { ChipTag } from '../game/SeatList.js';
import { chipsOfPerson } from '../game/model.js';
import { chipText } from '../game/words.js';
import { useHubData } from '../hooks.js';
import type { GameSummaryRow } from '../types.js';
import { Empty, Fetched, Link, Panel } from '../ui.js';

// The Person page's "Recent games": the last few games the person sat in, newest first, each with how it went for them and a way to the record. The list is the person's games (a chair they left included); how each ended is read from
// the record of that game, one read each (the same audited read that opens the record), so a row shows its outcome a moment after the row. A failed read leaves the row without one. Its own chunk, loaded with the person.

/** How many games the panel lists; the Games lookup holds the rest. */
export const RECENT_GAMES = 5;

function Outcome({ game, person }: { game: string; person: string }) {
  const { client, t } = useHub();
  const state = useHubData(`person-game:${person}:${game}`, () => client.game(game).then((r) => r.game));
  const record = state.data;
  if (record === undefined) return null;
  const chips = chipsOfPerson(record, person) ?? [];
  return (
    <>
      {chips.map((chip) => (
        <ChipTag key={chip.key} chip={chip}>
          {chipText(t, chip)}
        </ChipTag>
      ))}
    </>
  );
}

function Entry({ game, person }: { game: GameSummaryRow; person: string }) {
  const { t, locale } = useHub();
  return (
    <li className="cw-rec cw-rec--report">
      <div className="cw-rec-body">
        <p className="cw-rec-head">
          <strong>{t('hub.game.room', { room: game.roomId })}</strong>
          <Outcome game={game.id} person={person} />
        </p>
        <p className="cw-facts cw-rec-meta">
          <time dateTime={new Date(game.startedAt).toISOString()}>{absoluteTime(game.startedAt, locale)}</time>
          <Link to={{ name: 'game', id: game.id }} className="cw-link" aria-label={t('hub.games.row.openLabel', { room: game.roomId })}>
            {t('hub.games.row.open')}
          </Link>
        </p>
      </div>
    </li>
  );
}

export interface RecentGamesProps {
  person: string;
}

export function RecentGames({ person }: RecentGamesProps) {
  const { client, t } = useHub();
  const state = useHubData(`person-games:${person}`, () => client.personGames(person, { limit: RECENT_GAMES }).then((r) => r.games));
  return (
    <Panel title={t('hub.person.games.title')}>
      <Fetched state={state} what={t('hub.state.what.recentGames')}>
        {(games) =>
          games.length === 0 ? (
            <Empty>{t('hub.person.games.none')}</Empty>
          ) : (
            <>
              <ul className="cw-recs cw-panel-pad">
                {games.map((g) => (
                  <Entry key={g.id} game={g} person={person} />
                ))}
              </ul>
              <p className="cw-panel-pad">
                <Link to={{ name: 'games', person }} className="cw-link">
                  {t('hub.person.games.all')}
                </Link>
              </p>
            </>
          )
        }
      </Fetched>
    </Panel>
  );
}
