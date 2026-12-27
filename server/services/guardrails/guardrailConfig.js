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
import { warmUpEntityModels } from './detectors/entities/entityDetection.js';
import { expandUserGroups } from '../../utils/groupInheritance.js';
import {
  DEFAULT_SCOPE,
  TOOL_STAGES,
  isModelCheckGuardrail
} from '../../../shared/guardrails/kinds.js';
import { toolPatternMatches } from '../../../shared/toolRules.js';
import {
  appliesBeyondTools,
  effectiveOnError,
  effectiveOverride
} from '../../validators/guardrailsConfigSchema.js';

/** Order of detector types inside a guardrail: in process and cheapest first. */
const DETECTOR_COST = Object.freeze({
  secrets: 0,
  builtin: 1,
  wordlist: 2,
  regex: 3,
  entities: 8,
  webhook: 10,
  modelCheck: 11
});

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
      ? {
          restore: guardrail.restore !== false,
          nonText: guardrail.nonText || 'pass',
          restoreFor: [...(guardrail.restoreFor || [])]
        }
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
    // A guardrails.json read for the first time (at the start, after a change
    // on any worker): load the entity models it reads with, behind every
    // waiting text, so the next message does not wait for a model to load.
    if (config === configCache.getGuardrails()) {
      warmUpEntityModels(compiled.filter(guardrail => guardrail.enabled)).catch(() => {});
    }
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
 * A tool call (`toolId`, the tool's rule id) is also narrowed by `tools`: it
 * must match one of them when the guardrail names tools, and a guardrail that
 * names only tools applies to their calls everywhere. Requests and answers
 * (no `toolId`) ignore `tools`.
 *
 * @param {Object} guardrail - Compiled
 * @param {Object} call
 * @param {string[]} [call.groups]
 * @param {string|null} [call.appId]
 * @param {string|null} [call.modelId]
 * @param {string|null} [call.toolId] - `utils/toolApproval.js#toolRuleIdOf`
 * @returns {boolean}
 */
export function appliesTo(
  guardrail,
  { groups = [], appId = null, modelId = null, toolId = null } = {}
) {
  const target = guardrail.appliesTo || {};
  if (toolId !== null) {
    const tools = Array.isArray(target.tools) ? target.tools : [];
    if (tools.length > 0 && !tools.some(pattern => toolPatternMatches(pattern, toolId))) {
      return false;
    }
    if (!appliesBeyondTools(target)) return tools.length > 0;
  }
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
 * @param {'input'|'output'|'toolArguments'|'toolResult'} call.stage
 * @param {Object|null} [call.user] - `req.user`; its `groups` are used
 * @param {string|null} [call.appId]
 * @param {string|null} [call.modelId]
 * @param {string|null} [call.toolId] - The tool's rule id, at a tool stage
 * @param {Object[]} [call.guardrails] - Defaults to {@link getCompiledGuardrails}
 * @param {'exclude'|'include'|'only'} [call.modelChecks='exclude'] - Model-check guardrails
 *   (#4435) run beside the model call (`startModelChecks`) and at tool results, not in the
 *   chain, the chat's check before a turn, masking or the browser: left out unless asked for
 * @returns {Object[]}
 */
export function resolveApplicable({
  stage,
  user = null,
  appId = null,
  modelId = null,
  toolId = null,
  guardrails = getCompiledGuardrails(),
  modelChecks = 'exclude'
}) {
  const groups = [...expandUserGroups(user?.groups)];
  const tool = TOOL_STAGES.includes(stage) ? String(toolId ?? '') : null;
  return guardrails.filter(guardrail => {
    if (!guardrail.enabled || !guardrail.stages.includes(stage)) return false;
    const modelCheck = isModelCheckGuardrail(guardrail);
    if (modelChecks === 'exclude' && modelCheck) return false;
    if (modelChecks === 'only' && !modelCheck) return false;
    return appliesTo(guardrail, { groups, appId, modelId, toolId: tool });
  });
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
