import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetHiddenAi } from '../src/ai/hide.js';
import { QUICK_KEYS_KEY, resetQuickKeysVisit } from '../src/quickKeys.js';
import { aiWorld, decides, flushHold, lastDecide, open, rewrite, settle, strip } from './aiHub.js';
import { QUICK_ACT_COOLDOWN_MS } from '../src/case/useQuickActions.js';

// On the Simple card a check that does not support the report makes the suggestion a one-tap dismissal. The AI's keys (A accepts, E opens the editor) must not act then: A would apply the AI's recommendation
// against a person the game's record shows was playing.

afterEach(() => {
  forgetHiddenAi();
  resetQuickKeysVisit();
  window.localStorage.removeItem(QUICK_KEYS_KEY);
  cleanup();
});

const press = (key: string): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
};
const card = (): HTMLElement => screen.getByRole('region', { name: /^Case against Mallory/ });
const check = (verdict: string, why: string) => ({ verdict, why, idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 22 * 60_000, window: { from: 0, to: 1 } });

async function simple(verdict: string, why: string) {
  const { w, f } = await aiWorld({ level: 2 });
  rewrite(w, f.id, (body) => {
    Object.assign((body as unknown as { report: object }).report, { activityCheck: check(verdict, why), game: { id: 'g-1' } });
  });
  const r = await open(w, f.id, { mode: 'simple', stay: true });
  await within(card()).findAllByRole('button', { name: /^(Accept AI suggestion|No action needed)/ });
  // the AI's part is a lazy chunk: wait until it has come in and registered its keys
  await strip();
  await settle();
  w.clock.t += QUICK_ACT_COOLDOWN_MS + 1;
  return { w, f, ...r };
}

describe('the AI keys on a card whose activity check does not support the report', () => {
  it('A does not accept the AI\'s recommendation, and the AI accept button is not offered', async () => {
    const { w } = await simple('contradicts', 'active');
    expect(within(card()).queryByRole('button', { name: /^Accept AI suggestion/ })).toBeNull();
    press('a');
    press('A');
    await settle();
    // a decision is held for Undo and goes when the page hides: nothing may be waiting
    expect(screen.queryByText('Decision queued.')).toBeNull();
    await flushHold();
    expect(decides(w)).toHaveLength(0);
  });

  it('E still opens the editor (it sends nothing; the moderator may want it on a dismissal card), and still sends nothing by itself', async () => {
    const { w } = await simple('contradicts', 'active');
    press('e');
    await settle();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Fair' })).toBeInTheDocument());
    await flushHold();
    expect(decides(w)).toHaveLength(0);
  });

  it('A and E are not alike: with the editor open from E, A still does not accept', async () => {
    const { w } = await simple('contradicts', 'active');
    press('e');
    await settle();
    press('a');
    await settle();
    await flushHold();
    expect(decides(w)).toHaveLength(0);
  });

  it('1 is the dismissal with the record\'s reason, and nothing else is sent', async () => {
    const { w } = await simple('contradicts', 'active');
    press('1');
    await flushHold();
    await waitFor(() => expect(decides(w)).toHaveLength(1));
    expect(lastDecide(w)).toMatchObject({ verdict: 'no_action', reason: "The game's activity record shows they were playing" });
    expect(lastDecide(w)).not.toHaveProperty('ai.accepted', true);
  });

  it.each([['supports', 'left'], ['unclear', 'not_tracked'], ['pending', 'checking']])('with a %s check A still accepts the AI\'s suggestion, as before', async (verdict, why) => {
    const { w } = await simple(verdict, why);
    await within(card()).findByRole('button', { name: /^Accept AI suggestion/ });
    press('a');
    await flushHold();
    await waitFor(() => expect(decides(w)).toHaveLength(1));
    expect(lastDecide(w)).toMatchObject({ ai: { accepted: true } });
  });
});
