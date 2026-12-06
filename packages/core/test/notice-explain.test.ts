import { describe, expect, it } from 'vitest';
import { MemoryStore } from '@chatwarden/store-memory';
import { NOTICE_WORDS, noticeView } from '../src/noticeCopy.js';
import type { NoticeWords } from '../src/noticeCopy.js';
import { NOTICE_EXPLANATIONS, defaultExplanation, isExplanationId } from '../src/explanations.js';
import { DEFAULT_REPORT_REASONS, LEGACY_REASON_ALIASES, canonicalReasonId } from '../src/reporting.js';
import { planNotices } from '../src/noticeCopy.js';
import type { PlanContext } from '../src/noticeCopy.js';
import { appealsKit, HOUR } from './appealsWorld.js';
import type { DecisionInput } from '../src/decide.js';
import type { PlayerNotice } from '../src/notices.js';
import { world } from './reportingWorld.js';

// What happened, and what to do next (0.4.0, Moxgate mod feedback: "if I change it to a warning it just says the player sees what rule they broke and im not sure how
// clear that always is"). A sanction notice carries an explanation id; the notice words turn it into a plain "what happened" line and a "next time" line, so the rule's
// title is no longer the player's whole explanation. The default comes from the report's reason for the person reported, and a moderator can change it.

const view = (n: PlayerNotice, words: NoticeWords = NOTICE_WORDS) => noticeView(n, { words, locale: 'en', now: () => 0 });

const notice = (over: Partial<PlayerNotice> = {}): PlayerNotice => ({
  id: 'n1',
  kind: 'warning',
  rule: 6,
  ruleLabel: 'Community Rule 6: No stalling, throwing or abandoning games',
  until: null,
  refCode: 'M-AAAAA',
  excerpt: [],
  createdAt: 0,
  mustAcknowledge: true,
  ...over,
});

describe('the explanations', () => {
  it('cover every built-in reason that names conduct, plus a false report', () => {
    expect([...NOTICE_EXPLANATIONS]).toEqual([
      'harassment',
      'hate',
      'sexual',
      'threat',
      'spam',
      'personal_info',
      'name',
      'impersonation',
      'cheating',
      'griefing',
      'afk',
      'false_report',
    ]);
    for (const r of DEFAULT_REPORT_REASONS) {
      if (r.id === 'other' || r.id === 'welfare') expect(isExplanationId(r.id)).toBe(false);
      else expect(isExplanationId(r.id)).toBe(true);
    }
  });

  it('each has a "what happened" and a "next time" line in English, one sentence each, never naming the rule number', () => {
    for (const id of NOTICE_EXPLANATIONS) {
      const what = NOTICE_WORDS[`player.notice.what.${id}` as keyof NoticeWords];
      const next = NOTICE_WORDS[`player.notice.next.${id}` as keyof NoticeWords];
      for (const line of [what, next]) {
        expect(typeof line).toBe('string');
        expect(line.length).toBeGreaterThan(10);
        expect(line.length).toBeLessThanOrEqual(140);
        expect(line).toMatch(/\.$/);
        expect(line).not.toMatch(/rule \d|CR \d/i);
      }
    }
  });

  it('the AFK line does not accuse the player of doing it on purpose', () => {
    expect(NOTICE_WORDS['player.notice.what.afk']).not.toMatch(/on purpose|deliberate|intentional/i);
    expect(NOTICE_WORDS['player.notice.what.afk']).toMatch(/left|stopped/i);
  });

  it('isExplanationId refuses anything else', () => {
    for (const v of ['', 'other', 'welfare', 'AFK', 'afk ', 'zorbak', null, undefined, 6, {}]) expect(isExplanationId(v)).toBe(false);
  });
});

