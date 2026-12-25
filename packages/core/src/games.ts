import { deepFreeze } from './freeze.js';
import { ProfileError } from './profileError.js';

// Game records: the `games` section of the profile (0.4.0). A game's server tells the kit what it witnessed (`cw.games`); this file has the settings
// (`minPeople`, `blipMs`, `signals`, and the code-declared `kinds` and `reasons`), their validation, and the id grammars the service shares. The service is
// gameService.ts, the stored shapes are in types.ts.
//
// The whole section is declared in code, like `contexts`: a stored policy layer never changes it. Kind ids and reason codes are the adopter's strings, so every
// lookup here reads OWN properties only (`constructor` and `toString` never resolve from the prototype). Nothing a validator throws echoes a value.

/** A game with fewer people than this at `start` is not recorded. */
export const GAME_MIN_PEOPLE_DEFAULT = 2;
const MIN_PEOPLE_MAX = 20;
/** A reconnect within this long of its disconnect is folded into a blip. */
export const GAME_BLIP_MS_DEFAULT = 15_000;
const BLIP_MS_MAX = 120_000;
/** The table waiting on a seat this long or longer is an idle stretch (an `idle` event). */
export const GAME_IDLE_MS_DEFAULT = 60_000;
const IDLE_MS_MIN = 10_000;
const IDLE_MS_MAX = 600_000;
/** An activity check needs this much play of the target before it may say a report is not supported. */
export const GAME_MIN_CHECK_MS_DEFAULT = 300_000;
const MIN_CHECK_MS_MIN = 60_000;
const MIN_CHECK_MS_MAX = 3_600_000;
/** Waiting and time away of a target come to at least this, in all, before the record supports an AFK report (never less than `idleMs`). */
export const GAME_SUPPORT_IDLE_MS_DEFAULT = 180_000;
const SUPPORT_IDLE_MS_MAX = 3_600_000;
/** How long a pending activity check waits for what could still change (the default is `supportIdleMs` plus this). */
export const GAME_SETTLE_EXTRA_MS = 30_000;
const SETTLE_MS_MIN = 10_000;
const SETTLE_MS_MAX = 900_000;
/** The most custom kinds a game may declare. */
export const GAME_KINDS_MAX = 40;
/** The most reason labels a game may declare. */
export const GAME_REASONS_MAX = 100;
/** Events kept per game record; later ones are dropped and the record says it was cut short. */
export const GAME_EVENTS_MAX = 500;
/** Seats a game record may hold (the roster, the bots and the people who join later). */
export const GAME_SEATS_MAX = 100;
const LABEL_MAX = 80;

const GAME_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const GAME_REF = /^[A-Za-z0-9_.:-]{1,64}$/;
const GAME_REASON = /^[a-z0-9_]{1,32}$/;
const KIND_ID = /^[a-z][a-z0-9_]{0,39}$/;
const SETTINGS_KEYS: readonly string[] = ['minPeople', 'blipMs', 'idleMs', 'supportIdleMs', 'minCheckMs', 'settleMs', 'kinds', 'reasons', 'signals'];
const KIND_KEYS: readonly string[] = ['label'];

/** Is this a game id: 1 to 128 of A-Za-z0-9_.:- ? */
export const isGameId = (v: unknown): v is string => typeof v === 'string' && GAME_ID.test(v);
/** Is this a seat id or a vote id: 1 to 64 of A-Za-z0-9_.:- ? */
export const isGameRef = (v: unknown): v is string => typeof v === 'string' && GAME_REF.test(v);
/** Is this a reason code: `^[a-z0-9_]{1,32}$` ? */
export const isGameReason = (v: unknown): v is string => typeof v === 'string' && GAME_REASON.test(v);

/** One custom kind a game declares. The key in `kinds` is the id the game passes as `custom.id`. */
export interface GameKindSpec {
  /** What staff read: "{seat} was muted by the table". Plain text, 1 to 80 characters, no markup; `{seat}` and `{by}` are replaced by the seats' handles. */
  label: string;
}

