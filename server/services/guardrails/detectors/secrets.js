// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The detector `secrets`: keys and passwords configured in this installation,
 * so that none of them goes into a prompt or comes back in an answer.
 *
 * Sources: the stored API keys of models and providers, the secret fields of
 * the credential store, the secrets of platform.json
 * (`utils/redactedSecrets.js` `PLATFORM_SECRET_PATHS`), the key that encrypts
 * stored secrets and the secret that signs sign-in tokens (also when iHub
 * generated them), and environment variables whose name ends in `_API_KEY`,
 * `_SECRET`, `_TOKEN`, `_PASSWORD`, `_ENCRYPTION_KEY`, `_PRIVATE_KEY`,
 * `_SECRET_KEY` or `_ACCESS_KEY`.
 *
 * Only values of at least {@link MIN_SECRET_LENGTH} characters that look
 * random ({@link MIN_ENTROPY_BITS} bits per character, not made of words, see
 * {@link looksLikeWords}) count. A short or
 * word-like password would turn every block into an oracle: a person could
 * learn whether a guess is right by whether the chat refuses it (concept
 * README, pre-mortem). For the same reason every hit is also an audit entry and
 * a security event (written by the chain's caller).
 *
 * Server only: these values never reach a browser, an event, a log or a span.
 *
 * @module services/guardrails/detectors/secrets
 */
import configCache from '../../../configCache.js';
import { findSecrets, MIN_SECRET_LENGTH } from '../runChain.js';
import { decryptIfEncrypted } from '../../../utils/configSecrets.js';
import { SECRET_FIELDS_BY_TYPE } from '../../../validators/credentialSchema.js';
import { isEnvVarPlaceholder } from '../../../utils/redactedSecrets.js';
import tokenStorageService from '../../TokenStorageService.js';

/** Shortest value that counts as a secret. */
export { MIN_SECRET_LENGTH };
/** Least Shannon entropy per character of a value that counts as a secret. */
export const MIN_ENTROPY_BITS = 3;

const ENV_SECRET_NAME =
  /(?:_API_KEY|_APIKEY|_SECRET|_TOKEN|_PASSWORD|_ENCRYPTION_KEY|_ENCRYPTION_KEY_PREVIOUS|_PRIVATE_KEY|_SECRET_KEY|_ACCESS_KEY)$/;

/**
 * Shannon entropy of a string in bits per character.
 *
 * @param {string} value
 * @returns {number}
 */
export function entropyBitsPerChar(value) {
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
  const length = [...value].length;
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * Whether a value reads like words rather than a random key: a tenant name
 * such as `acme-production-eu`, a passphrase such as `CorrectHorseBattery`.
 * Such values pass the entropy check because many different letters give a
 * high entropy per character, yet they are guessable and turn up in ordinary
 * text, so they are not checked.
 *
 * Word-like: split at separators and at lower-to-upper case changes, every
 * piece is a number of at most four digits (a year, a region number) or
 * letters that read like a word (a quarter of them vowels at least, and never
 * more than three consonants in a row), and the letter pieces are four letters
 * long on average. A random key of 16 or more characters almost always mixes
 * letters and digits within a piece; a generated key of letters only has long
 * runs of consonants and few vowels, so it is still checked.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function looksLikeWords(value) {
  const pieces = value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[\s\-_.:/@+]+/)
    .filter(Boolean);
  if (pieces.length === 0) return false;
  let letters = 0;
  let words = 0;
  for (const piece of pieces) {
    if (/^\d{1,4}$/.test(piece)) continue;
    if (!/^\p{L}+$/u.test(piece) || !readsLikeWord(piece)) return false;
    letters += piece.length;
    words += 1;
  }
  // Random letters in mixed case split into pieces of one or two letters.
  return words > 0 && letters / words >= 4;
}

const VOWEL = /[aeiouyäöüéèàâêîôûáíóú]/i;

/** Letters with vowels spread like in a word, not a generated run of letters. */
function readsLikeWord(piece) {
  let vowels = 0;
  let run = 0;
  for (const char of piece) {
    if (VOWEL.test(char)) {
      vowels += 1;
      run = 0;
    } else if ((run += 1) > 3) return false;
  }
  return vowels > 0 && vowels / [...piece].length >= 0.25;
}

/**
 * Whether a value is long and random enough to be checked as a secret.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function qualifiesAsSecret(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < MIN_SECRET_LENGTH) return false;
  if (isEnvVarPlaceholder(trimmed) || tokenStorageService.isEncrypted(trimmed)) return false;
  if (looksLikeWords(trimmed)) return false;
  return entropyBitsPerChar(trimmed) >= MIN_ENTROPY_BITS;
}

function quietDecrypt(value) {
  if (typeof value !== 'string' || !tokenStorageService.isEncrypted(value)) return value;
  try {
    return tokenStorageService.decryptString(value);
  } catch {
    return null;
  }
}

function valuesAtPath(object, path) {
  const segments = path.split('.');
  let current = [object];
  for (const segment of segments) {
    const next = [];
    for (const node of current) {
      if (!node || typeof node !== 'object') continue;
      if (segment === '*') next.push(...Object.values(node));
      else if (segment.endsWith('[]')) {
        const list = node[segment.slice(0, -2)];
        if (Array.isArray(list)) next.push(...list);
      } else next.push(node[segment]);
    }
    current = next;
  }
  return current;
}

/** Platform paths whose values are secrets (the `url` kind is a public address). */
const PLATFORM_PATHS = ['auth.jwtSecret', 'localAuth.jwtSecret', 'speech.azure.subscriptionKey', 'telemetry.exporters.otlp.headers.*']; // prettier-ignore

/**
 * Every value of this installation that counts as a secret.
 *
 * @param {Object} [sources] - For tests; defaults to the config cache and `process.env`
 * @returns {string[]} Distinct values, longest first
 */
export function collectInstallationSecrets(sources = {}) {
  const platform = sources.platform ?? configCache.getPlatform() ?? {};
  const credentials = sources.credentials ?? configCache.getCredentials()?.credentials ?? {};
  const models = sources.models ?? configCache.getModels(true)?.data ?? [];
  const providers = sources.providers ?? configCache.getProviders(true)?.data ?? [];
  const env = sources.env ?? process.env;
  const keys = sources.keys ?? [tokenStorageService.encryptionKey, tokenStorageService.jwtSecret];

  const found = new Set();
  const add = value => {
    const plain = quietDecrypt(value);
    if (qualifiesAsSecret(plain)) found.add(plain.trim());
  };
  for (const path of PLATFORM_PATHS) for (const value of valuesAtPath(platform, path)) add(value);
  for (const profile of Object.values(credentials || {})) {
    if (!profile || typeof profile !== 'object') continue;
    for (const field of SECRET_FIELDS_BY_TYPE[profile.type] || []) {
      add(decryptIfEncrypted(profile[field]));
    }
  }
  for (const entry of [...(models || []), ...(providers || [])]) {
    add(entry?.apiKey);
    for (const endpoint of entry?.endpoints || []) add(endpoint?.apiKey);
  }
  for (const value of keys || []) add(value);
  for (const [name, value] of Object.entries(env || {})) {
    if (ENV_SECRET_NAME.test(name)) add(value);
  }
  return [...found].sort((a, b) => b.length - a.length);
}

let memo = { key: null, secrets: [], at: 0 };
/** How long a collected set is reused when the cache objects did not change. */
const MEMO_MS = 60_000;

/**
 * The installation secrets, collected again when a config entry was replaced
 * (a reload creates new objects) or after a minute (environment changes).
 *
 * @returns {string[]}
 */
export function getInstallationSecrets() {
  const key = [
    configCache.getPlatform(),
    configCache.getCredentials(),
    configCache.getModels(true)?.data,
    configCache.getProviders(true)?.data
  ];
  const fresh =
    memo.key &&
    Date.now() - memo.at < MEMO_MS &&
    memo.key.length === key.length &&
    memo.key.every((value, index) => value === key[index]);
  if (!fresh) memo = { key, secrets: collectInstallationSecrets(), at: Date.now() };
  return memo.secrets;
}

/** Forget the collected set (tests). */
export function resetInstallationSecretsMemo() {
  memo = { key: null, secrets: [], at: 0 };
}

/**
 * Find installation secrets in `text`.
 *
 * @param {string} text
 * @param {string[]} [secrets] - Defaults to {@link getInstallationSecrets}
 * @returns {Array<{kind: 'secret', detector: 'secrets', start: number, end: number}>}
 */
export function detectSecrets(text, secrets = getInstallationSecrets()) {
  return findSecrets(text, secrets);
}

/**
 * Where to cut `text` at or before `at` so no installation secret is cut in
 * two: a part of a secret is no longer found, so it would pass every later
 * check. Also for the form JSON writes a secret in.
 *
 * @param {string} text
 * @param {number} at - Where the caller would cut
 * @param {string[]} secrets
 * @returns {number}
 */
export function cutBeforeSecrets(text, at, secrets) {
  if (typeof text !== 'string' || !Array.isArray(secrets) || secrets.length === 0) return at;
  const forms = new Set();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || !secret) continue;
    forms.add(secret);
    forms.add(JSON.stringify(secret).slice(1, -1));
  }
  let cut = at;
  for (let moved = true; moved && cut > 0;) {
    moved = false;
    for (const form of forms) {
      let index = text.indexOf(form, Math.max(0, cut - form.length + 1));
      while (index !== -1 && index < cut) {
        if (index + form.length > cut) {
          cut = index;
          moved = true;
          break;
        }
        index = text.indexOf(form, index + 1);
      }
    }
  }
  return cut;
}

/** The installation secrets, or none when they cannot be read (tests, tools). */
export function installationSecretsOrNone() {
  try {
    return getInstallationSecrets();
  } catch {
    return [];
  }
}
