import { APPEAL_OUTCOMES, AUTOMATION_CODES, CONDUCT_LEVELS, isExplanationId, MAX_SANCTION_DURATION_MS, SANCTION_KIND_ORDER, SANCTION_KINDS } from '@chatwarden/core';
import type { AppealDecision, AppealOutcome, AutomationCode, ConductLevel, DecisionAction, RuleRef, SanctionKind } from '@chatwarden/core';
import { parseJson } from '../body.js';
import { HttpError, ValidationError } from '../errors.js';
import { REF_PARAM_RE } from '../router.js';
import type { KitRequest } from '../types.js';

// Shared by the staff routes. Every refusal is a fixed-message HttpError: nothing the client sent is echoed.

/** An id as the router accepts it in a path: the same charset and length. */
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The JSON body as a plain object. No body, bad JSON, an array, a string or `null` are 400 (the body cap is 413). */
export function bodyObject(req: KitRequest): Record<string, unknown> {
  const value = parseJson(req.rawBody);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError();
  return value as Record<string, unknown>;
}

/** The JSON body as a plain object, or an empty one when the request has no body. Bad JSON, an array, a string or `null` are 400. */
export function optionalBody(req: KitRequest): Record<string, unknown> {
  const value = parseJson(req.rawBody);
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError();
  return value as Record<string, unknown>;
}

/** A body `takeOver`: absent is false; otherwise it must be a boolean, else 400. */
export function bodyTakeOver(body: Record<string, unknown>): boolean {
  if (!Object.hasOwn(body, 'takeOver')) return false;
  if (typeof body.takeOver !== 'boolean') throw new ValidationError();
  return body.takeOver;
}

/** What `POST /reports/:id/urgent` takes: exactly `{ on: boolean }`, else 400 `invalid_request`. */
export function bodyUrgentOn(body: Record<string, unknown>): boolean {
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'on' || typeof body.on !== 'boolean') throw new ValidationError();
  return body.on;
}

/** What `POST /reports/:id/handoff` takes: nothing, or only `{ takeOver?: boolean }` (the claim gate's, like a decision's), else 400 `invalid_request`. */
export function bodyHandoff(body: Record<string, unknown>): { takeOver: boolean } {
  for (const key of Object.keys(body)) if (key !== 'takeOver') throw new ValidationError();
  return { takeOver: bodyTakeOver(body) };
}

/** What `POST /reports/dismiss-open` takes, checked for shape. */
export interface DismissOpenBody {
  scope: 'person' | 'reporter';
  ref: string;
  takeOver: boolean;
  dryRun: boolean;
}

/**
 * The body of a bulk dismissal: `{ scope: 'person' | 'reporter', ref, takeOver?, dryRun? }`. `takeOver` exists for the person
 * scope only (a sweep over a reporter's cases never takes a case over). A sweep always carries the standard reason, so there is
 * no `reason`. Any other key is 400 `forbidden_key`; any other shape is 400 `invalid_request`. The scope is checked first, so a
 * body with a bad scope is `invalid_request` whatever else it holds.
 */
export function bodyDismissOpen(body: Record<string, unknown>): DismissOpenBody {
  const scope = body.scope;
  if (scope !== 'person' && scope !== 'reporter') throw new ValidationError();
  const allowed = scope === 'person' ? ['scope', 'ref', 'takeOver', 'dryRun'] : ['scope', 'ref', 'dryRun'];
  if (Object.keys(body).some((k) => !allowed.includes(k))) throw new HttpError('forbidden_key');
  const ref = bodyId(body.ref);
  const takeOver = scope === 'person' ? bodyTakeOver(body) : false;
  let dryRun = false;
  if (has(body, 'dryRun')) {
    if (typeof body.dryRun !== 'boolean') throw new ValidationError();
    dryRun = body.dryRun;
  }
  return { scope, ref, takeOver, dryRun };
}

/** True when the object has this key of its own (a JSON body has no `undefined`, so a present key has a value). */
export const has = (o: Record<string, unknown>, key: string): boolean => Object.hasOwn(o, key);

