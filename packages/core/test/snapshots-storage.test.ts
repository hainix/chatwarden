import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { hasSnapshotMethods, missingSnapshotMethods, SNAPSHOT_STORE_METHODS } from '../src/storeCapability.js';
import { checkRetentionFloors, purge, RETENTION_DEFAULTS } from '../src/retention.js';
import { NO_PERSON_JSON_COLUMNS, PRIVACY_REGISTRY } from '../src/privacy.js';
import { ProfileError } from '../src/profile.js';
import type { EvidenceSnapshotRow, Store } from '../src/types.js';

// Evidence snapshots (0.3.0), the parts that live in core: the optional store methods and how a store without them is detected, the retention clock `snapshotsMs`
// (7 days, swept with the other tables) and what the privacy registry says about a snapshot's lines. The stores' own behaviour is the contract suite (test/contract/snapshots.contract.ts).

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

const row = (id: string, createdAt: number): EvidenceSnapshotRow => ({
  id,
  roomId: 'room-1',
  createdAt,
  excerpt: [{ lineId: '1', ts: createdAt, seatId: 'p1', handle: 'Fenrisk', raw: 'zorbak', delivered: 'zorbak', blocked: false, audience: null, p: 0 }],
  people: ['s_a'],
  tags: {},
});

describe('the capability check', () => {
  it('names the three methods', () => {
    expect([...SNAPSHOT_STORE_METHODS]).toEqual(['insertEvidenceSnapshot', 'loadEvidenceSnapshot', 'purgeEvidenceSnapshots']);
  });

  it('the in-memory store has all three', () => {
    const store = new MemoryStore();
    expect(missingSnapshotMethods(store)).toEqual([]);
    expect(hasSnapshotMethods(store)).toBe(true);
  });

  it('a store without them is detected, with the missing ones named in order', () => {
    const bare = {} as unknown as Store;
    expect(hasSnapshotMethods(bare)).toBe(false);
    expect(missingSnapshotMethods(bare)).toEqual([...SNAPSHOT_STORE_METHODS]);
  });

  it('a store with only some of them is detected as without', () => {
    const some = { insertEvidenceSnapshot: () => true, loadEvidenceSnapshot: () => null } as unknown as Store;
    expect(hasSnapshotMethods(some)).toBe(false);
    expect(missingSnapshotMethods(some)).toEqual(['purgeEvidenceSnapshots']);
  });

  it('a method that is not a function counts as missing', () => {
    const odd = { insertEvidenceSnapshot: true, loadEvidenceSnapshot: () => null, purgeEvidenceSnapshots: () => 0 } as unknown as Store;
    expect(missingSnapshotMethods(odd)).toEqual(['insertEvidenceSnapshot']);
  });
});

describe('retention.snapshotsMs', () => {
  it('defaults to 7 days', () => {
    expect(RETENTION_DEFAULTS.snapshotsMs).toBe(7 * DAY);
  });

  it('is accepted from 0 up, and a policy without it is as valid as before', () => {
    expect(() => checkRetentionFloors({}, 30 * DAY)).not.toThrow();
    for (const ok of [0, 1, DAY, 7 * DAY, 400 * DAY]) expect(() => checkRetentionFloors({ snapshotsMs: ok }, 30 * DAY), String(ok)).not.toThrow();
  });

  it('refuses a negative, NaN, Infinity or a non-number, naming retention.snapshotsMs', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '7', null, true]) {
      let caught: unknown;
      try {
        checkRetentionFloors({ snapshotsMs: bad } as never, 30 * DAY);
      } catch (err) {
        caught = err;
      }
      expect(caught, String(bad)).toBeInstanceOf(ProfileError);
      expect((caught as ProfileError).path).toBe('retention.snapshotsMs');
    }
  });
});

describe('the retention sweep', () => {
  it('deletes a snapshot older than 7 days and keeps one exactly 7 days old or younger (every cutoff is strict)', async () => {
    const store = new MemoryStore();
    store.purgeStrayRows = () => 0;
    store.insertEvidenceSnapshot(row('gone', NOW - 7 * DAY - 1));
    store.insertEvidenceSnapshot(row('edge', NOW - 7 * DAY));
    store.insertEvidenceSnapshot(row('young', NOW - 7 * DAY + 1));
    store.insertEvidenceSnapshot(row('fresh', NOW));
    await purge(store, NOW);
    expect(store.loadEvidenceSnapshot('gone')).toBeNull();
    for (const id of ['edge', 'young', 'fresh']) expect(store.loadEvidenceSnapshot(id), id).not.toBeNull();
  });

  it('follows a policy that sets the clock', async () => {
    const store = new MemoryStore();
    store.purgeStrayRows = () => 0;
    store.insertEvidenceSnapshot(row('a', NOW - 2 * DAY));
    store.insertEvidenceSnapshot(row('b', NOW - 30 * DAY));
    await purge(store, NOW, { snapshotsMs: 3 * DAY });
    expect(store.loadEvidenceSnapshot('a')).not.toBeNull();
    expect(store.loadEvidenceSnapshot('b')).toBeNull();
    await purge(store, NOW, { snapshotsMs: 0 });
    expect(store.loadEvidenceSnapshot('a')).toBeNull();
  });

  it('a snapshot does not hold up another table: a store without the methods is purged as before', async () => {
    const store = new MemoryStore();
    store.purgeStrayRows = () => 0;
    const bare = store as unknown as Record<string, unknown>;
    for (const m of SNAPSHOT_STORE_METHODS) bare[m] = undefined;
    const res = await purge(store, NOW);
    expect(res.reports).toBe(0);
  });

  it('rejects a bad window like the others (the whole pass throws before any delete)', async () => {
    const store = new MemoryStore();
    store.insertEvidenceSnapshot(row('a', NOW - 30 * DAY));
    await expect(purge(store, NOW, { snapshotsMs: Number.NaN })).rejects.toThrow('purge: invalid snapshotsMs');
    expect(store.loadEvidenceSnapshot('a')).not.toBeNull();
  });
});

describe('the privacy registry', () => {
  const lines = PRIVACY_REGISTRY.find((r) => r.category === 'report_lines')!;

  it('claims kit_evidence_snapshots under the lines category, with its excerpt and people columns', () => {
    expect(lines.tables).toEqual(['kit_reports', 'kit_evidence_snapshots']);
    expect(lines.jsonColumns).toEqual(expect.arrayContaining(['kit_evidence_snapshots.excerpt_json', 'kit_evidence_snapshots.people_json']));
    expect(lines.subjectJsonColumns).toContain('kit_evidence_snapshots.people_json');
    expect(PRIVACY_REGISTRY.filter((r) => r.tables.includes('kit_evidence_snapshots')).map((r) => r.category)).toEqual(['report_lines']);
  });

  it('the room tags of a snapshot hold no person', () => {
    expect(NO_PERSON_JSON_COLUMNS['kit_evidence_snapshots.tags_json']).toBeDefined();
    expect(lines.jsonColumns).not.toContain('kit_evidence_snapshots.tags_json');
  });

  it('says in words that the export lists the lines, that an erase replaces them and that the clock is retention.snapshotsMs', () => {
    expect(lines.export.toLowerCase()).toContain('snapshot');
    expect(lines.eraseSafety.toLowerCase()).toContain('snapshot');
    expect(lines.eraseNone.toLowerCase()).toContain('snapshot');
    expect(lines.retentionNote ?? '').toContain('retention.snapshotsMs');
    expect(lines.retention).toBe('reportsMs');
  });
});
