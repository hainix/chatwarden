import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReportRefusal, ReportResult } from '@chatwarden/core';
import { ReportDialog } from '../src/ReportDialog.js';
import type { ReportDialogProps } from '../src/ReportDialog.js';
import { createT, en } from '../src/i18n.js';
import { FIXED, renderUi } from './render.js';

// `defaultReason` (the reason preselected on open), `onReasonChange` (called when the player changes it) and the per-code refusal text.
// `reporting()` is the one_tap flow with three reasons; `spam` asks for a note. The payload a player gets lists only the enabled reasons.

const reporting = (flow: 'one_tap' | 'reason_required' = 'one_tap') => ({
  flow,
  thanks: '',
  resources: [],
  reasons: [
    { id: 'spam', label: 'Spam', hint: 'Repeated or advert lines', group: '', asksNote: true, thanks: null, showResources: false },
    { id: 'cheating', label: 'Cheating', hint: '', group: 'Gameplay', asksNote: false, thanks: null, showResources: false },
    { id: 'other', label: 'Something else', hint: '', group: '', asksNote: false, thanks: null, showResources: false },
  ],
});
const ok = (): ReportResult => ({ ok: true, reportId: 'r1', remaining: 5 });
const refused = (code: unknown): ReportResult => ({ ok: false, refused: code as ReportRefusal });
const props = (more: Partial<ReportDialogProps> = {}): ReportDialogProps => ({ onSubmit: () => Promise.resolve(ok()), onClose: () => undefined, ...FIXED, line: 'a line', reporting: reporting(), ...more });
const select = () => screen.getByRole('combobox') as HTMLSelectElement;
const send = (user: ReturnType<typeof renderUi>['user']) => user.click(screen.getByRole('button', { name: 'Report' }));

describe('defaultReason', () => {
  it('preselects an id in the reasons', () => {
    renderUi(<ReportDialog {...props({ defaultReason: 'cheating' })} />);
    expect(select().value).toBe('cheating');
  });

  it('is sent with the report when the player does not change it', async () => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog {...props({ defaultReason: 'cheating', onSubmit })} />);
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({ reason: 'cheating' });
  });

  it('a preselected reason that asks for a note shows the note field and its hint', () => {
    renderUi(<ReportDialog {...props({ defaultReason: 'spam' })} />);
    expect(select().value).toBe('spam');
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(screen.getByText('Repeated or advert lines')).toBeInTheDocument();
  });

  it('the player can still change it', async () => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog {...props({ defaultReason: 'cheating', onSubmit })} />);
    await user.selectOptions(select(), 'Something else');
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({ reason: 'other' });
  });

  it('the player can still go back to no reason', async () => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog {...props({ defaultReason: 'cheating', onSubmit })} />);
    await user.selectOptions(select(), 'Choose a reason (optional)');
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({});
  });

  it.each([
    ['an id that is not in the list (a reason the studio switched off is not sent to players)', 'hate'],
    ['an empty string', ''],
    ['an inherited property name', 'constructor'],
    ['an id in another case', 'SPAM'],
  ])('is ignored for %s', async (_name, id) => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog {...props({ defaultReason: id, onSubmit })} />);
    expect(select().value).toBe('');
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({});
  });

  it('is ignored without reporting (no reasons to offer): one press files the report', async () => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog onSubmit={onSubmit} onClose={() => undefined} {...FIXED} defaultReason="spam" />);
    expect(screen.queryByRole('combobox')).toBeNull();
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({});
  });

  it('in the reason-required flow a preselected reason files without asking again', async () => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog {...props({ reporting: reporting('reason_required'), defaultReason: 'cheating', onSubmit })} />);
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({ reason: 'cheating' });
  });

  it('is read on open: a later change of the prop does not move the player\'s choice', async () => {
    const { user, rerender } = renderUi(<ReportDialog {...props({ defaultReason: 'cheating' })} />);
    await user.selectOptions(select(), 'Something else');
    rerender(<ReportDialog {...props({ defaultReason: 'spam' })} />);
    expect(select().value).toBe('other');
  });

  it('does not call onReasonChange for the preselection itself', () => {
    const onReasonChange = vi.fn();
    renderUi(<ReportDialog {...props({ defaultReason: 'cheating', onReasonChange })} />);
    expect(onReasonChange).not.toHaveBeenCalled();
  });
});

