// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds log calls that write a user identity themselves instead of through
 * `userLogFields()` (`server/telemetry/identity.js`).
 *
 * The logger names the request's user as `telemetry.spans.userIdMode` allows
 * (`user.hash` by default). A field the caller passes is written as it is
 * ("caller fields win"), so a call such as
 * `logger.info('Login', { userId: user.id })` would put the login on the line
 * in clear text whatever the mode. This scanner reports such calls; the guard
 * test `log-user-fields-guard.test.js` runs it over `server/**\/*.js`.
 *
 * What counts as a log call: `<receiver>.<level>(` where the receiver ends in
 * `logger`, `Logger` or `log` (`logger`, `this.logger`, `appLogger`, `log`,
 * `this.log`) and the level is a winston npm level.
 *
 * What is reported inside a call (strings and comments skipped, template
 * interpolations read):
 *
 * - `key`: an object property whose name is an identity (`userId`, `email`,
 *   `username`, … or a name ending in `UserId`, `Username`, `Email`), written
 *   `key: value`, `'key': value` or as the shorthand `{ key }`;
 * - `value`: an expression that reads an identity (`req.user.id`,
 *   `user.email`, `claims.sub`, a bare `userId` / `username`), in a property
 *   value, an argument, or interpolated into the message text.
 *
 * Arguments of `userLogFields(...)`, `actorLogFields(...)` and
 * `systemActorFields(...)` are not reported: that is the way to log a user or
 * an actor. A line, or the line before it, that carries
 * `log-identity-ignore: <reason>` is not reported either, for the rare value
 * whose name looks like an identity but is not one (a mail subject, a GitHub
 * organisation).
 *
 * @module tests/helpers/logIdentityScanner
 */

/** Winston npm levels. */
const LEVELS = 'error|warn|info|http|verbose|debug|silly';

/** The start of a log call, up to and including its opening parenthesis. */
const LOG_CALL = new RegExp(
  `(?<![\\w$])((?:[\\w$]+\\.)*(?:[\\w$]*[lL]ogger|log))\\s*\\.\\s*(?:${LEVELS})\\s*\\(`,
  'g'
);

/** Property names that name a person. */
const IDENTITY_KEYS = new Set([
  'user',
  'userId',
  'username',
  'userName',
  'email',
  'mail',
  'upn',
  'login',
  'sub',
  'subject',
  'preferredUsername',
  'preferred_username',
  'ownerId',
  'actor',
  'actorId',
  'account',
  'principal',
  'personId',
  'displayName'
]);

/**
 * Property names built on an identity: `targetUserId`, `adminUsername`,
 * `userEmail`, and who did something: `createdBy`, `deletedBy`, …
 */
const IDENTITY_KEY_SUFFIX =
  /(?:UserId|Username|UserName|Email|^(?:created|updated|deleted|requested|changed|modified|revoked|granted|approved|rotated|saved|decided|published|installed|transferred|reported|uploaded|shared|promoted)By)$/;

/** The last segment of an expression that reads an identity (`x.userId`, `claims.sub`). */
const IDENTITY_LEAVES = new Set([
  'userId',
  'username',
  'userName',
  'email',
  'mail',
  'upn',
  'preferred_username',
  'preferredUsername',
  'sub'
]);

/** The marker that exempts one line (or the line after it). */
export const IGNORE_MARKER = 'log-identity-ignore';

/**
 * The functions whose arguments are the sanctioned way to log a user or an
 * actor (`telemetry/identity.js`).
 */
const HELPERS = new Set(['userLogFields', 'actorLogFields', 'systemActorFields']);

/**
 * Whether a property name names a person.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isIdentityKey(name) {
  // `hasEmail`, `isUserName`: a flag about an identity, not the identity
  if (/^(?:has|is)[A-Z]/.test(name)) return false;
  return IDENTITY_KEYS.has(name) || IDENTITY_KEY_SUFFIX.test(name);
}

/**
 * Whether a member chain such as `req.user.id` reads an identity.
 *
 * @param {string[]} segments - The chain split at `.` / `?.`
 * @returns {boolean}
 */
function isIdentityChain(segments) {
  const leaf = segments.at(-1);
  if (IDENTITY_LEAVES.has(leaf) || IDENTITY_KEY_SUFFIX.test(leaf)) return true;
  if (segments.length === 1) return leaf === 'user' || leaf === 'subject';
  const parent = segments.at(-2);
  // `user.id`, `req.user.name`, `targetUser.name`, `actor.id`, `owner.id`
  return (
    (leaf === 'id' || leaf === 'name') && /(?:^|[a-z])(?:[uU]ser|[aA]ctor|[oO]wner)$/.test(parent)
  );
}

