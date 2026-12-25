import { randomBytes } from 'node:crypto';
import { CATEGORY_TO_RULE, CONDUCT_LEVELS, DEFAULT_SEVERE_RULES, errorClass, reasonLabel, safeWarn } from '@chatwarden/core';
import type { Chatwarden, Clock, DiscordThreadRow, InsightsDigest, KitEvent, KitEventOf, Limits, Logger, ModerationProfile } from '@chatwarden/core';
import { checkRows } from './components.js';
import type { DiscordActionRow } from './components.js';
import { isSnowflake, makeForumClient, parseWebhookUrl } from './forum.js';
import type { ForumMessage } from './forum.js';
import { CATEGORY_LABELS, KIND_LABELS, VERDICT_LABELS, fitMessage, humanDuration, labelOf, safeText } from './text.js';

/** The most events held while one is being delivered; on overflow the oldest waiting event is dropped. */
export const QUEUE_MAX = 1000;
/** Drop warnings are coalesced: at most one line in this window. */
const DROP_LOG_WINDOW_MS = 60_000;
/** The thread rows kept in memory before the oldest are forgotten (they are re-read from the store). */
const CACHE_MAX = 10_000;
/** The report posts with buttons remembered (report id to thread and message) before the oldest are forgotten. */
const BUTTON_POSTS_MAX = 10_000;
const RULE_TITLE_MAX = 120;
/** The most (kind, reason) pairs of dropped links counted apart; any further reason is counted as `other`. */
const LINK_KEYS_MAX = 16;
/** A hub link longer than this (as the URL parser writes it) is dropped, never truncated. */
export const LINK_MAX = 512;

/** The one shared thread's key in `kit_discord_threads`. Not a subject id: those start with `s_`. */
const UNATTRIBUTED = { key: '__unattributed__', label: 'Unattributed reports' } as const;
type Shared = typeof UNATTRIBUTED;

const H_MS = 3_600_000;
/** An appeal's outcome in a word staff read at a glance. */
const APPEAL_OUTCOME_WORDS: Readonly<Record<string, string>> = Object.freeze({ uphold: 'upheld', reduce: 'lighter', revoke: 'revoked' });

/** The chat filter families a counter key starts with, in a few words for staff. The key itself never reaches a post. */
const FILTER_FAMILY_WORDS: Readonly<Record<string, string>> = Object.freeze({
  link: 'the links filter',
  personal_info: 'the personal information filter',
  ratio: 'the caps and repeats filter',
  phrase: 'a phrase rule',
});

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `Case <5 Crockford base32 characters>`, random: it names no one and is derived from nothing. */
const newLabel = (): string => `Case ${Array.from(randomBytes(5), (b) => CROCKFORD[b & 31]).join('')}`;

/** The part of the kit the feed uses. A `Chatwarden` is one. */
export interface FeedKit {
  on: Chatwarden['on'];
  reports: Pick<Chatwarden['reports'], 'get'>;
  profile: Pick<ModerationProfile, 'severeRules'> & {
    /** The chat filters in force: only the phrase rules' labels are read, to word a phrase report ("Filter: <label>"). Optional. */
    filters?: { phrases?: ReadonlyArray<{ id: string; label: string }> };
    /** The reporting reasons in force: only their labels are read, to name the reason in a report's post ("Category: Leaving or AFK"). Optional. */
    reporting?: { reasons: ReadonlyArray<{ id: string; label: string }> };
  };
  rules: { all(): ReadonlyArray<{ number: number; title: string }> };
  limits: { strikes: Pick<Limits['strikes'], 'firstMs' | 'repeatMs'> };
  people: Chatwarden['people'];
  discordThreads: Chatwarden['discordThreads'];
  /**
   * The staff read of one appeal, used only to say how long the sanction was ("a 24-hour chat restriction"). Optional: without it, or when it fails
   * or finds nothing, the post names the kind and no length. The type answers the sanction's kind and times and nothing else, so the feed never
   * holds an appeal's statement (a real `Chatwarden` answers more and still satisfies it; the feed copies the two times out and drops the rest).
   */
  appeals?: { get(appealId: string): FeedAppealRead | null };
  /**
   * Automatic settling (`cw.settle` is one). Optional. A new report that may still be settled without a person is not posted until the kit says it needs one (`report.needs_person`), so a settled report
   * pings nobody.
   */
  settle?: { defers(reportId: string): boolean };
  /** The Insights digest, for `postDigest` (`cw.insights` is one). Optional: without it `postDigest` posts nothing. */
  insights?: { digest(days: 7 | 30 | 90): InsightsDigest | null };
}

/** What the feed reads of one appeal: its sanction's kind and times. */
export interface FeedAppealRead {
  sanction: { kind: string; startsAt: number; endsAt: number | null };
}

