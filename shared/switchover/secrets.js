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

import { looksLikeApi, maskDamagedApi } from './damagedApi.js';

export const HIDDEN = '••••';

/** Names of fields whose text never belongs in a report. */
const SECRET_NAME =
  /(^key|secret|passw(or)?d|passphrase|token|credential|authorization|cookie|(api|private|access|subscription|shared|account|functions?)[-_]?key|(access|door|entry|security|unlock|login|pass|pin|auth(orization)?|verification)[-_]?code|^pin|^pwd)s?$/i;

/** Names in the query of an address: here a short name is enough. */
const SECRET_IN_QUERY =
  /(key|tok|token|secret|passw(or)?d|pwd|credentials?|auth|jwt)$|^(k|sig|signature|sas|code|session(id)?)$/i;

/** What the query of a server address may keep: nobody hides a key under these names. */
const HARMLESS_IN_QUERY = /^(api[-_]?version|version|v|format|lang|language|locale)$/i;

/** A count of tokens, or a place in a list that comes in parts: `max_tokens`, `next_page_token`. */
const NO_SECRET_NAME =
  /^(?:(?:max|min|num|total|include|count|n)[-_]?(?:(?:new|input|output|prompt|completion|context)[-_]?)?tokens|(?:(?:next|prev|previous)[-_]?)?(?:page|next|prev|previous|continuation)[-_]?tokens?)$/i;

export const isSecretName = name => SECRET_NAME.test(name) && !NO_SECRET_NAME.test(name);
/** The same for a parameter of an API: a `code` can be one that opens a door. */
const isSecretParameter = name => isSecretName(name) || /^codes?$/i.test(name);

/** Names that hint at a key or a password when nobody knows what the field is for. */
const SECRET_IN_UNKNOWN =
  /(licen[cs]e|bearer|token|secret|passw(or)?d|passphrase|credential|authorization|cookie|signature|jwt|[a-z]key|[-_]key)s?$|^(auth|key|pin|pwd|pass|sig|licen[cs]e.*)$/i;
/** The name of a public licence is no key: `license: MIT`. */
const PUBLIC_LICENCE =
  /^(MIT|ISC|Unlicense|Zlib|(Apache|BSD|A?GPL|LGPL|MPL|EPL|EUPL|CC)[- 0-9.v]*)\b/i;
/** Names of fields that hold an ID, a date, an address or a choice, however it looks. */
const HARMLESS_ENDING =
  /(id|ids|hash|etag|version|date|time|timestamp|url|uri|name|model|type|kind|path|image|icon|colou?r)$/i;

/** How often letters and digits change places without anything between them. */
const turnsIn = text => (text.match(/[a-z](?=\d)|\d(?=[a-z])/gi) ?? []).length;

/** Whether a word was made by chance, not by a person: `a1b2c3d4e5f6`. */
function isRandom(word) {
  const isMixed = (word.match(/[a-z\d]+/gi) ?? []).some(
    run => (run.length >= 12 && turnsIn(run) >= 4) || (run.length >= 16 && turnsIn(run) >= 3)
  );
  if (isMixed) return true;
  const hasAll = [/[a-z]/, /[A-Z]/, /\d/].every(kind => kind.test(word));
  return word.length >= 24 && hasAll && turnsIn(word) >= 4;
}

/** An ID in the form most products use. It is long, but no secret. */
const GUID = /^\{?[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}\}?$/i;

/**
 * Whether a value of a field nobody knows stays out of the report. In doubt it
 * does. `keys` is the way to it: each name can say so, and the last one that
 * it only looks like a key.
 */
export function isSecretUnknown(keys, value) {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const name = keys.findLast(key => !/^\d+$/.test(key)) ?? '';
  if (keys.some(key => SECRET_IN_UNKNOWN.test(key))) {
    // A count such as `max_tokens` is none.
    if (typeof value === 'number') return !/tokens$/i.test(name);
    return !PUBLIC_LICENCE.test(value.trim());
  }
  if (typeof value !== 'string' || HARMLESS_ENDING.test(name)) return false;
  // What an address holds is hidden part by part.
  if (value.includes('://')) return false;
  return /^[\w.~+/=:-]{12,}$/.test(value) && !GUID.test(value) && isRandom(value);
}

/** Words without a digit, and no address. */
const PLAIN_WORDS = /^[a-z]+(?:[ _./,-]{1,2}[a-z]+)*[.:?!]?$/i;

