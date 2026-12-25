import {
  AuditQueryError,
  errorClass,
  ExcerptError,
  ProfileError,
  ReportQueryError,
  ReasonError,
  RulesError,
  safeWarn,
  SanctionError,
  SanctionQueryError,
  StoreCapabilityError,
} from '@chatwarden/core';
import type { Logger } from '@chatwarden/core';
import type { KitResponse } from './types.js';

/** Every error the API answers with, by code. The status and the message are fixed per code and never echo input. */
const TABLE = {
  invalid_request: { status: 400, message: 'The request is not valid.' },
  invalid_json: { status: 400, message: 'The request body is not valid JSON.' },
  forbidden_key: { status: 400, message: 'The request body contains a key that is not allowed.' },
  invalid_query: { status: 400, message: 'The query is not valid.' },
  invalid_value: { status: 400, message: 'A value is out of range.' },
  invalid_profile: { status: 400, message: 'The moderation profile is not valid.' },
  invalid_filters: { status: 400, message: 'The chat filter settings are not valid.' },
  invalid_sanction: { status: 400, message: 'The sanction is not valid.' },
  invalid_rules: { status: 400, message: 'The rules are not valid.' },
  invalid_excerpt: { status: 400, message: 'The excerpt is not valid.' },
  invalid_mode: { status: 400, message: 'The room mode is not valid.' },
  invalid_term: { status: 400, message: 'The term change was refused.' },
  invalid_gap_ref: { status: 400, message: 'The rule reference for this gap is not valid.' },
  confirm_mismatch: { status: 400, message: 'The confirmation does not match the person.' },
  invalid_idempotency_key: { status: 400, message: 'The idempotency key is missing or not valid.' },
  invalid_statement: { status: 400, message: 'The statement is not valid.' },
  duration_not_offered: { status: 400, message: 'That length is not one of the lengths offered.' },
  unauthorized: { status: 401, message: 'Authentication is required.' },
  forbidden: { status: 403, message: 'You do not have permission to do this.' },
  not_found: { status: 404, message: 'Not found.' },
  method_not_allowed: { status: 405, message: 'Method not allowed.' },
  request_timeout: { status: 408, message: 'The request body did not arrive in time.' },
  already_decided: { status: 409, message: 'The report has already been decided.' },
  already_held: { status: 409, message: 'This report is already held.' },
  comment_limit: { status: 409, message: 'This report already holds as many comments as it can.' },
  already_appealed: { status: 409, message: 'This has already been appealed.' },
  invalid_reason: { status: 400, message: 'That reason does not fit the decision.' },
  same_decider: { status: 409, message: 'The person who made the decision cannot decide its appeal.' },
  gone: { status: 409, message: 'The sanction this appeal was about is gone.' },
  not_shareable: { status: 409, message: 'This term cannot be shared.' },
  not_reportable: { status: 409, message: 'Only a term of the community list can be reported.' },
  nothing_to_apply: { status: 409, message: 'There is no verified community list to apply.' },
  apply_refused: { status: 409, message: 'The community list could not be applied; nothing was changed.' },
  pending_rename: { status: 409, message: 'A rename is already waiting for this player.' },
  conflict: { status: 409, message: 'The settings changed since you loaded them.' },
  claimed: { status: 409, message: 'Another moderator is handling this case.' },
  ai_off: { status: 409, message: 'The AI is not reading reports.' },
  ai_final: { status: 409, message: 'The AI has no more to try for this report.' },
  acting_unavailable: { status: 409, message: 'The AI cannot act in this setup.' },
  no_appeals: { status: 409, message: 'In-kit appeals must be enabled before the AI can act.' },
  ai_level: { status: 409, message: 'The AI must be recommending (level 2) first.' },
  too_early: { status: 409, message: 'Shadow mode has not run long enough yet.' },
  wrong_state: { status: 409, message: 'The AI is not in a state this step starts from.' },
  not_settled: { status: 409, message: 'This report was not settled automatically.' },
  settle_unavailable: { status: 409, message: 'This kind of automatic settling is not set up.' },
  settle_not_ready: { status: 409, message: 'The trial has not shown enough yet.' },
  in_progress: { status: 409, message: 'A request with this idempotency key is still being processed.' },
  idempotency_mismatch: { status: 409, message: 'This idempotency key was used with a different request.' },
  payload_too_large: { status: 413, message: 'The request body is too large.' },
  share_refused: { status: 422, message: 'The community list did not take this term.' },
  rate_limited: { status: 429, message: 'Too many requests. Try again later.' },
  ai_budget: { status: 429, message: 'The AI has reached its limit for today.' },
  not_supported: { status: 501, message: 'The store behind this server does not support this.' },
  share_unavailable: { status: 502, message: 'The community list could not be reached.' },
  ai_unavailable: { status: 503, message: 'The AI cannot be called right now.' },
} as const;

export type ErrorCode = keyof typeof TABLE;

/** An error with a fixed status, code and message. Handlers throw these; {@link withErrors} turns them into responses. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /** Response headers to send with the error. A `method_not_allowed` always carries `allow` (empty when none given). */
  readonly headers: Readonly<Record<string, string>> | undefined;
  constructor(code: ErrorCode, headers?: Record<string, string>) {
    super(TABLE[code].message);
    this.name = 'HttpError';
    this.code = code;
    this.status = TABLE[code].status;
    this.headers = headers === undefined ? undefined : { ...headers };
  }
}

/** The request is well formed but its content is not acceptable. 400 `invalid_request`. */
export class ValidationError extends HttpError {
  constructor() {
    super('invalid_request');
    this.name = 'ValidationError';
  }
}

