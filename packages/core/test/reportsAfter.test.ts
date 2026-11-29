import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import type { StoredReportRow } from '@chatwarden/store-memory';
import type { KitEvent } from '../src/events.js';
import type { AfterReportInput } from '../src/reports.js';
import type { StoredReport } from '../src/types.js';
import { markReportBadFaith } from './markBadFaith.js';
import { DAY, HOUR, MIN, NOW, world } from './reportingWorld.js';

// `cw.reports.submitAfter` (0.3.0): a report filed after the room is gone. The game's server vouches that both people were there; the kit resolves them as seating does (a `RawWho`) or reads
// the subject id the game kept from `cw.rooms.subjectAt`, and never reads seating. Same reasons, limits, duplicate check and notify path as `submit`. Synthetic names only.

const REP = { clientKey: 'key-after-reporter' };
const TGT = { clientKey: 'key-after-target' };

async function kit(over: Record<string, unknown> = {}, store: MemoryStore = new MemoryStore()) {
  const reported: StoredReport[] = [];
  const events: KitEvent[] = [];
  const w = await world({ onReport: (r: StoredReport) => void reported.push(r), ...over } as never, store);
  w.cw.on('*', (e) => void events.push(e));
  return { ...w, reported, events };
}
type K = Awaited<ReturnType<typeof kit>>;

/** The game's own call: reporter and target by what it kept, a room that is gone. */
const input = (room: string, over: Partial<AfterReportInput> = {}): AfterReportInput => ({
  roomId: room,
  roomAt: NOW - HOUR,
  reporter: { ...REP, handle: 'Rep' },
  target: { ...TGT, handle: 'Tgt' },
  ...over,
});
const after = (w: K, room: string, over: Partial<AfterReportInput> = {}) => w.cw.reports.submitAfter(input(room, over));
const rows = (w: K): StoredReportRow[] => (w.store as MemoryStore).rawReports();
const stored = (w: K, id: string) => w.store.loadReport(id) as StoredReport;

/** A room the two people played in, with chat, then closed. Returns the room id and what `subjectAt` said. */
async function played(w: K, room = 'room-after-1', lines: Array<[string, string]> = [['p1', 'zorbak first'], ['p2', 'vlemmo second'], ['p1', 'quissel third']]) {
  w.cw.rooms.seat(room, 'p1', REP, 'Rep', { mode: 'ranked', scope: 'creator:alice' });
  w.cw.rooms.seat(room, 'p2', TGT, 'Tgt', { mode: 'ranked', scope: 'creator:alice' });
  for (const [seat, text] of lines) w.cw.chat.accept(room, seat, text);
  return { room, reporter: w.cw.rooms.subjectAt(room, 'p1') as string, target: w.cw.rooms.subjectAt(room, 'p2') as string };
}

