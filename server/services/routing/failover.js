// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Failover when a model is busy or down (#4516, concept
 * `concepts/auto-model-routing-2026-12/`, "When a model is busy or down").
 *
 * When a model call fails for load or an outage before anything was written,
 * the chat turn can move to another model: on its own (`auto`) or after the
 * person agrees (`ask`, the default). A candidate is never trusted less than
 * the model it replaces:
 *
 *  1. its clearance is at least the original model's, and at least the chat's
 *     level when the turn was routed;
 *  2. a model that runs internally (`dataHandling.hosting: "internal"`) only
 *     fails over to other internal models;
 *  3. the person may use it, the app allows it, and it has what the turn needs
 *     (tools, pictures, a context window that fits).
 *
 * For a model picked by hand only the models on its `failover.models` list
 * are tried. A turn of "Automatisch" also tries the other models it could have
 * picked (`router.candidates`), and always switches on its own: the person
 * left the choice to iHub.
 *
 * Pure apart from the circuit state: the caller passes the policy and models.
 *
 * @module services/routing/failover
 */
import { clearanceRank, isClearedFor, isRouterId } from '../../../shared/routing/levels.js';
import { modelSupportsTools } from '../../../shared/modelCapabilities.js';
import { resolveMaxOutputTokens } from '../../../shared/outputTokens.js';
import { candidateModels } from './observeTurn.js';
import { routerCandidates } from './routeTurn.js';
import { isCircuitOpen } from './modelCircuit.js';

export { FAILOVER_REASONS, failoverReasonOf } from './failoverReasons.js';

/**
 * The failover mode of an app: its entry in `failover.appModes`, else
 * `failover.mode` (default `ask`).
 *
 * @param {Object|null} policy - A validated `modelRouting.json`
 * @param {string} [appId]
 * @returns {'off'|'ask'|'auto'}
 */
export function failoverModeFor(policy, appId) {
  const failover = policy?.failover || {};
  // Only an app's own entry: an app id such as `constructor` must not read
  // something every object has.
  const appModes = failover.appModes;
  const byApp = appId && appModes && Object.hasOwn(appModes, appId) ? appModes[appId] : undefined;
  return byApp || failover.mode || 'ask';
}

const isInternal = model => model?.dataHandling?.hosting === 'internal';

/** A rough token count of what the turn sends: four characters a token. */
function estimatedTokens(messages) {
  let chars = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    const content = message?.content;
    if (typeof content === 'string') chars += content.length;
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part?.text === 'string') chars += part.text.length;
      }
    }
  }
  return Math.ceil(chars / 4);
}

/**
 * What a turn needs of a model, from what it sends: tools, pictures, room.
 *
 * @param {Object} input
 * @param {Array<Object>} [input.messages] - The messages the turn sends
 * @param {boolean} [input.tools] - Whether the turn offers tools
 * @param {number} [input.maxTokens] - The output cap the call asks for, if any
 * @returns {{tools: boolean, vision: boolean, tokens: number, maxTokens: number|null}}
 */
export function failoverNeeds({ messages, tools = false, maxTokens = null } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const vision = list.some(
    message =>
      [message?.imageData].flat().some(image => image && typeof image === 'object') ||
      (Array.isArray(message?.content) &&
        message.content.some(part => typeof part?.type === 'string' && part.type.includes('image')))
  );
  return {
    tools: tools === true,
    vision,
    tokens: estimatedTokens(list),
    maxTokens: Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : null
  };
}

/**
 * Whether `candidate` may take over a turn from `original`.
 *
 * @param {Object} input
 * @param {Array<{id: string}>} input.levels - The policy's levels
 * @param {Object} input.original - The model that failed
 * @param {Object} input.candidate
 * @param {string|null} [input.chatLevel] - The chat's level, when the turn was routed
 * @param {{tools?: boolean, vision?: boolean, tokens?: number}} [input.needs]
 * @returns {boolean}
 */
export function mayTakeOver({ levels, original, candidate, chatLevel = null, needs = {} }) {
  if (!candidate || candidate.id === original?.id) return false;
  if (candidate.enabled === false || isRouterId(candidate.id)) return false;
  if ((candidate.modelType || 'chat') !== 'chat') return false;
  // Never down in trust, never out of the house.
  if (clearanceRank(levels, candidate) < clearanceRank(levels, original)) return false;
  if (isInternal(original) && !isInternal(candidate)) return false;
  if (chatLevel && !isClearedFor(levels, candidate, chatLevel)) return false;
  if (needs.tools && !modelSupportsTools(candidate)) return false;
  if (needs.vision && !(candidate.supportsImages || candidate.supportsVision)) return false;
  const window = Number(candidate.contextWindow);
  if (Number.isFinite(window) && window > 0) {
    // The window holds the answer too: a call that asks for an output cap
    // keeps it, up to what the candidate can write.
    const output = needs.maxTokens
      ? Math.min(needs.maxTokens, resolveMaxOutputTokens(candidate))
      : 0;
    if ((needs.tokens || 0) + output > window) return false;
  }
  return true;
}

/**
 * The models that may take over from `original`, in the order they are
 * tried: its `failover.models` list, then, for "Automatisch", the other models
 * the router could have picked. Models whose circuit is open are left out.
 *
 * @param {Object} input
 * @param {Object} input.policy - A validated `modelRouting.json`
 * @param {Array<Object>} input.models - All configured models
 * @param {Object|null} [input.app]
 * @param {Object|null} [input.user]
 * @param {Object} input.original - The model that failed
 * @param {string|null} [input.chatLevel] - The chat's level, when the turn was routed
 * @param {boolean} [input.routed] - The turn runs on "Automatisch"
 * @param {Object} [input.needs] - From {@link failoverNeeds}
 * @param {Set<string>} [input.tried] - Models this turn tried already
 * @returns {Array<Object>}
 */
