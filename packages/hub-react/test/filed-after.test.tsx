import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { absoluteTime } from '../src/format.js';
import { renderHub } from './render.js';
import { HOUR, hubWorld } from './world.js';
import type { HubWorld } from './world.js';

// A report the game's server filed after the room was gone (`cw.reports.submitAfter`): staff see "Filed after the game, {date}" with the room's own time. Nothing else changes: an ordinary report
// has no such line, an after-report with no saved chat shows the existing empty-excerpt line, and a server that sends no `filedAfter` (an older one) shows nothing.

const MARKER = /^Filed after the game, /;

/** File a report after the game: the people were never seated here, as for a game that kept only who they were. */
async function fileAfter(w: HubWorld, o: { roomAt?: number; room?: string; target?: string; reporter?: string } = {}) {
  const res = await w.cw.reports.submitAfter({
    roomId: o.room ?? 'room-gone',
    roomAt: o.roomAt ?? w.now() - 3 * HOUR,
    reporter: { clientKey: `key-reporter-${o.reporter ?? 'Ann'}`, handle: o.reporter ?? 'Ann' },
    target: { clientKey: `key-target-${o.target ?? 'Mallory'}`, handle: o.target ?? 'Mallory' },
  });
  if (!res.ok) throw new Error(`refused: ${res.refused}`);
  return res.reportId;
}
async function open(w: HubWorld, id: string, extra: Parameters<typeof renderHub>[1] = {}) {
  const r = renderHub(w, { path: `/reports/${id}`, ...extra });
  await screen.findByRole('tablist');
  return r;
}

describe('the case of a report filed after the game', () => {
  it('shows "Filed after the game" with the room time, in the facts of the case', async () => {
    const w = await hubWorld();
    const roomAt = w.now() - 3 * HOUR;
    const id = await fileAfter(w, { roomAt });
    await open(w, id);
    const facts = await screen.findByRole('group', { name: 'About this report' });
    expect(within(facts).getByText(`Filed after the game, ${absoluteTime(roomAt, 'en')}`)).toBeInTheDocument();
    // the ordinary "Filed ... ago" fact (when the report was made) stays beside it
    expect(within(facts).getByText(/^Filed (?!after)/)).toBeInTheDocument();
  });

  it('is not on an ordinary report', async () => {
    const w = await hubWorld();
    const f = await w.file({ target: 'Mallory', reporter: 'Ann' });
    await open(w, f.id);
    await screen.findByRole('group', { name: 'About this report' });
    expect(screen.queryByText(MARKER)).toBeNull();
    expect(document.body.textContent).not.toContain('after the game');
  });

  it('is shown once, not repeated in the tabs', async () => {
    const w = await hubWorld();
    const id = await fileAfter(w);
    await open(w, id);
    await screen.findByRole('group', { name: 'About this report' });
    expect(screen.getAllByText(MARKER)).toHaveLength(1);
  });

  it('an after-report with no saved chat shows the existing "no chat lines" line', async () => {
    const w = await hubWorld();
    const id = await fileAfter(w);
    await open(w, id);
    expect(await screen.findByText('No chat lines were saved with this report.')).toBeInTheDocument();
  });

  it('an after-report with a snapshot shows its lines like any report', async () => {
    const w = await hubWorld();
    w.cw.rooms.seat('room-snap', 'p1', { clientKey: 'key-reporter-Ann' }, 'Ann');
    w.cw.rooms.seat('room-snap', 'p2', { clientKey: 'key-target-Mallory' }, 'Mallory');
    w.cw.chat.accept('room-snap', 'p2', 'a line before the kick');
    const snapshotId = w.cw.evidence.snapshot('room-snap')!;
    w.cw.rooms.close('room-snap');
    const res = await w.cw.reports.submitAfter({
      roomId: 'room-snap',
      roomAt: w.now() - HOUR,
      reporter: { clientKey: 'key-reporter-Ann', handle: 'Ann' },
      target: { clientKey: 'key-target-Mallory', handle: 'Mallory' },
      snapshotId,
    });
    if (!res.ok) throw new Error('refused');
    await open(w, res.reportId);
    expect(await screen.findByText('a line before the kick')).toBeInTheDocument();
    expect(screen.getAllByText(MARKER)).toHaveLength(1);
  });

  it('a server that sends no filedAfter (an older one) shows nothing, and a null is nothing too', async () => {
    const w = await hubWorld();
    const id = await fileAfter(w);
    for (const body of [undefined, null] as const) {
      w.intercept.fn = async (req) => {
        if (req.method === 'GET' && req.path === `/reports/${id}`) {
          const real = await w.direct.getReport(id);
          const { filedAfter: _gone, ...rest } = real.report;
          void _gone;
          return { status: 200, body: { ...real, report: body === undefined ? rest : { ...rest, filedAfter: null } } };
        }
        return undefined;
      };
      const r = await open(w, id);
      await screen.findByRole('group', { name: 'About this report' });
      expect(screen.queryByText(MARKER)).toBeNull();
      r.unmount();
    }
  });

  it('a room time of 0 is a time, not "none"', async () => {
    const w = await hubWorld();
    const id = await fileAfter(w);
    w.intercept.fn = async (req) => {
      if (req.method === 'GET' && req.path === `/reports/${id}`) {
        const real = await w.direct.getReport(id);
        return { status: 200, body: { ...real, report: { ...real.report, filedAfter: 0 } } };
      }
      return undefined;
    };
    await open(w, id);
    expect(await screen.findByText(`Filed after the game, ${absoluteTime(0, 'en')}`)).toBeInTheDocument();
  });

  it('is in the words of the viewer: Spanish and Portuguese', async () => {
    for (const [locale, word] of [['es', 'Presentado después de la partida'], ['pt', 'Registrada depois da partida']] as const) {
      const w = await hubWorld();
      const roomAt = w.now() - 2 * HOUR;
      const id = await fileAfter(w, { roomAt });
      const r = await open(w, id, { locale });
      await waitFor(() => expect(screen.getByText(new RegExp(`^${word}, `))).toBeInTheDocument());
      expect(screen.queryByText(MARKER)).toBeNull();
      r.unmount();
    }
  });
});

describe('in Simple mode', () => {
  const card = () => screen.findByRole('region', { name: /^Case against / });

  it('the case card says it was filed after the game, once, with the room time', async () => {
    const w = await hubWorld();
    const roomAt = w.now() - 4 * HOUR;
    const id = await fileAfter(w, { roomAt });
    renderHub(w, { path: `/reports/${id}`, mode: 'simple' });
    const c = await card();
    expect(within(c).getByText(`Filed after the game, ${absoluteTime(roomAt, 'en')}`)).toBeInTheDocument();
    expect(screen.getAllByText(MARKER)).toHaveLength(1);
  });

  it('an ordinary case card does not', async () => {
    const w = await hubWorld();
    const f = await w.file({ target: 'Mallory', reporter: 'Ann' });
    renderHub(w, { path: `/reports/${f.id}`, mode: 'simple' });
    await card();
    expect(document.body.textContent).not.toContain('after the game');
  });

  it('the queue (the Open cases list) carries no such line: it is on the case only', async () => {
    const w = await hubWorld();
    await fileAfter(w);
    renderHub(w);
    const pane = await screen.findByRole('region', { name: 'Open cases' });
    await waitFor(() => expect(within(pane).getAllByRole('listitem').length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toContain('after the game');
  });
});