/**
 * The index just past the closing parenthesis of a call whose `(` is at
 * `open`, skipping strings, template literals and comments.
 *
 * @param {string} source
 * @param {number} open - Index of the opening parenthesis
 * @returns {number} Index after the matching `)`, or `source.length`
 */
function callEnd(source, open) {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') {
      i = source.indexOf('\n', i);
      if (i === -1) return source.length;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? source.length : close + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipQuoted(source, i);
      continue;
    }
    if (c === '`') {
      i = skipTemplate(source, i);
      continue;
    }
    if (c === '/' && startsRegex(source, i)) {
      i = skipRegex(source, i);
      continue;
    }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return source.length;
}

/** Index after a '…' or "…" string starting at `start`. */
function skipQuoted(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length && source[i] !== quote && source[i] !== '\n') {
    i += source[i] === '\\' ? 2 : 1;
  }
  return i + 1;
}

/** Words after which a `/` starts a regular expression, not a division. */
const REGEX_AFTER_WORD =
  /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new)$/;

/**
 * Whether the `/` at `index` starts a regular expression literal: it does
 * after an operator, an opening bracket, a separator or a keyword, and not
 * after a value (an identifier, a number, a closing bracket).
 *
 * @param {string} source
 * @param {number} index - Index of a `/` that starts no comment
 * @returns {boolean}
 */
function startsRegex(source, index) {
  let k = index - 1;
  while (k >= 0 && /\s/.test(source[k])) k--;
  if (k < 0) return true;
  if ('(,=:[!&|?{};+-*%<>~^'.includes(source[k])) return true;
  return REGEX_AFTER_WORD.test(source.slice(Math.max(0, k - 10), k + 1));
}

/**
 * Index after a regular expression literal (flags included) starting at
 * `start`. A `/` that finds no closing `/` on its line was a division after
 * all; the index after it is returned.
 */
function skipRegex(source, start) {
  let i = start + 1;
  let inClass = false;
  while (i < source.length && source[i] !== '\n') {
    const c = source[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      i++;
      while (i < source.length && /[a-z]/.test(source[i])) i++;
      return i;
    }
    i++;
  }
  return start + 1;
}

/** Index after a template literal starting at `start`, `${…}` included. */
function skipTemplate(source, start) {
  let i = start + 1;
  while (i < source.length && source[i] !== '`') {
    if (source[i] === '\\') {
      i += 2;
    } else if (source[i] === '$' && source[i + 1] === '{') {
      i = callEnd(source, i + 1);
    } else {
      i++;
    }
  }
  return i + 1;
}

/**
 * Splits code into the tokens the property check needs: identifiers (with
 * member chains joined), punctuation and string literals. Template literals
 * yield their interpolated code as tokens, wrapped in `${` / `}` markers.
 *
 * @param {string} code
 * @param {number} offset - Index of `code` within the whole file
 * @returns {Array<{type: string, value: string, index: number}>}
 */
function tokenize(code, offset) {
  const tokens = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i);
      i = nl === -1 ? code.length : nl;
    } else if (c === '/' && code[i + 1] === '*') {
      const close = code.indexOf('*/', i + 2);
      i = close === -1 ? code.length : close + 2;
    } else if (c === '"' || c === "'") {
      const end = skipQuoted(code, i);
      tokens.push({ type: 'string', value: code.slice(i + 1, end - 1), index: offset + i });
      i = end;
    } else if (c === '`') {
      i = tokenizeTemplate(code, i, offset, tokens);
    } else if (c === '/' && startsRegex(code, i)) {
      i = skipRegex(code, i);
    } else if (/[\w$]/.test(c)) {
      // An identifier and the member chain that follows it: a.b?.c
      const match = /^[\w$]+(?:\s*\??\.\s*[\w$]+)*/.exec(code.slice(i));
      tokens.push({ type: 'chain', value: match[0].replace(/\s+/g, ''), index: offset + i });
      i += match[0].length;
    } else if (code.startsWith('...', i)) {
      tokens.push({ type: 'punct', value: '...', index: offset + i });
      i += 3;
    } else {
      tokens.push({ type: 'punct', value: c, index: offset + i });
      i++;
    }
  }
  return tokens;
}

