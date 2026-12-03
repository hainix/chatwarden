import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QUICK_ACT_COOLDOWN_MS } from '../src/case/useQuickActions.js';
import type { TransportRequest } from '../src/transport.js';
import { advanceGuardTime, useExactGuardClock } from './guardTime.js';
import { renderHub } from './render.js';
import { MINUTE, hubWorld } from './world.js';
import type { HubWorld } from './world.js';

// The case's two game facts: the "Game record" link, and the "Activity check" in plain words (supports, doesn't support, still checking, unclear and why), in Detailed and on the Simple card. On the card a check that does not
// support the report makes the suggestion a one-tap dismissal with its reason, and a check that supports adds a line; pending and unclear change nothing, and nothing is sent by itself. Real kit, real routes.

useExactGuardClock();

const isDecide = (r: TransportRequest): boolean => r.method === 'POST' && /^\/reports\/[^/]+\/decide$/.test(r.path);
const decides = (w: HubWorld): TransportRequest[] => w.sent.filter(isDecide);
const pageHides = (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new Event('pagehide'));
    await Promise.resolve();
  });
beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

type Kind = 'contradicts' | 'idle' | 'idleAway' | 'left' | 'timedOut' | 'bot' | 'pending' | 'notTracked' | 'tooShort' | 'removed' | 'noGame' | 'plain' | 'away';

let n = 0;
/** One AFK report in a room of three, the game and the target's play being what `kind` says. */
async function afk(w: HubWorld, kind: Kind, reason: string | null = 'afk'): Promise<{ id: string; game: string | null; room: string }> {
  n += 1;
  const room = `afk-room-${n}`;
  const names = ['Zorbak', 'Vlemmo', 'Quissel'];
  names.forEach((name, i) => w.cw.rooms.seat(room, `p${i + 1}`, { clientKey: `afk-${n}-${i}` }, name));
  let game: string | null = null;
  if (kind !== 'noGame') {
    game = `game-${n}`;
    w.cw.games.start(room, { id: game, ...(kind === 'notTracked' ? {} : { activity: true }) });
    if (kind !== 'notTracked') w.cw.games.waiting(room, []);
  }
  const note = (e: Parameters<HubWorld['cw']['games']['note']>[1], after: number): void => {
    w.clock.t += after;
    w.cw.games.note(room, e);
  };
  switch (kind) {
    case 'contradicts':
      w.clock.t += 22 * MINUTE;
      break;
    case 'idle':
    case 'idleAway':
      w.clock.t += 5 * MINUTE;
      w.cw.games.waiting(room, ['p2']);
      if (kind === 'idleAway') note({ kind: 'disconnected', seat: 'p2' }, 30_000);
      w.clock.t += 250_000;
      if (kind === 'idleAway') note({ kind: 'reconnected', seat: 'p2' }, 0);
      w.cw.games.acted(room, 'p2');
      w.cw.games.waiting(room, []);
      w.clock.t += 5 * MINUTE;
      break;
    case 'away':
      w.clock.t += 5 * MINUTE;
      note({ kind: 'disconnected', seat: 'p2' }, 0);
      note({ kind: 'reconnected', seat: 'p2' }, 200_000);
      w.clock.t += 5 * MINUTE;
      break;
    case 'left':
      note({ kind: 'out', seat: 'p2', reason: 'left' }, 5 * MINUTE);
      break;
    case 'timedOut':
      note({ kind: 'out', seat: 'p2', reason: 'timed_out' }, 5 * MINUTE);
      break;
    case 'bot':
      note({ kind: 'bot_took_over', seat: 'p2', cause: 'left' }, 5 * MINUTE);
      break;
    case 'pending':
      w.clock.t += 10 * MINUTE;
      w.cw.games.waiting(room, ['p2']);
      w.clock.t += 20_000;
      break;
    case 'tooShort':
      w.clock.t += 60_000;
      break;
    case 'removed':
      note({ kind: 'removed', seat: 'p2', how: 'host', by: 'p1' }, 6 * MINUTE);
      break;
    default:
      w.clock.t += 10 * MINUTE;
  }
  const res = await w.cw.reports.submit({ roomId: room, reporterSeat: 'p1', targetSeat: 'p2', ...(reason === null ? {} : { reason }) });
  if (!res.ok) throw new Error(`refused: ${res.refused}`);
  return { id: res.reportId, game, room };
}

const facts = (): HTMLElement => screen.getByRole('group', { name: 'About this report' });
const checkLine = (): HTMLElement => screen.getByRole('group', { name: 'Activity check' });

