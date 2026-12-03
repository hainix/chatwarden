import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import { answerWith, at, fakeRecord, richGame, seat } from './gameFixtures.js';
import type { GameRecordView } from '../src/types.js';

// Fix round 1: names the server flags are hidden on the game screens like everywhere else, the game's own words for its reason codes and custom kinds, the "Chat captured" button's name, an erased writer, and the keys.
// Synthetic names only: zorbakKid and vlemmoKid are flagged by the test term list.

const BAD = 'zorbakKid';
const BAD2 = 'vlemmoKid';
const HIDDEN = 'Blocked words, hidden';
const leaks = (el: Element): boolean => /zorbakKid|vlemmoKid/.test(el.innerHTML);
const seatRow = (n: number): HTMLElement => within(screen.getByRole('list', { name: 'Seats in this game' })).getAllByRole('listitem')[n] as HTMLElement;
const timeline = (): HTMLElement => screen.getByRole('list', { name: 'Events in this game, oldest first' });

async function flaggedGame(o: { maskInHub?: boolean } = {}) {
  const w = await hubWorld(o.maskInHub === false ? { overrides: { names: { maskInHub: false } } } : {});
  const g = richGame(w, { handles: { p1: BAD, p2: BAD2 } });
  const r = renderHub(w, { path: `/games/${g.id}` });
  await screen.findByRole('list', { name: 'Seats in this game' });
  return { w, g, ...r };
}

