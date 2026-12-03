import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { endOfDay, startOfDay } from '../src/screens/Games.js';
import { renderHub } from './render.js';
import { DAY, hubWorld } from './world.js';
import type { HubWorld } from './world.js';
import { richGame, seatTable } from './gameFixtures.js';

// The Games lookup: a form (room, day range; a person arrives from the Person page), the search is an address, results are summaries that open the record.

const games = (w: Awaited<ReturnType<typeof hubWorld>>) => w.sent.filter((r) => r.method === 'GET' && r.path === '/games');
const list = (): HTMLElement => screen.getByRole('list', { name: 'Games found' });

async function twoGames() {
  const w = await hubWorld();
  const a = richGame(w, { id: 'game-a', room: 'room-a' });
  w.clock.t += 3 * DAY;
  const subjects = seatTable(w, 'room-b', 'other');
  const b = w.cw.games.start('room-b', { id: 'game-b' }) as string;
  w.clock.t += 60_000;
  return { w, a, b, subjects };
}

describe('the Games lookup', () => {
  it('lists the newest games first, as summaries that say the room, the time and the counts', async () => {
    const { w, a, b } = await twoGames();
    renderHub(w, { path: '/games' });
    const rows = within(await screen.findByRole('list', { name: 'Games found' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Room room-b');
    expect(rows[0]).toHaveTextContent('Still running');
    expect(rows[0]).toHaveTextContent('8 players');
    expect(rows[1]).toHaveTextContent('Room room-a');
    expect(rows[1]).toHaveTextContent('8 players');
    expect(rows[1]).toHaveTextContent('1 bot');
    expect(rows[1]).not.toHaveTextContent('Still running');
    expect(screen.getByText('2 games shown')).toBeInTheDocument();
    void a;
    void b;
  });

  it('a row opens the record', async () => {
    const { w, a } = await twoGames();
    const { router, user } = renderHub(w, { path: '/games' });
    await screen.findByRole('list', { name: 'Games found' });
    await user.click(screen.getByRole('link', { name: 'Open the record of the game in room room-a' }));
    expect(router.path).toBe(`/games/${a.id}`);
    await screen.findByRole('heading', { name: 'Game record' });
  });

  it('with no games on record it says so, without a search having been made', async () => {
    const w = await hubWorld();
    renderHub(w, { path: '/games' });
    expect(await screen.findByText('No games on record yet.')).toBeInTheDocument();
  });

  it('the first read has no filter and asks for 50', async () => {
    const { w } = await twoGames();
    renderHub(w, { path: '/games' });
    await screen.findByRole('list', { name: 'Games found' });
    expect(games(w)).toHaveLength(1);
    expect(games(w)[0]?.query).toEqual({ limit: 50 });
  });

  it('searching by room moves to an address and reads with the room; Clear returns to all', async () => {
    const { w } = await twoGames();
    const { router, user } = renderHub(w, { path: '/games' });
    await screen.findByRole('list', { name: 'Games found' });
    await user.type(screen.getByLabelText('Room id'), 'room-a');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(router.path).toBe('/games?room=room-a');
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(1));
    expect(games(w).at(-1)?.query).toEqual({ limit: 50, room: 'room-a' });
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(router.path).toBe('/games');
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(2));
  });

  it('a room with no games says no game matches (not that there are none at all)', async () => {
    const { w } = await twoGames();
    renderHub(w, { path: '/games?room=nowhere' });
    expect(await screen.findByText('No games match this search.')).toBeInTheDocument();
  });

  it('a room is trimmed, and a blank one is left out of the search', async () => {
    const { w } = await twoGames();
    const { router, user } = renderHub(w, { path: '/games' });
    await screen.findByRole('list', { name: 'Games found' });
    await user.type(screen.getByLabelText('Room id'), '   ');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(router.path).toBe('/games');
    await user.type(screen.getByLabelText('Room id'), '  room-a ');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(router.path).toBe('/games?room=room-a');
  });

  it('the days become the start of the first day and the end of the last, in the viewer\'s time zone, and filter the list', async () => {
    const { w, a } = await twoGames();
    const startedAt = w.cw.games.get(a.id)!.startedAt;
    const d = new Date(startedAt);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    renderHub(w, { path: `/games?from=${day}&to=${day}` });
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(1));
    expect(within(list()).getByText('Room room-a')).toBeInTheDocument();
    const q = games(w).at(-1)?.query as Record<string, number>;
    expect(Number(q.from)).toBe(startOfDay(day));
    expect(Number(q.to)).toBe(endOfDay(day));
    expect(Number(q.to) - Number(q.from)).toBeGreaterThanOrEqual(23 * 3_600_000);
    expect(Number(q.to)).toBeGreaterThanOrEqual(startedAt);
  });

  it('startOfDay and endOfDay bracket one local day', () => {
    expect(new Date(startOfDay('2026-12-03')).getHours()).toBe(0);
    expect(endOfDay('2026-12-03') + 1).toBe(startOfDay('2026-12-04'));
    expect(endOfDay('2026-12-31') + 1).toBe(startOfDay('2027-01-01'));
  });

  it('a first day after the last day is said so and nothing is asked', async () => {
    const { w } = await twoGames();
    renderHub(w, { path: '/games?from=2026-12-05&to=2026-12-01' });
    expect(await screen.findByRole('alert')).toHaveTextContent('The first day is after the last day.');
    expect(games(w)).toHaveLength(0);
  });

  it('the form takes the filters of the address (Back, a shared link)', async () => {
    const { w } = await twoGames();
    renderHub(w, { path: '/games?room=room-a&from=2026-12-01&to=2026-12-03' });
    await screen.findByRole('button', { name: 'Clear' });
    expect(screen.getByLabelText('Room id')).toHaveValue('room-a');
    expect(screen.getByLabelText('From')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('To')).toHaveValue('2026-12-03');
  });

  it('a person from the Person page shows as a chip, filters by their ref, and can be taken off', async () => {
    const { w, a } = await twoGames();
    const ref = a.subjects.p2 as string;
    const { router, user } = renderHub(w, { path: `/games?person=${ref}` });
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(1));
    expect(games(w).at(-1)?.query).toEqual({ limit: 50, person: ref });
    expect(screen.getByText(`Only games of person ${ref.slice(0, 8)}`)).toBeInTheDocument();
    // a search keeps the person
    await user.type(screen.getByLabelText('Room id'), 'room-a');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(router.path).toBe(`/games?room=room-a&person=${ref}`);
    await user.click(screen.getByRole('button', { name: 'Show every person' }));
    expect(router.path).toBe('/games?room=room-a');
  });

  it('a person nobody knows is "no games match", not an error', async () => {
    const { w } = await twoGames();
    renderHub(w, { path: '/games?person=p_unknownperson1' });
    expect(await screen.findByText('No games match this search.')).toBeInTheDocument();
  });

  it('a failed search is the error block with Try again', async () => {
    const { w } = await twoGames();
    let fail = true;
    w.intercept.fn = (req) => (fail && req.path === '/games' ? { status: 500, body: { error: 'boom' } } : undefined);
    const { user } = renderHub(w, { path: '/games' });
    expect(await screen.findByText(/Could not load the games/)).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Games found' })).toBeInTheDocument();
  });

  it('a full page says older games may be left out', async () => {
    const w = await hubWorld();
    w.intercept.fn = (req) =>
      req.path === '/games'
        ? { status: 200, body: { games: Array.from({ length: 50 }, (_, i) => ({ id: `g${i}`, roomId: `r${i}`, startedAt: 1, endedAt: 2, lastAt: 2, people: 2, bots: 0, events: 0, cut: false })) } }
        : undefined;
    renderHub(w, { path: '/games' });
    expect(await screen.findByText('Showing the newest 50. Narrow the search to see older ones.')).toBeInTheDocument();
    expect(screen.getByText('50 games shown')).toBeInTheDocument();
  });

  it('a cut record is marked, and a game with no bot says no bots', async () => {
    const w = await hubWorld();
    w.intercept.fn = (req) =>
      req.path === '/games' ? { status: 200, body: { games: [{ id: 'g1', roomId: 'r1', startedAt: 1, endedAt: 2, lastAt: 2, people: 1, bots: 0, events: 1, cut: true }] } } : undefined;
    renderHub(w, { path: '/games' });
    const row = within(await screen.findByRole('list', { name: 'Games found' })).getAllByRole('listitem')[0] as HTMLElement;
    expect(row).toHaveTextContent('Cut short');
    expect(row).toHaveTextContent('1 player');
    expect(row).toHaveTextContent('1 event');
    expect(row).not.toHaveTextContent('bot');
  });
});

