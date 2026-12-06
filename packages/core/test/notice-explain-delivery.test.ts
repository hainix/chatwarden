import { describe, expect, it } from 'vitest';
import { buildDeliveryContent, noticeWordsFor } from '../src/noticeLocales.js';
import { NOTICE_WORDS } from '../src/noticeCopy.js';

// The email a game sends for a warning carries the same two lines the notice shows (0.4.0): what happened and what to do next time. Never a line the player wrote.

const base = { kind: 'warning' as const, rule: 6 as const, ruleLabel: 'Community Rule 6: No stalling, throwing or abandoning games', until: null, refCode: 'M-AAAAA', createdAt: 1_800_000_000_000 };
const build = (explain: string | undefined, words: Readonly<Record<string, string>> = noticeWordsFor('en').words) =>
  buildDeliveryContent({ words, locale: 'en', kind: 'sanction', notice: { ...base, evidence: 'play', ...(explain === undefined ? {} : { explain }) }, appealUrl: null });

describe('the delivery says what happened', () => {
  it('a warning with an explanation has both lines, after the body and before the facts', () => {
    const { text, html } = build('afk');
    const what = `What happened: ${NOTICE_WORDS['player.notice.what.afk']}`;
    const next = `Next time: ${NOTICE_WORDS['player.notice.next.afk']}`;
    expect(text).toContain(what);
    expect(text).toContain(next);
    expect(text.indexOf(what)).toBeLessThan(text.indexOf('Rule: Community Rule 6'));
    expect(html).toContain('<p>What happened: You left a game, or stopped taking your turns, while others were still playing.</p>');
  });

  it('none, or an id the words do not know, reads as before', () => {
    for (const e of [undefined, 'zorbak']) {
      const { text } = build(e);
      expect(text).not.toContain('What happened');
      expect(text).not.toContain('Next time');
    }
  });

  it("a game's own words are escaped in the HTML", () => {
    const words = { ...noticeWordsFor('en').words, 'player.notice.next.afk': 'Use <b>Leave</b> & hand the seat over.' };
    const { html, text } = build('afk', words);
    expect(text).toContain('Next time: Use <b>Leave</b> & hand the seat over.');
    expect(html).toContain('Next time: Use &lt;b&gt;Leave&lt;/b&gt; &amp; hand the seat over.');
  });

  it('Spanish and Portuguese carry their own lines, never English', () => {
    for (const locale of ['es', 'pt'] as const) {
      const { words } = noticeWordsFor(locale);
      const { text } = buildDeliveryContent({ words, locale, kind: 'sanction', notice: { ...base, explain: 'afk' }, appealUrl: null });
      expect(text).not.toContain(NOTICE_WORDS['player.notice.what.afk']);
      expect(text).toContain(words['player.notice.what.afk'] as string);
    }
  });
});
