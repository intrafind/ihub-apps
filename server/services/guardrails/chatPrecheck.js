// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The check of a chat message before its turn starts (#4432 slice 4).
 *
 * In a chat a person can answer a guardrail, so the chat asks before anything
 * is stored or sent to a model:
 *
 * - A guardrail that warns refuses the message with `428 GUARDRAIL_WARNING`.
 * - A guardrail that blocks refuses it with `403 GUARDRAIL_BLOCKED`.
 * - Where the person may overrule every guardrail that acted
 *   (`override` of the guardrail, owner decision 2026-12-19), the refusal
 *   carries a confirmation token. Sent back with the same message
 *   ("Send anyway", with a reason when the guardrail asks for one), the
 *   message goes through: the overrides are stored with the message, audited,
 *   counted as the security event `guardrail_overridden`, and recorded as
 *   `overridden` events by the model call's own check.
 *
 * The check reads what the person wrote and the text of the files that came
 * with it. A refusal carries the guardrails' names and messages, the kinds it
 * found and the offsets in the person's own message; never the text.
 *
 * `LLMClient` stays the backstop for everything else (`contentGuardrails.js`):
 * the pre-check hands it the ids the person confirmed, and the model call's
 * check lets those through for this message only.
 *
 * @module services/guardrails/chatPrecheck
 */
import crypto from 'node:crypto';
import { checkText } from './GuardrailChain.js';
import { mayOverride, resolveApplicable } from './guardrailConfig.js';
import { isModelCheckGuardrail } from '../../../shared/guardrails/kinds.js';
import { recordGuardrailResults } from './guardrailEvents.js';
import { getInstallationSecrets } from './detectors/secrets.js';
import { OFF_THREAD_MIN_CHARS, runChainOffThread } from './checkPool.js';
import { addRemoteFindings } from './remoteDetectors.js';
import { withEntities } from './detectors/entities/entityDetection.js';
import { guardrailMessage } from './contentGuardrails.js';
import { issueConfirmation, verifyConfirmation } from './confirmationToken.js';
import { logAudit } from '../AuditLogService.js';
import { recordSecurityEvent } from '../../telemetry/metrics.js';
import {
  MAX_OVERRIDE_REASON_CHARS,
  MAX_OVERRIDES,
  storableOverrides
} from '../../../shared/guardrails/overrides.js';
import logger from '../../utils/logger.js';

const COMPONENT = 'GuardrailPrecheck';

/** Most offsets a refusal names. */
const MAX_FINDINGS = 50;

/** The parts the pre-check reads. */
const PRECHECK_PARTS = new Set(['userMessage', 'attachments']);

/** A guardrail's name in the person's language. */
function nameOf(guardrail, language) {
  const name = guardrail?.name || {};
  const base = typeof language === 'string' ? language.split('-')[0] : null;
  return String(
    (language && name[language]) || (base && name[base]) || name.en || guardrail?.id || ''
  ).slice(0, 200);
}

/**
 * The hash a confirmation binds: what the person wrote and the files' text.
 *
 * @param {Array<{part: string, text: string}>} parts
 * @returns {string}
 */
export function contentHashOf(parts) {
  const hash = crypto.createHash('sha256');
  for (const { part, text } of parts) hash.update(part).update('\0').update(text).update('\0');
  return hash.digest('base64url');
}

function sumKinds(results) {
  const kinds = {};
  for (const result of results) {
    for (const [kind, count] of Object.entries(result.kinds || {})) {
      kinds[kind] = (kinds[kind] || 0) + count;
    }
  }
  return kinds;
}

/**
 * Run the chain over the parts: on the event loop, or in the check thread for
 * a long text (a large attachment). A failed thread falls back to the event
 * loop, so a guardrail is never skipped.
 */
async function runCheck(params, deps) {
  const local = await runLocalCheck(params, deps);
  // The guardrails' check services (#4434), with what the chain found. A
  // message that a guardrail refuses for good is not sent to any service: only
  // where the person may overrule every refusal is it asked, so the person
  // sees everything at once. The model call asks again; an answer is kept a
  // minute, so the same text is not sent twice.
  const byId = new Map(params.guardrails.map(guardrail => [guardrail.id, guardrail]));
  const refusedForGood = local.results.some(
    result =>
      result.action === 'block' &&
      !(
        result.findings.length > 0 &&
        !result.failure &&
        mayOverride(byId.get(result.guardrailId), params.user)
      )
  );
  return addRemoteFindings(
    local,
    {
      guardrails: params.guardrails,
      parts: params.parts,
      stage: 'input',
      unattended: false,
      exhaustive: !refusedForGood,
      signal: params.signal,
      context: {
        requestId: params.requestId,
        appId: params.appId,
        modelId: params.modelId,
        user: params.user,
        language: params.language
      },
      modelChecks: true
    },
    { call: deps.callWebhook, callModelCheck: deps.callModelCheck }
  );
}

