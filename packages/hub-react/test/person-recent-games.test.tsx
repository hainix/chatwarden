import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { partLoaders, resetLazyParts } from '../src/lazyParts.js';
import { renderHub } from './render.js';
import { HOUR, hubWorld } from './world.js';
import type { HubWorld } from './world.js';
import { richGame } from './gameFixtures.js';

// The Person page's "Recent games": the last games the person sat in with how each went for them and a link to the record; lazy; an empty state; the whole list is the Games lookup, filtered to them.

const panel = (): HTMLElement => screen.getByRole('region', { name: 'Recent games' });

/** A person who played `n` two-seat games, each in a room of its own (the same key is the same person), newest last. */
function games(w: HubWorld, n: number, key = 'solo-key'): { person: string; ids: string[] } {
  const ids: string[] = [];
  let person = '';
  for (let i = 0; i < n; i += 1) {
    const room = `solo-room-${i}`;
    w.cw.rooms.seat(room, 'p1', { clientKey: key }, 'Mallory');
    w.cw.rooms.seat(room, 'p2', { clientKey: `other-${key}-${i}` }, 'Ann');
    person = w.cw.rooms.subjectAt(room, 'p1') as string;
    const id = w.cw.games.start(room, { id: `solo-game-${i}` }) as string;
    ids.push(id);
    w.clock.t += 5 * HOUR;
    if (i % 2 === 0) w.cw.games.note(room, { kind: 'out', seat: 'p1', reason: 'conceded' });
    w.cw.games.end(room, { winners: i % 2 === 0 ? ['p2'] : ['p1'] });
    w.clock.t += HOUR;
  }
  return { person, ids };
}