/** A game on the record, so the server says it has games (`features.games`) and the hub draws the way to the lookup. */
function recorded(w: HubWorld): void {
  w.cw.rooms.seat('where-room', 'p1', { clientKey: 'where-key-1' }, 'Zorbak');
  w.cw.rooms.seat('where-room', 'p2', { clientKey: 'where-key-2' }, 'Vlemmo');
  w.cw.games.start('where-room', { id: 'where-game' });
}

describe('where the Games lookup is', () => {
  it('is in the Detailed rail for a role that holds games.view, and not for one that does not', async () => {
    const w = await hubWorld();
    recorded(w);
    const { unmount } = renderHub(w, { path: '/' });
    const rail = await screen.findByRole('navigation', { name: 'Moderator hub sections' });
    expect(within(rail).getByRole('link', { name: 'Games' })).toBeInTheDocument();
    unmount();
    const locked = await hubWorld({ permissions: { 'games.view': 'senior' } });
    recorded(locked);
    renderHub(locked, { path: '/' });
    const rail2 = await screen.findByRole('navigation', { name: 'Moderator hub sections' });
    expect(within(rail2).queryByRole('link', { name: 'Games' })).toBeNull();
  });

  it('is behind More in Simple, not in the main menu', async () => {
    const w = await hubWorld();
    recorded(w);
    const { user, router } = renderHub(w, { path: '/', mode: 'simple' });
    const nav = await screen.findByRole('navigation', { name: 'Moderator hub sections' });
    expect(within(nav).queryByRole('link', { name: 'Games' })).toBeNull();
    await user.click(within(nav).getByRole('button', { name: 'More' }));
    await user.click(within(nav).getByRole('link', { name: 'Games' }));
    expect(router.path).toBe('/games');
    await screen.findByRole('heading', { name: 'Games' });
    // the entry is lit while there, and an open record stays under More
    expect(within(nav).getByRole('button', { name: 'More' })).toHaveAttribute('data-current', 'true');
  });
});