export function failoverCandidates({
  policy,
  models,
  app = null,
  user = null,
  original,
  chatLevel = null,
  routed = false,
  needs = {},
  tried = new Set()
}) {
  const allowed = candidateModels(models, app, user);
  const byId = new Map(allowed.map(model => [model.id.toLowerCase(), model]));
  const ordered = [];
  for (const id of original?.failover?.models || []) {
    const model = byId.get(String(id).toLowerCase());
    if (model) ordered.push(model);
  }
  if (routed) {
    // Only what the router itself could have picked: never a model outside
    // `router.candidates` that nobody named as a backup.
    for (const model of routerCandidates(policy, models, app, user)) {
      if (model.routing?.autoSelectable === false) continue;
      if (!ordered.some(entry => entry.id === model.id)) ordered.push(model);
    }
  }
  const levels = policy?.levels || [];
  return ordered.filter(
    model =>
      !tried.has(model.id) &&
      !isCircuitOpen(model.id) &&
      mayTakeOver({ levels, original, candidate: model, chatLevel, needs })
  );
}

/**
 * The failover plan of one chat turn, handed to `LLMClient.execute`: which
 * models may take over, how (`auto` or `ask`), and what to do when one does.
 * Null when failover is off for the app, or nothing could ever take over.
 *
 * After a switch the rest of the turn stays on the new model (`current`); the
 * next turn tries the person's model again. Once the answer has started
 * (`answerStarted`), the turn never moves to another model: the person would
 * get one answer from two models.
 *
 * @param {Object} input
 * @param {Object} input.policy - A validated `modelRouting.json`
 * @param {Array<Object>} input.models
 * @param {Object|null} [input.app]
 * @param {Object|null} [input.user]
 * @param {Object} input.model - The turn's model
 * @param {Object|null} [input.routing] - The routing decision, for "Automatisch"
 * @param {Object} [input.needs] - From {@link failoverNeeds}
 * @param {boolean} [input.askOnly] - Never switch on its own (an offer the person
 *   accepted: a second failure offers again)
 * @param {string|null} [input.level] - Enforce mode: the chat's level, which a
 *   model taking over must be cleared for (an approval covers its own model only)
 * @param {boolean} [input.autoForChat] - The person chose "every time in this
 *   chat": where the app asks, this chat's turns switch on their own
 * @param {string|null} [input.requested] - The model `model` already stands in for (an
 *   offer the person accepted)
 * @param {(info: {from: Object, to: Object, reason: string, mode: string}) => void} [input.onSwitch]
 *   Called once the model that took over starts answering
 * @returns {Object|null}
 */
export function buildFailoverPlan({
  policy,
  models,
  app = null,
  user = null,
  model,
  routing = null,
  needs = {},
  askOnly = false,
  level = null,
  autoForChat = false,
  requested = null,
  onSwitch = null
}) {
  if (!model) return null;
  const routed = Boolean(routing?.level);
  const configured = failoverModeFor(policy, app?.id);
  if (configured === 'off') return null;
  if (!routed && !(model.failover?.models || []).length) return null;
  // "Automatisch" left the choice to iHub: it switches on its own.
  const mode = askOnly
    ? 'ask'
    : routed || (configured === 'ask' && autoForChat)
      ? 'auto'
      : configured;
  const chatLevel = routed ? routing.level : level || null;
  let pending = null;
  const plan = {
    mode,
    current: null,
    /** The id of the model the person or the app chose. */
    original: requested || model.id,
    answerStarted: false,
    needs,
    maxWaitMs: (policy?.failover?.maxWaitSeconds ?? 20) * 1000,
    circuit: policy?.failover?.circuit,
    /**
     * What the call about to be sent needs: measured on the messages it
     * really sends (tool results and a continued transcript included).
     *
     * @param {Object} params - The params of `LLMClient.execute`
     */
    observe(params) {
      const offered = params?.options?.tools;
      plan.needs = failoverNeeds({
        messages: params?.messages,
        tools: Array.isArray(offered) ? offered.length > 0 : plan.needs?.tools === true,
        maxTokens: params?.options?.maxTokens ?? null
      });
    },
    /**
     * The next model to try after `failed`, or null.
     *
     * @param {Object} failed
     * @param {Set<string>} tried
     */
    next(failed, tried) {
      if (plan.answerStarted) return null;
      return (
        failoverCandidates({
          policy,
          models,
          app,
          user,
          original: model,
          chatLevel,
          routed,
          needs: plan.needs,
          tried: new Set([...(tried || []), failed.id])
        })[0] || null
      );
    },
    /**
     * Whether another model could take over from `active` now, leaving out the
     * models this call tried already.
     *
     * @param {Object} [active] - The model the call runs on
     * @param {Set<string>} [tried]
     */
    hasCandidate(active = plan.current || model, tried = new Set()) {
      return Boolean(plan.next(active, tried));
    },
    /** Move the turn to `to`; recorded once `to` starts answering ({@link confirm}). */
    switchTo(to, { from, reason }) {
      plan.current = to;
      pending = { from, to, reason };
    },
    /** Go back to `to`, the model the call left, with no switch recorded. */
    returnTo(to) {
      plan.current = to;
      pending = null;
    },
    /** The model the turn runs on now answered: a switch to it is recorded. */
    confirm() {
      if (!pending) return;
      const { from, to, reason } = pending;
      pending = null;
      plan.switched = { requested: model.id, reason, mode };
      if (typeof onSwitch === 'function') onSwitch({ from, to, reason, mode });
    },
    /** The person saw the first words of the answer: no switch after this. */
    started() {
      plan.answerStarted = true;
    }
  };
  return plan;
}
