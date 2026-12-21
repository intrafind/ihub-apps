// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The guardrails of the installation, ready for the chain: defaults filled in,
 * detectors ordered cheapest first, and the question "which guardrails apply
 * to this call" answered in one place.
 *
 * The config cache holds the validated file (`config/guardrails.json`,
 * `validators/guardrailsConfigSchema.js`); a reload replaces the object, which
 * is what the memo here keys on.
 *
 * @module services/guardrails/guardrailConfig
 */
import configCache from '../../configCache.js';
import { expandUserGroups } from '../../utils/groupInheritance.js';
import { DEFAULT_SCOPE } from '../../../shared/guardrails/kinds.js';
import { effectiveOnError, effectiveOverride } from '../../validators/guardrailsConfigSchema.js';

/** Order of detector types inside a guardrail: in process and cheapest first. */
const DETECTOR_COST = Object.freeze({ secrets: 0, builtin: 1, wordlist: 2, regex: 3 });

/**
 * Fill in the defaults of one validated guardrail.
 *
 * @param {Object} guardrail
 * @returns {Object} A frozen copy with `scope`, `onError`, `override`,
 *   `unattended` and `browser` always set, detectors ordered by cost
 */
export function compileGuardrail(guardrail) {
  const detectors = [...guardrail.detectors].sort(
    (a, b) => (DETECTOR_COST[a.type] ?? 9) - (DETECTOR_COST[b.type] ?? 9)
  );
  return Object.freeze({
    ...guardrail,
    enabled: guardrail.enabled !== false,
    scope: guardrail.scope?.length ? [...guardrail.scope] : [...DEFAULT_SCOPE],
    detectors,
    onError: effectiveOnError(guardrail),
    override: effectiveOverride(guardrail),
    unattended: guardrail.unattended || 'observe',
    browser: { enabled: false, mode: 'test', ...(guardrail.browser || {}) },
    ...(guardrail.action === 'mask'
      ? { restore: guardrail.restore !== false, nonText: guardrail.nonText || 'pass' }
      : {}),
    // Compiled word lists, filled on first use by `shared/guardrails/detect.js`.
    compiled: new Map()
  });
}

const compiledByConfig = new WeakMap();

/**
 * Every guardrail of the installation, compiled (enabled or not).
 *
 * @param {{guardrails: Object[]}} [config] - Defaults to the cached file
 * @returns {Object[]}
 */
export function getCompiledGuardrails(config = configCache.getGuardrails()) {
  if (!config || typeof config !== 'object') return [];
  let compiled = compiledByConfig.get(config);
  if (!compiled) {
    compiled = (config.guardrails || []).map(compileGuardrail);
    compiledByConfig.set(config, compiled);
  }
  return compiled;
}

function matchesId(list, id) {
  if (!Array.isArray(list) || typeof id !== 'string' || !id) return false;
  const wanted = id.toLowerCase();
  return list.some(entry => typeof entry === 'string' && entry.toLowerCase() === wanted);
}

/**
 * Whether a guardrail's `appliesTo` covers this call. Entries add up: one
 * match is enough. Groups are the user's groups with every group they
 * inherit from (`expandUserGroups`); a call without a user matches only
 * platform, model and app.
 *
 * @param {Object} guardrail - Compiled
 * @param {Object} call
 * @param {string[]} [call.groups]
 * @param {string|null} [call.appId]
 * @param {string|null} [call.modelId]
 * @returns {boolean}
 */
export function appliesTo(guardrail, { groups = [], appId = null, modelId = null } = {}) {
  const target = guardrail.appliesTo || {};
  if (target.platform === true) return true;
  if (matchesId(target.models, modelId)) return true;
  if (matchesId(target.apps, appId)) return true;
  if (Array.isArray(target.groups) && Array.isArray(groups)) {
    const wanted = new Set(target.groups);
    if (groups.some(group => wanted.has(group))) return true;
  }
  return false;
}

/**
 * The enabled guardrails that apply to a call at one stage.
 *
 * @param {Object} call
 * @param {'input'|'output'} call.stage
 * @param {Object|null} [call.user] - `req.user`; its `groups` are used
 * @param {string|null} [call.appId]
 * @param {string|null} [call.modelId]
 * @param {Object[]} [call.guardrails] - Defaults to {@link getCompiledGuardrails}
 * @returns {Object[]}
 */
export function resolveApplicable({
  stage,
  user = null,
  appId = null,
  modelId = null,
  guardrails = getCompiledGuardrails()
}) {
  const groups = [...expandUserGroups(user?.groups)];
  return guardrails.filter(
    guardrail =>
      guardrail.enabled &&
      guardrail.stages.includes(stage) &&
      appliesTo(guardrail, { groups, appId, modelId })
  );
}

/**
 * Whether `user` may overrule `guardrail` (owner decision 2026-12-19).
 *
 * @param {Object} guardrail - Compiled
 * @param {Object|null} user
 * @returns {boolean}
 */
export function mayOverride(guardrail, user) {
  const rule = guardrail.override;
  if (!rule?.allowed) return false;
  if (!rule.groups) return true;
  const groups = [...expandUserGroups(user?.groups)];
  return groups.some(group => rule.groups.includes(group));
}
