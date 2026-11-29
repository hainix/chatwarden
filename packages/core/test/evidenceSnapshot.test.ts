import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { EvidenceBuffer, RoomRoster } from '../src/evidence.js';
import { ReportService } from '../src/reports.js';
import { SubjectIndex } from '../src/subjects.js';
import type { Identifiers, Logger, SubjectId } from '../src/types.js';
import { world } from './reportingWorld.js';

// `cw.evidence.snapshot(roomId)` (0.3.0): copy the room's evidence buffer as it is now into the store and return the snapshot id; null when moderation is off, the store keeps no
// snapshots, the buffer is empty or the store failed. It never throws. Synthetic names only.

const NOW = 1_800_000_000_000;
const ROOM = 'R1';
const who = (clientKey: string | null, accountId: string | null = null): Identifiers => ({ clientKey, accountId, ipHash: null });

type Logs = Array<{ event: string; detail?: Record<string, string | number | boolean> }>;

class ThrowingInsert extends MemoryStore {
  override insertEvidenceSnapshot(): never {
    throw new Error('disk full: secret detail');
  }
}
class CountingInsert extends MemoryStore {
  inserts = 0;
  override insertEvidenceSnapshot(row: Parameters<MemoryStore['insertEvidenceSnapshot']>[0]): boolean {
    this.inserts += 1;
    return super.insertEvidenceSnapshot(row);
  }
}
class RefusingInsert extends MemoryStore {
  override insertEvidenceSnapshot(): boolean {
    return false;
  }
}

const withoutSnapshotMethods = (store: MemoryStore): MemoryStore => {
  const bare = store as unknown as Record<string, unknown>;
  for (const m of ['insertEvidenceSnapshot', 'loadEvidenceSnapshot', 'purgeEvidenceSnapshots']) bare[m] = undefined;
  return store;
};

function setup(opts: { store?: MemoryStore; enabled?: () => boolean } = {}) {
  const store = opts.store ?? new MemoryStore();
  const clock = { t: NOW, now: () => clock.t };
  const logs: Logs = [];
  const logger: Logger = { warn: (event, detail) => void logs.push({ event, detail }) };
  const subjects = new SubjectIndex(store, clock, { logger: { warn() {} } });
  const roster = new RoomRoster();
  const buffer = new EvidenceBuffer({ clock });
  const reports = new ReportService({ roster, buffer, subjects, store, clock, ...(opts.enabled ? { enabled: opts.enabled } : {}), logger });
  const sit = (seat: string, ids: Identifiers | null, handle = `h-${seat}`, room = ROOM, tags?: Record<string, string>): SubjectId | null => {
    const s = ids === null ? null : subjects.resolve(ids);
    roster.seat(room, seat, s, handle, tags);
    return s;
  };
  const say = (seat: string, raw = `line from ${seat}`, over: { room?: string; blocked?: boolean; audience?: string[] } = {}): string => {
    const room = over.room ?? ROOM;
    const occ = roster.occupant(room, seat);
    return buffer.append(room, {
      ts: clock.t,
      seatId: seat,
      handle: occ?.handle ?? seat,
      subject: occ?.subject ?? null,
      raw,
      delivered: over.blocked ? null : raw,
      blocked: over.blocked ?? false,
      audience: over.audience ?? null,
    });
  };
  return { store, clock, logs, subjects, roster, buffer, reports, sit, say };
}

