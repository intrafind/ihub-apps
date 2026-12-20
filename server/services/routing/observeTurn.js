// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The observe mode of automatic model routing (concept
 * `concepts/auto-model-routing-2026-12/`, "Observe mode"): a shadow check of
 * real chat turns. It works out the turn's level and what routing would do
 * with the model the turn uses, and counts that. It changes nothing: the
 * model stays, nothing is written to the chat, and an error never reaches the
 * turn.
 *
 * The check runs after the turn has moved on (`setImmediate`), so it adds no
 * latency to the answer. In observe mode the whole conversation is scanned on
 * each turn, because nothing is stored on the chat yet; very long
 * conversations are scanned at their start and their end.
 *
 * @module services/routing/observeTurn
 */
import configCache from '../../configCache.js';
import { filterModelsForApp } from '../chat/RequestBuilder.js';
import { filterResourcesByPermissions } from '../../utils/authorization.js';
import { textOf } from '../guardrails/messageParts.js';
import { recordRoutingAssessment } from '../../telemetry/metrics.js';
import { errorTypeOf, withSpan } from '../../telemetry/spans.js';
import logger from '../../utils/logger.js';
import { assessEligibility } from './decide.js';
import { routingModeFor } from './routingPolicy.js';
import { assessLevel } from './sensitivity.js';

/** The most characters one observed turn scans: the first and last half of this. */
export const MAX_OBSERVED_CHARS = 256 * 1024;

/**
 * Everything of a conversation that would be sent and is scanned: the text of
 * user and assistant messages and the text of their files.
 *
 * @param {Array<Object>} messages
 * @returns {string}
 */
export function conversationText(messages) {
  const pieces = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue;
    const text = textOf(message.content);
    if (text) pieces.push(text);
    for (const file of [message.fileData].flat()) {
      if (file && typeof file.content === 'string' && file.content) pieces.push(file.content);
    }
  }
  const text = pieces.join('\n\n');
  if (text.length <= MAX_OBSERVED_CHARS) return text;
  const half = MAX_OBSERVED_CHARS / 2;
  return `${text.slice(0, half)}\n\n${text.slice(-half)}`;
}

/**
 * The models a turn may use: the app's filter and the person's model
 * permissions, as the request builder applies them.
 *
 * @param {Array<Object>} models
 * @param {Object|null} app
 * @param {Object|null} user
 * @returns {Array<Object>}
 */
export function candidateModels(models, app, user) {
  const forApp = filterModelsForApp(Array.isArray(models) ? models : [], app || {});
  if (!user?.permissions) return forApp;
  return filterResourcesByPermissions(forApp, user.permissions.models || new Set());
}

/**
 * Assess one turn now and count the result. Never throws.
 *
 * @param {Object} input - As for {@link observeSensitivity}, with `text` instead of `messages`
 * @returns {Promise<Object|null>} The assessment (content-free), or null when it failed
 */
export async function assessObservedTurn({
  policy,
  mode,
  user,
  appId,
  app,
  modelId,
  text,
  models
}) {
  const started = process.hrtime.bigint();
  try {
    return await withSpan(
      'assess_sensitivity',
      { attributes: { 'ihub.routing.mode': mode, ...(appId ? { 'app.id': appId } : {}) } },
      span => {
        const level = assessLevel(policy, {
          text,
          appId,
          groups: Array.isArray(user?.groups) ? user.groups : []
        });
        const eligibility = assessEligibility({
          levels: policy.levels,
          level: level.level,
          candidates: candidateModels(models, app, user),
          modelId
        });
        const seconds = Number(process.hrtime.bigint() - started) / 1e9;
        span.setAttributes({
          'ihub.routing.outcome': eligibility.outcome,
          'ihub.routing.level_rank': level.rank,
          'ihub.routing.rules': level.levelSources
            .filter(source => source.source === 'rule')
            .map(source => source.id),
          'ihub.routing.eligible_count': eligibility.eligible.length,
          'ihub.routing.dropped_clearance': eligibility.dropped.clearance,
          'ihub.routing.detector_error': level.detectorError,
          'ihub.routing.truncated': level.truncated
        });
        recordRoutingAssessment({
          mode,
          outcome: eligibility.outcome,
          levelRank: level.rank,
          detectorError: level.detectorError,
          seconds
        });
        return {
          level: level.level,
          rank: level.rank,
          levelSources: level.levelSources.map(({ source, id, count }) => ({
            source,
            ...(id !== undefined ? { id } : {}),
            ...(count !== undefined ? { count } : {})
          })),
          outcome: eligibility.outcome,
          eligible: eligibility.eligible,
          dropped: eligibility.dropped
        };
      }
    );
  } catch (error) {
    logger.warn('Model routing observe check failed', {
      component: 'ModelRouting',
      errorType: errorTypeOf(error)
    });
    return null;
  }
}

/**
 * Observe a chat turn, when model routing is in observe mode for its app.
 * Returns at once; the check runs afterwards.
 *
 * @param {Object} input
 * @param {Object} [input.user] - The person (groups, permissions)
 * @param {string} [input.appId]
 * @param {Object} [input.app] - The app config
 * @param {string|null} [input.modelId] - The model the turn is about to use
 * @param {Array<Object>} input.messages - The conversation that will be sent
 * @param {Object} [input.policy] - Defaults to the cached `modelRouting.json`
 * @param {Array<Object>} [input.models] - Defaults to the cached models
 * @param {(fn: Function) => void} [input.schedule] - Defaults to `setImmediate`
 * @returns {boolean} Whether a check was scheduled
 */
export function observeSensitivity({
  user,
  appId,
  app,
  modelId = null,
  messages,
  policy = configCache.getModelRouting(),
  models,
  schedule = setImmediate
}) {
  try {
    const mode = routingModeFor(policy, appId);
    if (mode !== 'observe') return false;
    // The text is taken now: the conversation may change once the turn runs.
    const text = conversationText(messages);
    const modelList = models ?? configCache.getModels()?.data ?? [];
    schedule(() => {
      // Never rejects: assessObservedTurn catches everything itself.
      void assessObservedTurn({ policy, mode, user, appId, app, modelId, text, models: modelList });
    });
    return true;
  } catch (error) {
    logger.warn('Model routing observe check could not start', {
      component: 'ModelRouting',
      errorType: errorTypeOf(error)
    });
    return false;
  }
}
