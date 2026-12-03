import { useMemo } from 'react';
import { useHub } from '../context.js';
import { absoluteTime, preciseDuration, timeOfDay } from '../format.js';
import type { HubT } from '../i18n.js';
import type { GameRecordView, StoredGameEvent } from '../types.js';
import { Empty } from '../ui.js';
import { ChatCaptured } from './ChatCaptured.js';
import { buildTimeline, whoAt } from './model.js';
import { whoText } from './names.js';
import { VoteBlock } from './VoteBlock.js';
import { eventWords } from './words.js';

// The timeline, oldest first. Each event has its time (and how far into the game it was), a sentence about the person who held the seat then, and notes under it. A vote is one block. The short disconnects the kit
// folded away are one line per seat, at the end (they have no time of their own).

function When({ at, startedAt }: { at: number; startedAt: number }) {
  const { locale } = useHub();
  return (
    <span className="cw-gev-when">
      <time className="cw-line-time" dateTime={new Date(at).toISOString()} title={absoluteTime(at, locale)}>
        {timeOfDay(at, locale)}
      </time>
      <span className="cw-hint">+{preciseDuration(at - startedAt, locale)}</span>
    </span>
  );
}

/** Where a captured chat was taken: at the removal of the person who was removed, or at the vote on its target. */
function chatContext(t: HubT, game: GameRecordView, e: StoredGameEvent): string {
  if (e.kind === 'removed') return t('hub.game.chat.atRemoval', { name: whoText(t, whoAt(game, e.seat, e.at)) });
  if (e.kind === 'vote_started') return t('hub.game.chat.atVote', { target: whoText(t, whoAt(game, e.target, e.at)) });
  return t('hub.game.chat.show');
}

export function Timeline({ game }: { game: GameRecordView }) {
  const { t, locale } = useHub();
  const entries = useMemo(() => buildTimeline(game), [game]);
  if (entries.length === 0) return <Empty>{t('hub.game.timeline.none')}</Empty>;
  return (
    <ol className="cw-gtimeline" aria-label={t('hub.game.timeline.label')}>
      {entries.map((e) => {
        if (e.kind === 'vote') {
          return (
            <li key={e.key} className="cw-gev" data-kind="vote">
              <When at={e.at} startedAt={game.startedAt} />
              <VoteBlock game={game} vote={e} />
            </li>
          );
        }
        if (e.kind === 'blips') {
          return (
            <li key={e.key} className="cw-gev" data-kind="blips">
              <span className="cw-gev-when" />
              <p>{t('hub.game.blips', { name: whoText(t, whoAt(game, e.seat, Number.POSITIVE_INFINITY)), count: e.count })}</p>
            </li>
          );
        }
        const words = eventWords(t, locale, game, e.event);
        return (
          <li key={e.key} className="cw-gev" data-kind={e.event.kind}>
            <When at={e.at} startedAt={game.startedAt} />
            <div className="cw-gev-body">
              <p>{words.text}</p>
              {words.notes.map((note) => (
                <p key={note} className="cw-hint">
                  {note}
                </p>
              ))}
              {words.snapshot !== null && <ChatCaptured gameId={game.id} snapshot={words.snapshot} context={chatContext(t, game, e.event)} />}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
