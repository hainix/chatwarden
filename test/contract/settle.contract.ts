import { describe, expect, it } from 'vitest';
import type { SanctionRow, SettleLaneRow, SettleRow, Store, StoredReport } from '@chatwarden/core';

// The contract of automatic settling (0.4.0): the lanes' switches, the one row a report has, closing a report with the `settled` mark, reopening it, and the counts the miss rate is made from. One
// suite, run against every Store; SqliteStore is the reference.

type Settling = Store & Required<Pick<Store, 'settleLanes' | 'putSettleLane' | 'insertSettle' | 'settleReport' | 'reopenReport' | 'loadSettles' | 'settleCounts' | 'dueSettles' | 'owedSettles' | 'clearSettleOwed' | 'insightRows' | 'reporterOutcomes' | 'reporterTally'>>;
const METHODS = ['settleLanes', 'putSettleLane', 'insertSettle', 'settleReport', 'reopenReport', 'loadSettles', 'settleCounts', 'dueSettles', 'owedSettles', 'clearSettleOwed'] as const;
const settling = (s: Store): Settling => {
  for (const m of METHODS) if (typeof s[m] !== 'function') throw new Error(`this store has no ${m}`);
  return s as Settling;
};

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const report = (id: string, over: Partial<StoredReport> = {}): StoredReport =>
  ({
    id,
    createdAt: NOW,
    roomId: `ROOM-${id}`,
    tags: {},
    reporterSubject: 's_rep',
    reporterSeat: 'p1',
    reporterHandle: 'Tarvo',
    targetSubject: 's_tgt',
    targetSeat: 'p2',
    targetHandle: 'Fenrisk',
    category: 'disruption',
    reportedReason: 'afk',
    note: null,
    lineId: null,
    excerpt: [],
    people: [],
    status: 'open',
    ...over,
  }) as StoredReport;
const row = (reportId: string, over: Partial<SettleRow> = {}): SettleRow => ({ reportId, lane: 'record', rule: 'repeat', state: 'settled', code: null, at: NOW + 1, readId: null, secondReadId: null, changedAt: null, changedBy: null, owed: false, ...over });
const lane = (over: Partial<SettleLaneRow> = {}): SettleLaneRow => ({ lane: 'record', mode: 'on', pausedBy: null, since: NOW, setBy: 'owner_ann', countsSince: NOW, ...over });
const CLOSE = { actor: 'auto:record', note: 'Filed automatically' };
const sanction = (reportId: string, kind: SanctionRow['kind']): SanctionRow =>
  ({ id: `x-${reportId}`, groupId: `g-${reportId}`, refCode: `M-${reportId}`, kind, targetType: 'subject', value: 's_tgt', startsAt: NOW, endsAt: null, reason: 'r', rule: 6, gapNote: null, gapStatus: null, roomId: null, actor: 'mod_ann', source: 'moderator', automated: false, pending: false, reportId }) as unknown as SanctionRow;