/** A plain object (not an array, not null), or undefined. */
export const asObject = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** A query `limit`: absent is `undefined`; otherwise a whole number of at most nine digits, else 400 `invalid_query`. */
export function queryLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw)) throw new HttpError('invalid_query');
  return Number(raw);
}

const isLevel = (v: unknown): v is ConductLevel => typeof v === 'string' && (CONDUCT_LEVELS as readonly string[]).includes(v);

/** A query `level`: absent is null; otherwise a conduct level, else 400 `invalid_query`. */
export function queryLevel(raw: string | undefined): ConductLevel | null {
  if (raw === undefined) return null;
  if (!isLevel(raw)) throw new HttpError('invalid_query');
  return raw;
}

/** A body `level`: absent or null is null; otherwise a conduct level, else 400. */
export function bodyLevel(v: unknown): ConductLevel | null {
  if (v === undefined || v === null) return null;
  if (!isLevel(v)) throw new ValidationError();
  return v;
}

/** A Community Rule reference: a whole number from 1, or `'uncovered'`. Anything else is 400. */
export function bodyRule(v: unknown): RuleRef {
  if (v === 'uncovered') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) return v;
  throw new ValidationError();
}

/** A staff ref or other id: 1..64 characters of `A-Z a-z 0-9 _ -`, else 400. */
export function bodyId(v: unknown): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new ValidationError();
  return v;
}

/** What a decision body's `ai` echo carries: the read the moderator saw, whether they accepted its pre-fill in one click, and the form's conduct level. */
export interface AiEchoBody {
  readId: string;
  accepted: boolean;
  severity?: ConductLevel;
}

/**
 * The `ai` of a decision body: exactly `{ readId, accepted }` and optionally `severity` (a conduct level). `readId` is an id
 * (1..64 characters of `A-Z a-z 0-9 _ -`); an id that names no read is not an error here (the facade ignores it). Anything else
 * malformed, or any other key, is 400.
 */
export function bodyAiEcho(v: unknown): AiEchoBody {
  const o = asObject(v);
  if (o === undefined) throw new ValidationError();
  if (Object.keys(o).some((k) => k !== 'readId' && k !== 'accepted' && k !== 'severity')) throw new ValidationError();
  const readId = bodyId(o.readId);
  if (typeof o.accepted !== 'boolean') throw new ValidationError();
  if (!has(o, 'severity')) return { readId, accepted: o.accepted };
  if (!isLevel(o.severity)) throw new ValidationError();
  return { readId, accepted: o.accepted, severity: o.severity };
}

/** The longest free text a staff request may carry (a reason, an evidence note, a gap note before the core's own cap). */
export const MAX_TEXT = 2000;
/** The most excerpt lines a notice may quote per action (the facade's own cap). */
const MAX_LINE_IDS = 5;

/** A string of at most `max` characters, else 400. */
export const bodyText = (v: unknown, max = MAX_TEXT): string => {
  if (typeof v !== 'string' || v.length > max) throw new ValidationError();
  return v;
};

/**
 * One sanction action, checked for shape and cut down to the fields the facade reads. Rules and limits stay with the facade.
 * Shared by a decision's actions and by `POST /sanctions`, so the two cannot disagree on a duration or a permanent ban.
 */