describe('filing', () => {
  it('files a report with the snapshot excerpt, after the room is closed, as the same people who sat there', async () => {
    const w = await kit();
    const g = await played(w);
    const snap = w.cw.evidence.snapshot(g.room)!;
    w.cw.rooms.close(g.room);
    const res = await after(w, g.room, { snapshotId: snap, reason: 'harassment', note: '  he kept going  ' });
    expect(res).toMatchObject({ ok: true, remaining: 9 });
    const r = stored(w, (res as { reportId: string }).reportId);
    expect(r.reporterSubject).toBe(g.reporter);
    expect(r.targetSubject).toBe(g.target);
    expect(r.roomId).toBe(g.room);
    expect(r.excerpt.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second', 'quissel third']);
    expect(r.people).toEqual([g.reporter, g.target]);
    expect(r.reportedReason).toBe('harassment');
    expect(r.note).toBe('he kept going');
    expect(r.status).toBe('open');
    expect(r.createdAt).toBe(NOW);
    expect(r.filedAfter).toBe(NOW - HOUR);
    // the handles are the ones the game gave; there are no seats
    expect([r.reporterHandle, r.targetHandle, r.reporterSeat, r.targetSeat]).toEqual(['Rep', 'Tgt', '', '']);
    expect(r.lineId).toBeNull();
    // the room's tags (and so its scope) come from the snapshot: the room itself is gone
    expect(r.tags).toEqual({ mode: 'ranked', scope: 'creator:alice' });
    expect(r.scope).toBe('creator:alice');
  });

  it('the answer carries a report id and what is left of the day, and no follow-up window (there is no seat to follow up from)', async () => {
    const w = await kit();
    const g = await played(w);
    const res = await after(w, g.room);
    expect(res).toEqual({ ok: true, reportId: expect.any(String), remaining: 9 });
    expect(res).not.toHaveProperty('detailUntil');
  });

  it('a snapshot of ANOTHER room is never used: the live buffer is, and with no buffer, none', async () => {
    const w = await kit();
    const a = await played(w, 'room-a', [['p1', 'zorbak in a']]);
    const b = await played(w, 'room-b', [['p1', 'vlemmo in b']]);
    const snapOfB = w.cw.evidence.snapshot(b.room)!;
    // room a still has its live buffer
    const live = await after(w, a.room, { snapshotId: snapOfB });
    expect(stored(w, (live as { reportId: string }).reportId).excerpt.map((l) => l.raw)).toEqual(['zorbak in a']);
    // a room that is gone has nothing
    const c = await played(w, 'room-c', []);
    w.cw.rooms.close(c.room);
    const none = await after(w, c.room, { snapshotId: snapOfB, reporter: { clientKey: 'k-x1', handle: 'X1' }, target: { clientKey: 'k-x2', handle: 'X2' } });
    expect(none).toMatchObject({ ok: true });
    const r = stored(w, (none as { reportId: string }).reportId);
    expect(r.excerpt).toEqual([]);
    expect(r.people).toEqual([]);
  });

  it('with no snapshot id the live buffer is used while the room still has one', async () => {
    const w = await kit();
    const g = await played(w);
    const res = await after(w, g.room);
    expect(stored(w, (res as { reportId: string }).reportId).excerpt.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second', 'quissel third']);
  });

  it('with no snapshot and no buffer the excerpt is empty (the hub shows its "no chat lines" line)', async () => {
    const w = await kit();
    const res = await after(w, 'never-existed-room');
    expect(res).toMatchObject({ ok: true });
    const r = stored(w, (res as { reportId: string }).reportId);
    expect([r.excerpt, r.people, r.tags]).toEqual([[], [], {}]);
  });

  it('an unknown snapshot id, a non-text one and a null one fall back to the live buffer', async () => {
    const w = await kit();
    const g = await played(w);
    for (const [i, snapshotId] of ['no-such-snapshot', 7, null, '', {}].entries()) {
      const res = await after(w, g.room, { snapshotId: snapshotId as never, target: { clientKey: `k-t${i}`, handle: 'T' } });
      expect(res, String(snapshotId)).toMatchObject({ ok: true });
      expect(stored(w, (res as { reportId: string }).reportId).excerpt, String(snapshotId)).toHaveLength(3);
    }
  });

  it('a store without snapshot methods still files, on the live buffer', async () => {
    const store = new MemoryStore();
    const bare = store as unknown as Record<string, unknown>;
    for (const m of ['insertEvidenceSnapshot', 'loadEvidenceSnapshot', 'purgeEvidenceSnapshots']) bare[m] = undefined;
    const w = await kit({}, store);
    const g = await played(w);
    const res = await after(w, g.room, { snapshotId: 'whatever' });
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, (res as { reportId: string }).reportId).excerpt).toHaveLength(3);
  });

  it('a snapshot that cannot be read (the store throws) falls back to the live buffer, logged by class', async () => {
    class Throwing extends MemoryStore {
      override loadEvidenceSnapshot(): never {
        throw new Error('disk full: secret detail');
      }
    }
    const w = await kit({}, new Throwing());
    const g = await played(w);
    const res = await after(w, g.room, { snapshotId: 'abc' });
    expect(res).toMatchObject({ ok: true });
    expect(stored(w, (res as { reportId: string }).reportId).excerpt).toHaveLength(3);
    expect(w.logged.filter(([e]) => e === 'reports.snapshot_load_failed')).toEqual([['reports.snapshot_load_failed', { error: 'Error' }]]);
  });

  it('the stored excerpt is a copy: a later change to the snapshot (or its erase) is not seen through the report', async () => {
    const w = await kit();
    const g = await played(w);
    const snap = w.cw.evidence.snapshot(g.room)!;
    const res = await after(w, g.room, { snapshotId: snap });
    const before = JSON.stringify(stored(w, (res as { reportId: string }).reportId).excerpt);
    w.store.purgeEvidenceSnapshots?.(NOW + DAY);
    expect(w.store.loadEvidenceSnapshot?.(snap)).toBeNull();
    expect(JSON.stringify(stored(w, (res as { reportId: string }).reportId).excerpt)).toBe(before);
  });
});

