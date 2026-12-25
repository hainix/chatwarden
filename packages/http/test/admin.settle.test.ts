import { describe, expect, it } from 'vitest';
import { errorOf, world } from './world.js';

// Automatic settling over the staff API: who may change a lane, what the status says, the settled list and reopening a report.

type W = Awaited<ReturnType<typeof world>>;
const settling = (over: Record<string, unknown> = {}): Promise<W> => world({ settle: { record: true }, ...over } as never);
const OWNER = { role: 'owner' as const, actor: 'owner_ann' };
const SENIOR = { role: 'senior' as const, actor: 'sen_bo' };
const MOD = { role: 'moderator' as const, actor: 'mod_zed' };
const LOWERED = { 'policy.write': 'moderator', 'policy.read': 'moderator', settings: 'moderator' } as const;

/** A settling row written straight through the store: when a report is settled is the service's own test. */
const rowOf = (w: W, id: string, state: 'settled' | 'sampled') =>
  ({ reportId: id, lane: 'record', rule: 'repeat', state, code: null, at: w.clock.now(), readId: null, secondReadId: null, changedAt: null, changedBy: null, owed: false }) as const;

describe('the lanes', () => {
  it('GET /settle says where each lane stands, with no staff ref', async () => {
    const w = await settling();
    await w.call('POST', '/settle/record', { ...OWNER, body: { mode: 'on' } });
    const res = await w.call('GET', '/settle', MOD);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ available: true, sampleShare: 0.1, lanes: [{ lane: 'record', mode: 'on', paused: null, needs: [] }] });
    expect(JSON.stringify(res.body)).not.toContain('owner_ann');
    expect(w.routeAudit().filter((r) => r.action === 'settle.set')).toMatchObject([{ actor: 'owner_ann', role: 'owner', detail: { reason: 'record: on' } }]);
  });

  it('only an owner sets or resumes one, whatever the permissions say; a senior may pause', async () => {
    const w = await settling({ permissions: LOWERED });
    for (const who of [MOD, SENIOR]) {
      expect((await w.call('POST', '/settle/record', { ...who, body: { mode: 'on' } })).status).toBe(403);
      expect((await w.call('POST', '/settle/record/resume', who)).status).toBe(403);
    }
    await w.call('POST', '/settle/record', { ...OWNER, body: { mode: 'on' } });
    expect((await w.call('POST', '/settle/record/pause', MOD)).status).toBe(403);
    expect((await w.call('POST', '/settle/record/pause', SENIOR)).body).toMatchObject({ lanes: [{ mode: 'on', paused: 'staff' }] });
    expect((await w.call('POST', '/settle/record/resume', OWNER)).body).toMatchObject({ lanes: [{ mode: 'on', paused: null }] });
  });

  it.each([
    ['/settle/record', { mode: 'act' }, 400, 'invalid_request'],
    ['/settle/record', {}, 400, 'invalid_request'],
    ['/settle/record', { mode: 'on', actor: 'x' }, 400, 'forbidden_key'],
    ['/settle/ai', { mode: 'trial' }, 409, 'settle_unavailable'],
    ['/settle/bans', { mode: 'on' }, 404, 'not_found'],
  ] as const)('%s with %j is %i', async (path, body, status, code) => {
    const w = await settling();
    const res = await w.call('POST', path, { ...OWNER, body });
    expect([res.status, errorOf(res)]).toEqual([status, code]);
    expect(w.routeAudit().filter((r) => r.action === 'settle.set')).toEqual([]);
  });

  it('an ai lane with no trial behind it is not ready', async () => {
    const w = await world({ ai: { level: 1 }, settle: { ai: true } } as never);
    const res = await w.call('POST', '/settle/ai', { ...OWNER, body: { mode: 'on' } });
    expect([res.status, errorOf(res)]).toEqual([409, 'settle_not_ready']);
  });

  it('a kit without settling answers that there is none', async () => {
    const w = await world();
    expect((await w.call('GET', '/settle', MOD)).body).toEqual({ available: false, lanes: [], sampleShare: 0 });
  });
});

describe('settled reports', () => {
  it('are a list of their own, say so on the case, and can be reopened once', async () => {
    const w = await settling();
    const [a, b] = [await w.file(), await w.file()];
    expect(w.store.settleReport!(rowOf(w, a.id, 'settled'), { actor: 'auto:record', note: 'Filed automatically' })).toBe(true);
    const list = await w.call('GET', '/reports', { ...MOD, query: { settled: '1' } });
    expect((list.body as { items: Array<{ id: string; settled?: string }> }).items.map((r) => [r.id, r.settled])).toEqual([[a.id, 'record']]);
    const queue = await w.call('GET', '/reports', { ...MOD, query: { status: 'open' } });
    expect((queue.body as { items: Array<{ id: string }> }).items.map((r) => r.id)).toEqual([b.id]);
    expect((queue.body as { items: object[] }).items[0]).not.toHaveProperty('settled');
    expect((await w.call('GET', `/reports/${a.id}`, MOD)).body).toMatchObject({ report: { settled: 'record', settle: { lane: 'record', rule: 'repeat', state: 'settled', code: null } } });

    expect((await w.call('POST', `/reports/${a.id}/reopen`, MOD)).body).toEqual({ ok: true });
    expect(errorOf(await w.call('POST', `/reports/${a.id}/reopen`, MOD))).toBe('not_settled');
    expect(errorOf(await w.call('POST', `/reports/${b.id}/reopen`, MOD))).toBe('not_settled');
    expect((await w.call('POST', '/reports/none/reopen', MOD)).status).toBe(404);
    expect(w.routeAudit().filter((r) => r.action === 'report.reopen')).toMatchObject([{ actor: 'mod_zed', target: { type: 'report', ref: a.id } }]);
  });

  it('an open report that is in the sample does not say so', async () => {
    const w = await settling();
    const a = await w.file();
    expect(w.store.insertSettle!(rowOf(w, a.id, 'sampled'))).toBe(true);
    expect(JSON.stringify((await w.call('GET', `/reports/${a.id}`, MOD)).body)).not.toContain('sampled');
  });

  it.each([{ settled: '0' }, { settled: '1', urgent: '1' }, { settled: '1', status: 'open' }])('refuses %j', async (query) => {
    const w = await settling();
    expect((await w.call('GET', '/reports', { ...MOD, query: query as unknown as Record<string, string> })).status).toBe(400);
  });
});