async function detailed(w: HubWorld, id: string) {
  const r = renderHub(w, { path: `/reports/${id}` });
  await screen.findByRole('group', { name: 'About this report' });
  return r;
}

describe('Detailed: the Game record fact', () => {
  it('is a link among the facts, and opens the record', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { router, user } = await detailed(w, c.id);
    await user.click(within(facts()).getByRole('link', { name: 'Game record' }));
    expect(router.path).toBe(`/games/${c.game}`);
    await screen.findByRole('heading', { name: 'Game record' });
  });

  it('is not there for a report with no game', async () => {
    const w = await hubWorld();
    const f = await w.file({ reason: 'harassment' });
    await detailed(w, f.id);
    expect(within(facts()).queryByRole('link', { name: 'Game record' })).toBeNull();
  });

  it('is not there for a role that may not read game records', async () => {
    const w = await hubWorld({ permissions: { 'games.view': 'senior' } });
    const c = await afk(w, 'contradicts');
    await detailed(w, c.id);
    expect(within(facts()).queryByRole('link', { name: 'Game record' })).toBeNull();
    // the check is still a fact of the case; it just has no link
    expect(checkLine()).toHaveTextContent("Activity check: doesn't support the report.");
    expect(screen.queryByRole('link', { name: /game record/i })).toBeNull();
  });
});