describe('who: a RawWho, a subject id the game kept, or one of each', () => {
  it('the subject form for the target', async () => {
    const w = await kit();
    const g = await played(w);
    const res = await after(w, g.room, { target: { subject: g.target, handle: 'Tgt' } });
    expect(res).toMatchObject({ ok: true });
    const r = stored(w, (res as { reportId: string }).reportId);
    expect([r.reporterSubject, r.targetSubject]).toEqual([g.reporter, g.target]);
  });

  it('the subject form for the reporter', async () => {
    const w = await kit();
    const g = await played(w);
    const res = await after(w, g.room, { reporter: { subject: g.reporter, handle: 'Rep' } });
    expect(res).toMatchObject({ ok: true });
    const r = stored(w, (res as { reportId: string }).reportId);
    expect([r.reporterSubject, r.targetSubject]).toEqual([g.reporter, g.target]);
  });

  it('both by subject, and a mix of a RawWho reporter with a subject target (and the other way round)', async () => {
    const w = await kit();
    const g = await played(w);
    const both = await after(w, g.room, { reporter: { subject: g.reporter, handle: 'Rep' }, target: { subject: g.target, handle: 'Tgt' } });
    expect(both).toMatchObject({ ok: true });
    const w2 = await kit();
    const g2 = await played(w2);
    const mixed = await after(w2, g2.room, { reporter: { ...REP, handle: 'Rep' }, target: { subject: g2.target, handle: 'Tgt' } });
    expect(mixed).toMatchObject({ ok: true });
    const r = stored(w2, (mixed as { reportId: string }).reportId);
    expect([r.reporterSubject, r.targetSubject]).toEqual([g2.reporter, g2.target]);
    const w3 = await kit();
    const g3 = await played(w3);
    const other = await after(w3, g3.room, { reporter: { subject: g3.reporter, handle: 'Rep' }, target: { ...TGT, handle: 'Tgt' } });
    expect(other).toMatchObject({ ok: true });
    expect(stored(w3, (other as { reportId: string }).reportId).targetSubject).toBe(g3.target);
  });

  it('a subject that is a merged-away alias is canonicalized: it resolves to the same person as the reporter, which is `self`', async () => {
    const w = await kit();
    // one person under two subjects: an account only, and a key only; a connection that carries both merges them
    w.cw.rooms.seat('room-m', 'p1', { accountId: 'acct-merge-1' }, 'One');
    w.cw.rooms.seat('room-m', 'p2', { clientKey: 'key-merge-2' }, 'Two');
    const first = w.cw.rooms.subjectAt('room-m', 'p1') as string;
    const alias = w.cw.rooms.subjectAt('room-m', 'p2') as string;
    expect(alias).not.toBe(first);
    w.cw.rooms.seat('room-m', 'p3', { accountId: 'acct-merge-1', clientKey: 'key-merge-2' }, 'Both');
    const root = w.cw.rooms.subjectAt('room-m', 'p3') as string;
    expect(w.cw.rooms.subjectAt('room-m', 'p1')).toBe(root);
    const res = await w.cw.reports.submitAfter({
      roomId: 'room-m',
      roomAt: NOW - MIN,
      reporter: { accountId: 'acct-merge-1', handle: 'One' },
      target: { subject: alias, handle: 'Two' },
    });
    expect(res).toEqual({ ok: false, refused: 'self' });
    expect(rows(w)).toHaveLength(0);
    // the same alias against a different reporter is filed against the surviving person
    const ok = await w.cw.reports.submitAfter({ roomId: 'room-m', roomAt: NOW - MIN, reporter: { ...REP, handle: 'Rep' }, target: { subject: alias, handle: 'Two' } });
    expect(ok).toMatchObject({ ok: true });
    expect(stored(w, (ok as { reportId: string }).reportId).targetSubject).toBe(root);
  });

  it('an unknown subject is not_player, for either side, and no budget is used and nothing is stored', async () => {
    const w = await kit();
    const g = await played(w);
    expect(await after(w, g.room, { target: { subject: 's_never_issued', handle: 'Tgt' } })).toEqual({ ok: false, refused: 'not_player' });
    expect(await after(w, g.room, { reporter: { subject: 's_never_issued', handle: 'Rep' } })).toEqual({ ok: false, refused: 'not_player' });
    for (const bad of ['', 5, null, undefined, {}, ['s_x']]) {
      expect(await after(w, g.room, { target: { subject: bad as never, handle: 'Tgt' } }), String(bad)).toEqual({ ok: false, refused: 'not_player' });
    }
    expect(rows(w)).toHaveLength(0);
    // the day's allowance is intact: the next report says nine are left
    expect(await after(w, g.room)).toMatchObject({ ok: true, remaining: 9 });
  });

  it('a subject the kit never issued is not created by being named', async () => {
    const w = await kit();
    const g = await played(w);
    await after(w, g.room, { target: { subject: 's_never_issued', handle: 'Tgt' } });
    expect(w.cw.privacy.find({ clientKey: 'never' })).toBeNull();
    expect((await w.store.loadSubjects()).subjects.some((s) => s.id === 's_never_issued')).toBe(false);
  });

  it('a person with no identity (a RawWho with no key and no account) is not_player for either side, budget untouched', async () => {
    const w = await kit();
    const g = await played(w);
    for (const empty of [{}, { clientKey: '' }, { accountId: '' }, { ip: '203.0.113.9' }, { clientKey: '', accountId: '', ip: 'unknown' }]) {
      expect(await after(w, g.room, { reporter: { ...empty, handle: 'Rep' } }), JSON.stringify(empty)).toEqual({ ok: false, refused: 'not_player' });
      expect(await after(w, g.room, { target: { ...empty, handle: 'Tgt' } }), JSON.stringify(empty)).toEqual({ ok: false, refused: 'not_player' });
    }
    expect(rows(w)).toHaveLength(0);
    expect(await after(w, g.room)).toMatchObject({ ok: true, remaining: 9 });
  });

  it('a RawWho of a person the kit has not seen yet is resolved as seating would (a new person), so the game need not have seated them', async () => {
    const w = await kit();
    const res = await after(w, 'room-fresh', { reporter: { clientKey: 'brand-new-1', handle: 'N1' }, target: { accountId: 'acct-brand-new-2', handle: 'N2' } });
    expect(res).toMatchObject({ ok: true });
    const r = stored(w, (res as { reportId: string }).reportId);
    expect(r.reporterSubject).not.toBe(r.targetSubject);
    // and a later seating of the same key is the same person
    w.cw.rooms.seat('room-later', 'p1', { clientKey: 'brand-new-1' }, 'N1');
    expect(w.cw.rooms.subjectAt('room-later', 'p1')).toBe(r.reporterSubject);
  });

  it('the same person by two different keys that merged is `self`', async () => {
    const w = await kit();
    const res = await after(w, 'room-self', { reporter: { clientKey: 'k-same', accountId: 'acct-same', handle: 'A' }, target: { accountId: 'acct-same', handle: 'B' } });
    expect(res).toEqual({ ok: false, refused: 'self' });
  });

  it('the same person on both sides by one RawWho is `self`', async () => {
    const w = await kit();
    expect(await after(w, 'room-self', { reporter: { ...REP, handle: 'A' }, target: { ...REP, handle: 'B' } })).toEqual({ ok: false, refused: 'self' });
  });

  it('a body that is not an object, or has no sides, is refused off and nothing is stored', async () => {
    const w = await kit();
    for (const bad of [null, undefined, 5, 'x', [], {}, { roomId: 'r' }]) {
      expect(await w.cw.reports.submitAfter(bad as never), String(bad)).toMatchObject({ ok: false });
    }
    expect(rows(w)).toHaveLength(0);
  });
});

