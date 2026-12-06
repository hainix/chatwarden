// The words and the view of a player notice: the one place that turns a `PlayerNotice` into text. The subpath `@chatwarden/core/notice-copy`.
//
// Player-react draws a notice with it, and the hub's "what the player sees" panel draws the same output, so the two cannot word a notice
// differently. Pure: no React, no Node built-in module, no clock of its own (the time is passed in), nothing read from a store.
//
// The keys are player-react's (`player.notice.title.warning`, ...), so a studio's translation of those keys keeps working: spread
// `NOTICE_WORDS` (or `englishWords()`) under yours and a key you leave out falls back to English.

import type { EvidenceKind } from './evidenceKind.js';
import type { PlayerNotice } from './notices.js';
import type { RuleRef } from './rules.js';
import type { NoticeKind } from './types.js';

const WORDS = {
  'player.notice.title.warning': 'You have a warning',
  'player.notice.title.chat': 'Your chat is turned off',
  'player.notice.title.area': 'You cannot join public rooms',
  'player.notice.title.ban': 'You are banned',
  'player.notice.title.report_outcome': 'Thanks for your report',
  'player.notice.title.rename_required': 'Please choose a new name',
  'player.notice.title.appeal_upheld': 'We looked again and kept the decision',
  'player.notice.title.appeal_reduced': 'We looked again and changed the decision',
  'player.notice.title.appeal_revoked': 'We looked again and removed the decision',
  'player.notice.title.fallback': 'A message from the moderators',
  'player.notice.body.warning': 'A moderator gave you a warning for breaking a community rule. You can keep playing.',
  'player.notice.body.warning.chat': 'A moderator gave you a warning for something you wrote. You can keep playing.',
  'player.notice.body.warning.play': 'A moderator gave you a warning for how you played. You can keep playing.',
  'player.notice.body.warning.name': 'A moderator gave you a warning about your name. You can keep playing.',
  'player.notice.body.chat': 'A moderator turned off your chat. You can still play.',
  'player.notice.body.area': 'A moderator stopped you joining public rooms and matchmaking. You can still play in private rooms.',
  'player.notice.body.ban': 'A moderator banned you from playing.',
  'player.notice.body.report_outcome': 'A moderator looked at your report and took action. We do not share what was done.',
  'player.notice.body.rename_required': 'A moderator asked you to change your name because it breaks the community rules. Choose a new name to keep playing.',
  'player.notice.body.appeal_upheld': 'A moderator read your appeal. The original decision stands.',
  'player.notice.body.appeal_reduced': 'A moderator read your appeal and made the decision lighter. The new decision is on your record.',
  'player.notice.body.appeal_revoked': 'A moderator read your appeal and took the decision off your record.',
  'player.notice.body.fallback': 'There is a new message about your account.',
  'player.notice.rule': 'Rule',
  'player.notice.given': 'Given',
  'player.notice.until': 'Until',
  'player.notice.ended': 'Ended',
  'player.notice.noEnd': 'No end date',
  'player.notice.onRecordUntil': 'On your record until',
  'player.notice.untilLeft': '{when} ({left})',
  'player.notice.ref': 'Reference',
  'player.notice.refHint': 'Quote this code if you contact us.',
  'player.notice.lines': 'What led to this',
  'player.notice.lines.chat': 'Your messages that led to this',
  'player.notice.whatLabel': 'What happened',
  'player.notice.nextLabel': 'Next time',
  'player.notice.what.harassment': 'Something you wrote insulted or picked on another player.',
  'player.notice.next.harassment': 'Talk about the game, not the person. If someone gets to you, mute or report them.',
  'player.notice.what.hate': 'Something you wrote attacked people for who they are.',
  'player.notice.next.hate': 'Slurs and hate are never allowed here, even as a joke.',
  'player.notice.what.sexual': 'Something you wrote was sexual.',
  'player.notice.next.sexual': 'Keep chat free of sexual messages, names and comments.',
  'player.notice.what.threat': 'Something you wrote threatened another player.',
  'player.notice.next.threat': 'Never threaten anyone, even as a joke. If you are upset, step away or report the problem.',
  'player.notice.what.spam': 'You repeated messages, flooded chat or advertised.',
  'player.notice.next.spam': 'Send each message once and keep chat about the game.',
  'player.notice.what.personal_info': "You shared someone's private details.",
  'player.notice.next.personal_info': "Never post anyone's private details, like a real name, address or contact.",
  'player.notice.what.name': 'Your name breaks the community rules.',
  'player.notice.next.name': 'Pick a name that is fine for anyone to see.',
  'player.notice.what.impersonation': 'You pretended to be a moderator, the game or another player.',
  'player.notice.next.impersonation': 'Use your own name and speak only for yourself.',
  'player.notice.what.cheating': 'You cheated, or used a bug to get an edge.',
  'player.notice.next.cheating': 'If you find a bug, report it instead of using it.',
  'player.notice.what.griefing': 'You threw a game, or played to spoil it for the others.',
  'player.notice.next.griefing': 'Play each game to win, or concede if you want out.',
  'player.notice.what.afk': 'You left a game, or stopped taking your turns, while others were still playing.',
  'player.notice.next.afk': 'If you need to go, concede first so the others can keep playing.',
  'player.notice.what.false_report': 'You reported someone who had not broken a rule.',
  'player.notice.next.false_report': 'Report only real problems. A person reads every report.',
  'player.notice.todo.warning': 'Press Acknowledge to confirm you saw this.',
  'player.notice.acknowledge': 'Acknowledge',
  'player.notice.gotIt': 'Got it',
  'player.notice.appeal': 'Think this is a mistake?',
  'player.restricted.moderator.until': 'A moderator turned off your chat until {when} ({left}).',
  'player.restricted.moderator.noEnd': 'A moderator turned off your chat. It does not end on its own.',
  'player.restricted.filter.until': 'Your chat is off until {when} ({left}). The automatic filter caught a message.',
  'player.restricted.filter.noEnd': 'Your chat is off. It does not end on its own. The automatic filter caught a message.',
  'player.restricted.ended': 'Your chat is back on. The restriction ended {when}.',
};

