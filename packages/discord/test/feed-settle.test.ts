import { MemoryStore, withMemoryAi } from '@chatwarden/store-memory';
import { createChatwarden } from '@chatwarden/core';
import type { RawWho } from '@chatwarden/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discordFeed } from '../src/feed.js';
import { NOW, WEBHOOK, fakeDiscord, settle as flush, visibleTexts } from './support.js';

// The feed over a real kit with automatic settling on: a report that is settled pings nobody, and one that needs a person is posted once.

const MIN = 60_000;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => void vi.useRealTimers());

async function world(mode: 'on' | 'trial' | null = 'on') {
  const clock = { t: NOW, now: () => clock.t };
  const cw = await createChatwarden({
    store: withMemoryAi(new MemoryStore()),
    secret: 'feed-secret',
    platform: { identify: (c) => c as RawWho },
    clock,
    retention: false,
    logger: { warn: () => {} },
    settle: { record: { games: 1 }, sampleShare: 0.05 },
  });
  if (mode !== null) cw.settle.set('record', mode, 'owner_ann');
  const d = fakeDiscord();
  const feed = discordFeed(cw, { webhookUrl: WEBHOOK, hubLink: (kind, id) => `https://hub.example.test/${kind}/${id}`, fetch: d.fetch, logger: { warn: () => {} }, random: () => 0.5 });
  let n = 0;
  const file = async (reason: string, note?: string): Promise<string> => {
    n += 1;
    cw.rooms.seat(`r${n}`, 'p1', { clientKey: `rep-${n}` }, 'Tarvo');
    cw.rooms.seat(`r${n}`, 'p2', { clientKey: `tgt-${n}` }, 'Snerp');
    const res = await cw.reports.submit({ roomId: `r${n}`, reporterSeat: 'p1', targetSeat: 'p2', reason, ...(note === undefined ? {} : { note }) });
    if (!res.ok) throw new Error(res.refused);
    return res.reportId;
  };
  const posts = async (id: string): Promise<number> => {
    await flush();
    return visibleTexts(d).concat(d.calls.map((c) => JSON.stringify(c.body ?? ''))).filter((t) => t.includes('New report') || t.includes('Urgent')).filter((t) => t.includes(id)).length;
  };
  const later = async (): Promise<void> => {
    clock.t += 10 * MIN;
    await cw.settle.sweep();
    await flush();
  };
  return { cw, feed, d, clock, file, posts, later };
}

describe('the feed and automatic settling', () => {
  it('says nothing about a report until a person is needed, then posts it', async () => {
    const w = await world();
    const id = await w.file('afk', 'walked off');
    expect(await w.posts(id)).toBe(0);
    await w.later();
    expect(await w.posts(id)).toBeGreaterThan(0);
    const after = w.d.calls.length;
    await w.later();
    expect(w.d.calls.length).toBe(after);
  });

  it('never mentions a report that was settled', async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) ids.push(await w.file('afk'));
    await w.later();
    const settled = ids.filter((id) => w.cw.reports.get(id)?.settled === 'record');
    expect(settled.length).toBeGreaterThan(5);
    for (const id of settled) expect(await w.posts(id)).toBe(0);
  });

  it.each(['trial', null] as const)('posts at once when nothing is settled (%s)', async (mode) => {
    const w = await world(mode);
    expect(await w.posts(await w.file('afk'))).toBeGreaterThan(0);
  });

  it('posts an urgent report at once', async () => {
    const w = await world();
    const before = w.d.calls.length;
    await w.file('threat');
    await flush();
    expect(w.d.calls.length).toBeGreaterThan(before);
  });
});
