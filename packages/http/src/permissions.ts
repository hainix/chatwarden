import { ROLES } from '@chatwarden/core';
import type { Role } from '@chatwarden/core';

/** The things a staff member may be allowed to do. */
export const PERMISSION_KEYS = [
  'reports.read',
  'reports.decide',
  'reports.decide.bulk',
  'sanctions.apply',
  'sanctions.apply.ban_permanent',
  'sanctions.revoke',
  'history.read',
  'blocked.read',
  'gaps.read',
  'gaps.close',
  'terms.read',
  'terms.write',
  'policy.read',
  'policy.write',
  'audit.read',
  'claims.override',
  'reasons.read',
  'reasons.write',
  'settings',
  'appeals.read',
  'appeals.decide',
  'ai.review',
  'ai.pause',
  'automation.write',
  'filters.read',
  'legal.hold',
  'reports.urgent',
  'reports.handoff',
  'reports.comment',
  'reports.escalate',
  'insights.read',
  'rooms.read',
  'rooms.manage',
  'games.view',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

/** The role each permission needs, as a whole map. */
export type Permissions = Readonly<Record<PermissionKey, Role>>;

/**
 * The minimum role for each action. `terms.write` is `moderator` on purpose (the Moxgate decision). `policy.write` (edit the
 * moderation profile: the lengths offered, the ladder, the repeat rule) is `owner`: it changes what every moderator is suggested.
 * `reports.decide.bulk` (dismiss all open reports about one person, or from one reporter, in one confirmed action) is `moderator`: the
 * same people may already dismiss each report one by one. An adopter who wants a sweep to be a senior's can raise it.
 * `appeals.read` (the inbox, one appeal and the numbers) is `moderator`; `appeals.decide` (uphold, reduce or revoke) is `senior`. A small
 * team whose people are all moderators lowers it: `permissions: { 'appeals.decide': 'moderator' }`.
 * AI levels 3 and 4 (0.1.13): `automation.write` (mark a person "do not automate", or clear the mark) is `senior`. `ai.review` (confirm or undo what
 * the AI did) is `moderator` and `ai.pause` (pause the AI's acting) is `senior`: `ai.pause` is used from 0.1.14 by `POST /ai/acting/pause`, `ai.review` is used from 0.1.14 by `GET /ai/actions` and, in the acting release, by confirming or undoing what the AI did.
 * Starting, stopping and undoing the AI's acting are not permissions at all: they are the owner's, fixed in code.
 * Legal hold (0.2.0): `legal.hold` (hold one report so no purge and no erase reaches it) is `senior`. Releasing a hold, downloading an evidence bundle, and finding, exporting and
 * erasing a person's data are the owner's, fixed in code like the AI's acting steps: they are not keys, so no override can lower them.
 * Chat filters (0.2.0): `filters.read` (the counts, the test box and the dry run over recent lines: reads and tries, never writes) is `moderator`. Editing the filters is the profile's `policy.write`, the owner's.
 * The urgent lane, the desk and the rooms (0.2.0): `reports.urgent` (mark a report urgent or not), `reports.handoff` (mark it passed to the game's safety team), `reports.comment`
 * (the staff thread), `reports.escalate` (ask for a second look), `insights.read` (the Insights page), `rooms.read` (the rooms list) and `rooms.manage` (lock a room, take a line
 * back) are all `moderator`. Raise any of them with the `permissions` option; a team that wants room control to be a senior's sets `{ 'rooms.manage': 'senior' }`.
 * Game records (0.4.0): `games.view` (the game lookup, one game's record and the chat it kept, and a person's recent games) is `moderator`, the level that may read a report's transcript. A team that keeps the
 * records for seniors sets `{ 'games.view': 'senior' }`. A list of games by person also needs `history.read` (it reads that person's history and is audited `history.view`).
 */
export const PERMISSIONS: Permissions = Object.freeze({
  'reports.read': 'moderator',
  'reports.decide': 'moderator',
  'reports.decide.bulk': 'moderator',
  'sanctions.apply': 'moderator',
  'sanctions.apply.ban_permanent': 'senior',
  'sanctions.revoke': 'moderator',
  'history.read': 'moderator',
  'blocked.read': 'moderator',
  'gaps.read': 'moderator',
  'gaps.close': 'owner',
  'terms.read': 'moderator',
  'terms.write': 'moderator',
  'policy.read': 'moderator',
  'policy.write': 'owner',
  'audit.read': 'senior',
  'claims.override': 'senior',
  'reasons.read': 'moderator',
  'reasons.write': 'senior',
  settings: 'owner',
  'appeals.read': 'moderator',
  'appeals.decide': 'senior',
  'ai.review': 'moderator',
  'ai.pause': 'senior',
  'automation.write': 'senior',
  'filters.read': 'moderator',
  'legal.hold': 'senior',
  'reports.urgent': 'moderator',
  'reports.handoff': 'moderator',
  'reports.comment': 'moderator',
  'reports.escalate': 'moderator',
  'insights.read': 'moderator',
  'rooms.read': 'moderator',
  'rooms.manage': 'moderator',
  'games.view': 'moderator',
});

const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);
const isPermissionKey = (v: string): v is PermissionKey => (PERMISSION_KEYS as readonly string[]).includes(v);

/** True when `actual` is `required` or higher (`moderator` < `senior` < `owner`). A value that is not a role is never enough. */
export function roleAtLeast(actual: Role, required: Role): boolean {
  if (!isRole(actual) || !isRole(required)) return false;
  return ROLES.indexOf(actual) >= ROLES.indexOf(required);
}

/**
 * The defaults with the adopter's overrides applied, validated: every key must be a known permission and every value a
 * role. Throws `RangeError` at creation, naming the key and never the value. Returns a frozen copy.
 */
export function resolvePermissions(overrides?: Partial<Record<PermissionKey, Role | undefined>>): Permissions {
  if (overrides !== undefined && (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides))) {
    throw new RangeError('permissions must be an object');
  }
  const out: Record<PermissionKey, Role> = { ...PERMISSIONS };
  for (const key of Object.keys(overrides ?? {})) {
    if (!isPermissionKey(key)) throw new RangeError(`permissions: unknown permission "${key}"`);
    const value = (overrides as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (!isRole(value)) throw new RangeError(`permissions.${key} must be one of ${ROLES.join(', ')}`);
    out[key] = value;
  }
  return Object.freeze(out);
}