describe('ReportService.snapshot', () => {
  it('returns an id and stores the buffer as a report excerpt: the lines, the people in first-seen order and the writers as p indexes', () => {
    const t = setup();
    const a = t.sit('p1', who('k1'))!;
    const b = t.sit('p2', who('k2'))!;
    t.say('p1', 'zorbak one');
    t.say('p2', 'vlemmo two');
    t.say('p1', 'quissel three');
    const id = t.reports.snapshot(ROOM);
    expect(typeof id).toBe('string');
    expect(id).not.toBe('');
    const row = t.store.loadEvidenceSnapshot(id!);
    expect(row).not.toBeNull();
    expect(row!.id).toBe(id);
    expect(row!.roomId).toBe(ROOM);
    expect(row!.createdAt).toBe(NOW);
    expect(row!.people).toEqual([a, b]);
    expect(row!.excerpt.map((l) => [l.raw, l.p, l.seatId, l.handle])).toEqual([
      ['zorbak one', 0, 'p1', 'h-p1'],
      ['vlemmo two', 1, 'p2', 'h-p2'],
      ['quissel three', 0, 'p1', 'h-p1'],
    ]);
    expect(JSON.stringify(row!.excerpt)).not.toContain(a);
  });

  it('takes exactly the excerpt a live report would take (the same builder)', async () => {
    const t = setup();
    t.sit('p1', who('k1'));
    t.sit('p2', who('k2'));
    t.say('p1', 'zorbak one');
    t.say('p2', 'blocked glarn', { blocked: true });
    t.say('p1', 'to p1 only', { audience: ['p1'] });
    const res = await t.reports.submit({ roomId: ROOM, reporterSeat: 'p1', targetSeat: 'p2' });
    expect(res.ok).toBe(true);
    const report = t.store.loadReport((res as { reportId: string }).reportId)!;
    const row = t.store.loadEvidenceSnapshot(t.reports.snapshot(ROOM)!)!;
    expect(row.excerpt).toEqual(report.excerpt);
    expect(row.people).toEqual(report.people);
  });

  it('a writer with no subject (a guest, a host seat) is p null and not in people', () => {
    const t = setup();
    t.sit('p1', who('k1'));
    t.sit('host', null);
    t.say('p1', 'zorbak');
    t.say('host', 'a host line');
    const row = t.store.loadEvidenceSnapshot(t.reports.snapshot(ROOM)!)!;
    expect(row.excerpt.map((l) => l.p)).toEqual([0, null]);
    expect(row.people).toHaveLength(1);
  });

  it('two accounts merged into one person are one entry in people', () => {
    const t = setup();
    const a = t.sit('p1', who('k1', 'acct-1'))!;
    const a2 = t.sit('p2', who('k1', 'acct-2'))!;
    expect(t.subjects.canonical(a2)).toBe(t.subjects.canonical(a));
    t.say('p1', 'zorbak');
    t.say('p2', 'vlemmo');
    const row = t.store.loadEvidenceSnapshot(t.reports.snapshot(ROOM)!)!;
    expect(row.people).toEqual([t.subjects.canonical(a)]);
    expect(row.excerpt.map((l) => l.p)).toEqual([0, 0]);
  });

  it('stores the room tags as they are now', () => {
    const t = setup();
    t.sit('p1', who('k1'), 'h-p1', ROOM, { mode: 'ranked', region: 'north' });
    t.say('p1', 'zorbak');
    expect(t.store.loadEvidenceSnapshot(t.reports.snapshot(ROOM)!)!.tags).toEqual({ mode: 'ranked', region: 'north' });
  });

  it('keeps blocked lines and limited audiences, as a report does', () => {
    const t = setup();
    t.sit('p1', who('k1'));
    t.say('p1', 'blocked glarn', { blocked: true });
    t.say('p1', 'whisper', { audience: ['p1', 'p2'] });
    const row = t.store.loadEvidenceSnapshot(t.reports.snapshot(ROOM)!)!;
    expect(row.excerpt.map((l) => [l.blocked, l.delivered, l.audience])).toEqual([
      [true, null, null],
      [false, 'whisper', ['p1', 'p2']],
    ]);
  });

  it('an empty buffer, an unknown room and a room that was dropped give null and write nothing', () => {
    const store = new CountingInsert();
    const t = setup({ store });
    t.sit('p1', who('k1'));
    expect(t.reports.snapshot(ROOM)).toBeNull();
    expect(t.reports.snapshot('no-such-room')).toBeNull();
    t.say('p1', 'zorbak');
    t.buffer.drop(ROOM);
    expect(t.reports.snapshot(ROOM)).toBeNull();
    expect(store.inserts).toBe(0);
  });

  it('a bad room id (empty, not text) gives null and writes nothing', () => {
    const store = new CountingInsert();
    const t = setup({ store });
    for (const bad of ['', undefined, null, 5, {}, ['R1']]) expect(t.reports.snapshot(bad as never), String(bad)).toBeNull();
    expect(store.inserts).toBe(0);
  });

  it('moderation off gives null, writes nothing, and is read per call (a kill switch works live)', () => {
    const store = new CountingInsert();
    let on = false;
    const t = setup({ store, enabled: () => on });
    t.sit('p1', who('k1'));
    t.say('p1', 'zorbak');
    expect(t.reports.snapshot(ROOM)).toBeNull();
    expect(store.inserts).toBe(0);
    on = true;
    expect(t.reports.snapshot(ROOM)).not.toBeNull();
  });

  it('a store without the snapshot methods gives null, quietly', () => {
    const t = setup({ store: withoutSnapshotMethods(new MemoryStore()) });
    t.sit('p1', who('k1'));
    t.say('p1', 'zorbak');
    expect(t.reports.snapshot(ROOM)).toBeNull();
    expect(t.logs).toEqual([]);
  });

  it('a store that throws gives null and one logged event with the error class only, never its message', () => {
    const t = setup({ store: new ThrowingInsert() });
    t.sit('p1', who('k1'));
    t.say('p1', 'zorbak');
    expect(t.reports.snapshot(ROOM)).toBeNull();
    expect(t.logs).toEqual([{ event: 'evidence.snapshot_failed', detail: { error: 'Error' } }]);
    expect(JSON.stringify(t.logs)).not.toContain('secret');
  });

  it('a store that refuses the row (the id is taken) gives null', () => {
    const t = setup({ store: new RefusingInsert() });
    t.sit('p1', who('k1'));
    t.say('p1', 'zorbak');
    expect(t.reports.snapshot(ROOM)).toBeNull();
  });

  it('the stored excerpt does not change when later lines arrive, and a second snapshot is a second row with a new id', () => {
    const t = setup();
    t.sit('p1', who('k1'));
    t.say('p1', 'zorbak one');
    const first = t.reports.snapshot(ROOM)!;
    t.say('p1', 'vlemmo two');
    expect(t.store.loadEvidenceSnapshot(first)!.excerpt.map((l) => l.raw)).toEqual(['zorbak one']);
    const second = t.reports.snapshot(ROOM)!;
    expect(second).not.toBe(first);
    expect(t.store.loadEvidenceSnapshot(second)!.excerpt.map((l) => l.raw)).toEqual(['zorbak one', 'vlemmo two']);
    expect(t.store.loadEvidenceSnapshot(first)!.excerpt).toHaveLength(1);
  });

  it('is not a report: no budget is used and nothing is filed', async () => {
    const t = setup();
    t.sit('p1', who('k1'));
    t.sit('p2', who('k2'));
    t.say('p1', 'zorbak');
    for (let i = 0; i < 12; i++) t.reports.snapshot(ROOM);
    expect(t.store.loadReportActivity(0)).toEqual([]);
    const res = await t.reports.submit({ roomId: ROOM, reporterSeat: 'p1', targetSeat: 'p2' });
    expect(res).toMatchObject({ ok: true, remaining: 9 });
  });

  it('only the room asked for is copied', () => {
    const t = setup();
    t.sit('p1', who('k1'), 'h-p1', 'R1');
    t.sit('p1', who('k2'), 'h-p1', 'R2');
    t.say('p1', 'zorbak in one', { room: 'R1' });
    t.say('p1', 'vlemmo in two', { room: 'R2' });
    const row = t.store.loadEvidenceSnapshot(t.reports.snapshot('R2')!)!;
    expect(row.roomId).toBe('R2');
    expect(row.excerpt.map((l) => l.raw)).toEqual(['vlemmo in two']);
  });
});