/** Whether a setting is plain words under a name that says nothing of a key: `mode: fast`. */
export const isPlainWords = (keys, value) =>
  typeof value === 'string' && PLAIN_WORDS.test(value) && !isSecretUnknown(keys, value);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** `user:password@` in front of the host. A host can start with `@` when it is a setting. */
const SIGN_IN_OF_ADDRESS = /(?<=[\w+.-])(:\/\/)(?!@environmentVariables\()[^/?#\s"'<>`]*@/g;
const QUERY_PART = /([?&](?:amp;)?([^=&#?\s"'<>`]+)=)[^&#\s"'<>`)]+/g;

/**
 * A header or a setting written as text: `Authorization: Bearer …`, `"x-api-key": "…"`.
 * Without the second quotation mark (a text cut off), or when the text goes on right behind
 * it, everything up to the end of the line.
 */
const HEADER =
  /((?<![\w?&;-])(?:proxy-)?(?:authorization|(?:x-)?api[-_]?key|(?:x-)?auth[-_]token|(?:access|refresh|id)[-_]token|client[-_]secret|passw(?:or)?d|(?:set-)?cookie)\\?["']?\s*[:=]\s*)(?:(\\?["'])(?:(?!\2)[^\n])*(?=\2(?:[\s,;:.)\]}<>&|\\`]|$))|(?:(?:Bearer|Basic|Token)\s+)?\\?["'][^\n]*|[^\s"',][^\n"',`]*)/gi;
/** The scheme and a value with a digit in it: "bearer bonds" is no key. */
const SCHEME = /\b(Bearer|Basic|Token)\s+(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,}/gi;
/** Keys that well-known services give out, whatever stands around them. */
const KNOWN_KEYS =
  /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abeprs]-[\w-]{10,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,})/g;

/** Words of a documentation that stand where a key belongs. The list is closed on purpose. */
const KEY_WORDS =
  'access api apikey app auth authorization basic bearer client cookie credential credentials header id jwt key login pass password refresh secret session subscription token user username value'.split(
    ' '
  );
const PLACEHOLDER_WORDS = new Set([
  ...KEY_WORDS,
  ...'a an change enter for from here insert me my of our paste put replace string the this with x xx xxx xxxx xxxxx xxxxxx your'.split(
    ' '
  )
]);
/** A text in brackets, or one that starts with `YOUR`. */
const PLACEHOLDER =
  /^(?:<([^<>\n]{1,60})>|\$?\{\{?([\w .-]{1,60})\}?\}|(YOUR[-_][A-Z_-]{1,40}|x{3,6}|X{3,6}|\.{3}|…))[\s`"'.,;)\]]*$/;

const wordsOf = text => text.split(/[\s_.-]+/).filter(Boolean);

/** Whether each word is one of a documentation, so that no key can stand in it. */
const isPlaceholderText = text =>
  wordsOf(text).every(word => PLACEHOLDER_WORDS.has(word.toLowerCase()));

/**
 * Whether a text is the name of a variable that holds a key, such as
 * `WIKI_API_KEY`: capital letters, short words, the last of them in the list.
 */
export function isVariableName(text) {
  const words = text.split('_').filter(Boolean);
  return (
    /^[A-Z][A-Z\d_]*$/.test(text) &&
    text.replace(/\D/g, '').length < 3 &&
    words.every(word => word.length <= 12) &&
    [...KEY_WORDS, 'url', 'uri', 'host', 'name', 'email', 'region', 'endpoint'].includes(
      words.at(-1).toLowerCase()
    )
  );
}

/** Whether `<token>`, `{api_key}`, `YOUR_API_KEY` or `${NAME}` stands in place of the key. */
function isNoKey(value) {
  const text = value.replace(/^(?:Bearer|Basic|Token)\s+/i, '');
  const [, pointed, braced, bare] = PLACEHOLDER.exec(text) ?? [];
  if (bare !== undefined) return /^[xX.…]/.test(bare) || isPlaceholderText(bare);
  const inside = pointed ?? braced;
  if (inside === undefined || wordsOf(inside).length === 0) return false;
  return isPlaceholderText(inside) || (/^\$/.test(text) && isVariableName(inside));
}

/** Words joined by dots, in which a JSON Web Token (`eyJ….….…`) can stand. */
const DOTTED = /[\w-]+(?:\.[\w-]*)*/g;

/** Each token in such a word hidden. A pattern for all of it would try every start to the end. */
function withoutTokens(word) {
  if (!word.includes('eyJ')) return word;
  const parts = word.split('.');
  const shown = [];
  for (let at = 0; at < parts.length; at += 1) {
    const start = parts[at].search(/\beyJ/);
    const isToken =
      start >= 0 &&
      at + 2 < parts.length &&
      parts[at].length - start >= 11 &&
      parts[at + 1].length >= 8;
    shown.push(isToken ? parts[at].slice(0, start) + HIDDEN : parts[at]);
    if (isToken) at += 2;
  }
  return shown.join('.');
}

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Each address in a text without the parts of its path that look like a key. */
export const withoutKeysInPaths = (text, mask = HIDDEN) =>
  text.replace(/:\/\/[^\s"'<>`)\]\\?#]+/g, address =>
    address
      .split('/')
      .map((part, index) => (index > 2 && isRandom(decoded(part)) ? mask : part))
      .join('/')
  );

const isJson = text => /^\s*[[{]/.test(text);

/** Fields that hold the preset or the example of a parameter of an API. */
const PRESET_FIELDS = new Set(['default', 'const', 'enum', 'value']);
const EXAMPLE_FIELDS = new Set(['example', 'examples']);
const isPreset = key => PRESET_FIELDS.has(key) || EXAMPLE_FIELDS.has(key);
/** Objects whose names are those of fields and settings, each with its own preset. */
const FIELD_LISTS = new Set(['properties', 'variables']);

/** Names that also stand for a coin, a place in a list or a piece of text. */
const AMBIGUOUS_NAME = /^(token|key|code)s?$/i;
/** A short word or symbol: `coin`, `BTC`, `USD-EUR`. */
const isSymbol = value =>
  typeof value === 'boolean' ||
  value === '' ||
  (typeof value === 'string' && /^[A-Za-z][A-Za-z\d./-]{0,11}$/.test(value) && !isRandom(value));

/** What a description says of a parameter that names a coin, a currency or a country. */
const SPEAKS_OF_SYMBOL =
  /\b(symbols?|tickers?|coins?|currenc(?:y|ies)|crypto\w*|iso[ -]?\d{3,4}|country codes?|language codes?|airport codes?|sort(?:ed|ing)?|sortier\w*|status|währung(?:en)?|länder(?:kürzel|codes?)|symbole?)\b/i;
/** What it says when the value lets somebody in. It counts more. */
const SPEAKS_OF_ACCESS =
  /(secret|auth|passw|credential|login|log in|sign|access|bearer|api[ _-]?key|private|door|pin\b|geheim|zugang|zugriff|anmeld|kennwort)/i;

/** The object with the enum of a parameter: itself, its schema, or the entries of its list. */
const enumOf = owner =>
  [owner, owner?.schema, owner?.items, owner?.schema?.items]
    .map(one => one?.enum)
    .find(list => Array.isArray(list));

/**
 * Whether the preset of a parameter called `token`, `key` or `code` is no key.
 * The word itself never tells: the API has to say so, with a list of what can
 * be chosen or with a description that speaks of a symbol.
 */
export function isOrdinaryPreset(owner, value) {
  const values = Array.isArray(value) ? value : [value];
  // A yes or no opens no door.
  if (!namesSecret(owner) || values.every(one => typeof one === 'boolean')) return true;
  const isAmbiguous = [owner.name, owner.key]
    .filter(name => typeof name === 'string' && isSecretParameter(name))
    .every(name => AMBIGUOUS_NAME.test(name));
  if (!isAmbiguous) return false;
  const about = [owner.description, owner.schema?.description, owner.title]
    .filter(text => typeof text === 'string')
    .join(' ');
  if (SPEAKS_OF_ACCESS.test(about)) return false;
  if (owner.isCodeField) return !values.some(isLongCode);
  const choices = enumOf(owner);
  const isChoice = choices?.length > 1 && values.every(one => one === '' || choices.includes(one));
  if (isChoice) return values.every(one => isSymbol(one) || isPlainChoice(one));
  return SPEAKS_OF_SYMBOL.test(about) && values.every(one => isSymbol(one) || isShortNumber(one));
}

const isShortNumber = value => typeof value === 'number' && Math.abs(value) < 1000;
/** One of a list to choose from: a number, or words such as `NOT_FOUND`. */
const isPlainChoice = value =>
  typeof value === 'number' ||
  (typeof value === 'string' && /^[A-Za-z][A-Za-z_./-]{0,40}$/.test(value));
/** What opens a door, and is no status: `4711`, not `404` or `not_found`. */
const isLongCode = value =>
  !isShortNumber(value) && typeof value !== 'boolean' && /\d{4}|[a-z]\d|\d[a-z]/i.test(`${value}`);

/**
 * A field called `code` of a request or an answer as the owner of its preset.
 * Most are a status, so only its preset counts, and not each example.
 */
const codeField = (name, field) =>
  /^codes?$/i.test(name) && isObject(field) ? { ...field, name, isCodeField: true } : undefined;

/** Whether what stands under a key of such an owner can be a key or a password. */
const isKeyPreset = (owner, key, value) =>
  isPreset(key) &&
  !(owner.isCodeField && !['default', 'const'].includes(key)) &&
  !isOrdinaryPreset(owner, value);

/** `{ name: 'api_key', … }`: what is set for it is a secret under the name of its neighbour. */
const namesSecret = owner =>
  [owner?.name, owner?.key].some(name => typeof name === 'string' && isSecretParameter(name));

/** Whether the value under `keys` of `root` is one that is set for a parameter that is a key. */
export function isPresetSecret(root, keys) {
  let owner;
  let current = root;
  let parent;
  for (const key of keys) {
    if (namesSecret(current)) owner = current;
    current = current?.[key];
    if (owner && isPreset(key)) return isKeyPreset(owner, key, current);
    if (FIELD_LISTS.has(parent)) owner = codeField(key, current) ?? owner;
    parent = key;
  }
  return false;
}

/** The value on a line of YAML; a list below it is `undefined`, so it counts as a key. */
function inYaml(text) {
  const plain = text.trim().replace(/^(["'])(.*)\1$/, '$2');
  return plain === '' ? undefined : plain;
}

/** What a line of YAML says of its parameter: its description or its choices. */
function aboutLine(line) {
  // A list below its name is no line of it: its presets stay hidden.
  const [, key, value = ''] =
    /^\s*(?:-\s+)?["']?(description|enum)["']?:[ \t]+(\S.*)$/.exec(line) ?? [];
  if (key === 'description') return { description: value };
  if (!/^\[[^[\]]*\]\s*$/.test(value)) return undefined;
  return { enum: value.trim().slice(1, -1).split(',').map(inYaml) };
}

/** The same of a block, from what was read of each line. */
function aboutBlock(facts, from, isInside, indent) {
  const about = {};
  for (let i = from; i < facts.length && (i === from || isInside(i, indent)); i += 1) {
    if (i > from && facts[i].isEntry && facts[i].indent <= indent) break;
    const { description, enum: choices } = facts[i].about ?? {};
    if (description) about.description = `${about.description ?? ''} ${description}`;
    if (choices) about.enum = choices;
  }
  return about;
}

/** A preset inside `{ … }` on one line of YAML: its owner stands somewhere on the line. */
const PRESET_IN_LINE =
  /([{,][ \t]*["']?(?:default|const|enum|value|examples?)["']?[ \t]*:[ \t]*)(?!["']?••••)(?:"[^"\n]*"?|'[^'\n]*'?|\[[^\]\n]*\]?|[^,}\n]+)/g;

/** An API description as YAML: `default: x` in the same list entry as `name: api_key`. */
function maskYamlPresets(text) {
  if (!/^[ \t]*["']?(openapi|swagger)["']?\s*:/m.test(text)) return text;
  const lines = text.split('\n').map(line => {
    const names = [...line.matchAll(/\b(?:name|key)["']?[ \t]*:[ \t]*["']?([\w.-]+)/g)];
    return line.includes('{') && names.some(([, name]) => isSecretParameter(name))
      ? line.replace(PRESET_IN_LINE, `$1${HIDDEN}`)
      : line;
  });
  // Read once: a line can stand in many blocks, one inside the other.
  const facts = lines.map(line => {
    const [, start, key] = line.match(/^(\s*(?:-\s+)?["']?([\w-]+)["']?:)/) ?? [];
    return {
      indent: line.match(/^\s*(?:-\s+)?/)[0].length,
      own: line.match(/^\s*/)[0].length,
      isEntry: /^\s*-/.test(line),
      isBlank: line.trim() === '',
      start,
      isPreset: Boolean(key) && isPreset(key),
      about: aboutLine(line)
    };
  });
  const isInside = (at, indent) => facts[at].isBlank || facts[at].indent >= indent;
  // Blocks that are done, by indent: a second key in one changes nothing.
  const done = new Map();
  lines.forEach((line, at) => {
    const name = line.match(/^\s*(?:-\s+)?name:\s*["']?([^"'\s#]+)/)?.[1];
    if (!name || !isSecretParameter(name)) return;
    const { indent } = facts[at];
    if (at < done.get(indent)) return;
    let from = at;
    while (!facts[from].isEntry && from > 0 && isInside(from - 1, indent)) from -= 1;
    let field = Infinity;
    let i = from;
    let owner;
    const isOrdinary = value => {
      owner ??= { name, ...aboutBlock(facts, from, isInside, indent) };
      return isOrdinaryPreset(owner, value);
    };
    for (; i < lines.length && (i === from || isInside(i, indent)); i += 1) {
      const fact = facts[i];
      if (i > from && fact.isEntry && fact.indent <= indent) break;
      if (fact.isPreset && isOrdinary(inYaml(lines[i].slice(fact.start.length)))) {
        field = Infinity;
      } else if (fact.isPreset) {
        field = fact.indent;
        lines[i] = `${fact.start} ${HIDDEN}`;
      } else if (!fact.isBlank) {
        // The entries of `enum`, the lines of a long text.
        if (fact.own > field || (fact.own === field && fact.isEntry)) {
          lines[i] = `${' '.repeat(fact.own)}${fact.isEntry ? '- ' : ''}${HIDDEN}`;
        } else field = Infinity;
      }
    }
    done.set(indent, i);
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
      if (looksLikeApi(text)) return maskDamagedApi(text, maskText);
    }
  }
  return maskYamlPresets(text)
    .replace(SIGN_IN_OF_ADDRESS, `$1${HIDDEN}@`)
    .replace(QUERY_PART, (all, start, name) => (SECRET_IN_QUERY.test(name) ? start + HIDDEN : all))
    .replace(HEADER, (all, start, quote = '') =>
      isNoKey(all.slice(start.length + quote.length)) ? all : start + quote + HIDDEN
    )
    .replace(SCHEME, `$1 ${HIDDEN}`)
    .replace(KNOWN_KEYS, HIDDEN)
    .replace(DOTTED, withoutTokens);
}

/**
 * Lists of fields that people or programs fill in: what each is called and
 * said to be for is no secret, also when it is called `api_key`.
 */
const ABOUT_FIELDS = {
  __proto__: null,
  customUserVars: ['title', 'description'],
  paramDefinitions: ['key', 'label', 'description']
};

/** Whether the way to a value ends at the name or the description of such a field. */
export const isAboutField = keys =>
  (keys.length >= 3 && Boolean(ABOUT_FIELDS[keys.at(-3)]?.includes(keys.at(-1)))) ||
  isAboutSignIn(keys);

/** Where API descriptions and connectors say how to sign in: a list with a name for each way. */
const SIGN_IN_LIST = /^(securityDefinitions|securitySchemes|connectionParameters)$/;
/** What such an entry says of the way to sign in. No key stands under these names. */
const ABOUT_SIGN_IN =
  /^(type|in|name|scheme|bearerFormat|flow|description|displayName|tooltip|identityProvider|redirectMode|redirectUrl|clientId|required|clearText|tabIndex|capability|sourceType|authorizationUrl|tokenUrl|refreshUrl|openIdConnectUrl|x-tokenName|x-usePkce)$/;

/** The ways to sign in with OAuth. Below `flows` these are names of the standard, not of keys. */
const FLOWS = new Set(['authorizationCode', 'clientCredentials', 'implicit', 'password']);

/** What no name below it makes harmless: presets, examples, and fields outside the standard. */
const IS_ENTERED = /^(default|const|enum|value|examples?|x-(?!(?:tokenName|usePkce)$).*)$/i;

/** Whether the way to a value leads through a list of the ways to sign in. */
export const isInSignIn = keys => keys.slice(0, -2).some(key => SIGN_IN_LIST.test(key));

/** Whether a value says how to sign in, and is not what is entered there. */
function isAboutSignIn(keys) {
  // A file with such a list can hold it under its name once more.
  const list = keys.findLastIndex(key => SIGN_IN_LIST.test(key));
  if (list < 0) return false;
  const inside = keys.slice(list + 2);
  const last = inside.findLast(key => !/^\d+$/.test(key));
  if (last === undefined || keys.slice(0, list).some(isSecretName)) return false;
  // `scopes: { "rooms.read": "Read" }` and `scopes: ["rooms.read"]`.
  const isScope = inside.some(key => /^scopes?$/.test(key));
  const way = inside.filter(
    (key, at) => key !== last && !(inside[at - 1] === 'flows' && FLOWS.has(key))
  );
  if (inside.some(key => IS_ENTERED.test(key))) return false;
  return (isScope || ABOUT_SIGN_IN.test(last)) && !way.some(isSecretName);
}

/** Such a list with every key in it hidden. */
function maskAbout(list, open, named) {
  const entry = (name, value) => {
    if (!isObject(value)) return maskValue(value, isSecretName(name), named);
    const shown = maskValue(value, isSecretName(name), named);
    for (const key of open) {
      if (typeof value[key] === 'string') shown[key] = maskText(value[key]);
    }
    return shown;
  };
  if (Array.isArray(list)) return list.map(value => entry('', value));
  if (!isObject(list)) return maskValue(list, false, named);
  return Object.fromEntries(
    Object.entries(list).map(([name, value]) => [maskText(name), entry(name, value)])
  );
}

const isBlank = value => value === '' || value === null || typeof value === 'boolean';

/** After these words a sentence goes on. After any other, the key itself can stand. */
const GOES_ON = new Set(
  'a all also an and any are as ask at available be both by case case-sensitive created different each either expired field for found free from generated given granted has header here hidden how if in invalid issued it like limited linked listed long long-lived mandatory missing must needed never no not obtained of on one only optional or part passed personal private provided public query read refreshed renewed required rotated same scoped see sent short short-lived should shown stored that the their then there this tied to unique used valid visible what when where which with you your als auf bei das dem den der die ein eine einen erforderlich für geheim gültig hier im ist nicht nötig notwendig nur optional per siehe und unter von zu browser email e-mail http https postman saml sso'.split(
    ' '
  )
);
const KEY_NOUN =
  '(?:keys?|tokens?|secrets?|passwords?|passphrases?|kennwort|passwort|schlüssel|credentials?)(?![\\p{L}\\d])';
const IS =
  '(?:[ \\t]+(?:is|are|ist|lautet|like)(?![\\p{L}\\d])(?:[ \\t]+(?:always|currently|just|simply|immer)(?![\\p{L}\\d]))?[ \\t]*[:=(]?|[ \\t]*[:=(])[ \\t]*';
const WORD = '([^\\s.,;:!()"\'`„“]+)';
/** `The key is …`, `Password: …`, `Key (…)`. */
const SAYS_KEY = new RegExp(
  `(?<![\\p{L}\\d])(${KEY_NOUN}(?:[ \\t]+(?:${KEY_NOUN}|value))?${IS})${WORD}`,
  'giu'
);
/** `or take …`, `Default: …`: a key only in a text that speaks of one, and at the end of its part. */
const TAKES_WORD = new RegExp(
  `(?<![\\p{L}\\d])((?:(?:use|try|enter|take)(?![\\p{L}\\d])[ \\t]*[:=(]?[ \\t]*(?:(?:the|a|this|your)[ \\t]+)?(?:${KEY_NOUN}[ \\t]+)?|(?:default|value)${IS}))${WORD}(?=[ \\t]*(?:[.,;!)\\n]|$|(?:as|als|for)[ \\t]))`,
  'giu'
);
const OR_TAKES_WORD = new RegExp(
  `(?<![\\p{L}\\d])(or[ \\t]+(?:use|try|enter|take)[ \\t]+)${WORD}(?=[ \\t]*(?:[.,;!)\\n]|$))`,
  'giu'
);
/** `Use … to sign in`, `… as the key`. */
const SIGNS_IN_WITH = new RegExp(
  `(?<![\\p{L}\\d])((?:use|try|enter|take|send)[ \\t]+)${WORD}(?=[ \\t]+(?:to[ \\t]+(?:sign|log|authenticate)|as[ \\t]+(?:(?:the|a|your)[ \\t]+)?${KEY_NOUN}))`,
  'giu'
);
const SPEAKS_OF_KEY = new RegExp(`(?<![\\p{L}\\d])${KEY_NOUN}`, 'iu');
/** A word that is quoted, or has letters and digits in it. */
const ODD_WORD = /(["'`„“])([^"'`„“”\n]{1,200})(["'`“”])|(?<![\w/.:-])[\w+/=~!$%&*-]{5,}(?![\w/])/g;
/** Words with a digit that belong to the matter. */
const TERM =
  /^(oauth-?[\d.]+a?|base-?64(url)?|rfc-?\d+|sha-?\d+|http-?\d|md5|utf-?\d+|v\d[\d.]*|(rs|hs|es|ps)?(256|384|512)|s256|\d{4}-\d{2}(-\d{2})?|oauth)$/i;
const NAME_OF_HEADER = /^(?:x-[a-z-]{2,40}|authorization|api[-_]?key)[ \t]*:[ \t]*/i;
const HEADER_NAME = /^(x-[a-z-]{2,40}|authorization|bearer|basic|api[-_]?key)$/i;

/**
 * The description of a way to sign in, without what may be the key. In doubt
 * a word is hidden: how to sign in stands in the fields beside it.
 */
function maskProse(text, keys) {
  const shown = maskText(text);
  const isScope = keys.at(-2) === 'scopes';
  if (!isScope && !/^(description|displayName|tooltip)$/.test(keys.at(-1))) return shown;
  const isTerm = word =>
    TERM.test(word) ||
    HEADER_NAME.test(word) ||
    // `Authorization: Bearer <api-key>` has the header in front of the placeholder.
    isNoKey(word.replace(NAME_OF_HEADER, ''));
  const isPlain = word =>
    GOES_ON.has(word.toLowerCase()) || PLACEHOLDER_WORDS.has(word.toLowerCase()) || isTerm(word);
  const hideWord = (all, start, word) => (isPlain(word) ? all : start + HIDDEN);
  const clean = shown
    .replace(ODD_WORD, (all, open, quoted, close) => {
      if (quoted !== undefined) {
        return isTerm(quoted) || isPlaceholderText(quoted) ? all : `${open}${HIDDEN}${close}`;
      }
      return !/\d/.test(all) || isTerm(all) ? all : HIDDEN;
    })
    .replace(SAYS_KEY, hideWord)
    .replace(OR_TAKES_WORD, hideWord)
    .replace(SIGNS_IN_WITH, hideWord);
  return SPEAKS_OF_KEY.test(clean) ? clean.replace(TAKES_WORD, hideWord) : clean;
}

/** A list of the ways to sign in: how each works is shown, what is entered there is not. */
function maskSignIn(list) {
  const walk = (value, keys) => {
    if (Array.isArray(value))
      return value.map((child, index) => walk(child, [...keys, `${index}`]));
    if (isObject(value)) {
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [maskText(key), walk(child, [...keys, key])])
      );
    }
    if (!isAboutSignIn(keys)) return isBlank(value) ? value : HIDDEN;
    return typeof value === 'string' ? maskProse(value, keys) : value;
  };
  return walk(list, ['securitySchemes']);
}

/** A value under its name with every key in it hidden. */
export function maskNamed(name, value, hidden) {
  if (!hidden && SIGN_IN_LIST.test(name)) return maskSignIn(value);
  return !hidden && isHost(name, value) ? maskHost(value) : maskValue(value, hidden);
}

/** A single value with every key in it hidden, by the whole way to it. */
export function maskAt(keys, value, hidden) {
  const name = keys.findLast(key => !/^\d+$/.test(key)) ?? '';
  if (typeof value === 'string' && !hidden && isAboutSignIn(keys)) return maskProse(value, keys);
  // The mask of a name keeps numbers, such as a count. Here a number can be the key.
  const isEntered = isPreset(name) || (isInSignIn(keys) && !isAboutSignIn(keys));
  if (typeof value === 'number' && hidden && isEntered) return HIDDEN;
  return maskNamed(name, value, hidden);
}

/** An address without `https://` in front of it, as Swagger 2.0 has it, with a sign-in. */
const isHost = (name, value) =>
  name === 'host' && typeof value === 'string' && value.includes('@') && !value.includes('://');
const maskHost = value => maskText(`https://${value}`).slice(8);

/** A value with every key in it hidden, however deep it stands. `hidden`: all of it is one. */
export function maskValue(value, hidden = false, named = false, list = '') {
  if (typeof value === 'string') {
    if (value === '') return value;
    return hidden ? HIDDEN : maskText(value);
  }
  if (Array.isArray(value)) return value.map(child => maskValue(child, hidden, named));
  if (!isObject(value)) return value;
  const inNamed = namesSecret(value) ? value : named;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      const isKey = inNamed && isKeyPreset(inNamed, key, child);
      if (isKey && typeof child === 'number') return [key, HIDDEN];
      if (!hidden && isHost(key, child)) return [key, maskHost(child)];
      if (!hidden && !isKey && SIGN_IN_LIST.test(key)) return [key, maskSignIn(child)];
      const secret = isSecretName(key) || isKey;
      const owner = (FIELD_LISTS.has(list) && codeField(key, child)) || inNamed;
      const shown =
        !hidden && ABOUT_FIELDS[key]
          ? maskAbout(child, ABOUT_FIELDS[key], inNamed)
          : maskValue(child, hidden || secret, owner, key);
      return [maskText(key), shown];
    })
  );
}

/** Fields that hold the e-mail address of a person. */
const CONTACT_NAME =
  /^((\w+_)?e?_?mail(_?address)?|user_?(name|principal_?name)|upn|owner|author|creator|(created|modified|updated|granted)_?by)$/i;

/** `name@host.example`, and nothing else in the text. */
function isMailAddress(text) {
  const [name, host, ...rest] = text.trim().split('@', 3);
  const isWord = part => /^[^\s/:]+$/.test(part ?? '');
  return rest.length === 0 && isWord(name) && isWord(host) && host.slice(1, -1).includes('.');
}

/** Whether a value is the e-mail address of a person, by the name of its field. */
export const isContact = (name, value) =>
  typeof value === 'string' && CONTACT_NAME.test(name) && isMailAddress(value);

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
 * password, every part of the query whose name does not say that it is
 * harmless, and `KEY` in place of a part of the path that looks like a key.
 */
export function addressWithoutKey(address) {
  const [start, query] = address.split(/\?(.*)/s);
  const kept = (query ?? '')
    .split('&')
    .filter(part => HARMLESS_IN_QUERY.test(part.split('=')[0]))
    .join('&');
  return withoutKeysInPaths(start.replace(SIGN_IN_OF_ADDRESS, '$1'), 'KEY') + (kept && `?${kept}`);
}

/** Fields of an OpenAPI document that hold the address of a server. */
const ADDRESS_FIELDS = new Set(['authorizationUrl', 'tokenUrl', 'refreshUrl', 'openIdConnectUrl']);

/**
 * An API description without keys: in its addresses, as the preset value of a
 * parameter that is a key, and inside its texts.
 *
 * @param {object} source - Not changed.
 * @returns {{document: object, addresses: boolean, values: boolean, examples: boolean}} Where
 *   a key was, or can have been.
 */
export function withoutKeys(source) {
  const found = { addresses: false, values: false, examples: false };
  const address = text => {
    const clean = addressWithoutKey(text);
    if (clean !== text) found.addresses = true;
    return clean;
  };
  /** The ways to sign in: fields the standard does not know go, a key in a description too. */
  const signIn = (value, keys = ['securitySchemes']) => {
    if (typeof value === 'string') {
      if (ADDRESS_FIELDS.has(keys.at(-1))) return address(value);
      const clean = maskProse(value, keys);
      if (clean !== value) found.values = true;
      return clean;
    }
    if (Array.isArray(value)) return value.map((child, at) => signIn(child, [...keys, `${at}`]));
    if (!isObject(value)) return value;
    const entries = Object.entries(value).filter(([name, child]) => {
      const isLeaf = child === null || typeof child !== 'object';
      if (keys.length < 2 || (!IS_ENTERED.test(name) && (!isLeaf || isBlank(child)))) return true;
      if (isAboutSignIn([...keys, name])) return true;
      if (!isBlank(child)) found.values = true;
      return false;
    });
    return Object.fromEntries(
      entries.map(([name, child]) => [name, signIn(child, [...keys, name])])
    );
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
    if (SIGN_IN_LIST.test(key) && about.owner !== 'properties') return signIn(value);
    const secret =
      typeof value.name === 'string' && isSecretParameter(value.name) ? value : about.secret;
    const entries = [];
    for (const [name, child] of Object.entries(value)) {
      const example = about.example || EXAMPLE_FIELDS.has(name);
      const isKey = secret && isKeyPreset(secret, name, child);
      if (isKey && EXAMPLE_FIELDS.has(name)) {
        found.examples = true;
        continue;
      }
      if (isKey && child !== '' && child !== null) {
        found.values = true;
        continue;
      }
      const isNamed = FIELD_LISTS.has(key) && isSecretName(name);
      const code = FIELD_LISTS.has(key) && codeField(name, child);
      const isPath = key === 'paths' && name.includes('?');
      entries.push([
        isPath ? address(name) : name,
        visit(child, name, {
          owner: key || about.owner,
          secret: code || secret || (isNamed && { ...(isObject(child) && child), name }),
          example
        })
      ]);
    }
    return Object.fromEntries(entries);
  };
  return {
    document: visit(source, '', { owner: '', secret: undefined, example: false }),
    ...found
  };
}
