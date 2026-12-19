// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sends application log lines to the OpenTelemetry logs pipeline (OTLP to the
 * collector, then Loki or a SIEM) when `telemetry.logs.enabled` is on.
 *
 * The container log keeps the full line. What leaves the server is less:
 * - the message, cut to 2000 characters, with e-mail addresses, phone numbers,
 *   IBANs, JWTs, bearer tokens and key-like secrets replaced by a marker
 *   ({@link redactLogBody}): a call site that writes a login or a token into
 *   the message text must not carry it to the log backend;
 * - the severity, from the winston level;
 * - a short list of structured fields that carry no content or identity
 *   ({@link EXPORTED_FIELDS}): the component, codes, ids from config, counts;
 * - the user only pseudonymised (`telemetry/identity.js`), never the IP;
 * - the trace and span id of the active span, so a log record leads to its trace.
 *
 * `telemetry.logs.level` sets the lowest level exported (default `info`).
 *
 * @module telemetry/logBridge
 */

import winston from 'winston';
import { logs, SeverityNumber } from '@opentelemetry/api';
import { getUserIdMode, userSpanAttributes } from './identity.js';
import { redactContent } from './contentCapture.js';

/** The longest message body exported, in characters. */
const MAX_BODY_LENGTH = 2000;

/**
 * The body of an exported log record: the message, cut, then redacted.
 * Cut first, so the patterns run on at most {@link MAX_BODY_LENGTH} characters;
 * a value cut in half at the end is redacted if the patterns still see it.
 *
 * @param {unknown} message
 * @returns {string}
 */
export function redactLogBody(message) {
  const text = typeof message === 'string' ? message : String(message);
  return redactContent(text.slice(0, MAX_BODY_LENGTH));
}

/** A string value exported as it is: an id or a code, no blanks, at most 128 characters. */
const CODE_LIKE = /^[\w.:@/+-]{1,128}$/;

/** Structured fields exported as they are (primitives only). */
const EXPORTED_FIELDS = new Set([
  'component',
  'code',
  'errorCode',
  'providerCode',
  'status',
  'provider',
  'modelId',
  'appId',
  'toolId',
  'nodeType',
  'workflowId',
  'signal',
  'reason',
  'durationMs',
  'attempt',
  'count',
  'workerIndex',
  'event'
]);

/** The shape of a pseudonym from `identity.js`: 32 hex characters. */
const PSEUDONYM = /^[0-9a-f]{32}$/;

const SEVERITY = {
  error: [SeverityNumber.ERROR, 'ERROR'],
  warn: [SeverityNumber.WARN, 'WARN'],
  info: [SeverityNumber.INFO, 'INFO'],
  http: [SeverityNumber.INFO2, 'INFO'],
  verbose: [SeverityNumber.DEBUG2, 'DEBUG'],
  debug: [SeverityNumber.DEBUG, 'DEBUG'],
  silly: [SeverityNumber.TRACE, 'TRACE']
};

/**
 * The attributes of one log line that may leave the server.
 *
 * @param {Object} info - The winston log entry
 * @returns {Object}
 */
export function exportedLogAttributes(info) {
  const attributes = {};
  for (const key of EXPORTED_FIELDS) {
    const value = info?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) attributes[key] = value;
    else if (typeof value === 'boolean') attributes[key] = value;
    // Ids and codes only: some call sites put a raw error message into `reason`
    // or `status`, and free text can echo a prompt or a provider's answer.
    else if (typeof value === 'string' && CODE_LIKE.test(value)) attributes[key] = value;
  }
  const error = info?.error;
  if (error && typeof error === 'object') {
    const type = typeof error.code === 'string' ? error.code : error.name;
    if (typeof type === 'string' && /^[\w.]{1,64}$/.test(type)) attributes['error.type'] = type;
  }
  return { ...attributes, ...userAttributes(info) };
}

/**
 * The user of a log line, as an exported attribute. A `userId` the caller
 * logged is pseudonymised (or left out) by the mode in effect. A line without
 * one may carry the `user.hash` the logger took from the request context
 * (`utils/logger.js`): it is already the pseudonym and is passed on as it is,
 * but only when it has a pseudonym's shape and the mode is not `off`.
 *
 * @param {Object} [info] - The winston log entry
 * @returns {Object} What `userSpanAttributes()` returns for the mode, or `{}`
 */
function userAttributes(info) {
  if (info?.userId !== undefined) return userSpanAttributes(info.userId);
  const hash = info?.['user.hash'];
  if (getUserIdMode() !== 'off' && typeof hash === 'string' && PSEUDONYM.test(hash)) {
    return { 'user.hash': hash };
  }
  return {};
}

/** A winston transport that emits OpenTelemetry log records. */
export class OtelLogTransport extends winston.Transport {
  constructor({ level = 'info' } = {}) {
    super({ level });
    this.otelLogger = logs.getLogger('ihub-apps');
  }

  log(info, callback) {
    try {
      const [severityNumber, severityText] = SEVERITY[info.level] || SEVERITY.info;
      this.otelLogger.emit({
        severityNumber,
        severityText,
        body: redactLogBody(info.message),
        attributes: exportedLogAttributes(info)
      });
    } catch {
      /* logging must never break the caller */
    }
    callback();
  }
}