describe('Detailed: the Activity check fact', () => {
  const words: Array<[Kind, string, string]> = [
    ['idle', 'Activity check: supports the report.', 'The table waited on them once for over a minute (4m 10s); connected the whole time.'],
    ['idleAway', 'Activity check: supports the report.', 'The table waited on them once for over a minute (4m 40s); disconnected for 4m 10s in total.'],
    ['away', 'Activity check: supports the report.', 'They were disconnected for 3m 20s in total.'],
    ['left', 'Activity check: supports the report.', 'They left the game.'],
    ['timedOut', 'Activity check: supports the report.', 'They timed out of the game.'],
    ['bot', 'Activity check: supports the report.', 'They left the game.'],
    ['contradicts', "Activity check: doesn't support the report.", 'Over 22 minutes of play they never kept the table waiting a minute and stayed connected.'],
    ['pending', 'Activity check: still checking (ready in about a minute).', ''],
    ['notTracked', 'Activity check: unclear.', "This game doesn't record activity, so it can't confirm either way."],
    ['tooShort', 'Activity check: unclear.', 'They played too briefly to judge.'],
    ['removed', 'Activity check: unclear.', 'They were removed from the game; see the game record.'],
    ['noGame', 'Activity check: unclear.', 'No game record for this report.'],
  ];
  it.each(words)('%s', async (kind, head, body) => {
    const w = await hubWorld();
    const c = await afk(w, kind);
    await detailed(w, c.id);
    const line = checkLine();
    expect(line).toHaveTextContent(head);
    if (body !== '') expect(line).toHaveTextContent(body);
    // the line is words only: the way to the record is the one "Game record" link among the facts
    expect(line.textContent).toBe(`${head}${body === '' ? '' : ` ${body}`}`);
    expect(within(line).queryByRole('link')).toBeNull();
    expect(screen.queryAllByRole('link', { name: /game record/i })).toHaveLength(c.game === null ? 0 : 1);
  });

  it('the one link to the record is the Game record fact, whenever there is a game, and there is none otherwise', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'notTracked');
    const { router, user } = await detailed(w, c.id);
    expect(screen.getAllByRole('link', { name: /game record/i })).toHaveLength(1);
    await user.click(within(facts()).getByRole('link', { name: 'Game record' }));
    expect(router.path).toBe(`/games/${c.game}`);
    cleanup();
    const d = await afk(w, 'noGame');
    await detailed(w, d.id);
    expect(screen.queryByRole('link', { name: /game record/i })).toBeNull();
    expect(checkLine()).toHaveTextContent('No game record for this report.');
  });

  it('a report under a reason with no check has none', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts', 'harassment');
    await detailed(w, c.id);
    expect(screen.queryByRole('group', { name: 'Activity check' })).toBeNull();
    // it still cites the game
    expect(within(facts()).getByRole('link', { name: 'Game record' })).toBeInTheDocument();
  });

  it('a pending check with a further time says how long, and one a newer kit words differently is still a sentence', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    w.intercept.fn = async (req) => {
      if (req.method === 'GET' && req.path === `/reports/${c.id}`) {
        const real = await w.direct.getReport(c.id);
        return { status: 200, body: { ...real, report: { ...real.report, activityCheck: { ...real.report.activityCheck, verdict: 'pending', why: 'checking', settleAt: w.now() + 5 * MINUTE } } } };
      }
      return undefined;
    };
    await detailed(w, c.id);
    expect(checkLine()).toHaveTextContent('Activity check: still checking (ready in about 5m).');
  });

  it('a pending check is read once more when it is due, and the card then shows the answer', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    let reads = 0;
    w.intercept.fn = async (req) => {
      if (req.method !== 'GET' || req.path !== `/reports/${c.id}`) return undefined;
      reads += 1;
      const real = await w.direct.getReport(c.id);
      if (reads > 1) return { status: 200, body: real };
      return { status: 200, body: { ...real, report: { ...real.report, activityCheck: { ...real.report.activityCheck, verdict: 'pending', why: 'checking', settleAt: w.now() + 300 } } } };
    };
    await detailed(w, c.id);
    expect(checkLine()).toHaveTextContent('still checking');
    await waitFor(() => expect(checkLine()).toHaveTextContent("doesn't support the report"), { timeout: 3000 });
    expect(reads).toBe(2);
    // one timer for one time: nothing reads it again
    await new Promise((r) => setTimeout(r, 900));
    expect(reads).toBe(2);
  });

  it('a check that stays pending past its time is read once for that time, not in a loop, and the timer goes with the page', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    let reads = 0;
    w.intercept.fn = async (req) => {
      if (req.method !== 'GET' || req.path !== `/reports/${c.id}`) return undefined;
      reads += 1;
      const real = await w.direct.getReport(c.id);
      return { status: 200, body: { ...real, report: { ...real.report, activityCheck: { ...real.report.activityCheck, verdict: 'pending', why: 'checking', settleAt: w.now() + 200 } } } };
    };
    const r = await detailed(w, c.id);
    await waitFor(() => expect(reads).toBe(2), { timeout: 3000 });
    await new Promise((res) => setTimeout(res, 700));
    expect(reads).toBe(2);
    r.unmount();
    const before = reads;
    await new Promise((res) => setTimeout(res, 400));
    expect(reads).toBe(before);
  });

  it('a settled check sets no timer', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    await detailed(w, c.id);
    const n = w.sent.filter((r) => r.path === `/reports/${c.id}`).length;
    await new Promise((res) => setTimeout(res, 700));
    expect(w.sent.filter((r) => r.path === `/reports/${c.id}`)).toHaveLength(n);
  });

  it('a server that sends no activityCheck (an older one) shows nothing', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    w.intercept.fn = async (req) => {
      if (req.method === 'GET' && req.path === `/reports/${c.id}`) {
        const real = await w.direct.getReport(c.id);
        const { activityCheck: _a, game: _g, ...rest } = real.report;
        void _a;
        void _g;
        return { status: 200, body: { ...real, report: rest } };
      }
      return undefined;
    };
    await detailed(w, c.id);
    expect(screen.queryByRole('group', { name: 'Activity check' })).toBeNull();
    expect(within(facts()).queryByRole('link', { name: 'Game record' })).toBeNull();
  });

  it('is in the words of the viewer: Spanish and Portuguese', async () => {
    for (const [locale, head] of [['es', 'Comprobaci\u00f3n de actividad: no respalda el reporte.'], ['pt', 'Verifica\u00e7\u00e3o de atividade: n\u00e3o apoia a den\u00fancia.']] as const) {
      const w = await hubWorld();
      const c = await afk(w, 'contradicts');
      const r = renderHub(w, { path: `/reports/${c.id}`, locale });
      await waitFor(() => expect(screen.getByText(head)).toBeInTheDocument());
      r.unmount();
    }
  });
});

// ---- Simple ----

async function card(w: HubWorld, id: string) {
  const r = renderHub(w, { path: `/reports/${id}`, mode: 'simple' });
  await screen.findByRole('region', { name: /^Case against / });
  await within(await screen.findByRole('region', { name: 'Decision' })).findByRole('button', { name: /^No action needed/ });
  w.clock.t += QUICK_ACT_COOLDOWN_MS + 1;
  return r;
}
const decision = (): HTMLElement => screen.getByRole('region', { name: 'Decision' });