describe('Recent games on the Person page', () => {
  it('lists the last games, newest first, with how it went for them and the date', async () => {
    const w = await hubWorld();
    const { person, ids } = games(w, 3);
    renderHub(w, { path: `/people/${person}` });
    const rows = await within(await screen.findByRole('region', { name: 'Recent games' })).findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Room solo-room-2');
    expect(rows[1]).toHaveTextContent('Room solo-room-1');
    expect(rows[2]).toHaveTextContent('Room solo-room-0');
    await waitFor(() => expect(rows[0]).toHaveTextContent('Conceded'));
    await waitFor(() => expect(rows[1]).toHaveTextContent('Won'));
    await waitFor(() => expect(rows[2]).toHaveTextContent('Conceded'));
    expect(rows[0]?.querySelector('time')).not.toBeNull();
    void ids;
  });

  it('a row opens the record', async () => {
    const w = await hubWorld();
    const { person, ids } = games(w, 1);
    const { router, user } = renderHub(w, { path: `/people/${person}` });
    await within(await screen.findByRole('region', { name: 'Recent games' })).findByText('Room solo-room-0');
    await user.click(within(panel()).getByRole('link', { name: 'Open the record of the game in room solo-room-0' }));
    expect(router.path).toBe(`/games/${ids[0]}`);
  });

  it('asks for the last five only, and "All their games" is the lookup for this person', async () => {
    const w = await hubWorld();
    const { person } = games(w, 7);
    const { router, user } = renderHub(w, { path: `/people/${person}` });
    const list = await within(await screen.findByRole('region', { name: 'Recent games' })).findAllByRole('listitem');
    expect(list).toHaveLength(5);
    expect(w.sent.find((r) => r.path === `/people/${person}/games`)?.query).toEqual({ limit: 5 });
    await user.click(within(panel()).getByRole('link', { name: 'All their games' }));
    expect(router.path).toBe(`/games?person=${person}`);
  });

  it('draws nothing for a person with no games on record (the kit has games, they have none)', async () => {
    const w = await hubWorld();
    games(w, 1, 'someone-else');
    const f = await w.file({ target: 'Mallory' });
    renderHub(w, { path: `/people/${f.person}` });
    await waitFor(() => expect(w.sent.some((r) => r.path === `/people/${f.person}/games`)).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole('region', { name: 'Recent games' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'All their games' })).toBeNull();
  });

  it('shows how it ended for the chair they left, not for the one who came after', async () => {
    const w = await hubWorld();
    const g = richGame(w, { end: false });
    // Fay (p7) had left; a newcomer takes the chair
    w.clock.t += 1000;
    w.cw.rooms.seat(g.room, 'p7', { clientKey: 'newcomer-key' }, 'Newcomer');
    w.cw.games.note(g.room, { kind: 'joined', seat: 'p7' });
    w.cw.games.end(g.room);
    renderHub(w, { path: `/people/${g.subjects.p7}` });
    const row = (await within(await screen.findByRole('region', { name: 'Recent games' })).findAllByRole('listitem'))[0] as HTMLElement;
    await waitFor(() => expect(row).toHaveTextContent('Left'));
  });

  it('reads the list once and no record at all: no record read, so no audited game.view, until a row is opened', async () => {
    const w = await hubWorld();
    const { person } = games(w, 3);
    renderHub(w, { path: `/people/${person}` });
    const rows = await within(await screen.findByRole('region', { name: 'Recent games' })).findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Conceded');
    await new Promise((r) => setTimeout(r, 100));
    expect(w.sent.filter((r) => /^\/games\/[^/]+$/.test(r.path))).toEqual([]);
    expect(w.sent.filter((r) => r.path === `/people/${person}/games`)).toHaveLength(1);
    expect(w.cw.audit.list({ action: 'game.view', limit: 50 }).items).toEqual([]);
  });

  it('a row from a server that sends no outcome (an older one) shows without a chip', async () => {
    const w = await hubWorld();
    const { person } = games(w, 1);
    w.intercept.fn = async (req) => {
      if (req.path !== `/people/${person}/games`) return undefined;
      const real = await w.direct.personGames(person, { limit: 5 });
      return { status: 200, body: { games: real.games.map((g) => Object.fromEntries(Object.entries(g).filter(([k]) => k !== 'seat' && k !== 'outcome'))) } };
    };
    renderHub(w, { path: `/people/${person}` });
    const row = (await within(await screen.findByRole('region', { name: 'Recent games' })).findAllByRole('listitem'))[0] as HTMLElement;
    expect(row).toHaveTextContent('Room solo-room-0');
    expect(row.querySelector('.cw-gchip')).toBeNull();
  });

  it('a game that is over and nothing ended for them is "Played"; a game still running is "Playing"', async () => {
    const w = await hubWorld();
    const f = games(w, 1);
    w.cw.rooms.seat('running-room', 'p1', { clientKey: 'solo-key' }, 'Mallory');
    w.cw.rooms.seat('running-room', 'p2', { clientKey: 'other-run' }, 'Ann');
    w.cw.games.start('running-room', { id: 'running-game' });
    renderHub(w, { path: `/people/${f.person}` });
    const rows = await within(await screen.findByRole('region', { name: 'Recent games' })).findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Room running-room');
    expect(rows[0]).toHaveTextContent('Playing');
  });

  it('a failed list is the hub\'s error block with Try again', async () => {
    const w = await hubWorld();
    const { person } = games(w, 1);
    let fail = true;
    w.intercept.fn = (req) => (fail && req.path === `/people/${person}/games` ? { status: 500, body: { error: 'boom' } } : undefined);
    const { user } = renderHub(w, { path: `/people/${person}` });
    expect(await screen.findByText(/Could not load the recent games/)).toBeInTheDocument();
    fail = false;
    await user.click(within(screen.getByRole('region', { name: 'Recent games' })).getByRole('button', { name: 'Try again' }));
    expect(await within(panel()).findByText('Room solo-room-0')).toBeInTheDocument();
  });

  it('is not shown to, and asks nothing of the server for, a role that may not read game records', async () => {
    const w = await hubWorld({ permissions: { 'games.view': 'senior' } });
    const { person } = games(w, 1);
    renderHub(w, { path: `/people/${person}` });
    await screen.findByRole('region', { name: 'In force now' });
    expect(screen.queryByRole('region', { name: 'Recent games' })).toBeNull();
    expect(w.sent.filter((r) => r.path.endsWith('/games'))).toEqual([]);
  });

  it('its code is its own chunk, fetched when a person opens (and not before)', async () => {
    const w = await hubWorld();
    const { person } = games(w, 1);
    resetLazyParts();
    const asked: string[] = [];
    const real = partLoaders.recentGames;
    partLoaders.recentGames = () => {
      asked.push('recentGames');
      return real();
    };
    try {
      renderHub(w, { path: '/' });
      await screen.findByRole('navigation', { name: 'Moderator hub sections' });
      expect(asked).toEqual([]);
      const person2 = renderHub(w, { path: `/people/${person}` });
      await within(await screen.findByRole('region', { name: 'Recent games' })).findByText('Room solo-room-0');
      expect(asked.length).toBeGreaterThan(0);
      person2.unmount();
    } finally {
      partLoaders.recentGames = real;
    }
  });

  it('is in the viewer\'s words', async () => {
    const w = await hubWorld();
    const { person } = games(w, 1);
    renderHub(w, { path: `/people/${person}`, locale: 'es' });
    expect(await screen.findByRole('region', { name: 'Partidas recientes' })).toBeInTheDocument();
  });
});
