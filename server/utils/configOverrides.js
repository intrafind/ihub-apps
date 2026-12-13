// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Environment-driven changes to a config entry as it is loaded: `IHUB_*`
 * variables that override single settings, and the fields that opt out of
 * `${VAR}` substitution.
 */

import logger from './logger.js';
import { isSecretName, redactUrlSecrets, REDACTED } from './secretNames.js';
import { FEATURE_IDS } from '../featureRegistry.js';

/**
 * Convert an UPPER_SNAKE_CASE segment to camelCase
 * Example: SESSION_TIMEOUT_MINUTES → sessionTimeoutMinutes
 */
export function toCamelCase(segment) {
  return segment.toLowerCase().replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/**
 * Parse an environment variable string value to the most appropriate type.
 * Numbers and booleans are coerced; JSON arrays/objects are parsed; otherwise string.
 */
export function parseEnvValue(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Set a value at a nested path inside an object.
 * Intermediate objects are created as needed.
 */
export function setNestedValue(obj, pathParts, value) {
  if (!obj || typeof obj !== 'object' || pathParts.length === 0) return;

  let current = obj;
  for (let i = 0; i < pathParts.length - 1; i++) {
    const key = pathParts[i];
    if (current[key] === undefined || typeof current[key] !== 'object') {
      current[key] = {};
    }
    current = current[key];
  }
  current[pathParts[pathParts.length - 1]] = value;
}

/**
 * Mapping from config cache keys to IHUB_* environment variable prefixes.
 * Double underscores (__) separate nested path segments.
 * Each segment is UPPER_SNAKE_CASE and is converted to camelCase before use.
 *
 * Examples:
 *   IHUB_PLATFORM__AUTH__MODE=anonymous         → platform.json  auth.mode
 *   IHUB_PLATFORM__DEFAULT_LANGUAGE=de          → platform.json  defaultLanguage
 *   IHUB_PLATFORM__RATE_LIMIT__DEFAULT__LIMIT=200 → platform.json rateLimit.default.limit
 *   IHUB_UI__THEME__PRIMARY_COLOR=#ff0000       → ui.json        theme.primaryColor
 *   IHUB_FEATURES__STEERING=true                → features.json  steering
 */
const IHUB_ENV_PREFIXES = {
  'config/platform.json': 'IHUB_PLATFORM__',
  'config/ui.json': 'IHUB_UI__',
  'config/features.json': 'IHUB_FEATURES__'
};

/**
 * Cache keys whose `${VAR}` placeholders are resolved: configuration an admin
 * writes (or ships in `contents/`), where a placeholder is a deliberate
 * reference to the server's environment. An allowlist, not a denylist.
 *
 * Everything else is cached verbatim: user-written data such as `users.json`
 * (names, emails, IdP attributes), `oauth-clients.json` (dynamic client
 * registrations, personal API keys), `eu-ai-act-conformity.json`,
 * `installations.json`, global prompts and skills (which may be promoted from
 * a user's own), and a users or clients file kept outside `contents/` under a
 * key of its own. Their text is kept as written, and since those files are
 * rewritten from the cached copy, the file keeps it too.
 *
 * @type {ReadonlySet<string>}
 */
const ENV_RESOLVED_KEYS = new Set([
  'config/platform.json',
  'config/ui.json',
  'config/models.json',
  'config/providers.json',
  'config/apps.json',
  'config/workflows.json',
  'config/agents.json',
  'config/projects.json',
  'config/groups.json',
  'config/styles.json',
  'config/mimetypes.json',
  'config/features.json',
  'config/registries.json',
  'config/integrations.json',
  'config/credentials.json'
]);

/**
 * Whether a cache entry is admin-authored configuration that goes through
 * `${VAR}` resolution and the `IHUB_*` overrides. Locale overrides
 * (`locales/<lang>.json`) are admin-authored too.
 *
 * @param {string} key - Cache key, e.g. `'config/platform.json'`
 * @returns {boolean}
 */
export function resolvesEnvVars(key) {
  return ENV_RESOLVED_KEYS.has(key) || /^locales\/[^/]+\.json$/.test(key);
}

/**
 * Per-cache-key config paths that must NOT be passed through env var
 * substitution. Used by `setCacheEntry` to opt specific fields out.
 *
 * Add an entry here when a config field is a *user-data* template
 * (e.g. `${user.username}` placeholder) rather than an env var reference.
 * Without this, `${name}` would be eaten by `resolveEnvVars` when an OS
 * env var of the same name exists (notably Windows `process.env.username`
 * = the OS user running the server) — silently leaking that value into
 * the templated field.
 */
export const ENV_VAR_SKIP_PATHS_BY_KEY = {
  // The iFinder installation's JWT subject may be a `${user.x}` template.
  'config/integrations.json': ['installed[].values.jwtSubjectField']
};

/**
 * Whether a config setting holds a credential: a name `isSecretName` knows
 * (`jwtSecret`, `clientSecret`, `apiKey`, `password`, …) or a camelCase name
 * ending in `Key` (`subscriptionKey`, `encryptionKey`), which platform.json
 * uses for keys that `isSecretName` alone would let through.
 *
 * @param {string} name - A config key, camelCase.
 * @returns {boolean}
 */
function isSecretSetting(name) {
  return isSecretName(name) || /(^k|[a-z0-9]K)ey$/.test(name);
}

/**
 * Whether every value under this key is a credential. Outbound `headers`
 * (an OTLP exporter's, a model's) carry vendor auth headers whose names follow
 * no pattern (`x-honeycomb-team`), so all their values are masked.
 *
 * @param {string} name - A config key.
 * @returns {boolean}
 */
function holdsOnlySecrets(name) {
  return typeof name === 'string' && name.toLowerCase() === 'headers';
}

/**
 * A copy of a JSON override value with the values of credential-like keys
 * masked, at any depth, and the credentials embedded in URL-valued strings
 * (`http://user:pass@proxy`, `?token=`) masked in every string.
 *
 * @param {unknown} value - A parsed override value.
 * @param {number} [depth] - Recursion depth, bounded.
 * @param {boolean} [maskAll] - Mask every leaf value (inside `headers`).
 * @returns {unknown}
 */
function maskSecretKeys(value, depth = 0, maskAll = false) {
  if (depth > 12) return REDACTED;
  if (Array.isArray(value)) return value.map(item => maskSecretKeys(item, depth + 1, maskAll));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        isSecretSetting(key)
          ? REDACTED
          : maskSecretKeys(item, depth + 1, maskAll || holdsOnlySecrets(key))
      ])
    );
  }
  if (maskAll) return REDACTED;
  if (typeof value === 'string') return redactUrlSecrets(value);
  return value;
}