describe('Simple: the card', () => {
  it('has a quiet line for the game record and the check', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { router, user } = await card(w, c.id);
    const region = screen.getByRole('region', { name: /^Case against / });
    expect(within(region).getByText("Activity check: doesn't support the report.", { exact: false })).toBeInTheDocument();
    expect(within(region).getAllByRole('link', { name: /game record/i })).toHaveLength(1);
    await user.click(within(region).getByRole('link', { name: 'Game record' }));
    expect(router.path).toBe(`/games/${c.game}`);
  });

  it('a report with no game has no game line', async () => {
    const w = await hubWorld();
    const f = await w.file({ reason: 'harassment' });
    await card(w, f.id);
    expect(screen.queryByRole('link', { name: 'Game record' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Activity check' })).toBeNull();
  });

  it("when the record shows they were playing the suggestion is one tap: No action needed, with the record's reason", async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    await card(w, c.id);
    expect(within(decision()).getByText("The game's activity record shows they were playing")).toBeInTheDocument();
    const buttons = within(decision()).getAllByRole('button').map((b) => b.textContent);
    expect(buttons.filter((b) => b?.startsWith('No action needed'))).toHaveLength(1);
    const primary = within(decision()).getByRole('button', { name: /^No action needed/ });
    expect(primary).toHaveClass('cw-btn--primary');
    // the ladder's step and the warning are not offered beside it
    expect(within(decision()).queryByRole('button', { name: /Warn|Restrict|Ban/ })).toBeNull();
    expect(within(decision()).getByRole('button', { name: /Something else/ })).not.toHaveClass('cw-btn--primary');
  });

  it('nothing is sent until it is tapped; the tap sends the ordinary dismissal with that reason, and it counts against the reporter like any other', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { user } = await card(w, c.id);
    expect(decides(w)).toHaveLength(0);
    await user.click(within(decision()).getByRole('button', { name: /^No action needed/ }));
    await pageHides();
    expect(decides(w)).toHaveLength(1);
    expect(decides(w)[0]!.body).toEqual({ verdict: 'no_action', actions: [], reason: "The game's activity record shows they were playing" });
    const report = w.cw.reports.get(c.id)!;
    expect(report.status).toBe('dismissed');
    expect(report.badFaith).toBe(false);
    expect(report.modNote).toBe("The game's activity record shows they were playing");
    expect(w.cw.reports.reporterRecord(report.reporterPerson!).dismissed).toBe(1);
  });

  it('key 1 and key 2 both send that dismissal; key 3 does nothing', async () => {
    for (const key of ['1', '2'] as const) {
      const w = await hubWorld();
      const c = await afk(w, 'contradicts');
      const { user } = await card(w, c.id);
      await user.keyboard(key);
      await pageHides();
      expect(decides(w), key).toHaveLength(1);
      expect(decides(w)[0]!.body).toMatchObject({ verdict: 'no_action', reason: "The game's activity record shows they were playing" });
      cleanup();
    }
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { user } = await card(w, c.id);
    await user.keyboard('3');
    await pageHides();
    expect(decides(w)).toHaveLength(0);
  });

  it('a check that supports the report adds one line, and keeps the ladder\'s own suggestion and buttons', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'left');
    await card(w, c.id);
    expect(within(decision()).getByText("The game's activity record supports this report.")).toBeInTheDocument();
    // the plain "No action needed" stays the second button, as it was
    expect(within(decision()).getByRole('button', { name: /^No action needed/ })).not.toHaveClass('cw-btn--primary');
    expect(within(decision()).queryByText("The game's activity record shows they were playing")).toBeNull();
  });

  it.each(['pending', 'notTracked', 'tooShort', 'removed', 'noGame'] as const)('%s changes nothing: no extra line, the plain dismissal stays plain', async (kind) => {
    const w = await hubWorld();
    const c = await afk(w, kind);
    const { user } = await card(w, c.id);
    expect(within(decision()).queryByText(/activity record/)).toBeNull();
    await user.click(within(decision()).getByRole('button', { name: /^No action needed/ }));
    await pageHides();
    expect(decides(w)[0]!.body).toEqual({ verdict: 'no_action', actions: [] });
  });

  it('a report under a reason with no check is the card as it was', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts', 'harassment');
    const { user } = await card(w, c.id);
    expect(within(decision()).queryByText(/activity record/)).toBeNull();
    await user.click(within(decision()).getByRole('button', { name: /^No action needed/ }));
    await pageHides();
    expect(decides(w)[0]!.body).toEqual({ verdict: 'no_action', actions: [] });
  });

  it('a check that says "contradicts" for a reason that is not "they were playing" is read as unclear', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    w.intercept.fn = async (req) => {
      if (req.method === 'GET' && req.path === `/reports/${c.id}`) {
        const real = await w.direct.getReport(c.id);
        return { status: 200, body: { ...real, report: { ...real.report, activityCheck: { ...real.report.activityCheck, why: 'idle' } } } };
      }
      return undefined;
    };
    await card(w, c.id);
    expect(within(decision()).queryByText("The game's activity record shows they were playing")).toBeNull();
  });

  it('Detailed keeps the ladder\'s own suggestion and keys even when the check does not support the report', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { user } = await detailed(w, c.id);
    await within(screen.getByRole('region', { name: 'Decision' })).findByRole('button', { name: /^Nothing wrong here/ });
    expect(screen.queryByText("The game's activity record shows they were playing")).toBeNull();
    w.clock.t += QUICK_ACT_COOLDOWN_MS + 1;
    await user.keyboard('2');
    await pageHides();
    expect(decides(w).every((r) => !JSON.stringify(r.body).includes('activity record'))).toBe(true);
  });

  it('is in the viewer\'s words, and the reason it sends is too', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { user } = renderHub(w, { path: `/reports/${c.id}`, mode: 'simple', locale: 'es' });
    await screen.findByText('El registro de actividad de la partida muestra que estaba jugando');
    w.clock.t += QUICK_ACT_COOLDOWN_MS + 1;
    await user.keyboard('1');
    await pageHides();
    expect(decides(w)[0]!.body).toMatchObject({ reason: 'El registro de actividad de la partida muestra que estaba jugando' });
  });
});