export interface DiscordFeedOptions {
  /**
   * The forum channel's webhook URL: `https://discord.com/api/webhooks/<id>/<token>` (also `discordapp.com`, and the
   * `ptb.` and `canary.` hosts). It is a credential: checked once here (`RangeError`, never echoing it) and never logged.
   */
  webhookUrl: string;
  /**
   * Where staff land when they click: a URL in your moderator hub for a report or a person. Ids appear in the posts
   * ONLY inside these links. A value that is not an http(s) URL, or a throw, drops that one link and not the post.
   */
  hubLink: (kind: 'report' | 'person', id: string) => string;
  /** A Discord role id (digits) to ping on a severe report or a severe sanction, and on nothing else but an urgent report (see `urgentMention`). */
  mentionRoleId?: string;
  /**
   * A Discord role id (digits) to ping on an URGENT report. An urgent report posts "Urgent report. Open in the hub." with this mention and a link, and nothing else: never
   * its reason (a welfare report's most of all), category, rule, handle or note. Without it the urgent post is the same and pings nobody. An urgent report is posted even with `severeOnly`.
   * Checked once, here (`RangeError`, never echoing it). `report.handoff` posts nothing.
   */
  urgentMention?: string;
  /** Post only severe reports and their outcomes. Default false. */
  severeOnly?: boolean;
  /** The `fetch` to POST with. Default: the global one. */
  fetch?: typeof fetch;
  /** Where failures are logged: an operation, an HTTP status or an error class, and a count; never the URL or any id. Defaults to `console.warn`. */
  logger?: Logger;
  /** The time source for thread timestamps and sanction lengths. Default: `Date.now`. */
  clock?: Clock;
  /** Jitter source in [0, 1) for retry backoff. Default `Math.random`; a test passes a fixed one. */
  random?: () => number;
  /**
   * @experimental Buttons for the post that announces a report; called once per `report.created` that is posted, with the report id and
   * nothing else, and never for any other post. A throw, or a result that does not pass `checkRows` (more than one row or five buttons, a
   * label over 80 characters, a `custom_id` over 100, a `url` over 512 or not http(s)), drops the buttons for that post, never the post,
   * and logs `chatwarden.discord_link_dropped` (op `components`, reason `invalid` or the error class, a count; coalesced like dropped links).
   * Only an application-owned webhook can send interactive buttons; a link button works on any webhook.
   * When the report closes the feed edits that post to no components (`PATCH` of the webhook message, buttons only, text untouched), if this
   * run still knows where Discord put it: a restart forgets, and the old post keeps its buttons (the bot answers a click on one from the report).
   * An edit that still fails after the forum's retries is dropped and logged: the buttons stay until a click is answered from the report.
   */
  components?: (post: { kind: 'report'; reportId: string }) => readonly DiscordActionRow[] | undefined;
}

export interface DiscordFeed {
  /**
   * Post the Insights digest of the last `days` (7, 30 or 90; default 7) to the staff channel: one message of counts and times, no names, pinging nobody. Returns true when a post was
   * queued, false when there was nothing to post (Insights off, no `insights` on the kit, a failed read, or the feed disposed). A failed read or a failed post is logged by class and never thrown.
   * The kit has no scheduler: call this from your own timer. `RangeError` for any other `days`.
   */
  postDigest(days?: 7 | 30 | 90): boolean;
  /** Unsubscribe, drop the queue, abort the request in flight and clear every timer. Safe to call more than once. */
  dispose(): void;
}

const systemClock: Clock = { now: () => Date.now() };

const isString = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** The staff report, as far as the feed reads it. `conductLevel` arrives with the AI read (K3c). */
interface ReportView {
  origin?: unknown;
  originKey?: unknown;
  category?: unknown;
  reportedReason?: unknown;
  targetPerson?: unknown;
  conductLevel?: unknown;
}

/** One post, ready to deliver. The text is fixed when the event is raised. */
interface PostJob {
  /** The event type, for the log. */
  op: string;
  /** The canonical person (when raised) whose thread this goes to, or the shared thread. */
  target: { person: string } | { shared: Shared };
  message: ForumMessage;
  /** Set on a report post that carries buttons: where Discord put it is remembered under this report id, for the edit when the report closes. */
  buttonsOf?: string;
}

/** Take the buttons off a report's own post (when this run still knows where it is). Looked up when it is delivered, not when it is queued. */
interface EditJob {
  op: string;
  stripOf: string;
}

type Job = PostJob | EditJob;

