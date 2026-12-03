import { describe, expect, it } from 'vitest';
import type { Store, StoredReport } from '@chatwarden/core';

// The contract of the report, decision and report-query methods of the Store. One suite, run against every Store.

const H = 3_600_000;
const DAY = 24 * H;
const NOW = 1_800_000_000_000;

const report = (over: Partial<StoredReport> = {}): StoredReport => ({
  id: 'r1',
  createdAt: NOW,
  roomId: 'ROOM1',
  tags: { mode: 'ranked' },
  reporterSubject: 's_rep',
  reporterSeat: 'p1',
  reporterHandle: 'Rep',
  targetSubject: 's_tgt',
  targetSeat: 'p2',
  targetHandle: 'Tgt',
  category: 'harassment',
  note: 'rude',
  lineId: '3',
  excerpt: [
    { lineId: '3', ts: NOW - 5, seatId: 'p2', handle: 'Tgt', raw: 'zorbak "you"', delivered: null, blocked: true, audience: ['p1'], p: 0 },
    { lineId: '4', ts: NOW - 4, seatId: 'bot', handle: 'Bot', raw: 'beep', delivered: 'beep', blocked: false, audience: null, p: null },
  ],
  people: ['s_tgt'],
  status: 'open',
  ...over,
});

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

export function reportsContract(name: string, make: () => Store): void {
  describe(`reports contract: ${name}`, () => {
    describe('insertReport / loadReport', () => {
      it('stores every field and reads it back with status open and null decision columns', () => {
        const s = make();
        const r = report();
        expect(s.insertReport(r)).toBe(true);
        expect(s.loadReport('r1')).toEqual({
          ...r,
          reportedReason: null,
          detailAt: null,
          origin: null,
          originKey: null,
          urgent: false,
          evidenceRef: null,
          scope: null,
          entity: null,
          filedAfter: null,
          gameId: null,
          handoffAt: null,
          handoffBy: null,
          escalatedTo: null,
          escalatedBy: null,
          escalatedAt: null,
          status: 'open',
          badFaith: false,
          actionedAt: null,
          actionedBy: null,
          modNote: null,
          badFaithEvidence: null,
        });
      });

      it('filedAfter (the room time of a report filed after the game) round-trips; a report without one reads null, and 0 is not null', () => {
        const s = make();
        expect(s.insertReport(report({ id: 'r1', filedAfter: NOW - 3_600_000 }))).toBe(true);
        expect(s.insertReport(report({ id: 'r2', roomId: 'ROOM2' }))).toBe(true);
        expect(s.insertReport(report({ id: 'r3', roomId: 'ROOM3', filedAfter: null }))).toBe(true);
        expect(s.insertReport(report({ id: 'r4', roomId: 'ROOM4', filedAfter: 0 }))).toBe(true);
        expect(s.loadReport('r1')?.filedAfter).toBe(NOW - 3_600_000);
        expect(s.loadReport('r2')?.filedAfter).toBeNull();
        expect(s.loadReport('r3')?.filedAfter).toBeNull();
        expect(s.loadReport('r4')?.filedAfter).toBe(0);
        const listed = new Map(s.listReports({ limit: 10 }).map((r) => [r.id, r.filedAfter]));
        expect(listed.get('r1')).toBe(NOW - 3_600_000);
        expect(listed.get('r2')).toBeNull();
      });

      it('gameId (the game record a report cites) round-trips; a report without one reads null, and an empty list read carries it too', () => {
        const s = make();
        expect(s.insertReport(report({ id: 'r1', gameId: 'game_1:a-b.c' }))).toBe(true);
        expect(s.insertReport(report({ id: 'r2', roomId: 'ROOM2' }))).toBe(true);
        expect(s.insertReport(report({ id: 'r3', roomId: 'ROOM3', gameId: null }))).toBe(true);
        expect(s.loadReport('r1')?.gameId).toBe('game_1:a-b.c');
        expect(s.loadReport('r2')?.gameId).toBeNull();
        expect(s.loadReport('r3')?.gameId).toBeNull();
        const listed = new Map(s.listReports({ limit: 10 }).map((r) => [r.id, r.gameId]));
        expect(listed.get('r1')).toBe('game_1:a-b.c');
        expect(listed.get('r2')).toBeNull();
        expect(s.listReportsByPerson([report().targetSubject], 10).find((r) => r.id === 'r1')?.gameId).toBe('game_1:a-b.c');
      });

      it('activityCheck (the check made when the report was filed) round-trips through every read; a report without one reads none', () => {
        const s = make();
        const check = {
          verdict: 'supports' as const,
          why: 'idle' as const,
          idleStretches: 3,
          longestIdleMs: 250_000,
          awayMs: 61_000,
          playedMs: 1_320_000,
          window: { from: NOW - 1_320_000, to: NOW },
        };
        expect(s.insertReport(report({ id: 'r1', activityCheck: check }))).toBe(true);
        expect(s.insertReport(report({ id: 'r2', roomId: 'ROOM2' }))).toBe(true);
        expect(s.insertReport(report({ id: 'r3', roomId: 'ROOM3', activityCheck: null }))).toBe(true);
        expect(s.loadReport('r1')?.activityCheck).toEqual(check);
        expect(s.loadReport('r2')?.activityCheck ?? null).toBeNull();
        expect(s.loadReport('r3')?.activityCheck ?? null).toBeNull();
        const listed = new Map(s.listReports({ limit: 10 }).map((r) => [r.id, r.activityCheck ?? null]));
        expect(listed.get('r1')).toEqual(check);
        expect(listed.get('r2')).toBeNull();
        expect(s.listReportsByPerson([report().targetSubject], 10).find((r) => r.id === 'r1')?.activityCheck).toEqual(check);
        expect(s.loadReportInScope?.('r1', ['creator:alice'])?.activityCheck ?? null).toBeNull();
      });

      it('every verdict and why the check can carry is stored as given, zeros included', () => {
        const s = make();
        const unclear = { verdict: 'unclear' as const, why: 'no_game' as const, idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 0, window: { from: NOW, to: NOW } };
        expect(s.insertReport(report({ id: 'r1', activityCheck: unclear }))).toBe(true);
        expect(s.loadReport('r1')?.activityCheck).toEqual(unclear);
        const whys = ['idle', 'away', 'left', 'timed_out', 'active', 'not_tracked', 'too_short', 'no_game'] as const;
        whys.forEach((why, i) => {
          const c = { ...unclear, verdict: why === 'active' ? ('contradicts' as const) : ('supports' as const), why };
          expect(s.insertReport(report({ id: `w${i}`, roomId: `ROOMW${i}`, activityCheck: c }))).toBe(true);
          expect(s.loadReport(`w${i}`)?.activityCheck).toEqual(c);
        });
      });

      it('the stored check is a copy: changing what was inserted or what was read changes nothing stored', () => {
        const s = make();
        const check = { verdict: 'contradicts' as const, why: 'active' as const, idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 600_000, window: { from: NOW - 600_000, to: NOW } };
        s.insertReport(report({ id: 'r1', activityCheck: check }));
        check.playedMs = 1;
        check.window.to = 0;
        const read = s.loadReport('r1')!;
        expect(read.activityCheck).toMatchObject({ playedMs: 600_000, window: { from: NOW - 600_000, to: NOW } });
        read.activityCheck!.playedMs = 2;
        expect(s.loadReport('r1')?.activityCheck?.playedMs).toBe(600_000);
      });

      describe('a pending activity check (fix round 1)', () => {
        const pending = (settleAt: number) => ({
          verdict: 'pending' as const,
          why: 'checking' as const,
          idleStretches: 0,
          longestIdleMs: 0,
          awayMs: 10_000,
          playedMs: 600_000,
          window: { from: NOW - 600_000, to: NOW },
          settleAt,
        });
        const settled = { verdict: 'supports' as const, why: 'away' as const, idleStretches: 0, longestIdleMs: 0, awayMs: 100_000, playedMs: 600_000, window: { from: NOW - 600_000, to: NOW } };

        it('a pending check round-trips with its settleAt', () => {
          const s = make();
          expect(s.insertReport(report({ id: 'r1', activityCheck: pending(NOW + 90_000) }))).toBe(true);
          expect(s.loadReport('r1')?.activityCheck).toEqual(pending(NOW + 90_000));
        });

        it('settleActivityCheck replaces a pending check, once, and answers true', () => {
          const s = make();
          s.insertReport(report({ id: 'r1', activityCheck: pending(NOW + 90_000) }));
          expect(s.settleActivityCheck?.('r1', settled)).toBe(true);
          expect(s.loadReport('r1')?.activityCheck).toEqual(settled);
          expect(s.loadReport('r1')?.activityCheck).not.toHaveProperty('settleAt');
        });

        it('refuses to change a settled check, a report with no check, and an unknown report (false, nothing changes)', () => {
          const s = make();
          s.insertReport(report({ id: 'r1', activityCheck: pending(NOW + 90_000) }));
          s.insertReport(report({ id: 'r2', roomId: 'ROOM2' }));
          s.insertReport(report({ id: 'r3', roomId: 'ROOM3', activityCheck: settled }));
          const other = { ...settled, verdict: 'contradicts' as const, why: 'active' as const, awayMs: 0 };
          expect(s.settleActivityCheck?.('r1', settled)).toBe(true);
          expect(s.settleActivityCheck?.('r1', other)).toBe(false);
          expect(s.settleActivityCheck?.('r2', settled)).toBe(false);
          expect(s.settleActivityCheck?.('r3', other)).toBe(false);
          expect(s.settleActivityCheck?.('nope', settled)).toBe(false);
          expect(s.loadReport('r1')?.activityCheck).toEqual(settled);
          expect(s.loadReport('r2')?.activityCheck ?? null).toBeNull();
          expect(s.loadReport('r3')?.activityCheck).toEqual(settled);
        });

        it('touches nothing else of the report', () => {
          const s = make();
          s.insertReport(report({ id: 'r1', gameId: 'g1', activityCheck: pending(NOW + 90_000) }));
          const before = s.loadReport('r1')!;
          s.settleActivityCheck?.('r1', settled);
          expect(s.loadReport('r1')).toEqual({ ...before, activityCheck: settled });
        });

        it('is undone with its transaction', () => {
          const s = make();
          s.insertReport(report({ id: 'r1', activityCheck: pending(NOW + 90_000) }));
          expect(() =>
            s.transaction(() => {
              s.settleActivityCheck?.('r1', settled);
              throw new Error('undo');
            }),
          ).toThrow('undo');
          expect(s.loadReport('r1')?.activityCheck?.verdict).toBe('pending');
        });

        it('listPendingActivityChecks gives the due pending ones, oldest first, and only those', () => {
          const s = make();
          s.insertReport(report({ id: 'a', roomId: 'RA', createdAt: NOW - 3000, activityCheck: pending(NOW - 10) }));
          s.insertReport(report({ id: 'b', roomId: 'RB', createdAt: NOW - 2000, activityCheck: pending(NOW) }));
          s.insertReport(report({ id: 'c', roomId: 'RC', createdAt: NOW - 1000, activityCheck: pending(NOW + 1) }));
          s.insertReport(report({ id: 'd', roomId: 'RD', createdAt: NOW - 2500, activityCheck: settled }));
          s.insertReport(report({ id: 'e', roomId: 'RE', createdAt: NOW - 2400 }));
          s.insertReport(report({ id: 'f', roomId: 'RF', createdAt: NOW - 9_000_000, activityCheck: pending(NOW - 10) }));
          expect(ids(s.listPendingActivityChecks?.(NOW - 100_000, NOW, 10) ?? [])).toEqual(['a', 'b']);
          expect(ids(s.listPendingActivityChecks?.(NOW - 10_000_000, NOW, 10) ?? [])).toEqual(['f', 'a', 'b']);
          expect(ids(s.listPendingActivityChecks?.(NOW - 100_000, NOW, 1) ?? [])).toEqual(['a']);
          expect(ids(s.listPendingActivityChecks?.(NOW - 100_000, NOW + 5, 10) ?? [])).toEqual(['a', 'b', 'c']);
          expect(s.listPendingActivityChecks?.(NOW - 100_000, NOW - 100, 10)).toEqual([]);
        });

        it('what it lists is the whole record, with its check, and settling takes it off the list', () => {
          const s = make();
          s.insertReport(report({ id: 'a', createdAt: NOW - 3000, gameId: 'g9', activityCheck: pending(NOW - 10) }));
          const [row] = s.listPendingActivityChecks?.(NOW - 100_000, NOW, 10) ?? [];
          expect(row).toMatchObject({ id: 'a', gameId: 'g9', roomId: 'ROOM1', targetSubject: 's_tgt', activityCheck: pending(NOW - 10) });
          s.settleActivityCheck?.('a', settled);
          expect(s.listPendingActivityChecks?.(NOW - 100_000, NOW, 10)).toEqual([]);
        });
      });

      it('a check does not change the duplicate check or the other columns', () => {
        const s = make();
        const check = { verdict: 'unclear' as const, why: 'too_short' as const, idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 5, window: { from: NOW - 5, to: NOW } };
        expect(s.insertReport(report({ id: 'r1', gameId: 'g1', activityCheck: check }))).toBe(true);
        expect(s.insertReport(report({ id: 'r2' }))).toBe(false);
        expect(s.loadReport('r1')).toMatchObject({ gameId: 'g1', note: 'rude', activityCheck: check });
      });

      it('a game id does not change the duplicate check or the other columns', () => {
        const s = make();
        const r = report({ id: 'r1', gameId: 'g1', filedAfter: NOW - 1 });
        expect(s.insertReport(r)).toBe(true);
        expect(s.insertReport(report({ id: 'r2', gameId: 'g2' }))).toBe(false);
        expect(s.loadReport('r1')).toMatchObject({ reporterSubject: r.reporterSubject, targetSubject: r.targetSubject, gameId: 'g1', filedAfter: NOW - 1 });
      });

      it('a report filed after the game keeps its other columns as for any report (reporter, target, excerpt, people, tags)', () => {
        const s = make();
        const r = report({ filedAfter: NOW - 1 });
        s.insertReport(r);
        expect(s.loadReport('r1')).toMatchObject({ reporterSubject: r.reporterSubject, targetSubject: r.targetSubject, excerpt: r.excerpt, people: r.people, tags: r.tags, filedAfter: NOW - 1 });
      });

      it('a null note, a null line id, an empty excerpt, people and tags round-trip', () => {
        const s = make();
        s.insertReport(report({ note: null, lineId: null, excerpt: [], people: [], tags: {} }));
        expect(s.loadReport('r1')).toMatchObject({ note: null, lineId: null, excerpt: [], people: [], tags: {} });
      });

      it('loadReport is null for an unknown id', () => {
        const s = make();
        s.insertReport(report());
        expect(s.loadReport('nope')).toBeNull();
        expect(s.loadReport('R1')).toBeNull();
      });

      it('returns false and writes nothing for the same reporter, target and room', () => {
        const s = make();
        expect(s.insertReport(report())).toBe(true);
        expect(s.insertReport(report({ id: 'r2', category: 'spam', createdAt: NOW + 1 }))).toBe(false);
        expect(s.loadReport('r2')).toBeNull();
        expect(s.listReports({ limit: 10 })).toHaveLength(1);
      });

      it('controls: another room, target or reporter is a new row', () => {
        const s = make();
        expect(s.insertReport(report())).toBe(true);
        expect(s.insertReport(report({ id: 'r2', roomId: 'ROOM2' }))).toBe(true);
        expect(s.insertReport(report({ id: 'r3', targetSubject: 's_other' }))).toBe(true);
        expect(s.insertReport(report({ id: 'r4', reporterSubject: 's_other' }))).toBe(true);
      });

      it('a duplicate report id throws rather than returning false', () => {
        const s = make();
        s.insertReport(report());
        expect(() => s.insertReport(report({ roomId: 'ROOM9' }))).toThrow();
        expect(s.listReports({ limit: 10 })).toHaveLength(1);
      });

      it('is rolled back with the enclosing transaction', () => {
        const s = make();
        expect(() =>
          s.transaction(() => {
            s.insertReport(report());
            throw new Error('boom');
          }),
        ).toThrow('boom');
        expect(s.loadReportActivity(0)).toEqual([]);
        expect(s.loadReport('r1')).toBeNull();
      });

      it('the stored record is a copy: editing what was inserted or what was read changes nothing', () => {
        const s = make();
        const r = report();
        s.insertReport(r);
        r.excerpt[0]!.raw = 'tampered';
        r.people.push('s_x');
        const read = s.loadReport('r1');
        read!.excerpt[0]!.raw = 'tampered again';
        expect(s.loadReport('r1')?.excerpt[0]?.raw).toBe('zorbak "you"');
        expect(s.loadReport('r1')?.people).toEqual(['s_tgt']);
      });
    });

    describe('closeReport', () => {
      it('closes an open report once: status, bad-faith mark, time, actor and note', () => {
        const s = make();
        s.insertReport(report());
        expect(s.closeReport('r1', 'actioned', false, 'mod', NOW + 50, 'done')).toBe(true);
        expect(s.loadReport('r1')).toMatchObject({
          status: 'actioned',
          badFaith: false,
          actionedAt: NOW + 50,
          actionedBy: 'mod',
          modNote: 'done',
          badFaithEvidence: null,
        });
      });

      it('stores the bad-faith evidence; omitted evidence reads back null', () => {
        const s = make();
        s.insertReport(report());
        s.insertReport(report({ id: 'r2', roomId: 'R2' }));
        s.closeReport('r1', 'dismissed', true, 'mod', NOW + 1, 'n', 'it was a joke');
        s.closeReport('r2', 'dismissed', false, 'mod', NOW + 1, 'n');
        expect(s.loadReport('r1')).toMatchObject({ status: 'dismissed', badFaith: true, badFaithEvidence: 'it was a joke' });
        expect(s.loadReport('r2')?.badFaithEvidence).toBeNull();
      });

      it('a second close changes nothing and returns false (the first closer wins, evidence included)', () => {
        const s = make();
        s.insertReport(report());
        expect(s.closeReport('r1', 'dismissed', true, 'first', NOW + 1, 'one', 'ev1')).toBe(true);
        expect(s.closeReport('r1', 'actioned', false, 'second', NOW + 2, 'two', 'ev2')).toBe(false);
        expect(s.loadReport('r1')).toMatchObject({
          status: 'dismissed',
          badFaith: true,
          actionedBy: 'first',
          actionedAt: NOW + 1,
          modNote: 'one',
          badFaithEvidence: 'ev1',
        });
      });

      it('an unknown id is false', () => {
        expect(make().closeReport('nope', 'actioned', false, 'mod', NOW, 'n')).toBe(false);
      });

      it('rejects an invalid status and writes nothing', () => {
        const s = make();
        s.insertReport(report());
        expect(() => s.closeReport('r1', 'open' as never, false, 'mod', NOW, 'n')).toThrow();
        expect(s.loadReport('r1')?.status).toBe('open');
      });

      it('rolls back with the surrounding transaction', () => {
        const s = make();
        s.insertReport(report());
        expect(() =>
          s.transaction(() => {
            s.closeReport('r1', 'dismissed', true, 'mod', NOW + 5, 'n', 'ev');
            throw new Error('boom');
          }),
        ).toThrow('boom');
        expect(s.loadReport('r1')).toMatchObject({
          status: 'open',
          badFaith: false,
          actionedAt: null,
          actionedBy: null,
          modNote: null,
          badFaithEvidence: null,
        });
      });
    });

    describe('insertDecision / findDecision', () => {
      it('stores and finds a decision; an unknown key is null', () => {
        const s = make();
        s.insertDecision('k1', 'r1', NOW, '{"ok":true}');
        expect(s.findDecision('k1')).toEqual({ key: 'k1', reportId: 'r1', at: NOW, resultJson: '{"ok":true}' });
        expect(s.findDecision('k2')).toBeNull();
        expect(s.findDecision('K1')).toBeNull();
      });

      it('a duplicate key throws and leaves the first row alone', () => {
        const s = make();
        s.insertDecision('k1', 'r1', NOW, '{"first":true}');
        expect(() => s.insertDecision('k1', 'r2', NOW + 1, '{"second":true}')).toThrow();
        expect(s.findDecision('k1')).toEqual({ key: 'k1', reportId: 'r1', at: NOW, resultJson: '{"first":true}' });
      });

      it('rolls back with the surrounding transaction', () => {
        const s = make();
        expect(() =>
          s.transaction(() => {
            s.insertDecision('k1', 'r1', NOW, '{}');
            throw new Error('boom');
          }),
        ).toThrow('boom');
        expect(s.findDecision('k1')).toBeNull();
      });

      it('the returned decision is a copy', () => {
        const s = make();
        s.insertDecision('k1', 'r1', NOW, '{}');
        const d = s.findDecision('k1');
        d!.resultJson = 'tampered';
        expect(s.findDecision('k1')?.resultJson).toBe('{}');
      });
    });

    describe('loadReportActivity / loadRoomReportPairs', () => {
      it('returns light rows at or after since, oldest first', () => {
        const s = make();
        s.insertReport(report({ id: 'c', roomId: 'C', createdAt: NOW + 20 }));
        s.insertReport(report({ id: 'a', roomId: 'A', createdAt: NOW }));
        s.insertReport(report({ id: 'b', roomId: 'B', createdAt: NOW + 10 }));
        expect(s.loadReportActivity(NOW + 10)).toEqual([
          { reporter: 's_rep', target: 's_tgt', roomId: 'B', createdAt: NOW + 10 },
          { reporter: 's_rep', target: 's_tgt', roomId: 'C', createdAt: NOW + 20 },
        ]);
        expect(s.loadReportActivity(0).map((r) => r.roomId)).toEqual(['A', 'B', 'C']);
        expect(s.loadReportActivity(NOW + 21)).toEqual([]);
      });

      it('lists the pairs of one room only', () => {
        const s = make();
        s.insertReport(report({ id: 'a', roomId: 'A' }));
        s.insertReport(report({ id: 'b', roomId: 'B', reporterSubject: 's_x' }));
        expect(s.loadRoomReportPairs('A')).toEqual([{ reporter: 's_rep', target: 's_tgt' }]);
        expect(s.loadRoomReportPairs('B')).toEqual([{ reporter: 's_x', target: 's_tgt' }]);
        expect(s.loadRoomReportPairs('none')).toEqual([]);
      });
    });

    describe('loadBadFaithMarks', () => {
      it('returns bad-faith dismissals actioned at or after since, and nothing else', () => {
        const s = make();
        const mark = (id: string, room: string, badFaith: boolean, at: number | null) => {
          s.insertReport(report({ id, roomId: room }));
          if (at !== null) s.closeReport(id, 'dismissed', badFaith, 'mod', at, 'n');
        };
        mark('a', 'A', true, NOW - DAY);
        mark('b', 'B', true, NOW - 30 * DAY); // exactly since
        mark('c', 'C', true, NOW - 30 * DAY - 1); // too old
        mark('d', 'D', false, NOW - DAY); // not bad faith
        mark('e', 'E', true, null); // never closed
        // Most recently actioned first.
        expect(s.loadBadFaithMarks(NOW - 30 * DAY)).toEqual([
          { reporter: 's_rep', actionedAt: NOW - DAY },
          { reporter: 's_rep', actionedAt: NOW - 30 * DAY },
        ]);
      });

      it('orders by actionedAt descending, ties in write order', () => {
        const s = make();
        for (const [id, at] of [['a', NOW + 1], ['b', NOW + 3], ['c', NOW + 3], ['d', NOW + 2]] as const) {
          s.insertReport(report({ id, roomId: id, reporterSubject: `s_${id}` }));
          s.closeReport(id, 'dismissed', true, 'mod', at, 'n');
        }
        expect(s.loadBadFaithMarks(0).map((m) => m.reporter)).toEqual(['s_b', 's_c', 's_d', 's_a']);
      });
    });

    describe('listReports', () => {
      const seeded = (s: Store) => {
        // r1..r6 with three at the same instant, so the id tie-break shows.
        const times = [NOW, NOW + 10, NOW + 10, NOW + 10, NOW + 20, NOW + 30];
        times.forEach((createdAt, i) => {
          s.insertReport(report({ id: `r${i + 1}`, createdAt, reporterSubject: `s_rep${i}` }));
        });
        s.closeReport('r2', 'actioned', false, 'mod', NOW + 100, 'n');
        s.closeReport('r3', 'dismissed', true, 'mod', NOW + 100, 'n', 'ev');
        s.closeReport('r5', 'actioned', false, 'mod', NOW + 100, 'n');
      };

      it('newest first, ties on createdAt broken by id descending', () => {
        const s = make();
        seeded(s);
        expect(ids(s.listReports({ limit: 10 }))).toEqual(['r6', 'r5', 'r4', 'r3', 'r2', 'r1']);
      });

      it('returns whole records with the decision columns', () => {
        const s = make();
        seeded(s);
        const [row] = s.listReports({ status: 'dismissed', limit: 5 });
        expect(row).toEqual(s.loadReport('r3'));
        expect(row).toMatchObject({ status: 'dismissed', badFaith: true, actionedBy: 'mod', badFaithEvidence: 'ev' });
        expect(row?.excerpt).toEqual(report().excerpt);
      });

      it('filters by status', () => {
        const s = make();
        seeded(s);
        expect(ids(s.listReports({ status: 'open', limit: 10 }))).toEqual(['r6', 'r4', 'r1']);
        expect(ids(s.listReports({ status: 'actioned', limit: 10 }))).toEqual(['r5', 'r2']);
        expect(ids(s.listReports({ status: 'dismissed', limit: 10 }))).toEqual(['r3']);
      });

      it('ties break by code point, like SQLite bytes', () => {
        const s = make();
        s.insertReport(report({ id: '\uFF21', createdAt: NOW, reporterSubject: 's_1' }));
        s.insertReport(report({ id: '\u{1F600}', createdAt: NOW, reporterSubject: 's_2' }));
        expect(ids(s.listReports({ limit: 9 }))).toEqual(['\u{1F600}', '\uFF21']);
        expect(ids(s.listReports({ limit: 9, before: NOW, beforeId: '\u{1F600}' }))).toEqual(['\uFF21']);
        expect(ids(s.listReportsByPerson(['s_tgt'], 9))).toEqual(['\u{1F600}', '\uFF21']);
      });

      it('walking the list two at a time by the cursor shows every row once, when several tie on createdAt', () => {
        const s = make();
        for (let i = 1; i <= 9; i++) s.insertReport(report({ id: `t${i}`, createdAt: NOW + (i <= 5 ? 5 : 6), reporterSubject: `s_t${i}` }));
        const all: string[] = [];
        let cursor: { before: number; beforeId: string } | undefined;
        for (;;) {
          const page = s.listReports({ limit: 2, ...(cursor ?? {}) });
          if (page.length === 0) break;
          all.push(...ids(page));
          const last = page[page.length - 1];
          if (last === undefined) break;
          cursor = { before: last.createdAt, beforeId: last.id };
        }
        expect(all).toEqual(['t9', 't8', 't7', 't6', 't5', 't4', 't3', 't2', 't1']);
      });

      it('before (exclusive) pages by time; with beforeId it splits an exact tie', () => {
        const s = make();
        seeded(s);
        expect(ids(s.listReports({ before: NOW + 10, limit: 10 }))).toEqual(['r1']);
        expect(ids(s.listReports({ before: NOW + 10, beforeId: 'r3', limit: 10 }))).toEqual(['r2', 'r1']);
        expect(ids(s.listReports({ before: NOW + 10, beforeId: 'r4', limit: 2 }))).toEqual(['r3', 'r2']);
        expect(ids(s.listReports({ before: NOW + 10, beforeId: 'r1', limit: 10 }))).toEqual(['r1']);
        expect(ids(s.listReports({ before: NOW, limit: 10 }))).toEqual([]);
        expect(ids(s.listReports({ status: 'open', before: NOW + 10, beforeId: 'r4', limit: 10 }))).toEqual(['r1']);
        expect(ids(s.listReports({ beforeId: 'r3', limit: 10 }))).toHaveLength(6);
      });

      it('limit is clamped to 1..200 and a fraction is floored', () => {
        const s = make();
        for (let i = 0; i < 210; i++) s.insertReport(report({ id: `q${i}`, createdAt: NOW + i, reporterSubject: `s${i}` }));
        expect(s.listReports({ limit: 500 })).toHaveLength(200);
        expect(s.listReports({ limit: 200 })).toHaveLength(200);
        expect(s.listReports({ limit: 0 })).toHaveLength(1);
        expect(s.listReports({ limit: -4 })).toHaveLength(1);
        expect(s.listReports({ limit: 3.8 })).toHaveLength(3);
        expect(s.listReports({ limit: 5 })).toHaveLength(5);
      });

      it('an empty store lists nothing', () => {
        expect(make().listReports({ limit: 10 })).toEqual([]);
      });
    });

    describe('reporterOutcomes', () => {
      // Reporter-accuracy read: a reporter's DECIDED reports (filed at or after `since`) split by outcome.
      type Outcomes = Array<{ reporter: string; actioned: number; noAction: number; badFaith: number }>;
      const outcomes = (s: Store, reporters: string[], since: number): Outcomes => {
        if (s.reporterOutcomes === undefined) throw new Error('this store has no reporterOutcomes');
        return s.reporterOutcomes(reporters, since);
      };
      let n = 0;
      /** One report in its own room (the UNIQUE index never trips), closed as given (or left open). */
      const filed = (s: Store, reporter: string, how: 'open' | 'upheld' | 'noted' | 'dismissed' | 'bad_faith', createdAt = NOW) => {
        const id = `o${++n}`;
        s.insertReport(report({ id, roomId: `OR${n}`, createdAt, reporterSubject: reporter, targetSubject: `s_t${n}`, people: [`s_t${n}`] }));
        if (how === 'upheld' || how === 'noted') s.closeReport(id, 'actioned', false, 'mod', createdAt + 1, 'n');
        if (how === 'dismissed') s.closeReport(id, 'dismissed', false, 'mod', createdAt + 1, 'n');
        if (how === 'bad_faith') s.closeReport(id, 'dismissed', true, 'mod', createdAt + 1, 'n', 'evidence');
        return id;
      };
      const sorted = (rows: Outcomes) => [...rows].sort((a, b) => (a.reporter < b.reporter ? -1 : 1));

      it('splits decided reports by outcome: actioned, dismissed, dismissed with the bad-faith mark', () => {
        const s = make();
        for (const how of ['upheld', 'noted', 'dismissed', 'dismissed', 'dismissed', 'bad_faith'] as const) filed(s, 's_a', how);
        expect(outcomes(s, ['s_a'], 0)).toEqual([{ reporter: 's_a', actioned: 2, noAction: 3, badFaith: 1, overturned: 0 }]);
      });

      it('bad-faith dismissals are badFaith, not noAction', () => {
        const s = make();
        filed(s, 's_a', 'bad_faith');
        filed(s, 's_a', 'bad_faith');
        expect(outcomes(s, ['s_a'], 0)).toEqual([{ reporter: 's_a', actioned: 0, noAction: 0, badFaith: 2, overturned: 0 }]);
      });

      it('excludes open reports (a reporter with only open reports has no row)', () => {
        const s = make();
        filed(s, 's_a', 'open');
        filed(s, 's_a', 'open');
        filed(s, 's_b', 'open');
        filed(s, 's_b', 'dismissed');
        expect(outcomes(s, ['s_a', 's_b'], 0)).toEqual([{ reporter: 's_b', actioned: 0, noAction: 1, badFaith: 0, overturned: 0 }]);
      });

      it('honours since on the filing time: a report filed exactly at since counts, one a millisecond earlier does not', () => {
        const s = make();
        filed(s, 's_a', 'dismissed', NOW - 1);
        filed(s, 's_a', 'dismissed', NOW);
        filed(s, 's_a', 'upheld', NOW + 1);
        expect(outcomes(s, ['s_a'], NOW)).toEqual([{ reporter: 's_a', actioned: 1, noAction: 1, badFaith: 0, overturned: 0 }]);
        expect(outcomes(s, ['s_a'], NOW + 2)).toEqual([]);
        expect(outcomes(s, ['s_a'], NOW - 1)).toEqual([{ reporter: 's_a', actioned: 1, noAction: 2, badFaith: 0, overturned: 0 }]);
      });

      it('an empty list gives []', () => {
        const s = make();
        filed(s, 's_a', 'dismissed');
        expect(outcomes(s, [], 0)).toEqual([]);
      });

      it('gives one row per stored reporter id, so aliases are folded by the caller', () => {
        const s = make();
        filed(s, 's_a', 'dismissed');
        filed(s, 's_a', 'upheld');
        filed(s, 's_a2', 'dismissed');
        filed(s, 's_other', 'dismissed');
        expect(sorted(outcomes(s, ['s_a', 's_a2'], 0))).toEqual([
          { reporter: 's_a', actioned: 1, noAction: 1, badFaith: 0, overturned: 0 },
          { reporter: 's_a2', actioned: 0, noAction: 1, badFaith: 0, overturned: 0 },
        ]);
      });

      it('controls: an unknown reporter, a similar id and an injection string match nothing; reports against a person are not theirs', () => {
        const s = make();
        filed(s, 's_a', 'dismissed');
        expect(outcomes(s, ['s_zzz'], 0)).toEqual([]);
        expect(outcomes(s, ['s_'], 0)).toEqual([]);
        expect(outcomes(s, ["s_a' OR 1=1 --"], 0)).toEqual([]);
        // s_t1 is the TARGET of the report above, not a reporter.
        expect(outcomes(s, ['s_t1'], 0)).toEqual([]);
      });

      it('reads a long list of reporters and agrees with a short one', () => {
        const s = make();
        for (let i = 0; i < 3; i++) filed(s, 's_a', 'dismissed');
        const many = Array.from({ length: 700 }, (_, i) => `s_none${i}`);
        expect(outcomes(s, [...many, 's_a'], 0)).toEqual([{ reporter: 's_a', actioned: 0, noAction: 3, badFaith: 0, overturned: 0 }]);
      });
    });

    describe('listReportsByPerson', () => {
      const seeded = (s: Store) => {
        // Reports against s_a (two aliases: s_a and s_a2), s_b, and one filed BY s_a against s_b.
        const rows: Array<[string, number, string, string]> = [
          ['p1', NOW, 's_a', 's_x1'],
          ['p2', NOW + 10, 's_a2', 's_x2'],
          ['p3', NOW + 10, 's_a', 's_x3'],
          ['p4', NOW + 20, 's_b', 's_x4'],
          ['p5', NOW + 30, 's_b', 's_a'],
          ['p6', NOW + 40, 's_a', 's_x5'],
        ];
        for (const [id, createdAt, targetSubject, reporterSubject] of rows) {
          s.insertReport(report({ id, createdAt, targetSubject, reporterSubject, people: [targetSubject] }));
        }
        s.closeReport('p3', 'actioned', false, 'mod', NOW + 100, 'n');
      };

      it('lists reports AGAINST the person only, newest first, ties by id descending', () => {
        const s = make();
        seeded(s);
        expect(ids(s.listReportsByPerson(['s_a'], 10))).toEqual(['p6', 'p3', 'p1']);
        expect(ids(s.listReportsByPerson(['s_b'], 10))).toEqual(['p5', 'p4']);
      });

      it('reads every alias given, and returns whole records with the decision columns', () => {
        const s = make();
        seeded(s);
        const rows = s.listReportsByPerson(['s_a', 's_a2'], 10);
        expect(ids(rows)).toEqual(['p6', 'p3', 'p2', 'p1']);
        expect(rows.find((r) => r.id === 'p3')).toMatchObject({ status: 'actioned', actionedBy: 'mod', modNote: 'n' });
        expect(rows[0]?.excerpt.length).toBeGreaterThan(0);
      });

      it('limit is clamped to 1..200 and a fraction is floored', () => {
        const s = make();
        seeded(s);
        expect(ids(s.listReportsByPerson(['s_a'], 2))).toEqual(['p6', 'p3']);
        expect(s.listReportsByPerson(['s_a'], 0)).toHaveLength(1);
        expect(s.listReportsByPerson(['s_a'], -4)).toHaveLength(1);
        expect(s.listReportsByPerson(['s_a'], 2.9)).toHaveLength(2);
        expect(s.listReportsByPerson(['s_a'], 9999)).toHaveLength(3);
      });

      it('controls: an unknown person, an empty list, or a similar id matches nothing', () => {
        const s = make();
        seeded(s);
        expect(s.listReportsByPerson(['s_zzz'], 10)).toEqual([]);
        expect(s.listReportsByPerson([], 10)).toEqual([]);
        expect(s.listReportsByPerson(['s_'], 10)).toEqual([]);
        expect(s.listReportsByPerson(["s_a' OR 1=1 --"], 10)).toEqual([]);
      });
    });
  });
}
