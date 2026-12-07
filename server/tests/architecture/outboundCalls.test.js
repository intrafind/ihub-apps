// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No outbound connection in the tools (`server/tools/`) and the run service
 * (`server/services/run/`) skips the SSL whitelist: a bare `fetch(`, an
 * `http.request(` / `https.request(` / `http.get(` / `https.get(` without an
 * agent of `createAgent()` or the options of `getTlsBypassOptions()`, or a
 * `new WebSocket(` without `getWebSocketTlsOptions(url)` merged into its
 * options fails this guard. Such a call ignores
 * `ssl.ignoreInvalidCertificates` and `ssl.domainWhitelist` (and the proxy
 * configuration), so a self-hosted endpoint with a private CA fails with
 * "unable to verify the first certificate" (CLAUDE.md, "Outbound Connections
 * and the SSL Whitelist").
 *
 * The way to make one: `httpFetch()` / `createAgent()` of
 * `server/utils/httpConfig.js` for HTTP(S), `getWebSocketTlsOptions(url)`
 * merged into the `ws` options for a WebSocket, `getTlsBypassOptions(url)` for
 * anything else. Those helpers are what `httpConfig.fetch-ssl-whitelist.test.js`
 * and `httpConfig.websocket-tls.test.js` test with a whitelisted and a
 * non-whitelisted host; this guard keeps the tools and the run service on them.
 * There is no allow-list.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SERVER_ROOT, codeOf, compareWithAllowList, scan } from './sourceScan.js';

/** The directories this guard scans, relative to the server directory. */
export const GUARDED_DIRS = Object.freeze(['tools', 'services/run']);

/**
 * The index just past the string literal that opens at `start` (a quote or a
 * backtick), or the end of the code when it does not close.
 *
 * @param {string} code
 * @param {number} start
 * @returns {number}
 */
function pastString(code, start) {
  const quote = code[start];
  for (let i = start + 1; i < code.length; i++) {
    if (code[i] === '\\') i++;
    else if (code[i] === quote) return i + 1;
  }
  return code.length;
}

/**
 * The text between the parentheses of the call whose `(` is at `open`, or the
 * rest of the code when they do not close.
 *
 * @param {string} code
 * @param {number} open
 * @returns {string}
 */
function argumentsAt(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const char = code[i];
    if (char === "'" || char === '"' || char === '`') i = pastString(code, i) - 1;
    else if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return code.slice(open + 1, i);
  }
  return code.slice(open + 1);
}

/**
 * The text split at its top-level commas (not those inside brackets or
 * strings), each part trimmed; empty parts left out.
 *
 * @param {string} text
 * @returns {string[]}
 */
function topLevelParts(text) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "'" || char === '"' || char === '`') i = pastString(text, i) - 1;
    else if ('([{'.includes(char)) depth++;
    else if (')]}'.includes(char)) depth--;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts.map(part => part.trim()).filter(Boolean);
}

/**
 * The names the code declares as the result of a helper call:
 * `const agent = createAgent(url)`.
 *
 * @param {string} code
 * @param {string[]} helpers - function names
 * @returns {Set<string>}
 */
function helperBoundNames(code, helpers) {
  const declaration = new RegExp(
    `\\b(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*(?:await\\s+)?(?:${helpers.join('|')})\\s*\\(`,
    'g'
  );
  return new Set([...code.matchAll(declaration)].map(match => match[1]));
}

/**
 * Whether the expression is, as a whole, a call of a helper
 * (`createAgent(url)`, `await getTlsBypassOptions(url)`), not one that only
 * contains it.
 *
 * @param {string} expression
 * @param {RegExp} helperCall - anchored at the start; matches up to and including the `(`
 * @returns {boolean}
 */
function isHelperCall(expression, helperCall) {
  const match = helperCall.exec(expression);
  if (!match) return false;
  const open = match[0].length - 1;
  return open + argumentsAt(expression, open).length + 2 === expression.length;
}

/**
 * Whether an argument is a function (`function`, `async`, an arrow): a helper
 * called in its body does not reach the options of the call.
 *
 * @param {string} arg
 * @returns {boolean}
 */
function isFunction(arg) {
  return /^(?:async\b|function\b)/.test(arg) || /^(?:[\w$]+|\([^()]*\))\s*=>/.test(arg);
}