describe('defaultExplanation', () => {
  const reasons = DEFAULT_REPORT_REASONS;
  it('the person reported gets the explanation of the report reason', () => {
    expect(defaultExplanation(reasons, { reasonId: 'afk', isTarget: true, rule: 6 })).toBe('afk');
    expect(defaultExplanation(reasons, { reasonId: 'harassment', isTarget: true, rule: 2 })).toBe('harassment');
    expect(defaultExplanation(reasons, { reasonId: 'name', isTarget: true, rule: 7 })).toBe('name');
  });

  it('an old alias reads as its reason (disruption is griefing)', () => {
    expect(defaultExplanation(reasons, { reasonId: 'disruption', isTarget: true, rule: 6 })).toBe('griefing');
  });

  it('a reason with no explanation, a custom reason and no reason give none', () => {
    expect(defaultExplanation(reasons, { reasonId: 'other', isTarget: true, rule: 2 })).toBeNull();
    expect(defaultExplanation(reasons, { reasonId: 'zorbak', isTarget: true, rule: 2 })).toBeNull();
    expect(defaultExplanation(reasons, { reasonId: null, isTarget: true, rule: 6 })).toBeNull();
  });

  it('anyone else acted on gets the false-report line under CR 8, else none (the report reason is about someone else)', () => {
    expect(defaultExplanation(reasons, { reasonId: 'afk', isTarget: false, rule: 8 })).toBe('false_report');
    expect(defaultExplanation(reasons, { reasonId: 'afk', isTarget: false, rule: 2 })).toBeNull();
    expect(defaultExplanation(reasons, { reasonId: 'harassment', isTarget: false, rule: 'uncovered' })).toBeNull();
  });

  it('the target under CR 8 still gets the reason line (CR 8 is only the reporter default)', () => {
    expect(defaultExplanation(reasons, { reasonId: 'spam', isTarget: true, rule: 8 })).toBe('spam');
  });
});

describe('noticeView: the explanation lines', () => {
  it('a warning with an explanation reads what happened and what to do next', () => {
    const v = view(notice({ explain: 'afk' }));
    expect(v.what).toBe(NOTICE_WORDS['player.notice.what.afk']);
    expect(v.next).toBe(NOTICE_WORDS['player.notice.next.afk']);
    expect(v.whatLabel).toBe('What happened');
    expect(v.nextLabel).toBe('Next time');
  });

  it('a notice without one reads as before: no lines', () => {
    const v = view(notice());
    expect(v.what).toBeNull();
    expect(v.next).toBeNull();
  });

  it('every sanction kind shows it; a report outcome, a rename and an appeal outcome never do', () => {
    for (const kind of ['warning', 'chat', 'area', 'ban'] as const) expect(view(notice({ kind, explain: 'spam' })).what).not.toBeNull();
    for (const kind of ['report_outcome', 'rename_required', 'appeal_upheld', 'appeal_reduced', 'appeal_revoked'] as const) {
      expect(view(notice({ kind, explain: 'spam' })).what).toBeNull();
    }
  });

  it('an unknown explanation id shows nothing (a newer server, or a stored value this version does not know)', () => {
    expect(view(notice({ explain: 'zorbak' })).what).toBeNull();
  });

  it("an adopter's words win: a game can say what fits it", () => {
    const words = { ...NOTICE_WORDS, 'player.notice.next.afk': 'Hand your seat to the AI before you go.' };
    expect(view(notice({ explain: 'afk' }), words).next).toBe('Hand your seat to the AI before you go.');
  });

  it('a catalog that predates explanations shows no lines, never English mixed into its language', () => {
    const old = Object.fromEntries(Object.entries(NOTICE_WORDS).filter(([k]) => !k.startsWith('player.notice.what') && !k.startsWith('player.notice.next'))) as unknown as NoticeWords;
    const v = view(notice({ explain: 'afk' }), old);
    expect(v.what).toBeNull();
    expect(v.next).toBeNull();
  });

  it('an empty "next" line hides only that line', () => {
    const words = { ...NOTICE_WORDS, 'player.notice.next.afk': '' };
    const v = view(notice({ explain: 'afk' }), words);
    expect(v.what).not.toBeNull();
    expect(v.next).toBeNull();
  });
});