/** A key of {@link NOTICE_WORDS}. */
export type NoticeWordKey = keyof typeof WORDS;

/** The words a notice is drawn with: every key of {@link NOTICE_WORDS}, each a template (`{when}` and `{left}` mark values to fill in). */
export type NoticeWords = Readonly<Record<NoticeWordKey, string>>;

/**
 * The English words of every notice kind (title and body), the labels of its facts, its hints, its buttons and the lines of a chat that is
 * turned off. Deep-frozen; {@link englishWords} is a copy to spread.
 */
export const NOTICE_WORDS: NoticeWords = Object.freeze({ ...WORDS });

/** A fresh copy of {@link NOTICE_WORDS}, for a catalog to spread: `{ ...englishWords(), ...mine }`. */
export function englishWords(): Record<NoticeWordKey, string> {
  return { ...WORDS };
}

/** How many days a warning stays on a record (the same as core's notice record window). */
export const WARNING_DAYS = 90;

const DAY = 24 * 60 * 60 * 1000;
const MIN = 60_000;
const HOUR = 60 * MIN;

const TITLES: Readonly<Record<NoticeKind, NoticeWordKey>> = {
  warning: 'player.notice.title.warning',
  chat: 'player.notice.title.chat',
  area: 'player.notice.title.area',
  ban: 'player.notice.title.ban',
  report_outcome: 'player.notice.title.report_outcome',
  rename_required: 'player.notice.title.rename_required',
  appeal_upheld: 'player.notice.title.appeal_upheld',
  appeal_reduced: 'player.notice.title.appeal_reduced',
  appeal_revoked: 'player.notice.title.appeal_revoked',
};
const BODIES: Readonly<Record<NoticeKind, NoticeWordKey>> = {
  warning: 'player.notice.body.warning',
  chat: 'player.notice.body.chat',
  area: 'player.notice.body.area',
  ban: 'player.notice.body.ban',
  report_outcome: 'player.notice.body.report_outcome',
  rename_required: 'player.notice.body.rename_required',
  appeal_upheld: 'player.notice.body.appeal_upheld',
  appeal_reduced: 'player.notice.body.appeal_reduced',
  appeal_revoked: 'player.notice.body.appeal_revoked',
};

/** The key of a notice kind's title; the fallback title for a kind this version does not know. */
export const titleKey = (kind: NoticeKind | string): NoticeWordKey => (Object.hasOwn(TITLES, kind) ? (TITLES[kind as NoticeKind] as NoticeWordKey) : 'player.notice.title.fallback');

