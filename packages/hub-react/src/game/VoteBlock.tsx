import { Tag } from '../ui.js';
import { useHub } from '../context.js';
import type { GameRecordView } from '../types.js';
import { ChatCaptured } from './ChatCaptured.js';
import { whoAt } from './model.js';
import type { TimelineEntry } from './model.js';
import { WhoName, whoText } from './names.js';
import { reasonWords } from './words.js';

// A vote is one block: who started it, who it was about and why, who could vote, each ballot, and how it ended. Every person is the one in the seat when the vote began.

type Vote = Extract<TimelineEntry, { kind: 'vote' }>;

export function VoteBlock({ game, vote }: { game: GameRecordView; vote: Vote }) {
  const { t } = useHub();
  const { start, ballots, end } = vote;
  const who = (seat: string) => whoAt(game, seat, start.at);
  // Each person who could vote, with their ballot (the last one they cast) or "did not vote"; a ballot from a seat the list does not name comes after.
  const cast = (seat: string) => [...ballots].reverse().find((b) => b.seat === seat);
  const extra = [...new Set(ballots.map((b) => b.seat))].filter((s) => !start.voters.includes(s));
  const rows = [...start.voters, ...extra].map((seat) => ({ seat, ballot: cast(seat) }));
  const target = who(start.target);
  return (
    <div className="cw-gvote">
      <p className="cw-rec-head">
        <strong>{t('hub.game.vote.title', { target: whoText(t, target) })}</strong>
        <Tag>{end === undefined ? t('hub.game.vote.open') : t(`hub.game.vote.${end.result}`)}</Tag>
      </p>
      <p className="cw-hint">
        {t('hub.game.vote.by', { name: whoText(t, who(start.starter)) })}
        {typeof start.reason === 'string' && start.reason !== '' && <> {t('hub.game.ev.reason', { reason: reasonWords(game, start.reason) })}</>}
      </p>
      {rows.length > 0 && (
        <ul className="cw-gballots" aria-label={t('hub.game.vote.ballots')}>
          {rows.map(({ seat, ballot }) => (
            <li key={seat}>
              <WhoName who={who(seat)} />
              <span className="cw-hint">{ballot === undefined ? t('hub.game.vote.none') : t(ballot.allow ? 'hub.game.vote.for' : 'hub.game.vote.against')}</span>
            </li>
          ))}
        </ul>
      )}
      {end !== undefined && typeof end.reason === 'string' && end.reason !== '' && <p className="cw-hint">{t('hub.game.ev.reason', { reason: reasonWords(game, end.reason) })}</p>}
      {typeof start.snapshot === 'string' && start.snapshot !== '' && <ChatCaptured gameId={game.id} snapshot={start.snapshot} context={t('hub.game.chat.atVote', { target: whoText(t, target) })} />}
    </div>
  );
}