/**
 * The value of an override as the startup log shows it. The path is always
 * logged; the value is masked when the overridden setting looks like a
 * credential (`IHUB_PLATFORM__LOCAL_AUTH__JWT_SECRET`) or is a header, a JSON
 * object or array value has its credential-like keys and every `headers` value
 * masked, and credentials embedded in a URL (`http://user:pass@proxy:3128`,
 * `?token=`) are masked in any string, so a secret never reaches the log.
 *
 * @param {string[]} pathParts - The overridden config path, camelCase segments.
 * @param {unknown} value - The parsed override value.
 * @returns {string} The value to log.
 *
 * @example
 * overrideValueForLog(['localAuth', 'jwtSecret'], 'abc'); // => '[redacted]'
 * overrideValueForLog(['auth', 'mode'], 'local'); // => '"local"'
 */
export function overrideValueForLog(pathParts, value) {
  const name = pathParts[pathParts.length - 1];
  if (isSecretSetting(name)) return REDACTED;
  // A single header (`…__HEADERS__X_HONEYCOMB_TEAM`) is a credential too.
  const parent = pathParts[pathParts.length - 2];
  if (holdsOnlySecrets(parent)) return REDACTED;
  return JSON.stringify(maskSecretKeys(value, 0, holdsOnlySecrets(name)));
}

/**
 * Scan process.env for IHUB_* overrides and apply them to the given config object.
 * Only configs listed in IHUB_ENV_PREFIXES are processed.
 * Returns the (potentially mutated) data object.
 */