/**
 * The key of a notice kind's body; the fallback body for a kind this version does not know. With the notice's evidence kind it is the variant written for it
 * (`player.notice.body.warning.chat`, `.play`, `.name`) when there is one; a kind with no variant, and a notice with no evidence kind, read the neutral body.
 */
export const bodyKey = (kind: NoticeKind | string, evidence?: EvidenceKind | null): NoticeWordKey => {
  if (!Object.hasOwn(BODIES, kind)) return 'player.notice.body.fallback';
  const base = BODIES[kind as NoticeKind] as NoticeWordKey;
  if (evidence === undefined || evidence === null) return base;
  const variant = `${base}.${evidence}`;
  return Object.hasOwn(WORDS, variant) ? (variant as NoticeWordKey) : base;
};

/** A sanction a player can contest (a thank-you for a report, a required rename and the outcome of an appeal are not one). */
export const isSanction = (kind: string): boolean => kind === 'warning' || kind === 'chat' || kind === 'area' || kind === 'ban';

function safeLocale(locale: string): string {
  try {
    return Intl.getCanonicalLocales(locale)[0] ?? 'en';
  } catch {
    return 'en';
  }
}

/** Some runtimes put a narrow no-break space before "PM". A plain space reads the same and survives a copy. */
const plain = (text: string): string => text.replace(/[\u202f\u00a0]/g, ' ');

/**
 * A UTC day from the kit (`2027-01-15`) as the locale writes a date (`Jan 15, 2027`), in UTC whatever the viewer's zone: the kit
 * names the day in UTC, so a notice never shows a different day than the moderator's tools. A value that is not a day comes back
 * as it was; it is never shown as "Invalid Date".
 */
export function dayText(day: string, locale: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (m === null) return day;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return day;
  return new Intl.DateTimeFormat(safeLocale(locale), { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

/** A date and time: `Jan 15, 2027, 8:30 PM`. Pass a time zone for a fixed one; the default is the viewer's. An unknown zone is ignored. */
export function untilText(at: number, locale: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return plain(new Intl.DateTimeFormat(safeLocale(locale), { ...options, ...(timeZone === undefined ? {} : { timeZone }) }).format(at));
  } catch {
    return plain(new Intl.DateTimeFormat(safeLocale(locale), options).format(at));
  }
}

/**
 * How long is left until `at`, as the locale says it ("in 3 hours"): minutes under an hour (a part of a minute counts as a whole
 * one, so a live restriction never reads "in 0 minutes"), hours under two days, then days. Null when `at` is now or has passed.
 */
export function timeLeft(at: number, now: number, locale: string): string | null {
  const left = at - now;
  if (!(left > 0)) return null;
  const rtf = new Intl.RelativeTimeFormat(safeLocale(locale), { numeric: 'always' });
  if (left < HOUR) return rtf.format(Math.max(1, Math.ceil(left / MIN)), 'minute');
  if (left < 2 * DAY) return rtf.format(Math.round(left / HOUR), 'hour');
  return rtf.format(Math.round(left / DAY), 'day');
}

/** What {@link noticeView} needs besides the notice. */
export interface NoticeViewContext {
  /** The words, as player-react's catalog holds them (a key it lacks reads in English). */
  words: NoticeWords;
  locale: string;
  /** A fixed time zone for the times; default the viewer's. */
  timeZone?: string;
  /** The time now, for "in 3 hours" and for telling a live restriction from one that ended. */
  now: () => number;
  /** "My record": adds the day the notice was given. */
  record?: boolean;
}

/** One row of a notice's facts: `id` is stable, `term` and `value` are words. */
export interface NoticeFact {
  id: 'rule' | 'given' | 'onRecordUntil' | 'until' | 'ended' | 'ref';
  term: string;
  value: string;
}

/** A notice as a player reads it: plain text, ready to draw. */
export interface NoticeView {
  kind: string;
  title: string;
  body: string;
  facts: NoticeFact[];
  /** "Quote this code if you contact us.", or null when the notice has no reference code. */
  refHint: string | null;
  /** "What led to this" ("Your messages that led to this" for a chat notice), or null when the notice has no lines. */
  linesLabel: string | null;
  lines: Array<{ day: string; text: string }>;
  /** True for a warning, and for anything the kit says must be acknowledged. */
  mustAcknowledge: boolean;
  /** "Press Acknowledge to confirm you saw this.", or null when the notice needs no acknowledgement. */
  todo: string | null;
  /** The word on the one button: "Acknowledge" or "Got it". */
  button: string;
  /** A sanction the player can contest: a notice of any other kind has no appeal slot. */
  sanction: boolean;
  /** What the notice is about (0.2.2): `chat`, `play` or `name`. Absent when it is neutral. An adopter drawing its own screen can branch on it. */
  evidence?: EvidenceKind;
  /** "What happened" (0.4.0): the plain line of the notice's explanation, or null when it has none (an older notice, a message, an id the words do not know). */
  what: string | null;
  /** "Next time": what to do instead, or null (no explanation, or the words leave it empty). */
  next: string | null;
  /** The heading over {@link what}. */
  whatLabel: string;
  /** The heading over {@link next}. */
  nextLabel: string;
}

/** A template with its `{name}` values filled in; a name with no value stays as written. */
export function fillWords(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z]+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? (values[name] as string) : whole));
}
const fill = fillWords;

