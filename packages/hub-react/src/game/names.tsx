import { useHub } from '../context.js';
import type { HubT } from '../i18n.js';
import { Link } from '../ui.js';
import type { Who } from './model.js';

// A person at a seat, as the Game record names them: the handle they showed, "Erased player" once they were erased, a link to the Person page for a person the role may open.

/** The words for a person at a seat: their handle, or "Erased player". */
export function whoText(t: HubT, who: Who): string {
  return who.erased ? t('hub.game.erased') : who.name;
}

/** A person at a seat as text or, for a role that may read histories, a link to their page. A bot, an erased person and an unknown seat are never a link. */
export function WhoName({ who }: { who: Who }) {
  const { t, can } = useHub();
  const text = whoText(t, who);
  if (who.person === null || !can('history.read')) return <span className="cw-gname">{text}</span>;
  return (
    <Link to={{ name: 'person', ref: who.person }} className="cw-link cw-gname">
      {text}
    </Link>
  );
}