// Final review U1: a check that settles to "does not support" changes what key 1, Ctrl+Enter and the primary button send (the one-tap dismissal in place of the ladder's step). The quick-act wait starts again, as it
// does when the AI's suggestion appears, so a tap meant for the ladder's step cannot land on the dismissal.
describe('Simple: the wait starts again when a pending check settles to "does not support"', () => {
  /** The first read of the case says "checking"; the next reads say what the kit settled it to. */
  function pendingThen(w: HubWorld, id: string, settled: 'real' | 'supports' = 'real') {
    let reads = 0;
    w.intercept.fn = async (req) => {
      if (req.method !== 'GET' || req.path !== `/reports/${id}`) return undefined;
      reads += 1;
      const real = await w.direct.getReport(id);
      if (reads > 1) {
        return settled === 'real' ? { status: 200, body: real } : { status: 200, body: { ...real, report: { ...real.report, activityCheck: { ...real.report.activityCheck, verdict: 'supports', why: 'idle' } } } };
      }
      return { status: 200, body: { ...real, report: { ...real.report, activityCheck: { ...real.report.activityCheck, verdict: 'pending', why: 'checking', settleAt: w.now() + 300 } } } };
    };
  }
  /** How many decisions have been sent (a decision is held for its Undo; the page hiding sends it). */
  const sent = async (w: HubWorld): Promise<number> => {
    await pageHides();
    return decides(w).length;
  };

  it('an immediate key 1 after the flip is refused by the wait, and works once it has passed', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    pendingThen(w, c.id);
    const { user } = await card(w, c.id);
    // the card is old enough for the ladder's step; the check is still pending
    expect(within(decision()).queryByText("The game's activity record shows they were playing")).toBeNull();
    await waitFor(() => expect(within(decision()).getByText("The game's activity record shows they were playing")).toBeInTheDocument(), { timeout: 3000 });
    await user.keyboard('1');
    expect(await sent(w)).toBe(0);
    advanceGuardTime(QUICK_ACT_COOLDOWN_MS - 1);
    await user.keyboard('1');
    expect(await sent(w)).toBe(0);
    advanceGuardTime(1);
    await user.keyboard('1');
    expect(await sent(w)).toBe(1);
    expect(decides(w)[0]!.body).toMatchObject({ verdict: 'no_action', reason: "The game's activity record shows they were playing" });
  });

  it('Ctrl+Enter is held by the same wait', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    pendingThen(w, c.id);
    const { user } = await card(w, c.id);
    await waitFor(() => expect(within(decision()).getByText("The game's activity record shows they were playing")).toBeInTheDocument(), { timeout: 3000 });
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await sent(w)).toBe(0);
    advanceGuardTime(QUICK_ACT_COOLDOWN_MS + 1);
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await sent(w)).toBe(1);
  });

  it('a check that settles to supports does not change what the keys send, so the wait is not started again', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    pendingThen(w, c.id, 'supports');
    const { user } = await card(w, c.id);
    await waitFor(() => expect(within(decision()).getByText("The game's activity record supports this report.")).toBeInTheDocument(), { timeout: 3000 });
    await user.keyboard('1');
    expect(await sent(w)).toBe(1);
  });

  it('a case that is already "does not support" when it opens has the ordinary wait, once', async () => {
    const w = await hubWorld();
    const c = await afk(w, 'contradicts');
    const { user } = await card(w, c.id);
    await user.keyboard('1');
    expect(await sent(w)).toBe(1);
  });
});