/**
 * How long a restriction lasts, as the locale says it ("30 minutes", "24 hours", "7 days"): whole minutes (rounded up, at least one) under an hour, whole hours (rounded up) up to and
 * including 72 hours, whole days (rounded up) beyond. An unusable locale reads English; an `ms` that is not a positive finite number reads as one minute. Never throws.
 */
export function durationText(ms: number, locale: string): string {
  const span = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : MIN;
  const [n, unit] = span < HOUR ? ([Math.max(1, Math.ceil(span / MIN)), 'minute'] as const) : span <= 72 * HOUR ? ([Math.ceil(span / HOUR), 'hour'] as const) : ([Math.ceil(span / DAY), 'day'] as const);
  const format = (tag: string): string => new Intl.NumberFormat(tag, { style: 'unit', unit, unitDisplay: 'long' }).format(n);
  try {
    return format(safeLocale(typeof locale === 'string' ? locale : 'en'));
  } catch {
    return format('en');
  }
}

/**
 * The text of a notice, exactly as player-react's notice card and "My record" draw it: the title and body of its kind (the fallback for a kind
 * this version does not know), the rows of facts (the rule, when it was given in the record, when a warning leaves the record or when a
 * restriction ends or ended or that it has no end, and the reference), the reference hint, the lines with their day, and the button.
 */
