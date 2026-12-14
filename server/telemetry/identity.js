// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Who a span belongs to, without saying it in clear text.
 *
 * A raw login (an NTLM user name, an OIDC `preferred_username` or email, a
 * proxy header value) on every LLM span is a per-employee activity profile in
 * the trace backend. This module is the only place that turns a user or a
 * conversation into a span attribute, and it follows
 * `telemetry.spans.userIdMode`:
 *
 * - `pseudonymised` (default): `user.hash`, an HMAC-SHA256 of the id under a
 *   per-installation key. The same user gets the same value on every span and
 *   in every worker, so traces of one person can be grouped while incident
 *   work needs no clear name; mapping it back needs the key and the user list.
 * - `off`: no user attribute at all.
 * - `clear`: `user.id` in clear text, for installations whose works agreement
 *   allows it.
 *
 * Conversation and run ids are hashed with the same key in every mode but
 * `clear`, so the turns of one chat still line up.
 *
 * Log lines follow the same mode through {@link userLogFields}: the logger
 * uses it for the user it adds to every request log line (`utils/logger.js`),
 * and a call site that names a user itself spreads it into its fields. The
 * same `user.hash`, nothing, or the clear `userId`; a log line and a span of
 * one user therefore carry the same pseudonym.
 *
 * The key is derived (HKDF-SHA256) from the installation's encryption key
 * (`contents/.encryption-key` or `TOKEN_ENCRYPTION_KEY`), the key that already
 * protects every other platform secret. Nothing new has to be stored or backed
 * up. Rotating that key changes every pseudonym, which is the intended way to
 * unlink old traces. Until the key is loaded the helpers return nothing: an
 * attribute is left out, never sent in clear text.
 *
 * @module telemetry/identity
 */

import crypto from 'node:crypto';

/** The values `telemetry.spans.userIdMode` accepts. */
export const USER_ID_MODES = Object.freeze(['off', 'pseudonymised', 'clear']);

/** The mode used when the setting is missing or unknown. */
export const DEFAULT_USER_ID_MODE = 'pseudonymised';

/** HKDF info string; changing it changes every pseudonym. */
const KEY_INFO = 'ihub-telemetry-pseudonym-v1';

/** Hex characters kept from the HMAC: 128 bits, ample against collisions. */
const PSEUDONYM_LENGTH = 32;

let derivedKey = null;
let derivedFrom = null;
let currentMode = DEFAULT_USER_ID_MODE;
/** Returns the installation key (64 hex characters) or null; set by `telemetry.js`. */
let keySource = () => null;

/**
 * Where the installation key comes from. `telemetry.js` points it at
 * `TokenStorageService`; this module does not import that itself, so code that
 * runs in extraction threads can use the span helpers without loading it.
 *
 * @param {() => string|null|undefined} source
 */
export function setPseudonymKeySource(source) {
  keySource = typeof source === 'function' ? source : () => null;
}

/**
 * The user id mode a telemetry config asks for.
 *
 * @param {Object} [config] - The `telemetry` block of platform.json
 * @returns {'off'|'pseudonymised'|'clear'}
 */
export function resolveUserIdMode(config) {
  const mode = config?.spans?.userIdMode;
  return USER_ID_MODES.includes(mode) ? mode : DEFAULT_USER_ID_MODE;
}

/**
 * Set the mode the helpers below follow. Called when telemetry starts and
 * whenever an admin saves the telemetry settings.
 *
 * @param {Object} [config] - The `telemetry` block of platform.json
 */
export function configureIdentity(config) {
  currentMode = resolveUserIdMode(config);
}

/** @returns {'off'|'pseudonymised'|'clear'} The mode in effect. */
export function getUserIdMode() {
  return currentMode;
}

/** The HMAC key, derived once per installation key; null while none is loaded. */
function pseudonymKey() {
  const base = keySource();
  if (!base) return null;
  if (derivedFrom !== base) {
    derivedKey = Buffer.from(
      crypto.hkdfSync('sha256', Buffer.from(base, 'hex'), Buffer.alloc(0), KEY_INFO, 32)
    );
    derivedFrom = base;
  }
  return derivedKey;
}

