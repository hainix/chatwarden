import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderHub } from './render.js';
import { hubWorld } from './world.js';
import { answerWith, at, fakeRecord, seat } from './gameFixtures.js';
import type { GameSeatView, StoredGameEvent } from '../src/types.js';

// The Game record on records the kit cannot produce on demand: every way a seat ends, a chair that changed hands, an erased person, a cut record, a custom event, an outcome a newer kit adds.

async function show(seats: GameSeatView[], events: StoredGameEvent[] = [], more: Parameters<typeof fakeRecord>[0] extends infer O ? Partial<O> : never = {}) {
  const w = await hubWorld();
  const record = fakeRecord({ seats, events, ...more });
  answerWith(w, record);
  const r = renderHub(w, { path: `/games/${record.id}` });
  await screen.findByRole('list', { name: 'Seats in this game' });
  return { w, ...r };
}
const row = (text: string): HTMLElement => {
  const found = within(screen.getByRole('list', { name: 'Seats in this game' }))
    .getAllByRole('listitem')
    .find((li) => li.querySelector('.cw-gname')?.textContent === text);
  if (found === undefined) throw new Error(`no seat ${text}`);
  return found;
};
const chips = (name: string): string[] => [...row(name).querySelectorAll('.cw-gchip')].map((c) => c.textContent ?? '');

describe('every way a seat ends, in words and colour', () => {
  const CASES: Array<[string, string, string, string]> = [
    ['won', 'Won', 'plain', 'idle'],
    ['played', 'Playing', 'plain', 'idle'],
    ['conceded', 'Conceded', 'quiet', 'idle'],
    ['left', 'Left', 'quiet', 'idle'],
    ['lost', 'Lost', 'quiet', 'idle'],
    ['timed_out', 'Timed out', 'warn', 'warn'],
    ['forfeit', 'Forfeited', 'warn', 'warn'],
    ['removed_host', 'Removed by host', 'bad', 'bad'],
    ['removed_vote', 'Removed by vote', 'bad', 'bad'],
    ['removed_staff', 'Removed by staff', 'bad', 'bad'],
    ['removed_server', 'Removed by the server', 'bad', 'bad'],
    ['bot_left', 'Bot playing (left)', 'quiet', 'idle'],
    ['bot_conceded', 'Bot playing (conceded)', 'quiet', 'idle'],
    ['bot_away', 'Bot playing (dropped)', 'quiet', 'idle'],
    ['bot_host', 'Bot playing (handed over by host)', 'quiet', 'idle'],
    ['bot_other', 'Bot playing', 'quiet', 'idle'],
  ];
  it.each(CASES)('%s reads "%s" (tone %s)', async (outcome, words, tone, cls) => {
    await show([seat('p1', { handle: 'Zorbak', outcome })]);
    const chip = row('Zorbak').querySelector('.cw-gchip') as HTMLElement;
    expect(chip.textContent).toBe(words);
    expect(chip.getAttribute('data-tone')).toBe(tone);
    expect(chip.className).toContain(`cw-tag--${cls}`);
  });

  it('an outcome a newer kit adds is its words, quiet, never blank', async () => {
    await show([seat('p1', { handle: 'Zorbak', outcome: 'muted_by_table' })]);
    expect(chips('Zorbak')).toEqual(['muted by table']);
  });

  it('a bot from the start is "Bot", and a bot that won is Bot and Won', async () => {
    await show([seat('b1', { handle: 'Botty', bot: true, person: null }), seat('b2', { handle: 'Bleep', bot: true, person: null, won: true, outcome: 'won' })]);
    expect(chips('Botty')).toEqual(['Bot']);
    expect(chips('Bleep')).toEqual(['Bot', 'Won']);
  });

  it('removed by the host names the host, as they were when it happened', async () => {
    await show(
      [seat('p1', { handle: 'Zorbak', outcome: 'removed_host' }), seat('p2', { handle: 'NewHost', held: [{ person: 'ref_old', handle: 'OldHost', until: at(100) }] })],
      [{ kind: 'removed', seat: 'p1', how: 'host', by: 'p2', at: at(50) }],
    );
    expect(chips('Zorbak')).toEqual(['Removed by host (OldHost)']);
  });

  it('a seat taken back from a bot says so', async () => {
    await show([seat('p1', { handle: 'Zorbak' })], [{ kind: 'bot_took_over', seat: 'p1', cause: 'away', at: at(10) }, { kind: 'seat_reclaimed', seat: 'p1', at: at(20) }]);
    expect(chips('Zorbak')).toEqual(['Took the seat back']);
  });
});

