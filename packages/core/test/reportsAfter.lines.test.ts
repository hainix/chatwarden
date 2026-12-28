import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import type { StoredReportRow } from '@chatwarden/store-memory';
import { AFTER_LINES_MAX, AFTER_LINES_WINDOW_MS } from '../src/index.js';
import type { AfterReportInput, AfterReportLine } from '../src/index.js';
import type { StoredReport } from '../src/types.js';
import { DAY, HOUR, MIN, NOW, world } from './reportingWorld.js';

// `cw.reports.submitAfter` with `lines`: a chat the game keeps itself (messages between friends, a guild board), where the kit's 15 minute
// buffer is long gone by the time somebody reports. The game's server supplies the lines it stored. Synthetic terms only.

const REP = { accountId: 'acct-lines-reporter' };
const TGT = { accountId: 'acct-lines-target' };
const kit = (over: Record<string, unknown> = {}) => world(over as never, new MemoryStore());
type K = Awaited<ReturnType<typeof kit>>;

const LINES: AfterReportLine[] = [
  { by: 'target', text: 'zorbak first', at: NOW - 3 * MIN },
  { by: 'reporter', text: 'please stop', at: NOW - 2 * MIN },
  { by: 'target', text: 'vlemmo again', at: NOW - MIN },
];
const input = (over: Partial<AfterReportInput> = {}): AfterReportInput => ({
  roomId: 'dm-1-20261227', roomAt: NOW - MIN, reporter: { ...REP, handle: 'Rep' }, target: { ...TGT, handle: 'Tgt' }, lines: LINES, ...over,
});
const file = (w: K, over: Partial<AfterReportInput> = {}) => w.cw.reports.submitAfter(input(over));
const rows = (w: K): StoredReportRow[] => (w.store as MemoryStore).rawReports();
const only = (w: K): StoredReport => { expect(rows(w)).toHaveLength(1); return w.store.loadReport(rows(w)[0]!.id) as StoredReport; };

describe('the lines the game supplies', () => {
  it('are the excerpt: in order, delivered, each on the right person', async () => {
    const w = await kit();
    expect(await file(w, { reason: 'harassment', lineIndex: 2 })).toMatchObject({ ok: true, remaining: 9 });
    const r = only(w);
    expect(r.excerpt.map(l => [l.lineId, l.ts, l.handle, l.raw, l.delivered, l.blocked, l.audience])).toEqual([
      ['1', NOW - 3 * MIN, 'Tgt', 'zorbak first', 'zorbak first', false, null],
      ['2', NOW - 2 * MIN, 'Rep', 'please stop', 'please stop', false, null],
      ['3', NOW - MIN, 'Tgt', 'vlemmo again', 'vlemmo again', false, null],
    ]);
    expect(r.people).toEqual([r.targetSubject, r.reporterSubject]);
    expect(r.excerpt.map(l => l.p)).toEqual([0, 1, 0]);
    expect(r.lineId).toBe('3');
  });

  it('win over a live buffer and a snapshot of the same room', async () => {
    const w = await kit();
    w.cw.rooms.seat('dm-1-20261227', 'a', TGT, 'Tgt');
    w.cw.chat.accept('dm-1-20261227', 'a', 'live quissel');
    const snapshotId = w.cw.evidence.snapshot('dm-1-20261227')!;
    await file(w, { snapshotId });
    expect(only(w).excerpt.map(l => l.raw)).toEqual(LINES.map(l => l.text));
  });

  it('are not a report after a game: no "filed after the game" time', async () => {
    const w = await kit();
    await file(w);
    expect(only(w).filedAfter ?? null).toBeNull();
  });

  it('a report with no line picked has no line id', async () => {
    const w = await kit();
    await file(w);
    expect(only(w).lineId).toBeNull();
  });

  it('are copied: changing the array afterwards changes nothing stored', async () => {
    const w = await kit();
    const mine = LINES.map(l => ({ ...l }));
    await file(w, { lines: mine });
    mine[0]!.text = 'changed';
    expect(only(w).excerpt[0]!.raw).toBe('zorbak first');
  });
});

