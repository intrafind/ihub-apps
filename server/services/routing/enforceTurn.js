// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Enforce mode of automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, "The user's view", "Override" and
 * "False positives: ways out"): a model the person picked by hand must be
 * cleared for how sensitive the chat is.
 *
 * When it is not, the admin's `manualSelection` decides: `block` refuses the
 * message and names the ways out, `reroute` lets a cleared model answer,
 * `warn` asks the person to confirm (only up to `warnUpToLevel`). The ways out
 * of a block:
 *
 * - `expert`: a member of an override group sends anyway (with a reason when
 *   the policy asks for one);
 * - `dismiss`: anyone may set aside the `soft` rules that raised the level
 *   ("Einstufung falsch"), with a reason; `hard` rules, minimum levels and
 *   the chat's earlier level stay;
 * - `mask`: when masking what the detectors found in the new message brings
 *   the chat down to the model's clearance, the person may send it masked;
 * - `review`: the person asks an admin to approve the model for this chat;
 *   an approval (`approval`) lets the chat use the model up to the level the
 *   admin saw, for some days;
 * - another, cleared model.
 *
 * Pure apart from the cached compile of the policy: no I/O, no clock, no
 * audit. The caller stores, audits and counts.
 *
 * @module services/routing/enforceTurn
 */
import { detectPatterns } from '../../../shared/guardrails/detect.js';
import { BUILTIN_KINDS } from '../../../shared/guardrails/kinds.js';
import { maskText } from '../../../shared/guardrails/mask.js';
import {
  clearanceRank,
  highestLevel,
  isClearedFor,
  isRouterId,
  levelRank
} from '../../../shared/routing/levels.js';
import { decideRoute, levelReason, ROUTING_REFUSALS } from './decide.js';
import { assessTurn, softRuleIds } from './assessTurn.js';
import { candidateModels } from './observeTurn.js';
import { routerCandidates, turnNeeds } from './routeTurn.js';
import { routingGroupsOf } from './routingGroups.js';

/** The refusal of a model picked by hand that is not cleared for the chat. */
export const CLEARANCE_REFUSAL = 'ROUTING_MODEL_NOT_CLEARED';

/** The ways a person sends to a model that is not cleared anyway. */
export const CLEARANCE_OVERRIDES = Object.freeze(['expert', 'dismiss', 'confirm', 'review']);

/** What became of a model picked by hand, as `ihub.routing.decisions` counts it. */
export const ENFORCE_OUTCOMES = Object.freeze({
  PASSED: 'passed',
  OVERRIDDEN: 'overridden',
  DISMISSED: 'dismissed',
  CONFIRMED: 'confirmed',
  APPROVED: 'approved',
  REROUTED: 'rerouted',
  BLOCKED: 'blocked',
  REFUSED: 'refused'
});

const BUILTIN = new Set(BUILTIN_KINDS);

/**
 * The model a turn will use, in the request builder's order, as a config.
 *
 * @param {string|null} modelId
 * @param {Array<Object>} candidates
 * @param {Object|null} app
 * @returns {Object|null}
 */
function resolvePicked(modelId, candidates, app) {
  const byId = id =>
    typeof id === 'string'
      ? candidates.find(model => model.id.toLowerCase() === id.toLowerCase())
      : undefined;
  return (
    byId(modelId) ||
    byId(isRouterId(app?.preferredModel) ? null : app?.preferredModel) ||
    candidates.find(model => model.default) ||
    candidates[0] ||
    null
  );
}

/** Whether a message of the conversation carries audio. */
function carriesAudio(messages) {
  return messages.some(message =>
    [message?.audioData].flat().some(audio => audio && typeof audio === 'object')
  );
}

/** The text of the person's new message: the last user message of the conversation. */
function lastUserIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return i;
  }
  return -1;
}

/**
 * The detector kinds of the rules that lift the chat above a clearance: what
 * masking would have to hide.
 *
 * @param {Object} policy
 * @param {number} clearance - The model's clearance rank
 * @returns {string[]}
 */
function kindsAbove(policy, clearance) {
  const kinds = new Set();
  for (const rule of policy.levelRules || []) {
    if (rule.enabled === false || !rule.kinds) continue;
    if (levelRank(policy.levels, rule.level) <= clearance) continue;
    for (const kind of rule.kinds) if (BUILTIN.has(kind)) kinds.add(kind);
  }
  return [...kinds];
}