export function noticeView(notice: PlayerNotice, ctx: NoticeViewContext): NoticeView {
  const { locale, timeZone } = ctx;
  const word = (key: NoticeWordKey): string => ctx.words[key] ?? NOTICE_WORDS[key];
  const facts: NoticeFact[] = [];
  if (notice.ruleLabel !== null) facts.push({ id: 'rule', term: word('player.notice.rule'), value: notice.ruleLabel });
  if (ctx.record === true) facts.push({ id: 'given', term: word('player.notice.given'), value: untilText(notice.createdAt, locale, timeZone) });
  if (notice.kind === 'warning') {
    // A warning has no end of its own: it stays on the record for 90 days from when it was made.
    facts.push({ id: 'onRecordUntil', term: word('player.notice.onRecordUntil'), value: untilText(notice.createdAt + WARNING_DAYS * DAY, locale, timeZone) });
  } else if (isSanction(notice.kind) || notice.until !== null) {
    if (notice.until === null) facts.push({ id: 'until', term: word('player.notice.until'), value: word('player.notice.noEnd') });
    else {
      const when = untilText(notice.until, locale, timeZone);
      const left = timeLeft(notice.until, ctx.now(), locale);
      facts.push(
        left === null
          ? { id: 'ended', term: word('player.notice.ended'), value: when }
          : { id: 'until', term: word('player.notice.until'), value: fill(word('player.notice.untilLeft'), { when, left }) },
      );
    }
  }
  if (notice.refCode !== null) facts.push({ id: 'ref', term: word('player.notice.ref'), value: notice.refCode });
  const mustAcknowledge = notice.kind === 'warning' || notice.mustAcknowledge;
  const evidence = notice.evidence === 'chat' || notice.evidence === 'play' || notice.evidence === 'name' ? notice.evidence : undefined;
  // A catalog that predates the variants (a studio's own translation) reads its own neutral body, never English mixed into its language.
  const variant = bodyKey(notice.kind, evidence);
  const body = Object.hasOwn(ctx.words, variant) ? word(variant) : word(bodyKey(notice.kind));
  const linesKey: NoticeWordKey = evidence === 'chat' && Object.hasOwn(ctx.words, 'player.notice.lines.chat') ? 'player.notice.lines.chat' : 'player.notice.lines';
  // The explanation (0.4.0): only on a sanction, only for an id this version knows, and only in words the catalog has (a catalog that predates them shows none,
  // never English mixed into its language). An empty line hides itself.
  // A known id is one with an English "what happened" line (every id of NOTICE_EXPLANATIONS has one; a test holds the two equal), so this file imports nothing.
  const explained = isSanction(notice.kind) && typeof notice.explain === 'string' && Object.hasOwn(WORDS, `player.notice.what.${notice.explain}`);
  const own = (key: string): string | null => {
    if (!explained || !Object.hasOwn(ctx.words, key)) return null;
    const text = (ctx.words as Record<string, unknown>)[key];
    return typeof text === 'string' && text.trim() !== '' ? text : null;
  };
  const what = own(`player.notice.what.${String(notice.explain)}`);
  const next = what === null ? null : own(`player.notice.next.${String(notice.explain)}`);
  return {
    kind: notice.kind,
    title: word(titleKey(notice.kind)),
    body,
    facts,
    refHint: notice.refCode === null ? null : word('player.notice.refHint'),
    linesLabel: notice.excerpt.length === 0 ? null : word(linesKey),
    lines: notice.excerpt.map((l) => ({ day: dayText(l.day, locale), text: l.text })),
    mustAcknowledge,
    todo: mustAcknowledge ? word('player.notice.todo.warning') : null,
    button: word(mustAcknowledge ? 'player.notice.acknowledge' : 'player.notice.gotIt'),
    sanction: isSanction(notice.kind),
    ...(evidence === undefined ? {} : { evidence }),
    what,
    next,
    whatLabel: word('player.notice.whatLabel'),
    nextLabel: word('player.notice.nextLabel'),
  };
}

/** The words {@link restrictedChatText} asks for. */
export type RestrictedWordKey =
  | 'player.restricted.moderator.until'
  | 'player.restricted.moderator.noEnd'
  | 'player.restricted.filter.until'
  | 'player.restricted.filter.noEnd'
  | 'player.restricted.ended';

/**
 * The one line that stands in place of a chat box that is turned off: who did it (a moderator, or the automatic filter), until when and how long is left, or
 * that it has ended. `say` fills a word's `{when}` and `{left}` (player-react's translator, or a plain template fill over {@link NOTICE_WORDS}). Player-react's
 * `RestrictedChatLine` and the hub's "What the player sees" panel both draw this text, so they cannot word it differently. A reference code, when one exists, is the
 * caller's to add. An `until` that is not a finite number reads as no end.
 */
export function restrictedChatText(
  say: (key: RestrictedWordKey, values: { when: string; left: string }) => string,
  o: { until: number | null; byModerator: boolean; now: number; locale: string; timeZone?: string },
): string {
  const who = o.byModerator ? 'moderator' : 'filter';
  const until = o.until;
  if (typeof until !== 'number' || !Number.isFinite(until)) return say(`player.restricted.${who}.noEnd`, { when: '', left: '' });
  const when = untilText(until, o.locale, o.timeZone);
  const left = timeLeft(until, o.now, o.locale);
  return left === null ? say('player.restricted.ended', { when, left: '' }) : say(`player.restricted.${who}.until`, { when, left });
}

/** "Community Rule 2: Title", the name of a rule a player is told: the number and the title, "Community Rule 99" when there is no title, and a plain line for `'uncovered'`. */
export function communityRuleLabel(ref: RuleRef, title?: string): string {
  if (ref === 'uncovered') return 'Not covered by a rule yet';
  return title === undefined ? `Community Rule ${ref}` : `Community Rule ${ref}: ${title}`;
}

export { appealReplacementEnd, planNotices } from './noticePlan.js';
export type { EffectCode, NoticeOp, NoticePlan, PlanAction, PlanContext, PlanLine, PlannedNotice } from './noticePlan.js';
export { NOTICE_EXPLANATIONS, defaultExplanation, isExplanationId } from './explanations.js';
export type { ExplanationId } from './explanations.js';
