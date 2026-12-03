import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import { richGame } from './gameFixtures.js';

// The Game record screen over a game played on the real kit (`richGame`): the header, every seat with how it ended, the timeline with the vote as one block, the short drops folded, the chat captured at a removal.

async function open(w: Awaited<ReturnType<typeof hubWorld>>, id: string, extra: Parameters<typeof renderHub>[1] = {}) {
  const r = renderHub(w, { path: `/games/${id}`, ...extra });
  await screen.findByRole('heading', { name: 'Game record' });
  await screen.findByRole('list', { name: 'Seats in this game' });
  return r;
}
const seatRow = (name: string): HTMLElement => {
  const row = within(screen.getByRole('list', { name: 'Seats in this game' }))
    .getAllByRole('listitem')
    .find((li) => li.querySelector('.cw-gname')?.textContent === name);
  if (row === undefined) throw new Error(`no seat for ${name}`);
  return row;
};
const timeline = (): HTMLElement => screen.getByRole('list', { name: 'Events in this game, oldest first' });

describe('the Game record screen', () => {
  it('shows the room, its tags, when it started and ended and how long it lasted', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    const facts = screen.getByRole('group', { name: 'About this game' });
    expect(within(facts).getByText('Room ranked-room-7')).toBeInTheDocument();
    expect(within(facts).getByText('mode: ranked')).toBeInTheDocument();
    expect(within(facts).getByText(/^Started /)).toBeInTheDocument();
    expect(within(facts).getByText(/^Ended /)).toBeInTheDocument();
    expect(within(facts).getByText(/^Lasted /)).toBeInTheDocument();
    expect(screen.queryByText(/Cut short/)).toBeNull();
  });

  it('a game that is still running says so, and has no length', async () => {
    const w = await hubWorld();
    const g = richGame(w, { end: false });
    await open(w, g.id);
    const facts = screen.getByRole('group', { name: 'About this game' });
    expect(within(facts).getByText('Still running')).toBeInTheDocument();
    expect(within(facts).queryByText(/^Lasted /)).toBeNull();
    expect(within(facts).queryByText(/^Ended /)).toBeNull();
  });

  it('every seat has its chip: Won, Removed by vote, Bot playing (dropped), Removed by host (name), Timed out, Conceded, Left, Took the seat back, and Bot', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    const chip = (name: string): string[] => [...seatRow(name).querySelectorAll('.cw-gchip')].map((c) => c.textContent ?? '');
    expect(chip('Mallory')).toEqual(['Won']);
    expect(chip('Ann')).toEqual(['Removed by vote']);
    expect(chip('Bea')).toEqual(['Bot playing (dropped)']);
    expect(chip('Cal')).toEqual(['Removed by host (Mallory)']);
    expect(chip('Dev')).toEqual(['Timed out']);
    expect(chip('Eli')).toEqual(['Conceded']);
    expect(chip('Fay')).toEqual(['Left']);
    expect(chip('Gus')).toEqual(['Took the seat back']);
    expect(chip('Botty')).toEqual(['Bot']);
  });

  it('colours mean something: red for the two removals, yellow for the timeout, quiet for the rest, none for the winner', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    const tone = (name: string): string | null => seatRow(name).querySelector('.cw-gchip')?.getAttribute('data-tone') ?? null;
    const cls = (name: string): string => seatRow(name).querySelector('.cw-gchip')?.className ?? '';
    expect(cls('Ann')).toContain('cw-tag--bad');
    expect(cls('Cal')).toContain('cw-tag--bad');
    expect(cls('Dev')).toContain('cw-tag--warn');
    for (const name of ['Eli', 'Fay', 'Bea', 'Botty', 'Gus']) {
      expect(tone(name), name).toBe('quiet');
      expect(cls(name), name).toContain('cw-tag--idle');
    }
    expect(tone('Mallory')).toBe('plain');
    expect(cls('Mallory')).toContain('cw-tag--idle');
  });

  it("each person's seat has one quiet activity line: what was played, the waits, short drops", async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    const line = (name: string): string => seatRow(name).querySelector('.cw-gseat-act')?.textContent ?? '';
    expect(line('Mallory')).toMatch(/^Played .*Never kept the table waiting\./);
    expect(line('Cal')).toContain('2 short drops.');
    // a bot has no activity line
    expect(seatRow('Botty').querySelector('.cw-gseat-act')).toBeNull();
  });

  it('the timeline is oldest first and says what happened to whom', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    const text = within(timeline()).getAllByRole('listitem').map((li) => li.textContent ?? '');
    const order = ['Vote to remove Ann', 'Ann was removed by vote.', 'A bot took Bea\'s seat (they dropped).', 'Cal was removed by the host, Mallory.', 'Dev timed out.', 'Eli conceded.', 'Fay left the game.', 'Gus took the seat back.'];
    let from = -1;
    for (const want of order) {
      const i = text.findIndex((x, n) => n > from && x.includes(want));
      expect(i, want).toBeGreaterThan(from);
      from = i;
    }
  });

  it('a vote is ONE block: who started it, the target, the reason, every ballot and the result', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    const blocks = [...timeline().querySelectorAll('.cw-gvote')] as HTMLElement[];
    expect(blocks).toHaveLength(1);
    const block = within(blocks[0] as HTMLElement);
    expect(block.getByText('Vote to remove Ann')).toBeInTheDocument();
    expect(block.getByText('Passed')).toBeInTheDocument();
    expect(block.getByText(/Started by Mallory\./)).toBeInTheDocument();
    expect(block.getByText(/Reason: afk/)).toBeInTheDocument();
    const ballots = within(block.getByRole('list', { name: 'Ballots' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(ballots).toEqual(['MalloryFor', 'BeaFor', 'CalDid not vote']);
    // no loose ballot or "vote ended" lines beside the block
    expect(within(timeline()).queryByText(/voted for the removal|A vote ended/)).toBeNull();
  });

  it('the short drops fold into one line for the seat, never one line per drop, and the long ones stay out of it', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    expect(within(timeline()).getAllByText('Cal: 2 short drops.')).toHaveLength(1);
    expect(within(timeline()).queryByText(/lost connection|reconnected/)).toBeNull();
  });

  it('a long disconnect is its own events, with how long they were away', async () => {
    const w = await hubWorld();
    const g = richGame(w, { end: false });
    w.clock.t += 60_000;
    w.cw.games.note(g.room, { kind: 'disconnected', seat: 'p6' });
    w.clock.t += 200_000;
    w.cw.games.note(g.room, { kind: 'reconnected', seat: 'p6' });
    await open(w, g.id);
    expect(within(timeline()).getByText(/Eli lost connection\./)).toBeInTheDocument();
    expect(within(timeline()).getByText('Eli reconnected after 3m 20s.')).toBeInTheDocument();
  });

  it('"Chat captured" on a removal opens the snapshot the kit took then, drawn like the case\'s chat', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { user } = await open(w, g.id);
    const item = within(timeline()).getAllByRole('listitem').find((li) => li.textContent?.includes('Ann was removed by vote.')) as HTMLElement;
    expect(within(item).queryByText('bye then')).toBeNull();
    await user.click(within(item).getByRole('button', { name: /^Chat captured/ }));
    expect(await within(item).findByText('bye then')).toBeInTheDocument();
    expect(within(item).getByText('gg everyone')).toBeInTheDocument();
    // the button's words do not change; aria-expanded says it is open
    expect(within(item).getByRole('button', { name: /^Chat captured/ })).toHaveAttribute('aria-expanded', 'true');
    expect(within(item).getByRole('button', { name: /^Chat captured/ })).toHaveTextContent(/^Chat captured$/);
    await user.click(within(item).getByRole('button', { name: /^Chat captured/ }));
    expect(within(item).queryByText('bye then')).toBeNull();
    // the read is audited by the server (a game.view of the snapshot)
    expect(w.sent.filter((r) => r.path === `/games/${g.id}/chat/${g.snapshots.removed}`)).toHaveLength(1);
  });

  it("blocked words in the captured chat stay hidden until a moderator shows them, like the case's chat", async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { user } = await open(w, g.id);
    const item = within(timeline()).getAllByRole('listitem').find((li) => li.textContent?.includes('Ann was removed by vote.')) as HTMLElement;
    await user.click(within(item).getByRole('button', { name: /^Chat captured/ }));
    await within(item).findByText('bye then');
    expect(within(item).queryByText('you are all zorbak')).toBeNull();
    expect(within(item).getByText('Blocked words, hidden')).toBeInTheDocument();
    await user.click(within(item).getByRole('checkbox', { name: 'Show blocked words' }));
    expect(within(item).getByText('you are all zorbak')).toBeInTheDocument();
  });

  it('the vote block has its own "Chat captured" for the snapshot taken when the vote began', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { user } = await open(w, g.id);
    const block = timeline().querySelector('.cw-gvote') as HTMLElement;
    await user.click(within(block).getByRole('button', { name: /^Chat captured/ }));
    expect(await within(block).findByText('where did he go')).toBeInTheDocument();
    expect(w.sent.some((r) => r.path === `/games/${g.id}/chat/${g.snapshots.vote}`)).toBe(true);
  });

  it('seats open the Person page for a role that may read histories', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { router, user } = await open(w, g.id);
    await user.click(within(seatRow('Ann')).getByRole('link', { name: 'Ann' }));
    expect(router.path).toBe(`/people/${g.subjects.p2}`);
  });

  it('is read once, and it is the one audited read', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    expect(w.sent.filter((r) => r.path === `/games/${g.id}`)).toHaveLength(1);
    expect(w.cw.audit.list({ action: 'game.view', limit: 50 }).items).toHaveLength(1);
  });

  it('an unknown or purged game is the hub\'s own error block, with Try again', async () => {
    const w = await hubWorld();
    renderHub(w, { path: '/games/no-such-game' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the game record.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('goes back to the lookup', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { router, user } = await open(w, g.id);
    await user.click(screen.getByRole('link', { name: 'All games' }));
    expect(router.path).toBe('/games');
  });

  it('the evidence link carries the owner\'s name for it, and the game id as its ref', async () => {
    const w = await hubWorld({ overrides: { reporting: { evidenceUrl: 'https://replays.example.test/m/{ref}', evidenceLabel: 'Player logs' } } });
    const g = richGame(w);
    await open(w, g.id);
    const link = screen.getByRole('link', { name: g.id });
    expect(link).toHaveAttribute('href', `https://replays.example.test/m/${g.id}`);
    expect(link.parentElement).toHaveTextContent(`Player logs ${g.id}`);
  });

  it('with no evidence template there is no evidence row', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    await open(w, g.id);
    expect(document.querySelector('.cw-evidence')).toBeNull();
  });
});

describe('a role without games.view', () => {
  it('cannot open the record: the shell says so, and the hub asks the server for nothing', async () => {
    const w = await hubWorld({ permissions: { 'games.view': 'senior' } });
    const g = richGame(w);
    renderHub(w, { path: `/games/${g.id}` });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Game record' })).toBeNull());
    expect(w.sent.filter((r) => r.path.startsWith('/games'))).toEqual([]);
  });
});
