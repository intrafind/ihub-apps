// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { pointer } from '../../ledger.js';
import { joined, say } from '../../messages.js';

/**
 * How an action signs in, by what its API description and the files beside it say.
 *
 * @module shared/switchover/readers/customGpt/signIn
 */

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
const lower = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** The names of the schemes an API description asks for, anywhere in it. */
function namesInUse(root) {
  const operations = Object.values(isObject(root.paths) ? root.paths : {})
    .filter(isObject)
    .flatMap(item => METHODS.map(method => item[method]).filter(isObject));
  return new Set(
    [root, ...operations]
      .flatMap(({ security }) => (Array.isArray(security) ? security : []))
      .filter(isObject)
      .flatMap(Object.keys)
  );
}

/** One scheme as `{auth, text}`, or `null` for OAuth, which has addresses of its own to report. */
function readScheme(scheme) {
  const type = lower(scheme.type);
  const kind = type === 'http' ? lower(scheme.scheme) : type;
  const name = isText(scheme.name) ? scheme.name.trim() : '';
  if (kind === 'bearer') {
    const format = isText(scheme.bearerFormat) ? ` (${scheme.bearerFormat.trim()})` : '';
    return {
      auth: { type: 'bearer' },
      text: say`a Bearer key${format} in the header Authorization`
    };
  }
  if (kind === 'basic') {
    return { auth: { type: 'basic' }, text: say`a user name and a password (Basic)` };
  }
  if (type === 'apikey' && name) {
    const where = lower(scheme.in);
    if (where === 'header') {
      return { auth: { type: 'header', header: name }, text: say`a key in the header ${name}` };
    }
    if (where === 'query') {
      return { auth: { type: 'query' }, text: say`a key in the address, as the parameter ${name}` };
    }
    return { auth: { type: 'unknown' }, text: say`a key called ${name} (${where || '?'})` };
  }
  if (type === 'http' && kind) {
    return { auth: { type: 'unknown' }, text: say`the HTTP scheme ${kind}` };
  }
  return null;
}

/**
 * What an API description says about a key, a user name or a password.
 *
 * @returns {{auth: object, texts: Message[]}|null} `auth` is `unknown` when it
 *   names more than one way.
 */
export function keysInDescription(root) {
  if (!isObject(root)) return null;
  const all = [root.components?.securitySchemes, root.securityDefinitions]
    .filter(isObject)
    .flatMap(Object.entries)
    .filter(([, scheme]) => isObject(scheme));
  const names = namesInUse(root);
  const inUse = all.filter(([name]) => names.has(name));
  const schemes = (inUse.length > 0 ? inUse : all).map(([, scheme]) => scheme);
  const found = new Map();
  for (const scheme of schemes) {
    const read = readScheme(scheme);
    if (read) found.set(JSON.stringify(read.auth), read);
  }
  if (found.size === 0) return null;
  const ways = [...found.values()];
  const isOnly = ways.length === 1 && schemes.every(readScheme);
  return {
    auth: isOnly ? ways[0].auth : { type: 'unknown' },
    texts: ways.map(({ text }) => text)
  };
}

/** What a line says about {@link keysInDescription}. */
export const sayKeys = ({ auth, texts }) =>
  joined([
    say`The API description says how: ${joined(texts, '; ')}. ChatGPT may have been set up in another way, so compare it with the editor of the GPT.`,
    auth.type === 'unknown'
      ? say`No export holds the key. An admin chooses the sign-in in the integration and enters the key there.`
      : say`The integration in iHub is prepared for it. No export holds the key, so an admin has to enter it there.`
  ]);

const SIGN_IN_FIELD =
  /^(?:actions?[-_ ]?)?(auth|authentication|authentifizierung|sign[-_ ]?in|anmeldung)$/i;

export const isSignInField = name => SIGN_IN_FIELD.test(name);

/** The kind of sign-in in the words of a person. */
function kindIn(text, header) {
  const words = lower(text).replace(/[^a-z\d]+/g, ' ');
  if (/\b(none|no auth\w*|keine)\b/.test(words)) return { type: 'none' };
  if (/\boauth/.test(words)) return { type: 'oauth-user' };
  if (/\bbasic\b/.test(words)) return { type: 'basic' };
  if (/\bbearer\b/.test(words)) return { type: 'bearer' };
  return isText(header) ? { type: 'header', header: header.trim() } : { type: 'unknown' };
}

/**
 * A field such as `authentication: { type: bearer }` in a file about the GPT.
 *
 * @returns {{at: string, auth: object}|null}
 */
export function signInField(root) {
  const key = Object.keys(root).find(name => SIGN_IN_FIELD.test(name));
  if (key === undefined) return null;
  const value = root[key];
  const at = pointer(key);
  if (isText(value)) return { at, auth: kindIn(value) };
  if (!isObject(value)) return null;
  const kinds = ['type', 'kind', 'method', 'scheme', 'authorization_type', 'auth_type'];
  const said = kinds.map(name => value[name]).filter(isText);
  if (said.length === 0) return null;
  const header = ['header', 'custom_header', 'custom_auth_header', 'header_name']
    .map(name => value[name])
    .find(isText);
  return { at, auth: kindIn(said.join(' '), header) };
}

/** Settings of a sign-in that people write into a document about the setup. */
const WRITTEN = [
  [/\b(authorization|authorisation|auth) (url|endpoint)\b/i, say`authorization URL`],
  [/\btoken (url|endpoint)\b/i, say`token URL`],
  [/\bclient[ _-]id\b/i, say`client ID`],
  [/\bscopes?\b/i, 'scope']
];

/** The settings of a sign-in a text names, when it is enough of them to be about one. */
export function signInInText(text) {
  const found = WRITTEN.filter(([pattern]) => pattern.test(text)).map(([, name]) => name);
  return found.length >= 2 ? found : [];
}