/**
 * Feed the staff review queue into a Discord forum, through the forum channel's webhook.
 *
 * - One forum thread per reported person, opened by their first post and named `Case XXXXX` (5 random Crockford base32
 *   characters, never derived from an id, hash or handle). The map person to thread lives in `kit_discord_threads` (and in
 *   memory), so it survives a restart. After a merge the canonical person's thread is used; if only an alias has one it
 *   is reused and the map repointed. Only an event with no resolvable person (a report whose target is unknown, a
 *   `report.closed` for a report that cannot be read, an event without a subject) goes to the one shared "Unattributed
 *   reports" thread.
 * - `report.created`: category, Community Rule, conduct level (when the staff report carries one), hub links.
 *   `report.closed`: the verdict. `sanction.applied`: kind, length, ref code, rule. `auto.restricted`: "Automatic
 *   timeout", its length and a person link. `sanction.revoked`: "Lifted" and the ref code. `gap.created`: a note, the
 *   ref code and a person link. Every event is placed by its own `subject` (canonical), so nothing is remembered between
 *   events and a restart changes nothing. Plain staff text: no chat text, handle, reporter note, reason or evidence, and
 *   no id except inside `hubLink` URLs.
 * - `appeal.created`: "Appeal filed against a 24-hour chat restriction, Rule 2." and a link into the hub on the person (the length from the
 *   appeal's sanction when `cw.appeals` can say; no length otherwise). `appeal.decided`: "Appeal decided: lighter." (`upheld`, `lighter` for a
 *   reduction, `revoked`) and the same link. Both go to the person's thread, ping no one, and never carry the statement, the reason, a handle or an
 *   id except inside the hub link. `sanction.overturned` (0.2.1) posts one line to the shared thread, because the event names no person: "Overturned on appeal: an automatic restriction
 *   from the slur list." (a term or an auto filter decision), "...: a decision that came from the links filter." (also "the personal information filter", "the caps and repeats filter",
 *   "a phrase rule" or "a chat filter": the family of the filter key and nothing more), "...: a decision made by the AI." or "...: a moderator decision."; it names no term, filter key,
 *   group or person, pings no one, and `severeOnly` does not hold it back (the event carries no rule). An appeal made moot announces nothing (the kit raises no event for it). `rename.required` is not posted: it is
 *   for the game, not for staff. `report.escalated` (a legal hold, 0.2.0) is not posted either: the kit forwards a hold to no one, and the game reads it from `cw.on` or a webhook.
 * - Severe means category `hate`, or the rule (the report's default rule, or the sanction's) is in
 *   `cw.profile.severeRules` (default Community Rule 1). Only a severe report or sanction pings `mentionRoleId`;
 *   `allowed_mentions` is `{ parse: [] }` on every other post, so no adopter or rule text can ping `@everyone`.
 *   `severeOnly` posts only severe reports, their closing, a severe sanction and the lift of a sanction under a severe
 *   rule (the `rule` the `sanction.revoked` event carries), and the appeals on a severe rule; auto timeouts and rule gaps are skipped.
 * - Delivery: one queue, one request at a time (a webhook's rate limit is shared), so a thread is created exactly once
 *   and a person's posts stay in order. A 429 waits the `retry_after` it names (0.5 to 60 s); a 5xx or network error backs
 *   off 1, 2, 4, 8, 16 s; at most 5 retries; 10 s per request. The queue is in memory, bounded at 1000 waiting events
 *   (the oldest is dropped, logged as a coalesced count `chatwarden.discord_dropped`).
 * - A hub link over 512 characters is dropped (never cut) and logged as `chatwarden.discord_link_dropped` (the link
 *   kind, a reason and a count, nothing else): the first of each kind and reason at once, then at most one line a minute
 *   for it with the count since, and what is left when `dispose()` runs. Only the facts of a post are ever shortened to fit Discord's 2000 characters; the
 *   head, the role ping and the links are not.
 * - Every listener is fenced: a throw or a rejection (fetch, store, lookup) never reaches the kit, and only the error
 *   class is logged (`chatwarden.discord_failed`).
 *
 * KNOWN LIMIT: "exactly one thread per person" holds unless Discord creates a thread and the answer is lost (a timeout,
 * a dropped connection, an unreadable body) or the process dies between Discord's answer and the store write. Discord
 * offers no idempotency key for a webhook post, so the create is retried (or the next event opens another thread) under a
 * new label and the person ends up with two threads; staff can delete the extra one. A store write that fails after the
 * create is logged (`threadMap`) and the thread is still remembered in memory for the life of the process.
 *
 * Rows in `kit_discord_threads` hold subject ids (staff-only) and are NOT removed by `purge()`; whatever deletes
 * subjects must delete these rows too.
 *
 * Everything is checked once, here: a bad webhook URL, role id or option throws `RangeError` and subscribes nothing. Call
 * `dispose()` on shutdown.
 */