export function applyIhubEnvOverrides(configPath, data) {
  const prefix = IHUB_ENV_PREFIXES[configPath];
  if (!prefix || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const featureFlags = configPath === FEATURES_CONFIG_PATH;

  for (const [envKey, envValue] of Object.entries(process.env)) {
    const pathParts = envOverridePath(envKey, prefix);
    if (!pathParts) continue;

    // A feature is on or off: anything but a boolean word is ignored, so a
    // typo cannot turn a feature into a truthy string.
    let parsedValue;
    if (featureFlags) {
      parsedValue = parseBooleanEnv(envValue);
      if (parsedValue === null || pathParts.length !== 1) {
        logger.warn(`Ignored IHUB env override ${envKey}: a feature takes true or false`, {
          component: 'ConfigCache'
        });
        continue;
      }
      warnUnknownFeatureVariable(envKey, pathParts[0]);
    } else {
      parsedValue = parseEnvValue(envValue);
    }
    setNestedValue(data, pathParts, parsedValue);

    logger.info(
      `Applied IHUB env override: ${envKey} → ${pathParts.join('.')} = ${overrideValueForLog(pathParts, parsedValue)}`,
      { component: 'ConfigCache' }
    );
  }

  return data;
}

/** The cache key of the feature flags, whose `IHUB_FEATURES__*` values are booleans. */
const FEATURES_CONFIG_PATH = 'config/features.json';

/** The `IHUB_FEATURES__*` variables already reported as unknown, so each is logged once. */
const reportedUnknownFeatureVariables = new Set();

/**
 * Logs one warning for an `IHUB_FEATURES__<ID>` variable whose id is not a
 * registered feature, such as the removed `IHUB_FEATURES__INTRAFIND_LOOK`
 * (iHub 5.8). Such a variable has no effect. Each variable is reported once per
 * process, and in a cluster only by the first worker (`WORKER_INDEX` 0). The
 * line names the variable only, never its value.
 *
 * @param {string} envKey - the variable's name
 * @param {string} featureId - its feature id in camelCase
 * @returns {boolean} true when this call logged the warning
 */
export function warnUnknownFeatureVariable(envKey, featureId) {
  if (FEATURE_IDS.includes(featureId) || reportedUnknownFeatureVariables.has(envKey)) return false;
  // Every worker loads the features: only the first one (or a single process) reports.
  const workerIndex = process.env.WORKER_INDEX;
  if (workerIndex !== undefined && workerIndex !== '0') return false;
  reportedUnknownFeatureVariables.add(envKey);
  logger.warn(`Unknown feature in ${envKey}: the variable has no effect`, {
    component: 'ConfigCache'
  });
  return true;
}

/**
 * A boolean from an environment value: `true`/`1`/`on`/`yes` and
 * `false`/`0`/`off`/`no`, in any letter case.
 *
 * @param {string|undefined} value
 * @returns {boolean|null} null for anything else
 */
export function parseBooleanEnv(value) {
  if (typeof value !== 'string') return null;
  const word = value.trim().toLowerCase();
  if (['true', '1', 'on', 'yes'].includes(word)) return true;
  if (['false', '0', 'off', 'no'].includes(word)) return false;
  return null;
}

/**
 * The features an `IHUB_FEATURES__<ID>` variable forces, with their value.
 * The admin Features page shows them as set by the server.
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {Record<string, boolean>} `{ featureId: value }`
 * @example
 * featureEnvOverrides({ IHUB_FEATURES__STEERING: 'yes' }); // { steering: true }
 */
export function featureEnvOverrides(env = process.env) {
  const result = {};
  for (const [envKey, envValue] of Object.entries(env)) {
    const pathParts = envOverridePath(envKey, IHUB_ENV_PREFIXES[FEATURES_CONFIG_PATH]);
    const value = parseBooleanEnv(envValue);
    if (pathParts?.length === 1 && value !== null) result[pathParts[0]] = value;
  }
  return result;
}

/**
 * The config path an `IHUB_*` variable overrides, in camelCase segments:
 * `IHUB_PLATFORM__AUTH__MODE` with the prefix `IHUB_PLATFORM__` gives
 * `['auth', 'mode']`. Null for a variable of another prefix, one with
 * nothing after the prefix, or a malformed one (an empty segment).
 *
 * @param {string} envKey - the variable's name
 * @param {string} prefix - the config's prefix (`IHUB_ENV_PREFIXES`)
 * @returns {string[]|null}
 */
export function envOverridePath(envKey, prefix) {
  if (!envKey.startsWith(prefix)) return null;
  const pathStr = envKey.slice(prefix.length);
  if (!pathStr) return null;
  const pathParts = pathStr.split('__').map(toCamelCase);
  return pathParts.some(p => !p) ? null : pathParts;
}
