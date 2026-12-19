// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The confirmation of a message a guardrail warned about or refused: a token
 * the server gives with `GUARDRAIL_WARNING` (428) or an overridable
 * `GUARDRAIL_BLOCKED` (403), and that the client sends back when the person
 * chose "Send anyway".
 *
 * The token binds the person, the chat, the app, the exact content and the
 * guardrails it lifts, and expires after ten minutes. It is an HMAC-SHA256
 * over those, with a key derived from the server's encryption key, so every
 * worker of a cluster can check it and nobody can make one. It carries no
 * text: the content is a hash.
 *
 * @module services/guardrails/confirmationToken
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import tokenStorageService from '../TokenStorageService.js';

/** How long a confirmation may be used. */
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

/** Separates this key from every other use of the encryption key. */
const KEY_LABEL = 'ihub-guardrail-confirmation-v1';
const VERSION = 'v1';

/** Only while the encryption key is not set up (tests that start no worker). */
const PROCESS_FALLBACK_KEY = randomBytes(32);
/** The key derived last, and the encryption key it came from. */
let derivedFrom = '';
let derivedKey = null;

/** Ids in code-unit order: the same on every server, whatever its locale. */
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function signingKey() {
  const encryptionKey = tokenStorageService?.encryptionKey;
  if (typeof encryptionKey !== 'string' || !encryptionKey) return PROCESS_FALLBACK_KEY;
  if (derivedKey === null || derivedFrom !== encryptionKey) {
    derivedFrom = encryptionKey;
    derivedKey = createHmac('sha256', Buffer.from(encryptionKey, 'hex')).update(KEY_LABEL).digest();
  }
  return derivedKey;
}

function sign(payload) {
  return createHmac('sha256', signingKey()).update(payload).digest('base64url');
}

/**
 * The fields a token binds, in a fixed order.
 *
 * @param {Object} claims
 * @returns {string}
 */
function bound({ userId, chatId, appId, contentHash, guardrailIds, expiresAt }) {
  return JSON.stringify([
    String(userId ?? ''),
    String(chatId ?? ''),
    String(appId ?? ''),
    String(contentHash ?? ''),
    [...new Set(guardrailIds || [])].map(String).sort(byCodeUnit),
    Number(expiresAt)
  ]);
}

/**
 * Issue a confirmation.
 *
 * @param {Object} claims
 * @param {string|null} claims.userId - The person (a guest's owner id for a guest)
 * @param {string} claims.chatId
 * @param {string} claims.appId
 * @param {string} claims.contentHash - Of the checked content (`contentHashOf`)
 * @param {string[]} claims.guardrailIds - The guardrails the confirmation lifts
 * @param {number} [claims.now]
 * @returns {string}
 */
export function issueConfirmation({ now = Date.now(), ...claims }) {
  const expiresAt = now + CONFIRMATION_TTL_MS;
  const ids = [...new Set(claims.guardrailIds || [])].map(String).sort(byCodeUnit);
  const body = Buffer.from(JSON.stringify({ g: ids, e: expiresAt })).toString('base64url');
  const mac = sign(bound({ ...claims, guardrailIds: ids, expiresAt }));
  return `${VERSION}.${body}.${mac}`;
}

/**
 * Check a confirmation against what is being sent now.
 *
 * @param {string} token
 * @param {Object} expected - `userId`, `chatId`, `appId`, `contentHash`
 * @param {number} [now]
 * @returns {{valid: true, guardrailIds: string[]}|{valid: false, reason: string}}
 */
export function verifyConfirmation(token, expected, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 2048)
    return { valid: false, reason: 'malformed' };
  const [version, body, mac] = token.split('.');
  if (version !== VERSION || !body || !mac) return { valid: false, reason: 'malformed' };
  let claims;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'malformed' };
  }
  const ids = Array.isArray(claims?.g) ? claims.g.filter(id => typeof id === 'string') : null;
  if (!ids || !Number.isFinite(claims?.e)) return { valid: false, reason: 'malformed' };
  const wanted = Buffer.from(sign(bound({ ...expected, guardrailIds: ids, expiresAt: claims.e })));
  const given = Buffer.from(mac);
  if (wanted.length !== given.length || !timingSafeEqual(wanted, given)) {
    return { valid: false, reason: 'mismatch' };
  }
  if (now > claims.e) return { valid: false, reason: 'expired' };
  return { valid: true, guardrailIds: ids };
}
