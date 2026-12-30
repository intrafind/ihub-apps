// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An API description that no parser can read. Its parts cannot be joined
 * safely: which parameter a preset belongs to is a guess. So a report shows
 * the names in it, and values only under names that never hold a key.
 *
 * Pure: runs in the browser and on the server.
 *
 * @module shared/switchover/damagedApi
 */

const HIDDEN = '••••';
const METHODS = new Set('get put post delete options head patch trace'.split(' '));

/** Fields with a value that is shown, and what it may look like. */
const NAME = /^[\p{L}\d][\p{L}\d_.:/-]{0,80}$/u;
/** A user name in front of the host has no place in it, also not in one that is cut off. */
const ADDRESS =
  /^(?:https?:\/\/)?(?:localhost|[\w-]{1,63}(?:\.[\w-]{1,63}){1,8})(?::\d{1,5})?(?:\/[^\s?#@]{0,300})?$/;
const SHOWN = new Map(
  Object.entries({
    openapi: /^\d[\d.]{0,9}$/,
    swagger: /^\d[\d.]{0,9}$/,
    version: /^v?\d[\w.-]{0,20}$/,
    operationId: /^[\w.-]{1,120}$/,
    name: NAME,
    in: /^(query|header|path|cookie|body|formData)$/,
    type: /^(string|number|integer|boolean|array|object|null|file|apiKey|http|oauth2|openIdConnect|basic)$/,
    format: /^(int32|int64|float|double|byte|binary|date|date-time|password|uuid|uri|email)$/,
    scheme: /^(bearer|basic|digest)$/i,
    required: /^(true|false)$/,
    $ref: /^#?[\w./~-]{1,200}$/,
    url: ADDRESS,
    host: ADDRESS,
    basePath: /^\/[\w./{}-]{0,200}$/
  })
);
/** The parts an API description is built of. */
const PARTS = new Set(
  'info contact license servers variables paths parameters parameter schema schemas properties patternProperties additionalProperties items allOf anyOf oneOf not components definitions responses response requestBody requestBodies content headers encoding security securitySchemes securityDefinitions flows implicit clientCredentials authorizationCode password application accessCode scopes tags externalDocs callbacks links discriminator xml consumes produces schemes required'.split(
    ' '
  )
);
/** Parts whose entries have names of their own. */
const NAMED_PARTS = new Set(
  'variables properties patternProperties schemas parameters definitions responses requestBodies headers encoding securitySchemes securityDefinitions callbacks links tags servers security allOf anyOf oneOf'.split(
    ' '
  )
);
const isPart = key =>
  PARTS.has(key) ||
  METHODS.has(key) ||
  key.startsWith('/') ||
  /^(\d{3}|\dXX|(application|text|multipart|image)\/[\w.+*-]{1,60})$/.test(key);

/** Presets, examples and extensions: everything below them is a value, whatever its names say. */
const IS_VALUE = /^(default|const|enum|value|examples?|x-.*)$/i;
/** Whether what a key opens is a value, or nobody knows what it is. */
const opensValue = (key, parent) =>
  key === null
    ? !NAMED_PARTS.has(parent)
    : IS_VALUE.test(key) || !(isPart(key) || NAMED_PARTS.has(parent));

/** Whether a name without quotation marks is one of an API description, not a part of a text. */
const isKnownKey = key =>
  SHOWN.has(key) || isPart(key) || IS_VALUE.test(key) || OTHER_KEYS.has(key);
const OTHER_KEYS = new Set(
  'title summary description operationId deprecated nullable readOnly writeOnly allowEmptyValue style explode minimum maximum minLength maxLength pattern minItems maxItems uniqueItems termsOfService email bearerFormat flow authorizationUrl tokenUrl refreshUrl openIdConnectUrl collectionFormat'.split(
    ' '
  )
);

/**
 * @param {(string|undefined)[]} beside - The fields before and after it. A parameter has
 *   `in` beside its `name`; any other name can be one that somebody entered.
 */
function shownValue(key, value, mask, beside) {
  if (key === 'name' && !beside.includes('in')) return HIDDEN;
  const pattern = SHOWN.get(key);
  return pattern?.test(value) ? mask(value) : HIDDEN;
}

/** Texts in quotation marks, brackets and signs, words, and white space. */
const TOKEN = /"(?:[^"\\\n]|\\.)*"?|[{}[\],:]|[^\s"{}[\],:]+|\s+/g;
const isWhole = token => token.length > 1 && token.startsWith('"') && token.endsWith('"');

