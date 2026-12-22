// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which models may take a turn of a given level (concept
 * `concepts/auto-model-routing-2026-12/`, "How a turn is routed", steps 2
 * and 3), and what routing would do with the model the turn is about to use.
 *
 * A pure function: no I/O, no config reads, no clock.
 *
 * @module services/routing/decide
 */
import { isClearedFor, levelRank } from '../../../shared/routing/levels.js';
import { modelSupportsTools } from '../../../shared/modelCapabilities.js';

/** What routing would do with the turn's model, in observe mode. */
export const OBSERVE_OUTCOMES = Object.freeze(['would_pass', 'would_reroute', 'would_refuse']);

/**
 * The models cleared for a level, and what routing would do.
 *
 * @param {Object} input
 * @param {Array<{id: string}>} input.levels - The policy's levels
 * @param {string} input.level - The turn's level
 * @param {Array<Object>} input.candidates - Models the turn may use (app filter and permissions applied)
 * @param {string|null} [input.modelId] - The model the turn is about to use
 * @returns {{eligible: string[], dropped: {clearance: number}, outcome: string}}
 */
export function assessEligibility({ levels, level, candidates, modelId = null }) {
  if (!Array.isArray(levels) || levels.length === 0 || levelRank(levels, level) === -1) {
    // Without a known level nothing can be judged cleared.
    return {
      eligible: [],
      dropped: { clearance: candidates?.length || 0 },
      outcome: 'would_refuse'
    };
  }
  const eligible = [];
  let clearance = 0;
  for (const model of Array.isArray(candidates) ? candidates : []) {
    if (!model || model.enabled === false) continue;
    if (isClearedFor(levels, model, level)) eligible.push(model.id);
    else clearance += 1;
  }
  let outcome;
  if (eligible.length === 0) outcome = 'would_refuse';
  else if (modelId && eligible.includes(modelId)) outcome = 'would_pass';
  else outcome = 'would_reroute';
  return { eligible, dropped: { clearance }, outcome };
}

/** Why a turn could not be routed: nothing cleared, or nothing that can do what the turn needs. */
export const ROUTING_REFUSALS = Object.freeze({
  NO_ELIGIBLE_MODEL: 'ROUTING_NO_ELIGIBLE_MODEL'
});

/** The order of the tiers when nothing else decides: the everyday models first. */
const TIER_ORDER = Object.freeze({ standard: 0, frontier: 1, small: 2 });

/**
 * Whether the router may pick a model for a turn of this level that needs
 * these capabilities. Each check fails closed.
 *
 * @param {Array<{id: string}>} levels
 * @param {Object} model - A model config
 * @param {string} level
 * @param {{vision?: boolean, tools?: boolean}} [needs]
 * @returns {boolean}
 */
export function isRoutable(levels, model, level, needs = {}) {
  if (!model || model.enabled === false) return false;
  if ((model.modelType || 'chat') !== 'chat') return false;
  if (model.routing?.autoSelectable === false) return false;
  if (!isClearedFor(levels, model, level)) return false;
  if (needs.vision && !(model.supportsImages || model.supportsVision)) return false;
  if (needs.tools && !modelSupportsTools(model)) return false;
  return true;
}

/**
 * Pick the model for a routed turn (concept, "How a turn is routed", steps 2
 * to 6). Pure: the caller passes everything in, the route included.
 *
 * Order:
 *
 * 1. The chat's last model, when it is still eligible and the route lets it
 *    stay: the default route always does (a chat does not hop between
 *    models), a pattern or judge route when the model is on its list or no
 *    model of its list is eligible.
 * 2. The first eligible model on the route's list.
 * 3. The level's default.
 * 4. The best eligible model by tier (standard first), then the app's
 *    preferred model, the default model and config order.
 *
 * A route never reaches a model that is not eligible: it only orders them.
 *
 * @param {Object} input
 * @param {Array<{id: string}>} input.levels - The policy's levels
 * @param {string} input.level - The turn's level
 * @param {Array<Object>} input.candidates - Models the turn may use (app filter, permissions,
 *   router candidates applied), in config order
 * @param {{vision?: boolean, tools?: boolean}} [input.needs] - What the turn needs of the model
 * @param {string|null} [input.lastModelId] - The model of the chat's last routed answer
 * @param {Object<string, string>} [input.levelDefaults] - `router.levelDefaults`
 * @param {string|null} [input.preferredModel] - The app's preferred model
 * @param {{source: string, models: string[]}|null} [input.route] - The turn's route
 *   (`routes.js` `chooseRoute`); none is the default route without models
 * @returns {{modelId: string, sticky: boolean, fromRoute?: boolean, eligible: string[]}|{refusal: string, eligible: []}}
 */
