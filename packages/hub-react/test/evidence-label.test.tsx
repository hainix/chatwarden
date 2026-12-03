import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { evidenceLabelOf } from '../src/case/EvidenceRow.js';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import type { WorldOptions } from './world.js';

// The evidence link on a case is named by the owner (`reporting.evidenceLabel`, "Match or replay" by default): a game that keeps player logs calls it that.

async function withEvidence(options: WorldOptions, mode: 'simple' | 'detailed') {
  const w = await hubWorld(options);
  w.cw.rooms.seat('ev-room', 'p1', { clientKey: 'ev-1' }, 'Zorbak');
  w.cw.rooms.seat('ev-room', 'p2', { clientKey: 'ev-2' }, 'Vlemmo');
  const res = await w.cw.reports.submit({ roomId: 'ev-room', reporterSeat: 'p1', targetSeat: 'p2', reason: 'harassment', evidenceRef: 'match_77' });
  if (!res.ok) throw new Error('refused');
  renderHub(w, { path: `/reports/${res.reportId}`, mode });
  await screen.findByRole(mode === 'simple' ? 'region' : 'group', { name: mode === 'simple' ? /^Case against / : 'About this report' });
  return { w, id: res.reportId };
}
const row = (): HTMLElement => (document.querySelector('.cw-evidence') as HTMLElement);

describe.each(['detailed', 'simple'] as const)('the evidence label (%s)', (mode) => {
  it('is the owner\'s name for the link, with the match id as the link', async () => {
    await withEvidence({ overrides: { reporting: { evidenceUrl: 'https://logs.example.test/m/{ref}', evidenceLabel: 'Player logs' } } }, mode);
    expect(row()).toHaveTextContent('Player logs match_77');
    expect(within(row()).getByRole('link', { name: 'match_77' })).toHaveAttribute('href', 'https://logs.example.test/m/match_77');
    expect(screen.queryByText('Match or replay')).toBeNull();
  });

  it('is "Match or replay" when the owner named none', async () => {
    await withEvidence({ overrides: { reporting: { evidenceUrl: 'https://logs.example.test/m/{ref}' } } }, mode);
    expect(row()).toHaveTextContent('Match or replay match_77');
  });

  it('with no link template the ref is plain text and the label is the hub\'s own words', async () => {
    await withEvidence({ overrides: { reporting: { evidenceLabel: 'Player logs' } } }, mode);
    expect(row()).toHaveTextContent('Match or replay match_77');
    expect(within(row()).queryByRole('link')).toBeNull();
  });
});

describe('evidenceLabelOf', () => {
  it('uses the label the server sends, and the fallback for none, blank or a value that is not text', () => {
    expect(evidenceLabelOf({ label: 'Player logs' }, 'Match or replay')).toBe('Player logs');
    for (const evidence of [undefined, null, {}, { label: '' }, { label: '   ' }, { label: 5 as never }]) expect(evidenceLabelOf(evidence, 'Match or replay')).toBe('Match or replay');
  });
});