/**
 * Whether an argument of the call is options that carry a helper: the
 * argument itself a helper call or a name bound to one, or an options object
 * whose `agent` (`agent`, `agent: <x>`) or a top-level spread (`...<x>`) is
 * such a call or name. A helper anywhere else (a callback body, a nested
 * function, another property) does not count.
 *
 * @param {string} arg
 * @param {RegExp} helperCall
 * @param {Set<string>} bound
 * @returns {boolean}
 */
function carriesHelper(arg, helperCall, bound) {
  if (isFunction(arg)) return false;
  const helperValue = value => bound.has(value) || isHelperCall(value, helperCall);
  if (helperValue(arg)) return true;
  if (!arg.startsWith('{') || !arg.endsWith('}')) return false;
  return topLevelParts(arg.slice(1, -1)).some(property => {
    if (property === 'agent') return bound.has('agent');
    const value = /^(?:agent\s*:|\.\.\.)\s*([\s\S]+)$/.exec(property)?.[1];
    return value !== undefined && helperValue(value.trim());
  });
}

/**
 * Whether the code makes a call of `pattern` whose arguments do not carry one
 * of the helpers that apply the SSL whitelist, inline or through a name the
 * file binds to a helper call.
 *
 * @param {string} code
 * @param {RegExp} pattern - global; matches up to and including the `(`
 * @param {string[]|null} helpers - the function names that make the call honour the whitelist
 * @returns {boolean}
 */
function bareCall(code, pattern, helpers) {
  const helperCall = helpers && new RegExp(`^(?:await\\s+)?(?:${helpers.join('|')})\\s*\\(`);
  const bound = helpers ? helperBoundNames(code, helpers) : new Set();
  for (const match of code.matchAll(pattern)) {
    const args = topLevelParts(argumentsAt(code, match.index + match[0].length - 1));
    if (!helpers || !args.some(arg => carriesHelper(arg, helperCall, bound))) return true;
  }
  return false;
}

