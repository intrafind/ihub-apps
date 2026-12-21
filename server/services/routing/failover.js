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
 * picked, and always switches on its own: the person left the choice to iHub.
 *
 * Pure apart from the circuit state: the caller passes the policy and models.
 *
 * @module services/routing/failover
 */
import { clearanceRank, isClearedFor, isRouterId } from '../../../shared/routing/levels.js';
import { modelSupportsTools } from '../../../shared/modelCapabilities.js';
import { LLM_ERROR_CODES } from '../loop/contracts/errors.js';
import { candidateModels } from './observeTurn.js';
import { isCircuitOpen } from './modelCircuit.js';

/** Why a model call failed over. */
export const FAILOVER_REASONS = Object.freeze({
  RATE_LIMIT: 'rate_limit',
  OVERLOADED: 'overloaded',
  UNAVAILABLE: 'unavailable',
  TIMEOUT: 'timeout',
  CIRCUIT: 'circuit'
});

/**
 * Why a failed model call may move to another model, or null when it may not.
 * Only failures that say nothing about the question count: a bad request, a
 * refusal, a guardrail block, the person's own usage limit or a missing key
 * (401/403, the admin's problem) never do.
 *
 * @param {Error & {code?: string, status?: number|null, providerCode?: string|null}} err
 * @returns {string|null} One of {@link FAILOVER_REASONS}
 */
export function failoverReasonOf(err) {
  if (!err || typeof err !== 'object') return null;
  const status = typeof err.status === 'number' ? err.status : null;
  if (status === 429 || (status === null && err.code === LLM_ERROR_CODES.RATE_LIMITED)) {
    return FAILOVER_REASONS.RATE_LIMIT;
  }
  if (status === 503 || status === 529) return FAILOVER_REASONS.OVERLOADED;
  if (status === 502 || status === 504) return FAILOVER_REASONS.UNAVAILABLE;
  if (status !== null) return null;
  if (err.code === LLM_ERROR_CODES.TIMEOUT) {
    return err.providerCode === 'CONNECT_TIMEOUT'
      ? FAILOVER_REASONS.UNAVAILABLE
      : FAILOVER_REASONS.TIMEOUT;
  }
  if (err.code === LLM_ERROR_CODES.NETWORK) {
    // A name that does not resolve is a setup mistake, not an outage.
    return err.providerCode === 'DNS' ? null : FAILOVER_REASONS.UNAVAILABLE;
  }
  return null;
}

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
  const byApp = appId ? failover.appModes?.[appId] : undefined;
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
 * @returns {{tools: boolean, vision: boolean, tokens: number}}
 */
export function failoverNeeds({ messages, tools = false } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const vision = list.some(
    message =>
      [message?.imageData].flat().some(image => image && typeof image === 'object') ||
      (Array.isArray(message?.content) &&
        message.content.some(part => typeof part?.type === 'string' && part.type.includes('image')))
  );
  return { tools: tools === true, vision, tokens: estimatedTokens(list) };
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
  if (Number.isFinite(window) && window > 0 && needs.tokens > window) return false;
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
    for (const model of allowed) {
      if (model.routing?.autoSelectable === false) continue;
      if (!ordered.includes(model)) ordered.push(model);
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
 * next turn tries the person's model again.
 *
 * @param {Object} input
 * @param {Object} input.policy - A validated `modelRouting.json`
 * @param {Array<Object>} input.models
 * @param {Object|null} [input.app]
 * @param {Object|null} [input.user]
 * @param {Object} input.model - The turn's model
 * @param {Object|null} [input.routing] - The routing decision, for "Automatisch"
 * @param {Object} [input.needs] - From {@link failoverNeeds}
 * @param {(info: {from: Object, to: Object, reason: string, mode: string}) => void} [input.onSwitch]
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
  onSwitch = null
}) {
  if (!model) return null;
  const routed = Boolean(routing?.level);
  const configured = failoverModeFor(policy, app?.id);
  if (configured === 'off') return null;
  if (!routed && !(model.failover?.models || []).length) return null;
  // "Automatisch" left the choice to iHub: it switches on its own.
  const mode = routed ? 'auto' : configured;
  const chatLevel = routed ? routing.level : null;
  const plan = {
    mode,
    current: null,
    maxWaitMs: (policy?.failover?.maxWaitSeconds ?? 20) * 1000,
    circuit: policy?.failover?.circuit,
    /**
     * The next model to try after `failed`, or null.
     *
     * @param {Object} failed
     * @param {Set<string>} tried
     */
    next(failed, tried) {
      return (
        failoverCandidates({
          policy,
          models,
          app,
          user,
          original: model,
          chatLevel,
          routed,
          needs,
          tried: new Set([...tried, failed.id])
        })[0] || null
      );
    },
    /** Whether anything could take over now. */
    hasCandidate() {
      return Boolean(this.next(model, new Set()));
    },
    switchTo(to, { from, reason }) {
      plan.current = to;
      plan.switched = { requested: model.id, reason, mode };
      if (typeof onSwitch === 'function') onSwitch({ from, to, reason, mode });
    }
  };
  return plan;
}
