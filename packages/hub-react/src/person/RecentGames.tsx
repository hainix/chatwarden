import { useHub } from '../context.js';
import { absoluteTime } from '../format.js';
import { chipsOfSummary } from '../game/model.js';
import { ChipTag } from '../game/SeatList.js';
import { chipText } from '../game/words.js';
import { useHubData } from '../hooks.js';
import type { GameSummaryRow } from '../types.js';
import { Fetched, Link, Panel } from '../ui.js';

// The Person page's "Recent games": the last few games the person sat in, newest first, each with how it went for them and a way to the record. The list is the person's games (a chair they left included) and each row
// carries the person's own outcome, so one read of the list is all it takes (no record is read, and so no audited record view, until a row is opened). Its own chunk, loaded with the person.

/** How many games the panel lists; the Games lookup holds the rest. */
export const RECENT_GAMES = 5;

function Entry({ game }: { game: GameSummaryRow }) {
  const { t, locale } = useHub();
  return (
    <li className="cw-rec cw-rec--report">
      <div className="cw-rec-body">
        <p className="cw-rec-head">
          <strong>{t('hub.game.room', { room: game.roomId })}</strong>
          {chipsOfSummary(game).map((chip) => (
            <ChipTag key={chip.key} chip={chip}>
              {chipText(t, chip)}
            </ChipTag>
          ))}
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
  // A person with no games has no panel (an empty box says nothing); a list that could not be read still says so.
  if (state.data !== undefined && state.data.length === 0 && state.error === null) return null;
  return (
    <Panel title={t('hub.person.games.title')}>
      <Fetched state={state} what={t('hub.state.what.recentGames')}>
        {(games) => (
          <>
            <ul className="cw-recs cw-panel-pad">
              {games.map((g) => (
                <Entry key={g.id} game={g} />
              ))}
            </ul>
            <p className="cw-panel-pad">
              <Link to={{ name: 'games', person }} className="cw-link">
                {t('hub.person.games.all')}
              </Link>
            </p>
          </>
        )}
      </Fetched>
    </Panel>
  );
}