export interface GameSettings {
  /** 1 to 20, default 2: a game with fewer people seated at `start` is not recorded. */
  minPeople?: number;
  /** 0 to 120 000 ms, default 15 000: a reconnect this soon after its disconnect is folded away and counted as a blip. */
  blipMs?: number;
  /** 10 000 to 600 000 ms, default 60 000: the table waiting on a seat this long or longer is an `idle` stretch (activity tracking, `cw.games.waiting`). */
  idleMs?: number;
  /**
   * `idleMs` to 3 600 000 ms, default 180 000 (or `idleMs` when that is longer): the target's idle stretches and time away must come to this much, in all, before the record supports an AFK report. Less than
   * this reads as unclear: most games hold one long think, and that is not going AFK.
   */
  supportIdleMs?: number;
  /** 60 000 to 3 600 000 ms, default 300 000: an activity check needs this much play of the target before it may say a report is not supported. */
  minCheckMs?: number;
  /**
   * 10 000 to 900 000 ms, default `supportIdleMs` + 30 000: how long a live activity check stays `pending` (an open wait or disconnect at the filing, or an engine that reports late) before a staff read settles it.
   */
  settleMs?: number;
  /** Code only. The custom event kinds the game may note (`{ kind: 'custom', id }`), at most 40, each id a lower-case slug. */
  kinds?: Record<string, GameKindSpec>;
  /** Code only. Words for reason codes: `{ abuse_chat: 'Abusive chat' }`. The hub shows a code that has no entry as the code with spaces. At most 100. */
  reasons?: Record<string, string>;
  /** Default true: the kit records the removal signals (`vote_removed`, `removal_vote_failed`, `host_removed`) from the events. */
  signals?: boolean;
}

/** The section with every field filled in. */
export interface ResolvedGames {
  minPeople: number;
  blipMs: number;
  idleMs: number;
  supportIdleMs: number;
  minCheckMs: number;
  settleMs: number;
  kinds: Readonly<Record<string, GameKindSpec>>;
  reasons: Readonly<Record<string, string>>;
  signals: boolean;
}

function fail(path: string, reason: string): never {
  throw new ProfileError(path, reason);
}

