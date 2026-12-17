// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How long one person's chats and files are kept: the installation's values
 * from Admin → Limits & retention, changed by the person's groups.
 *
 * A group can set any of four values under `retention` in groups.json:
 *
 *   - `keptChatsDays`        days a kept chat stays after its last message; 0 keeps it forever
 *   - `maxChats`             kept chats per person; 0 puts no cap on it
 *   - `temporaryChatsHours`  hours a temporary chat stays (1 to 720)
 *   - `originalFilesDays`    days the original of an uploaded file stays; 0 keeps it as long as its chat
 *
 * A group without a value is neutral. A group without its own value takes the
 * longest of its parents' (`inherits`). Across the person's groups that set a
 * value, the one that keeps things longest counts: forever, no cap or "as long
 * as the chat" beats every number (decided by the product owner, 2026-12-17).
 * When no group sets it, the installation value counts.
 *
 * An installation can cap what groups may set: `chats.groupRetentionMaxDays`
 * (days, absent or 0 means no cap) limits the kept-chat and original-file
 * periods a group gives, "forever" included. It does not change the
 * installation's own values.
 *
 * Nothing changes until an admin sets a group value: without one, every person
 * gets exactly the installation values, as before.
 *
 * @module services/retention/retentionPolicy
 */
import {
  DEFAULT_CHAT_RETENTION_DAYS,
  DEFAULT_MAX_CHATS_PER_USER,
  chatRetentionSettings
} from '../chat/chatPersistence.js';
import {
  GROUP_RETENTION_FIELDS,
  MAX_RETENTION_DAYS
} from '../../validators/groupRetentionSchema.js';
import { chatFileSettings } from '../chatFiles/chatFilePolicy.js';
import { enhanceUserGroups } from '../../utils/authorization.js';

/** A users.json record that signs in with a password (a local user). */
function isLocalRecord(record) {
  const authMethods = record?.authMethods;
  return Array.isArray(authMethods)
    ? authMethods.includes('local')
    : typeof record?.passwordHash === 'string';
}

