import { act, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NOTICE_WORDS } from '@chatwarden/core/notice-copy';
import { emptyForm, explainOf, newDraft, toInput } from '../src/decision.js';
import type { DecisionForm, Draft } from '../src/decision.js';
import { decideOp } from '../src/preview/ops.js';
import type { TransportRequest } from '../src/transport.js';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import type { HubWorld, RichLine } from './world.js';

// What the player is told happened (0.4.0, Moxgate mod feedback: "if I change it to a warning it just says the player sees what rule they broke and im not sure how clear that
// always is"). The hub works out the default from the report's reason, shows it in "What the player sees", lets the moderator pick another in the full editor, and always
// sends the one it showed, so the preview and the notice cannot differ.

const TARGET = 'P-target';
const REPORTER = 'P-reporter';
const ctx = { reasonId: 'afk', target: TARGET };
const draft = (over: Partial<Draft> = {}): Draft => ({ ...newDraft('a1', TARGET, 6), what: 'warning:null', ...over });
const form = (over: Partial<DecisionForm> = {}): DecisionForm => ({ ...emptyForm(), verdict: 'fair', reason: 'left', actions: [draft()], ...over });
const o = { target: TARGET, reporter: REPORTER, lineOf: () => null, order: [] as string[] };

describe('explainOf: the explanation an action sends', () => {
  it('follows the report while the moderator has not chosen', () => {
    expect(explainOf(draft(), ctx)).toBe('afk');
    expect(explainOf(draft(), { reasonId: 'harassment', target: TARGET })).toBe('harassment');
    expect(explainOf(draft(), { reasonId: 'other', target: TARGET })).toBeNull();
    expect(explainOf(draft(), { reasonId: null, target: TARGET })).toBeNull();
  });
  it('the reporter, acted on under CR 8, gets the false-report line; anyone else under another rule none', () => {
    expect(explainOf(draft({ person: REPORTER, rule: '8' }), ctx)).toBe('false_report');
    expect(explainOf(draft({ person: REPORTER, rule: '2' }), ctx)).toBeNull();
  });
  it("the moderator's choice wins; '' is none; an unknown value is none", () => {
    expect(explainOf(draft({ explain: 'griefing' }), ctx)).toBe('griefing');
    expect(explainOf(draft({ explain: '' }), ctx)).toBeNull();
    expect(explainOf(draft({ explain: 'zorbak' }), ctx)).toBeNull();
  });
  it('no rule chosen yet, or no rule covers it: the reason still decides for the person reported', () => {
    expect(explainOf(draft({ rule: '' }), ctx)).toBe('afk');
    expect(explainOf(draft({ rule: 'uncovered' }), ctx)).toBe('afk');
  });
});

describe('decideOp and toInput carry it', () => {
  it('the preview plans the same explanation the request sends', () => {
    const op = decideOp(form(), { ...o, reasonId: 'afk' }) as { actions: Array<{ explain?: string }> };
    expect(op.actions[0]?.explain).toBe('afk');
    expect(toInput(form(), 'play', ctx).actions[0]?.explain).toBe('afk');
  });
  it('none is sent as null on purpose (the server would otherwise pick its default), and the preview plans none', () => {
    const f = form({ actions: [draft({ explain: '' })] });
    expect(toInput(f, 'play', ctx).actions[0]?.explain).toBeNull();
    expect(decideOp(f, { ...o, reasonId: 'afk' }) as object).toMatchObject({ actions: [{ person: TARGET }] });
    expect(Object.hasOwn((decideOp(f, { ...o, reasonId: 'afk' }) as { actions: object[] }).actions[0] as object, 'explain')).toBe(false);
  });
  it('a note sends nothing to the player, so it carries no explanation', () => {
    const f = form({ actions: [draft({ what: 'note:null' })] });
    expect(toInput(f, 'play', ctx).actions[0]).not.toHaveProperty('explain');
  });
  it('without the report context the request leaves it to the server (an older caller is unchanged)', () => {
    expect(toInput(form(), 'play').actions[0]).not.toHaveProperty('explain');
  });
});

const SILENT: RichLine[] = [{ who: 'reporter', text: 'he left the match' }];
const HELLO: RichLine[] = [
  { who: 'reporter', text: 'good game everyone' },
  { who: 'target', text: 'Hello' },
];
const isDecide = (r: TransportRequest): boolean => r.method === 'POST' && /^\/reports\/[^/]+\/decide$/.test(r.path);
const decides = (w: HubWorld): TransportRequest[] => w.sent.filter(isDecide);
const panel = (): HTMLElement => screen.getByRole('region', { name: 'Decision' });
const sendNow = (): Promise<void> =>
  act(async () => {
    window.dispatchEvent(new Event('pagehide'));
    await Promise.resolve();
  });
