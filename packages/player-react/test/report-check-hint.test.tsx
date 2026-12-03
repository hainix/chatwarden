import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_REPORT_REASONS, DEFAULT_REPORT_THANKS } from '@chatwarden/core';
import type { PlayerReporting } from '@chatwarden/core';
import { ReportDialog } from '../src/ReportDialog.js';
import type { ReportDialogProps } from '../src/ReportDialog.js';
import { enChat } from '../src/chat/words.js';
import { createT, en } from '../src/i18n.js';
import { es } from '../src/locales/es.js';
import { pt } from '../src/locales/pt.js';
import { readReporting } from '../src/reporting.js';
import { FIXED, renderUi } from './render.js';

// A reason the owner checks against the game's activity record (`check: 'activity'`, the built-in "Leaving or AFK" among them) says so in the dialog, under the reason's own hint: it is honest, and it
// discourages a spite report before it is filed. The sentence is a catalogue word like the other texts of the dialog, so a game words it its own way (and a language its own).

const DEFAULTS = DEFAULT_REPORT_REASONS.filter((r) => r.enabled);
const SENTENCE = "We'll check the game's activity record.";

const reporting = (edit: Record<string, Record<string, unknown>> = {}): PlayerReporting =>
  ({
    flow: 'one_tap',
    thanks: DEFAULT_REPORT_THANKS,
    resources: [],
    reasons: DEFAULTS.map((r) => ({ id: r.id, label: r.label, hint: r.hint, group: r.group, asksNote: r.asksNote, thanks: null, showResources: false, ...(r.id === 'afk' ? { check: 'activity' } : {}), ...edit[r.id] })),
  }) as unknown as PlayerReporting;

const props = (more: Partial<ReportDialogProps> = {}): ReportDialogProps => ({ onSubmit: () => Promise.resolve({ ok: true, reportId: 'r1', remaining: 5 }), onClose: () => undefined, ...FIXED, line: 'a line', ...more });
const choose = (id: string): void => void fireEvent.change(screen.getByRole('combobox'), { target: { value: id } });

describe('the activity-check hint in the report dialog', () => {
  it('shows nothing before a reason is chosen', () => {
    renderUi(<ReportDialog {...props({ reporting: reporting() })} />);
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('a reason with check: activity (the built-in afk) says the activity record will be checked', () => {
    renderUi(<ReportDialog {...props({ reporting: reporting() })} />);
    choose('afk');
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    // under the reason's own hint, which stays
    expect(screen.getByText('Leaving the game or not playing')).toBeInTheDocument();
  });

  it('a reason without a check shows no such sentence, and switching reasons moves it', () => {
    renderUi(<ReportDialog {...props({ reporting: reporting() })} />);
    choose('harassment');
    expect(screen.queryByText(SENTENCE)).toBeNull();
    choose('afk');
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    choose('hate');
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('is shown for a reason of the owner with check: activity, even when its hint is empty', () => {
    renderUi(<ReportDialog {...props({ reporting: reporting({ cheating: { hint: '', check: 'activity' } }) })} />);
    choose('cheating');
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
  });

  it('is read by the reason field (aria-describedby) together with the hint', () => {
    renderUi(<ReportDialog {...props({ reporting: reporting() })} />);
    choose('afk');
    const ids = (screen.getByRole('combobox').getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    const described = ids.map((id) => document.getElementById(id)?.textContent ?? '');
    expect(described).toContain(SENTENCE);
    expect(described).toContain('Leaving the game or not playing');
  });

  it('does not change what is sent', async () => {
    const sent: unknown[] = [];
    renderUi(<ReportDialog {...props({ reporting: reporting(), onSubmit: (d) => (sent.push(d), Promise.resolve({ ok: true, reportId: 'r1', remaining: 5 })) })} />);
    choose('afk');
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    await screen.findAllByRole('status');
    expect(JSON.stringify(sent)).not.toContain('activity');
  });

  it('is in Spanish and Portuguese, and a catalogue of the game words it its own way', () => {
    for (const [cat, locale, word] of [
      [{ ...en, ...enChat, ...es }, 'es', 'player.report.check.activity'],
      [{ ...en, ...enChat, ...pt }, 'pt', 'player.report.check.activity'],
    ] as const) {
      const t = createT(cat, locale);
      const { unmount } = renderUi(<ReportDialog {...props({ reporting: reporting(), t, locale })} />);
      choose('afk');
      expect(screen.queryByText(SENTENCE), locale).toBeNull();
      expect(screen.getByText((cat as Record<string, string>)[word] as string), locale).toBeInTheDocument();
      unmount();
    }
    const own = createT({ ...en, ...enChat, 'player.report.check.activity': 'Our referee reads the match log.' }, 'en');
    renderUi(<ReportDialog {...props({ reporting: reporting(), t: own })} />);
    choose('afk');
    expect(screen.getByText('Our referee reads the match log.')).toBeInTheDocument();
  });
});

describe('readReporting and the check', () => {
  const raw = (check: unknown) => ({ flow: 'one_tap', thanks: 't', reasons: [{ id: 'afk', label: 'AFK', hint: '', group: '', asksNote: false, thanks: null, showResources: false, check }] });
  it("keeps check: 'activity'", () => {
    expect(readReporting(raw('activity'))?.reasons[0]).toMatchObject({ check: 'activity' });
  });
  it.each([['other'], [null], [1], [{}], [undefined]])('drops anything else (%s)', (value) => {
    expect(readReporting(raw(value))?.reasons[0]).not.toHaveProperty('check');
  });
});