describe('names the server flags are hidden on the game screens', () => {
  it('in the seats, the timeline, the vote block, the removal chip and the chat buttons: nothing of the name is on the page', async () => {
    const { container } = await flaggedGame();
    expect(leaks(container)).toBe(false);
    expect(within(seatRow(0)).getByText(HIDDEN)).toBeInTheDocument();
    expect(within(seatRow(1)).getByText(HIDDEN)).toBeInTheDocument();
    // sentences name them by the hidden label
    expect(within(timeline()).getByText(`${HIDDEN} was removed by vote.`)).toBeInTheDocument();
    expect(within(timeline()).getByText(`Vote to remove ${HIDDEN}`)).toBeInTheDocument();
    expect(screen.getByText(`Started by ${HIDDEN}.`, { exact: false })).toBeInTheDocument();
    // the host who removed a seat
    expect(screen.getByText(`Removed by host (${HIDDEN})`)).toBeInTheDocument();
    // not in the accessible names of the links and buttons either
    for (const el of container.querySelectorAll('[aria-label],[title]')) expect(/zorbakKid|vlemmoKid/.test(`${el.getAttribute('aria-label')} ${el.getAttribute('title')}`)).toBe(false);
  });

  it('the seat\'s own Show control shows that name there and nowhere else, and Hide takes it back', async () => {
    const { user, container } = await flaggedGame();
    const row = seatRow(0);
    await user.click(within(row).getByRole('button', { name: 'Show the hidden name' }));
    expect(within(row).getByText(BAD)).toBeInTheDocument();
    expect(within(timeline()).queryByText(new RegExp(BAD))).toBeNull();
    expect(container.innerHTML.includes(BAD2)).toBe(false);
    await user.click(within(row).getByRole('button', { name: 'Hide the name' }));
    expect(leaks(container)).toBe(false);
  });

  it('a name that is not flagged is as typed, with no Show control', async () => {
    const { container } = await flaggedGame();
    expect(within(seatRow(2)).getByText('Bea')).toBeInTheDocument();
    expect(within(seatRow(2)).queryByRole('button', { name: /name/ })).toBeNull();
    void container;
  });

  it('with names.maskInHub off the server flags nothing and the names are as typed', async () => {
    const { container } = await flaggedGame({ maskInHub: false });
    expect(within(seatRow(0)).getByText(BAD)).toBeInTheDocument();
    expect(screen.queryByText(HIDDEN)).toBeNull();
    expect(container.innerHTML).toContain(BAD2);
  });

  it('the chat a record captured: a flagged writer is hidden on their line, with the line\'s own Show; "Show blocked words" shows them all', async () => {
    const { user, container } = await flaggedGame();
    const removal = within(timeline()).getAllByRole('listitem').find((li) => li.textContent?.includes(`${HIDDEN} was removed by vote.`)) as HTMLElement;
    await user.click(within(removal).getByRole('button', { name: /^Chat captured/ }));
    await within(removal).findByText('bye then');
    expect(leaks(container)).toBe(false);
    const lines = within(removal).getAllByRole('listitem');
    const mine = lines.find((li) => li.textContent?.includes('gg everyone')) as HTMLElement;
    expect(within(mine).getByText(HIDDEN)).toBeInTheDocument();
    await user.click(within(mine).getByRole('button', { name: /^Show the hidden name/ }));
    expect(within(mine).getByText(BAD)).toBeInTheDocument();
    await user.click(within(removal).getByRole('checkbox', { name: 'Show hidden words and names' }));
    expect(container.innerHTML).toContain(BAD2);
  });

  it('a past holder the server flags is the hidden label in "Earlier:"', async () => {
    const w = await hubWorld();
    const record = fakeRecord({ seats: [seat('p1', { handle: 'Now', held: [{ person: 'ref_old', handle: BAD, until: at(100), handleFlagged: true }] })], events: [{ kind: 'out', seat: 'p1', reason: 'left', at: at(50) }] });
    answerWith(w, record);
    const { container } = renderHub(w, { path: `/games/${record.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    expect(screen.getByText(`Earlier: ${HIDDEN}, until`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(`${HIDDEN} left the game.`)).toBeInTheDocument();
    expect(leaks(container)).toBe(false);
  });

  it('a record from a server that flags nothing (an older one) is as typed', async () => {
    const w = await hubWorld();
    const record = fakeRecord({ seats: [seat('p1', { handle: BAD })] });
    answerWith(w, record);
    renderHub(w, { path: `/games/${record.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    expect(within(seatRow(0)).getByText(BAD)).toBeInTheDocument();
  });
});

describe('the captured chat of an erased writer', () => {
  it('is "Erased player" on the line, never a blank name', async () => {
    const w = await hubWorld();
    const record = fakeRecord({ seats: [seat('p1', { handle: 'Mallory' })], events: [{ kind: 'removed', seat: 'p1', how: 'host', snapshot: 'snap-e', at: at(5) }] });
    w.intercept.fn = (req) => {
      if (req.path === `/games/${record.id}`) return { status: 200, body: { game: record } };
      if (req.path === `/games/${record.id}/chat/snap-e`) {
        return {
          status: 200,
          body: { chat: { snapshot: 'snap-e', roomId: 'r', at: at(5), people: ['ref_p1'], lines: [{ lineId: '1', ts: at(4), seatId: 'p1', handle: 'Mallory', raw: 'hello', delivered: 'hello', blocked: false, audience: null, p: 0 }, { lineId: '2', ts: at(4), seatId: '', handle: '', raw: '[erased]', delivered: '[erased]', blocked: false, audience: null, p: null }] } },
        };
      }
      return undefined;
    };
    const { user } = renderHub(w, { path: `/games/${record.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    await user.click(screen.getByRole('button', { name: /^Chat captured/ }));
    const list = await screen.findByRole('list', { name: 'Chat lines' });
    const lines = within(list).getAllByRole('listitem');
    expect(lines[0]).toHaveTextContent('Mallory');
    expect(lines[1]?.querySelector('.cw-line-who')?.textContent).toBe('Erased player');
  });
});

describe('the game\'s own words', () => {
  const labels = { reasons: { abuse_chat: 'Abusive chat' }, kinds: { table_muted: '{seat} was muted by the table', round_reset: 'The round was reset', handed: '{seat} was handed the seat by {by}' } };
  const show = async (record: GameRecordView) => {
    const w = await hubWorld();
    answerWith(w, record);
    renderHub(w, { path: `/games/${record.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
  };
  const seats = [seat('p1', { handle: 'Mallory' }), seat('p2', { handle: 'Ann' })];

  it('a reason code is the game\'s label for it, and the code with spaces when there is none', async () => {
    await show(
      fakeRecord({
        labels,
        seats,
        events: [
          { kind: 'removed', seat: 'p2', how: 'host', by: 'p1', reason: 'abuse_chat', at: at(1) },
          { kind: 'removed', seat: 'p1', how: 'vote', reason: 'bad_manners', at: at(2) },
          { kind: 'vote_started', vote: 'v', starter: 'p1', target: 'p2', voters: ['p1'], reason: 'abuse_chat', at: at(3) },
          { kind: 'vote_ended', vote: 'v', result: 'failed', reason: 'not_enough', at: at(4) },
        ],
      }),
    );
    const text = timeline().textContent ?? '';
    expect(text).toContain('Reason: Abusive chat');
    expect(text).toContain('Reason: bad manners');
    expect(text).toContain('Reason: not enough');
    expect(text).not.toContain('abuse_chat');
  });

  it('a custom event reads as its label with {seat} and {by} filled in', async () => {
    await show(
      fakeRecord({
        labels,
        seats,
        events: [
          { kind: 'custom', id: 'table_muted', seat: 'p2', at: at(1) },
          { kind: 'custom', id: 'round_reset', at: at(2) },
          { kind: 'custom', id: 'handed', seat: 'p2', by: 'p1', at: at(3) },
          { kind: 'custom', id: 'undeclared_kind', seat: 'p1', at: at(4) },
        ],
      }),
    );
    const text = within(timeline()).getAllByRole('listitem').map((li) => li.textContent ?? '').join('|');
    expect(text).toContain('Ann was muted by the table');
    expect(text).toContain('The round was reset');
    expect(text).toContain('Ann was handed the seat by Mallory');
    expect(text).toContain('undeclared kind: Mallory');
  });

  it('a label cannot be a prototype property, and a placeholder with nobody to fill it is left out', async () => {
    await show(
      fakeRecord({
        labels: { reasons: {}, kinds: { by_only: 'Done by {by}.' } },
        seats,
        events: [
          { kind: 'removed', seat: 'p2', how: 'host', reason: 'constructor', at: at(1) },
          { kind: 'custom', id: 'by_only', seat: 'p1', at: at(2) },
          { kind: 'custom', id: 'constructor', at: at(3) },
        ],
      }),
    );
    const text = timeline().textContent ?? '';
    expect(text).toContain('Reason: constructor');
    expect(text).toContain('Done by.');
    expect(text).not.toContain('function');
  });

  it('a name inside a label is the hidden label for a flagged person', async () => {
    const w = await hubWorld();
    const record = fakeRecord({ labels, seats: [seat('p1', { handle: BAD, handleFlagged: true })], events: [{ kind: 'custom', id: 'table_muted', seat: 'p1', at: at(1) }] });
    answerWith(w, record);
    const { container } = renderHub(w, { path: `/games/${record.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    expect(screen.getByText(`${HIDDEN} was muted by the table`)).toBeInTheDocument();
    expect(leaks(container)).toBe(false);
  });
});

describe('"Chat captured"', () => {
  it('keeps its words open or shut, and its name says where in the game it was taken', async () => {
    const w = await hubWorld();
    const g = richGame(w);
    const { user } = renderHub(w, { path: `/games/${g.id}` });
    await screen.findByRole('list', { name: 'Seats in this game' });
    const buttons = screen.getAllByRole('button', { name: /^Chat captured/ });
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Chat captured at the vote on Ann', 'Chat captured at the removal of Ann', 'Chat captured at the removal of Cal']);
    for (const b of buttons) expect(b).toHaveTextContent(/^Chat captured$/);
    await user.click(buttons[1] as HTMLElement);
    expect(buttons[1]).toHaveAttribute('aria-expanded', 'true');
    expect(buttons[1]).toHaveTextContent(/^Chat captured$/);
    expect(buttons[1]?.getAttribute('aria-label')).toBe('Chat captured at the removal of Ann');
  });
});

describe('the seats', () => {
  it('two earlier holders who look alike do not share a key (no React warning)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const w = await hubWorld();
      const held = [
        { person: 'ref_a', handle: 'Same', until: at(100) },
        { person: 'ref_b', handle: 'Same', until: at(100) },
      ];
      const record = fakeRecord({ seats: [seat('p1', { handle: 'Now', held })] });
      answerWith(w, record);
      renderHub(w, { path: `/games/${record.id}` });
      await screen.findByRole('list', { name: 'Seats in this game' });
      await waitFor(() => expect(within(seatRow(0)).getAllByText(/^Earlier: Same/)).toHaveLength(2));
      expect(err.mock.calls.map((c) => String(c[0])).filter((m) => /same key|unique "key"/i.test(m))).toEqual([]);
    } finally {
      err.mockRestore();
    }
  });
});
