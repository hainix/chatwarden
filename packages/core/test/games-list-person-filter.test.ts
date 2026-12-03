import { describe, expect, it } from 'vitest';
import { gworld, MIN, NOW } from './gamesWorld.js';

// `cw.games.list({ subject })` applies the room and time filters BEFORE the limit: a person with more than 100 games is found in an old window, which the newest 100 would have cut off. A store
// written before the filter argument ignores it, and the service still filters the rows it gets.

async function regular(count = 120) {
  const w = await gworld();
  const ids: string[] = [];
  let me = '';
  for (let i = 0; i < count; i += 1) {
    const t = w.table(2, { room: `room-${i % 2 === 0 ? 'even' : 'odd'}-${i}`, prefix: 'regular' });
    me = t.subjects.p1!;
    ids.push(w.cw.games.start(t.room, { id: `g${String(i).padStart(3, '0')}` })!);
    w.cw.games.end(t.room);
    w.clock.t += MIN;
    w.cw.rooms.close(t.room);
  }
  return { w, ids, me };
}

describe('cw.games.list by person: filters before the limit', () => {
  it('a window that only matches the oldest games finds them past the newest 100', async () => {
    const { w, ids, me } = await regular();
    const got = w.cw.games.list({ subject: me, from: NOW, to: NOW + 9 * MIN, limit: 100 });
    expect(got.map((g) => g.id)).toEqual(ids.slice(0, 10).reverse());
    expect(w.cw.games.list({ subject: me, from: NOW, to: NOW + 9 * MIN, limit: 3 }).map((g) => g.id)).toEqual([ids[9], ids[8], ids[7]]);
    // without a filter the newest 100 are all there is, 50 by default
    expect(w.cw.games.list({ subject: me })).toHaveLength(50);
    expect(w.cw.games.list({ subject: me, limit: 100 }).map((g) => g.id)).toEqual(ids.slice(20).reverse());
  });

  it('a room only an old game had is found, and room and window combine', async () => {
    const { w, ids, me } = await regular();
    expect(w.cw.games.list({ subject: me, roomId: 'room-even-0' }).map((g) => g.id)).toEqual([ids[0]]);
    expect(w.cw.games.list({ subject: me, roomId: 'room-odd-5', from: NOW, to: NOW + 9 * MIN }).map((g) => g.id)).toEqual([ids[5]]);
    expect(w.cw.games.list({ subject: me, roomId: 'room-odd-5', from: NOW + 6 * MIN })).toEqual([]);
  });

  it('a store that ignores the filter argument still answers right: the service filters the rows it gets', async () => {
    const { w, ids, me } = await regular(30);
    const real = w.store.listGamesBySubject!.bind(w.store);
    w.store.listGamesBySubject = (subject, scope, limit) => real(subject, scope, limit);
    expect(w.cw.games.list({ subject: me, from: NOW, to: NOW + 4 * MIN }).map((g) => g.id)).toEqual(ids.slice(0, 5).reverse());
    expect(w.cw.games.list({ subject: me, roomId: 'room-odd-3' }).map((g) => g.id)).toEqual([ids[3]]);
  });
});
