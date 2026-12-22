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
 * The check runs after the turn has moved on (`setImmediate`), so the answer
 * does not wait for it; it still uses CPU on the same worker. In observe mode the whole conversation is scanned on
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
import { routingGroupsOf } from './routingGroups.js';

/** The most characters one observed turn scans: the first and last half of this. */
export const MAX_OBSERVED_CHARS = 256 * 1024;

const SEPARATOR = '\n\n';

/**
 * The texts of a conversation that would be sent and are scanned: the text of
 * user and assistant messages, the text of their files and the host context
 * a message carries (the email, meeting or page an add-in sends along, which
 * the prompt renders next to the typed text). Cheap: it only collects the
 * strings, nothing is copied.
 *
 * @param {Array<Object>} messages
 * @returns {string[]}
 */
export function conversationPieces(messages) {
  const pieces = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue;
    const text = textOf(message.content);
    if (text) pieces.push(text);
    for (const file of [message.fileData].flat()) {
      if (file && typeof file.content === 'string' && file.content) pieces.push(file.content);
    }
    if (message.hostContext) stringsOf(message.hostContext, pieces, 0);
  }
  return pieces;
}

/** How deep the strings of a host context are collected. */
const MAX_CONTEXT_DEPTH = 6;

/** Collect the non-empty strings of a value into `into`. */
function stringsOf(value, into, depth) {
  if (typeof value === 'string') {
    if (value) into.push(value);
    return;
  }
  if (!value || typeof value !== 'object' || depth >= MAX_CONTEXT_DEPTH) return;
  for (const entry of Array.isArray(value) ? value : Object.values(value)) {
    stringsOf(entry, into, depth + 1);
  }
}

/** The length of the pieces joined. */
function joinedLength(pieces) {
  return (
    pieces.reduce((sum, piece) => sum + piece.length, 0) +
    SEPARATOR.length * Math.max(0, pieces.length - 1)
  );
}

/**
 * Whether {@link cappedText} leaves out the middle of the pieces.
 *
 * @param {string[]} pieces - From {@link conversationPieces}
 * @returns {boolean}
 */
export function isCapped(pieces) {
  return joinedLength(pieces) > MAX_OBSERVED_CHARS;
}

/** The first `chars` characters of the joined pieces, joining only what is needed. */
function joinedHead(pieces, chars) {
  const taken = [];
  let length = 0;
  for (const piece of pieces) {
    taken.push(piece);
    length += piece.length + SEPARATOR.length;
    if (length >= chars) break;
  }
  return taken.join(SEPARATOR).slice(0, chars);
}

/** The last `chars` characters of the joined pieces, joining only what is needed. */
function joinedTail(pieces, chars) {
  const taken = [];
  let length = 0;
  for (let i = pieces.length - 1; i >= 0; i--) {
    taken.unshift(pieces[i]);
    length += pieces[i].length + SEPARATOR.length;
    if (length >= chars) break;
  }
  return taken.join(SEPARATOR).slice(-chars);
}

/**
 * The scanned text of the pieces: all of it, or for a very long conversation
 * its start and its end ({@link MAX_OBSERVED_CHARS}), without joining the rest.
 *
 * @param {string[]} pieces - From {@link conversationPieces}
 * @returns {string}
 */
export function cappedText(pieces) {
  if (!isCapped(pieces)) return pieces.join(SEPARATOR);
  const half = MAX_OBSERVED_CHARS / 2;
  return `${joinedHead(pieces, half)}${SEPARATOR}${joinedTail(pieces, half)}`;
}

/**
 * Everything of a conversation that is scanned.
 *
 * @param {Array<Object>} messages
 * @returns {string}
 */
export function conversationText(messages) {
  return cappedText(conversationPieces(messages));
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
 * The model the turn will use, in the request builder's order: the requested
 * id in its configured casing when the turn may use it; otherwise the app's
 * preferred model, the default model, or the first model the turn may use.
 *
 * @param {string|null} modelId - What the turn asked for
 * @param {Array<Object>} candidates - From {@link candidateModels}
 * @param {Object|null} app
 * @returns {string|null}
 */
export function resolveObservedModel(modelId, candidates, app) {
  const byId = id =>
    typeof id === 'string'
      ? candidates.find(model => model.id.toLowerCase() === id.toLowerCase())
      : undefined;
  const chosen =
    byId(modelId) ||
    byId(app?.preferredModel) ||
    candidates.find(model => model.default) ||
    candidates[0];
  return chosen?.id ?? null;
}

/**
 * Assess one turn now and count the result. Never throws.
 *
 * @param {Object} input - As for {@link observeSensitivity}, with `text` (or `pieces`) instead
 *   of `messages`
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
  pieces,
  models
}) {
  const started = process.hrtime.bigint();
  try {
    const scanned = typeof text === 'string' ? text : cappedText(pieces || []);
    return await withSpan(
      'assess_sensitivity',
      { attributes: { 'ihub.routing.mode': mode, ...(appId ? { 'app.id': appId } : {}) } },
      span => {
        const level = assessLevel(policy, {
          text: scanned,
          appId,
          groups: routingGroupsOf(user)
        });
        const candidates = candidateModels(models, app, user);
        const eligibility = assessEligibility({
          levels: policy.levels,
          level: level.level,
          candidates,
          modelId: resolveObservedModel(modelId, candidates, app)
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
    // The texts are collected now, since the conversation may change once the turn runs;
    // joining and scanning them happens afterwards.
    const pieces = conversationPieces(messages);
    const modelList = models ?? configCache.getModels()?.data ?? [];
    schedule(() => {
      // Never rejects: assessObservedTurn catches everything itself.
      void assessObservedTurn({
        policy,
        mode,
        user,
        appId,
        app,
        modelId,
        pieces,
        models: modelList
      });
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
