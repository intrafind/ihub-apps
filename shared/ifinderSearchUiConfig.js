// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin's overrides of the iFinder web UI's configuration on the iFinder
 * search page inside iHub (`searchUiConfigOverrides` on the iFinder
 * installation). One `key=value` per line; the key is a dot path of the web
 * UI's configuration (`defaultI18nPath`, `ajax.timeout`), applied after its
 * config.json (`IFS.initClient({ customConfig })`).
 *
 * A value that reads as JSON (`true`, `30000`, `"42"`, `["a"]`) is taken as
 * that JSON value; anything else is the text itself.
 *
 * The admin can also give the complete configuration instead of iFinder's
 * config.json (`searchUiConfig`): one JSON object, see
 * `parseSearchUiConfigJson`.
 *
 * One implementation for the server (what the page receives) and the admin
 * editor (which lines it rejects), so the two cannot disagree.
 *
 * @module shared/ifinderSearchUiConfig
 */

/** A dot path of plain names: `ajax.baseUrl`, `defaultI18nPath`. */
const KEY_PATTERN = /^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*$/;

/** Names that would reach into an object's prototype. */
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Parse one override line.
 *
 * @param {string} line
 * @returns {{key: string, value: unknown}|null} null for a line that is not
 *   `key=value` with a valid key
 */
export function parseSearchUiConfigOverride(line) {
  if (typeof line !== 'string') return null;
  const at = line.indexOf('=');
  if (at <= 0) return null;
  const key = line.slice(0, at).trim();
  if (!KEY_PATTERN.test(key)) return null;
  if (key.split('.').some(segment => FORBIDDEN_SEGMENTS.has(segment))) return null;
  return { key, value: parseValue(line.slice(at + 1).trim()) };
}

/**
 * Parse the override lines into the `customConfig` object the web UI takes.
 * Blank lines are skipped; a later line for the same key wins.
 *
 * @param {unknown} lines - the installation's `searchUiConfigOverrides`
 * @returns {{config: Record<string, unknown>, invalid: string[]}} the
 *   overrides, and the lines that are not `key=value`
 */
export function parseSearchUiConfigOverrides(lines) {
  const config = {};
  const invalid = [];
  for (const raw of Array.isArray(lines) ? lines : []) {
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const entry = parseSearchUiConfigOverride(raw.trim());
    if (entry) config[entry.key] = entry.value;
    else invalid.push(raw.trim());
  }
  return { config, invalid };
}

/**
 * Parse the admin's complete web UI configuration (`searchUiConfig`): the
 * text of a config.json, which must be one JSON object. Empty text means
 * none: the page loads config.json from iFinder.
 *
 * @param {unknown} text - the installation's `searchUiConfig`
 * @returns {{config: Record<string, unknown>|null, error: string|null}} the
 *   configuration, or null with the parser's message when the text is not a
 *   JSON object; `{ config: null, error: null }` for empty text
 */
export function parseSearchUiConfigJson(text) {
  if (typeof text !== 'string' || text.trim() === '') return { config: null, error: null };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { config: null, error: error.message };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { config: null, error: 'not a JSON object' };
  }
  return { config: parsed, error: null };
}