/**
 * A policy layer the kit refuses. 400 `invalid_profile`, and the body also carries `path`, the field in the layer that is not
 * acceptable (`layer.profanity`, `layer.ladder[2].high.durationMs`): a path in the layer the client sent, never a value.
 */
export class LayerInvalidError extends HttpError {
  readonly path: string;
  constructor(path: string) {
    super('invalid_profile');
    this.name = 'LayerInvalidError';
    this.path = path;
  }
}

/**
 * Chat filter settings the kit refuses (a `candidate` of `POST /filters/test` or `/filters/check`). 400 `invalid_filters`, and the body also carries
 * `path`, the field in the candidate that is not acceptable (`candidate.links.action`): a path in what the client sent, never a value.
 */
export class FiltersInvalidError extends HttpError {
  readonly path: string;
  constructor(path: string) {
    super('invalid_filters');
    this.name = 'FiltersInvalidError';
    this.path = path;
  }
}

/**
 * The AI cannot be called right now (its breaker is open, or the minute's calls are used). 503 `ai_unavailable`; the body also carries
 * `retryAfterMs`, how long to wait, and the `retry-after` header the same in whole seconds.
 */
export class AiUnavailableError extends HttpError {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super('ai_unavailable');
    this.name = 'AiUnavailableError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** The id the request names does not exist. 404 `not_found`. */
export class NotFoundError extends HttpError {
  constructor() {
    super('not_found');
    this.name = 'NotFoundError';
  }
}

/**
 * Another moderator holds the case. 409 `claimed`, and the body also carries who and until when (`{ error, message, by,
 * until }`): the claim's holder is a staff actor and `until` the epoch ms it lapses, both for staff only.
 */
export class ClaimedError extends HttpError {
  readonly by: string;
  readonly until: number;
  constructor(claim: { by: string; until: number }) {
    super('claimed');
    this.name = 'ClaimedError';
    this.by = claim.by;
    this.until = claim.until;
  }
}

/** The fixed response for a code. `extra` adds fields after `error` and `message` (only {@link ClaimedError} uses it). */
export function errorResponse(code: ErrorCode, headers?: Record<string, string>, extra?: Record<string, unknown>): KitResponse {
  const { status, message } = TABLE[code];
  const res: KitResponse = { status, body: { error: code, message, ...extra } };
  // A 405 must carry `allow` (RFC 9110); an empty one means "no method is allowed here".
  if (code === 'method_not_allowed') res.headers = { allow: '', ...headers };
  else if (headers !== undefined) res.headers = { ...headers };
  return res;
}

const codeFor = (err: unknown): ErrorCode | null => {
  if (err instanceof HttpError) return err.code;
  if (err instanceof ReportQueryError || err instanceof AuditQueryError || err instanceof SanctionQueryError) return 'invalid_query';
  if (err instanceof ProfileError) return 'invalid_profile';
  if (err instanceof SanctionError) return 'invalid_sanction';
  if (err instanceof RulesError) return 'invalid_rules';
  if (err instanceof ExcerptError) return 'invalid_excerpt';
  if (err instanceof ReasonError) return err.field === 'limit' ? 'invalid_value' : 'invalid_request';
  if (err instanceof RangeError) return 'invalid_value';
  // A call that needs an optional store method the store lacks (the urgent lane over an older custom store): the store cannot do it, which is not a bug in the request or the kit.
  if (err instanceof StoreCapabilityError) return 'not_supported';
  return null;
};

/**
 * Wrap a handler so that nothing it throws (or rejects with) escapes:
 * - a validation-type error (`ReportQueryError`, `AuditQueryError`, `SanctionQueryError`, `RangeError`, `ProfileError`, `SanctionError`,
 *   `RulesError`, `ExcerptError`, `ReasonError`, `ValidationError`) -> 400
 * - `StoreCapabilityError` -> 501 `not_supported` (a store without the methods the call needs; the missing names are in the startup warning, not the body)
 * - `ClaimedError` -> 409 `claimed`, whose body also names the holder (`by`) and when the claim lapses (`until`)
 * - `NotFoundError` -> 404; `HttpError` -> its own status and headers (401, 403, 413, ...); a `RangeError` is
 *   also logged, class only
 * - anything else -> 500 `{ error: 'internal' }`, logged with the error class only.
 * The body is always `{ error: <code>, message: <fixed text> }`; no input and no error message is echoed.
 */
export function withErrors<A extends unknown[]>(
  handler: (...args: A) => KitResponse | Promise<KitResponse>,
  logger?: Logger,
): (...args: A) => Promise<KitResponse> {
  return async (...args: A): Promise<KitResponse> => {
    try {
      return await handler(...args);
    } catch (err) {
      const code = codeFor(err);
      if (err instanceof ClaimedError) return errorResponse('claimed', undefined, { by: err.by, until: err.until });
      if (err instanceof LayerInvalidError) return errorResponse('invalid_profile', undefined, { path: err.path });
      if (err instanceof FiltersInvalidError) return errorResponse('invalid_filters', undefined, { path: err.path });
      if (err instanceof AiUnavailableError) {
        return errorResponse('ai_unavailable', { 'retry-after': String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))) }, { retryAfterMs: err.retryAfterMs });
      }
      if (err instanceof HttpError) return errorResponse(err.code, err.headers === undefined ? undefined : { ...err.headers });
      if (code !== null) {
        // A RangeError is a 400 by contract, but an engine RangeError (stack overflow, invalid array length) looks the
        // same; log the class (never the message) so the two can be told apart.
        if (err instanceof RangeError) safeWarn(logger, 'chatwarden.http_range_error', { error: err.name });
        return errorResponse(code);
      }
      safeWarn(logger, 'chatwarden.http_error', { error: errorClass(err) });
      return { status: 500, body: { error: 'internal' } };
    }
  };
}