function isPlain(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function given(o: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  // defineProperty, so a `__proto__` key becomes a plain own key.
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function whole(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

/** Plain text on one line: no angle brackets (markup) and no control characters. */
function plainText(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= LABEL_MAX && v.trim() !== '' && !/[<>\p{C}\p{Zl}\p{Zp}]/u.test(v);
}

/** The declared spec of a custom kind, or undefined. Own properties only, so `constructor`, `toString` and `__proto__` are never found unless a game declared them. */
export function gameKindOf(kinds: Readonly<Record<string, GameKindSpec>>, id: unknown): GameKindSpec | undefined {
  return typeof id === 'string' && Object.hasOwn(kinds, id) ? kinds[id] : undefined;
}

/** The words for a reason code: the declared label, else the code with its underscores as spaces. */
export function gameReasonLabel(reasons: Readonly<Record<string, string>>, code: string): string {
  return Object.hasOwn(reasons, code) ? (reasons[code] as string) : code.replaceAll('_', ' ');
}

function resolveKinds(v: unknown, path: string): Record<string, GameKindSpec> {
  const out: Record<string, GameKindSpec> = Object.create(null) as Record<string, GameKindSpec>;
  if (v === undefined) return out;
  if (!isPlain(v)) return fail(path, 'must be an object of kinds');
  const ids = Object.keys(v);
  if (ids.length > GAME_KINDS_MAX) fail(path, `must declare at most ${GAME_KINDS_MAX} kinds`);
  for (const id of ids) {
    if (!KIND_ID.test(id)) fail(path, 'has a kind id that is not a lower-case slug of 1 to 40 letters, digits and _, starting with a letter');
  }
  for (const id of ids) {
    const p = `${path}.${id}`;
    const spec = v[id];
    if (!isPlain(spec)) return fail(p, 'must be an object with a label');
    for (const k of Object.keys(spec)) if (!KIND_KEYS.includes(k)) fail(`${p}.${k}`, 'is not a known setting');
    const label = given(spec, 'label');
    // `{seat}` and `{by}` are the only placeholders: any other brace is a mistake.
    if (!plainText(label) || /[{}]/.test(label.replaceAll('{seat}', '').replaceAll('{by}', ''))) {
      fail(`${p}.label`, `must be plain text of 1 to ${LABEL_MAX} characters, on one line, with no markup and no placeholder but {seat} and {by}`);
    }
    setOwn(out, id, { label });
  }
  return out;
}

function resolveReasons(v: unknown, path: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  if (v === undefined) return out;
  if (!isPlain(v)) return fail(path, 'must be an object of labels by reason code');
  const codes = Object.keys(v);
  if (codes.length > GAME_REASONS_MAX) fail(path, `must declare at most ${GAME_REASONS_MAX} reasons`);
  for (const code of codes) {
    if (!GAME_REASON.test(code)) fail(path, 'has a reason code that is not 1 to 32 lower-case letters, digits and _');
  }
  for (const code of codes) {
    const label = v[code];
    if (!plainText(label) || /[{}]/.test(label)) fail(`${path}.${code}`, `must be plain text of 1 to ${LABEL_MAX} characters, on one line, with no markup and no placeholder`);
    setOwn(out, code, label);
  }
  return out;
}

/**
 * A resolved section without the numbers that only follow from the others (`supportIdleMs` and `settleMs` at their defaults for its `idleMs`), so that an override of one moves the rest. A preset is
 * stored resolved: without this, a longer `idleMs` over it met the preset's own `settleMs` and was refused.
 */
export function withoutDerived(games: GameSettings): GameSettings {
  const { supportIdleMs, settleMs, ...rest } = games;
  const support = supportIdleMs === Math.max(GAME_SUPPORT_IDLE_MS_DEFAULT, games.idleMs ?? GAME_IDLE_MS_DEFAULT) ? undefined : supportIdleMs;
  const settle = settleMs === Math.min(SETTLE_MS_MAX, (supportIdleMs ?? GAME_SUPPORT_IDLE_MS_DEFAULT) + GAME_SETTLE_EXTRA_MS) ? undefined : settleMs;
  return { ...rest, ...(support === undefined ? {} : { supportIdleMs: support }), ...(settle === undefined ? {} : { settleMs: settle }) };
}

/**
 * Validate the `games` section and fill it in. Throws {@link ProfileError} naming the field (`games.kinds.muted.label`), never echoing the value. The result shares
 * nothing with the input, is deep-frozen, and resolving it again gives the same value. `undefined` is every default.
 */
export function resolveGames(input: GameSettings | undefined, path = 'games'): ResolvedGames {
  if (input !== undefined && !isPlain(input)) return fail(path, 'must be an object');
  const o = (input ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!SETTINGS_KEYS.includes(k)) fail(`${path}.${k}`, 'is not a known setting');
  const minPeople = given(o, 'minPeople');
  if (minPeople !== undefined && !whole(minPeople, 1, MIN_PEOPLE_MAX)) fail(`${path}.minPeople`, `must be a whole number from 1 to ${MIN_PEOPLE_MAX}`);
  const blipMs = given(o, 'blipMs');
  if (blipMs !== undefined && !whole(blipMs, 0, BLIP_MS_MAX)) fail(`${path}.blipMs`, `must be a whole number of milliseconds from 0 to ${BLIP_MS_MAX}`);
  const idleMs = given(o, 'idleMs');
  if (idleMs !== undefined && !whole(idleMs, IDLE_MS_MIN, IDLE_MS_MAX)) fail(`${path}.idleMs`, `must be a whole number of milliseconds from ${IDLE_MS_MIN} to ${IDLE_MS_MAX}`);
  const idleFloor = idleMs ?? GAME_IDLE_MS_DEFAULT;
  const supportIdleMs = given(o, 'supportIdleMs');
  if (supportIdleMs !== undefined && !whole(supportIdleMs, idleFloor, SUPPORT_IDLE_MS_MAX)) {
    fail(`${path}.supportIdleMs`, `must be a whole number of milliseconds from games.idleMs to ${SUPPORT_IDLE_MS_MAX}`);
  }
  const support = supportIdleMs ?? Math.max(GAME_SUPPORT_IDLE_MS_DEFAULT, idleFloor);
  const minCheckMs = given(o, 'minCheckMs');
  if (minCheckMs !== undefined && !whole(minCheckMs, MIN_CHECK_MS_MIN, MIN_CHECK_MS_MAX)) {
    fail(`${path}.minCheckMs`, `must be a whole number of milliseconds from ${MIN_CHECK_MS_MIN} to ${MIN_CHECK_MS_MAX}`);
  }
  const settleMs = given(o, 'settleMs');
  if (settleMs !== undefined && !whole(settleMs, SETTLE_MS_MIN, SETTLE_MS_MAX)) fail(`${path}.settleMs`, `must be a whole number of milliseconds from ${SETTLE_MS_MIN} to ${SETTLE_MS_MAX}`);
  // A check cannot settle before the wait it is waiting for can have reached `idleMs`: a settle window shorter than that would clear a player on a stretch that is still running.
  if (settleMs !== undefined && settleMs < idleFloor) fail(`${path}.settleMs`, 'must not be less than games.idleMs');
  const signals = given(o, 'signals');
  if (signals !== undefined && typeof signals !== 'boolean') fail(`${path}.signals`, 'must be true or false');
  const kinds = resolveKinds(given(o, 'kinds'), `${path}.kinds`);
  const reasons = resolveReasons(given(o, 'reasons'), `${path}.reasons`);
  return deepFreeze({
    minPeople: minPeople ?? GAME_MIN_PEOPLE_DEFAULT,
    blipMs: blipMs ?? GAME_BLIP_MS_DEFAULT,
    idleMs: idleFloor,
    supportIdleMs: support,
    minCheckMs: minCheckMs ?? GAME_MIN_CHECK_MS_DEFAULT,
    settleMs: settleMs ?? Math.min(SETTLE_MS_MAX, support + GAME_SETTLE_EXTRA_MS),
    kinds,
    reasons,
    signals: signals ?? true,
  });
}
