import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NOTICE_WORDS } from '@chatwarden/core/notice-copy';
import { NoticeQueue } from '../src/NoticeQueue.js';
import { MyRecord } from '../src/MyRecord.js';
import { createT, en } from '../src/i18n.js';
import { es } from '../src/locales/es.js';
import { FIXED, renderUi } from './render.js';
import { ALICE, playerWorld } from './world.js';
import type { PlayerWorld } from './world.js';

// What happened, and what to do next time (0.4.0, Moxgate mod feedback): a warning used to name only the rule, so a player warned for going quiet in a game read
// "No throwing, stalling or ruining games on purpose" and nothing else. The notice now says what happened and what to do instead, above the rule. Real routes, real kit.

const props = (w: PlayerWorld) => ({ client: w.client, now: w.now, ...FIXED });
const queue = async (w: PlayerWorld, extra: Record<string, unknown> = {}): Promise<HTMLElement> => {
  renderUi(<NoticeQueue {...props(w)} {...extra} />);
  return screen.findByRole('dialog');
};

describe('NoticeQueue: what happened', () => {
  it('the Moxgate case: an AFK warning says what happened and what to do next time, before the rule', async () => {
    const w = await playerWorld();
    await w.warn(ALICE, { reason: 'afk', rule: 6, noLines: true });
    const d = await queue(w);
    const explain = within(d).getByRole('group', { name: 'What happened' });
    expect(explain).toHaveTextContent(NOTICE_WORDS['player.notice.what.afk']);
    expect(explain).toHaveTextContent('Next time');
    expect(explain).toHaveTextContent(NOTICE_WORDS['player.notice.next.afk']);
    // It reads before the facts: the rule is the citation, not the explanation.
    const text = d.textContent ?? '';
    expect(text.indexOf(NOTICE_WORDS['player.notice.what.afk'])).toBeLessThan(text.indexOf('Community Rule 6'));
    expect(text).not.toMatch(/on purpose/);
  });

  it('a chat warning says what happened and still shows the messages', async () => {
    const w = await playerWorld();
    await w.warn(ALICE, { reason: 'harassment', rule: 2, lines: ['you play like a snerp'] });
    const d = await queue(w);
    expect(within(d).getByRole('group', { name: 'What happened' })).toHaveTextContent(NOTICE_WORDS['player.notice.what.harassment']);
    expect(within(d).getByRole('list', { name: 'Your messages that led to this' })).toBeInTheDocument();
  });

  it('a restriction says it too', async () => {
    const w = await playerWorld();
    await w.sanction(ALICE, 'area', { reason: 'afk', rule: 6, noLines: true });
    expect(within(await queue(w)).getByRole('group', { name: 'What happened' })).toHaveTextContent(NOTICE_WORDS['player.notice.what.afk']);
  });

  it('a warning with no explanation (the reason "other") has no such group', async () => {
    const w = await playerWorld();
    await w.warn(ALICE, { reason: 'other', rule: 2, noLines: true });
    const d = await queue(w);
    expect(within(d).queryByRole('group', { name: 'What happened' })).toBeNull();
    expect(d).not.toHaveTextContent('Next time');
  });

  it('in Spanish it reads Spanish', async () => {
    const w = await playerWorld();
    await w.warn(ALICE, { reason: 'afk', rule: 6, noLines: true });
    const d = await queue(w, { locale: 'es', t: createT({ ...en, ...es }, 'es') });
    expect(within(d).getByRole('group', { name: es['player.notice.whatLabel'] })).toHaveTextContent(es['player.notice.what.afk']);
  });

  it('a translation that predates the explanation words shows none, never a raw key and never English', async () => {
    const w = await playerWorld();
    await w.warn(ALICE, { reason: 'afk', rule: 6, noLines: true });
    const old = Object.fromEntries(Object.entries({ ...en, ...es }).filter(([k]) => !/^player\.notice\.(what|next)/.test(k)));
    const d = await queue(w, { locale: 'es', t: createT(old, 'es') });
    expect(d).not.toHaveTextContent(/player\.notice\./);
    expect(d).not.toHaveTextContent(NOTICE_WORDS['player.notice.what.afk']);
    expect(within(d).queryByRole('group')).toBeNull();
  });
});

describe('My record: what happened', () => {
  it('each sanction on the record says what happened (not the "next time" line: the record is a history)', async () => {
    const w = await playerWorld();
    await w.warn(ALICE, { reason: 'afk', rule: 6, noLines: true });
    renderUi(<MyRecord {...props(w)} />);
    expect(await screen.findByText(NOTICE_WORDS['player.notice.what.afk'])).toBeInTheDocument();
    expect(screen.queryByText(NOTICE_WORDS['player.notice.next.afk'])).toBeNull();
  });
});
