// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sync of a customer's iFinder colours into iHub (#4233): the contract
 * with iFinder's read-only token address, and the closed sets the server
 * stores in `ui.json` `theme.sync` and the admin UI translates.
 *
 * iFinder 6.10 serves its resolved token values at
 * `GET <iFinder base URL>/public-api/theme/api/v0/tokens` (intrafind/ifinder#4243):
 *
 * ```json
 * { "version": 1, "tokens": { "--ifs-primary-color": "hsla(205, 100%, 30%, 1)", … } }
 * ```
 *
 * with a weak `ETag` (a repeated request with `If-None-Match` answers `304`).
 * The keys are those of `IFINDER_TOKEN_KEYS` (shared/theme/ifinderTokens.js);
 * iHub validates and maps them exactly like an imported theme file.
 *
 * Concept: concepts/ifinder-design-alignment/README.md, "A customer's own
 * iFinder colours, also without embedding", point 2.
 *
 * @module shared/theme/ifinderThemeSync
 */

import { IMPORT_SOURCE_SYNC } from './ifinderThemeImport.js';

/** Where iFinder serves its token values, relative to the iFinder base URL. */
export const IFINDER_THEME_TOKENS_PATH = '/public-api/theme/api/v0/tokens';

/** The version of the token response iHub understands. */
export const IFINDER_THEME_TOKENS_VERSION = 1;

/**
 * How a sync ended, as stored in `theme.sync.lastStatus`:
 *
 * - `synced`: iFinder sent values and iHub stored them;
 * - `not_modified`: iFinder's values did not change since the last sync (`304`);
 * - `failed`: iFinder could not be asked, or refused (see `theme.sync.lastReason`);
 * - `invalid`: iFinder answered, but with nothing iHub can use.
 *
 * A failed or invalid sync keeps the values of the last good one.
 */
export const THEME_SYNC_STATUSES = Object.freeze(['synced', 'not_modified', 'failed', 'invalid']);

/**
 * Why a sync failed or was invalid (`theme.sync.lastReason`), a closed set the
 * admin UI translates (`admin.ui.styles.ifinderSync.reason.<code>`):
 *
 * - `not_configured`: no iFinder integration is set up and switched on;
 * - `no_identity`: no admin has run a sync yet, or that admin's account is gone,
 *   so the daily sync has nobody to sign in to iFinder as;
 * - `auth_unavailable`: iHub could not create the sign-in for iFinder (key,
 *   subject field or token exchange);
 * - `unauthorized` / `forbidden` / `not_found`: iFinder answered 401 / 403 / 404
 *   (404: the iFinder version has no token address yet);
 * - `http_error`: any other status that is not a success;
 * - `timeout`, `tls`, `unreachable`: the request did not get an answer;
 * - `too_large`: the answer is larger than the limit;
 * - `not_json`, `wrong_version`, `no_tokens`: the answer has nothing iHub can use.
 */
export const THEME_SYNC_REASONS = Object.freeze([
  'not_configured',
  'no_identity',
  'auth_unavailable',
  'unauthorized',
  'forbidden',
  'not_found',
  'http_error',
  'timeout',
  'tls',
  'unreachable',
  'too_large',
  'not_json',
  'wrong_version',
  'no_tokens',
  'too_many'
]);

const STATUS_SET = new Set(THEME_SYNC_STATUSES);
const REASON_SET = new Set(THEME_SYNC_REASONS);

/**
 * Whether a value is one of {@link THEME_SYNC_STATUSES}.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isThemeSyncStatus(value) {
  return STATUS_SET.has(value);
}

/**
 * Whether a value is one of {@link THEME_SYNC_REASONS}.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isThemeSyncReason(value) {
  return REASON_SET.has(value);
}

/**
 * Whether the theme's imported tokens came from the iFinder sync.
 * @param {Object|null|undefined} theme - `ui.json` `theme`
 * @returns {boolean}
 */
export function isSyncedTheme(theme) {
  return theme?.imported?.source === IMPORT_SOURCE_SYNC;
}

/**
 * Reads the body of iFinder's token response.
 *
 * @param {unknown} body - The parsed JSON
 * @returns {{ tokens: Record<string, unknown> }|{ reason: 'wrong_version'|'no_tokens' }}
 *   the `--ifs-*` tokens to validate, or why the body is not usable
 * @example
 * readTokenResponse({ version: 1, tokens: { '--ifs-primary-color': '#2e843d' } });
 * // { tokens: { '--ifs-primary-color': '#2e843d' } }
 */
export function readTokenResponse(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { reason: 'no_tokens' };
  }
  if (body.version !== IFINDER_THEME_TOKENS_VERSION) return { reason: 'wrong_version' };
  const tokens = body.tokens;
  if (tokens === null || typeof tokens !== 'object' || Array.isArray(tokens)) {
    return { reason: 'no_tokens' };
  }
  return { tokens };
}
