// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the new workflow engine tells telemetry about a run and its steps, in
 * the closed sets of `telemetry/metrics.js`. No input, output, title or file
 * name goes on any signal.
 *
 * @module services/workflow/v2/runTelemetry
 */

import configCache from '../../../configCache.js';
import { currentClientChannel } from '../../../telemetry/channel.js';
import { enclosingStart } from '../../../telemetry/traces.js';
import { principalTypeOf } from '../../run/principalTypes.js';
import { STEP_STATUS } from './plan.js';

/**
 * What starts a run with nobody present: a trigger's schedule, webhook or new
 * mail. The trigger manager reads the same set, so a new kind of trigger
 * cannot start runs the engine takes for a person's.
 */
export const UNATTENDED_STARTS = new Set(['schedule', 'webhook', 'mail']);

/** Clients a person sits in front of, although they sign in with an OAuth token. */
const PERSON_CHANNELS = new Set(['office', 'browser_extension', 'teams', 'nextcloud']);

/**
 * What started a run (`ihub.workflow.started_by`, `metrics.js#WORKFLOW_STARTS`).
 *
 * @param {Object} options - The start options of the engine.
 * @param {string|null} [options.triggeredBy] - The trigger that started it.
 * @param {boolean} [options.test] - A test run from the workflow editor.
 * @param {Object} [options.user] - Whom the run acts for.
 * @returns {string}
 */
export function startedByOf({ triggeredBy, test, user } = {}) {
  if (test === true) return 'test';
  if (triggeredBy) return triggeredBy;
  const around = enclosingStart();
  if (around) return around;
  const channel = currentClientChannel({ user, platform: configCache.getPlatform?.() });
  if (channel === 'mcp' || channel === 'a2a') return channel;
  // The add-ins act with a token of the person who uses them.
  if (PERSON_CHANNELS.has(channel)) return 'person';
  const principal = principalTypeOf(user);
  if (principal === 'client') return 'api';
  return principal === 'user' ? 'person' : 'other';
}

/**
 * The origin the model work of a run's steps gets (`run/RunContext.js`). A mail
 * or a webhook call brings text from outside, so its steps start tainted: before
 * an Agent step's tool changes something outside iHub, the run asks its owner
 * (`seams/taintGate.js`), unless the trigger is set to change things without asking.
 * On a schedule that holds from the moment the run read something from outside.
 *
 * @param {string} startedBy - {@link startedByOf}
 * @returns {'person'|'schedule'|'webhook'}
 */
export function stepOriginOf(startedBy) {
  if (startedBy === 'mail') return 'webhook';
  return UNATTENDED_STARTS.has(startedBy) ? startedBy : 'person';
}

/**
 * How a step ended, for its span and its duration. A step that waits for a
 * person did its part (`ok`): the waiting time has its own metric.
 *
 * @param {string} status - The step's status after it ran, or `stopped`.
 * @param {{code?: string}} [error] - The error of a failed step.
 * @returns {{outcome: 'ok'|'error'|'cancelled', code?: string}}
 */
export function endOfStep(status, error) {
  if (status === 'stopped') return { outcome: 'cancelled' };
  if (status !== STEP_STATUS.FAILED) return { outcome: 'ok' };
  return { outcome: 'error', code: error?.code };
}