describe('cw.evidence.snapshot', () => {
  const play = async (over: Record<string, unknown> = {}, store: MemoryStore = new MemoryStore()) => {
    const w = await world(over as never, store);
    const t = w.table();
    return { ...w, t };
  };

  it('is in the facade: the id of a snapshot of the room as the chat left it', async () => {
    const w = await play();
    expect(w.cw.chat.accept(w.t.room, 'p1', 'zorbak first')).toHaveProperty('deliver');
    expect(w.cw.chat.accept(w.t.room, 'p2', 'vlemmo second')).toHaveProperty('deliver');
    const id = w.cw.evidence.snapshot(w.t.room);
    expect(id).toEqual(expect.any(String));
    const row = w.store.loadEvidenceSnapshot?.(id!);
    expect(row?.excerpt.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second']);
    expect(row?.people).toEqual([w.t.reporter, w.t.target]);
  });

  it('answers null for an empty room and for a room nobody ever sat in, and never throws on any input', async () => {
    const w = await play();
    expect(w.cw.evidence.snapshot(w.t.room)).toBeNull();
    expect(w.cw.evidence.snapshot('nowhere')).toBeNull();
    for (const bad of ['', undefined, null, 7, {}]) expect(() => w.cw.evidence.snapshot(bad as never), String(bad)).not.toThrow();
  });

  it('answers null when moderation is off (the enabled switch), and an id once it is back on', async () => {
    let on = true;
    const w = await play({ enabled: () => on });
    w.cw.chat.accept(w.t.room, 'p1', 'zorbak');
    on = false;
    expect(w.cw.evidence.snapshot(w.t.room)).toBeNull();
    on = true;
    expect(w.cw.evidence.snapshot(w.t.room)).not.toBeNull();
  });

  it('answers null over a store with no snapshot methods', async () => {
    const w = await play({}, withoutSnapshotMethods(new MemoryStore()));
    w.cw.chat.accept(w.t.room, 'p1', 'zorbak');
    expect(w.cw.evidence.snapshot(w.t.room)).toBeNull();
  });

  it('logs a failing store once, by class, and answers null', async () => {
    const w = await play({}, new ThrowingInsert());
    w.cw.chat.accept(w.t.room, 'p1', 'zorbak');
    expect(w.cw.evidence.snapshot(w.t.room)).toBeNull();
    expect(w.logged.filter(([e]) => e === 'evidence.snapshot_failed')).toEqual([['evidence.snapshot_failed', { error: 'Error' }]]);
  });

  it('survives the room being closed afterwards: the snapshot is what it was', async () => {
    const w = await play();
    w.cw.chat.accept(w.t.room, 'p1', 'zorbak first');
    const id = w.cw.evidence.snapshot(w.t.room)!;
    w.cw.rooms.close(w.t.room);
    expect(w.cw.evidence.snapshot(w.t.room)).toBeNull();
    expect(w.store.loadEvidenceSnapshot?.(id)?.excerpt.map((l) => l.raw)).toEqual(['zorbak first']);
  });
});