describe('too_late', () => {
  it('a room time older than the window (7 days by default) is refused; exactly the window is still in time', async () => {
    const w = await kit();
    const g = await played(w);
    expect(await after(w, g.room, { roomAt: NOW - 7 * DAY - 1 })).toEqual({ ok: false, refused: 'too_late' });
    expect(await after(w, g.room, { roomAt: NOW - 7 * DAY })).toMatchObject({ ok: true });
  });

  it('a room time in the future beyond one minute of skew is refused; one minute is still in time', async () => {
    const w = await kit();
    const g = await played(w);
    expect(await after(w, g.room, { roomAt: NOW + MIN + 1 })).toEqual({ ok: false, refused: 'too_late' });
    expect(await after(w, g.room, { roomAt: NOW + MIN })).toMatchObject({ ok: true });
  });

  it('follows reporting.afterWindowMs', async () => {
    const w = await kit({ overrides: { reporting: { afterWindowMs: 2 * HOUR } } });
    const g = await played(w);
    expect(await after(w, g.room, { roomAt: NOW - 2 * HOUR - 1 })).toEqual({ ok: false, refused: 'too_late' });
    expect(await after(w, g.room, { roomAt: NOW - 2 * HOUR })).toMatchObject({ ok: true });
  });

  it('a room time that is not a finite number is refused and nothing is stored', async () => {
    const w = await kit();
    const g = await played(w);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '2027', null, undefined]) {
      expect(await after(w, g.room, { roomAt: bad as never }), String(bad)).toMatchObject({ ok: false });
    }
    expect(rows(w)).toHaveLength(0);
  });

  it('is checked before the budget and before anyone is looked up: a stale report creates no person and costs nothing', async () => {
    const w = await kit();
    const res = await after(w, 'room-stale', { roomAt: NOW - 30 * DAY, reporter: { clientKey: 'stale-1', handle: 'S1' }, target: { clientKey: 'stale-2', handle: 'S2' } });
    expect(res).toEqual({ ok: false, refused: 'too_late' });
    expect(w.cw.privacy.find({ clientKey: 'stale-1' })).toBeNull();
    expect(await after(w, 'room-stale', {})).toMatchObject({ ok: true, remaining: 9 });
  });
});

