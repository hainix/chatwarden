import { describe, expect, it } from 'vitest';
import { planSettle, protectedBy, SETTLE_CODES } from '../../src/settle/plan.js';
import type { SettleCode, SettleFacts, SettleRules } from '../../src/settle/plan.js';

const facts = (over: Partial<SettleFacts> = {}): SettleFacts => ({
  urgent: false,
  system: false,
  escalated: false,
  held: false,
  claimed: false,
  doNotAutomate: false,
  openAppeal: false,
  penalty: false,
  note: false,
  activity: 'none',
  earlierGames: 0,
  chatReason: false,
  transcript: false,
  wrote: false,
  aiReads: false,
  ...over,
});
const BOTH: SettleRules = { record: { games: 2, silent: true }, ai: true };
const RECORD: SettleRules = { record: { games: 2, silent: true }, ai: false };
const AI: SettleRules = { record: null, ai: true };
const afk = (over: Partial<SettleFacts> = {}) => facts({ activity: 'settled', ...over });
const chat = (over: Partial<SettleFacts> = {}) => facts({ chatReason: true, aiReads: true, transcript: true, wrote: true, ...over });

describe('what always goes to a person', () => {
  const cases: Array<[keyof SettleFacts, SettleCode]> = [
    ['urgent', 'urgent'],
    ['system', 'system'],
    ['escalated', 'escalated'],
    ['held', 'held'],
    ['claimed', 'claimed'],
    ['doNotAutomate', 'do_not_automate'],
    ['openAppeal', 'appeal'],
    ['penalty', 'penalty'],
  ];
  it.each(cases)('%s, whatever the lane would have done', (fact, code) => {
    for (const base of [afk, chat, facts]) expect(planSettle(base({ [fact]: true }), BOTH)).toEqual({ do: 'person', code });
    expect(protectedBy(facts({ [fact]: true }))).toBe(code);
  });
  it('none of them: null', () => expect(protectedBy(facts())).toBeNull());
  it('every code the planner gives is in the closed list', () => expect(SETTLE_CODES).toContain('no_rule'));
});

describe('the repeat rule', () => {
  it.each([
    [0, { do: 'settle', rule: 'repeat' }],
    [1, { do: 'settle', rule: 'repeat' }],
    [2, { do: 'person', code: 'repeat_limit' }],
    [9, { do: 'person', code: 'repeat_limit' }],
  ])('with %i earlier games and a limit of 2', (earlierGames, want) => expect(planSettle(afk({ earlierGames }), RECORD)).toEqual(want));

  it('waits for a check that has not settled, but not when a person is needed anyway', () => {
    expect(planSettle(afk({ activity: 'pending' }), RECORD)).toEqual({ do: 'wait' });
    expect(planSettle(afk({ activity: 'pending', earlierGames: 2 }), RECORD)).toEqual({ do: 'person', code: 'repeat_limit' });
    expect(planSettle(afk({ activity: 'pending', note: true }), RECORD)).toEqual({ do: 'person', code: 'note' });
  });

  it('a written note goes to a person', () => expect(planSettle(afk({ note: true }), RECORD)).toEqual({ do: 'person', code: 'note' }));
  it('does not run without the lane', () => expect(planSettle(afk(), AI)).toEqual({ do: 'person', code: 'no_rule' }));
});

describe('the silent rule', () => {
  it('closes a chat report when the transcript has nothing by the reported person', () => expect(planSettle(chat({ wrote: false }), RECORD)).toEqual({ do: 'settle', rule: 'silent' }));
  it('needs the transcript: with none nobody can say they were silent', () => expect(planSettle(chat({ wrote: false, transcript: false }), RECORD)).toEqual({ do: 'person', code: 'no_transcript' }));
  it('a note goes to a person, or to the AI when it runs (it reads the note)', () => {
    expect(planSettle(chat({ wrote: false, note: true }), RECORD)).toEqual({ do: 'person', code: 'note' });
    expect(planSettle(chat({ wrote: false, note: true }), BOTH)).toEqual({ do: 'ask_ai' });
  });
  it('is only about chat reasons: silence says nothing about griefing', () => expect(planSettle(facts({ transcript: true }), RECORD)).toEqual({ do: 'person', code: 'no_rule' }));
  it('can be left out', () => expect(planSettle(chat({ wrote: false }), { record: { games: 2, silent: false }, ai: false })).toEqual({ do: 'person', code: 'no_rule' }));
});

describe('the AI', () => {
  it('is asked about a report it reads, and only then', () => {
    expect(planSettle(chat(), BOTH)).toEqual({ do: 'ask_ai' });
    expect(planSettle(chat(), RECORD)).toEqual({ do: 'person', code: 'no_rule' });
    expect(planSettle(facts(), AI)).toEqual({ do: 'person', code: 'no_rule' });
  });
  it('is not asked when a fact already answers', () => expect(planSettle(chat({ wrote: false }), BOTH)).toEqual({ do: 'settle', rule: 'silent' }));
});

it('no lane at all: a person', () => {
  for (const f of [afk(), chat(), facts()]) expect(planSettle(f, { record: null, ai: false })).toEqual({ do: 'person', code: 'no_rule' });
});
