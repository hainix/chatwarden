import { describe, expect, it } from 'vitest';
import { gworld } from './gamesWorld.js';

// `cw.games.chat` (0.4.0, staff): the chat a record kept at a removal or a vote start, readable only by a snapshot id the record itself references (on a `removed` or `vote_started` event), only for
// a game in the caller's scope, and only when the snapshot is of the game's own room. Synthetic names only.

async function started() {
  const w = await gworld({ games: { kinds: {} } });
  const g = w.game(3, { tags: { zone: 'north' } });
  w.cw.chat.accept(g.room, 'p1', 'zorbak first');
  w.cw.chat.accept(g.room, 'p2', 'vlemmo second');
  w.cw.games.note(g.room, { kind: 'vote_started', vote: 'v1', starter: 'p1', target: 'p2', voters: ['p1', 'p3'] });
  w.cw.chat.accept(g.room, 'p3', 'quissel third');
  w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'vote' });
  const [vote, removed] = w.row(g.id).events as Array<{ snapshot: string }>;
  return { w, g, voteSnap: vote!.snapshot, removedSnap: removed!.snapshot };
}

describe('cw.games.chat', () => {
  it('returns the lines and canonical people of a snapshot a removed or vote_started event references', async () => {
    const { w, g, voteSnap, removedSnap } = await started();
    const a = w.cw.games.chat(g.id, voteSnap)!;
    expect(a.snapshot).toBe(voteSnap);
    expect(a.roomId).toBe(g.room);
    expect(typeof a.at).toBe('number');
    expect(a.lines.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second']);
    expect(a.people).toEqual([g.subjects.p1, g.subjects.p2]);
    expect(a.lines.map((l) => l.p)).toEqual([0, 1]);
    const b = w.cw.games.chat(g.id, removedSnap)!;
    expect(b.lines.map((l) => l.raw)).toEqual(['zorbak first', 'vlemmo second', 'quissel third']);
    expect(b.people).toEqual([g.subjects.p1, g.subjects.p2, g.subjects.p3]);
  });

  it('refuses (null) a snapshot the record does not reference, even one of the same room', async () => {
    const { w, g } = await started();
    const direct = w.cw.evidence.snapshot(g.room)!;
    expect(typeof direct).toBe('string');
    expect(w.cw.games.chat(g.id, direct)).toBeNull();
  });

  it('refuses a snapshot of another game, an unknown game, an unknown snapshot and garbage', async () => {
    const { w, g, voteSnap } = await started();
    const other = w.game(2);
    w.cw.chat.accept(other.room, 'p1', 'other room line');
    w.cw.games.note(other.room, { kind: 'removed', seat: 'p2', how: 'host' });
    expect(w.cw.games.chat(other.id, voteSnap)).toBeNull();
    expect(w.cw.games.chat('no-such-game', voteSnap)).toBeNull();
    expect(w.cw.games.chat(g.id, 'no-such-snapshot')).toBeNull();
    for (const bad of [null, undefined, 5, '', {}, [], 'a b', 'x'.repeat(200)]) {
      expect(w.cw.games.chat(g.id, bad as never), String(bad)).toBeNull();
      expect(w.cw.games.chat(bad as never, voteSnap), String(bad)).toBeNull();
    }
  });

  it('a snapshot that is of another room than the record is refused even when an event names it', async () => {
    const { w, g } = await started();
    const other = w.game(2);
    w.cw.chat.accept(other.room, 'p1', 'foreign line');
    const foreign = w.cw.evidence.snapshot(other.room)!;
    w.store.updateGame!(g.id, (row) => ({ ...row, events: [...row.events, { kind: 'removed', seat: 'p3', how: 'host', at: row.lastAt, snapshot: foreign }] }));
    expect(w.cw.games.chat(g.id, foreign)).toBeNull();
  });

  it('a snapshot id on another kind of event is not a reference', async () => {
    const { w, g } = await started();
    const direct = w.cw.evidence.snapshot(g.room)!;
    w.store.updateGame!(g.id, (row) => ({ ...row, events: [...row.events, { kind: 'disconnected', seat: 'p3', at: row.lastAt, snapshot: direct } as never] }));
    expect(w.cw.games.chat(g.id, direct)).toBeNull();
  });

  it('follows scope: a game outside the scope reads null, one inside reads', async () => {
    const w = await gworld({ games: { kinds: {} } });
    const g = w.game(2, { tags: { zone: 'north' } });
    w.cw.chat.accept(g.room, 'p1', 'a line');
    w.cw.games.note(g.room, { kind: 'removed', seat: 'p2', how: 'host' });
    const snap = (w.row(g.id).events[0] as { snapshot: string }).snapshot;
    expect(w.cw.games.chat(g.id, snap)).not.toBeNull();
    expect(w.cw.games.chat(g.id, snap, ['somewhere-else'])).toBeNull();
    const scope = w.row(g.id).scope;
    if (scope !== null) expect(w.cw.games.chat(g.id, snap, [scope])).not.toBeNull();
  });

  it('a snapshot that was purged reads null', async () => {
    const { w, g, voteSnap } = await started();
    w.store.purgeEvidenceSnapshots!(Number.MAX_SAFE_INTEGER);
    expect(w.cw.games.chat(g.id, voteSnap)).toBeNull();
  });

  it('a store failure reads null and never throws', async () => {
    const { w, g, voteSnap } = await started();
    w.store.loadEvidenceSnapshot = () => {
      throw new Error('store down');
    };
    expect(w.cw.games.chat(g.id, voteSnap)).toBeNull();
  });

  it('after an erase the erased person reads [erased] in the chat: not in people, no writer index, no handle or text', async () => {
    const { w, g, voteSnap, removedSnap } = await started();
    await w.cw.privacy.erase(g.subjects.p2!, { keep: 'none', actor: 'owner_ann' });
    for (const snap of [voteSnap, removedSnap]) {
      const chat = w.cw.games.chat(g.id, snap)!;
      expect(chat.people, snap).not.toContain(g.subjects.p2);
      const text = JSON.stringify(chat);
      for (const needle of [g.subjects.p2!, 'Vlemmo', 'vlemmo second']) expect(text, `${snap} ${needle}`).not.toContain(needle);
      expect(chat.lines.filter((l) => l.raw === '[erased]')).toHaveLength(1);
      expect(chat.lines.find((l) => l.raw === '[erased]')).toMatchObject({ seatId: '', handle: '', p: null });
      for (const l of chat.lines.filter((x) => x.raw !== '[erased]')) expect(chat.people[l.p!]).toBe(g.subjects[l.seatId]);
    }
  });
});