/** The rules of this guard. */
export const RULES = Object.freeze({
  // `fetch(` itself, and the same global reached through `globalThis.`,
  // `global.` or `window.`; not `httpFetch(`, `safeFetch(` or another object's
  // method `.fetch(`.
  fetch: code =>
    bareCall(code, /(?<![\w$.])fetch\s*\(/g, null) ||
    bareCall(code, /(?<![\w$.])(?:globalThis|global|window)\s*\.\s*fetch\s*\(/g, null),
  // Allowed with an agent of `createAgent()` or the options of `getTlsBypassOptions()`.
  'http.request': code =>
    bareCall(code, /(?<![\w$])https?\s*\.\s*(?:request|get)\s*\(/g, [
      'createAgent',
      'getTlsBypassOptions'
    ]),
  // Allowed with `getWebSocketTlsOptions(url)` (or `getTlsBypassOptions`) merged into its options.
  'new WebSocket': code =>
    bareCall(code, /\bnew\s+WebSocket\s*\(/g, ['getWebSocketTlsOptions', 'getTlsBypassOptions'])
});

test('no bare fetch(, http(s).request(, http(s).get( or new WebSocket( in the tools and the run service', async () => {
  const found = await scan(SERVER_ROOT, RULES, { under: GUARDED_DIRS });
  assert.deepEqual(
    compareWithAllowList(found, []).unlisted,
    [],
    'an outbound connection that skips ssl.domainWhitelist: use httpFetch() / createAgent() (server/utils/httpConfig.js), getWebSocketTlsOptions(url) or getTlsBypassOptions(url)'
  );
});

test('the guard scans files that exist', async () => {
  const { sourceFiles } = await import('./sourceScan.js');
  const files = await sourceFiles(SERVER_ROOT, { under: GUARDED_DIRS });
  assert.ok(
    files.some(rel => rel.startsWith('tools/')),
    'files under tools/'
  );
  assert.ok(files.includes('services/run/RunService.js'), 'files under services/run/');
});

test('the check sees each bare call, and not the helpers, a method or a comment', () => {
  const breaks = (rule, source) => RULES[rule](codeOf(source));
  assert.equal(breaks('fetch', 'const res = await fetch(url);'), true);
  assert.equal(breaks('fetch', 'return fetch(`${base}/x`, { method: "POST" });'), true);
  assert.equal(breaks('fetch', 'const res = await httpFetch(url, options);'), false);
  assert.equal(breaks('fetch', 'const res = await safeFetch(url);'), false);
  assert.equal(breaks('fetch', 'const res = await globalThis.fetch(url);'), true);
  assert.equal(breaks('fetch', 'const res = await global.fetch(url);'), true);
  assert.equal(breaks('fetch', 'return window . fetch(url);'), true);
  assert.equal(breaks('fetch', 'await cache.fetch(key);'), false);
  assert.equal(breaks('fetch', 'await myglobal.fetch(key);'), false);
  assert.equal(breaks('fetch', '// fetch(url) skips the whitelist'), false);
  assert.equal(breaks('fetch', "const u = 'https://x'; fetch(u);"), true);
  assert.equal(breaks('fetch', 'const s = " //"; fetch(u);'), true);
  assert.equal(breaks('http.request', 'const req = https.request(options, onResponse);'), true);
  assert.equal(breaks('http.request', 'http.get(url, cb);'), true);
  assert.equal(breaks('http.request', 'const agent = createAgent(url);'), false);
  assert.equal(
    breaks('http.request', 'https.request({ ...options, agent: createAgent(url) }, cb);'),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      'const agent = createAgent(url);\nhttps.request({ ...options, agent }, cb);'
    ),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      'const a = createAgent(url);\nhttps.request({ ...options, agent: a }, cb);'
    ),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      'const agent = makeAgent(url);\nhttps.request({ ...options, agent }, cb);'
    ),
    true
  );
  assert.equal(
    breaks(
      'http.request',
      'const a = createAgent(url);\nhttps.request({ ...options, other: a }, cb);'
    ),
    true
  );
  assert.equal(
    breaks('http.request', 'https.request(url, res => { const agent = createAgent(url); });'),
    true
  );
  assert.equal(
    breaks('http.request', 'https.request(url, function (res) { createAgent(url); });'),
    true
  );
  assert.equal(
    breaks('http.request', 'https.request({ headers: { x: createAgent(url) } }, cb);'),
    true
  );
  assert.equal(
    breaks('http.request', 'https.request(url, { ...getTlsBypassOptions(url) }, cb);'),
    false
  );
  assert.equal(breaks('http.request', 'https.get(url, getTlsBypassOptions(url), cb);'), false);
  assert.equal(breaks('new WebSocket', 'const ws = new WebSocket(url);'), true);
  assert.equal(
    breaks('new WebSocket', 'const tls = getWebSocketTlsOptions(url);\nnew WebSocket(url, tls);'),
    false
  );
  assert.equal(
    breaks(
      'new WebSocket',
      'const tls = getWebSocketTlsOptions(url);\nnew WebSocket(url, { ...tls });'
    ),
    false
  );
  assert.equal(breaks('new WebSocket', 'new WebSocket(url, { headers: h(x) });'), true);
  assert.equal(
    breaks('new WebSocket', 'const ws = new WebSocket(url, { ...getWebSocketTlsOptions(url) });'),
    false
  );
  assert.equal(
    breaks('new WebSocket', 'new WebSocket(url, opts, () => getTlsBypassOptions(u));'),
    true
  );
  assert.equal(breaks('new WebSocket', 'import WebSocket from "ws";'), false);
});

test('a bare call in a scratch file under the guarded directories fails the guard (negative fixture)', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-arch-outbound-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (rel, source) => {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), source);
  };
  // A whitelisted host and one that is not: neither may be reached past the helpers.
  await write('tools/scratchSearch.js', "await fetch('https://search.example.com/api');\n");
  await write(
    'services/run/scratchProbe.js',
    "https.request({ host: 'untrusted.example.net' });\nnew WebSocket('wss://whitelisted.example.com');\n"
  );
  await write(
    'services/run/scratchSocket.js',
    "new WebSocket('wss://whitelisted.example.com', { ...getWebSocketTlsOptions('wss://whitelisted.example.com') });\n"
  );
  await write('tools/helperOnly.js', "await httpFetch('https://search.example.com/api');\n");
  await write(
    'tools/scratchGlobal.js',
    "await globalThis.fetch('https://untrusted.example.net/api');\n"
  );
  // Outside the guarded directories the guard does not look.
  await write('services/elsewhere/ok.js', "await fetch('https://example.com');\n");
  const found = await scan(root, RULES, { under: GUARDED_DIRS });
  assert.deepEqual(compareWithAllowList(found, []).unlisted, [
    'services/run/scratchProbe.js: http.request',
    'services/run/scratchProbe.js: new WebSocket',
    'tools/scratchGlobal.js: fetch',
    'tools/scratchSearch.js: fetch'
  ]);
});