/** A local user's groups now, worked out the way the local sign-in does. */
function currentLocalGroups(record, authConfig) {
  const manual = Array.isArray(record?.internalGroups)
    ? record.internalGroups.filter(group => typeof group === 'string')
    : ['users'];
  return enhanceUserGroups({ id: record?.id, groups: manual }, authConfig || {}).groups;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export { GROUP_RETENTION_FIELDS, MAX_RETENTION_DAYS };
export { groupRetentionSchema } from '../../validators/groupRetentionSchema.js';

function own(obj, key) {
  return obj && typeof obj === 'object' && !UNSAFE_KEYS.has(key) && Object.hasOwn(obj, key)
    ? obj[key]
    : undefined;
}

/** A group's own value for `field`, or undefined when it sets none (or a wrong one). */
function ownValue(group, field) {
  const value = own(own(group, 'retention'), field);
  const rule = GROUP_RETENTION_FIELDS[field];
  if (!Number.isInteger(value) || value < rule.min || value > rule.max) return undefined;
  return value;
}

/** Whether `a` keeps things longer than `b` (0 is unbounded where the field allows it). */
function keepsLonger(field, a, b) {
  if (GROUP_RETENTION_FIELDS[field].unbounded) {
    if (a === 0) return b !== 0;
    if (b === 0) return false;
  }
  return a > b;
}

/**
 * The value a group gives — its own, else the longest of its parents' — with
 * the group it was set on; undefined when none.
 *
 * @returns {{value: number, groupId: string}|undefined}
 */
function groupEntry(groups, groupId, field, memo = new Map(), seen = new Set()) {
  if (seen.has(groupId)) return undefined;
  // Each group is worked out once per field, however many paths reach it.
  const key = `${field}\u0000${groupId}`;
  if (memo.has(key)) return memo.get(key);
  seen.add(groupId);
  const group = own(groups, groupId);
  let best;
  if (group && group.enabled !== false) {
    const value = ownValue(group, field);
    if (value === undefined) {
      for (const parent of Array.isArray(group.inherits) ? group.inherits : []) {
        const inherited = groupEntry(groups, parent, field, memo, new Set(seen));
        if (inherited && (!best || keepsLonger(field, inherited.value, best.value))) {
          best = inherited;
        }
      }
    } else {
      best = { value, groupId };
    }
  }
  memo.set(key, best);
  return best;
}

/** The installation cap on group periods in days, or null when there is none. */
export function groupRetentionCapDays(platform) {
  const cap = Number(platform?.chats?.groupRetentionMaxDays);
  return Number.isInteger(cap) && cap > 0 ? Math.min(cap, MAX_RETENTION_DAYS) : null;
}

/**
 * The installation's own values, in the shape the groups use.
 *
 * @param {Object} platform - platform.json
 * @returns {{keptChatsDays: number, maxChats: number, temporaryChatsHours: number, originalFilesDays: number}}
 */
export function installationRetention(platform) {
  const chats = chatRetentionSettings(platform || {});
  const files = chatFileSettings(platform || {});
  const days = Number.isFinite(chats.retentionDays)
    ? chats.retentionDays
    : DEFAULT_CHAT_RETENTION_DAYS;
  const max = Number.isFinite(chats.maxChatsPerUser)
    ? chats.maxChatsPerUser
    : DEFAULT_MAX_CHATS_PER_USER;
  return {
    // As configured: the installation may keep chats for part of a day.
    keptChatsDays: days > 0 ? days : 0,
    maxChats: max > 0 ? Math.floor(max) : 0,
    temporaryChatsHours: chats.temporaryRetentionHours,
    originalFilesDays: Math.max(files.originalRetentionDays, 0) || 0
  };
}

/**
 * Whether any enabled group sets a retention value. Without one, every person
 * gets the installation values and a sweep needs no per-person work.
 *
 * @param {Object} groups - `groups.json` → `groups`
 * @returns {boolean}
 */
export function hasGroupRetention(groups) {
  return Object.entries(groups || {}).some(
    ([id, group]) =>
      !UNSAFE_KEYS.has(id) &&
      group?.enabled !== false &&
      Object.keys(GROUP_RETENTION_FIELDS).some(field => ownValue(group, field) !== undefined)
  );
}

/** Strings only, without duplicates. */
const stringsOf = value =>
  Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string'))] : [];

/** Of the person's groups, the entry that keeps `field` longest, or undefined. */
function longestEntry(groupIds, groups, field, memo) {
  let best;
  for (const groupId of groupIds) {
    const entry = groupEntry(groups, groupId, field, memo);
    if (entry && (!best || keepsLonger(field, entry.value, best.value))) best = entry;
  }
  return best;
}

/**
 * The retention values one person gets, each with where it comes from.
 *
 * @param {Object} options
 * @param {string[]} options.groupIds - The person's groups
 * @param {Object} options.groups - `groups.json` → `groups`
 * @param {Object} options.platform - platform.json
 * @returns {Record<string, {value: number, source: string, groupId: (string|null), capped: boolean}>}
 *   Per field: the value (0 as above), `source` `installation` or `group`,
 *   the group it was set on, and whether the installation cap shortened it.
 */
export function resolveRetention({
  groupIds = [],
  groups = {},
  platform = {},
  memo = new Map()
} = {}) {
  const installation = installationRetention(platform);
  const cap = groupRetentionCapDays(platform);
  const ids = stringsOf(groupIds);
  const result = {};
  for (const field of Object.keys(GROUP_RETENTION_FIELDS)) {
    const best = longestEntry(ids, groups, field, memo);
    if (!best) {
      result[field] = {
        value: installation[field],
        source: 'installation',
        groupId: null,
        capped: false
      };
      continue;
    }
    // The cap never shortens a group below the installation value of the same
    // field: a group set up to keep longer must not end up keeping less than
    // everyone else. An installation 0 (forever) leaves the field uncapped.
    const fieldCap =
      cap === null || !GROUP_RETENTION_FIELDS[field].capped || installation[field] === 0
        ? null
        : Math.max(cap, installation[field]);
    const shortened = fieldCap !== null && (best.value === 0 || best.value > fieldCap);
    result[field] = {
      value: shortened ? fieldCap : best.value,
      source: 'group',
      groupId: best.groupId,
      capped: shortened
    };
  }
  return result;
}

/**
 * The groups a person is known to be in while they are not signed in: for a
 * local user as the local sign-in works them out; for anyone else the groups
 * their last sign-in granted (`groupSnapshot`, see `userManager.js`) and the
 * groups an admin assigned by hand. Someone never seen since the snapshot was
 * introduced has only the hand-assigned ones, and so mostly the installation
 * values, as before.
 *
 * @param {Object|null|undefined} record - The person's record in users.json
 * @param {Object} platform - platform.json
 * @returns {string[]}
 */
export function knownGroupsOf(record, platform) {
  if (!record || typeof record !== 'object') return [];
  if (isLocalRecord(record)) return currentLocalGroups(record, platform?.auth);
  return stringsOf([
    ...stringsOf(record.groupSnapshot?.groups),
    ...stringsOf(record.internalGroups)
  ]);
}

/**
 * A resolver for a sweep: the values of each owner, worked out once per owner.
 *
 * @param {Object} options
 * @param {Object} options.platform - platform.json
 * @param {Object} options.groups - `groups.json` → `groups`
 * @param {Object} options.users - `users.json` → `users`, by id
 * @param {Map<string, string>} [options.aliases] - Other owner ids of a user (their
 *   pseudonymized fingerprint) → their id
 * @returns {((ownerId: string|null|undefined) => Record<string, {value: number}>)|null}
 *   Null when no group sets a value: then every owner gets the installation values.
 */
export function ownerRetentionResolver({
  platform = {},
  groups = {},
  users = {},
  aliases = new Map()
} = {}) {
  if (!hasGroupRetention(groups)) return null;
  const memo = new Map();
  const installation = resolveRetention({ groupIds: [], groups, platform, memo });
  const cache = new Map();
  return ownerId => {
    if (typeof ownerId !== 'string' || !ownerId || UNSAFE_KEYS.has(ownerId)) return installation;
    if (cache.has(ownerId)) return cache.get(ownerId);
    // A chat stored in the pseudonymized identity mode names its owner by
    // fingerprint: `aliases` maps it back to the user record.
    const userId = own(users, ownerId) ? ownerId : aliases.get(ownerId);
    const record = userId ? own(users, userId) : undefined;
    const resolved = record
      ? resolveRetention({
          groupIds: knownGroupsOf({ ...record, id: userId }, platform),
          groups,
          platform,
          memo
        })
      : installation;
    cache.set(ownerId, resolved);
    return resolved;
  };
}