export function parseAction(raw: unknown): DecisionAction {
  const a = asObject(raw);
  if (a === undefined) throw new ValidationError();
  const subject = bodyId(a.subject);
  const kind = a.kind;
  if (typeof kind !== 'string' || !(SANCTION_KINDS as readonly string[]).includes(kind)) throw new ValidationError();
  // Required, not defaulted: leaving a duration out must never turn a chat restriction or a ban into a permanent one.
  // Capped (as the facade caps it) so that `null` is the only permanent value and the ban_permanent check cannot be
  // sidestepped with a huge number.
  const durationMs = a.durationMs;
  if (
    durationMs !== null &&
    !(typeof durationMs === 'number' && Number.isSafeInteger(durationMs) && durationMs > 0 && durationMs <= MAX_SANCTION_DURATION_MS)
  ) {
    throw new ValidationError();
  }
  const action: DecisionAction = { subject, kind: kind as SanctionKind, durationMs, rule: bodyRule(a.rule) };
  if (has(a, 'gapNote')) action.gapNote = bodyText(a.gapNote);
  if (has(a, 'includeIp')) {
    if (typeof a.includeIp !== 'boolean') throw new ValidationError();
    action.includeIp = a.includeIp;
  }
  if (has(a, 'lineIds')) {
    const ids = a.lineIds;
    if (!Array.isArray(ids) || ids.length > MAX_LINE_IDS) throw new ValidationError();
    action.lineIds = ids.map((id) => bodyText(id, 64));
  }
  // What the player is told happened (0.4.0): an id of NOTICE_EXPLANATIONS, or null for none. A direct sanction sends no notice, so the facade ignores it there.
  if (has(a, 'explain')) {
    if (a.explain !== null && !isExplanationId(a.explain)) throw new ValidationError();
    action.explain = a.explain;
  }
  return action;
}

/** A query `state` of the "Acted by AI" list: absent is `all`; otherwise `shadow`, `active`, `confirmed`, `undone` or `all`, else 400 `invalid_query`. */
export function queryActionState(raw: string | undefined): 'shadow' | 'active' | 'confirmed' | 'undone' | 'all' {
  if (raw === undefined) return 'all';
  if (raw !== 'shadow' && raw !== 'active' && raw !== 'confirmed' && raw !== 'undone' && raw !== 'all') throw new HttpError('invalid_query');
  return raw;
}

/** The cursor of the list of AI actions for the last row of a page: base64url of `time:id` (the id is made of base64url characters, so the text is plain ASCII). */
export const actionCursorOf = (at: number, id: string): string => btoa(`${at}:${id}`).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

/** The cursor of the list: base64url of the creation time and the id of the last row of a page, `time:id`. Anything else is 400 `invalid_query`. */
export function queryActionCursor(raw: string | undefined): { at: number; id: string } | undefined {
  if (raw === undefined) return undefined;
  const text = ((): string => {
    try {
      return typeof raw === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(raw) ? atob(raw.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(raw.length / 4) * 4, '=')) : '';
    } catch {
      return '';
    }
  })();
  const sep = text.indexOf(':');
  const at = Number(text.slice(0, sep));
  if (sep < 1 || sep === text.length - 1 || !/^\d{1,16}$/.test(text.slice(0, sep)) || !Number.isSafeInteger(at)) throw new HttpError('invalid_query');
  return { at, id: text.slice(sep + 1) };
}

/** A query `status` of the appeals inbox: absent is `undefined` (the core's default, open); otherwise `open`, `decided` or `all`, else 400 `invalid_query`. */
export function queryAppealStatus(raw: string | undefined): 'open' | 'decided' | 'all' | undefined {
  if (raw === undefined) return undefined;
  if (raw !== 'open' && raw !== 'decided' && raw !== 'all') throw new HttpError('invalid_query');
  return raw;
}

/** A query `days` of the appeals numbers: absent is `undefined` (the core's default, 90); otherwise exactly `30`, `90` or `365`, else 400 `invalid_query`. */
export function queryAppealDays(raw: string | undefined): 30 | 90 | 365 | undefined {
  if (raw === undefined) return undefined;
  if (raw === '30') return 30;
  if (raw === '90') return 90;
  if (raw === '365') return 365;
  throw new HttpError('invalid_query');
}

/** The ruling a staff body carries: the outcome, the private reason and, for `reduce` only, the lighter outcome. */
export type AppealDecisionBody = Pick<AppealDecision, 'outcome' | 'reason' | 'to' | 'reasonCode'>;

