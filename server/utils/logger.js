// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import winston from 'winston';
import { getContext } from './requestContext.js';
import { currentRunScope } from './runScope.js';
import { anonymizeIp } from './ipAnonymizer.js';
import { activeTraceIds } from '../telemetry/spans.js';
import { getUserIdMode, pseudonymise, userLogFields } from '../telemetry/identity.js';

// Default log level and format (fallback if not configured)
const DEFAULT_LOG_LEVEL = 'info';
const DEFAULT_LOG_FORMAT = 'json';

/**
 * Custom JSON formatter with fixed field order
 * Ensures consistent field ordering: component, level, timestamp, message, then other fields
 */
const orderedJsonFormat = winston.format.printf(info => {
  // Define the desired field order
  const orderedLog = {};

  // 1. Component (if present)
  if (info.component !== undefined) {
    orderedLog.component = info.component;
  }

  // 2. Log level
  orderedLog.level = info.level;

  // 3. Timestamp
  if (info.timestamp !== undefined) {
    orderedLog.timestamp = info.timestamp;
  }

  // 4. Message
  if (info.message !== undefined) {
    orderedLog.message = info.message;
  }

  // 5. Add all other fields (except the ones we've already added)
  const reservedFields = new Set(['component', 'level', 'timestamp', 'message']);
  Object.keys(info).forEach(key => {
    // Object.keys() skips symbol keys (winston's level/message/splat), so only the
    // string-keyed reserved fields need excluding.
    if (!reservedFields.has(key)) {
      orderedLog[key] = info[key];
    }
  });

  return JSON.stringify(orderedLog);
});

// Store reference to configCache (set later to avoid circular dependency)
let configCacheRef = null;

/**
 * Set configCache reference (called after configCache is initialized)
 * @param {Object} configCache - The configCache module
 */
export function setConfigCache(configCache) {
  configCacheRef = configCache;
}

/**
 * Get the current log level from platform configuration
 * @returns {string} Current log level
 */
function getLogLevel() {
  try {
    // Only try to get from config if configCache has been set
    if (configCacheRef) {
      const platformConfig = configCacheRef.getPlatform();
      return platformConfig?.logging?.level || DEFAULT_LOG_LEVEL;
    }
    return DEFAULT_LOG_LEVEL;
  } catch {
    // If config is not yet loaded, use default
    return DEFAULT_LOG_LEVEL;
  }
}

/**
 * Get the current log format from platform configuration
 * @returns {string} Current log format ('json' or 'text')
 */
function getLogFormat() {
  try {
    // Only try to get from config if configCache has been set
    if (configCacheRef) {
      const platformConfig = configCacheRef.getPlatform();
      return platformConfig?.logging?.format || DEFAULT_LOG_FORMAT;
    }
    return DEFAULT_LOG_FORMAT;
  } catch {
    // If config is not yet loaded, use default
    return DEFAULT_LOG_FORMAT;
  }
}

/**
 * Check if component filtering is enabled and get filter list
 * @returns {Object} { enabled: boolean, filter: string[] }
 */
function getComponentFilter() {
  try {
    if (configCacheRef) {
      const platformConfig = configCacheRef.getPlatform();
      const components = platformConfig?.logging?.components;
      return {
        enabled: components?.enabled || false,
        filter: components?.filter || []
      };
    }
    return { enabled: false, filter: [] };
  } catch {
    return { enabled: false, filter: [] };
  }
}

// Components that emit authentication traces. When auth debug is explicitly
// enabled these must never be suppressed by component filtering — otherwise the
// single auth-debug toggle would silently do nothing whenever an admin has a
// component filter active that happens to exclude them.
const AUTH_COMPONENTS = new Set([
  'AuthService',
  'OidcAuth',
  'NtlmAuth',
  'JwtAuth',
  'LdapAuth',
  'LdapGroupLookup',
  'ProxyAuth',
  'TeamsAuth',
  'McpAuth',
  'Authorization',
  'Auth',
  'EntraService'
]);

/**
 * Whether authentication debug logging is enabled in platform config.
 * @returns {boolean}
 */
