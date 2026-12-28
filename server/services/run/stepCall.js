// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The record of a call a workflow step makes itself, without a model: the
 * action of an Action step, a search of a Find documents step. It is written
 * to the run's ledger as a chat's tool calls are (`tool/call`,
 * `tool/result`), so a run shows it the same way.
 *
 * @module services/run/stepCall
 */
import crypto from 'node:crypto';
import { RUN_LOG_EVENTS } from '../../../shared/runEvents.js';
import defaultRunLog from '../loop/RunLog.js';
import logger from '../../utils/logger.js';
import { countToolCall } from '../usage/workUsage.js';

/** The longest preview of a result the record keeps. */
const MAX_PREVIEW_CHARS = 2000;

function previewOf(result) {
  if (result === undefined || result === null) return null;
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  return text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS)}…` : text;
}

/**
 * Record that a step's call started. Recording never fails the step.
 *
 * @param {string} runId - The execution id.
 * @param {Object} call
 * @param {string} call.stepId
 * @param {string} call.toolId
 * @param {string} [call.name]
 * @param {Object} [call.display] - `title`, `integration`, `activityKind`,
 *   `activityOrigin`, as `utils/toolDisplay.js` decides them.
 * @param {Object} [call.args]
 * @param {{append: Function}} [runLog]
 * @returns {(end?: {result?: unknown, error?: {code?: string, message: string},
 *   resultCount?: number, readOutcome?: string, places?: Object[], sources?: Object[]}) => void}
 *   Records the end of the call; only the first end counts.
 */
export function recordStepCall(
  runId,
  { stepId, toolId, name = toolId, display = {}, args = {} },
  runLog = defaultRunLog
) {
  const segment = `step:${stepId}`;
  const callId = `call:${stepId}:${crypto.randomUUID()}`;
  const startedAt = Date.now();
  const append = (type, data) => {
    try {
      runLog.append(runId, type, { segment, stepId, step: 0, callId, toolId, ...data });
    } catch (error) {
      logger.warn('A call of a workflow step was not recorded', {
        component: 'stepCall',
        runId,
        type,
        error: error?.name || 'Error'
      });
    }
  };
  append(RUN_LOG_EVENTS.TOOL_CALL, { name, ...display, args });
  countToolCall({ toolId, runId, chatId: runLog.getRunMeta?.(runId)?.refs?.chatId ?? null });
  let ended = false;
  return ({ result, error, resultCount, readOutcome, places, sources } = {}) => {
    if (ended) return;
    ended = true;
    append(RUN_LOG_EVENTS.TOOL_RESULT, {
      name,
      resultPreview: previewOf(result),
      durationMs: Math.max(0, Date.now() - startedAt),
      ...(error
        ? {
            error: {
              ...(error.code ? { code: String(error.code) } : {}),
              message: String(error.message || 'The call failed')
            }
          }
        : {}),
      ...(Number.isInteger(resultCount) ? { resultCount } : {}),
      ...(readOutcome ? { readOutcome } : {}),
      ...(places?.length ? { places } : {})
    });
    if (sources?.length) append(RUN_LOG_EVENTS.SOURCES_ADDED, { items: sources });
  };
}