/** A table with a few lines from the target, a report under `reason`, and a decision helper. */
async function filed(reason: string | undefined) {
  const w = await world({}, new MemoryStore());
  const t = w.table({ target: 'key-target-ex', reporter: 'key-reporter-ex' });
  for (const text of ['Hello', 'good game']) {
    w.cw.chat.accept(t.room, 'p2', text);
    w.clock.t += 1000;
  }
  const res = await w.submit(t.room, reason === undefined ? {} : { reason });
  if (!res.ok) throw new Error(`refused ${res.refused}`);
  const decide = (actions: DecisionInput['actions'], verdict: DecisionInput['verdict'] = 'upheld', extra: Partial<DecisionInput> = {}) =>
    w.cw.decide({ reportId: res.reportId, verdict, actor: 'mod_ann', reason: 'private reason', actions, ...extra } as DecisionInput);
  return { w, decide, target: t.target, reporter: t.reporter, targetWho: { clientKey: 'key-target-ex' }, reporterWho: { clientKey: 'key-reporter-ex' } };
}

describe('a decision writes the explanation on the notice', () => {
  it('the Moxgate case: an AFK report decided with a warning tells the player what happened', async () => {
    const f = await filed('afk');
    expect((await f.decide([{ subject: f.target, kind: 'warning', durationMs: null, rule: 6 }])).ok).toBe(true);
    const [n] = f.w.cw.notices.pending(f.targetWho);
    expect(n?.explain).toBe('afk');
    expect(view(n as PlayerNotice).what).toMatch(/stopped taking your turns/);
    // "My record" carries it too.
    expect(f.w.cw.notices.record(f.targetWho)[0]?.explain).toBe('afk');
  });

  it('a moderator can choose another explanation', async () => {
    const f = await filed('afk');
    expect((await f.decide([{ subject: f.target, kind: 'warning', durationMs: null, rule: 6, explain: 'griefing' }])).ok).toBe(true);
    expect(f.w.cw.notices.pending(f.targetWho)[0]?.explain).toBe('griefing');
  });

  it('null says none on purpose: the notice carries no explanation', async () => {
    const f = await filed('afk');
    expect((await f.decide([{ subject: f.target, kind: 'chat', durationMs: 3_600_000, rule: 6, explain: null }])).ok).toBe(true);
    const n = f.w.cw.notices.pending(f.targetWho)[0];
    expect(n?.kind).toBe('chat');
    expect(Object.hasOwn(n as object, 'explain')).toBe(false);
  });

  it('an explanation that is not one of the kit ids is refused, and nothing is written', async () => {
    const f = await filed('afk');
    for (const explain of ['zorbak', '', 6, {}]) {
      const out = await f.decide([{ subject: f.target, kind: 'warning', durationMs: null, rule: 6, explain } as never]);
      expect(out).toEqual({ ok: false, error: 'invalid' });
    }
    expect(f.w.cw.notices.pending(f.targetWho)).toEqual([]);
  });

  it('a reporter acted on in bad faith gets the false-report line, not the reason of the report they filed', async () => {
    const f = await filed('harassment');
    const out = await f.decide([{ subject: f.reporter, kind: 'warning', durationMs: null, rule: 8 }], 'bad_faith', { evidence: 'made up' });
    expect(out.ok).toBe(true);
    expect(f.w.cw.notices.pending(f.reporterWho)[0]?.explain).toBe('false_report');
  });

  it('a note sends nothing, so it carries nothing', async () => {
    const f = await filed('afk');
    expect((await f.decide([{ subject: f.target, kind: 'note', durationMs: null, rule: 6 }], 'noted')).ok).toBe(true);
    expect(f.w.cw.notices.pending(f.targetWho)).toEqual([]);
  });

  it('the explanation is not part of the decision key: the same decision sent again with another explanation is a replay', async () => {
    const f = await filed('afk');
    const first = await f.decide([{ subject: f.target, kind: 'warning', durationMs: null, rule: 6 }]);
    const again = await f.decide([{ subject: f.target, kind: 'warning', durationMs: null, rule: 6, explain: 'griefing' }]);
    expect(first.ok).toBe(true);
    expect(again).toMatchObject({ ok: true, replay: true });
    expect(f.w.cw.notices.pending(f.targetWho).map((n) => n.explain)).toEqual(['afk']);
  });
});

