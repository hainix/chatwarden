import { useCallback, useId, useMemo, useState } from 'react';
import type { CaseValue } from '../case/CaseContext.js';
import { Line } from '../case/Transcript.js';
import { useHub } from '../context.js';
import type { ExcerptLine } from '../excerpt.js';
import { absoluteTime } from '../format.js';
import { useHubData } from '../hooks.js';
import type { GameChatView } from '../types.js';
import { NameRevealContext } from '../names.js';
import type { NameReveal } from '../names.js';
import { Empty, Fetched } from '../ui.js';
import { ERASED_HANDLE } from './model.js';

// "Chat captured": what the room's chat said when the kit took a snapshot at a removal or a vote. It is read only when asked for (one audited read of the snapshot), and drawn with the case's own chat line, so blocked
// words stay hidden until a moderator shows them, the same way.

/**
 * The captured lines as the transcript draws them. A line's writer is `people[p]`, the staff ref (null for a writer with no person). A writer who was erased has no handle (the kit blanks it): `erasedName` is what the
 * screens call them. A handle the server flags is the hidden label until shown. Nothing in a captured line is the reported one or can be taken back.
 */
export function linesOfChat(chat: GameChatView, erasedName = ''): ExcerptLine[] {
  return chat.lines.map((l) => ({
    id: l.lineId,
    ts: l.ts,
    handle: l.handle === '' || l.handle === ERASED_HANDLE ? erasedName : l.handle,
    handleFlagged: l.handleFlagged === true,
    raw: l.raw,
    delivered: l.delivered,
    blocked: l.blocked,
    audience: l.audience === null ? null : [...l.audience],
    person: typeof l.p === 'number' && Number.isInteger(l.p) && l.p >= 0 && l.p < chat.people.length ? (chat.people[l.p] ?? null) : null,
    reported: false,
    retracted: l.retracted === true,
    removable: false,
  }));
}

function Captured({ chat }: { chat: GameChatView }) {
  const { t, locale } = useHub();
  const [all, setAll] = useState(false);
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((id: string): void => {
    setShown((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const reveal = useMemo<CaseValue['reveal']>(() => ({ all, setAll, shows: (id) => all || shown.has(id), toggle }), [all, shown, toggle]);
  const erased = t('hub.game.erased');
  // The chat's own switch shows every blocked word and every flagged name in it, like the case's (a name's key is `name:<place>`, a line's own words its id).
  const nameReveal = useMemo<NameReveal>(() => ({ all, shows: (key) => shown.has(key), toggle, setAll }), [all, shown, toggle]);
  const lines = useMemo(() => linesOfChat(chat, erased), [chat, erased]);
  const anyName = lines.some((l) => l.handleFlagged);
  const anyBlocked = anyName || lines.some((l) => l.blocked);
  const none = (): string => '';
  if (lines.length === 0) return <Empty>{t('hub.game.chat.none')}</Empty>;
  return (
    <NameRevealContext.Provider value={nameReveal}>
      <div className="cw-transcript cw-scard-lines cw-gchat-lines">
        <p className="cw-hint">{t('hub.game.chat.label', { time: absoluteTime(chat.at, locale) })}</p>
        {anyBlocked && (
          <label className="cw-check cw-tr-reveal">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            <span>{t(anyName ? 'hub.mask.allNames' : 'hub.mask.all')}</span>
          </label>
        )}
        <ol className="cw-lines" aria-label={t('hub.report.excerpt.label')}>
          {lines.map((l) => (
            <Line key={l.id} line={l} picks={null} name={none} simple={{ whole: true, theirs: false }} reveal={reveal} />
          ))}
        </ol>
      </div>
    </NameRevealContext.Provider>
  );
}

function Read({ gameId, snapshot }: { gameId: string; snapshot: string }) {
  const { client, t } = useHub();
  const state = useHubData(`game-chat:${gameId}:${snapshot}`, () => client.gameChat(gameId, snapshot).then((r) => r.chat));
  return (
    <Fetched state={state} what={t('hub.state.what.gameChat')}>
      {(chat) => <Captured chat={chat} />}
    </Fetched>
  );
}

/**
 * "Chat captured", behind one button: opening it reads the snapshot the record kept at that moment. The button's words stay the same open or shut (`aria-expanded` says which); `context` says where in the game it was taken
 * ("Chat captured at the vote on Vlemmo"), so a list of them is not a list of the same words.
 */
export function ChatCaptured({ gameId, snapshot, context }: { gameId: string; snapshot: string; context: string }) {
  const { t } = useHub();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="cw-gchat">
      <button type="button" className="cw-linkbtn" aria-expanded={open} aria-controls={`${id}-chat`} aria-label={context} onClick={() => setOpen(!open)}>
        {t('hub.game.chat.show')}
      </button>
      {open && (
        <div id={`${id}-chat`}>
          <Read gameId={gameId} snapshot={snapshot} />
        </div>
      )}
    </div>
  );
}
