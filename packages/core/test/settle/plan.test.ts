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
  transcript: false,
  silent: false,
  aiReads: false,
  ...over,
});
const BOTH: SettleRules = { record: { games: 2, silent: false }, ai: true };
const RECORD: SettleRules = { record: { games: 2, silent: false }, ai: false };
const AI: SettleRules = { record: null, ai: true };
const afk = (over: Partial<SettleFacts> = {}) => facts({ activity: 'settled', ...over });
const chat = (over: Partial<SettleFacts> = {}) => facts({ aiReads: true, transcript: true, ...over });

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

describe('a chat report about someone who wrote nothing', () => {
  const SILENT: SettleRules = { record: { games: 2, silent: true }, ai: true };
  const quiet = (over: Partial<SettleFacts> = {}) => facts({ aiReads: true, silent: true, ...over });
  it('is filed by count where the lane says so, and only there', () => {
    expect(planSettle(quiet(), SILENT)).toEqual({ do: 'settle', rule: 'repeat' });
    expect(planSettle(quiet({ earlierGames: 2 }), SILENT)).toEqual({ do: 'person', code: 'repeat_limit' });
    expect(planSettle(quiet({ note: true }), SILENT)).toEqual({ do: 'person', code: 'note' });
    expect(planSettle(quiet({ penalty: true }), SILENT)).toEqual({ do: 'person', code: 'penalty' });
    for (const rules of [BOTH, AI]) expect(planSettle(quiet(), rules)).toEqual({ do: 'person', code: 'no_transcript' });
  });
  it('a line whose writer nobody can name is not silence', () => expect(planSettle(facts({ aiReads: true }), SILENT)).toEqual({ do: 'person', code: 'no_transcript' }));
});

describe('the AI', () => {
  it('is asked about a report it reads, and only then', () => {
    expect(planSettle(chat(), BOTH)).toEqual({ do: 'ask_ai' });
    expect(planSettle(chat(), RECORD)).toEqual({ do: 'person', code: 'no_rule' });
    expect(planSettle(facts({ transcript: true }), AI)).toEqual({ do: 'person', code: 'no_rule' });
  });
  it('is not asked when the reported person wrote nothing that was kept: silence in the transcript is not innocence', () => {
    expect(planSettle(chat({ transcript: false }), BOTH)).toEqual({ do: 'person', code: 'no_transcript' });
  });
  it('reads a note itself, so a note does not stop it', () => expect(planSettle(chat({ note: true }), BOTH)).toEqual({ do: 'ask_ai' }));
  it('never answers an AFK report', () => expect(planSettle(afk({ aiReads: true, transcript: true }), AI)).toEqual({ do: 'person', code: 'no_rule' }));
});

it('no lane at all: a person', () => {
  for (const f of [afk(), chat(), facts()]) expect(planSettle(f, { record: null, ai: false })).toEqual({ do: 'person', code: 'no_rule' });
});
