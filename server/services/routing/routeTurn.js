// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Route mode of automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, "How a turn is routed"): a turn that
 * asks for the router ("Automatisch") gets the model here, before the
 * guardrails and before its request is built.
 *
 * The turn's level is the highest of what the conversation holds now (the
 * whole history, capped like observe mode), the app's and the person's
 * minimum levels, and the level the chat reached before: a chat never becomes
 * less sensitive. The model is then picked among the models cleared for that
 * level ({@link decideRoute}). A turn rebuilt from its job keeps the decision
 * it was posted with, if its model is still eligible.
 *
 * Synchronous and without I/O apart from the cached config.
 *
 * @module services/routing/routeTurn
 */
import { highestLevel, isRouterId, levelRank, ROUTER_ID } from '../../../shared/routing/levels.js';
import { recordRoutingAssessment } from '../../telemetry/metrics.js';
import { decideRoute, isRoutable, levelReason, ROUTING_REFUSALS } from './decide.js';
import { candidateModels, cappedText, conversationPieces } from './observeTurn.js';
import { routingModeFor } from './routingPolicy.js';
import { assessLevel } from './sensitivity.js';
import { modelSupportsTools, TOOL_SUPPORT } from '../../../shared/modelCapabilities.js';

/** Why the router cannot be used: routing is not in route mode, or a model took its id. */
export const ROUTER_UNAVAILABLE = 'ROUTING_UNAVAILABLE';

/**
 * Whether the router can be used for an app.
 *
 * @param {Object|null} policy - A validated `modelRouting.json`
 * @param {Array<Object>} models - All configured models
 * @param {string} [appId]
 * @returns {{available: boolean, reason: 'off'|'reserved'|null}}
 */
export function routerAvailability(policy, models, appId) {
  if (routingModeFor(policy, appId) !== 'route') return { available: false, reason: 'off' };
  // A model named `auto` keeps working; the router steps aside.
  if ((Array.isArray(models) ? models : []).some(model => isRouterId(model?.id))) {
    return { available: false, reason: 'reserved' };
  }
  return { available: true, reason: null };
}

/**
 * The models the router may pick from for a turn: what the turn may use (app
 * filter, permissions), narrowed to `router.candidates`.
 *
 * @param {Object} policy
 * @param {Array<Object>} models
 * @param {Object|null} app
 * @param {Object|null} user
 * @returns {Array<Object>}
 */
export function routerCandidates(policy, models, app, user) {
  const allowed = candidateModels(models, app, user).filter(model => !isRouterId(model.id));
  const listed = policy?.router?.candidates || ['*'];
  if (listed.includes('*')) return allowed;
  const ids = new Set(listed.map(id => id.toLowerCase()));
  return allowed.filter(model => ids.has(model.id.toLowerCase()));
}

/**
 * What a turn needs of the model, from the conversation: a picture to look at
 * needs a model that sees.
 *
 * @param {Array<Object>} messages
 * @returns {{vision: boolean}}
 */
export function turnNeeds(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const vision = list.some(message =>
    [message?.imageData].flat().some(image => image && typeof image === 'object')
  );
  return { vision };
}

/**
 * The model of the chat's last routed answer, so a chat stays on its model
 * while that model is still eligible.
 *
 * @param {Array<Object>} history - The stored messages before this turn
 * @returns {string|null}
 */
export function lastRoutedModelOf(history) {
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i];
    if (message?.role !== 'assistant') continue;
    if (message.routing && typeof message.model === 'string') return message.model;
    return null;
  }
  return null;
}

/**
 * Route one chat turn. Never throws for content: a scan that fails raises the
 * level (`assessLevel`), it does not let the turn through unrouted.
 *
 * @param {Object} input
 * @param {Object} input.policy - A validated `modelRouting.json`
 * @param {Object} [input.user] - The person (groups, permissions)
 * @param {Object|null} [input.app] - The app config
 * @param {string} [input.appId] - The configured app id
 * @param {Array<Object>} input.models - All configured models
 * @param {Array<Object>} input.messages - The conversation that will be sent
 * @param {string|null} [input.storedLevel] - The level the chat reached before
 * @param {string|null} [input.lastModelId] - The model of the chat's last routed answer
 * @returns {{decision: Object}|{refusal: string}}
 */