/**
 * The kinds to mask in the new message so that the chat fits the model, or
 * null when masking would not be enough (a value in a file or an earlier
 * message, a minimum level, a keyword, the chat's earlier level).
 *
 * @returns {string[]|null}
 */
function maskableKinds({ policy, model, messages, storedLevel, appId, groups, dismissedRules }) {
  const index = lastUserIndex(messages);
  const content = messages[index]?.content;
  if (index === -1 || typeof content !== 'string' || !content) return null;
  const kinds = kindsAbove(policy, clearanceRank(policy.levels, model));
  if (kinds.length === 0) return null;
  const { findings } = detectPatterns(content, [{ type: 'builtin', patterns: kinds }]);
  if (findings.length === 0) return null;
  const masked = maskText(content, findings);
  const replaced = messages.map((message, i) =>
    i === index ? { ...message, content: masked } : message
  );
  const after = assessTurn(policy, { messages: replaced, appId, groups, dismissedRules });
  const level = highestLevel(policy.levels, [after.level, storedLevel]);
  if (!isClearedFor(policy.levels, model, level)) return null;
  return [...new Set(findings.map(finding => finding.kind))];
}

/**
 * Check one turn's model picked by hand.
 *
 * @param {Object} input
 * @param {Object} input.policy - A validated `modelRouting.json`
 * @param {Object} [input.user] - The person (groups, permissions)
 * @param {Object|null} [input.app]
 * @param {string} [input.appId] - The configured app id
 * @param {Array<Object>} input.models - All configured models
 * @param {string|null} input.modelId - What the turn asks for
 * @param {Array<Object>} input.messages - The conversation that will be sent
 * @param {string|null} [input.storedLevel] - The level the chat reached before
 * @param {string[]} [input.dismissedRules] - Soft rules set aside earlier in this chat
 * @param {{kind: string, reason?: string, level?: string}|null} [input.override] - The way out
 *   the person chose, with the chat's level it was given for
 * @param {{modelId: string, level: string, reviewId: string}|null} [input.approval] - An
 *   admin's approval for this chat that is still valid
 * @returns {{outcome: string, levelRank: number, detectorError: boolean,
 *   pass?: {modelId: string, level: string, heldLevel: string, chatLevel: string,
 *     override?: Object},
 *   reroute?: Object, refusal?: {code: string, details?: Object}}}
 */
