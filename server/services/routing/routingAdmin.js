// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What Admin → Models → Routing shows about a routing policy (step 5 of
 * #2900): which models each level can use, what disagrees in the config, and
 * what a sample message would do. Pure and without I/O: the caller passes the
 * policy and the models. Nothing here calls a model, writes a metric or keeps
 * the sample text.
 *
 * @module services/routing/routingAdmin
 */
import {
  isClearedFor,
  isRouterId,
  levelRank,
  offersRouter
} from '../../../shared/routing/levels.js';
import { modelSupportsTools } from '../../../shared/modelCapabilities.js';
import { decideRoute, isRoutable, levelReason } from './decide.js';
import { cappedText, conversationPieces } from './observeTurn.js';
import { crossCheckExamples } from './routePatterns.js';
import { chooseRoute } from './routes.js';
import { routerCandidates, turnNeeds } from './routeTurn.js';
import { assessLevel } from './sensitivity.js';
import { routingGroupsOf } from './routingGroups.js';

/** Why the router would not pick a model for a sample message. */
export const MODEL_STATUSES = Object.freeze({
  PICKED: 'picked',
  ELIGIBLE: 'eligible',
  NOT_CLEARED: 'not_cleared',
  NOT_AUTO_SELECTABLE: 'not_auto_selectable',
  NOT_A_CANDIDATE: 'not_a_candidate',
  DISABLED: 'disabled',
  NOT_CHAT: 'not_chat',
  NO_VISION: 'no_vision'
});

const chatModels = models =>
  (Array.isArray(models) ? models : []).filter(model => model && !isRouterId(model.id));

/**
 * For each level, the models the router may pick for it, and whether any of
 * them can use tools or look at pictures. A level without a model refuses
 * every turn that reaches it.
 *
 * @param {Object} policy - A validated `modelRouting.json`
 * @param {Array<Object>} models - All configured models
 * @returns {Array<{level: string, models: string[], tools: boolean, images: boolean}>}
 */
export function routingCoverage(policy, models) {
  const candidates = routerCandidates(policy, chatModels(models), null, null);
  return (policy?.levels || []).map(({ id }) => {
    const usable = candidates.filter(model => isRoutable(policy.levels, model, id));
    return {
      level: id,
      models: usable.map(model => model.id),
      tools: usable.some(model => modelSupportsTools(model)),
      images: usable.some(model => Boolean(model.supportsImages || model.supportsVision))
    };
  });
}

/**
 * What disagrees in a policy, as closed codes with ids: an example a pattern
 * sends to another route, a level no model can take, a route or a list that
 * names a model that does not exist.
 *
 * @param {Object} policy
 * @param {Array<Object>} models
 * @returns {Array<Object>}
 */
export function routingWarnings(policy, models) {
  const warnings = [];
  for (const conflict of crossCheckExamples(policy)) {
    warnings.push({ code: 'EXAMPLE_MATCHES_OTHER_ROUTE', ...conflict });
  }
  // A level without a model refuses messages wherever routing is on: the
  // global mode, or one app switched to it while the rest only observes.
  const routes =
    offersRouter(policy?.mode) ||
    Object.values(policy?.appModes || {}).some(mode => offersRouter(mode));
  if (routes) {
    for (const row of routingCoverage(policy, models)) {
      if (row.models.length === 0) warnings.push({ code: 'LEVEL_WITHOUT_MODEL', level: row.level });
    }
  }
  const known = new Set(chatModels(models).map(model => model.id.toLowerCase()));
  const unknown = (where, ids) => {
    for (const id of ids || []) {
      if (id !== '*' && !known.has(String(id).toLowerCase())) {
        warnings.push({ code: 'UNKNOWN_MODEL', where, modelId: id });
      }
    }
  };
  unknown('router.candidates', policy?.router?.candidates);
  unknown('router.defaultRoute', policy?.router?.defaultRoute?.models);
  for (const route of policy?.router?.routes || [])
    unknown(`router.routes.${route.id}`, route.models);
  const judgeId = policy?.router?.judge?.enabled ? policy.router.judge.modelId : null;
  if (judgeId) {
    unknown('router.judge', [judgeId]);
    // The judge reads a message before its level counts, so it must be
    // cleared for the highest level; otherwise it is never asked.
    const judge = chatModels(models).find(
      model => model.id.toLowerCase() === String(judgeId).toLowerCase()
    );
    const top = policy.levels?.at(-1)?.id;
    if (judge && top && !isClearedFor(policy.levels, judge, top)) {
      warnings.push({ code: 'JUDGE_NOT_CLEARED', modelId: judge.id, level: top });
    }
  }
  return warnings;
}

/**
 * What the router would do with a sample message, without calling a model:
 * its level and why, the route a pattern picks (the judge is not asked), the
 * model it would pick, and why each other model was left out. Permissions
 * are left out: the sample stands for a person who may use every model the
 * app allows.
 *
 * @param {Object} input
 * @param {Object} input.policy - A validated `modelRouting.json`
 * @param {Array<Object>} input.models - All configured models
 * @param {Object|null} [input.app] - The app the sample is sent in
 * @param {string[]} [input.groups] - Groups whose minimum levels apply, with the
 *   groups they inherit, as for a person in them
 * @param {string} input.text - The sample message
 * @returns {Object}
 */
export function tryRoute({ policy, models, app = null, groups = [], text }) {
  const messages = [{ role: 'user', content: String(text || '') }];
  const assessed = assessLevel(policy, {
    text: cappedText(conversationPieces(messages)),
    appId: app?.id,
    groups: routingGroupsOf({ groups })
  });
  const { level } = assessed;
  const { because, kinds } = levelReason({
    levels: policy.levels,
    level,
    levelSources: assessed.levelSources,
    rules: policy.levelRules
  });
  const route = chooseRoute(policy, messages, null);
  const all = chatModels(models);
  const candidates = routerCandidates(policy, all, app, null);
  const needs = turnNeeds(messages);
  const decided = decideRoute({
    levels: policy.levels,
    level,
    candidates,
    needs,
    lastModelId: null,
    levelDefaults: policy.router?.levelDefaults,
    preferredModel: isRouterId(app?.preferredModel) ? null : app?.preferredModel,
    route
  });
  const candidateIds = new Set(candidates.map(model => model.id));
  const statusOf = model => {
    if (model.id === decided.modelId) return MODEL_STATUSES.PICKED;
    if (model.enabled === false) return MODEL_STATUSES.DISABLED;
    if ((model.modelType || 'chat') !== 'chat') return MODEL_STATUSES.NOT_CHAT;
    if (!candidateIds.has(model.id)) return MODEL_STATUSES.NOT_A_CANDIDATE;
    if (model.routing?.autoSelectable === false) return MODEL_STATUSES.NOT_AUTO_SELECTABLE;
    if (!isClearedFor(policy.levels, model, level)) return MODEL_STATUSES.NOT_CLEARED;
    if (needs.vision && !(model.supportsImages || model.supportsVision)) {
      return MODEL_STATUSES.NO_VISION;
    }
    return MODEL_STATUSES.ELIGIBLE;
  };
  return {
    level,
    levelRank: levelRank(policy.levels, level),
    because,
    kinds,
    detectorError: assessed.detectorError === true,
    route: { id: route.id, source: route.source },
    modelId: decided.refusal ? null : decided.modelId,
    refusal: decided.refusal || null,
    models: all.map(model => ({ id: model.id, status: statusOf(model) }))
  };
}