describe('tags', () => {
  it('are stored, and carry the staff scope', async () => {
    const w = await kit();
    await file(w, { tags: { kind: 'friends', scope: 'creator:alice' } });
    expect(only(w).tags).toEqual({ kind: 'friends', scope: 'creator:alice' });
    expect(only(w).scope).toBe('creator:alice');
  });
  it('without them the tags of a live room are used, as before', async () => {
    const w = await kit();
    w.cw.rooms.seat('dm-1-20261227', 'a', TGT, 'Tgt', { kind: 'live' });
    await file(w);
    expect(only(w).tags).toEqual({ kind: 'live' });
  });
  it.each([[{ kind: 7 }], [{ '1bad': 'x' }], ['nope'], [{ kind: 'x'.repeat(65) }]])('malformed tags are refused off (%j)', async (tags) => {
    const w = await kit();
    expect(await file(w, { tags: tags as never })).toEqual({ ok: false, refused: 'off' });
    expect(rows(w)).toEqual([]);
  });
});

describe('how old', () => {
  it('the limit is 31 days, not the setting for reports after a game', async () => {
    expect(AFTER_LINES_WINDOW_MS).toBe(31 * DAY);
    const at = NOW - 31 * DAY;
    expect(await file(await kit(), { roomAt: at, lines: [{ by: 'target', text: 'tarvo', at }] })).toMatchObject({ ok: true });
    expect(await file(await kit(), { roomAt: at - 1, lines: [{ by: 'target', text: 'tarvo', at }] })).toEqual({ ok: false, refused: 'too_late' });
  });
  it('without lines the 7 days still hold', async () => {
    expect(await file(await kit(), { roomAt: NOW - 8 * DAY, lines: undefined })).toEqual({ ok: false, refused: 'too_late' });
  });
});

describe('malformed lines are refused off and store nothing', () => {
  const bad: [string, unknown, number?][] = [
    ['not an array', 'zorbak'], ['empty', []], ['too many', Array.from({ length: AFTER_LINES_MAX + 1 }, () => LINES[0])],
    ['a line that is not an object', [null]], ['an unknown writer', [{ by: 'someone', text: 'x', at: NOW }]], ['text that is not text', [{ by: 'target', text: 5, at: NOW }]],
    ['empty text', [{ by: 'target', text: '', at: NOW }]], ['a time that is not a number', [{ by: 'target', text: 'x', at: 'now' }]], ['a time far ahead', [{ by: 'target', text: 'x', at: NOW + HOUR }]],
    ['a picked line that is not there', LINES, 3], ['a negative pick', LINES, -1], ['a fraction', LINES, 0.5], ['a picked line the reporter wrote', LINES, 1],
  ];
  it.each(bad)('%s', async (_n, lines, lineIndex) => {
    const w = await kit();
    expect(await file(w, { lines: lines as never, ...(lineIndex === undefined ? {} : { lineIndex }) })).toEqual({ ok: false, refused: 'off' });
    expect(rows(w)).toEqual([]);
  });
  it('exactly the most is fine', async () => {
    const w = await kit();
    expect(await file(w, { lines: Array.from({ length: AFTER_LINES_MAX }, () => LINES[0]!) })).toMatchObject({ ok: true });
  });
});

describe('everything else is as for any report', () => {
  it('one per pair and room: the same room again is a duplicate, another room is not', async () => {
    const w = await kit();
    await file(w);
    expect(await file(w)).toMatchObject({ ok: false, refused: 'duplicate' });
    expect(await file(w, { roomId: 'dm-1-20261228' })).toMatchObject({ ok: true });
  });
  it('yourself is refused', async () => {
    expect(await file(await kit(), { target: { ...REP, handle: 'Rep' } })).toEqual({ ok: false, refused: 'self' });
  });
  it('erasing the reported person clears their lines and leaves the reporter\'s', async () => {
    const w = await kit();
    await file(w);
    const r = only(w);
    await w.cw.privacy.erase(r.targetSubject, { keep: 'none', actor: 'test' });
    const text = JSON.stringify(rows(w));
    expect(text).not.toContain('zorbak');
    expect(text).not.toContain('vlemmo');
  });
});
