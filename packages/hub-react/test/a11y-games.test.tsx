import { screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import { answerWith, at, fakeRecord, richGame, seat } from './gameFixtures.js';

// The game screens under axe, in both themes: the record with its vote and chat open, the lookup with results and with none, the person's recent games, the case with an activity check (Detailed and Simple).
// jsdom paints no colours, so `color-contrast` is off here; the stylesheet's contrast is computed from its tokens by the static tests.
const RULES = { 'color-contrast': { enabled: false } } as const;

async function violations(container: HTMLElement): Promise<string[]> {
  const result = await axe.run(container, { rules: RULES, resultTypes: ['violations'] });
  return result.violations.map((v) => `${v.impact ?? 'unknown'}: ${v.id} (${v.nodes.length}) ${v.nodes.map((n) => n.target.join(' ')).join('; ')}`);
}

describe.each(['light', 'dark'] as const)('axe on the game screens, %s theme', (theme) => {
  it('the game record, with a vote, the chat opened and every kind of seat, has no violations', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { container, user } = renderHub(w, { theme, path: `/games/${g.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    for (const b of screen.getAllByRole('button', { name: 'Chat captured' })) await user.click(b);
    await screen.findAllByText('bye then');
    expect(await violations(container)).toEqual([]);
  });

  it('a record with an erased seat, a chair that changed hands and a cut notice has no violations', async () => {
    const w = await hubWorld();
    const record = fakeRecord({ cut: true, seats: [seat('p1', { handle: '[erased]', person: null, erased: true, outcome: 'forfeit' }), seat('p2', { handle: 'Now', held: [{ person: 'ref_x', handle: 'Early', until: at(100) }] })], events: [{ kind: 'out', seat: 'p1', reason: 'forfeit', at: at(20) }] });
    answerWith(w, record);
    const { container } = renderHub(w, { theme, path: `/games/${record.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    expect(await violations(container)).toEqual([]);
  });

  it('the lookup, with results, with none, and with a person, has no violations', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { container, unmount } = renderHub(w, { theme, path: '/games' });
    await screen.findByRole('list', { name: 'Games found' });
    expect(await violations(container)).toEqual([]);
    unmount();
    const r2 = renderHub(w, { theme, path: `/games?room=nowhere&person=${g.subjects.p1}` });
    await screen.findByText('No games match this search.');
    expect(await violations(r2.container)).toEqual([]);
  });

  it("the person's recent games has no violations", async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { container } = renderHub(w, { theme, path: `/people/${g.subjects.p2}` });
    const panel = await screen.findByRole('region', { name: 'Recent games' });
    await within(panel).findByText('Removed by vote');
    await waitFor(() => expect(screen.queryByText('Loading', { exact: false })).not.toBeInTheDocument());
    expect(await violations(container)).toEqual([]);
  });

  it('the case with an activity check has no violations, Detailed and Simple', async () => {
    for (const mode of ['detailed', 'simple'] as const) {
      const w = await hubWorld();
      w.cw.rooms.seat('a11y-room', 'p1', { clientKey: 'a11y-1' }, 'Zorbak');
      w.cw.rooms.seat('a11y-room', 'p2', { clientKey: 'a11y-2' }, 'Vlemmo');
      w.cw.games.start('a11y-room', { id: 'a11y-game', activity: true });
      w.cw.games.waiting('a11y-room', []);
      w.clock.t += 22 * 60_000;
      const res = await w.cw.reports.submit({ roomId: 'a11y-room', reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk' });
      if (!res.ok) throw new Error('refused');
      const { container, unmount } = renderHub(w, { theme, mode, path: `/reports/${res.reportId}` });
      await screen.findByRole('group', { name: 'Activity check' });
      await waitFor(() => expect(screen.queryByText('Loading', { exact: false })).not.toBeInTheDocument());
      expect(await violations(container), mode).toEqual([]);
      unmount();
    }
  });
});