function isAuthDebugEnabled() {
  try {
    if (configCacheRef) {
      const platformConfig = configCacheRef.getPlatform();
      return platformConfig?.auth?.debug?.enabled === true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * The level of a log entry before any formatting: `colorize` rewrites
 * `info.level` with color codes, the `Symbol.for('level')` copy stays plain.
 *
 * @param {Object} info - winston log entry
 * @returns {string}
 */
function plainLevelOf(info) {
  return info[Symbol.for('level')] || info.level;
}

/**
 * Custom filter format to filter logs by component.
 *
 * The component filter narrows what is logged to the selected components,
 * but it never hides an error: an `error` entry of any component (or of none)
 * is always logged, so a filter set up to trace one component cannot swallow
 * the failure an administrator is looking for (OB-B3).
 */
const componentFilterFormat = winston.format(info => {
  const componentFilter = getComponentFilter();

  // If filtering is not enabled, allow all logs
  if (!componentFilter.enabled) {
    return info;
  }

  // If filter list is empty, allow all logs
  if (!componentFilter.filter || componentFilter.filter.length === 0) {
    return info;
  }

  // Errors are never filtered out, whatever component logged them.
  if (plainLevelOf(info) === 'error') {
    return info;
  }

  // If log has a component and it's in the filter list, allow it
  if (info.component && componentFilter.filter.includes(info.component)) {
    return info;
  }

  // Never let component filtering hide authentication logs while auth debug is
  // switched on, so the single toggle reliably surfaces auth traces.
  if (info.component && AUTH_COMPONENTS.has(info.component) && isAuthDebugEnabled()) {
    return info;
  }

  // Otherwise, filter it out (return false to suppress the log)
  return false;
});

// JSON format for structured logging with fixed field order
const jsonFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  componentFilterFormat(),
  orderedJsonFormat
);

// Custom format for text/console output with colors
const textFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.colorize(),
  componentFilterFormat(),
  winston.format.printf(({ timestamp, level, message, component, ...meta }) => {
    const componentTag = component ? `[${component}]` : '';
    let msg = `${timestamp} [${level}]${componentTag}: ${message}`;
    if (Object.keys(meta).length > 0) {
      msg += ` ${JSON.stringify(meta)}`;
    }
    return msg;
  })
);

// File format without colors (text or JSON based on config)
const fileTextFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  componentFilterFormat(),
  winston.format.printf(({ timestamp, level, message, component, ...meta }) => {
    const componentTag = component ? `[${component}]` : '';
    let msg = `${timestamp} [${level}]${componentTag}: ${message}`;
    if (Object.keys(meta).length > 0) {
      msg += ` ${JSON.stringify(meta)}`;
    }
    return msg;
  })
);

/** Transports added with {@link addLogTransport}. */
const extraTransports = [];

/**
 * Add a transport to the logger, kept across {@link reconfigureLogger}. Used by
 * telemetry to send log records to the OpenTelemetry logs pipeline.
 *
 * @param {import('winston').transport} transport
 */
export function addLogTransport(transport) {
  extraTransports.push(transport);
  logger.add(transport);
}

/**
 * Create winston logger instance
 */
function createLogger() {
  const format = getLogFormat();
  const consoleFormat = format === 'json' ? jsonFormat : textFormat;

  const logger = winston.createLogger({
    level: getLogLevel(),
    levels: winston.config.npm.levels,
    transports: [
      new winston.transports.Console({
        format: consoleFormat
      })
    ]
  });

  // Transports added at runtime (the OpenTelemetry log bridge) survive a
  // reconfiguration.
  for (const transport of extraTransports) logger.add(transport);

  // Add file transport if file logging is enabled
  try {
    if (configCacheRef) {
      const platformConfig = configCacheRef.getPlatform();
      if (platformConfig?.logging?.file?.enabled) {
        const logFile = platformConfig.logging.file.path || 'logs/app.log';
        const fileFormat = format === 'json' ? jsonFormat : fileTextFormat;
        logger.add(
          new winston.transports.File({
            filename: logFile,
            format: fileFormat,
            maxsize: platformConfig.logging.file.maxSize || 10485760, // 10MB default
            maxFiles: platformConfig.logging.file.maxFiles || 5
          })
        );
      }
    }
  } catch {
    // Silently ignore errors during logger setup
  }

  return logger;
}

// Create the logger instance
let logger = createLogger();