export function decideRoute({
  levels,
  level,
  candidates,
  needs = {},
  lastModelId = null,
  levelDefaults = {},
  preferredModel = null,
  route = null
}) {
  const eligible = (Array.isArray(candidates) ? candidates : []).filter(model =>
    isRoutable(levels, model, level, needs)
  );
  if (eligible.length === 0) return { refusal: ROUTING_REFUSALS.NO_ELIGIBLE_MODEL, eligible: [] };
  const ids = eligible.map(model => model.id);
  const has = id => typeof id === 'string' && ids.includes(id);
  const routeModels = Array.isArray(route?.models) ? route.models : [];
  const moves = route?.source === 'pattern' || route?.source === 'judge';
  const listed = routeModels.find(has);
  // A route without an eligible model of its own does not move the chat either.
  if (has(lastModelId) && (!moves || !listed || routeModels.includes(lastModelId))) {
    return {
      modelId: lastModelId,
      sticky: true,
      fromRoute: routeModels.includes(lastModelId),
      eligible: ids
    };
  }
  if (listed) return { modelId: listed, sticky: false, fromRoute: true, eligible: ids };
  const levelDefault = levelDefaults?.[level];
  if (has(levelDefault)) return { modelId: levelDefault, sticky: false, eligible: ids };
  const tierOf = model => TIER_ORDER[model.routing?.tier || 'standard'] ?? TIER_ORDER.standard;
  const bestTier = Math.min(...eligible.map(tierOf));
  const inTier = eligible.filter(model => tierOf(model) === bestTier);
  const pick =
    inTier.find(model => model.id === preferredModel) ||
    inTier.find(model => model.default) ||
    inTier[0];
  return { modelId: pick.id, sticky: false, eligible: ids };
}

/**
 * Why a turn has its level, as the answer shows it: closed codes and detector
 * kinds, never a matched value or an admin's rule id.
 *
 * `because` is the strongest source that reached the level: `rule` (a detector
 * kind; `kinds` names them), `keyword`, `app` or `group` (a minimum level),
 * `chat` (an earlier message of the chat), `unsure` (a scan that failed or was
 * cut short), `policy` (every turn starts at that level), or null at the
 * lowest level.
 *
 * @param {Object} input
 * @param {Array<{id: string}>} input.levels
 * @param {string} input.level - The turn's level
 * @param {Array<{source: string, id?: string, level: string}>} input.levelSources - From
 *   `assessLevel`, plus `{source: 'chat', level}` for the chat's stored level
 * @param {Array<{id: string, kinds?: string[]}>} [input.rules] - The policy's level rules
 * @returns {{because: string|null, kinds: string[]}}
 */
export function levelReason({ levels, level, levelSources, rules = [] }) {
  if (levelRank(levels, level) <= 0) return { because: null, kinds: [] };
  const reached = (levelSources || []).filter(source => source.level === level);
  const ruleById = new Map((rules || []).map(rule => [rule.id, rule]));
  const kinds = [];
  let keyword = false;
  for (const source of reached) {
    if (source.source !== 'rule') continue;
    const rule = ruleById.get(source.id);
    if (rule?.kinds) kinds.push(...rule.kinds.filter(kind => !kinds.includes(kind)));
    else keyword = true;
  }
  if (kinds.length > 0) return { because: 'rule', kinds };
  if (keyword) return { because: 'keyword', kinds: [] };
  const order = [
    ['floor_app', 'app'],
    ['floor_group', 'group'],
    ['chat', 'chat'],
    ['detector_error', 'unsure'],
    ['scan_limit', 'unsure']
  ];
  for (const [source, because] of order) {
    if (reached.some(entry => entry.source === source)) return { because, kinds: [] };
  }
  // Reached through the policy's start level alone.
  return { because: 'policy', kinds: [] };
}