/**
 * The body of `POST /appeals/:id/decide`: `{ outcome, reason, reasonCode?, to? }`. `outcome` is `uphold`, `reduce` or `revoke`; `reason` is text that is not
 * blank (the core keeps it to 500 characters); `reasonCode` (0.2.1) is a string, passed through for the core to check against the outcome (anything that is not a
 * string is 400 `invalid_request`); `to` is `{ kind, durationMs }` and is required for `reduce` and refused for the others.
 * Anything else is 400. The actor is never from the body. Whether `to` is lighter than the sanction is the core's to say.
 */
export function bodyAppealDecision(body: Record<string, unknown>): AppealDecisionBody {
  const outcome = body.outcome;
  if (typeof outcome !== 'string' || !(APPEAL_OUTCOMES as readonly string[]).includes(outcome)) throw new ValidationError();
  const reason = bodyText(body.reason);
  if (reason.trim() === '') throw new ValidationError();
  // A key that is there must be a string (null, a number and the rest are a malformed body); whether it fits the outcome is the core's to say.
  if (has(body, 'reasonCode') && typeof body.reasonCode !== 'string') throw new ValidationError();
  const code: Pick<AppealDecisionBody, 'reasonCode'> = has(body, 'reasonCode') ? { reasonCode: body.reasonCode as AppealDecisionBody['reasonCode'] } : {};
  if (outcome !== 'reduce') {
    if (has(body, 'to')) throw new ValidationError();
    return { outcome: outcome as AppealOutcome, reason, ...code };
  }
  const to = asObject(body.to);
  if (to === undefined) throw new ValidationError();
  const { kind, durationMs } = to;
  if (typeof kind !== 'string' || !(SANCTION_KIND_ORDER as readonly string[]).includes(kind)) throw new ValidationError();
  if (durationMs !== null && !(typeof durationMs === 'number' && Number.isSafeInteger(durationMs) && durationMs > 0 && durationMs <= MAX_SANCTION_DURATION_MS)) {
    throw new ValidationError();
  }
  return { outcome: 'reduce', reason, ...code, to: { kind: kind as 'warning' | 'chat' | 'area' | 'ban', durationMs } };
}

/** What `POST /people/:ref/rename` takes, checked for shape. */
export interface RenameBody {
  reason: string;
  rule: number;
  takeOver: boolean;
  /** The entity (a clan, guild, team) the rename is about, when it is not the player's own name. */
  entity: { kind: string; ref: string } | null;
}

/**
 * The body of `POST /people/:ref/rename`: `{ reason, rule, takeOver? }`. `reason` is text that is not blank (the core keeps it to 500 characters); `rule`
 * is required (a rename always cites a rule) and a whole number from 1 (the core checks that it is an active rule; `'uncovered'` is not one); `takeOver` a
 * boolean; `entity` (optional, null is none) is exactly `{ kind, ref }` for a rename of a clan, guild or team (a label is never sent). Anything else is 400.
 */
export function bodyRename(body: Record<string, unknown>): RenameBody {
  const reason = bodyText(body.reason);
  if (reason.trim() === '') throw new ValidationError();
  const takeOver = bodyTakeOver(body);
  const rule = body.rule;
  if (typeof rule !== 'number' || !Number.isSafeInteger(rule) || rule < 1) throw new ValidationError();
  return { reason, rule, takeOver, entity: bodyEntityRef(body.entity) };
}

const ENTITY_KIND = /^[a-z][a-z_]{0,23}$/;
const ENTITY_REF = /^[A-Za-z0-9_:-]{1,64}$/;

/** An entity a rename is about: exactly `{ kind, ref }` (the kit's grammar; a label is refused), or null for none. Anything else is 400. */
function bodyEntityRef(value: unknown): { kind: string; ref: string } | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new ValidationError();
  const keys = Object.keys(value);
  const { kind, ref } = value as Record<string, unknown>;
  if (keys.length !== 2 || !keys.includes('kind') || !keys.includes('ref')) throw new ValidationError();
  if (typeof kind !== 'string' || !ENTITY_KIND.test(kind) || typeof ref !== 'string' || !ENTITY_REF.test(ref)) throw new ValidationError();
  return { kind, ref };
}

