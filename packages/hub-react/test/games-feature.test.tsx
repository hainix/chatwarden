import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import type { HubWorld } from './world.js';

// 0.4.0 final review (U3, U2): the Games screens exist only where there are game records. `GET /me` says so (`features.games`: the store keeps games and one exists); the Detailed rail tab, the More entry and
// the Person page's "Recent games" follow it, and the panel also needs both `games.view` and `history.read` and draws nothing for a person with no games (an error still shows). A server that does not say
// (an older one) shows none. The route itself still opens.

const rail = (): HTMLElement => screen.getByRole('navigation', { name: 'Moderator hub sections' });
const tabNames = (): string[] => within(rail()).getAllByRole('link').map((a) => a.textContent ?? '');

let n = 0;
/** Two people play one game in a room of their own; returns the first one's staff ref. */
function oneGame(w: HubWorld, key = `feat-key-${++n}`): { person: string; id: string } {
  const room = `feat-room-${++n}`;
  w.cw.rooms.seat(room, 'p1', { clientKey: key }, 'Mallory');
  w.cw.rooms.seat(room, 'p2', { clientKey: `feat-other-${n}` }, 'Ann');
  const id = w.cw.games.start(room, { id: `feat-game-${n}` }) as string;
  w.cw.games.end(room, { winners: ['p1'] });
  return { person: w.cw.rooms.subjectAt(room, 'p1') as string, id };
}

describe('the Detailed rail tab', () => {
  it('has no Games tab on a server with no game record', async () => {
    const w = await hubWorld({ role: 'owner' });
    renderHub(w);
    await screen.findByRole('heading', { name: 'Overview' });
    expect(tabNames()).not.toContain('Games');
    expect(tabNames()).toEqual(['Overview', 'Reports', 'Blocked', 'Terms', 'Rule gaps', 'Audit', 'Guide', 'Settings']);
  });

  it('has it once a game has been recorded (and the role may view games)', async () => {
    const w = await hubWorld({ role: 'moderator' });
    oneGame(w);
    renderHub(w);
    await screen.findByRole('heading', { name: 'Overview' });
    expect(tabNames()).toContain('Games');
  });

  it('a role below games.view has none, whatever the server holds', async () => {
    const w = await hubWorld({ role: 'moderator', permissions: { 'games.view': 'senior' } });
    oneGame(w);
    renderHub(w);
    await screen.findByRole('heading', { name: 'Overview' });
    expect(tabNames()).not.toContain('Games');
  });

  it('a server that does not say (an older one, no features.games) shows none', async () => {
    const w = await hubWorld({ role: 'moderator' });
    oneGame(w);
    w.intercept.fn = async (req) => {
      if (req.method !== 'GET' || req.path !== '/me') return undefined;
      const real = await w.direct.me();
      const { games: _g, ...features } = real.features as unknown as Record<string, unknown>;
      void _g;
      return { status: 200, body: { ...real, features } };
    };
    renderHub(w);
    await screen.findByRole('heading', { name: 'Overview' });
    expect(tabNames()).not.toContain('Games');
  });

  it('the screen itself still opens by its address, with or without the tab', async () => {
    const w = await hubWorld({ role: 'moderator' });
    renderHub(w, { path: '/games' });
    expect(await screen.findByRole('heading', { name: 'Games' })).toBeInTheDocument();
    expect(tabNames()).not.toContain('Games');
  });
});