describe('the alias table agrees with reporting', () => {
  it('every old reason id reads as the explanation of the reason it stands for', () => {
    for (const old of Object.keys(LEGACY_REASON_ALIASES)) {
      const id = canonicalReasonId(DEFAULT_REPORT_REASONS, old);
      expect(defaultExplanation(DEFAULT_REPORT_REASONS, { reasonId: old, isTarget: true, rule: 6 })).toBe(isExplanationId(id) ? id : null);
    }
  });

  it('a reasons list that defines an old id itself keeps it (and it has no explanation of its own)', () => {
    expect(defaultExplanation([{ id: 'disruption' }], { reasonId: 'disruption', isTarget: true, rule: 6 })).toBeNull();
  });
});

describe('an appeal that lightens a sanction keeps the explanation', () => {
  it('the replacement notice says the same thing happened; the appeal outcome message carries none', async () => {
    const k = await appealsKit();
    const f = await k.file({ reason: 'afk' }, { target: 'key-afk-explain' });
    const res = await k.cw.decide({
      reportId: f.id,
      verdict: 'upheld',
      actor: 'mod_ann',
      reason: 'private reason',
      actions: [{ subject: f.target, kind: 'chat', durationMs: 6 * HOUR, rule: 6, lineIds: [] }],
    } as DecisionInput);
    if (!res.ok) throw new Error('refused');
    const who = { clientKey: 'key-afk-explain' };
    const noticeId = res.groups[0]?.noticeId as string;
    expect(k.store.loadNotice(noticeId)?.explain).toBe('afk');
    const filedAppeal = k.cw.appeals.file(who, { noticeId, statement: 'I lost connection.' });
    if (!filedAppeal.ok) throw new Error('appeal refused');
    const out = await k.cw.appeals.decide({ appealId: filedAppeal.appeal.id, outcome: 'reduce', actor: 'senior_bea', reason: 'lighter fits', to: { kind: 'warning', durationMs: null } });
    expect(out).toMatchObject({ ok: true, status: 'reduced' });
    const pending = k.cw.notices.pending(who);
    expect(pending.find((n) => n.kind === 'warning')?.explain).toBe('afk');
    expect(Object.hasOwn(pending.find((n) => n.kind === 'appeal_reduced') as object, 'explain')).toBe(false);
  });
});

describe('the plan (the hub preview) carries the explanation it is given', () => {
  const ctx: PlanContext = { now: () => 0, ruleLabel: (r) => `Community Rule ${String(r)}`, reporterFeedback: false, appeals: false, refCode: 'M-?????' };
  const op = (explain: string | null | undefined) => ({
    op: 'decide' as const,
    verdict: 'upheld' as const,
    target: 'player',
    reporter: 'reporter',
    rename: null,
    actions: [{ person: 'player', kind: 'warning' as const, durationMs: null, rule: 6, lines: [], ...(explain === undefined ? {} : { explain }) }],
  });

  it('an action with an explanation plans a notice with it, and the view reads the lines', () => {
    const plan = planNotices(op('afk'), ctx);
    const n = plan.notices[0]?.notice as PlayerNotice;
    expect(n.explain).toBe('afk');
    expect(view(n).what).toBe(NOTICE_WORDS['player.notice.what.afk']);
  });

  it('none, null or an unknown id plans a notice without one (the server refuses an unknown id; the preview never shows it)', () => {
    for (const e of [undefined, null, 'zorbak']) {
      const n = planNotices(op(e), ctx).notices[0]?.notice as PlayerNotice;
      expect(n.kind).toBe('warning');
      expect(Object.hasOwn(n, 'explain')).toBe(false);
    }
  });
});
