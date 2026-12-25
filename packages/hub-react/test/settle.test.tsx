import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import type { HubWorld, WorldOptions } from './world.js';

// Automatic settling in the hub, on the real routes and the real kit: the owner's switches in Settings > AI, the list of what closed by itself, and giving one back to people.

afterEach(() => cleanup());

const world = (o: WorldOptions = {}): Promise<HubWorld> => hubWorld({ role: 'owner', actor: 'owen@example.test', settle: { record: true }, ...o });
const panel = async () => (await screen.findByRole('heading', { name: 'Reports closed automatically' })).closest('section, .cw-panel') as HTMLElement;
const settled = async (w: HubWorld): Promise<string> => {
  const r = await w.file({ reason: 'afk' } as never);
  const id = (r as { id: string }).id;
  const row = { reportId: id, lane: 'record', rule: 'repeat', state: 'settled', code: null, at: w.clock.now(), readId: null, secondReadId: null, changedAt: null, changedBy: null, owed: false } as const;
  expect(w.store.settleReport!(row, { actor: 'auto:record', note: 'Filed automatically: nothing was done to the player' })).toBe(true);
  return id;
};

describe('the switches', () => {
  it('the owner turns a lane on in one click, and pauses and resumes it', async () => {
    const w = await world();
    const { user } = renderHub(w, { path: '/settings/ai' });
    const p = within(await panel());
    const seg = within(await p.findByRole('group', { name: 'From the game record' }));
    expect(seg.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(seg.getByRole('button', { name: 'On' }));
    await waitFor(() => expect(seg.getByRole('button', { name: 'On' })).toHaveAttribute('aria-pressed', 'true'));
    expect(w.cw.settle.status().lanes[0]).toMatchObject({ mode: 'on' });
    expect(p.getByText(/0 closed, 0 checked by a person, 0 missed/)).toBeInTheDocument();
    await user.click(p.getByRole('button', { name: 'Pause' }));
    expect(await p.findByText('Paused. Every report goes to the queue.')).toBeInTheDocument();
    await user.click(p.getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(w.cw.settle.status().lanes[0]?.paused).toBeNull());
  });

  it('says why the AI lane cannot be turned on yet', async () => {
    const w = await world({ ai: { level: 1 }, settle: { ai: true } });
    const { user } = renderHub(w, { path: '/settings/ai' });
    const p = within(await panel());
    await user.click(within(await p.findByRole('group', { name: 'From two AI reads' })).getByRole('button', { name: 'On' }));
    expect(await p.findByRole('alert')).toHaveTextContent('after a trial');
    expect(w.cw.settle.status().lanes[0]?.mode).toBe('off');
  });

  it('a moderator sees where it stands and no switch', async () => {
    const w = await world({ role: 'moderator' });
    w.cw.settle.set('record', 'on', 'owen');
    renderHub(w, { path: '/settings/ai' });
    const p = within(await panel());
    expect(await p.findByText('On')).toBeInTheDocument();
    expect(p.queryByRole('button')).toBeNull();
  });

  it('nothing is there when the server has none', async () => {
    const w = await world({ settle: undefined });
    renderHub(w, { path: '/settings/ai' });
    await screen.findByRole('heading', { level: 2, name: 'AI' });
    await screen.findByRole('heading', { name: 'AI level' }).catch(() => null);
    expect(screen.queryByText('Reports closed automatically')).toBeNull();
    expect(w.sent.some((r) => r.path === '/settle')).toBe(false);
  });
});

describe('what closed by itself', () => {
  it('is one more choice in the reports list, and only when the server settles', async () => {
    const w = await world();
    await settled(w);
    const { user } = renderHub(w, { path: '/reports' });
    await user.click(await screen.findByRole('button', { name: 'Automatic' }));
    await waitFor(() => expect(w.sent.some((r) => r.path === '/reports' && r.query?.settled === '1')).toBe(true));
    expect(await screen.findByRole('list', { name: 'Reported people' })).toBeInTheDocument();
    cleanup();
    renderHub(await world({ settle: undefined }), { path: '/reports' });
    await screen.findByRole('button', { name: 'Dismissed' });
    expect(screen.queryByRole('button', { name: 'Automatic' })).toBeNull();
  });

  it('the case says nobody judged it, and one click gives it back to people', async () => {
    const w = await world({ role: 'moderator' });
    const id = await settled(w);
    const { user } = renderHub(w, { path: `/reports/${id}` });
    expect(await screen.findByText(/^Closed automatically/)).toBeInTheDocument();
    expect(screen.queryByText(/auto:record/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(w.cw.reports.get(id)?.status).toBe('open'));
    await waitFor(() => expect(screen.queryByText(/^Closed automatically/)).toBeNull());
  });
});