describe('the same refusals as submit', () => {
  it('off when moderation is off', async () => {
    let on = true;
    const w = await kit({ enabled: () => on });
    const g = await played(w);
    on = false;
    expect(await after(w, g.room)).toEqual({ ok: false, refused: 'off' });
    expect(rows(w)).toHaveLength(0);
  });

  it('reason_required in that flow, reason_unknown for an unknown or switched-off reason, in every flow', async () => {
    const req = await kit({ overrides: { reporting: { flow: 'reason_required' } } });
    const g = await played(req);
    expect(await after(req, g.room)).toEqual({ ok: false, refused: 'reason_required' });
    expect(await after(req, g.room, { reason: '   ' })).toEqual({ ok: false, refused: 'reason_required' });
    expect(await after(req, g.room, { reason: 'harassment' })).toMatchObject({ ok: true });
    const w = await kit();
    const g2 = await played(w);
    for (const bad of ['no_such_reason', 'impersonation', 5]) {
      expect(await after(w, g2.room, { reason: bad as never }), String(bad)).toEqual({ ok: false, refused: 'reason_unknown' });
    }
    expect(rows(w)).toHaveLength(0);
    // no reason at all is fine in the default flow
    expect(await after(w, g2.room)).toMatchObject({ ok: true });
    expect(rows(w)[0]?.reportedReason ?? null).toBeNull();
  });

  it('a reason flagged urgent makes the report urgent, as for submit', async () => {
    const w = await kit();
    const g = await played(w);
    const res = await after(w, g.room, { reason: 'threat' });
    expect(stored(w, (res as { reportId: string }).reportId).urgent).toBe(true);
  });

  it('suspended: three bad-faith dismissals in 30 days', async () => {
    const w = await kit();
    for (let i = 0; i < 3; i++) {
      const f = await w.file({}, { reporter: REP.clientKey });
      markReportBadFaith(w.store as MemoryStore, f.id, NOW - DAY);
    }
    expect(await after(w, 'room-susp')).toEqual({ ok: false, refused: 'suspended' });
    expect(rows(w)).toHaveLength(3);
  });

  it('rate: ten reports in 24 hours, live and after counted together; the refusal says none remain', async () => {
    const w = await kit();
    for (let i = 0; i < 4; i++) await w.file({}, { reporter: REP.clientKey });
    for (let i = 0; i < 6; i++) {
      const res = await after(w, `room-rate-${i}`, { target: { clientKey: `k-rate-${i}`, handle: 'T' } });
      expect(res, String(i)).toMatchObject({ ok: true, remaining: 5 - i });
    }
    expect(await after(w, 'room-rate-x', { target: { clientKey: 'k-rate-x', handle: 'T' } })).toEqual({ ok: false, refused: 'rate', remaining: 0 });
    // a live report is refused for the same budget
    const t = w.table({ reporter: REP.clientKey });
    expect(await w.submit(t.room)).toEqual({ ok: false, refused: 'rate', remaining: 0 });
  });

  it('duplicate: the same reporter and target in the same room after a LIVE report, and after an after-report', async () => {
    const w = await kit();
    const g = await played(w);
    expect(await w.submit(g.room)).toMatchObject({ ok: true });
    expect(await after(w, g.room)).toEqual({ ok: false, refused: 'duplicate' });
    const w2 = await kit();
    const g2 = await played(w2);
    expect(await after(w2, g2.room)).toMatchObject({ ok: true });
    expect(await after(w2, g2.room)).toEqual({ ok: false, refused: 'duplicate' });
    // by subject it is the same pair too
    expect(await after(w2, g2.room, { reporter: { subject: g2.reporter, handle: 'R' }, target: { subject: g2.target, handle: 'T' } })).toEqual({ ok: false, refused: 'duplicate' });
    // another room, another target and the other direction are different
    expect(await after(w2, 'room-other', {})).toMatchObject({ ok: true });
    expect(await after(w2, g2.room, { target: { clientKey: 'k-other-t', handle: 'T' } })).toMatchObject({ ok: true });
    expect(await after(w2, g2.room, { reporter: { ...TGT, handle: 'T' }, target: { ...REP, handle: 'R' } })).toMatchObject({ ok: true });
  });

  it('a refusal uses no budget: after a duplicate the count is as it was', async () => {
    const w = await kit();
    const g = await played(w);
    await after(w, g.room);
    await after(w, g.room);
    await after(w, g.room, { reason: 'nope' });
    expect(await after(w, g.room, { target: { clientKey: 'k-next', handle: 'T' } })).toMatchObject({ ok: true, remaining: 8 });
  });
});

