import { MemoryStore, withMemoryAi, withMemoryAppeals } from '@chatwarden/store-memory';
import { describe, expect, it } from 'vitest';
import { inShare } from '../../src/ai/actPlan.js';
import { hmacSha256Hex } from '../../src/crypto.js';
import { resolveSettle } from '../../src/settle/options.js';
import type { SettleOptions } from '../../src/settle/options.js';
import type { ActivityCheck } from '../../src/types.js';
import { aiWorld, DAY, MIN } from '../ai/aiWorld.js';

// Filing by count for more reasons than AFK, and what a person is told once someone has used the filings up (design 2026-12-25, section 6). Synthetic names only.

const OWNER = 'owner_ann';
const HOLD = 10 * MIN;
const sampled = (id: string, share: number): boolean => inShare(`settle-sample:${id}`, (x) => hmacSha256Hex('reporting-secret', x), share);
const check = (verdict: ActivityCheck['verdict']): ActivityCheck =>
  ({ verdict, why: verdict === 'supports' ? 'left' : 'active', idleStretches: 0, longestIdleMs: 0, awayMs: 0, playedMs: 600_000, idleMs: 60_000, window: { from: 0, to: 1 } }) as ActivityCheck;

async function kit(record: SettleOptions['record'], on = true) {
  const store = withMemoryAppeals(withMemoryAi(new MemoryStore()));
  const w = await aiWorld({ level: 1, store, over: { profile: 'relaxed', settle: { record, sampleShare: 0.05 } } });
  if (on) expect(w.cw.settle.set('record', 'on', OWNER)).toEqual({ ok: true });
  let n = 0;
  /** One report on `target` in a game of its own, its hold over and the lane run. Never one the sample keeps, so a test is not about the draw. */
  const report = async (target: string, reason: string, o: { verdict?: ActivityCheck['verdict']; note?: string } = {}) => {
    for (;;) {
      n += 1;
      const t = w.table({ reporter: `key-r-${n}`, target });
      const res = await w.submit(t.room, { reason, ...(o.note === undefined ? {} : { note: o.note }) });
      if (!res.ok) throw new Error(res.refused);
      const id = res.reportId;
      if (sampled(id, 0.05)) {
        await w.cw.decide({ reportId: id, verdict: 'no_action', actions: [], actor: 'mod_x' });
        continue;
      }
      // The record's word on this game, as the check would have stored it.
      if (o.verdict !== undefined) (store as unknown as { reports: Array<{ id: string; activityCheck?: ActivityCheck }> }).reports.find((r) => r.id === id)!.activityCheck = check(o.verdict);
      w.clock.t += HOLD;
      await w.idle();
      await w.cw.settle.sweep();
      return { ...t, id, code: store.loadReport(id)!.status === 'dismissed' ? 'filed' : (store.loadSettles!([id])[0]?.code ?? 'open') };
    }
  };
  const suggest = (r: { id: string; target: string; room: string }, rule = 6, more = {}) => w.cw.suggest(r.target, null, rule, { roomId: r.room, evidence: 'play', reportId: r.id, ...more });
  return { ...w, store, report, suggest };
}

describe('settle.record.reasons', () => {
  it('is checked at the start', () => {
    expect(resolveSettle({ record: true }, false).record).toMatchObject({ games: 2, reasons: [], silent: false });
    expect(resolveSettle({ record: { silent: true } }, false).record).toMatchObject({ silent: true });
    expect(() => resolveSettle({ record: { silent: 1 as never } }, false)).toThrow('settle.record.silent');
    expect(resolveSettle({ record: { reasons: ['griefing', 'griefing'] } }, false).record).toMatchObject({ reasons: ['griefing'] });
    for (const bad of ['griefing', [1], [''], Array.from({ length: 41 }, (_, i) => `r${i}`)]) {
      expect(() => resolveSettle({ record: { reasons: bad as never } }, false), JSON.stringify(bad)).toThrow('settle.record.reasons');
    }
  });

  it('without it only a reason with the activity check is filed', async () => {
    const w = await kit({ games: 3 });
    expect((await w.report('key-a', 'griefing')).code).toBe('no_rule');
    expect((await w.report('key-b', 'afk')).code).toBe('filed');
  });

  it('files the named reasons too, on one count with AFK, and the next goes to a person', async () => {
    const w = await kit({ games: 3, reasons: ['griefing'] });
    const seen: string[] = [];
    for (const reason of ['griefing', 'afk', 'griefing', 'griefing']) seen.push((await w.report('key-pest', reason)).code);
    expect(seen).toEqual(['filed', 'filed', 'filed', 'repeat_limit']);
  });

  it('leaves the reasons it was not given, and any report with a written note, to a person', async () => {
    const w = await kit({ games: 3, reasons: ['griefing'] });
    expect((await w.report('key-a', 'cheating')).code).toBe('no_rule');
    expect((await w.report('key-b', 'griefing', { note: 'threw the game after one bad draw' })).code).toBe('note');
  });

  it('a busy player is still counted: there is no record that clears someone of throwing', async () => {
    const w = await kit({ games: 1, reasons: ['griefing'] });
    expect((await w.report('key-busy', 'griefing', { verdict: 'contradicts' })).code).toBe('filed');
    expect((await w.report('key-busy', 'griefing', { verdict: 'contradicts' })).code).toBe('repeat_limit');
  });

  it('a reason that must reach a person is never filed, named or not', async () => {
    const w = await kit({ games: 3, reasons: ['threat', 'welfare'] });
    expect((await w.report('key-a', 'threat')).code).toBe('urgent');
  });
});

