import { SETTLE_MODES } from '@chatwarden/core';
import type { SettleError, SettleLane, SettleMode, SettleResult } from '@chatwarden/core';
import { HttpError, ValidationError } from '../errors.js';
import type { ErrorCode } from '../errors.js';
import type { RouteTable } from '../router.js';
import type { AdminCall, AdminContext } from './context.js';
import { bodyObject } from './validate.js';

const ERRORS: Readonly<Record<SettleError, ErrorCode>> = { invalid: 'invalid_request', unavailable: 'settle_unavailable', not_ready: 'settle_not_ready' };
const LANES: readonly SettleLane[] = ['record', 'ai'];

/**
 * Automatic settling (staff only, 0.4.0).
 * - `GET /settle` (`policy.read`, audited `policy.view`): `cw.settle.status()` as it is: each lane's mode, whether it is paused, its counts and miss rate over the last 90 days and what it still lacks. No staff
 *   ref, no report id and no text.
 * - `POST /settle/:lane { mode }` and `POST /settle/:lane/resume` (the OWNER's, fixed in code: the `permissions` option cannot lower them), and `POST /settle/:lane/pause` (`ai.pause`, a senior's, lowerable).
 *   200 with the new status; 409 `settle_unavailable` (a lane the code did not set up, or one never turned on for a pause), 409 `settle_not_ready` (the `ai` lane's trial has not shown enough), 400 for a body
 *   that is not exactly `{ mode }`, 404 for a lane that does not exist. Each change leaves one `settle.set` audit row saying what was set.
 */
export function settleRoutes(ctx: AdminContext): RouteTable {
  const { cw } = ctx;

  const laneOf = (c: AdminCall): SettleLane => {
    const lane = LANES.find((l) => l === c.params.lane);
    if (lane === undefined) throw new HttpError('not_found');
    return lane;
  };
  const ownerOnly = (c: AdminCall): void => {
    if (c.authz.role !== 'owner') throw new HttpError('forbidden');
  };
  const answer = (c: AdminCall, res: SettleResult, what: string): { status: number; body: unknown } => {
    if (!res.ok) throw new HttpError(ERRORS[res.error]);
    // The change has committed: an audit failure is logged, never turned into an error.
    c.audit('settle.set', undefined, 'best-effort', { sections: ['reporting'], reason: what });
    return { status: 200, body: cw.settle.status() };
  };

  return {
    'GET /settle': ctx.secure('policy.read', (c) => {
      const status = cw.settle.status();
      c.audit('policy.view');
      return { status: 200, body: status };
    }),
    'POST /settle/:lane': ctx.secure('policy.read', (c) => {
      ownerOnly(c);
      const lane = laneOf(c);
      const body = bodyObject(c.req);
      if (Object.keys(body).some((k) => k !== 'mode')) throw new HttpError('forbidden_key');
      const mode = SETTLE_MODES.find((m): m is SettleMode => m === body.mode);
      if (mode === undefined) throw new ValidationError();
      return answer(c, cw.settle.set(lane, mode, c.authz.actor), `${lane}: ${mode}`);
    }),
    'POST /settle/:lane/pause': ctx.secure('ai.pause', (c) => {
      const lane = laneOf(c);
      return answer(c, cw.settle.pause(lane, c.authz.actor), `${lane}: paused`);
    }),
    'POST /settle/:lane/resume': ctx.secure('policy.read', (c) => {
      ownerOnly(c);
      const lane = laneOf(c);
      return answer(c, cw.settle.resume(lane, c.authz.actor), `${lane}: resumed`);
    }),
  };
}
