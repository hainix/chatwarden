import { useHub } from '../context.js';
import type { HubT } from '../i18n.js';
import { displayName } from '../labels.js';
import { NameToggle, NameValue } from '../names.js';
import { Link } from '../ui.js';
import type { Who } from './model.js';

// A person at a seat, as the Game record names them: the handle they showed, "Erased player" once they were erased, the hidden label while the server flags the handle (`names.maskInHub`), a link to the Person page for a
// person the role may open. A sentence or label built from a name always carries the hidden label for a flagged one; only the seat's own row has a Show control.

/** The words for a person at a seat: their handle, "Erased player", or the hidden label while the server flags the handle. Never the handle of a flagged person. */
export function whoText(t: HubT, who: Who): string {
  return who.erased ? t('hub.game.erased') : displayName(t, { handle: who.name, flagged: who.flagged });
}

/**
 * A person at a seat as text or, for a role that may read histories, a link to their page. A bot, an erased person and an unknown seat are never a link. With `place` (a seat's row) a flagged name has its Show control;
 * without it the name stays hidden.
 */
export function WhoName({ who, place }: { who: Who; place?: string }) {
  const { t, can } = useHub();
  const shown = place !== undefined && who.flagged ? <NameValue text={who.name} flagged place={place} /> : <>{whoText(t, who)}</>;
  const name =
    who.person === null || !can('history.read') ? (
      <span className="cw-gname">{shown}</span>
    ) : (
      <Link to={{ name: 'person', ref: who.person }} className="cw-link cw-gname">
        {shown}
      </Link>
    );
  if (place === undefined || !who.flagged) return name;
  return (
    <span className="cw-gnamerow">
      {name} <NameToggle flagged place={place} />
    </span>
  );
}
