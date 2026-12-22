// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The clearance check for calls that name a model outside the chat: the
 * OpenAI-compatible API (`/v1/chat/completions`, `/v1/responses`) and
 * workflow runs. In enforce mode such a call reaches only a model cleared
 * for what the messages hold.
 *
 * A caller here cannot answer the chat's dialog, so there is no way out: no
 * expert override, no dismissal, no confirmation, no approval request, and
 * the call is never moved to another model behind the caller's back. A
 * refusal names the level and the models cleared for it, so the caller can
 * pick one.
 */

import { recordRoutingAssessment } from '../../telemetry/metrics.js';
import { CLEARANCE_REFUSAL, ENFORCE_OUTCOMES, enforceManualPick } from './enforceTurn.js';
import { routingModeFor } from './routingPolicy.js';

/**
 * Check a call to a model the caller named.
 *
 * @param {Object} params
 * @param {Object|null} params.policy - The routing policy (`configCache.getModelRouting()`)
 * @param {Object|null} params.user - The caller
 * @param {Object|null} [params.app] - The app the call runs in, if any
 * @param {string|null} [params.appId] - Its id, for an app's own routing mode
 * @param {Object} params.model - The model the call goes to
 * @param {Array<Object>} params.models - Every configured model
 * @param {Array<Object>} params.messages - What the call sends
 * @param {string|null} [params.storedLevel] - The level a stored conversation already reached
 * @param {string[]} [params.dismissedRules] - Soft rules set aside in that conversation
 * @returns {null|{level: string, modelId: string, clearedModels: string[]}} null
 *   when the call may go; otherwise what the refusal says
 */
export function checkCallClearance({
  policy,
  user,
  app = null,
  appId = null,
  model,
  models,
  messages,
  storedLevel = null,
  dismissedRules = []
}) {
  if (!model || routingModeFor(policy, appId) !== 'enforce') return null;
  const started = process.hrtime.bigint();
  const pick = (scope, list) =>
    enforceManualPick({
      // Never moved to another model: the caller named this one.
      policy: { ...policy, manualSelection: 'block' },
      user: scope.user,
      app: scope.app,
      appId,
      models: list,
      modelId: model.id,
      messages,
      storedLevel,
      dismissedRules
    });
  let result = pick({ user, app }, Array.isArray(models) ? models : []);
  if (checkedModelOf(result) !== model.id) {
    // The model is not among those the app and the caller's permissions list
    // (the caller resolved it another way): check exactly that model, never
    // a default in its place.
    result = pick({ user: { ...user, permissions: undefined }, app: null }, [model]);
  }
  recordRoutingAssessment({
    mode: 'enforce',
    outcome: result.outcome,
    levelRank: result.levelRank,
    detectorError: result.detectorError,
    seconds: Number(process.hrtime.bigint() - started) / 1e9
  });
  if (result.outcome === ENFORCE_OUTCOMES.PASSED) return null;
  const details = result.refusal?.code === CLEARANCE_REFUSAL ? result.refusal.details : null;
  return {
    modelId: model.id,
    level: details?.level ?? null,
    clearedModels: Array.isArray(details?.clearedModels) ? details.clearedModels : []
  };
}

/** The model an enforce result is about. */
function checkedModelOf(result) {
  return result.pass?.modelId ?? result.refusal?.details?.modelId ?? null;
}
