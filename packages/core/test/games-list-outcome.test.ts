import { describe, expect, it } from 'vitest';
import { gworld, MIN } from './gamesWorld.js';

// `cw.games.list({ subject })` says, for each game, which seat the person held and how it went for them (the words of `gameSeatOutcome`), so a person's recent games need no record read per row. A list that is not
// by person names no seat and no outcome (a summary names no one).

describe('the summaries of a person\'s games carry their seat and outcome', () => {
  it('the seat they hold, and how it ended for them: won, conceded, removed by vote, a bot playing, played', async () => {
    const w = await gworld();
    const mine = (ending: (room: string) => void, winners?: string[]) => {
      const t = w.table(3, { prefix: 'me' });
      const id = w.cw.games.start(t.room)!;
      w.clock.t += MIN;
      ending(t.room);
      w.cw.games.end(t.room, winners === undefined ? {} : { winners });
      w.clock.t += MIN;
      return { id, subject: t.subjects.p1! };
    };
    const g1 = mine(() => undefined, ['p1']);
    const g2 = mine((r) => w.cw.games.note(r, { kind: 'out', seat: 'p1', reason: 'conceded' }));
    const g3 = mine((r) => w.cw.games.note(r, { kind: 'removed', seat: 'p1', how: 'vote' }));
    const g4 = mine((r) => w.cw.games.note(r, { kind: 'bot_took_over', seat: 'p1', cause: 'away' }));
    const g5 = mine(() => undefined, ['p2']);
    const got = Object.fromEntries(w.cw.games.list({ subject: g1.subject, limit: 100 }).map((g) => [g.id, [g.seat, g.outcome]]));
    expect(got[g1.id]).toEqual(['p1', 'won']);
    expect(got[g2.id]).toEqual(['p1', 'conceded']);
    expect(got[g3.id]).toEqual(['p1', 'removed_vote']);
    expect(got[g4.id]).toEqual(['p1', 'bot_away']);
    expect(got[g5.id]).toEqual(['p1', 'played']);
  });

  it('a chair they left: the outcome is theirs up to the moment they were replaced, never the next holder\'s', async () => {
    const w = await gworld();
    const t = w.table(3, { prefix: 'chair' });
    const id = w.cw.games.start(t.room)!;
    w.clock.t += MIN;
    w.cw.games.note(t.room, { kind: 'out', seat: 'p2', reason: 'left' });
    w.clock.t += MIN;
    w.cw.rooms.seat(t.room, 'p2', { clientKey: 'newcomer-key' }, 'Newcomer');
    w.cw.games.note(t.room, { kind: 'joined', seat: 'p2' });
    w.clock.t += MIN;
    w.cw.games.note(t.room, { kind: 'out', seat: 'p2', reason: 'conceded' });
    w.cw.games.end(t.room);
    const early = w.cw.games.list({ subject: t.subjects.p2! }).find((g) => g.id === id);
    expect(early).toMatchObject({ seat: 'p2', outcome: 'left' });
    const late = w.cw.games.list({ subject: w.cw.rooms.subjectAt(t.room, 'p2')! }).find((g) => g.id === id);
    expect(late).toMatchObject({ seat: 'p2', outcome: 'conceded' });
  });

  it('a chair handed on with nothing ended is "replaced"', async () => {
    const w = await gworld();
    const t = w.table(2, { prefix: 'repl' });
    const id = w.cw.games.start(t.room)!;
    w.clock.t += MIN;
    w.cw.rooms.seat(t.room, 'p2', { clientKey: 'repl-newcomer' }, 'Newcomer');
    w.cw.games.note(t.room, { kind: 'joined', seat: 'p2' });
    expect(w.cw.games.list({ subject: t.subjects.p2! }).find((g) => g.id === id)).toMatchObject({ seat: 'p2', outcome: 'replaced' });
  });

  it('a list that is not by person names no seat and no outcome', async () => {
    const w = await gworld();
    w.game(3);
    const [row] = w.cw.games.list({});
    expect(row).toBeDefined();
    expect(Object.keys(row!)).not.toContain('seat');
    expect(Object.keys(row!)).not.toContain('outcome');
  });

  it('a game nothing has happened in reads "played" for the person in it', async () => {
    const w = await gworld();
    const g = w.game(2);
    expect(w.cw.games.list({ subject: g.subjects.p1! })[0]).toMatchObject({ seat: 'p1', outcome: 'played' });
  });
});
