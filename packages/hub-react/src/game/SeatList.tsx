import { useHub } from '../context.js';
import { absoluteTime, preciseDuration } from '../format.js';
import type { GameRecordView, GameSeatView } from '../types.js';
import { Empty } from '../ui.js';
import { activityOf, chipsOf, whoAt } from './model.js';
import type { Chip } from './model.js';
import { WhoName, whoText } from './names.js';
import { chipText } from './words.js';

// The seats: who sat where and how each ended, in one calm row each. A removal is red, a timeout or a forfeit yellow, a seat given up or played by a bot quiet; a win and a seat still in play carry no colour. A person who
// sat there before (the chair changed hands) is named under the seat, and one quiet line says what the record witnessed of the person in it now.

/** A seat's chip: a tag whose colour is the way the seat ended. The words always say it; the colour only helps. */
export function ChipTag({ chip, children }: { chip: Chip; children: string }) {
  return (
    <span className={`cw-tag cw-tag--${chip.tone === 'bad' ? 'bad' : chip.tone === 'warn' ? 'warn' : 'idle'} cw-gchip`} data-tone={chip.tone}>
      {children}
    </span>
  );
}

function ActivityLine({ seat }: { seat: GameSeatView }) {
  const { t, locale } = useHub();
  const a = activityOf(seat.activity);
  if (a === null) return null;
  const parts: string[] = [];
  if (a.playedMs > 0) parts.push(t('hub.game.act.played', { length: preciseDuration(a.playedMs, locale) }));
  if (a.waits !== null) parts.push(a.waits.count === 0 ? t('hub.game.act.waitsNone') : t('hub.game.act.waits', { count: a.waits.count, longest: preciseDuration(a.waits.longestMs, locale) }));
  if (a.awayMs > 0 || a.disconnects > 0) parts.push(t('hub.game.act.away', { count: Math.max(1, a.disconnects), length: preciseDuration(a.awayMs, locale) }));
  if (a.blips > 0) parts.push(t('hub.game.act.blips', { count: a.blips }));
  if (parts.length === 0) return null;
  return <p className="cw-hint cw-gseat-act">{parts.join(' ')}</p>;
}

export function SeatList({ game }: { game: GameRecordView }) {
  const { t, locale } = useHub();
  if (game.seats.length === 0) return <Empty>{t('hub.game.timeline.none')}</Empty>;
  // A record that did not track activity says so once (the per-seat lines then have no waiting to report).
  const people = game.seats.filter((s) => !s.bot && s.activity !== undefined);
  const untracked = people.length > 0 && people.every((s) => s.activity?.tracked !== true);
  return (
    <>
      <ul className="cw-gseats" aria-label={t('hub.game.seats.label')}>
        {game.seats.map((seat) => (
          <li key={seat.seatId} className="cw-gseat">
            <div className="cw-gseat-head">
              <WhoName who={whoAt(game, seat.seatId, Number.POSITIVE_INFINITY)} />
              <span className="cw-gseat-chips">
                {chipsOf(game, seat).map((chip) => (
                  <ChipTag key={chip.key} chip={chip}>
                    {chipText(t, chip)}
                  </ChipTag>
                ))}
              </span>
            </div>
            {(seat.held ?? []).map((h) => (
              <p key={`${h.until}:${h.handle}`} className="cw-hint cw-gseat-earlier">
                {t('hub.game.earlier', { name: h.person === null || h.handle === '[erased]' ? whoText(t, { name: h.handle, person: null, bot: false, erased: true }) : h.handle, time: absoluteTime(h.until, locale) })}
              </p>
            ))}
            <ActivityLine seat={seat} />
          </li>
        ))}
      </ul>
      {untracked && <p className="cw-hint cw-panel-pad">{t('hub.game.act.untracked')}</p>}
    </>
  );
}