/**
 * The pseudonym of a value within a domain (`user`, `conversation`, …). The
 * domain keeps a user id and a chat id that happen to be equal apart.
 *
 * @param {unknown} value
 * @param {string} domain
 * @returns {string|undefined} 32 hex characters, or undefined when there is no
 *   value or no key yet
 */
export function pseudonymise(value, domain) {
  if (value === undefined || value === null || value === '') return undefined;
  const key = pseudonymKey();
  if (!key) return undefined;
  return crypto
    .createHmac('sha256', key)
    .update(`${domain}\u0000${String(value)}`)
    .digest('hex')
    .slice(0, PSEUDONYM_LENGTH);
}

/**
 * The span attributes that name a user, by the mode in effect.
 *
 * @param {string|undefined|null} userId - The user's id as the auth layer set it
 * @returns {Object} `{ 'user.hash': … }`, `{ 'user.id': … }` or `{}`
 */
export function userSpanAttributes(userId) {
  if (userId === undefined || userId === null || userId === '') return {};
  if (currentMode === 'off') return {};
  if (currentMode === 'clear') return { 'user.id': String(userId) };
  const hash = pseudonymise(userId, 'user');
  return hash ? { 'user.hash': hash } : {};
}

/**
 * The fields that name a user on a log line, by `telemetry.spans.userIdMode`,
 * so a log line and a span of one user carry the same pseudonym and can be
 * correlated without the login:
 *
 * - `pseudonymised` (default, also when the setting is absent or unknown):
 *   `user.hash`, the span's pseudonym; nothing while the installation key is
 *   not loaded yet, never the clear id;
 * - `off`: no field;
 * - `clear`: `userId` in clear text, the field log lines always carried, so
 *   log queries on `userId` keep working for installations that choose it.
 *
 * The logger adds these fields for the request's user by itself
 * (`utils/logger.js`). A call site that names a user itself spreads them
 * instead of writing `userId: user.id`: the logger writes a caller's field as
 * it is ("caller fields win"), so a raw `userId`, `username` or `email` would
 * put the login on the line in clear text whatever the mode.
 *
 * ```js
 * logger.info('Token refreshed', { component: 'OAuth', ...userLogFields(tokenData.userId) });
 * // An admin acting on another account: the admin comes from the request
 * // context, the account they changed is named by its role.
 * logger.info('Deleted user', { component: 'AdminAuth', ...userLogFields(userId, 'target') });
 * ```
 *
 * A role names a second person on the same line, so the request's user (the
 * admin who acted) is still added from the context: `user.hash` becomes
 * `<role>.user.hash` and the clear `userId` becomes `<role>UserId`
 * (`target.user.hash` / `targetUserId`). The pseudonym is the same value the
 * person gets as the request's user.
 *
 * Pass the id the auth layer sets as `req.user.id` where there is one, so the
 * pseudonym matches the user's spans. Where only a login name or an email
 * address is known (a failed sign-in), pass that: it follows the same rule.
 * `anonymous` is an id like any other here, as it is on spans.
 *
 * @param {string|undefined|null} userId - The user's id, login or email address
 * @param {string} [role] - A camelCase word for a second person on the line,
 *   such as `target` or `owner`; omit it for the user the line is about
 * @returns {Object} `{}`, `{ 'user.hash' }` / `{ userId }`, or with a role
 *   `{ '<role>.user.hash' }` / `{ <role>UserId }`
 */
export function userLogFields(userId, role) {
  if (userId === undefined || userId === null || userId === '') return {};
  const fields = currentMode === 'clear' ? { userId } : userSpanAttributes(userId);
  if (!role) return fields;
  if (fields.userId !== undefined) return { [`${role}UserId`]: fields.userId };
  if (fields['user.hash'] !== undefined) return { [`${role}.user.hash`]: fields['user.hash'] };
  return {};
}

/** Actors that are the server itself, not a person (`createdBy: 'dcr'`, …). */
const SYSTEM_ACTORS = new Set(['system', 'admin', 'dcr', 'user-deletion']);

/**
 * Prefixes of actors that are a run or an agent rather than a person:
 * `agent:<profileId>`, `run:<runId>`, `compose:<runId>`, and
 * `memory-finalize:<userId>`, which carries the user it ran for.
 */