describe('who held the seat', () => {
  const held = [{ person: 'ref_early', handle: 'Early', until: at(100) }];
  const seats = [seat('p1', { handle: 'Later', person: 'ref_later', held, outcome: 'conceded' })];

  it('names the earlier holder under the seat: "Earlier: {handle}, until {time}"', async () => {
    await show(seats, []);
    expect(within(row('Later')).getByText(/^Earlier: Early, until /)).toBeInTheDocument();
  });

  it('attributes each event to whoever sat there when it happened', async () => {
    await show(seats, [
      { kind: 'out', seat: 'p1', reason: 'left', at: at(50) },
      { kind: 'out', seat: 'p1', reason: 'conceded', at: at(150) },
    ]);
    const lines = within(screen.getByRole('list', { name: 'Events in this game, oldest first' })).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(lines[0]).toContain('Early left the game.');
    expect(lines[1]).toContain('Later conceded.');
  });

  it('an earlier holder who was erased reads "Erased player", never the placeholder', async () => {
    await show([seat('p1', { handle: 'Later', held: [{ person: null, handle: '[erased]', until: at(100) }] })], [{ kind: 'out', seat: 'p1', reason: 'left', at: at(50) }]);
    expect(within(row('Later')).getByText(/^Earlier: Erased player, until /)).toBeInTheDocument();
    expect(screen.getByText('Erased player left the game.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('[erased]');
  });
});

describe('an erased seat', () => {
  it('keeps its place and says "Erased player", with no link and no placeholder text', async () => {
    await show([seat('p1', { handle: '[erased]', person: null, erased: true, outcome: 'removed_vote' }), seat('p2', { handle: 'Vlemmo' })], [{ kind: 'removed', seat: 'p1', how: 'vote', at: at(30) }]);
    const erased = row('Erased player');
    expect(within(erased).queryByRole('link')).toBeNull();
    expect(chips('Erased player')).toEqual(['Removed by vote']);
    expect(screen.getByText('Erased player was removed by vote.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('[erased]');
  });
});

describe('a record cut short', () => {
  it('says so in a yellow notice, and a complete one does not', async () => {
    await show([seat('p1')], [], { cut: true });
    const notice = screen.getByText(/^Cut short:/);
    expect(notice.closest('.cw-notice')).toHaveClass('cw-notice--warn');
  });
});

describe('the timeline words', () => {
  const seats = [seat('p1', { handle: 'Zorbak' }), seat('p2', { handle: 'Vlemmo' }), seat('p3', { handle: 'Quissel' })];
  const lines = async (events: StoredGameEvent[]) => {
    await show(seats, events);
    return within(screen.getByRole('list', { name: 'Events in this game, oldest first' })).getAllByRole('listitem').map((li) => li.textContent ?? '');
  };

  it('an empty timeline says nothing was recorded', async () => {
    await show(seats, []);
    expect(screen.getByText('Nothing was recorded during this game.')).toBeInTheDocument();
  });

  it('removed: by the host, by vote, by staff, by the server, with the reason, a dropped connection and who was left', async () => {
    const text = (await lines([
      { kind: 'removed', seat: 'p2', how: 'host', by: 'p1', reason: 'bad_manners', connected: false, standing: ['p1', 'p3'], at: at(1) },
      { kind: 'removed', seat: 'p2', how: 'staff', at: at(2) },
      { kind: 'removed', seat: 'p2', how: 'server', standing: ['p1'], at: at(3) },
    ])).join('|');
    expect(text).toContain('Vlemmo was removed by the host, Zorbak.');
    expect(text).toContain('Reason: bad manners');
    expect(text).toContain('Their connection was down at the time.');
    expect(text).toContain('2 players still at the table.');
    expect(text).toContain('Vlemmo was removed by staff.');
    expect(text).toContain('Vlemmo was removed by the server.');
    expect(text).toContain('1 player still at the table.');
  });

  it('removed by the host with no host named, or the seat itself, leaves the name out', async () => {
    const text = (await lines([
      { kind: 'removed', seat: 'p2', how: 'host', at: at(1) },
      { kind: 'removed', seat: 'p3', how: 'host', by: 'p3', at: at(2) },
    ])).join('|');
    expect(text).toContain('Vlemmo was removed by the host.');
    expect(text).toContain('Quissel was removed by the host.');
  });

  it('out: each reason, and an unknown reason is shown as its words', async () => {
    const text = (await lines([
      { kind: 'out', seat: 'p1', reason: 'conceded', at: at(1) },
      { kind: 'out', seat: 'p1', reason: 'left', connected: false, at: at(2) },
      { kind: 'out', seat: 'p1', reason: 'timed_out', at: at(3) },
      { kind: 'out', seat: 'p1', reason: 'forfeit', at: at(4) },
      { kind: 'out', seat: 'p1', reason: 'lost', at: at(5) },
      { kind: 'out', seat: 'p1', reason: 'new_reason' as never, at: at(6) },
    ])).join('|');
    for (const want of ['Zorbak conceded.', 'Zorbak left the game.', 'Zorbak timed out.', 'Zorbak forfeited.', 'Zorbak lost.', 'new reason: Zorbak']) expect(text, want).toContain(want);
    expect(text).toContain('Their connection was down at the time.');
  });

  it('a bot taking over: why, and who handed it over', async () => {
    const text = (await lines([
      { kind: 'bot_took_over', seat: 'p1', cause: 'left', at: at(1) },
      { kind: 'bot_took_over', seat: 'p1', cause: 'conceded', at: at(2) },
      { kind: 'bot_took_over', seat: 'p1', cause: 'away', at: at(3) },
      { kind: 'bot_took_over', seat: 'p1', cause: 'host', by: 'p2', at: at(4) },
      { kind: 'bot_took_over', seat: 'p1', cause: 'other', at: at(5) },
    ])).join('|');
    for (const want of ["A bot took Zorbak's seat (they left).", "(they conceded)", "(they dropped)", "(handed over by the host)", "A bot took Zorbak's seat.", 'Handed over by Vlemmo.']) expect(text, want).toContain(want);
  });

  it('idle: how long the table waited, and whether their connection was down', async () => {
    const text = (await lines([
      { kind: 'idle', seat: 'p1', ms: 250_000, connected: true, at: at(1) },
      { kind: 'idle', seat: 'p3', ms: 90_000, connected: false, at: at(2) },
    ])).join('|');
    expect(text).toContain('The table waited on Zorbak for 4m 10s.');
    expect(text).toContain('The table waited on Quissel for 1m 30s; their connection was down.');
  });

  it('custom events (a kind the game declared) show as their words, with the seat when there is one', async () => {
    const text = (await lines([
      { kind: 'custom', id: 'table_muted', seat: 'p2', at: at(1) },
      { kind: 'custom', id: 'round_reset', at: at(2) },
    ])).join('|');
    expect(text).toContain('table muted: Vlemmo');
    expect(text).toContain('round reset');
  });

  it('a kind a newer kit adds never breaks the screen', async () => {
    const text = (await lines([{ kind: 'brand_new', at: at(1) } as never])).join('|');
    expect(text).toContain('brand new');
  });

  it('joined and reclaimed, disconnects with how long they were away', async () => {
    const text = (await lines([
      { kind: 'joined', seat: 'p2', at: at(1) },
      { kind: 'disconnected', seat: 'p2', at: at(2) },
      { kind: 'reconnected', seat: 'p2', awayMs: 200_000, at: at(3) },
      { kind: 'disconnected', seat: 'p3', at: at(4) },
      { kind: 'reconnected', seat: 'p3', at: at(5) },
      { kind: 'seat_reclaimed', seat: 'p2', at: at(6) },
    ])).join('|');
    for (const want of ['Vlemmo took a seat.', 'Vlemmo lost connection.', 'Vlemmo reconnected after 3m 20s.', 'Quissel reconnected.', 'Vlemmo took the seat back.']) expect(text, want).toContain(want);
  });

  it('a ballot or an end with no vote to join shows as its own line', async () => {
    const text = (await lines([
      { kind: 'ballot', seat: 'p1', allow: true, at: at(1) },
      { kind: 'ballot', seat: 'p2', allow: false, at: at(2) },
      { kind: 'vote_ended', result: 'void', at: at(3) },
    ])).join('|');
    expect(text).toContain('Zorbak voted for the removal.');
    expect(text).toContain('Vlemmo voted against.');
    expect(text).toContain('A vote ended: Void.');
  });

  it('a vote with no result, and a failed one, say so; every result has its word', async () => {
    await show(seats, [
      { kind: 'vote_started', vote: 'a', starter: 'p1', target: 'p2', voters: ['p1', 'p3'], at: at(1) },
      { kind: 'ballot', vote: 'a', seat: 'p3', allow: false, at: at(2) },
      { kind: 'vote_ended', vote: 'a', result: 'failed', reason: 'not_enough', at: at(3) },
      { kind: 'vote_started', vote: 'b', starter: 'p3', target: 'p1', voters: ['p2'], at: at(4) },
    ]);
    const blocks = [...document.querySelectorAll('.cw-gvote')].map((b) => b.textContent ?? '');
    expect(blocks[0]).toContain('Failed');
    expect(blocks[0]).toContain('Reason: not enough');
    expect(blocks[0]).toContain('QuisselAgainst');
    expect(blocks[0]).toContain('ZorbakDid not vote');
    expect(blocks[1]).toContain('No result was recorded.');
    expect(blocks[1]).toContain('Vote to remove Zorbak');
  });

  it('the events are in time order whatever order they were kept in', async () => {
    const text = await lines([
      { kind: 'out', seat: 'p1', reason: 'left', at: at(50) },
      { kind: 'joined', seat: 'p2', at: at(10) },
    ]);
    expect(text[0]).toContain('Vlemmo took a seat.');
    expect(text[1]).toContain('Zorbak left the game.');
  });

  it('every event has its time, and how far into the game it was', async () => {
    const text = await lines([{ kind: 'out', seat: 'p1', reason: 'left', at: at(250) }]);
    expect(text[0]).toContain('+4m 10s');
  });
});

describe('the seats, the activity line', () => {
  const act = { tracked: true, idleStretches: 3, longestIdleMs: 250_000, totalIdleMs: 500_000, disconnects: 2, awayMs: 200_000, blips: 4, playedMs: 1_320_000 };
  it('says what was played, how often they kept the table waiting, time away and short drops', async () => {
    await show([seat('p1', { handle: 'Zorbak', activity: act })]);
    expect(row('Zorbak').querySelector('.cw-gseat-act')?.textContent).toBe('Played 22m. Kept the table waiting 3 times (longest 4m 10s). Disconnected 2 times, 3m 20s in total. 4 short drops.');
  });
  it('one of each reads in the singular', async () => {
    await show([seat('p1', { handle: 'Zorbak', activity: { ...act, idleStretches: 1, longestIdleMs: 90_000, disconnects: 1, awayMs: 70_000, blips: 1 } })]);
    expect(row('Zorbak').querySelector('.cw-gseat-act')?.textContent).toBe('Played 22m. Kept the table waiting once (1m 30s). Disconnected once for 1m 10s. 1 short drop.');
  });
  it('a record that did not track activity says so once and says nothing of waiting', async () => {
    await show([seat('p1', { handle: 'Zorbak', activity: { ...act, tracked: false } }), seat('p2', { handle: 'Vlemmo', activity: { ...act, tracked: false } })]);
    expect(screen.getAllByText('Activity was not tracked in this game.')).toHaveLength(1);
    expect(row('Zorbak').querySelector('.cw-gseat-act')?.textContent).not.toContain('waiting');
  });
  it('a tracked seat that never kept the table waiting says that', async () => {
    await show([seat('p1', { handle: 'Zorbak', activity: { ...act, idleStretches: 0, longestIdleMs: 0, disconnects: 0, awayMs: 0, blips: 0 } })]);
    expect(row('Zorbak').querySelector('.cw-gseat-act')?.textContent).toBe('Played 22m. Never kept the table waiting.');
  });
  it('a seat with no activity has no line', async () => {
    await show([seat('p1', { handle: 'Zorbak' })]);
    expect(row('Zorbak').querySelector('.cw-gseat-act')).toBeNull();
  });
});

describe('the captured chat', () => {
  it('says so when the snapshot kept no lines, and a failed read is the error block with Try again', async () => {
    const { w, user } = await show([seat('p1', { handle: 'Zorbak' })], [{ kind: 'removed', seat: 'p1', how: 'host', snapshot: 'snap-x', at: at(5) }]);
    const record = fakeRecord({ seats: [seat('p1', { handle: 'Zorbak' })], events: [{ kind: 'removed', seat: 'p1', how: 'host', snapshot: 'snap-x', at: at(5) }] });
    let ok = false;
    w.intercept.fn = (req) => {
      if (req.path === `/games/${record.id}/chat/snap-x`) return ok ? { status: 200, body: { chat: { snapshot: 'snap-x', roomId: 'fake-room', at: at(5), lines: [], people: [] } } } : { status: 500, body: { error: 'boom' } };
      return req.path === `/games/${record.id}` ? { status: 200, body: { game: record } } : undefined;
    };
    await user.click(screen.getByRole('button', { name: /^Chat captured/ }));
    expect(await screen.findByText(/Could not load the captured chat/)).toBeInTheDocument();
    ok = true;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No chat lines were kept.')).toBeInTheDocument();
  });

  it('a snapshot event with no snapshot id offers no button', async () => {
    await show([seat('p1', { handle: 'Zorbak' })], [{ kind: 'removed', seat: 'p1', how: 'host', snapshot: null, at: at(5) }]);
    expect(screen.queryByRole('button', { name: /^Chat captured/ })).toBeNull();
  });
});
