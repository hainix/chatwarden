import { describe, expect, it } from 'vitest';
import { world } from './world.js';

// The explanation on the staff decision route (0.4.0): an action may carry `explain` (an id of NOTICE_EXPLANATIONS, or null for none); without it the server picks the
// default from the report's reason. The player route gives it back on the notice. A value that is not an id is 400. A direct sanction's notice carries no explanation, so it ignores one.

let seq = 0;
async function decide(action: Record<string, unknown>) {
  const w = await world();
  const room = `ex-decide-${++seq}`;
  w.cw.rooms.seat(room, 'p1', { clientKey: `ex-r-${seq}` }, 'Rep');
  w.cw.rooms.seat(room, 'p2', { clientKey: `ex-t-${seq}` }, 'Tgt');
  w.cw.chat.accept(room, 'p2', 'Hello');
  w.clock.t += 1000;
  const res = await w.cw.reports.submit({ roomId: room, reporterSeat: 'p1', targetSeat: 'p2', reason: 'afk' });
  if (!res.ok) throw new Error('refused');
  const report = w.cw.reports.get(res.reportId);
  if (report === null) throw new Error('missing');
  const out = await w.call('POST', `/reports/${res.reportId}/decide`, {
    role: 'moderator',
    body: { verdict: 'upheld', reason: 'left the table', actions: [{ subject: report.targetPerson, kind: 'warning', durationMs: null, rule: 6, ...action }] },
  });
  return { out, w, who: { clientKey: `ex-t-${seq}` } };
}

describe('POST /reports/:id/decide takes an explanation', () => {
  it('none given: the default from the reason (afk)', async () => {
    const { out, w, who } = await decide({});
    expect(out.status).toBe(200);
    expect(w.cw.notices.pending(who)[0]?.explain).toBe('afk');
  });

  it('one given: that one', async () => {
    const { out, w, who } = await decide({ explain: 'griefing' });
    expect(out.status).toBe(200);
    expect(w.cw.notices.pending(who)[0]?.explain).toBe('griefing');
  });

  it('null: none', async () => {
    const { out, w, who } = await decide({ explain: null });
    expect(out.status).toBe(200);
    expect(Object.hasOwn(w.cw.notices.pending(who)[0] as object, 'explain')).toBe(false);
  });

  it.each(['zorbak', '', 4, {}, ['afk']])('a bad explanation %j is 400 and nothing is written', async (bad) => {
    const { out, w, who } = await decide({ explain: bad });
    expect(out.status).toBe(400);
    expect(w.cw.notices.pending(who)).toEqual([]);
  });
});
