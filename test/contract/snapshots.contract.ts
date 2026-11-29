import { describe, expect, it } from 'vitest';
import type { ErasePlan, EvidenceSnapshotRow, Store } from '@chatwarden/core';

// The contract of evidence snapshots (0.3.0): `insertEvidenceSnapshot`, `loadEvidenceSnapshot` and `purgeEvidenceSnapshots`, the optional methods that keep a copy of a room's
// chat taken at a moment that matters, and what an export and an erase do with the lines in it (the same as for a report's excerpt). One suite, run against every Store;
// SqliteStore is the reference. `dump` (optional) turns a whole store into one string, to prove no line of an erased person survives in any table.

interface WithSnapshots {
  insertEvidenceSnapshot(row: EvidenceSnapshotRow): boolean;
  loadEvidenceSnapshot(id: string): EvidenceSnapshotRow | null;
  purgeEvidenceSnapshots(before: number): number;
}

const snaps = (s: Store): Store & WithSnapshots => {
  if (s.insertEvidenceSnapshot === undefined || s.loadEvidenceSnapshot === undefined || s.purgeEvidenceSnapshots === undefined) {
    throw new Error('this store has no snapshot methods');
  }
  return s as Store & WithSnapshots;
};

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const line = (n: number, p: number | null, handle: string, raw: string) => ({
  lineId: String(n),
  ts: NOW - 10_000 + n,
  seatId: p === null ? 'p9' : `p${p + 1}`,
  handle,
  raw,
  delivered: raw,
  blocked: false,
  audience: null as string[] | null,
  p,
});

const snapshot = (id: string, over: Partial<EvidenceSnapshotRow> = {}): EvidenceSnapshotRow => ({
  id,
  roomId: `ROOM-${id}`,
  createdAt: NOW,
  excerpt: [line(1, 0, 'Fenrisk', 'zorbak first'), line(2, 1, 'Tarvo', 'vlemmo second')],
  people: ['s_snap_a', 's_snap_b'],
  tags: { mode: 'ranked' },
  ...over,
});

const plan = (over: Partial<ErasePlan> = {}): ErasePlan => ({ subjects: ['s_snap_a'], mode: 'none', heldReportIds: new Set(), receiptId: 'e_snap', at: NOW, ...over });

