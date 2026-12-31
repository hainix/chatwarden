import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { planNotices } from '../src/noticeCopy.js';
import { SanctionError } from '../src/sanctions.js';
import type { SanctionInput } from '../src/sanctions.js';
import { DAY, HOUR, NOW, world } from './reportingWorld.js';

// A sanction given straight to a person (no report) can tell them, the way a decision does: `sanctions.apply(input, { tellPlayer: true })`.
// The notice and the sanction land together or not at all. A host that leaves the option out keeps the old behaviour: no notice.

const input = (subject: string, over: Partial<SanctionInput> = {}): SanctionInput => ({
  kind: 'area', subject, includeIp: false, durationMs: DAY, reason: 'private staff words', actor: 'mod_ann', source: 'moderator', automated: false, rule: 6, ...over,
});
const who = { clientKey: 'key-target-1' };

describe('sanctions.apply with tellPlayer', () => {
  it.each([
    ['warning', null, null],
    ['chat', HOUR, NOW + HOUR],
    ['area', DAY, NOW + DAY],
    ['ban', DAY, NOW + DAY],
    ['ban', null, null],
  ] as const)('%s for %s ms: one pending notice with the rule, the end and the reference', async (kind, durationMs, until) => {
    const w = await world();
    const t = w.table();
    const done = await w.cw.sanctions.apply(input(t.target, { kind, durationMs }), { tellPlayer: true });
    const pending = w.cw.notices.pending(who);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ kind, rule: 6, until, refCode: done.refCode, excerpt: [], evidence: 'play' });
    expect(w.cw.sanctions.forPerson(t.target)[0]).toMatchObject({ groupId: done.groupId, kind });
  });

  it('never carries the private reason, the gap note or the moderator', async () => {
    const w = await world();
    const t = w.table();
    await w.cw.sanctions.apply(input(t.target, { rule: 'uncovered', gapNote: 'private gap words' }), { tellPlayer: true });
    const text = JSON.stringify(w.cw.notices.pending(who));
    expect(text).not.toMatch(/private|mod_ann/);
    expect(w.cw.notices.pending(who)).toHaveLength(1);
  });

  it('a rule that says nothing about the evidence gives the neutral words', async () => {
    const w = await world();
    const t = w.table();
    await w.cw.sanctions.apply(input(t.target, { rule: 2 }), { tellPlayer: true });
    expect(w.cw.notices.pending(who)[0]).not.toHaveProperty('evidence');
  });

  it('a note tells the player nothing, even when asked to', async () => {
    const w = await world();
    const t = w.table();
    await w.cw.sanctions.apply(input(t.target, { kind: 'note', durationMs: null }), { tellPlayer: true });
    expect(w.cw.notices.pending(who)).toEqual([]);
    expect(w.cw.sanctions.forPerson(t.target)).toHaveLength(1);
  });

  it.each([[undefined], [{}], [{ tellPlayer: false }]])('with %j no notice is written (as before)', async (opts) => {
    const w = await world();
    const t = w.table();
    await w.cw.sanctions.apply(input(t.target), opts);
    expect(w.cw.notices.pending(who)).toEqual([]);
    expect(w.cw.doors.check('public', who)).not.toBeNull();
  });

  it('is in force at once, tells the open client, and a revoke takes the notice back', async () => {
    const told: unknown[] = [];
    const w = await world({ platform: { identify: (ctx) => ctx as typeof who, notify: (_who, event) => void told.push(event) } });
    const t = w.table();
    const done = await w.cw.sanctions.apply(input(t.target), { tellPlayer: true });
    expect(w.cw.doors.check('public', who)).toMatchObject({ until: NOW + DAY, refCode: done.refCode });
    expect(told).toEqual([expect.objectContaining({ type: 'notice_pending', count: 1 })]);
    await w.cw.sanctions.revoke(done.groupId, 'mod_ann', 'a mistake');
    expect(w.cw.notices.pending(who)).toEqual([]);
    expect(w.cw.doors.check('public', who)).toBeNull();
  });

  it('a notice that cannot be written undoes the sanction: never in force without the player told', async () => {
    const store = new MemoryStore();
    const w = await world({}, store);
    const t = w.table();
    store.insertNotice = () => { throw new Error('disk full'); };
    await expect(w.cw.sanctions.apply(input(t.target), { tellPlayer: true })).rejects.toThrow('disk full');
    expect(w.cw.sanctions.forPerson(t.target)).toEqual([]);
    expect(w.cw.doors.check('public', who)).toBeNull();
  });

  it('a refused sanction writes no notice', async () => {
    const w = await world();
    const t = w.table();
    await expect(w.cw.sanctions.apply(input(t.target, { kind: 'warning', durationMs: DAY }), { tellPlayer: true })).rejects.toBeInstanceOf(SanctionError);
    await expect(w.cw.sanctions.apply({ ...input(t.target), source: 'ai' }, { tellPlayer: true })).rejects.toBeInstanceOf(SanctionError);
    expect(w.cw.notices.pending(who)).toEqual([]);
  });

  it('the preview plans the notice that is written', async () => {
    const w = await world();
    const t = w.table();
    const ctx = { now: w.clock.now, ruleLabel: (r: Parameters<typeof w.cw.rules.label>[0]) => w.cw.rules.label(r), reporterFeedback: true, appeals: true, refCode: 'x' };
    const plan = planNotices({ op: 'sanction', kind: 'area', durationMs: DAY, rule: 6 }, ctx);
    await w.cw.sanctions.apply(input(t.target), { tellPlayer: true });
    const real = w.cw.notices.pending(who)[0]!;
    expect(plan.notices).toHaveLength(1);
    expect({ ...plan.notices[0]!.notice, id: '', refCode: '' }).toEqual({ ...real, id: '', refCode: '' });
  });
});