/**
 * The tokens of a JSON text, each with its part: a `key`, the `value` of one,
 * a sign or space. `opens` says that a list or an object follows the key.
 */
function jsonTokens(text) {
  const tokens = text.match(TOKEN) ?? [];
  const nextOf = at => {
    let next = at + 1;
    while (next < tokens.length && !tokens[next].trim()) next += 1;
    return next;
  };
  let key = null;
  /** The names of the objects and lists around a token. The one around everything has none. */
  const around = [];
  return tokens.map((token, at) => {
    if (!token.trim()) return { token };
    if (/^[{[]$/.test(token)) {
      const about = { token, opens: key, parent: around.at(-1), depth: around.length + 1 };
      // An entry of a list has no name: it is a part of what the list is.
      around.push(key ?? around.at(-1) ?? null);
      key = null;
      return about;
    }
    if (/^[}\]]$/.test(token)) {
      key = null;
      around.pop();
      return { token, closes: true, depth: around.length };
    }
    if (token === ',') {
      key = null;
      return { token };
    }
    if (token === ':') return { token };
    const next = nextOf(at);
    if (key === null && tokens[next] === ':') {
      key = isWhole(token) ? token.slice(1, -1) : token;
      return { token, key, depth: around.length, isObject: tokens[nextOf(next)] === '{' };
    }
    const about = { token, value: token, of: key };
    key = null;
    return about;
  });
}