describe('the More entry in Simple', () => {
  const moreLinks = (): string[] => [...rail().querySelectorAll('.cw-snav-menu a')].map((a) => a.textContent ?? '');

  it('has no Games entry with no game record', async () => {
    const w = await hubWorld({ role: 'owner' });
    const { user } = renderHub(w, { mode: 'simple' });
    await screen.findByRole('region', { name: 'Open cases' });
    await user.click(within(rail()).getByRole('button', { name: 'More' }));
    expect(moreLinks()).not.toContain('Games');
    expect(moreLinks()).toEqual(['Recent actions', 'Audit', 'Rule gaps', 'Guide', 'Steps and ladder', 'Reporting', 'AI']);
  });

  it('has it once a game has been recorded', async () => {
    const w = await hubWorld({ role: 'owner' });
    oneGame(w);
    const { user } = renderHub(w, { mode: 'simple' });
    await screen.findByRole('region', { name: 'Open cases' });
    await user.click(within(rail()).getByRole('button', { name: 'More' }));
    expect(moreLinks()).toEqual(['Recent actions', 'Games', 'Audit', 'Rule gaps', 'Guide', 'Steps and ladder', 'Reporting', 'AI']);
  });

  it('a role below games.view has none', async () => {
    const w = await hubWorld({ role: 'moderator', permissions: { 'games.view': 'owner' } });
    oneGame(w);
    const { user } = renderHub(w, { mode: 'simple' });
    await screen.findByRole('region', { name: 'Open cases' });
    await user.click(within(rail()).getByRole('button', { name: 'More' }));
    expect(moreLinks()).not.toContain('Games');
  });
});

describe("the Person page's Recent games", () => {
  const panel = (): HTMLElement | null => screen.queryByRole('region', { name: 'Recent games' });

  it('is there for a person with games, on a server with games', async () => {
    const w = await hubWorld();
    const { person } = oneGame(w);
    renderHub(w, { path: `/people/${person}` });
    expect(await within(await screen.findByRole('region', { name: 'Recent games' })).findByText(/Room feat-room/)).toBeInTheDocument();
  });

  it('draws nothing for a person with none, even when the server has games', async () => {
    const w = await hubWorld();
    oneGame(w);
    const f = await w.file({ target: 'Quissel' });
    renderHub(w, { path: `/people/${f.person}` });
    await waitFor(() => expect(w.sent.some((r) => r.path === `/people/${f.person}/history`)).toBe(true));
    await waitFor(() => expect(w.sent.some((r) => r.path === `/people/${f.person}/games`)).toBe(true));
    // the answer is in (an empty list): there is no panel
    await new Promise((r) => setTimeout(r, 100));
    expect(panel()).toBeNull();
    expect(screen.queryByText('No games on record for this person.')).toBeNull();
  });

  it('asks nothing and draws nothing on a server with no game record', async () => {
    const w = await hubWorld();
    const f = await w.file({ target: 'Quissel' });
    renderHub(w, { path: `/people/${f.person}` });
    await waitFor(() => expect(w.sent.some((r) => r.path === `/people/${f.person}/history`)).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(panel()).toBeNull();
    expect(w.sent.some((r) => r.path.endsWith('/games'))).toBe(false);
  });

  it('keeps the error state: a list that cannot be read says so, with a way to retry', async () => {
    const w = await hubWorld();
    const { person } = oneGame(w);
    w.intercept.fn = (req) => (req.path === `/people/${person}/games` ? { status: 500, body: { error: 'internal' } } : undefined);
    renderHub(w, { path: `/people/${person}` });
    const region = await screen.findByRole('region', { name: 'Recent games' });
    await waitFor(() => expect(within(region).getByRole('button', { name: /try again/i })).toBeInTheDocument());
  });

  it('needs games.view', async () => {
    const w = await hubWorld({ permissions: { 'games.view': 'senior' } });
    const { person } = oneGame(w);
    renderHub(w, { path: `/people/${person}` });
    await waitFor(() => expect(w.sent.some((r) => r.path === `/people/${person}/history`)).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(panel()).toBeNull();
    expect(w.sent.some((r) => r.path.endsWith('/games'))).toBe(false);
  });

  it('needs history.read too (the list is a read of the person\'s history): a role with games.view and not history.read is asked nothing', async () => {
    const w = await hubWorld({ role: 'senior', permissions: { 'history.read': 'owner' } });
    const { person } = oneGame(w);
    renderHub(w, { path: `/people/${person}` });
    await new Promise((r) => setTimeout(r, 300));
    expect(panel()).toBeNull();
    expect(w.sent.some((r) => r.path.endsWith('/games'))).toBe(false);
  });
});