export function discordFeed(cw: FeedKit, options: DiscordFeedOptions): DiscordFeed {
  if (typeof options !== 'object' || options === null) throw new RangeError('discordFeed: options are required');
  // Every field is read exactly once, here.
  const { webhookUrl, hubLink, mentionRoleId, urgentMention, severeOnly, logger, components } = options;
  const base = parseWebhookUrl(webhookUrl);
  if (typeof hubLink !== 'function') throw new RangeError('discordFeed: hubLink must be a function');
  if (mentionRoleId !== undefined && !isSnowflake(mentionRoleId)) throw new RangeError('discordFeed: mentionRoleId must be a Discord role id (digits)');
  if (urgentMention !== undefined && !isSnowflake(urgentMention)) throw new RangeError('discordFeed: urgentMention must be a Discord role id (digits)');
  if (severeOnly !== undefined && typeof severeOnly !== 'boolean') throw new RangeError('discordFeed: severeOnly must be a boolean');
  if (components !== undefined && typeof components !== 'function') throw new RangeError('discordFeed: components must be a function');
  const onlySevere = severeOnly === true;
  const clock = options.clock ?? systemClock;
  const forum = makeForumClient({
    webhookUrl: base,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(logger === undefined ? {} : { logger }),
    ...(options.random === undefined ? {} : { random: options.random }),
  });

  let disposed = false;
  const unsubscribes: Array<() => void> = [];
  const queue: Job[] = [];
  let busy = false;
  /** Thread rows by key (a canonical subject or a shared key): a failing store write must not open a second thread. */
  const rows = new Map<string, DiscordThreadRow>();
  /** Where each report post with buttons is, from Discord's answer; memory only (a restart forgets it and the old buttons stay, harmlessly). */
  const buttonPosts = new Map<string, { threadId: string; messageId: string }>();
  /**
   * Set when Discord's answer to a post with buttons does not name an application: the webhook was made by hand, so it cannot send interactive
   * buttons. The feed says so once and carries on without buttons (design 6.2); nothing is attached or stripped after that.
   */
  let buttonsIgnored = false;
  const rememberButtons = (reportId: string, threadId: string, sent: { messageId?: string; foreign?: true }): void => {
    if (sent.foreign === true && !buttonsIgnored) {
      buttonsIgnored = true;
      safeWarn(logger, 'chatwarden.discord_components_ignored');
    }
    const messageId = sent.messageId;
    if (messageId === undefined) return;
    buttonPosts.delete(reportId);
    if (buttonPosts.size >= BUTTON_POSTS_MAX) {
      const oldest = buttonPosts.keys().next();
      if (oldest.done !== true) buttonPosts.delete(oldest.value);
    }
    buttonPosts.set(reportId, { threadId, messageId });
  };

  const fail = (op: string, err: unknown): void => {
    safeWarn(logger, 'chatwarden.discord_failed', { op, error: errorClass(err) });
  };

  const remember = (key: string, value: DiscordThreadRow): void => {
    if (!rows.has(key) && rows.size >= CACHE_MAX) {
      const oldest = rows.keys().next();
      if (oldest.done !== true) rows.delete(oldest.value);
    }
    rows.set(key, value);
  };

  // ---- drops, logged as a coalesced count ----

  let dropped = 0;
  let lastDropLog: number | null = null;
  let dropTimer: ReturnType<typeof setTimeout> | undefined;
  const flushDrops = (): void => {
    if (dropTimer !== undefined) clearTimeout(dropTimer);
    dropTimer = undefined;
    if (dropped === 0) return;
    safeWarn(logger, 'chatwarden.discord_dropped', { count: dropped });
    dropped = 0;
    lastDropLog = clock.now();
  };
  const noteDrop = (): void => {
    dropped++;
    const since = lastDropLog === null ? Infinity : clock.now() - lastDropLog;
    if (since >= DROP_LOG_WINDOW_MS) flushDrops();
    else if (dropTimer === undefined) {
      dropTimer = setTimeout(flushDrops, DROP_LOG_WINDOW_MS - since);
      dropTimer.unref?.();
    }
  };

  // ---- dropped hub links, logged as a coalesced count per kind and reason ----

  interface LinkDrops {
    /** What is logged beside the reason: `{ kind }` for a hub link, `{ op: 'components' }` for the buttons of a post. */
    what: { kind: 'report' | 'person' } | { op: 'components' };
    reason: string;
    count: number;
    lastLog: number | null;
    timer: ReturnType<typeof setTimeout> | undefined;
  }
  const linkDrops = new Map<string, LinkDrops>();
  const flushLinkDrop = (entry: LinkDrops): void => {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
    if (entry.count === 0) return;
    safeWarn(logger, 'chatwarden.discord_link_dropped', { ...entry.what, reason: entry.reason, count: entry.count });
    entry.count = 0;
    entry.lastLog = clock.now();
  };
  /** Count a dropped link. The first of a kind and reason logs at once; after that at most one line a minute for it. */
  const noteLinkDrop = (what: LinkDrops['what'], reason: string): void => {
    const tag = 'kind' in what ? what.kind : what.op;
    let key = `${tag}:${reason}`;
    // A hubLink that throws a new error class every time must not grow this without bound: past the cap they share one entry.
    if (!linkDrops.has(key) && linkDrops.size >= LINK_KEYS_MAX) {
      reason = 'other';
      key = `${tag}:other`;
    }
    let entry = linkDrops.get(key);
    if (entry === undefined) {
      entry = { what, reason, count: 0, lastLog: null, timer: undefined };
      linkDrops.set(key, entry);
    }
    entry.count++;
    const since = entry.lastLog === null ? Infinity : clock.now() - entry.lastLog;
    if (since >= DROP_LOG_WINDOW_MS) flushLinkDrop(entry);
    else if (entry.timer === undefined) {
      const pending = entry;
      pending.timer = setTimeout(() => flushLinkDrop(pending), DROP_LOG_WINDOW_MS - since);
      pending.timer.unref?.();
    }
  };

  // ---- the thread map ----

  const rowOf = (key: string): DiscordThreadRow | null => {
    const cached = rows.get(key);
    if (cached !== undefined) return cached;
    const stored = cw.discordThreads.get(key);
    if (stored === null || stored === undefined) return null;
    remember(key, stored);
    return stored;
  };

  /** Remember a row in memory first, then in the store: a store that fails costs persistence, never a duplicate thread. */
  const keep = (row: DiscordThreadRow): void => {
    remember(row.subject, row);
    try {
      cw.discordThreads.put(row);
    } catch (err) {
      fail('threadMap', err);
    }
  };

  /** The person's thread: theirs, else an alias's (the map is repointed at the person), else none. */
  const findPerson = (person: string): DiscordThreadRow | null => {
    const own = rowOf(person);
    if (own !== null) return own;
    for (const alias of cw.people.aliases(person)) {
      if (alias === person) continue;
      const theirs = rowOf(alias);
      if (theirs === null) continue;
      const repointed = { ...theirs, subject: person };
      keep(repointed);
      return repointed;
    }
    return null;
  };

  const deliverStrip = async (reportId: string): Promise<void> => {
    const where = buttonPosts.get(reportId);
    // Not known (a restart, an overflow, buttons that never went out): nothing to take off, and nothing is posted instead.
    if (where === undefined) return;
    // Once only: whatever comes of it, a second close of the same report does not edit again.
    buttonPosts.delete(reportId);
    await forum.edit(where.threadId, where.messageId, { components: [] });
  };

  const deliver = async (job: Job): Promise<void> => {
    if ('stripOf' in job) return deliverStrip(job.stripOf);
    const shared = 'shared' in job.target ? job.target.shared : null;
    const key = shared !== null ? shared.key : cw.people.canonical((job.target as { person: string }).person);
    const row = shared !== null ? rowOf(key) : findPerson(key);
    if (row === null) {
      const label = shared !== null ? shared.label : newLabel();
      const opened = await forum.openThread(label, job.message);
      // Remembered even if dispose() ran meanwhile: the thread exists in Discord, and forgetting it would open a second one.
      if (opened !== null) {
        keep({ subject: key, threadId: opened.threadId, label, createdAt: clock.now() });
        if (job.buttonsOf !== undefined) rememberButtons(job.buttonsOf, opened.threadId, opened);
      }
      return;
    }
    const posted = await forum.post(row.threadId, job.message);
    if (posted !== null && 'ok' in posted && job.buttonsOf !== undefined) rememberButtons(job.buttonsOf, row.threadId, posted);
    if (posted !== null && 'gone' in posted) {
      // The thread was deleted in Discord: the same post opens a new one, once, under the same label. A failure there is given up on.
      const opened = await forum.openThread(row.label, job.message);
      if (opened !== null) {
        keep({ subject: key, threadId: opened.threadId, label: row.label, createdAt: clock.now() });
        if (job.buttonsOf !== undefined) rememberButtons(job.buttonsOf, opened.threadId, opened);
      }
    }
  };

  const drain = async (): Promise<void> => {
    if (busy || disposed) return;
    busy = true;
    try {
      for (let next = queue.shift(); next !== undefined && !disposed; next = queue.shift()) {
        try {
          await deliver(next);
        } catch (err) {
          fail(next.op, err);
        }
      }
    } finally {
      busy = false;
    }
  };

  const enqueue = (job: Job): void => {
    if (disposed) return;
    if (queue.length >= QUEUE_MAX) {
      queue.shift();
      noteDrop();
    }
    queue.push(job);
    // Not on the caller's stack: a listener of `auto.restricted` runs inside `chat.accept`, and the first step of a delivery reads the store.
    queueMicrotask(() => void drain());
  };

  // ---- reading the kit ----

  const severeRules = (): readonly number[] => cw.profile.severeRules ?? DEFAULT_SEVERE_RULES;
  const isSevereRule = (rule: unknown): boolean => typeof rule === 'number' && severeRules().includes(rule);

  /** The default rule of a report category: a number, 'uncovered', or undefined for a category we do not know. */
  const ruleOfCategory = (category: unknown): number | 'uncovered' | undefined =>
    typeof category === 'string' && Object.hasOwn(CATEGORY_TO_RULE, category)
      ? (CATEGORY_TO_RULE as Record<string, number | 'uncovered'>)[category]
      : undefined;

  const isSevereCategory = (category: unknown): boolean => category === 'hate' || isSevereRule(ruleOfCategory(category));

  /** `Community Rule 2 (Title)`, the title escaped; `No Community Rule yet` for 'uncovered'; undefined when there is no rule. */
  const ruleText = (rule: unknown): string | undefined => {
    if (rule === 'uncovered') return 'No Community Rule yet';
    if (typeof rule !== 'number') return undefined;
    const title = cw.rules.all().find((r) => r.number === rule)?.title;
    return title === undefined ? `Community Rule ${rule}` : `Community Rule ${rule} (${safeText(title, RULE_TITLE_MAX)})`;
  };

  const categoryText = (category: unknown): string | undefined =>
    labelOf(CATEGORY_LABELS, category) ?? (isString(category) ? safeText(category, 30) : undefined);

  /** The label of the reason the reporter gave, as the kit lists it now ("Leaving or AFK"), or undefined: no reason, an unknown one, or a kit with no reporting settings. */
  const reasonText = (id: unknown): string | undefined => {
    if (!isString(id)) return undefined;
    try {
      const label = reasonLabel((cw.profile.reporting?.reasons ?? []) as Parameters<typeof reasonLabel>[0], id);
      return label === null ? undefined : safeText(label, 60);
    } catch {
      return undefined;
    }
  };

  const readReport = (op: string, reportId: unknown): ReportView | null => {
    if (!isString(reportId)) return null;
    try {
      return (cw.reports.get(reportId) as ReportView | null) ?? null;
    } catch (err) {
      fail(op, err);
      return null;
    }
  };

  /** The canonical person of a staff ref, or null for none. */
  const personOf = (subject: unknown): string | null => (isString(subject) ? cw.people.canonical(subject) : null);

  /**
   * `[label](<url>)`, or null when `hubLink` gave nothing usable. The URL is re-serialised, so it cannot break out of its
   * brackets, and one longer than {@link LINK_MAX} is dropped, never cut. A dropped link is logged by kind and reason only.
   */
  const link = (kind: 'report' | 'person', id: string, label: string): string | null => {
    const dropped = (reason: string): null => {
      noteLinkDrop({ kind }, reason);
      return null;
    };
    try {
      const url = new URL(hubLink(kind, id));
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return dropped('invalid');
      return url.href.length > LINK_MAX ? dropped('too_long') : `[${label}](<${url.href}>)`;
    } catch (err) {
      return dropped(errorClass(err) === 'TypeError' ? 'invalid' : errorClass(err));
    }
  };

  /** Facts, then links, within Discord's limit: only the facts are shortened; the head, the role ping and the links never are. */
  const compose = (head: string, facts: ReadonlyArray<string | undefined>, links: ReadonlyArray<string | null>, pingRole: boolean): ForumMessage => {
    const ping = pingRole && mentionRoleId !== undefined;
    const linkLine = links.filter((l): l is string => l !== null).join(' \u00B7 ');
    const content = fitMessage(
      ping ? `<@&${mentionRoleId}> ${head}` : head,
      facts.filter((f): f is string => f !== undefined),
      linkLine,
    );
    return { content, ...(ping ? { mentionRoleId } : {}) };
  };

  /** The buttons for a report post: the adopter's rows when they pass `checkRows`; none (and one coalesced log line) for a throw or junk. */
  const buttonsFor = (reportId: string): readonly DiscordActionRow[] | undefined => {
    if (components === undefined || buttonsIgnored) return undefined;
    let result: unknown;
    try {
      result = components({ kind: 'report', reportId });
    } catch (err) {
      noteLinkDrop({ op: 'components' }, errorClass(err));
      return undefined;
    }
    if (result === undefined) return undefined;
    const rows = checkRows(result);
    if (rows === null) {
      noteLinkDrop({ op: 'components' }, 'invalid');
      return undefined;
    }
    return rows.length === 0 ? undefined : rows;
  };

  const toPerson = (op: string, person: string | null, fallback: Shared, message: ForumMessage, buttonsOf?: string): void => {
    enqueue({ op, target: person === null ? { shared: fallback } : { person }, message, ...(buttonsOf === undefined ? {} : { buttonsOf }) });
  };

  // ---- the events ----

  /** "Links", "Personal info", "Shouting and repeats", a phrase rule's own label, or the plain word "Phrase"/"Filter": from the counter key, never the key itself. */
  const filterLabel = (key: unknown): string => {
    if (!isString(key)) return 'Filter';
    const family = key.split('.', 1)[0];
    if (family === 'link') return 'Links';
    if (family === 'personal_info') return 'Personal info';
    if (family === 'ratio') return 'Shouting and repeats';
    if (family === 'phrase') {
      const label = cw.profile.filters?.phrases?.find((p) => `phrase.${p.id}` === key)?.label;
      return isString(label) && label !== '' ? safeText(label, 40) : 'Phrase';
    }
    return 'Filter';
  };

  /** The post of an urgent report: the role mention, "Urgent report." and one link, nothing else. It names no reason and no category, whatever the report is. */
  const onUrgentCreated = (e: KitEventOf<'report.created'>): void => {
    const report = readReport(e.type, e.reportId);
    const person = report === null ? null : personOf(report.targetPerson);
    const ping = urgentMention !== undefined;
    const content = fitMessage(ping ? `<@&${urgentMention}> **Urgent report.**` : '**Urgent report.**', [], link('report', e.reportId, 'Open in the hub') ?? '');
    const message: ForumMessage = { content, ...(ping ? { mentionRoleId: urgentMention } : {}) };
    const rows = buttonsFor(e.reportId);
    toPerson(e.type, person, UNATTRIBUTED, rows === undefined ? message : { ...message, components: rows }, rows === undefined ? undefined : e.reportId);
  };

  /** Whether the post for a new report waits for `report.needs_person`. A kit that cannot say is one that does not wait: a post too many, never one too few. */
  const waits = (reportId: string): boolean => {
    try {
      return cw.settle?.defers(reportId) === true;
    } catch (err) {
      fail('report.created', err);
      return false;
    }
  };

  /** The post that waited: a report that might have been settled needs a person after all. */
  const onNeedsPerson = (e: KitEventOf<'report.needs_person'>): void => {
    const report = isString(e.reportId) ? cw.reports.get(e.reportId) : null;
    if (report === null || report.status !== 'open') return;
    postCreated({
      type: 'report.created',
      reportId: report.id,
      createdAt: report.createdAt,
      category: report.category,
      reportedReason: report.reportedReason,
      urgent: report.urgent,
      roomTags: { ...report.tags },
    });
  };

  const onSettlePaused = (e: KitEventOf<'settle.paused'>): void => {
    const what = e.lane === 'ai' ? 'The AI has stopped closing reports' : 'Reports are no longer filed automatically';
    toPerson(e.type, null, UNATTRIBUTED, compose(`**${what}**`, ['Moderators acted on too many of the reports it would have closed. Every report now goes to the queue. An owner can start it again in Settings.'], [], false));
  };

  const onCreated = (e: KitEventOf<'report.created'>): void => {
    if (e.urgent !== true && waits(e.reportId)) return;
    postCreated(e);
  };

  const postCreated = (e: KitEventOf<'report.created'>): void => {
    // Urgent first and whatever `severeOnly` says: a threat or a report of someone at risk is never left out of the feed.
    if (e.urgent === true) return onUrgentCreated(e);
    const severe = isSevereCategory(e.category);
    if (onlySevere && !severe) return;
    const report = readReport(e.type, e.reportId);
    // A report a chat filter filed has no reporter: the post says which filter made it, and nothing about who reported.
    const filter = e.origin === 'filter' ? `Filter: ${filterLabel(report?.originKey)}` : undefined;
    const person = report === null ? null : personOf(report.targetPerson);
    const rule = ruleOfCategory(e.category);
    const level = CONDUCT_LEVELS.find((l) => l === report?.conductLevel);
    // The reason the reporter picked reads better than the 0.1.1 category it is kept under ("Leaving or AFK", not "Disruption").
    const category = reasonText(e.reportedReason) ?? categoryText(e.category);
    const message = compose(
      severe ? '**Severe report**' : '**New report**',
      [
        filter,
        category === undefined ? undefined : `Category: ${category}`,
        rule === undefined || rule === 'uncovered' ? undefined : `Rule: ${ruleText(rule)}`,
        level === undefined ? undefined : `Conduct level: ${level}`,
      ],
      [link('report', e.reportId, 'Open report'), person === null ? null : link('person', person, 'Open person')],
      severe,
    );
    const rows = buttonsFor(e.reportId);
    toPerson(e.type, person, UNATTRIBUTED, rows === undefined ? message : { ...message, components: rows }, rows === undefined ? undefined : e.reportId);
  };

  const onClosed = (e: KitEventOf<'report.closed'>): void => {
    const report = readReport(e.type, e.reportId);
    const severe = report !== null && isSevereCategory(report.category);
    if (onlySevere && !severe) return;
    const person = report === null ? null : personOf(report.targetPerson);
    const category = report === null ? undefined : (reasonText(report.reportedReason) ?? categoryText(report.category));
    const message = compose(
      `**Report closed** · ${labelOf(VERDICT_LABELS, e.verdict) ?? 'Closed'}`,
      [category === undefined ? undefined : `Category: ${category}`],
      [link('report', e.reportId, 'Open report'), person === null ? null : link('person', person, 'Open person')],
      false,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
    // The outcome is posted first, then the buttons come off the report's own post (queued after it, looked up when sent).
    if (components !== undefined && isString(e.reportId)) enqueue({ op: e.type, stripOf: e.reportId });
  };

  const onApplied = (e: KitEventOf<'sanction.applied'>): void => {
    const severe = isSevereRule(e.rule);
    const person = personOf(e.target);
    if (onlySevere && !severe) return;
    const unlimited = e.kind === 'warning' || e.kind === 'note';
    const length = unlimited ? undefined : e.until === null ? 'permanent' : humanDuration(e.until - clock.now());
    const kind = labelOf(KIND_LABELS, e.kind) ?? 'Sanction';
    const rule = ruleText(e.rule);
    const message = compose(
      `**Sanction applied** · ${kind}${length === undefined ? '' : ` · ${length}`}`,
      [
        isString(e.refCode) ? `Ref: ${safeText(e.refCode, 40)}` : undefined,
        rule === undefined ? undefined : `Rule: ${rule}`,
        e.automated === true ? 'Applied automatically.' : undefined,
      ],
      [person === null ? null : link('person', person, 'Open person')],
      severe,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
  };

  const onRevoked = (e: KitEventOf<'sanction.revoked'>): void => {
    if (onlySevere && !isSevereRule(e.rule)) return;
    const person = personOf(e.subject);
    const message = compose(
      '**Lifted**',
      [isString(e.refCode) ? `Ref: ${safeText(e.refCode, 40)}` : undefined],
      [person === null ? null : link('person', person, 'Open person')],
      false,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
  };

  const onGap = (e: KitEventOf<'gap.created'>): void => {
    if (onlySevere) return;
    const person = personOf(e.subject);
    const message = compose(
      '**Rule gap filed** for review',
      [isString(e.refCode) ? `Ref: ${safeText(e.refCode, 40)}` : undefined],
      [person === null ? null : link('person', person, 'Open person')],
      false,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
  };

  const onAuto = (e: KitEventOf<'auto.restricted'>): void => {
    if (onlySevere) return;
    const second = e.second === true;
    const person = personOf(e.subject);
    const message = compose(
      `**Automatic timeout**${second ? ' (repeat)' : ''} · ${humanDuration(second ? cw.limits.strikes.repeatMs : cw.limits.strikes.firstMs)}`,
      [isString(e.refCode) ? `Ref: ${safeText(e.refCode, 40)}` : undefined],
      [person === null ? null : link('person', person, 'Open person')],
      false,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
  };

  /** `a 24-hour chat restriction`, `a permanent ban`, `an area ban`, `a warning`: the sanction an appeal is against, in words (no length when it is not known). */
  const sanctionPhrase = (kind: unknown, lengthMs: number | null | undefined): string => {
    const noun = (labelOf(KIND_LABELS, kind) ?? 'Sanction').toLowerCase();
    const timed = kind !== 'warning' && kind !== 'note';
    let text = noun;
    if (timed && lengthMs === null) text = `permanent ${noun}`;
    else if (timed && typeof lengthMs === 'number' && lengthMs > 0) {
      const hours = lengthMs / H_MS;
      const days = lengthMs / (24 * H_MS);
      if (Number.isInteger(days) && hours >= 48) text = `${days}-day ${noun}`;
      else if (Number.isInteger(hours) && hours < 48) text = `${hours}-hour ${noun}`;
      else text = `${noun} of ${humanDuration(lengthMs)}`;
    }
    return `${/^(?:[aeiou]|8|11|18)/i.test(text) ? 'an' : 'a'} ${text}`;
  };

  /** How long the appeal's sanction was: its length in ms, null for a permanent one, undefined when the kit cannot say. Never throws, never reads the statement out. */
  const sanctionLength = (op: string, appealId: unknown): number | null | undefined => {
    if (cw.appeals === undefined || !isString(appealId)) return undefined;
    try {
      // Only the two times leave this line; whatever else the kit's read holds is dropped here.
      const sanction = cw.appeals.get(appealId)?.sanction;
      if (sanction === undefined) return undefined;
      const { startsAt, endsAt } = sanction;
      return endsAt === null ? null : endsAt - startsAt;
    } catch (err) {
      fail(op, err);
      return undefined;
    }
  };

  const ruleNumber = (rule: unknown): string | undefined => (typeof rule === 'number' ? `Rule ${rule}` : undefined);

  const onAppealCreated = (e: KitEventOf<'appeal.created'>): void => {
    if (onlySevere && !isSevereRule(e.rule)) return;
    const person = personOf(e.target);
    const rule = ruleNumber(e.rule);
    const message = compose(
      `Appeal filed against ${sanctionPhrase(e.kind, sanctionLength(e.type, e.appealId))}${rule === undefined ? '' : `, ${rule}`}.`,
      [],
      [person === null ? null : link('person', person, 'Open in the hub')],
      false,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
  };

  const onAppealDecided = (e: KitEventOf<'appeal.decided'>): void => {
    if (onlySevere && !isSevereRule(e.rule)) return;
    const person = personOf(e.target);
    const message = compose(
      `Appeal decided: ${labelOf(APPEAL_OUTCOME_WORDS, e.outcome) ?? 'decided'}.`,
      [],
      [person === null ? null : link('person', person, 'Open in the hub')],
      false,
    );
    toPerson(e.type, person, UNATTRIBUTED, message);
  };

  /**
   * `sanction.overturned`: one line in the shared thread (the event names no person), saying where the decision came from in a few words: a chat filter (its family only), the slur
   * list, the AI, or a moderator. Never the term, the term id, the filter key beyond its family, the group id or any person. Not held back by `severeOnly`: the event carries no rule.
   */
  const onOverturned = (e: KitEventOf<'sanction.overturned'>): void => {
    let origin: string;
    if (typeof e.filterKey === 'string') origin = `a decision that came from ${labelOf(FILTER_FAMILY_WORDS, e.filterKey.split('.', 1)[0]) ?? 'a chat filter'}`;
    else if (e.termId !== undefined || e.source === 'auto_filter') origin = 'an automatic restriction from the slur list';
    else if (e.source === 'ai') origin = 'a decision made by the AI';
    else origin = 'a moderator decision';
    toPerson(e.type, null, UNATTRIBUTED, compose(`Overturned on appeal: ${origin}.`, [], [], false));
  };

  /** Fence a handler: a sync throw is logged by class and goes no further. It returns at once; delivery is queued. */
  const fenced =
    <E extends KitEvent>(handler: (e: E) => void) =>
    (e: E): void => {
      if (disposed) return;
      try {
        handler(e);
      } catch (err) {
        fail(typeof e === 'object' && e !== null && typeof e.type === 'string' ? e.type : 'event', err);
      }
    };

  /** The digest as staff read it in a channel: counts, then times in words. Facts only; a figure the kit withheld (too few reports) says so. */
  const digestMessage = (d: InsightsDigest): ForumMessage => {
    const num = (n: unknown): string => (typeof n === 'number' && Number.isFinite(n) ? String(Math.max(0, Math.trunc(n))) : '0');
    const span = (ms: unknown): string => humanDuration(typeof ms === 'number' && Number.isFinite(ms) ? ms : 0);
    const decision =
      typeof d.medianMs === 'number' && typeof d.p90Ms === 'number'
        ? `Time to a decision: median ${span(d.medianMs)}, 90th percentile ${span(d.p90Ms)}.`
        : 'Time to a decision: not enough decided reports for a figure.';
    const open = Number(d.open) > 0 ? `Longest open wait: ${span(d.longestOpenMs)}.` : 'Longest open wait: none, nothing is open.';
    const content = fitMessage(`**Insights, last ${num(d.days)} days**`, [
      `Reports: ${num(d.filed)} filed, ${num(d.decided)} decided, ${num(d.open)} open.`,
      `Urgent: ${num(d.urgentFiled)} filed, ${num(d.urgentOpen)} open.`,
      decision,
      open,
    ], '');
    return { content };
  };

  unsubscribes.push(
    cw.on('report.created', fenced(onCreated)),
    cw.on('report.needs_person', fenced(onNeedsPerson)),
    cw.on('settle.paused', fenced(onSettlePaused)),
    cw.on('report.closed', fenced(onClosed)),
    cw.on('sanction.applied', fenced(onApplied)),
    cw.on('sanction.revoked', fenced(onRevoked)),
    cw.on('gap.created', fenced(onGap)),
    cw.on('auto.restricted', fenced(onAuto)),
    cw.on('appeal.created', fenced(onAppealCreated)),
    cw.on('appeal.decided', fenced(onAppealDecided)),
    cw.on('sanction.overturned', fenced(onOverturned)),
  );

  return {
    postDigest(days = 7) {
      if (days !== 7 && days !== 30 && days !== 90) throw new RangeError('discordFeed: days must be 7, 30 or 90');
      if (disposed || cw.insights === undefined) return false;
      let digest: InsightsDigest | null;
      try {
        digest = cw.insights.digest(days);
      } catch (err) {
        fail('insights.digest', err);
        return false;
      }
      if (digest === null || digest === undefined) return false;
      try {
        toPerson('insights.digest', null, UNATTRIBUTED, digestMessage(digest));
      } catch (err) {
        fail('insights.digest', err);
        return false;
      }
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
      queue.length = 0;
      forum.dispose();
      flushDrops();
      for (const entry of linkDrops.values()) flushLinkDrop(entry);
    },
  };
}
