import { describe, expect, it } from 'vitest';
import { BUILTIN_SIGNAL_KINDS, resolveSignals } from '../src/signals.js';
import { ProfileError } from '../src/profileError.js';
import { DAY, signalRowsOf, sworld } from './signalsWorld.js';

// The built-in removal kinds (0.3.0), beside `flood_triggered`: any game with removals can record them without declaring a thing.
//   vote_removed "Removed by a table vote" (on the person removed), removal_vote_failed "Started a removal vote that failed" (on the person who started it),
//   host_removed "Removed a player as host" (on the remover). Negative, default weight 1, relabelled or reweighted in a profile like any built-in.

const KINDS = ['vote_removed', 'removal_vote_failed', 'host_removed'] as const;
const LABELS: Record<(typeof KINDS)[number], string> = {
  vote_removed: 'Removed by a table vote',
  removal_vote_failed: 'Started a removal vote that failed',
  host_removed: 'Removed a player as host',
};

describe('BUILTIN_SIGNAL_KINDS', () => {
  it('lists flood_triggered and then the three removal kinds, in that order', () => {
    expect(Object.keys(BUILTIN_SIGNAL_KINDS)).toEqual(['flood_triggered', ...KINDS]);
  });

  it('gives each its label, negative polarity, and is deeply frozen', () => {
    for (const k of KINDS) {
      expect(BUILTIN_SIGNAL_KINDS[k].label, k).toBe(LABELS[k]);
      expect(BUILTIN_SIGNAL_KINDS[k].polarity, k).toBe('negative');
      expect(Object.isFrozen(BUILTIN_SIGNAL_KINDS[k]), k).toBe(true);
    }
    expect(Object.isFrozen(BUILTIN_SIGNAL_KINDS)).toBe(true);
  });

  it('flood_triggered is as it was', () => {
    expect(BUILTIN_SIGNAL_KINDS.flood_triggered).toEqual({ label: 'Flooded the chat', polarity: 'negative' });
  });

  it('every label is plain text of at most 60 characters and no two are alike', () => {
    const labels = Object.values(BUILTIN_SIGNAL_KINDS).map((k) => k.label);
    for (const l of labels) {
      expect(l.length).toBeGreaterThan(0);
      expect(l.length).toBeLessThanOrEqual(60);
    }
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('resolved settings', () => {
  it('a game that declares nothing still has the three, negative with weight 1, after flood_triggered', () => {
    const r = resolveSignals(undefined);
    expect(Object.keys(r.kinds)).toEqual(['flood_triggered', ...KINDS]);
    for (const k of KINDS) expect(r.kinds[k], k).toEqual({ label: LABELS[k], polarity: 'negative', weight: 1 });
  });

  it('a profile may relabel and re-weight each, and may not make it positive', () => {
    for (const k of KINDS) {
      const r = resolveSignals({ kinds: { [k]: { label: 'Custom words', polarity: 'negative', weight: 2.5 } } });
      expect(r.kinds[k], k).toEqual({ label: 'Custom words', polarity: 'negative', weight: 2.5 });
      expect(() => resolveSignals({ kinds: { [k]: { label: 'Nice', polarity: 'positive' } } }), k).toThrow(ProfileError);
    }
  });

  it('redeclaring one leaves the other built-ins and the order alone', () => {
    const r = resolveSignals({ kinds: { host_removed: { label: 'Kicked someone', polarity: 'negative' }, commended: { label: 'Commended', polarity: 'positive' } } });
    expect(Object.keys(r.kinds)).toEqual(['flood_triggered', ...KINDS, 'commended']);
    expect(r.kinds.vote_removed?.label).toBe(LABELS.vote_removed);
  });
});

describe('recording', () => {
  it('each kind records with no declaration at all, and a store that keeps signals gets the row', async () => {
    const w = await sworld({ kinds: {} });
    for (const k of KINDS) {
      const target = w.person(`t-${k}`);
      expect(w.cw.signals.record({ kind: k, subject: target, roomId: 'table-1' }), k).toBe(true);
    }
    expect(signalRowsOf(w.store).map((r) => r.kind).sort()).toEqual([...KINDS].sort());
  });

  it('each is on the person it is recorded about, by a person (the source), and a second row from the same source in a day is capped', async () => {
    const w = await sworld({ kinds: {} });
    const target = w.person('target');
    const by = w.person('by');
    expect(w.cw.signals.record({ kind: 'vote_removed', subject: target, by })).toBe(true);
    expect(w.cw.signals.record({ kind: 'vote_removed', subject: target, by })).toBe(false);
    const other = w.person('by-2');
    expect(w.cw.signals.record({ kind: 'vote_removed', subject: target, by: other })).toBe(true);
    expect(signalRowsOf(w.store).filter((r) => r.kind === 'vote_removed' && r.subject === target)).toHaveLength(2);
  });

  it('an unknown kind is still refused', async () => {
    const w = await sworld({ kinds: {} });
    expect(w.cw.signals.record({ kind: 'vote_kicked', subject: w.person('t') })).toBe(false);
  });

  it('works over the memory store with the signal methods and by raw identity too', async () => {
    const w = await sworld({ kinds: {} });
    w.person('who');
    expect(w.cw.signals.record({ kind: 'host_removed', subject: w.who('who') })).toBe(true);
  });
});

describe('the views', () => {
  it('kinds() lists each with its label, polarity, weight 1 and builtin true', async () => {
    const w = await sworld({ kinds: {} });
    const list = w.cw.signals.kinds();
    expect(list.map((k) => k.kind)).toEqual(['flood_triggered', ...KINDS]);
    for (const k of KINDS) expect(list.find((x) => x.kind === k), k).toEqual({ kind: k, label: LABELS[k], polarity: 'negative', weight: 1, builtin: true });
  });

  it('kinds() shows a relabel and a re-weight, and still says builtin', async () => {
    const w = await sworld({ kinds: { vote_removed: { label: 'Voted out', polarity: 'negative', weight: 3 } } });
    expect(w.cw.signals.kinds().find((k) => k.kind === 'vote_removed')).toEqual({ kind: 'vote_removed', label: 'Voted out', polarity: 'negative', weight: 3, builtin: true });
  });

  it('counts and forRecord reach the person: distinct sources in the window, with the record feed on', async () => {
    const w = await sworld({ kinds: {}, feeds: { record: { kinds: '*', windowDays: 14 } } });
    const target = w.person('target');
    for (const k of KINDS) w.cw.signals.record({ kind: k, subject: target, by: w.person(`by-${k}`) });
    w.cw.signals.record({ kind: 'vote_removed', subject: target, by: w.person('by-extra') });
    const counts = w.cw.signals.counts(target);
    expect(new Map(counts.map((c) => [c.kind, c.distinct]))).toEqual(new Map([['vote_removed', 2], ['removal_vote_failed', 1], ['host_removed', 1]]));
    const record = w.cw.signals.forRecord(target);
    expect(record.map((c) => c.kind)).toEqual([...KINDS]);
    expect(record.find((c) => c.kind === 'vote_removed')).toMatchObject({ distinct: 2, windowDays: 14, polarity: 'negative' });
  });

  it('a record feed may name one by id, and a feed that names an unknown removal kind is refused', async () => {
    const w = await sworld({ kinds: {}, feeds: { record: { kinds: ['vote_removed'], windowDays: 14 } } });
    const target = w.person('target');
    w.cw.signals.record({ kind: 'vote_removed', subject: target, by: w.person('b1') });
    w.cw.signals.record({ kind: 'host_removed', subject: target, by: w.person('b2') });
    expect(w.cw.signals.forRecord(target).map((c) => c.kind)).toEqual(['vote_removed']);
    await expect(sworld({ kinds: {}, feeds: { record: { kinds: ['vote_removed_x'], windowDays: 14 } } })).rejects.toThrow();
  });

  it('a counting window honours the retention: a row older than the window is not counted', async () => {
    const w = await sworld({ kinds: {}, feeds: { record: { kinds: '*', windowDays: 14 } } });
    const target = w.person('target');
    w.cw.signals.record({ kind: 'removal_vote_failed', subject: target, by: w.person('old'), at: w.clock.t - 20 * DAY });
    expect(w.cw.signals.forRecord(target)).toEqual([]);
  });

  it('is part of the privacy export of the person, as kind and time only', async () => {
    const w = await sworld({ kinds: {} });
    const target = w.person('target');
    w.cw.signals.record({ kind: 'vote_removed', subject: target, by: w.person('by-secret') });
    const out = await w.cw.privacy.export(target);
    expect(out).toMatchObject({ sections: { signals: [{ at: w.clock.t, kind: 'vote_removed' }] } });
    expect(JSON.stringify(out)).not.toContain('by-secret');
  });
});
