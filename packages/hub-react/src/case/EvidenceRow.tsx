import { useHub } from '../context.js';
import { safeHref } from '../links.js';
import { useCase } from './CaseContext.js';

// The gameplay-evidence pointer (design 11): one row, "Match or replay" (or the name the owner gave it, `reporting.evidenceLabel`: "Player logs"), on a case whose report carries the game's opaque ref. The ref is a link only when
// the server's url is a plain https address (checked again here); otherwise it is plain text. The kit never fetches or previews it. Nothing at all for a report with no ref.

/** A label and the game's ref, the ref a link when `url` is a safe https address. The game record screen shows the same row for the game's own id. */
export function EvidenceLink({ label, evidenceRef, url }: { label: string; evidenceRef: string; url: string | null | undefined }) {
  const href = safeHref(url);
  return (
    <p className="cw-evidence">
      <span className="cw-hint">{label}</span>{' '}
      {href === null ? (
        <span className="cw-evidence-ref">{evidenceRef}</span>
      ) : (
        <a className="cw-link cw-evidence-ref" href={href} target="_blank" rel="noopener noreferrer">
          {evidenceRef}
        </a>
      )}
    </p>
  );
}

/** The name the owner gave the link, or the hub's own words while the server sends none (an older server, or a link with no url). */
export function evidenceLabelOf(evidence: { label?: string } | null | undefined, fallback: string): string {
  const label = evidence?.label;
  return typeof label === 'string' && label.trim() !== '' ? label : fallback;
}

export function EvidenceRow() {
  const { t } = useHub();
  const evidence = useCase().detail.data?.report.evidence;
  if (evidence === undefined || evidence === null || evidence.ref === '') return null;
  return <EvidenceLink label={evidenceLabelOf(evidence, t('hub.case.evidence'))} evidenceRef={evidence.ref} url={evidence.url} />;
}