async function openDetailed(w: HubWorld, id: string) {
  const r = renderHub(w, { path: `/reports/${id}` });
  await screen.findByRole('heading', { level: 2, name: /report against/ });
  await within(await screen.findByRole('region', { name: 'Decision' })).findByRole('radio', { name: 'Fair' });
  return r;
}
async function decideFair(user: ReturnType<typeof renderHub>['user']): Promise<void> {
  await user.click(within(panel()).getByRole('radio', { name: 'Fair' }));
  await user.type(within(panel()).getByRole('textbox', { name: 'Reason' }), 'Left the game.');
  await user.click(within(panel()).getByRole('button', { name: 'Decide' }));
  await sendNow();
}

describe('the case screen', () => {
  it('the Moxgate case: an AFK report previews what happened, the editor offers the choice, and the player gets what was previewed', async () => {
    const w = await hubWorld();
    const f = await w.fileRich({ lines: SILENT, reason: 'afk', cite: 6 });
    const { user } = await openDetailed(w, f.id);
    await user.click(within(panel()).getByRole('button', { name: 'Change' }));
    const action = within(panel()).getByRole('group', { name: 'Action 1' });
    const pick = within(action).getByRole('combobox', { name: 'What the player is told happened' }) as HTMLSelectElement;
    expect(pick.value).toBe('afk');
    expect(within(pick).getByRole('option', { name: 'Leaving or AFK' })).toBeInTheDocument();
    expect(within(pick).getByRole('option', { name: 'Nothing more (the rule only)' })).toBeInTheDocument();
    await user.click(within(panel()).getByRole('radio', { name: 'Fair' }));
    expect(await screen.findByText(NOTICE_WORDS['player.notice.what.afk'])).toBeInTheDocument();
    await user.type(within(panel()).getByRole('textbox', { name: 'Reason' }), 'Left the game.');
    await user.click(within(panel()).getByRole('button', { name: 'Decide' }));
    await sendNow();
    const body = decides(w)[0]?.body as { actions: Array<Record<string, unknown>> };
    expect(body.actions[0]?.explain).toBe('afk');
    expect(w.cw.notices.pending({ clientKey: 'key-target-Mallory' })[0]).toMatchObject({ kind: 'warning', explain: 'afk' });
  });

  it('choosing another explanation changes the preview and what is sent', async () => {
    const w = await hubWorld();
    const f = await w.fileRich({ lines: SILENT, reason: 'afk', cite: 6 });
    const { user } = await openDetailed(w, f.id);
    await user.click(within(panel()).getByRole('button', { name: 'Change' }));
    const action = within(panel()).getByRole('group', { name: 'Action 1' });
    await user.selectOptions(within(action).getByRole('combobox', { name: 'What the player is told happened' }), 'griefing');
    await user.click(within(panel()).getByRole('radio', { name: 'Fair' }));
    expect(await screen.findByText(NOTICE_WORDS['player.notice.what.griefing'])).toBeInTheDocument();
    expect(screen.queryByText(NOTICE_WORDS['player.notice.what.afk'])).toBeNull();
    await user.type(within(panel()).getByRole('textbox', { name: 'Reason' }), 'Threw it.');
    await user.click(within(panel()).getByRole('button', { name: 'Decide' }));
    await sendNow();
    expect((decides(w)[0]?.body as { actions: Array<Record<string, unknown>> }).actions[0]?.explain).toBe('griefing');
  });

  it('"Nothing more" sends null and the player gets the rule alone', async () => {
    const w = await hubWorld();
    const f = await w.fileRich({ lines: SILENT, reason: 'afk', cite: 6 });
    const { user } = await openDetailed(w, f.id);
    await user.click(within(panel()).getByRole('button', { name: 'Change' }));
    await user.selectOptions(within(within(panel()).getByRole('group', { name: 'Action 1' })).getByRole('combobox', { name: 'What the player is told happened' }), '');
    await decideFair(user);
    expect((decides(w)[0]?.body as { actions: Array<Record<string, unknown>> }).actions[0]?.explain).toBeNull();
    expect(w.cw.notices.pending({ clientKey: 'key-target-Mallory' })[0]).not.toHaveProperty('explain');
  });

  it('a chat report previews its own line, and the editor no longer says the player sees the rule only', async () => {
    const w = await hubWorld();
    const f = await w.fileRich({ lines: HELLO, reason: 'harassment', cite: 2 });
    const { user } = await openDetailed(w, f.id);
    await user.click(within(panel()).getByRole('button', { name: 'Change' }));
    expect((within(panel()).getByRole('combobox', { name: 'What the player is told happened' }) as HTMLSelectElement).value).toBe('harassment');
    expect(screen.queryByText(/sees the rule only/)).toBeNull();
  });
});
