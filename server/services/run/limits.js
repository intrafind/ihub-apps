// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The run limits that apply to one run (#3781): `platform.runs`, lowered by
 * the groups of the run's principal.
 *
 * The installation's values come from `platform.runs`, each with its default
 * when it is not set and clamped into its range (`RUN_LIMIT_FIELDS` in
 * `validators/runLimitsSchema.js`). A limit counted per user or per run can be
 * lowered by a group (`runLimits` in groups.json), resolved the way
 * `usageLimits` are (`services/quota/limitResolver.js`):
 *
 * - a group without an entry is neutral; a group without its own entry uses
 *   the most generous entry of its parents (`inherits`);
 * - across the principal's groups that have an entry, the most generous one
 *   counts, and `-1` lifts the lower values of the other groups;
 * - the result never exceeds the installation's value: a group only lowers.
 *
 * Everything is read when a run asks (`configCache`), so a change applies to
 * the next run without a restart.
 *
 * @module services/run/limits
 */
import configCache from '../../configCache.js';
import { RUN_LIMIT_FIELDS, runLimitField } from '../../validators/runLimitsSchema.js';

/** Where a run comes from, as far as its limits go. */
export const LIMIT_ORIGINS = Object.freeze(['interactive', 'unattended', 'autonomous', 'subAgent']);

/**
 * The keys an origin's limits are read from, by the name `resolve` returns
 * them under. `maxConcurrent` of an unattended run is the unattended pool, a
 * sub-agent's limits are the `subAgents` section.
 */
const ORIGIN_KEYS = Object.freeze({
  interactive: Object.freeze({
    maxConcurrent: 'maxConcurrent',
    maxConcurrentPerUser: 'maxConcurrentPerUser',
    maxQueuedPerUser: 'maxQueuedPerUser',
    maxWaitingPerUser: 'maxWaitingPerUser',
    maxWallClockMinutes: 'interactive.maxWallClockMinutes',
    maxToolRounds: 'interactive.maxToolRounds'
  }),
  unattended: Object.freeze({
    maxConcurrent: 'unattended.maxConcurrent',
    maxConcurrentPerUser: 'unattended.maxConcurrentPerUser',
    maxConcurrentPerModel: 'unattended.maxConcurrentPerModel',
    maxQueuedPerUser: 'maxQueuedPerUser',
    maxWaitingPerUser: 'maxWaitingPerUser',
    maxWallClockMinutes: 'unattended.maxWallClockMinutes'
  }),
  // A run that works until its goal is reached (`goalRuns`): a person started
  // it, so its pools are a person's; its time, rounds and tokens are its own.
  autonomous: Object.freeze({
    maxConcurrent: 'maxConcurrent',
    maxConcurrentPerUser: 'maxConcurrentPerUser',
    maxQueuedPerUser: 'maxQueuedPerUser',
    maxWaitingPerUser: 'maxWaitingPerUser',
    maxWallClockMinutes: 'autonomous.maxWallClockMinutes',
    maxToolRounds: 'autonomous.maxToolRounds',
    maxTokensPerRun: 'autonomous.maxTokensPerRun',
    maxContinuations: 'autonomous.maxContinuations'
  }),
  subAgent: Object.freeze({
    maxPerRun: 'subAgents.maxPerRun',
    maxConcurrentPerUser: 'subAgents.maxConcurrentPerUser',
    maxConcurrent: 'subAgents.maxConcurrent',
    maxConcurrentPerModel: 'subAgents.maxConcurrentPerModel',
    maxToolRounds: 'subAgents.maxToolRounds',
    maxWallClockMinutes: 'subAgents.maxWallClockMinutes',
    maxTokens: 'subAgents.maxTokens',
    maxTokensPerAnswer: 'subAgents.maxTokensPerAnswer',
    maxOutputChars: 'subAgents.maxOutputChars',
    maxFileChars: 'subAgents.maxFileChars',
    background: 'subAgents.background'
  })
});

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function own(obj, key) {
  return obj && typeof obj === 'object' && !UNSAFE_KEYS.has(key) && Object.hasOwn(obj, key)
    ? obj[key]
    : undefined;
}

/** The value at `key` (a dot path) of an object, own properties only. */
function valueAt(obj, key) {
  return key.split('.').reduce((value, part) => own(value, part), obj);
}