export function settleContract(name: string, make: () => Store): void {
  describe(`settle contract: ${name}`, () => {
    describe('the lanes', () => {
      it('none at first; a put is an upsert; each lane has its own row', () => {
        const s = settling(make());
        expect(s.settleLanes()).toEqual([]);
        s.putSettleLane(lane({ mode: 'trial' }));
        s.putSettleLane(lane({ lane: 'ai', mode: 'off', pausedBy: 'auto' }));
        s.putSettleLane(lane({ mode: 'on', pausedBy: 'sen_bo', countsSince: NOW + 5 }));
        expect([...s.settleLanes()].sort((a, b) => (a.lane < b.lane ? 1 : -1))).toEqual([lane({ mode: 'on', pausedBy: 'sen_bo', countsSince: NOW + 5 }), lane({ lane: 'ai', mode: 'off', pausedBy: 'auto' })]);
      });

      it('refuses an unknown lane or mode', () => {
        const s = settling(make());
        expect(() => s.putSettleLane(lane({ lane: 'other' as never }))).toThrow();
        expect(() => s.putSettleLane(lane({ mode: 'maybe' as never }))).toThrow();
      });
    });

    describe('settling a report', () => {
      it('closes it with the mark and writes its row, in one step; the change token moves', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        const token = s.changeToken();
        expect(s.settleReport(row('r1'), CLOSE)).toBe(true);
        expect(s.loadReport('r1')).toMatchObject({ status: 'dismissed', settled: 'record', badFaith: false, actionedAt: NOW + 1, actionedBy: 'auto:record', modNote: 'Filed automatically' });
        expect(s.loadSettles(['r1', 'none'])).toEqual([row('r1')]);
        expect(s.changeToken()).not.toBe(token);
      });

      it('answers false and writes nothing for a report that is closed, unknown or has a row', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        s.closeReport('r1', 'dismissed', false, 'mod_ann', NOW, 'n');
        expect(s.settleReport(row('r1'), CLOSE)).toBe(false);
        expect(s.settleReport(row('none'), CLOSE)).toBe(false);
        s.insertReport(report('r2'));
        s.insertSettle(row('r2', { state: 'sampled' }));
        expect(s.settleReport(row('r2'), CLOSE)).toBe(false);
        expect(s.loadReport('r2')?.status).toBe('open');
        expect(s.loadSettles(['r1', 'none'])).toEqual([]);
        expect(s.loadReport('r1')?.settled ?? null).toBeNull();
      });

      it('goes with the transaction it is in', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        expect(() =>
          s.transaction(() => {
            s.settleReport(row('r1'), CLOSE);
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadReport('r1')).toMatchObject({ status: 'open' });
        expect(s.loadReport('r1')?.settled ?? null).toBeNull();
        expect(s.loadSettles(['r1'])).toEqual([]);
      });

      it('a row that is not a settling leaves the report alone, and there is one a report', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        expect(s.insertSettle(row('r1', { state: 'trial' }))).toBe(true);
        expect(s.insertSettle(row('r1', { state: 'sampled' }))).toBe(false);
        expect(s.loadSettles(['r1'])).toEqual([row('r1', { state: 'trial' })]);
        expect(s.loadReport('r1')?.status).toBe('open');
        expect(s.insertSettle(row('none', { state: 'trial' }))).toBe(false);
      });
    });

    describe('reopening', () => {
      it('opens a settled report again, as it was, and the row says who', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        const before = s.loadReport('r1');
        s.settleReport(row('r1'), CLOSE);
        expect(s.reopenReport('r1', { by: 'mod_ann', at: NOW + 9 })).toBe(true);
        expect(s.loadReport('r1')).toEqual(before);
        expect(s.loadSettles(['r1'])).toEqual([row('r1', { state: 'reopened', changedAt: NOW + 9, changedBy: 'mod_ann' })]);
        expect(s.reopenReport('r1', { by: 'mod_bo', at: NOW + 10 })).toBe(false);
      });

      it('never opens a report a person closed', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        s.insertSettle(row('r1', { state: 'sampled' }));
        s.closeReport('r1', 'dismissed', false, 'mod_ann', NOW, 'n');
        expect(s.reopenReport('r1', { by: 'mod_ann', at: NOW })).toBe(false);
        expect(s.loadReport('r1')?.status).toBe('dismissed');
      });
    });

    describe('what is not a judgement of the reporter', () => {
      it('a settled report is in neither the reporter outcomes nor the tally of dismissals', () => {
        const s = settling(make());
        s.insertReport(report('r1', { targetSubject: 's_a' }));
        s.insertReport(report('r2', { targetSubject: 's_b' }));
        s.settleReport(row('r1'), CLOSE);
        expect(s.reporterOutcomes(['s_rep'], 0)).toEqual([]);
        expect(s.reporterTally(['s_rep'])).toMatchObject({ open: 1, dismissed: 0, badFaith: 0 });
        s.closeReport('r2', 'dismissed', false, 'mod_ann', NOW, 'n');
        expect(s.reporterOutcomes(['s_rep'], 0)).toMatchObject([{ noAction: 1 }]);
        s.reopenReport('r1', { by: 'mod_ann', at: NOW });
        s.closeReport('r1', 'dismissed', false, 'mod_ann', NOW, 'n');
        expect(s.reporterOutcomes(['s_rep'], 0)).toMatchObject([{ noAction: 2 }]);
      });
    });

    it('lists settled reports alone, or leaves them out', () => {
      const s = settling(make());
      for (const id of ['r1', 'r2', 'r3']) s.insertReport(report(id));
      s.settleReport(row('r1'), CLOSE);
      s.closeReport('r2', 'dismissed', false, 'mod_ann', NOW, 'n');
      const ids = (settled?: boolean) => s.listReports({ limit: 50, ...(settled === undefined ? {} : { settled }) }).map((r) => r.id).sort();
      expect(ids()).toEqual(['r1', 'r2', 'r3']);
      expect(ids(true)).toEqual(['r1']);
      expect(ids(false)).toEqual(['r2', 'r3']);
    });

    describe('the counts', () => {
      const seed = (s: Settling): void => {
        const make1 = (id: string, state: SettleRow['state'], at: number, end?: 'dismissed' | 'note' | 'warning', l: SettleRow['lane'] = 'record'): void => {
          s.insertReport(report(id, { targetSubject: `s_${id}` }));
          if (state === 'settled') return void s.settleReport(row(id, { at, lane: l }), CLOSE);
          s.insertSettle(row(id, { state, at, lane: l, rule: l === 'ai' ? 'ai' : 'repeat' }));
          if (end === undefined) return;
          if (end !== 'dismissed') s.insertSanctionGroup([{ ...sanction(id, end), value: `s_${id}` }]);
          s.closeReport(id, end === 'dismissed' ? 'dismissed' : 'actioned', false, 'mod_ann', at + 1, 'n');
        };
        make1('a', 'settled', NOW);
        make1('b', 'trial', NOW + 1);
        make1('c', 'trial', NOW + 2, 'dismissed');
        make1('d', 'sampled', NOW + 3, 'note');
        make1('e', 'sampled', NOW + 3 * DAY, 'warning');
        make1('f', 'left', NOW + 4, 'warning', 'ai');
        make1('g', 'trial', NOW - DAY, 'warning');
      };

      it('counts what a person has decided among the trial and the sample, and what they did that reached the player', () => {
        const s = settling(make());
        seed(s);
        expect(s.settleCounts('record', NOW)).toEqual({ settled: 1, trial: 2, sampled: 2, reopened: 0, left: 0, checked: 3, missed: 1, firstCheckedAt: NOW + 2, lastCheckedAt: NOW + 3 * DAY });
        expect(s.settleCounts('ai', NOW)).toEqual({ settled: 0, trial: 0, sampled: 0, reopened: 0, left: 1, checked: 0, missed: 0, firstCheckedAt: null, lastCheckedAt: null });
      });

      it('a reopened report is counted apart: people reopen what looks wrong, so it is no sample', () => {
        const s = settling(make());
        s.insertReport(report('r1'));
        s.settleReport(row('r1'), CLOSE);
        s.reopenReport('r1', { by: 'mod_ann', at: NOW + 2 });
        expect(s.settleCounts('record', NOW)).toMatchObject({ settled: 0, reopened: 1, checked: 0, missed: 0 });
      });
    });

    it('a penalty a moderator gives the person another way within three days is a miss too; a later one, a note or an automatic one is not', () => {
      const s = settling(make());
      const cases: Array<[string, Partial<SanctionRow>]> = [
        ['a', { startsAt: NOW + DAY }],
        ['b', { startsAt: NOW + 4 * DAY }],
        ['c', { kind: 'note', startsAt: NOW + DAY }],
        ['d', { source: 'auto_filter', startsAt: NOW + DAY }],
        ['e', { startsAt: NOW - 1 }],
      ];
      for (const [id, over] of cases) {
        s.insertReport(report(id, { targetSubject: `s_${id}` }));
        s.insertSettle(row(id, { state: 'sampled' }));
        s.insertSanctionGroup([{ ...sanction(id, 'warning'), value: `s_${id}`, reportId: undefined, ...over } as SanctionRow]);
        s.closeReport(id, 'dismissed', false, 'mod_ann', NOW + DAY, 'n');
      }
      expect(s.settleCounts('record', NOW)).toMatchObject({ checked: 5, missed: 1 });
    });

    describe('waiting, and what staff are still owed', () => {
      it('a waiting row moves on once and keeps what it owes; a settled one owes nothing; a waiting row never replaces another', () => {
        const s = settling(make());
        for (const id of ['a', 'b', 'c']) s.insertReport(report(id));
        for (const id of ['a', 'b']) expect(s.insertSettle(row(id, { state: 'waiting', owed: true }))).toBe(true);
        expect(s.insertSettle(row('a', { state: 'waiting', owed: false }))).toBe(false);
        expect(s.insertSettle(row('a', { state: 'left', code: 'note', at: NOW + 5 }))).toBe(true);
        expect(s.loadSettles(['a'])).toEqual([row('a', { state: 'left', code: 'note', at: NOW + 5, owed: true })]);
        expect(s.insertSettle(row('a', { state: 'trial' }))).toBe(false);
        expect(s.settleReport(row('b'), CLOSE)).toBe(true);
        expect(s.loadSettles(['b'])).toEqual([row('b')]);
        expect(s.settleCounts('record', 0)).toMatchObject({ settled: 1, left: 1 });
      });

      it('owed rows are listed while their report is open, until they are cleared', () => {
        const s = settling(make());
        for (const id of ['a', 'b', 'c', 'd']) s.insertReport(report(id));
        s.insertSettle(row('a', { state: 'waiting', owed: true }));
        s.insertSettle(row('b', { state: 'left', code: 'note', owed: true, at: NOW + 2 }));
        s.insertSettle(row('c', { state: 'left', code: 'note', owed: true, at: NOW + 1 }));
        s.insertSettle(row('d', { state: 'left', code: 'note' }));
        const ids = (waiting: boolean) => s.owedSettles({ waiting, limit: 10 }).map((r) => r.reportId).sort();
        expect(ids(false)).toEqual(['b', 'c']);
        expect(ids(true)).toEqual(['a', 'b', 'c']);
        s.clearSettleOwed('b');
        s.closeReport('c', 'dismissed', false, 'mod_ann', NOW, 'n');
        expect(ids(true)).toEqual(['a']);
      });

      it('due reports are the open ones past the hold with nothing decided, oldest first, paged; those left for a person are not in the way', () => {
        const s = settling(make());
        for (let i = 0; i < 6; i += 1) s.insertReport(report(`r${i}`, { createdAt: NOW + i }));
        s.insertReport(report('r1b', { createdAt: NOW + 1 }));
        s.insertSettle(row('r0', { state: 'left', code: 'note' }));
        s.insertSettle(row('r2', { state: 'waiting' }));
        s.closeReport('r3', 'dismissed', false, 'mod_ann', NOW, 'n');
        const page = (over: object = {}) => s.dueSettles({ until: NOW + 4, limit: 10, ...over }).map((r) => r.id);
        expect(page()).toEqual(['r1', 'r1b', 'r2', 'r4']);
        expect(page({ limit: 2 })).toEqual(['r1', 'r1b']);
        expect(page({ after: NOW + 1, afterId: 'r1' })).toEqual(['r1b', 'r2', 'r4']);
      });
    });

    it('Insights rows say which reports nobody decided', () => {
      const s = settling(make());
      for (const id of ['a', 'b']) s.insertReport(report(id));
      s.settleReport(row('a'), CLOSE);
      expect(s.insightRows(0, 10).map((r) => r.settled === true).sort()).toEqual([false, true]);
    });

    it('a row goes when its report does', () => {
      const s = settling(make());
      s.insertReport(report('old', { createdAt: NOW - 100 * DAY }));
      s.insertReport(report('new'));
      s.settleReport(row('old'), CLOSE);
      s.insertSettle(row('new', { state: 'trial' }));
      expect(s.purgeReports(NOW - 90 * DAY, NOW)).toBe(1);
      expect(s.loadSettles(['old', 'new']).map((r) => r.reportId)).toEqual(['new']);
    });
  });
}