describe('evidenceRef, note and reason are read as for submit', () => {
  it('a valid evidenceRef is kept; an invalid one is dropped, logged by class, and the report is still filed', async () => {
    const w = await kit();
    const good = await after(w, 'room-e1', { evidenceRef: 'match_42:t9' });
    expect(stored(w, (good as { reportId: string }).reportId).evidenceRef).toBe('match_42:t9');
    for (const [i, bad] of ['has.a.dot', 'a/b', 'x'.repeat(129), '', 5].entries()) {
      const res = await after(w, `room-e-bad-${i}`, { evidenceRef: bad as never });
      expect(res, String(bad)).toMatchObject({ ok: true });
      expect(stored(w, (res as { reportId: string }).reportId).evidenceRef, String(bad)).toBeNull();
    }
    expect(w.logged.filter(([e]) => e === 'reports.evidence_ref_dropped').length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(w.logged)).not.toContain('has.a.dot');
  });

  it('the note is trimmed and cut to 500 characters; a blank one is none', async () => {
    const w = await kit();
    const long = await after(w, 'room-n1', { note: `  ${'x'.repeat(600)}  ` });
    expect(stored(w, (long as { reportId: string }).reportId).note).toBe('x'.repeat(500));
    const blank = await after(w, 'room-n2', { note: '   ' });
    expect(stored(w, (blank as { reportId: string }).reportId).note).toBeNull();
  });
});