/**
 * Update the logger's log level dynamically
 * @param {string} newLevel - New log level (error, warn, info, http, verbose, debug, silly)
 */
export function setLogLevel(newLevel) {
  logger.level = newLevel;
}

/**
 * Reconfigure the logger (e.g., when config changes)
 */
export function reconfigureLogger() {
  logger = createLogger();
}

/**
 * Get current log level
 * @returns {string} Current log level
 */
export function getLogLevelInfo() {
  return {
    current: logger.level,
    available: Object.keys(winston.config.npm.levels)
  };
}

/**
 * Helper function to extract component and metadata from arguments
 * Supports two patterns:
 * 1. logger.info('message', { component: 'MyComponent', ...otherMeta })
 * 2. logger.info({ component: 'MyComponent', message: 'my message', ...otherMeta })
 *
 * Also automatically redacts sensitive information from objects
 */
function processLogArgs(args) {
  let logData;

  // If first arg is an object with a message property, use it directly
  if (args.length === 1 && typeof args[0] === 'object' && args[0].message) {
    logData = args[0];
  }
  // If first arg is a string and second is an object, combine them
  else if (args.length >= 2 && typeof args[0] === 'string' && typeof args[1] === 'object') {
    logData = { message: args[0], ...args[1] };
  }
  // If first arg is a string only, convert to object
  else if (args.length === 1 && typeof args[0] === 'string') {
    logData = { message: args[0] };
  }
  // For backward compatibility with winston's multiple args
  // Convert to message with metadata
  else {
    const message = args[0];
    const meta = args.slice(1).reduce((acc, arg) => {
      if (typeof arg === 'object') {
        return { ...acc, ...arg };
      }
      return acc;
    }, {});

    if (typeof message === 'object') {
      logData = { ...message, ...meta };
    } else {
      logData = Object.keys(meta).length > 0 ? { message, ...meta } : { message };
    }
  }

  // An Error's message, name and stack are not enumerable: the spreads below
  // would drop them. Turn it into plain fields first.
  if (logData instanceof Error) logData = errorToLogFields(logData);

  // Merge per-request context (the user as `telemetry.spans.userIdMode` allows,
  // oauthClientId, ip) so logs are attributable without each call site having
  // to pass them through. Caller-provided fields always win.
  logData = mergeRequestContext(logData);
  // The same for the run the line was written for (`runScope.js`): its ids.
  logData = mergeRunScope(logData);

  // The trace this line belongs to, so a log line leads to its trace and back
  // (Loki → Tempo). Only inside an active, valid span.
  const { trace_id: traceId, span_id: spanId } = activeTraceIds();
  if (traceId && logData.trace_id === undefined) {
    logData = { ...logData, trace_id: traceId, span_id: spanId };
  }

  // Redact sensitive information from the log data
  return redactSensitiveData(logData);
}

/**
 * The fields of an Error as a new plain object: `message`, `name`, `stack`,
 * then its own enumerable keys (`code`, `statusCode`, …) not already set. The
 * Error itself is left unchanged.
 *
 * @param {Error} err
 * @returns {Object}
 */
function errorToLogFields(err) {
  const fields = { message: err.message, name: err.name, stack: err.stack };
  for (const key of Object.keys(err)) {
    if (!(key in fields)) fields[key] = err[key];
  }
  return fields;
}

/**
 * Merge fields from the active request context into the log data without
 * overriding fields explicitly set by the caller. Returns the data unchanged
 * when called outside a request (e.g. server startup, background jobs).
 *
 * The user is written as `userLogFields()` (`telemetry/identity.js`) names it:
 * `user.hash` by default, never in clear text unless
 * `telemetry.spans.userIdMode` is `clear`.
 *
 * @param {Object} logData - Structured log data.
 * @returns {Object} Log data with request context fields merged in.
 */