describe('onReasonChange', () => {
  it('is called with the id the player chooses', async () => {
    const onReasonChange = vi.fn();
    const { user } = renderUi(<ReportDialog {...props({ onReasonChange })} />);
    await user.selectOptions(select(), 'Cheating');
    expect(onReasonChange).toHaveBeenCalledTimes(1);
    expect(onReasonChange).toHaveBeenLastCalledWith('cheating');
    await user.selectOptions(select(), 'Spam');
    expect(onReasonChange).toHaveBeenCalledTimes(2);
    expect(onReasonChange).toHaveBeenLastCalledWith('spam');
  });

  it('is called with null when the player goes back to no reason', async () => {
    const onReasonChange = vi.fn();
    const { user } = renderUi(<ReportDialog {...props({ defaultReason: 'cheating', onReasonChange })} />);
    await user.selectOptions(select(), 'Choose a reason (optional)');
    expect(onReasonChange).toHaveBeenCalledTimes(1);
    expect(onReasonChange).toHaveBeenLastCalledWith(null);
  });

  it('is optional: choosing a reason without it works', async () => {
    const onSubmit = vi.fn<ReportDialogProps['onSubmit']>(() => Promise.resolve(ok()));
    const { user } = renderUi(<ReportDialog {...props({ onSubmit })} />);
    await user.selectOptions(select(), 'Cheating');
    await send(user);
    expect(onSubmit).toHaveBeenCalledWith({ reason: 'cheating' });
  });
});

describe('the refusal text, by code', () => {
  const show = async (code: unknown, more: Partial<ReportDialogProps> = {}) => {
    const { user } = renderUi(<ReportDialog {...props({ onSubmit: () => Promise.resolve(refused(code)), ...more })} />);
    await send(user);
    return screen.findByRole('alert');
  };
  const own = (extra: Record<string, string>, locale = 'en') => ({ t: createT({ ...en, ...extra }, locale), locale });
  const GENERIC = 'We could not take that report.';

  it('a code the kit does not know, with a key from the host, shows the host text', async () => {
    const alert = await show('cooldown', own({ 'player.report.refused.cooldown': 'Wait a minute before reporting again.' }));
    expect(alert).toHaveTextContent('Wait a minute before reporting again.');
  });

  it('a code with no key anywhere shows the generic line, never the key', async () => {
    const alert = await show('cooldown');
    expect(alert).toHaveTextContent(GENERIC);
    expect(alert.textContent).not.toMatch(/player\./);
  });

  it('a host catalogue with keys for other codes gives the generic line', async () => {
    expect(await show('cooldown', own({ 'player.report.refused.other_code': 'Not this one.' }))).toHaveTextContent(GENERIC);
  });

  it('a host key in the active locale is used there', async () => {
    const alert = await show('cooldown', { t: createT({ ...en, 'player.report.refused.cooldown': 'Espera un minuto.' }, 'es'), locale: 'es' });
    expect(alert).toHaveTextContent('Espera un minuto.');
  });

  it('too_late, which the kit gives only to submitAfter, still shows the generic line', async () => {
    expect(await show('too_late')).toHaveTextContent(GENERIC);
  });

  it('a host key may reword a built-in code', async () => {
    expect(await show('duplicate', own({ 'player.report.refused.duplicate': 'You already told us.' }))).toHaveTextContent('You already told us.');
  });

  it.each(['duplicate', 'rate', 'self', 'not_player', 'off', 'suspended', 'reason_required', 'reason_unknown', 'entity_invalid'])('the built-in code %s keeps its text', async (code) => {
    expect(await show(code)).toHaveTextContent((en as Record<string, string>)[`player.report.refused.${code}`] as string);
  });

  it.each([
    ['unknown', 'unknown'],
    ['a prototype name', 'constructor'],
    ['an empty code', ''],
    ['a number', 7],
    ['an object', {}],
    ['nothing', undefined],
  ])('%s shows the generic line', async (_name, code) => {
    expect(await show(code)).toHaveTextContent(GENERIC);
  });
});

describe('docs', () => {
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');
  it('the README names the new props and the per-code key', () => {
    const readme = read('packages', 'player-react', 'README.md');
    for (const word of ['defaultReason', 'onReasonChange', 'player.report.refused.']) expect(readme).toContain(word);
  });
  it('the 0.3.0 changelog names them', () => {
    const log = read('packages', 'player-react', 'CHANGELOG.md');
    const notes = log.slice(log.indexOf('## 0.3.0'), log.indexOf('## 0.2.3'));
    for (const word of ['defaultReason', 'onReasonChange', 'player.report.refused.']) expect(notes).toContain(word);
  });
});
