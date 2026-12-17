// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `retention` on a group (groups.json): how long the members' chats and files
 * are kept, as `services/retention/retentionPolicy.js` resolves it. Kept here,
 * free of service imports, so the group schema can use it.
 *
 * @module validators/groupRetentionSchema
 */
import { z } from 'zod';

/** Longest period a value may name, in days (100 years), as on the Limits page. */
export const MAX_RETENTION_DAYS = 36500;

/** Largest number of kept chats a group may name. */
export const MAX_GROUP_CHATS = 100000;

/** Longest a temporary chat may stay (`chats.temporaryRetentionHours`, chatPersistence.js). */
export const MAX_GROUP_TEMPORARY_HOURS = 720;

/**
 * The values a group can set, with their ranges.
 *
 * `unbounded`: the value 0 keeps things without limit and beats every number.
 * `capped`: the installation cap (`chats.groupRetentionMaxDays`) applies.
 */
export const GROUP_RETENTION_FIELDS = Object.freeze({
  keptChatsDays: Object.freeze({ min: 0, max: MAX_RETENTION_DAYS, unbounded: true, capped: true }),
  maxChats: Object.freeze({ min: 0, max: MAX_GROUP_CHATS, unbounded: true, capped: false }),
  temporaryChatsHours: Object.freeze({
    min: 1,
    max: MAX_GROUP_TEMPORARY_HOURS,
    unbounded: false,
    capped: false
  }),
  originalFilesDays: Object.freeze({
    min: 0,
    max: MAX_RETENTION_DAYS,
    unbounded: true,
    capped: true
  })
});

const intIn = ({ min, max }) => z.number().int().min(min).max(max);

export const groupRetentionSchema = z
  .object({
    keptChatsDays: intIn(GROUP_RETENTION_FIELDS.keptChatsDays).optional(),
    maxChats: intIn(GROUP_RETENTION_FIELDS.maxChats).optional(),
    temporaryChatsHours: intIn(GROUP_RETENTION_FIELDS.temporaryChatsHours).optional(),
    originalFilesDays: intIn(GROUP_RETENTION_FIELDS.originalFilesDays).optional()
  })
  .strict();

/**
 * Validate `retention` from the group editor and drop empty parts.
 *
 * @param {*} value - `null` (or an object without values) clears it
 * @returns {{ok: true, value: Object|null} | {ok: false, error: string}}
 */
export function parseGroupRetentionInput(value) {
  if (value === null) return { ok: true, value: null };
  const parsed = groupRetentionSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? '.' + issue.path.join('.') : '';
    return { ok: false, error: `Invalid retention${where}: ${issue?.message || 'invalid'}` };
  }
  const out = Object.fromEntries(
    Object.entries(parsed.data).filter(([, entry]) => entry !== undefined && entry !== null)
  );
  return { ok: true, value: Object.keys(out).length ? out : null };
}