const SYSTEM_ACTOR_PREFIXES = new Set(['agent', 'run', 'compose', 'memory-finalize']);

/**
 * The kind of a system actor, or null for a person.
 *
 * @param {unknown} actor
 * @returns {string|null}
 */
function systemActorKind(actor) {
  if (typeof actor !== 'string' || !actor) return null;
  if (SYSTEM_ACTORS.has(actor)) return actor;
  const colon = actor.indexOf(':');
  if (colon <= 0) return null;
  const prefix = actor.slice(0, colon);
  return SYSTEM_ACTOR_PREFIXES.has(prefix) ? prefix : null;
}

/**
 * `{ actorKind }` when the actor is the server itself (a label such as `dcr`
 * or `user-deletion`, an `agent:` or `run:` principal), `{}` for a person.
 *
 * For a call site whose person actor is always the request's user: the
 * logger names that user from the request context, so only a system actor
 * needs a field. Hashing a label like `dcr` would only make it unreadable.
 *
 * @param {string|undefined|null} actor - Who did it, as the data model stores it
 * @returns {Object} `{ actorKind: 'dcr' }` or `{}`
 */
export function systemActorFields(actor) {
  const kind = systemActorKind(actor);
  return kind ? { actorKind: kind } : {};
}

/**
 * The fields that name who did something when that may be a person or the
 * server itself (an `updatedBy` / `createdBy` value):
 *
 * - a system actor is written in clear as `actorKind` (`dcr`, `agent`, `run`,
 *   …): a label is nobody's identity, and its pseudonym would mean nothing;
 * - `memory-finalize:<userId>` gives `actorKind: 'memory-finalize'` and the
 *   user it ran for through {@link userLogFields} with `role`;
 * - a person goes through {@link userLogFields} with `role`.
 *
 * ```js
 * logger.info('Memory written', { component: 'MemoryFile', ...actorLogFields(updatedBy, 'author') });
 * ```
 *
 * @param {string|undefined|null} actor - Who did it, as the data model stores it
 * @param {string} role - The role a person is named by, such as `author`
 * @returns {Object} `{ actorKind }`, `{ '<role>.user.hash' }` / `{ <role>UserId }`, both, or `{}`
 */
export function actorLogFields(actor, role) {
  const kind = systemActorKind(actor);
  if (!kind) return userLogFields(actor, role);
  const onBehalfOf = kind === 'memory-finalize' ? actor.slice(kind.length + 1) : '';
  // `memory-finalize:agent`: the node ran without a user.
  if (!onBehalfOf || onBehalfOf === 'agent') return { actorKind: kind };
  return { actorKind: kind, ...userLogFields(onBehalfOf, role) };
}

/**
 * The span attribute for a conversation (chat) id: hashed unless the mode is
 * `clear`.
 *
 * @param {string|undefined|null} conversationId
 * @returns {Object} `{ 'gen_ai.conversation.id': … }` or `{}`
 */
export function conversationSpanAttributes(conversationId) {
  if (conversationId === undefined || conversationId === null || conversationId === '') return {};
  if (currentMode === 'clear') return { 'gen_ai.conversation.id': String(conversationId) };
  const hash = pseudonymise(conversationId, 'conversation');
  return hash ? { 'gen_ai.conversation.id': hash } : {};
}

/**
 * The span attribute for whom a run acts (`ihub.principal.id`), by the mode in
 * effect: the principal is a user, so it is left out with `off`, hashed (with
 * the user domain, so it equals the `user.hash` of that user) by default, and
 * in clear text only with `clear`.
 *
 * @param {string|undefined|null} principalId
 * @returns {Object} `{ 'ihub.principal.id': … }` or `{}`
 */
export function principalSpanAttributes(principalId) {
  if (principalId === undefined || principalId === null || principalId === '') return {};
  if (currentMode === 'off') return {};
  if (currentMode === 'clear') return { 'ihub.principal.id': String(principalId) };
  const hash = pseudonymise(principalId, 'user');
  return hash ? { 'ihub.principal.id': hash } : {};
}

/** Reset the derived key and mode (tests only). */
export function resetIdentityForTests() {
  derivedKey = null;
  derivedFrom = null;
  currentMode = DEFAULT_USER_ID_MODE;
  keySource = () => null;
}