/**
 * The `rename` of `POST /reports/:id/decide`: exactly `{ rule }`, a whole number from 1 (the core checks that it is an active rule). Any other
 * shape, or any other key, is 400. Where the decision's own reason, actor and person come from is the route's business, never this object's.
 */
export function bodyDecideRename(value: unknown): { rule: number } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError();
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'rule') throw new ValidationError();
  const rule = (value as { rule: unknown }).rule;
  if (typeof rule !== 'number' || !Number.isSafeInteger(rule) || rule < 1) throw new ValidationError();
  return { rule };
}

/** What `PUT /people/:id/automation` takes, checked for shape. */
export interface AutomationBody {
  allowed: boolean;
  code?: AutomationCode;
}

/** What the acting routes take: `{ confirm?, reason }`, and nothing else. `confirm` only on the steps that widen what the AI does. */
export interface ActingBody {
  confirm?: string;
  reason: string;
}

/** The body of `POST /ai/acting/...`: a `reason` (text), an optional `confirm` (text) when `withConfirm`; any other key is 400 `forbidden_key`, a wrong type 400 `invalid_request`. */
export function bodyActing(body: Record<string, unknown>, withConfirm: boolean): ActingBody {
  const allowed = withConfirm ? ['reason', 'confirm'] : ['reason'];
  if (Object.keys(body).some((k) => !allowed.includes(k))) throw new HttpError('forbidden_key');
  if (typeof body.reason !== 'string') throw new ValidationError();
  if (has(body, 'confirm') && typeof body.confirm !== 'string') throw new ValidationError();
  return { reason: body.reason, ...(typeof body.confirm === 'string' ? { confirm: body.confirm } : {}) };
}

/**
 * The body of `PUT /people/:id/automation`: `{ allowed: boolean, code? }`. `allowed: false` needs one of the closed reason codes; `allowed: true` takes no code.
 * Any other key (free text, an actor) is 400 `forbidden_key`; any other shape is 400 `invalid_request`.
 */
export function bodyAutomation(body: Record<string, unknown>): AutomationBody {
  if (Object.keys(body).some((k) => k !== 'allowed' && k !== 'code')) throw new HttpError('forbidden_key');
  if (typeof body.allowed !== 'boolean') throw new ValidationError();
  if (body.allowed) {
    if (has(body, 'code')) throw new ValidationError();
    return { allowed: true };
  }
  const code = body.code;
  if (typeof code !== 'string' || !(AUTOMATION_CODES as readonly string[]).includes(code)) throw new ValidationError();
  return { allowed: false, code: code as AutomationCode };
}

/** The longest room id a staff route takes, in characters. */
const ROOM_ID_MAX = 128;

/**
 * A `:room` param as the game's own id: 1 to 128 characters once decoded, and no control character (a NUL or a line break has no place in an id, in a log or in an audit ref). Anything else is 400
 * `invalid_request`, never a silent 404 (the router only checks it is some text).
 */
export function roomParam(v: unknown): string {
  // eslint-disable-next-line no-control-regex -- a control character is exactly what is refused
  if (typeof v !== 'string' || v.length < 1 || v.length > ROOM_ID_MAX || /[\u0000-\u001f\u007f]/.test(v)) throw new ValidationError();
  return v;
}

/** A `:line` param: the kit's own line number, as the router already checked it (a token), else 400. */
export function lineParam(v: unknown): string {
  return bodyId(v);
}

/** A room mode: `normal`, `locked` or `emergency`, else 400 `invalid_mode`. */
export function bodyMode(v: unknown): 'normal' | 'locked' | 'emergency' {
  if (v === 'normal' || v === 'locked' || v === 'emergency') return v;
  throw new HttpError('invalid_mode');
}

/** How long a mode lasts, in ms: absent is the profile's default; otherwise a whole number from 60 000 to 86 400 000, else 400 `invalid_value`. */
export function bodyForMs(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 60_000 || v > 86_400_000) throw new HttpError('invalid_value');
  return v;
}