/** A whole number in the field's range, or undefined when `raw` is not a number. */
function clamp(field, raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const [min, max] = field.range;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/**
 * The installation's value of one field: what `platform.runs` sets (clamped),
 * else the default; undefined when neither sets a limit.
 *
 * @returns {{value: number|boolean|undefined, source: 'platform'|'default'|null}}
 */
function installationValue(field, runs) {
  const raw = valueAt(runs, field.key);
  if (field.type === 'boolean') {
    if (typeof raw === 'boolean') return { value: raw, source: 'platform' };
    return { value: field.default, source: field.default === undefined ? null : 'default' };
  }
  const set = clamp(field, raw);
  if (set !== undefined) return { value: set, source: 'platform' };
  return { value: field.default, source: field.default === undefined ? null : 'default' };
}

/**
 * `platform.runs` with every default filled in and every number clamped: the
 * installation's limits before any group lowers them. A limit without a
 * default that is not set is absent.
 *
 * @param {Object} [platform] - Platform config (default: the cached one)
 * @returns {Object} Nested like `platform.runs` (`interactive`, `unattended`, `autonomous`,
 *   `subAgents`)
 */
export function runLimitSettings(platform = configCache.getPlatform() || {}) {
  const runs = own(platform, 'runs') || {};
  const out = { interactive: {}, unattended: {}, autonomous: {}, subAgents: {} };
  for (const field of RUN_LIMIT_FIELDS) {
    const { value } = installationValue(field, runs);
    if (value === undefined) continue;
    const [head, tail] = field.key.includes('.') ? field.key.split('.') : [null, field.key];
    if (head) out[head][tail] = value;
    else out[tail] = value;
  }
  return out;
}

/** A group's value for a field as a limit: Infinity for -1, undefined when unset. */
function groupValue(field, runLimits) {
  const raw = valueAt(runLimits, field.key);
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  if (n < 0) return Infinity;
  return clamp(field, n);
}

/** The entry a group gives — its own, else the most generous of its parents'. */
function groupEntry(groups, groupId, field, seen = new Set()) {
  if (seen.has(groupId)) return undefined;
  seen.add(groupId);
  const group = own(groups, groupId);
  if (!group || group.enabled === false) return undefined;
  const value = groupValue(field, group.runLimits);
  if (value !== undefined) return { value, groupId };
  let best;
  for (const parent of Array.isArray(group.inherits) ? group.inherits : []) {
    const inherited = groupEntry(groups, parent, field, new Set(seen));
    if (inherited && (!best || inherited.value > best.value)) best = inherited;
  }
  return best;
}

/** The most generous entry across the principal's groups. */
function groupsEntry(groups, principalGroups, field) {
  let best;
  for (const groupId of principalGroups) {
    const entry = groupEntry(groups, String(groupId), field);
    if (entry && (!best || entry.value > best.value)) best = entry;
  }
  return best;
}

/** The groups map of groups.json as the cache holds it. */
function cachedGroups() {
  return configCache.getGroups?.()?.data?.groups || {};
}

/**
 * The value of one field for a principal: the installation's, lowered by the
 * principal's groups where the field allows it.
 *
 * @returns {{value: number|boolean|undefined, source: string|null}} `source` is
 *   `platform`, `default`, `group:<id>`, or null when nothing limits it
 */
function effectiveValue(field, runs, groups, principalGroups) {
  const base = installationValue(field, runs);
  if (!field.group || principalGroups.length === 0) return base;
  const entry = groupsEntry(groups, principalGroups, field);
  if (!entry || !Number.isFinite(entry.value)) return base;
  if (base.value === undefined || entry.value < base.value) {
    return { value: entry.value, source: `group:${entry.groupId}` };
  }
  return base;
}

/**
 * The limits of a run.
 *
 * @param {'interactive'|'unattended'|'autonomous'|'subAgent'} origin - A person started it and
 *   waits for it; it started without a person (a scheduled run); it works until its goal
 *   is reached; a sub-agent
 * @param {Object|null} [principal] - Who the run acts as (`groups` are read)
 * @param {Object|null} [model] - The run's model; `maxConcurrentPerModel` is per model
 * @param {Object} [options]
 * @param {Object} [options.platform] - Platform config (default: the cached one)
 * @param {Object} [options.groups] - Groups map of groups.json (default: the cached one)
 * @returns {Object} The origin's limits by name (a limit nothing sets is absent),
 *   plus `origin`, `modelId` (when given) and `sources` (`{ name: source }`)
 * @throws {TypeError} for an unknown origin
 *
 * @example
 *   resolve('interactive', req.user).maxWallClockMinutes // 60, or a group's lower value
 */
export function resolve(origin, principal = null, model = null, options = {}) {
  const keys = ORIGIN_KEYS[origin];
  if (!keys) throw new TypeError(`Unknown run limit origin: ${origin}`);
  const platform = options.platform || configCache.getPlatform() || {};
  const runs = own(platform, 'runs') || {};
  const groups = options.groups || cachedGroups();
  const principalGroups = Array.isArray(principal?.groups) ? principal.groups : [];
  const out = { origin, sources: {} };
  if (model?.id) out.modelId = String(model.id);
  for (const [name, key] of Object.entries(keys)) {
    const { value, source } = effectiveValue(runLimitField(key), runs, groups, principalGroups);
    if (value === undefined) continue;
    out[name] = value;
    out.sources[name] = source;
  }
  return out;
}

/** Minutes as milliseconds; null when no limit is set. */
export function minutesToMs(minutes) {
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : null;
}

const REPORT_RESERVE_SHARE = 0.2;
const REPORT_RESERVE_MAX_MS = 60_000;

/**
 * When a run with this time limit is told to stop reading and write its answer
 * (#4661), so that the limit does not cut it off without one.
 *
 * @param {number} limitMs - its time limit
 * @returns {number}
 */
export function wrapUpAfterMs(limitMs) {
  const reserve = Math.min(REPORT_RESERVE_MAX_MS, Math.round(limitMs * REPORT_RESERVE_SHARE));
  return Math.max(1, limitMs - reserve);
}