function mergeRequestContext(logData) {
  const ctx = getContext();
  if (!ctx) return logData;

  const merged = { ...logData };
  // The id a user quotes from `X-Request-Id` or a problem body's `requestId`.
  if (typeof ctx.requestId === 'string' && merged.requestId === undefined) {
    merged.requestId = ctx.requestId;
  }
  for (const [field, value] of Object.entries(userLogFields(ctx.userId))) {
    if (merged[field] === undefined) merged[field] = value;
  }
  if (ctx.oauthClientId !== undefined && merged.oauthClientId === undefined) {
    merged.oauthClientId = ctx.oauthClientId;
  }
  if (ctx.ip !== undefined && merged.ip === undefined) {
    const mode = getIpAnonymizationMode();
    if (mode === 'drop') {
      // omit the field entirely
    } else if (mode === 'mask') {
      merged.ip = anonymizeIp(ctx.ip);
    } else {
      merged.ip = ctx.ip;
    }
  }
  return merged;
}

/**
 * Merge the ids of the run the line was written for (`utils/runScope.js`):
 * `runId`, `parentRunId`, `kind`, `principalId`, `agentId`, `chatId`,
 * `modelId`. A field the caller set wins. Outside a run only a `principalId`
 * the caller set is changed.
 *
 * `principalId` names a user, so it follows `telemetry.spans.userIdMode` like
 * the span attribute `ihub.principal.id` (`telemetry/identity.js`): left out
 * with `off`, pseudonymised (the same value as on the spans) by default, and in
 * clear text only with `clear`. Without a key the default mode leaves it out;
 * `clear` writes it without one. The rule holds for a `principalId` the caller set as
 * well, inside a run or outside one.
 *
 * @param {Object} logData - Structured log data.
 * @returns {Object}
 */
function mergeRunScope(logData) {
  let merged = logData;
  if (logData.principalId !== undefined) {
    merged = { ...logData };
    const value = principalLogValue(logData.principalId);
    if (value === undefined) delete merged.principalId;
    else merged.principalId = value;
  }
  const scope = currentRunScope();
  if (!scope) return merged;
  for (const [key, scopeValue] of Object.entries(scope)) {
    // The caller's field wins, even where its value was left out above.
    if (logData[key] !== undefined) continue;
    const value = key === 'principalId' ? principalLogValue(scopeValue) : scopeValue;
    if (value === undefined) continue;
    if (merged === logData) merged = { ...logData };
    merged[key] = value;
  }
  return merged;
}

/**
 * The `principalId` a log line carries, by the user id mode in effect.
 *
 * @param {unknown} principalId
 * @returns {string|undefined}
 */
function principalLogValue(principalId) {
  if (principalId === null || principalId === '') return undefined;
  const mode = getUserIdMode();
  if (mode === 'off') return undefined;
  if (mode === 'clear') return String(principalId);
  return pseudonymise(principalId, 'user');
}

/**
 * Read logging.anonymizeIp from platform config and normalize it to
 * 'off' | 'mask' | 'drop'.
 * Returns 'off' when config is unavailable so we never accidentally hide IPs
 * before config has loaded.
 */
function getIpAnonymizationMode() {
  try {
    if (!configCacheRef) return 'off';
    const platformConfig = configCacheRef.getPlatform();
    const v = platformConfig?.logging?.anonymizeIp;
    if (v === 'drop') return 'drop';
    if (v === 'mask') return 'mask';
    return 'off';
  } catch {
    return 'off';
  }
}

/**
 * Redact API keys from URLs in query parameters
 * @param {string} url - URL that may contain API keys
 * @returns {string} URL with redacted API keys
 */
function redactUrlParams(url) {
  if (!url || typeof url !== 'string') return url;

  // Redact Google API keys in query parameters (?key=xxx or &key=xxx)
  let redacted = url.replace(/([?&]key=)[^&]+/gi, '$1[REDACTED]');

  // Redact other common API key patterns in query strings
  redacted = redacted.replace(/([?&]api[_-]?key=)[^&]+/gi, '$1[REDACTED]');
  redacted = redacted.replace(/([?&]apikey=)[^&]+/gi, '$1[REDACTED]');
  redacted = redacted.replace(/([?&]token=)[^&]+/gi, '$1[REDACTED]');
  redacted = redacted.replace(/([?&]access[_-]?token=)[^&]+/gi, '$1[REDACTED]');

  return redacted;
}

/**
 * Redact sensitive information from log data
 * @param {Object} data - Log data object
 * @returns {Object} Redacted log data
 */