export function routeChatTurn({
  policy,
  user,
  app,
  appId,
  models,
  messages,
  storedLevel = null,
  lastModelId = null
}) {
  const started = process.hrtime.bigint();
  const assessed = assessLevel(policy, {
    text: cappedText(conversationPieces(messages)),
    appId,
    groups: Array.isArray(user?.groups) ? user.groups : []
  });
  const stored = levelRank(policy.levels, storedLevel) === -1 ? null : storedLevel;
  const level = highestLevel(policy.levels, [assessed.level, stored]);
  const levelSources = stored
    ? [...assessed.levelSources, { source: 'chat', level: stored }]
    : assessed.levelSources;
  const decided = decideRoute({
    levels: policy.levels,
    level,
    candidates: routerCandidates(policy, models, app, user),
    needs: turnNeeds(messages),
    lastModelId,
    levelDefaults: policy.router?.levelDefaults,
    preferredModel: isRouterId(app?.preferredModel) ? null : app?.preferredModel
  });
  const rank = levelRank(policy.levels, level);
  let outcome = 'routed';
  if (decided.refusal) outcome = 'refused';
  else if (decided.sticky) outcome = 'kept';
  recordRoutingAssessment({
    mode: 'route',
    outcome,
    levelRank: rank,
    detectorError: assessed.detectorError,
    seconds: Number(process.hrtime.bigint() - started) / 1e9
  });
  if (decided.refusal) return { refusal: decided.refusal, level };
  const { because, kinds } = levelReason({
    levels: policy.levels,
    level,
    levelSources,
    rules: policy.levelRules
  });
  return {
    decision: {
      router: ROUTER_ID,
      modelId: decided.modelId,
      level,
      because,
      kinds,
      sticky: decided.sticky
    }
  };
}

/**
 * Check the decision a rebuilt turn was posted with against the policy and
 * models as they are now: its model must still be one the router may pick for
 * that level. The turn is never routed a second time.
 *
 * @param {Object} input
 * @param {Object} input.policy
 * @param {Object} [input.user]
 * @param {Object|null} [input.app]
 * @param {Array<Object>} input.models
 * @param {Object} input.routing - The stored decision
 * @param {Array<Object>} [input.messages] - The conversation, for what the turn needs
 * @returns {{decision: Object}|{refusal: string}}
 */
export function checkStoredRoute({ policy, user, app, models, routing, messages }) {
  const level = levelRank(policy.levels, routing?.level) === -1 ? null : routing.level;
  const model = routerCandidates(policy, models, app, user).find(
    candidate => candidate.id === routing?.modelId
  );
  if (!level || !model || !isRoutable(policy.levels, model, level, turnNeeds(messages))) {
    return { refusal: ROUTING_REFUSALS.NO_ELIGIBLE_MODEL };
  }
  return { decision: { ...routing, router: ROUTER_ID } };
}

/**
 * The router as `GET /api/models?include=routers` lists it, for a person: its
 * name and description, the levels (ids and names, lowest first), where it can
 * be chosen (`availability`: the default and each app with its own mode) and
 * what the models it may pick from can do, so the chat offers what at least
 * one of them supports. Null when the router cannot be chosen anywhere, a
 * model took its id, or the person may use no model it could pick.
 *
 * @param {Object|null} policy - A validated `modelRouting.json`
 * @param {Array<Object>} models - The models the person may use
 * @returns {Object|null}
 */
export function publicRouterEntry(policy, models) {
  const list = Array.isArray(models) ? models : [];
  if (!policy || list.some(model => isRouterId(model?.id))) return null;
  const apps = Object.fromEntries(
    Object.keys(policy.appModes || {}).map(appId => [
      appId,
      routingModeFor(policy, appId) === 'route'
    ])
  );
  const byDefault = routingModeFor(policy, undefined) === 'route';
  if (!byDefault && !Object.values(apps).some(Boolean)) return null;
  const listed = policy.router?.candidates || ['*'];
  const ids = new Set(listed.map(id => String(id).toLowerCase()));
  const lowest = policy.levels[0]?.id;
  const pool = list.filter(
    model =>
      (listed.includes('*') || ids.has(model.id.toLowerCase())) &&
      isRoutable(policy.levels, model, lowest)
  );
  if (pool.length === 0) return null;
  const smallest = field => {
    const values = pool.map(model => model[field]).filter(Number.isFinite);
    return values.length ? Math.min(...values) : undefined;
  };
  return {
    id: ROUTER_ID,
    router: true,
    modelType: 'chat',
    name: policy.router?.name,
    description: policy.router?.description,
    levels: policy.levels.map(level => ({ id: level.id, name: level.name })),
    availability: { default: byDefault, apps },
    // What the chat offers with "Automatisch": what one of its models can do
    // (a turn that needs it gets such a model), and the smallest window.
    supportsImages: pool.some(model => model.supportsImages || model.supportsVision),
    supportsTools: pool.some(model => modelSupportsTools(model))
      ? TOOL_SUPPORT.AUTO
      : TOOL_SUPPORT.NONE,
    ...(smallest('contextWindow') ? { contextWindow: smallest('contextWindow') } : {}),
    ...(smallest('maxOutputTokens') ? { maxOutputTokens: smallest('maxOutputTokens') } : {})
  };
}