/** What `POST /rooms/:room/mode` takes: `{ mode, forMs? }` and nothing else (a bad mode is 400 `invalid_mode`, a bad length 400 `invalid_value`, any other key or shape 400 `invalid_request`). */
export function bodyRoomMode(body: Record<string, unknown>): { mode: 'normal' | 'locked' | 'emergency'; forMs?: number } {
  for (const key of Object.keys(body)) if (key !== 'mode' && key !== 'forMs') throw new ValidationError();
  const mode = bodyMode(body.mode);
  if (!has(body, 'forMs')) return { mode };
  return { mode, forMs: bodyForMs(body.forMs) };
}

/** What `POST /rooms/:room/lines/:line/retract` takes: nothing, or only `{ allFromAuthor?: boolean }`, else 400 `invalid_request`. */
export function bodyRetract(body: Record<string, unknown>): { allFromAuthor: boolean } {
  for (const key of Object.keys(body)) if (key !== 'allFromAuthor') throw new ValidationError();
  if (!has(body, 'allFromAuthor')) return { allFromAuthor: false };
  if (typeof body.allFromAuthor !== 'boolean') throw new ValidationError();
  return { allFromAuthor: body.allFromAuthor };
}

/** The most games a game list returns (the core's own cap), and what it returns when `limit` is absent. */
export const GAME_LIST_MAX = 100;
export const GAME_LIST_DEFAULT = 50;

/** What a game list query asks for, validated. */
export interface GameQuery {
  room?: string;
  person?: string;
  from?: number;
  to?: number;
  limit: number;
}

/** A query time: absent is `undefined`; otherwise 1 to 16 digits that are a safe whole number of epoch milliseconds, else 400 `invalid_query`. */
function queryTime(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !/^\d{1,16}$/.test(raw)) throw new HttpError('invalid_query');
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new HttpError('invalid_query');
  return value;
}

/** A game list `limit`: absent is 50; otherwise a whole number from 1, held to 100 (a bigger one is not refused), else 400 `invalid_query`. */
function queryGameLimit(raw: string | undefined): number {
  const limit = queryLimit(raw);
  if (limit === undefined) return GAME_LIST_DEFAULT;
  if (limit < 1) throw new HttpError('invalid_query');
  return Math.min(limit, GAME_LIST_MAX);
}

/**
 * The query of the game lookups: `room` (a room id, 1 to 128 characters and no control character), `person` (a staff ref, the router's `REF_PARAM_RE`: 1 to 64 of `A-Z a-z 0-9 _ . : -`, never only dots), `from` and `to` (epoch ms,
 * inclusive bounds on the start time, `from` not after `to`) and `limit` (1 to 100, default 50). Anything else is 400 `invalid_query`; a key that is not one of these is ignored. `withRoomAndPerson: false` is for the
 * route that already has its person in the path: `room` and `person` are then not read.
 */
export function queryGames(query: Record<string, string | undefined>, withRoomAndPerson = true): GameQuery {
  const out: GameQuery = { limit: queryGameLimit(query.limit) };
  if (withRoomAndPerson) {
    const room = query.room;
    // eslint-disable-next-line no-control-regex -- a control character is exactly what is refused
    if (room !== undefined && (typeof room !== 'string' || room.length < 1 || room.length > ROOM_ID_MAX || /[\u0000-\u001f\u007f]/.test(room))) throw new HttpError('invalid_query');
    if (room !== undefined) out.room = room;
    const person = query.person;
    if (person !== undefined && (typeof person !== 'string' || !REF_PARAM_RE.test(person))) throw new HttpError('invalid_query');
    if (person !== undefined) out.person = person;
  }
  const from = queryTime(query.from);
  const to = queryTime(query.to);
  if (from !== undefined && to !== undefined && from > to) throw new HttpError('invalid_query');
  if (from !== undefined) out.from = from;
  if (to !== undefined) out.to = to;
  return out;
}