export function enforceManualPick({
  policy,
  user,
  app,
  appId,
  models,
  modelId,
  messages,
  storedLevel = null,
  dismissedRules = [],
  override = null,
  approval = null
}) {
  const levels = policy.levels;
  const list = Array.isArray(messages) ? messages : [];
  const groups = routingGroupsOf(user);
  const candidates = candidateModels(models, app, user).filter(model => !isRouterId(model.id));
  const model = resolvePicked(modelId, candidates, app);
  // A soft rule set aside earlier in this chat stays aside.
  const assessed = assessTurn(policy, { messages: list, appId, groups, dismissedRules });
  const soft = softRuleIds(policy);
  const isSoft = source => source.source === 'rule' && soft.has(source.id);
  const kept = assessed.levelSources;
  const assessedLevel = assessed.level;
  const stored = levelRank(levels, storedLevel) === -1 ? null : storedLevel;
  const level = highestLevel(levels, [assessedLevel, stored]);
  const base = {
    levelRank: levelRank(levels, level),
    detectorError: assessed.detectorError === true
  };
  // No model the turn may use: the request builder says so, as without routing.
  if (!model) return { ...base, outcome: ENFORCE_OUTCOMES.PASSED, pass: null };
  if (isClearedFor(levels, model, level)) {
    return {
      ...base,
      outcome: ENFORCE_OUTCOMES.PASSED,
      pass: { modelId: model.id, level, heldLevel: level, chatLevel: level }
    };
  }

  const clearance = levels[clearanceRank(levels, model)].id;
  const levelSources = stored ? [...kept, { source: 'chat', level: stored }] : kept;
  const withoutSoft = highestLevel(levels, [
    policy.unsure?.startLevel,
    ...levelSources.filter(source => !isSoft(source)).map(source => source.level)
  ]);
  const overrideGroups = new Set(policy.override?.groups || []);
  const canOverride = groups.some(group => overrideGroups.has(group));
  const reasonRequired = policy.override?.reasonRequired !== false;
  const canDismiss = levelSources.some(isSoft) && isClearedFor(levels, model, withoutSoft);
  const warnUpTo = policy.warnUpToLevel || levels[Math.min(1, levels.length - 1)].id;
  const canConfirm =
    policy.manualSelection === 'warn' && levelRank(levels, level) <= levelRank(levels, warnUpTo);

  const reason = typeof override?.reason === 'string' ? override.reason.trim() : '';
  const passWith = (outcome, accepted, chatLevel, extra = {}) => ({
    ...base,
    outcome,
    pass: {
      modelId: model.id,
      level: accepted,
      heldLevel: accepted,
      chatLevel,
      override: { kind: override.kind, level, ...(reason ? { reason } : {}), ...extra }
    }
  });
  if (
    approval &&
    approval.modelId === model.id &&
    levelRank(levels, approval.level) !== -1 &&
    levelRank(levels, level) <= levelRank(levels, approval.level)
  ) {
    // An admin read the chat and approved this model for it.
    return {
      ...base,
      outcome: ENFORCE_OUTCOMES.APPROVED,
      pass: {
        modelId: model.id,
        level: clearance,
        heldLevel: clearance,
        chatLevel: level,
        override: { kind: 'approved', level, reviewId: approval.reviewId }
      }
    };
  }
  // A way out given for a lower level does not carry over to this one.
  const givenFor = levelRank(levels, override?.level);
  const forThisLevel = givenFor === -1 || levelRank(levels, level) <= givenFor;
  if (override?.kind === 'expert' && forThisLevel && canOverride && (reason || !reasonRequired)) {
    // The person knows: the chat keeps its true level; the turn's own calls
    // may go to models as trusted as the one picked.
    return passWith(ENFORCE_OUTCOMES.OVERRIDDEN, clearance, level);
  }
  if (override?.kind === 'dismiss' && canDismiss && reason) {
    // The soft rules were wrong: the chat does not rise because of them.
    const rules = [...new Set(levelSources.filter(isSoft).map(source => source.id))];
    return passWith(ENFORCE_OUTCOMES.DISMISSED, withoutSoft, withoutSoft, { rules });
  }
  if (override?.kind === 'confirm' && canConfirm) {
    return passWith(ENFORCE_OUTCOMES.CONFIRMED, clearance, level);
  }

  if (policy.manualSelection === 'reroute') {
    const decided = decideRoute({
      levels,
      level,
      candidates: routerCandidates(policy, models, app, user),
      needs: turnNeeds(list),
      levelDefaults: policy.router?.levelDefaults
    });
    if (decided.refusal) {
      return {
        ...base,
        outcome: ENFORCE_OUTCOMES.REFUSED,
        refusal: { code: ROUTING_REFUSALS.NO_ELIGIBLE_MODEL }
      };
    }
    const { because, kinds } = levelReason({
      levels,
      level,
      levelSources,
      rules: policy.levelRules
    });
    return {
      ...base,
      outcome: ENFORCE_OUTCOMES.REROUTED,
      reroute: {
        modelId: decided.modelId,
        level,
        because,
        kinds,
        sticky: false,
        route: { id: null, source: 'default' },
        // The model the person picked, which is not cleared for this chat.
        rerouted: { from: model.id }
      }
    };
  }

  const { because, kinds } = levelReason({ levels, level, levelSources, rules: policy.levelRules });
  // Models the person could pick instead: cleared for the chat and able to
  // take the pictures and audio the conversation carries. A model Automatic
  // leaves out may still be picked by hand.
  const needs = { ...turnNeeds(list), audio: carriesAudio(list) };
  const cleared = candidates
    .filter(
      candidate =>
        candidate.enabled !== false &&
        (candidate.modelType || 'chat') === 'chat' &&
        isClearedFor(levels, candidate, level) &&
        (!needs.vision || candidate.supportsImages || candidate.supportsVision) &&
        (!needs.audio || candidate.supportsAudio === true)
    )
    .map(candidate => candidate.id);
  return {
    ...base,
    outcome: ENFORCE_OUTCOMES.BLOCKED,
    refusal: {
      code: CLEARANCE_REFUSAL,
      details: {
        modelId: model.id,
        level,
        because,
        kinds,
        clearedModels: cleared,
        canOverride,
        reasonRequired,
        canDismiss,
        canConfirm,
        canRequestReview: policy.review?.enabled !== false,
        maskKinds: maskableKinds({
          policy,
          model,
          messages: list,
          storedLevel: stored,
          appId,
          groups,
          dismissedRules
        })
      }
    }
  };
}