export function snapshotsContract(name: string, make: () => Store, dump?: (s: Store) => string): void {
  describe(`snapshots contract: ${name}`, () => {
    const seedPeople = async (s: Store): Promise<void> => {
      for (const id of ['s_snap_a', 's_snap_b', 's_snap_c']) await s.saveSubject({ id, createdAt: NOW - 100 * DAY, mergedInto: null });
    };

    it('has the three methods', () => {
      const s = make();
      expect(typeof s.insertEvidenceSnapshot).toBe('function');
      expect(typeof s.loadEvidenceSnapshot).toBe('function');
      expect(typeof s.purgeEvidenceSnapshots).toBe('function');
    });

    describe('insert and load', () => {
      it('round-trips every field', () => {
        const s = snaps(make());
        const row = snapshot('sn1', { excerpt: [{ ...line(1, 0, 'Fenrisk', 'zorbak first'), audience: ['p1', 'p2'], retracted: true }, line(2, null, 'Guest', 'glarn from a guest')] });
        expect(s.insertEvidenceSnapshot(row)).toBe(true);
        expect(s.loadEvidenceSnapshot('sn1')).toEqual(row);
      });

      it('an unknown id loads as null, and so does an empty id', () => {
        const s = snaps(make());
        expect(s.loadEvidenceSnapshot('nope')).toBeNull();
        expect(s.loadEvidenceSnapshot('')).toBeNull();
      });

      it('a second insert of the same id writes nothing and answers false; the first stays', () => {
        const s = snaps(make());
        expect(s.insertEvidenceSnapshot(snapshot('sn1'))).toBe(true);
        expect(s.insertEvidenceSnapshot(snapshot('sn1', { roomId: 'ROOM-other', excerpt: [] }))).toBe(false);
        expect(s.loadEvidenceSnapshot('sn1')?.roomId).toBe('ROOM-sn1');
        expect(s.loadEvidenceSnapshot('sn1')?.excerpt).toHaveLength(2);
      });

      it('an empty excerpt, no people and no tags are valid', () => {
        const s = snaps(make());
        const row = snapshot('sn1', { excerpt: [], people: [], tags: {} });
        expect(s.insertEvidenceSnapshot(row)).toBe(true);
        expect(s.loadEvidenceSnapshot('sn1')).toEqual(row);
      });

      it('keeps the row as it was given: changing the row afterwards changes nothing in the store', () => {
        const s = snaps(make());
        const row = snapshot('sn1');
        s.insertEvidenceSnapshot(row);
        row.excerpt[0]!.raw = 'changed';
        row.excerpt[0]!.audience = ['p1'];
        row.people.push('s_other');
        row.tags['mode'] = 'casual';
        const back = s.loadEvidenceSnapshot('sn1');
        expect(back?.excerpt[0]?.raw).toBe('zorbak first');
        expect(back?.excerpt[0]?.audience).toBeNull();
        expect(back?.people).toEqual(['s_snap_a', 's_snap_b']);
        expect(back?.tags).toEqual({ mode: 'ranked' });
      });

      it('returns a copy: changing a loaded row changes nothing in the store', () => {
        const s = snaps(make());
        s.insertEvidenceSnapshot(snapshot('sn1', { excerpt: [{ ...line(1, 0, 'Fenrisk', 'zorbak first'), audience: ['p1'] }] }));
        const first = s.loadEvidenceSnapshot('sn1')!;
        first.excerpt[0]!.raw = 'changed';
        first.excerpt[0]!.audience!.push('p2');
        first.people.length = 0;
        first.tags['x'] = 'y';
        const again = s.loadEvidenceSnapshot('sn1')!;
        expect(again.excerpt[0]?.raw).toBe('zorbak first');
        expect(again.excerpt[0]?.audience).toEqual(['p1']);
        expect(again.people).toEqual(['s_snap_a', 's_snap_b']);
        expect(again.tags).toEqual({ mode: 'ranked' });
      });

      it('two snapshots of one room are two rows', () => {
        const s = snaps(make());
        expect(s.insertEvidenceSnapshot(snapshot('sn1', { roomId: 'ROOM-x' }))).toBe(true);
        expect(s.insertEvidenceSnapshot(snapshot('sn2', { roomId: 'ROOM-x', createdAt: NOW + 1 }))).toBe(true);
        expect(s.loadEvidenceSnapshot('sn1')?.createdAt).toBe(NOW);
        expect(s.loadEvidenceSnapshot('sn2')?.createdAt).toBe(NOW + 1);
      });

      it('is part of a transaction: a snapshot written inside one that throws is not kept', () => {
        const s = snaps(make());
        expect(() =>
          s.transaction(() => {
            s.insertEvidenceSnapshot(snapshot('sn1'));
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadEvidenceSnapshot('sn1')).toBeNull();
      });
    });

    describe('purgeEvidenceSnapshots', () => {
      it('deletes the rows with createdAt strictly before the cutoff and counts them; a row exactly on it stays', () => {
        const s = snaps(make());
        s.insertEvidenceSnapshot(snapshot('old', { createdAt: NOW - 1 }));
        s.insertEvidenceSnapshot(snapshot('edge', { createdAt: NOW }));
        s.insertEvidenceSnapshot(snapshot('new', { createdAt: NOW + 1 }));
        expect(s.purgeEvidenceSnapshots(NOW)).toBe(1);
        expect(s.loadEvidenceSnapshot('old')).toBeNull();
        expect(s.loadEvidenceSnapshot('edge')).not.toBeNull();
        expect(s.loadEvidenceSnapshot('new')).not.toBeNull();
        expect(s.purgeEvidenceSnapshots(NOW + 2)).toBe(2);
        expect(s.purgeEvidenceSnapshots(NOW + 2)).toBe(0);
      });

      it('an empty store purges nothing', () => {
        expect(snaps(make()).purgeEvidenceSnapshots(NOW)).toBe(0);
      });

      it('a purge inside a transaction that throws deletes nothing', () => {
        const s = snaps(make());
        s.insertEvidenceSnapshot(snapshot('old', { createdAt: NOW - DAY }));
        expect(() =>
          s.transaction(() => {
            s.purgeEvidenceSnapshots(NOW);
            throw new Error('undo');
          }),
        ).toThrow('undo');
        expect(s.loadEvidenceSnapshot('old')).not.toBeNull();
      });
    });

    describe('privacy: the lines of a person in a snapshot are treated as the lines in a report excerpt', () => {
      const seed = async (s: Store): Promise<void> => {
        await seedPeople(s);
        const x = snaps(s);
        x.insertEvidenceSnapshot(
          snapshot('sn-ab', {
            excerpt: [line(1, 0, 'AHandle', 'zorbak by a'), line(2, 1, 'BHandle', 'vlemmo by b'), line(3, 0, 'AHandle', 'quissel by a again'), line(4, null, 'Guest', 'glarn by a guest')],
            people: ['s_snap_a', 's_snap_b'],
          }),
        );
        x.insertEvidenceSnapshot(snapshot('sn-bc', { excerpt: [line(1, 0, 'BHandle', 'drakkuun by b'), line(2, 1, 'CHandle', 'snerp by c')], people: ['s_snap_b', 's_snap_c'] }));
        x.insertEvidenceSnapshot(snapshot('sn-a-late', { createdAt: NOW + 5, excerpt: [line(1, 0, 'AHandle', 'tarvo by a late')], people: ['s_snap_a'] }));
      };

      it('an erase replaces the lines of the person by a marker, drops them from people and keeps every other line', async () => {
        const s = make();
        await seed(s);
        s.eraseSubjects(plan());
        const ab = snaps(s).loadEvidenceSnapshot('sn-ab')!;
        expect(ab.people).toEqual(['s_snap_b']);
        expect(ab.excerpt.map((l) => [l.raw, l.p])).toEqual([
          ['[erased]', null],
          ['vlemmo by b', 0],
          ['[erased]', null],
          ['glarn by a guest', null],
        ]);
        expect(ab.excerpt[0]).toMatchObject({ seatId: '', handle: '', delivered: '[erased]' });
        expect(ab.excerpt[1]).toMatchObject({ handle: 'BHandle', seatId: 'p2' });
        // a snapshot that does not name the person is untouched
        expect(snaps(s).loadEvidenceSnapshot('sn-bc')).toEqual(snapshot('sn-bc', { excerpt: [line(1, 0, 'BHandle', 'drakkuun by b'), line(2, 1, 'CHandle', 'snerp by c')], people: ['s_snap_b', 's_snap_c'] }));
        // the snapshot of one person's lines only stays as a row of markers
        const late = snaps(s).loadEvidenceSnapshot('sn-a-late')!;
        expect(late.people).toEqual([]);
        expect(late.excerpt.map((l) => l.raw)).toEqual(['[erased]']);
      });

      it.each(['none', 'safety'] as const)('an erase (%s) counts the snapshots it changed under report_lines', async (mode) => {
        const s = make();
        await seed(s);
        const counts = s.eraseSubjects(plan({ mode }));
        expect(counts.removed.report_lines).toBe(2);
      });

      it('an erase through an alias set works the same (every merged subject)', async () => {
        const s = make();
        await seed(s);
        await s.saveSubject({ id: 's_snap_a2', createdAt: NOW - 100 * DAY, mergedInto: null });
        await s.markMerged('s_snap_a2', 's_snap_a');
        snaps(s).insertEvidenceSnapshot(snapshot('sn-a2', { excerpt: [line(1, 0, 'A2Handle', 'fenrisk by the alias')], people: ['s_snap_a2'] }));
        s.eraseSubjects(plan());
        expect(snaps(s).loadEvidenceSnapshot('sn-a2')?.excerpt.map((l) => l.raw)).toEqual(['[erased]']);
      });

      it('a dry run counts what a real erase would and writes nothing', async () => {
        const s = make();
        await seed(s);
        const before = ['sn-ab', 'sn-bc', 'sn-a-late'].map((id) => snaps(s).loadEvidenceSnapshot(id));
        const preview = s.eraseSubjects(plan({ dryRun: true }));
        expect(['sn-ab', 'sn-bc', 'sn-a-late'].map((id) => snaps(s).loadEvidenceSnapshot(id))).toEqual(before);
        expect(preview.removed.report_lines).toBe(2);
        expect(s.eraseSubjects(plan())).toEqual(preview);
      });

      it('an erase of a person who is in no snapshot changes none and counts none', async () => {
        const s = make();
        await seed(s);
        await s.saveSubject({ id: 's_snap_z', createdAt: NOW, mergedInto: null });
        const before = ['sn-ab', 'sn-bc', 'sn-a-late'].map((id) => snaps(s).loadEvidenceSnapshot(id));
        const counts = s.eraseSubjects(plan({ subjects: ['s_snap_z'] }));
        expect(counts.removed.report_lines).toBeUndefined();
        expect(['sn-ab', 'sn-bc', 'sn-a-late'].map((id) => snaps(s).loadEvidenceSnapshot(id))).toEqual(before);
      });

      it('after an erase no id and no line of the person is anywhere in the store', async () => {
        if (dump === undefined) return;
        const s = make();
        await seed(s);
        s.eraseSubjects(plan());
        const all = dump(s);
        for (const bad of ['zorbak by a', 'quissel by a again', 'tarvo by a late', 'AHandle', 's_snap_a']) expect(all, bad).not.toContain(bad);
        expect(all).toContain('vlemmo by b');
      });

      it('an export lists the lines the person wrote in each snapshot, and no line of anyone else', async () => {
        const s = make();
        await seed(s);
        const out = s.exportSubjects(['s_snap_a']);
        expect(out.snapshots).toEqual([
          { createdAt: NOW + 5, lines: [{ ts: NOW - 10_000 + 1, text: 'tarvo by a late' }] },
          {
            createdAt: NOW,
            lines: [
              { ts: NOW - 10_000 + 1, text: 'zorbak by a' },
              { ts: NOW - 10_000 + 3, text: 'quissel by a again' },
            ],
          },
        ]);
        const text = JSON.stringify(out);
        for (const bad of ['vlemmo by b', 'BHandle', 'glarn by a guest', 'sn-ab', 'ROOM-sn-ab']) expect(text, bad).not.toContain(bad);
      });

      it('an export of a person in one snapshot of two lists only that one; a person in none, and an unknown person, list none', async () => {
        const s = make();
        await seed(s);
        expect(s.exportSubjects(['s_snap_c']).snapshots).toEqual([{ createdAt: NOW, lines: [{ ts: NOW - 10_000 + 2, text: 'snerp by c' }] }]);
        await s.saveSubject({ id: 's_snap_z', createdAt: NOW, mergedInto: null });
        expect(s.exportSubjects(['s_snap_z']).snapshots).toEqual([]);
        expect(s.exportSubjects(['s_nobody']).snapshots).toEqual([]);
      });

      it('an export of an alias set reads the snapshots of every alias', async () => {
        const s = make();
        await seed(s);
        await s.saveSubject({ id: 's_snap_a2', createdAt: NOW - 100 * DAY, mergedInto: null });
        await s.markMerged('s_snap_a2', 's_snap_a');
        snaps(s).insertEvidenceSnapshot(snapshot('sn-a2', { excerpt: [line(1, 0, 'A2Handle', 'fenrisk by the alias')], people: ['s_snap_a2'] }));
        const out = s.exportSubjects(['s_snap_a', 's_snap_a2']);
        expect(out.snapshots?.flatMap((x) => x.lines.map((l) => l.text)).sort()).toEqual(['fenrisk by the alias', 'quissel by a again', 'tarvo by a late', 'zorbak by a']);
      });

      it('an export names no snapshot id, room, tag or handle, and is not cut below the cap', async () => {
        const s = make();
        await seed(s);
        const out = s.exportSubjects(['s_snap_a']);
        expect(out.truncated).not.toContain('snapshots');
        expect(JSON.stringify(out.snapshots)).not.toMatch(/ROOM-|ranked|AHandle|sn-/);
      });
    });
  });
}