function redactSensitiveData(data) {
  if (!data || typeof data !== 'object') return data;

  // Serialize Error objects to plain objects — Error properties (message, stack, name)
  // are non-enumerable and invisible to Object.keys(), which would produce empty {}
  if (data instanceof Error) {
    return redactSensitiveData(errorToLogFields(data));
  }

  // List of sensitive field names (exact match or starts with pattern)
  // Only redact these if they contain string values, not objects
  const exactSensitiveFields = new Set([
    'apikey',
    'api_key',
    'apiKey',
    'token',
    'accesstoken',
    'access_token',
    'accessToken',
    'password',
    'secret',
    'clientsecret',
    'client_secret',
    'clientSecret',
    // S3 credentials of the blob storage (`storage.blobs.s3`); compared in lower case.
    'secretaccesskey',
    'secret_access_key',
    'privatekey',
    'private_key',
    'privateKey',
    'authorization',
    'bearer',
    'jwt',
    'jwttoken',
    'jwt_token',
    'sessionid',
    'session_id',
    'sessionId',
    'refreshtoken',
    'refresh_token',
    'refreshToken',
    // A raw Cookie header (or a single cookie value) carries the authToken JWT
    // and, on OIDC deployments with RP-Initiated Logout enabled, the provider's
    // ID token. Only string values are redacted, so a deliberate
    // `cookies: Object.keys(req.cookies)` array still logs the names.
    'cookie',
    'cookies'
  ]);

  const redacted = {};

  for (const key of Object.keys(data)) {
    const value = data[key];
    const lowerKey = key.toLowerCase();

    // Check if this is a sensitive field (exact match)
    const isSensitive = exactSensitiveFields.has(lowerKey);

    // Only redact if it's sensitive AND a string value (not a nested object)
    if (
      isSensitive &&
      (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    ) {
      if (typeof value === 'string' && value.length > 0) {
        // For encrypted values starting with "ENC[", keep them as they're already masked
        if (value.startsWith('ENC[')) {
          redacted[key] = '[ENCRYPTED]';
        } else if (value.length > 10) {
          // Show first few characters for debugging
          redacted[key] = value.substring(0, 4) + '...[REDACTED]';
        } else {
          redacted[key] = '[REDACTED]';
        }
      } else {
        redacted[key] = '[REDACTED]';
      }
    }
    // Special handling for URL fields - redact query parameters
    else if (typeof value === 'string' && lowerKey === 'url') {
      redacted[key] = redactUrlParams(value);
    }
    // Recursively redact nested objects
    else if (typeof value === 'object' && value !== null) {
      if (Array.isArray(value)) {
        redacted[key] = value.map(item =>
          typeof item === 'object' ? redactSensitiveData(item) : item
        );
      } else {
        redacted[key] = redactSensitiveData(value);
      }
    }
    // Keep non-sensitive values as-is
    else {
      redacted[key] = value;
    }
  }

  return redacted;
}

// Export logger methods for easy use. Levels below the active one return before
// processLogArgs: winston would drop them anyway, but only after the request
// context merge and redaction had already been paid for.
export default {
  error: (...args) => {
    const logData = processLogArgs(args);
    logger.error(logData);
  },
  warn: (...args) => {
    const logData = processLogArgs(args);
    logger.warn(logData);
  },
  info: (...args) => {
    const logData = processLogArgs(args);
    logger.info(logData);
  },
  http: (...args) => {
    if (!logger.isLevelEnabled('http')) return;
    const logData = processLogArgs(args);
    logger.http(logData);
  },
  verbose: (...args) => {
    if (!logger.isLevelEnabled('verbose')) return;
    const logData = processLogArgs(args);
    logger.verbose(logData);
  },
  debug: (...args) => {
    if (!logger.isLevelEnabled('debug')) return;
    const logData = processLogArgs(args);
    logger.debug(logData);
  },
  silly: (...args) => {
    if (!logger.isLevelEnabled('silly')) return;
    const logData = processLogArgs(args);
    logger.silly(logData);
  },

  // Alias for compatibility
  log: (...args) => {
    const logData = processLogArgs(args);
    logger.info(logData);
  },
  trace: (...args) => {
    if (!logger.isLevelEnabled('debug')) return;
    const logData = processLogArgs(args);
    logger.debug(logData);
  },

  // Utility functions
  setLogLevel,
  reconfigureLogger,
  getLogLevelInfo,
  setConfigCache
};
