// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Keys and passwords of an export: known by the name of the field they stand
 * in, or by their form inside a text (an address, a header, an API description).
 * They belong neither in a report nor in what an import creates.
 *
 * Pure: runs in the browser and on the server.
 *
 * @module shared/switchover/secrets
 */

export const HIDDEN = '••••';

/** Names of fields whose text never belongs in a report. */
const SECRET_NAME =
  /(^key|secret|passw(or)?d|passphrase|token|credential|authorization|cookie|(api|private|access|subscription|shared|account|functions?)[-_]?key)s?$/i;

/** Names in the query of an address: here a short name is enough. */
const SECRET_IN_QUERY =
  /(key|tok|token|secret|passw(or)?d|pwd|credentials?|auth|jwt)$|^(k|sig|signature|sas|code|session(id)?)$/i;

/** What the query of a server address may keep: nobody hides a key under these names. */
const HARMLESS_IN_QUERY = /^(api[-_]?version|version|v|format|lang|language|locale)$/i;

export const isSecretName = name => SECRET_NAME.test(name);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** `user:password@` in front of the host. */
const SIGN_IN_OF_ADDRESS = /([a-z][\w+.-]*:\/\/)[^/?#\s"'<>`]*@/gi;
const QUERY_PART = /([?&](?:amp;)?([^=&#?\s"'<>`]+)=)[^&#\s"'<>`)]+/g;

/** A header or a setting written as text: `Authorization: Bearer …`, `"x-api-key": "…"`. */
const HEADER =
  /((?<![\w?&;-])(?:proxy-)?(?:authorization|(?:x-)?api[-_]?key|(?:x-)?auth[-_]token|(?:access|refresh|id)[-_]token|client[-_]secret|passw(?:or)?d|(?:set-)?cookie)\\?["']?\s*[:=]\s*)(?:(\\?["'])(?:(?!\2)[^\n])*(?=\2)|[^\s"',][^\n"',]*)/gi;
/** The scheme and a value with a digit in it: "bearer bonds" is no key. */
const SCHEME = /\b(Bearer|Basic|Token)\s+(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,}/gi;
/** Keys that well-known services give out, whatever stands around them. */
const KNOWN_KEYS =
  /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abeprs]-[\w-]{10,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*)/g;

const isJson = text => /^\s*[[{]/.test(text);

/** Fields that hold the preset or the example of a parameter of an API. */
const PRESET_FIELDS = new Set(['default', 'const', 'enum', 'value']);
const EXAMPLE_FIELDS = new Set(['example', 'examples']);
const isPreset = key => PRESET_FIELDS.has(key) || EXAMPLE_FIELDS.has(key);

/** `{ name: 'api_key', … }`: what is set for it is a secret under the name of its neighbour. */
const namesSecret = owner =>
  [owner?.name, owner?.key].some(name => typeof name === 'string' && isSecretName(name));

/** Whether the value under `keys` of `root` is one that is set for a parameter that is a key. */
export function isPresetSecret(root, keys) {
  let named = false;
  let current = root;
  for (const key of keys) {
    named ||= namesSecret(current);
    if (named && isPreset(key)) return true;
    current = current?.[key];
  }
  return false;
}

/** An API description as YAML: `default: x` in the same list entry as `name: api_key`. */
function maskYamlPresets(text) {
  if (!/^\s*["']?(openapi|swagger)["']?\s*:/m.test(text)) return text;
  const lines = text.split('\n');
  const indentOf = line => line.match(/^\s*(?:-\s+)?/)[0].length;
  const isInside = (line, indent) => line.trim() === '' || indentOf(line) >= indent;
  lines.forEach((line, at) => {
    const name = line.match(/^\s*(?:-\s+)?name:\s*["']?([^"'\s#]+)/)?.[1];
    if (!name || !isSecretName(name)) return;
    const indent = indentOf(line);
    let from = at;
    while (!/^\s*-/.test(lines[from]) && from > 0 && isInside(lines[from - 1], indent)) from -= 1;
    let field = Infinity;
    for (let i = from; i < lines.length && (i === from || isInside(lines[i], indent)); i += 1) {
      if (i > from && /^\s*-/.test(lines[i]) && indentOf(lines[i]) <= indent) break;
      const [, start, key] = lines[i].match(/^(\s*(?:-\s+)?["']?([\w-]+)["']?:)/) ?? [];
      if (key && isPreset(key)) {
        field = indentOf(lines[i]);
        lines[i] = `${start} ${HIDDEN}`;
      } else if (lines[i].trim() !== '') {
        // The entries of `enum`, the lines of a long text.
        const own = lines[i].match(/^\s*/)[0].length;
        if (own > field || (own === field && /^\s*-/.test(lines[i]))) {
          lines[i] = `${' '.repeat(own)}${/^\s*-/.test(lines[i]) ? '- ' : ''}${HIDDEN}`;
        } else field = Infinity;
      }
    }
  });
  return lines.join('\n');
}

/** A text with every key in it hidden. One without a key comes back as it is. */
export function maskText(text) {
  if (text.length < 4) return text;
  if (isJson(text)) {
    try {
      const value = JSON.parse(text);
      const shown = maskValue(value);
      if (JSON.stringify(shown) !== JSON.stringify(value)) return JSON.stringify(shown);
      return text;
    } catch {
      // Not JSON: a text that starts with a bracket.
    }
  }
  return maskYamlPresets(text)
    .replace(SIGN_IN_OF_ADDRESS, `$1${HIDDEN}@`)
    .replace(QUERY_PART, (all, start, name) => (SECRET_IN_QUERY.test(name) ? start + HIDDEN : all))
    .replace(HEADER, (_all, start, quote = '') => start + quote + HIDDEN)
    .replace(SCHEME, `$1 ${HIDDEN}`)
    .replace(KNOWN_KEYS, HIDDEN);
}

/** A value with every key in it hidden, however deep it stands. `hidden`: all of it is one. */
export function maskValue(value, hidden = false, named = false) {
  if (typeof value === 'string') {
    if (value === '') return value;
    return hidden ? HIDDEN : maskText(value);
  }
  if (Array.isArray(value)) return value.map(child => maskValue(child, hidden, named));
  if (!isObject(value)) return value;
  const inNamed = named || namesSecret(value);
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      maskText(key),
      maskValue(child, hidden || isSecretName(key) || (inNamed && isPreset(key)), inNamed)
    ])
  );
}

/** Fields that hold the e-mail address of a person. */
const CONTACT_NAME =
  /^((\w+_)?e?_?mail(_?address)?|user_?(name|principal_?name)|upn|owner|author|creator|(created|modified|updated|granted)_?by)$/i;
const MAIL_ADDRESS = /^\s*[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+\s*$/;

/** Whether a value is the e-mail address of a person, by the name of its field. */
export const isContact = (name, value) =>
  typeof value === 'string' && MAIL_ADDRESS.test(value) && CONTACT_NAME.test(name);

/** A value without the e-mail addresses of people in it. */
export function withoutContacts(value, name = '') {
  if (isContact(name, value)) return HIDDEN;
  if (Array.isArray(value)) return value.map(child => withoutContacts(child, name));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, withoutContacts(child, key)])
  );
}

/**
 * The address of a server without what may be a key: a user name with a
 * password, and every part of the query whose name does not say that it is
 * harmless.
 */
export function addressWithoutKey(address) {
  const [start, query] = address.split(/\?(.*)/s);
  const kept = (query ?? '')
    .split('&')
    .filter(part => HARMLESS_IN_QUERY.test(part.split('=')[0]))
    .join('&');
  return start.replace(SIGN_IN_OF_ADDRESS, '$1') + (kept && `?${kept}`);
}

/** Fields of an OpenAPI document that hold the address of a server. */
const ADDRESS_FIELDS = new Set(['authorizationUrl', 'tokenUrl', 'refreshUrl', 'openIdConnectUrl']);

/**
 * An API description without keys: in its addresses, as the preset value of a
 * parameter that is a key, and inside its texts.
 *
 * @param {object} source - Not changed.
 * @returns {{document: object, addresses: boolean, values: boolean}} Where a key was.
 */
export function withoutKeys(source) {
  const found = { addresses: false, values: false };
  const address = text => {
    const clean = addressWithoutKey(text);
    if (clean !== text) found.addresses = true;
    return clean;
  };
  /**
   * `about.owner` is the field a list or an entry stands in, `about.secret`
   * says that its parameter is a key, `about.example` that it is an example.
   */
  const visit = (value, key, about) => {
    if (typeof value === 'string') {
      const isServer = key === 'url' && about.owner === 'servers';
      if (isServer || ADDRESS_FIELDS.has(key)) return address(value);
      // Swagger 2.0 has the host without `https://`.
      if (key === 'host') return address(`https://${value}`).slice(8);
      const isKey = value !== '' && isSecretName(key) && about.owner !== 'scopes';
      const clean = isKey ? HIDDEN : maskText(value);
      if (clean !== value && !about.example) found.values = true;
      return clean;
    }
    if (Array.isArray(value)) {
      return value.map(child => visit(child, '', { ...about, owner: key || about.owner }));
    }
    if (!isObject(value)) return value;
    const secret = about.secret || (typeof value.name === 'string' && isSecretName(value.name));
    const entries = [];
    for (const [name, child] of Object.entries(value)) {
      const example = about.example || EXAMPLE_FIELDS.has(name);
      if (secret && EXAMPLE_FIELDS.has(name)) continue;
      if (secret && PRESET_FIELDS.has(name) && child !== '' && child !== null) {
        found.values = true;
        continue;
      }
      const isNamed = ['properties', 'variables'].includes(key) && isSecretName(name);
      const isPath = key === 'paths' && name.includes('?');
      entries.push([
        isPath ? address(name) : name,
        visit(child, name, { owner: key || about.owner, secret: secret || isNamed, example })
      ]);
    }
    return Object.fromEntries(entries);
  };
  return { document: visit(source, '', { owner: '', secret: false, example: false }), ...found };
}