async function runLocalCheck({ guardrails, parts, user, appId, modelId, signal }, deps) {
  const request = {
    stage: 'input',
    parts,
    user,
    appId,
    modelId,
    unattended: false,
    exhaustive: true,
    guardrails
  };
  const secrets = deps.secrets || getInstallationSecrets;
  const length = parts.reduce((sum, part) => sum + part.text.length, 0);
  const offThread = deps.offThread === undefined ? runChainOffThread : deps.offThread;
  const run = async lookup => {
    if (offThread && length >= OFF_THREAD_MIN_CHARS) {
      try {
        const needsSecrets = guardrails.some(guardrail =>
          guardrail.detectors?.some(detector => detector.type === 'secrets')
        );
        return await offThread({
          guardrails,
          parts,
          unattended: false,
          exhaustive: true,
          secrets: needsSecrets ? secrets() : [],
          ...(lookup ? { entities: lookup.toJSON() } : {})
        });
      } catch (error) {
        logger.warn('Guardrail check thread failed; checking on the event loop', {
          component: COMPONENT,
          error: error?.code || error?.name
        });
      }
    }
    return checkText(request, { secrets, entities: lookup?.find ?? null });
  };
  // An entity model reads the texts first, in its own thread (#4434).
  return withEntities(guardrails, run, { signal });
}

/**
 * Check a chat message before its turn starts.
 *
 * @param {Object} params
 * @param {Object|null} params.user - The resolved principal
 * @param {string|null} params.ownerId - Who the confirmation is bound to: the
 *   user id, or a guest's owner id
 * @param {string} params.chatId
 * @param {string} params.appId
 * @param {string|null} [params.modelId]
 * @param {string} params.content - What the person wrote, as sent
 * @param {string} [params.attachments] - The text of the files that came with it
 * @param {string} [params.language]
 * @param {{token?: string, reason?: string}} [params.confirmation]
 * @param {string} [params.surface='chat']
 * @param {boolean} [params.replay=false] - A turn rebuilt from its job: the
 *   message was checked, and its overrides audited, when it was posted
 * @param {AbortSignal} [params.signal] - Stops waiting for the check services
 * @param {string} [params.requestId] - Sent to the check services
 * @param {Object} [deps] - Seams for tests: `resolve`, `secrets`, `record`, `offThread`, `now`
 * @returns {Promise<{refusal: {status: number, code: string, message: string, details: Object}}
 *   | {precheck: {confirmed: string[], text: string}|null, overrides: Object[]}>}
 */
export { storableOverrides };