/** Pushes the tokens of a template literal's interpolations; returns the index after it. */
function tokenizeTemplate(code, start, offset, tokens) {
  let i = start + 1;
  tokens.push({ type: 'punct', value: '`', index: offset + start });
  while (i < code.length && code[i] !== '`') {
    if (code[i] === '\\') {
      i += 2;
    } else if (code[i] === '$' && code[i + 1] === '{') {
      const end = callEnd(code, i + 1);
      tokens.push({ type: 'punct', value: '${', index: offset + i });
      tokens.push(...tokenize(code.slice(i + 2, end - 1), offset + i + 2));
      tokens.push({ type: 'punct', value: '}$', index: offset + end - 1 });
      i = end;
    } else {
      i++;
    }
  }
  tokens.push({ type: 'punct', value: '`', index: offset + i });
  return i + 1;
}

/**
 * The identities one log call writes outside `userLogFields()`.
 *
 * @param {string} callText - The call's argument list, parentheses included
 * @param {number} offset - Index of `callText` within the file
 * @returns {Array<{index: number, kind: 'key'|'value', name: string}>}
 */
function identitiesInCall(callText, offset) {
  const tokens = tokenize(callText, offset);
  const found = [];
  /** Bracket stack; `helper` marks the parenthesis of a call of one of HELPERS. */
  const stack = [];
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    const prev = tokens[t - 1];
    const next = tokens[t + 1];
    if (token.type === 'punct') {
      if (token.value === '(' || token.value === '{' || token.value === '[') {
        const helper =
          token.value === '(' &&
          prev?.type === 'chain' &&
          HELPERS.has(prev.value.split(/\??\./).at(-1));
        stack.push(helper ? 'helper' : token.value);
      } else if (token.value === ')' || token.value === '}' || token.value === ']') {
        stack.pop();
      }
      continue;
    }
    if (stack.includes('helper')) continue;

    const inObject = stack.at(-1) === '{';
    const startsEntry = prev?.type === 'punct' && (prev.value === '{' || prev.value === ',');
    const name = token.value;

    // A property key: `key: value`, `'key': value` or the shorthand `{ key }`.
    if (inObject && startsEntry) {
      const isKey = next?.type === 'punct' && next.value === ':';
      const isShorthand =
        token.type === 'chain' &&
        !name.includes('.') &&
        next?.type === 'punct' &&
        (next.value === ',' || next.value === '}');
      if ((isKey || isShorthand) && isIdentityKey(name)) {
        found.push({ index: token.index, kind: 'key', name });
        continue;
      }
      if (isKey) continue;
    }

    // An expression that reads an identity. A boolean test of it (`!!user.email`),
    // a `typeof` or the property names of an object (`Object.keys(user)`) name nobody.
    if (token.type === 'chain') {
      const negated = (prev?.type === 'punct' && prev.value === '!') || prev?.value === 'typeof';
      const keysOf = prev?.value === '(' && tokens[t - 2]?.value === 'Object.keys';
      const segments = name.split(/\??\./);
      if (negated || keysOf) continue;
      if (isIdentityChain(segments)) found.push({ index: token.index, kind: 'value', name });
    }
  }
  return found;
}

/**
 * The source with comments and string literals blanked out (same length, line
 * breaks kept), so a search for log calls finds code only.
 *
 * @param {string} source
 * @returns {string}
 */
function maskNonCode(source) {
  const out = source.split('');
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    let end = i + 1;
    if (c === '/' && source[i + 1] === '/') {
      end = source.indexOf('\n', i);
      if (end === -1) end = source.length;
    } else if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      end = close === -1 ? source.length : close + 2;
    } else if (c === '"' || c === "'") {
      end = skipQuoted(source, i);
    } else if (c === '`') {
      end = skipTemplate(source, i);
    } else if (c === '/' && startsRegex(source, i)) {
      end = skipRegex(source, i);
    } else {
      i = end;
      continue;
    }
    blank(i, end);
    i = end;
  }
  return out.join('');
}

/** 1-based line number of a character offset. */
function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * The log calls of one source file that write a user identity themselves.
 *
 * @param {string} source - The file's content
 * @returns {Array<{line: number, kind: 'key'|'value', name: string}>} One entry
 *   per identity, sorted by line
 */
export function findRawIdentityLogFields(source) {
  const lines = source.split('\n');
  const found = [];
  // Log calls are looked for in code only: an example in a comment or a string is none.
  for (const match of maskNonCode(source).matchAll(LOG_CALL)) {
    const open = match.index + match[0].length - 1;
    const end = callEnd(source, open);
    for (const hit of identitiesInCall(source.slice(open, end), open)) {
      const line = lineOf(source, hit.index);
      const exempt = [lines[line - 1], lines[line - 2]].some(text => text?.includes(IGNORE_MARKER));
      if (!exempt) found.push({ line, kind: hit.kind, name: hit.name });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}