/** The name of a field, unless it has signs in it that belong to a text. */
const shownKey = (token, key, mask) =>
  /^[\p{L}\d_$@/][^\s"]{0,200}$/u.test(key) ? mask(token) : `"${HIDDEN}"`;

function maskJson(text, mask) {
  /** The depth above which a preset ends. */
  let below = Infinity;
  const tokens = jsonTokens(text);
  const keys = tokens.map(({ key }) => key).filter(key => key !== undefined);
  let count = 0;
  return tokens
    .map(({ token, opens, parent, closes, key, value, of, depth }) => {
      const isTop = opens === null && parent === undefined;
      if (opens !== undefined && !isTop && below === Infinity && opensValue(opens, parent)) {
        below = depth;
      }
      if (closes && depth < below) below = Infinity;
      if (key !== undefined) {
        count += 1;
        if (below < Infinity) return `"${HIDDEN}"`;
        return isWhole(token) ? shownKey(token, key, mask) : isKnownKey(key) ? token : HIDDEN;
      }
      if (value === undefined || /^(true|false|null)$/.test(token)) return token;
      if (below < Infinity || of === null) return `"${HIDDEN}"`;
      const plain = isWhole(token) ? token.slice(1, -1) : token;
      if (token.startsWith('"') && !isWhole(token)) return `"${HIDDEN}`;
      const shown = shownValue(of, plain, mask, [keys[count - 2], keys[count]]);
      return isWhole(token) ? `"${shown}"` : shown;
    })
    .join('');
}

/** `- name: value`, also with a path as the name. */
const YAML_LINE =
  /^([ \t]*(?:-[ \t]+)*)(?:(["'])((?:(?!\2).)+)\2|(\/[^\s"']*|[\w$.-]+)):(?:[ \t]+(\S.*))?$/;

function yamlFacts(line) {
  const [, before = '', , quoted, plain, value = ''] = YAML_LINE.exec(line.trimEnd()) ?? [];
  const own = line.length - line.trimStart().length;
  const key = quoted ?? plain;
  return { key, before, value: value.trim(), own, column: key === undefined ? own : before.length };
}

/** Whether a line of YAML starts with a name of its own: a line of a text can hold a colon too. */
const isPlainKey = key => isKnownKey(key) || /^[\p{L}\d_$@./{}:*+-]{1,200}$/u.test(key);

function maskYaml(text, mask) {
  /** The column of a field whose lines below belong to its value. */
  let field = Infinity;
  /** The names around a line, each with its column. */
  const around = [];
  const lines = text.split('\n');
  const keyAt = at => (at in lines ? yamlFacts(lines[at]).key : undefined);
  return lines
    .map((line, at) => {
      if (!line.trim()) return line;
      const { key, value, own, column } = yamlFacts(line);
      const isEntry = /^[ \t]*-/.test(line);
      if (own > field || (own === field && isEntry)) return `${' '.repeat(own)}${HIDDEN}`;
      field = Infinity;
      if (key === undefined) return `${' '.repeat(own)}${HIDDEN}`;
      while (around.length > 0 && around.at(-1).column >= column) around.pop();
      const parent = around.at(-1)?.key;
      if (value || (column > 0 && opensValue(key, parent)) || IS_VALUE.test(key)) field = column;
      around.push({ key, column });
      if (!isPlainKey(key)) return `${' '.repeat(own)}${HIDDEN}`;
      const start = line.slice(0, line.trimEnd().length - value.length);
      if (!value) return mask(line);
      if (/^(true|false|null)$/.test(value)) return line;
      const [, , text = value] = /^(["'])(.*)\1$/.exec(value) ?? [];
      const [said, ...remark] = text.split(' #');
      const shown = shownValue(key, said.trim(), mask, [keyAt(at - 1), keyAt(at + 1)]);
      return `${mask(start)}${shown}${remark.length > 0 ? ` # ${HIDDEN}` : ''}`;
    })
    .join('\n');
}

const isJson = text => /^\s*[{[]/.test(text);

/** Whether a text is meant as an API description. */
export const looksLikeApi = text =>
  /^[{\s]*["']?(openapi|swagger)["']?\s*:/.test(text.slice(0, 2000)) ||
  (isJson(text) && /["'](openapi|swagger)["']\s*:/.test(text.slice(0, 2000)));

/**
 * The text with the names in it, and with values only where none can be a key.
 * It has as many lines as before.
 *
 * @param {(text: string) => string} mask - Hides known forms of keys in what is shown.
 */
export const maskDamagedApi = (text, mask) =>
  isJson(text) ? maskJson(text, mask) : maskYaml(text, mask);

/** Keys of both forms in their order, with how deep each stands. */
function keysIn(text) {
  if (isJson(text)) {
    const tokens = jsonTokens(text).filter(({ token }) => token.trim());
    return tokens.flatMap(({ key, depth, isObject }, at) => {
      if (key === undefined) return [];
      const value = tokens[at + 2]?.value ?? '';
      return [{ key, depth, isObject, value: isWhole(value) ? value.slice(1, -1) : value }];
    });
  }
  return text.split('\n').flatMap(line => {
    const { key, value, column } = yamlFacts(line);
    const plain = value.replace(/^(["'])(.*)\1$/, '$2');
    return key === undefined ? [] : [{ key, depth: column, isObject: !value, value: plain }];
  });
}

/**
 * The operations a damaged description still shows: `GET /rooms/{id} (getRoom)`.
 * Where a name cannot be joined to its path, it stands alone.
 *
 * @returns {string[]}
 */
export function operationsIn(text) {
  const found = [];
  let path = null;
  /** How deep the methods of the path stand: the first one says so. */
  let level = null;
  let current = null;
  for (const { key, depth, isObject, value } of keysIn(text)) {
    if (path && depth <= path.depth) {
      path = null;
      current = null;
    }
    if (key.startsWith('/') && isObject) {
      path = { name: key, depth };
      level = null;
      current = null;
    } else if (METHODS.has(key) && isObject) {
      level ??= depth;
      current = null;
      if (path && depth === level) {
        current = { call: `${key.toUpperCase()} ${path.name}`, name: '', depth };
        found.push(current);
      }
    } else if (key === 'operationId' && /^[\w.-]{1,120}$/.test(value)) {
      if (current && !current.name && depth > current.depth) current.name = value;
      else found.push({ call: '', name: value });
    }
  }
  return found.map(({ call, name }) => (call && name ? `${call} (${name})` : call || name));
}