describe('settle.record.silent', () => {
  it('files a chat report about someone who wrote nothing, and hands over the next once they are used up', async () => {
    const w = await kit({ games: 2, silent: true });
    const seen: string[] = [];
    for (const reason of ['harassment', 'hate', 'spam']) seen.push((await w.report('key-quiet', reason)).code);
    expect(seen).toEqual(['filed', 'filed', 'repeat_limit']);
  });
  it('is off unless asked for', async () => expect((await (await kit({ games: 2 })).report('key-quiet', 'harassment')).code).toBe('no_rule'));
  it('never files a threat, sexual conduct, someone in trouble or "something else", nor one with a note', async () => {
    const w = await kit({ games: 5, silent: true });
    expect((await w.report('key-a', 'threat')).code).toBe('urgent');
    for (const reason of ['sexual', 'other']) expect((await w.report(`key-${reason}`, reason, reason === 'other' ? { note: 'odd things' } : {})).code, reason).not.toBe('filed');
    expect((await w.report('key-b', 'harassment', { note: 'said it out loud' })).code).toBe('note');
  });
  it('is not about someone who did write, or a line nobody can be named for', async () => {
    const w = await kit({ games: 5, silent: true });
    const t = w.table({ reporter: 'key-r-w', target: 'key-writer' });
    w.cw.chat.accept(t.room, 'p2', 'hello there');
    const res = await w.submit(t.room, { reason: 'harassment' });
    w.clock.t += HOLD;
    await w.cw.settle.sweep();
    expect(w.store.loadSettles!([(res as { reportId: string }).reportId])[0]).toMatchObject({ state: 'left', code: 'no_rule' });
  });
});

describe('what a person is told when the filings are used up', () => {
  it('suggests the repeat step and says how many games, how many of them the record backs', async () => {
    const w = await kit({ games: 3, reasons: ['griefing'] });
    for (const verdict of ['supports', 'unclear', 'supports'] as const) await w.report('key-pest', 'afk', { verdict });
    const fourth = await w.report('key-pest', 'afk', { verdict: 'supports' });
    expect(fourth.code).toBe('repeat_limit');
    const s = w.suggest(fourth);
    expect(s.outcome).toBe('warning');
    expect(s.why).toContain('reported in 3 earlier games in 30 days, 2 of them backed by the game record');
  });

  it('says nothing of it before that: a sampled report must not stand out', async () => {
    const w = await kit({ games: 3 });
    for (let i = 0; i < 2; i += 1) await w.report('key-pest', 'afk', { verdict: 'supports' });
    const third = await w.report('key-pest', 'afk', { verdict: 'supports' });
    expect(w.suggest(third).outcome).toBe('note');
    expect(w.suggest(third).why).not.toContain('earlier games');
  });

  it('never raises the step on reports nothing backs: throwing cannot be shown by the record', async () => {
    const w = await kit({ games: 2, reasons: ['griefing'] });
    for (let i = 0; i < 2; i += 1) await w.report('key-pest', 'griefing');
    const third = await w.report('key-pest', 'griefing');
    expect(third.code).toBe('repeat_limit');
    expect(w.suggest(third).outcome).toBe('note');
    expect(w.suggest(third).why).toContain('reported in 2 earlier games in 30 days, none of them backed by the game record');
  });

  it('is only about how someone plays: a chat report, a scoped reader or no report id sees none of it', async () => {
    const w = await kit({ games: 2 });
    for (let i = 0; i < 2; i += 1) await w.report('key-pest', 'afk', { verdict: 'supports' });
    const third = await w.report('key-pest', 'afk', { verdict: 'supports' });
    expect(w.suggest(third).outcome).toBe('warning');
    expect(w.suggest(third, 2, { evidence: 'chat' }).why).not.toContain('earlier games');
    expect(w.suggest(third, 6, { scope: ['elsewhere'] }).outcome).toBe('note');
    expect(w.suggest(third, 6, { reportId: undefined }).outcome).toBe('note');
    expect(w.suggest(third, 6, { reportId: 'nothing-here' }).outcome).toBe('note');
    // Only the kit counts: a number passed in is dropped.
    expect(w.suggest(third, 6, { reportId: undefined, filed: { games: 9, backed: 9, windowDays: 30 } }).outcome).toBe('note');
  });

  it('is about the person the report names, and only games inside the window', async () => {
    const w = await kit({ games: 2 });
    for (let i = 0; i < 2; i += 1) await w.report('key-pest', 'afk', { verdict: 'supports' });
    const third = await w.report('key-pest', 'afk', { verdict: 'supports' });
    expect(w.cw.suggest(third.reporter, null, 6, { roomId: third.room, evidence: 'play', reportId: third.id }).outcome).toBe('note');
    w.clock.t += 31 * DAY;
    const later = await w.report('key-pest', 'afk', { verdict: 'supports' });
    expect(later.code).toBe('filed');
    expect(w.suggest(later).outcome).toBe('note');
  });

  it('is there with the lane off again: the filings happened', async () => {
    const w = await kit({ games: 2 });
    for (let i = 0; i < 2; i += 1) await w.report('key-pest', 'afk', { verdict: 'supports' });
    expect(w.cw.settle.set('record', 'off', OWNER)).toEqual({ ok: true });
    expect(w.suggest(await w.report('key-pest', 'afk', { verdict: 'supports' })).outcome).toBe('warning');
  });

  it('without automatic settling nothing changes', async () => {
    const w = await aiWorld({ level: 1, over: { profile: 'relaxed' } });
    const t = w.table({ target: 'key-a' });
    const res = await w.submit(t.room, { reason: 'afk' });
    expect(w.cw.suggest(t.target, null, 6, { roomId: t.room, evidence: 'play', reportId: (res as { reportId: string }).reportId }).outcome).toBe('note');
  });
});