export async function precheckChatMessage(
  {
    user,
    ownerId,
    chatId,
    appId,
    modelId = null,
    content,
    attachments = '',
    language,
    confirmation,
    surface = 'chat',
    replay = false,
    signal,
    requestId = null
  },
  deps = {}
) {
  const none = { precheck: null, overrides: [] };
  const resolve = deps.resolve || (call => resolveApplicable(call));
  // A model check that warns is asked here (#4435): a warning needs the
  // person's answer before the turn starts. One that observes or blocks runs
  // beside the model call instead (`LLMClient`).
  const guardrails = resolve({ stage: 'input', user, appId, modelId, modelChecks: 'include' })
    .filter(guardrail => !isModelCheckGuardrail(guardrail) || guardrail.action === 'warn')
    .filter(guardrail => guardrail.scope.some(part => PRECHECK_PARTS.has(part)));
  if (guardrails.length === 0) return none;
  const parts = [
    { part: 'userMessage', text: typeof content === 'string' ? content : '' },
    { part: 'attachments', text: typeof attachments === 'string' ? attachments : '' }
  ].filter(part => part.text);
  if (parts.length === 0) return none;

  const checked = await runCheck(
    { guardrails, parts, user, appId, modelId, signal, requestId, language },
    deps
  );
  const acting = checked.results.filter(
    result => result.action === 'warn' || result.action === 'block'
  );
  // Nothing to ask: the model call's own check records what it finds.
  if (acting.length === 0) return none;

  const byId = new Map(guardrails.map(guardrail => [guardrail.id, guardrail]));
  // A guardrail whose check failed (and that refuses on failure) found
  // nothing a person could judge: it cannot be overruled.
  const overridable = result =>
    result.findings.length > 0 &&
    !result.failure &&
    mayOverride(byId.get(result.guardrailId), user);
  // At most as many as a message stores (`MAX_OVERRIDES`): a confirmation
  // that could not be stored whole is not offered.
  const allOverridable = acting.length <= MAX_OVERRIDES && acting.every(overridable);
  const actingIds = acting.map(result => result.guardrailId);
  const contentHash = contentHashOf(parts);
  const bound = { userId: ownerId ?? user?.id ?? null, chatId, appId, contentHash };
  const now = deps.now ?? Date.now();
  const reasonRequired = acting.some(
    result => byId.get(result.guardrailId)?.override?.reasonRequired === true
  );
  const context = {
    stage: 'input',
    user,
    chatId,
    appId,
    modelId,
    surface,
    source: 'server'
  };

  if (confirmation?.token) {
    const verified = verifyConfirmation(confirmation.token, bound, now);
    if (!verified.valid) {
      recordSecurityEvent('guardrail_confirmation_refused');
      return {
        refusal: {
          status: 400,
          code: 'GUARDRAIL_CONFIRMATION_INVALID',
          message:
            'The confirmation has expired or does not match this message. Send the message again.',
          details: { reason: verified.reason }
        }
      };
    }
    const covered = new Set(verified.guardrailIds);
    if (allOverridable && actingIds.every(id => covered.has(id))) {
      const reason =
        typeof confirmation.reason === 'string'
          ? confirmation.reason.trim().slice(0, MAX_OVERRIDE_REASON_CHARS)
          : '';
      if (reasonRequired && !reason) {
        return {
          refusal: {
            status: 400,
            code: 'GUARDRAIL_REASON_REQUIRED',
            message: 'Say why you send this message anyway.',
            details: { guardrailIds: actingIds }
          }
        };
      }
      const at = new Date(now).toISOString();
      const overrides = storableOverrides(
        acting.map(result => ({
          guardrailId: result.guardrailId,
          name: nameOf(byId.get(result.guardrailId), language),
          action: result.action,
          kinds: result.kinds,
          ...(reason ? { reason } : {}),
          at
        }))
      );
      if (!replay) {
        for (const result of acting) {
          logAudit({
            action: 'override',
            resource: 'guardrail',
            resourceId: result.guardrailId,
            // The person's decision; whether the turn then ran is in the chat
            // and the request log.
            summary: `A person chose to send a message despite guardrail ${result.guardrailId}`,
            source: 'web',
            ...(user ? { actor: user } : {}),
            details: {
              action: result.action,
              kinds: result.kinds,
              hasReason: Boolean(reason),
              ...(appId ? { appId } : {}),
              ...(modelId ? { modelId } : {})
            }
          });
        }
      }
      return {
        precheck: { confirmed: actingIds, text: typeof content === 'string' ? content : '' },
        overrides
      };
    }
    // The guardrails changed since the confirmation was given, or one of them
    // may not be overruled any more: ask again.
  }

  // Refused: nothing of the message goes further, so the pre-check records it.
  if (!replay) {
    const record = deps.record || recordGuardrailResults;
    record({ results: checked.results, context }).catch(error =>
      logger.warn('Could not record guardrail results', {
        component: COMPONENT,
        error: error?.message
      })
    );
  }

  const blocking = acting.some(result => result.action === 'block');
  const first = byId.get(
    (acting.find(result => result.action === 'block') || acting[0]).guardrailId
  );
  const details = {
    stage: 'input',
    guardrails: acting.map(result => {
      const guardrail = byId.get(result.guardrailId);
      return {
        id: result.guardrailId,
        name: nameOf(guardrail, language),
        message: guardrailMessage(guardrail, language),
        action: result.action,
        kinds: result.kinds,
        ...(result.action === 'warn' && Array.isArray(guardrail?.warnChoices)
          ? { choices: [...guardrail.warnChoices] }
          : {}),
        ...(guardrail?.override?.reasonRequired ? { reasonRequired: true } : {})
      };
    }),
    kinds: sumKinds(acting),
    findings: acting
      .flatMap(result => result.findings)
      .filter(finding => finding.part === 'userMessage')
      .slice(0, MAX_FINDINGS)
      .map(({ kind, start, end }) => ({ kind, part: 'userMessage', start, end })),
    ...(acting.some(result => result.findings.some(finding => finding.part === 'attachments'))
      ? { inAttachments: true }
      : {}),
    ...(allOverridable
      ? {
          overridable: true,
          reasonRequired,
          confirmation: issueConfirmation({ ...bound, guardrailIds: actingIds, now })
        }
      : {})
  };
  return {
    refusal: blocking
      ? {
          status: 403,
          code: 'GUARDRAIL_BLOCKED',
          message: guardrailMessage(first, language),
          details
        }
      : {
          status: 428,
          code: 'GUARDRAIL_WARNING',
          message: guardrailMessage(first, language),
          details
        }
  };
}