describe('filedAfter and the hook', () => {
  it('filedAfter is the room time on an after-report and null on every other report', async () => {
    const w = await kit();
    const live = await w.file();
    const res = await after(w, 'room-fa', { roomAt: NOW - 3 * HOUR });
    expect(stored(w, live.id).filedAfter ?? null).toBeNull();
    expect(stored(w, (res as { reportId: string }).reportId).filedAfter).toBe(NOW - 3 * HOUR);
  });

  it('a filter report has none either', async () => {
    const w = await kit();
    const g = await played(w);
    await w.cw.reports.fileSystem({ origin: 'filter', originKey: 'link.unlisted', roomId: g.room, target: g.target, lineId: null, reportedReason: 'spam' });
    expect(rows(w).map((r) => r.filedAfter ?? null)).toEqual([null]);
  });

  it('the staff views carry it as `filedAfter` (list and get), and null for an ordinary report', async () => {
    const w = await kit();
    const live = await w.file();
    const res = await after(w, 'room-staff', { roomAt: NOW - 5 * HOUR });
    const id = (res as { reportId: string }).reportId;
    expect(w.cw.reports.get(id)?.filedAfter).toBe(NOW - 5 * HOUR);
    expect(w.cw.reports.get(live.id)?.filedAfter).toBeNull();
    const listed = w.cw.reports.list({ status: 'open' }).items;
    expect(new Map(listed.map((r) => [r.id, r.filedAfter]))).toEqual(new Map([[id, NOW - 5 * HOUR], [live.id, null]]));
  });

  it('onReport is called once with a copy of the report, filedAfter set, and the counts of the reported person', async () => {
    const w = await kit();
    await after(w, 'room-hook');
    expect(w.reported).toHaveLength(1);
    expect(w.reported[0]?.filedAfter).toBe(NOW - HOUR);
    expect(w.reported[0]?.excerpt).toEqual([]);
  });

  it('is announced like any report: one report.created, with no player data', async () => {
    const w = await kit();
    const res = await after(w, 'room-ev', { reason: 'harassment' });
    const made = w.events.filter((e) => e.type === 'report.created');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ type: 'report.created', reportId: (res as { reportId: string }).reportId, reportedReason: 'harassment', urgent: false });
    expect(JSON.stringify(made[0])).not.toContain('key-after');
  });

  it('a refused report announces nothing and calls no hook', async () => {
    const w = await kit();
    await after(w, 'room-none', { roomAt: NOW - 30 * DAY });
    await after(w, 'room-none', { reporter: { ...REP, handle: 'A' }, target: { ...REP, handle: 'B' } });
    expect(w.reported).toHaveLength(0);
    expect(w.events.filter((e) => e.type === 'report.created')).toHaveLength(0);
  });

  it('the reporter of an after-report cannot add a follow-up from any seat (there is none)', async () => {
    const w = await kit();
    const g = await played(w);
    const res = (await after(w, g.room)) as { reportId: string };
    expect(await w.cw.reports.addDetail(res.reportId, 'p1', { note: 'more' })).toEqual({ ok: false, refused: 'not_reporter' });
    expect(await w.cw.reports.addDetail(res.reportId, '', { note: 'more' })).toEqual({ ok: false, refused: 'not_reporter' });
  });

  it('a live report and an after-report are told apart in the queue only by filedAfter', async () => {
    const w = await kit();
    const live = await w.file();
    const res = await after(w, 'room-q');
    const a = w.cw.reports.get(live.id)!;
    const b = w.cw.reports.get((res as { reportId: string }).reportId)!;
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
  });
});

describe('the reporter accuracy and ranking readers treat it as a player report', () => {
  it('counts toward the reporter, so a bad-faith after-report can suspend like any other', async () => {
    const w = await kit();
    for (let i = 0; i < 3; i++) {
      const res = (await after(w, `room-bf-${i}`, { target: { clientKey: `k-bf-${i}`, handle: 'T' } })) as { reportId: string };
      markReportBadFaith(w.store as MemoryStore, res.reportId, NOW - DAY);
    }
    expect(await after(w, 'room-bf-x')).toEqual({ ok: false, refused: 'suspended' });
  });
});
