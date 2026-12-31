import { SANCTION_SOURCES } from '@chatwarden/core';
import type { Source } from '@chatwarden/core';
import { HttpError, NotFoundError, ValidationError } from '../errors.js';
import type { RouteTable } from '../router.js';
import { applySanction, checkDurationsOffered, checkScopedLimits, namedIn, needForSanction, parseSanction } from './apply.js';
import { gateCase } from './claims.js';
import { flagKey, handleFlags, latestHandle } from './handles.js';
import type { AdminContext } from './context.js';
import { bodyId, bodyObject, bodyTakeOver, bodyText, has, queryLimit } from './validate.js';

/**
 * Sanctions outside a report (staff only; every route is audited after it succeeds, the list as a read):
 * - `GET /sanctions?cursor&limit&source`: every person's sanctions, newest first, `{ items, next }` (`history.read`). Each
 *   item is the group's `SanctionGroupView` plus `person`, the canonical subject (a staff ref), and `handle`, the reported
 *   person's handle on the latest report filed against them (null when there is none, or it recorded no handle), and `handleFlagged: true`
 *   when the matcher flags that handle and `names.maskInHub` is on (else the key is absent). Built from the subject row
 *   only: never an IP row, hash or stored value. `limit` 1..200 (default 50, clamped), `cursor` is the previous `next`,
 *   `source` one of the sanction sources. A bad cursor, limit or source is 400 `invalid_query`. Audits `history.view` with no target, once
 *   per successful read, as the other list reads are (the same data per person is `GET /people/:ref/history`, which audits it with the
 *   person as target): a bulk read of every person's record leaves a trace. The audit row is required: if it cannot be written, the
 *   read fails (500) and returns nothing. A refused read (400, 403) writes no row.
 * - `POST /sanctions { subject, kind, durationMs, rule, gapNote?, includeIp?, reason?, takeOver? }`: apply one (`sanctions.apply`,
 *   and `sanctions.apply.ban_permanent` for a ban with `durationMs: null`). The actor is the authz actor and the source is
 *   always `moderator`. The player gets the notice a decision would send, in the same transaction (a note sends none). Audits `sanction.apply` with the group id. Another moderator's live claim on the person is 409
 *   `claimed` unless `takeOver: true` and the caller holds `claims.override` (audited as `case.takeover`, first); the claim then
 *   stays with the caller. Revoking is never held up by a claim.
 * - `POST /sanctions/:groupId/revoke { reason }`: revoke the whole group (`sanctions.revoke`). Audits `sanction.revoke`. A scoped caller revokes only a sanction from a report in their scope that is within their own
 *   limits (the kinds and the longest length they may apply): any other is 400 `invalid_sanction`, and nothing is revoked.
 * `durationMs` is required: a whole number of milliseconds up to the 365 day cap, or an explicit `null` (permanent).
 */
export function sanctionRoutes(ctx: AdminContext): RouteTable {
  const { cw } = ctx;
  return {
    'GET /sanctions': ctx.secure('history.read', (c) => {
      const { cursor, source } = c.req.query;
      const limit = queryLimit(c.req.query.limit);
      // Checked here as well as in the core, so a source is a 400 whatever the facade does with an odd value.
      if (source !== undefined && !(SANCTION_SOURCES as readonly string[]).includes(source)) throw new HttpError('invalid_query');
      // The facade checks the cursor (SanctionQueryError -> 400) and clamps the limit.
      const page = cw.sanctions.list({
        ...(cursor === undefined ? {} : { cursor }),
        ...(limit === undefined ? {} : { limit }),
        ...(source === undefined ? {} : { source: source as Source }),
        // A scoped caller lists only the sanctions that came from reports filed in their rooms.
        ...(c.scope === undefined ? {} : { scope: c.scope }),
      });
      // The name to show beside a person's tag: the handle on the latest report filed against them, one read per person on the page.
      const handles = new Map<string, string | null>();
      for (const { person } of page.items) {
        if (handles.has(person)) continue;
        handles.set(person, latestHandle(cw, person, c.scope));
      }
      const flagged = handleFlags(cw);
      const items = page.items.map((i) => ({ ...i, handle: handles.get(i.person) ?? null, ...flagKey(flagged, 'handleFlagged', handles.get(i.person)) }));
      c.audit('history.view');
      return { status: 200, body: { items, next: page.next } };
    }, { scoped: true }),

    'POST /sanctions': ctx.secure('sanctions.apply', async (c) => {
      const body = bodyObject(c.req);
      const sanction = parseSanction(body);
      const takeOver = bodyTakeOver(body);
      needForSanction(sanction.action, c.need);
      checkDurationsOffered(cw, [sanction.action]);
      // A scoped moderator applies a sanction only for a report in their scope (`reportId`), to a person that report names, and only within their limits. A report out of scope, none, an
      // unknown one and a person it does not name are all 404; the limits are 400 `invalid_sanction`, checked once the report is known to be theirs.
      let forReport: string | undefined;
      if (c.scope !== undefined) {
        if (!has(body, 'reportId')) throw new NotFoundError();
        const reportId = bodyId(body.reportId);
        const report = cw.reports.get(reportId, { scope: c.scope });
        if (report === null) throw new NotFoundError();
        checkScopedLimits([sanction.action], ctx.scopedLimits);
        if (!namedIn(report).has(sanction.action.subject)) throw new NotFoundError();
        forReport = reportId;
      }
      gateCase(ctx, c, sanction.action.subject, takeOver);
      // The actor is never from the body: the caller is who the auth hook says, and an admin route is always a moderator's.
      const done = await applySanction(cw, sanction, c.authz.actor, forReport);
      // The sanction is live: an audit failure is logged, never turned into an error.
      c.audit('sanction.apply', { type: 'sanction', ref: done.groupId }, 'best-effort');
      return { status: 200, body: { groupId: done.groupId, refCode: done.refCode } };
    }, { scoped: true }),

    'POST /sanctions/:groupId/revoke': ctx.secure('sanctions.revoke', async (c) => {
      const groupId = c.params.groupId as string;
      const body = bodyObject(c.req);
      const reason = bodyText(body.reason);
      if (reason.trim() === '') throw new ValidationError();
      // False: no such group, or it was revoked already; for a scoped caller also a sanction that did not come from a report in their scope.
      // A scoped caller revokes only a sanction they could have applied (their kinds and length limits): another is 400 `invalid_sanction` (the facade throws it, once the group is known to be in scope).
      const scoped = c.scope === undefined ? undefined : { scope: c.scope, within: { kinds: ctx.scopedLimits.kinds, maxDurationMs: ctx.scopedLimits.maxDurationMs } };
      if (!(await cw.sanctions.revoke(groupId, c.authz.actor, reason, scoped))) throw new NotFoundError();
      c.audit('sanction.revoke', { type: 'sanction', ref: groupId }, 'best-effort');
      return { status: 200, body: { ok: true } };
    }, { scoped: true }),
  };
}
