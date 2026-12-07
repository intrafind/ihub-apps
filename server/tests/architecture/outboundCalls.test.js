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
 *
 * The guard reads each file's syntax tree (acorn): a call's arguments are its
 * argument nodes, and a name counts as a helper's result only where it is
 * bound to one in the call's scope and never assigned anything else.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as acorn from 'acorn';
import { SERVER_ROOT, acornOptions, codeOf, compareWithAllowList, scan } from './sourceScan.js';

/** The directories this guard scans, relative to the server directory. */
export const GUARDED_DIRS = Object.freeze(['tools', 'services/run']);

/** The parts of a node that are not child nodes. */
const NOT_CHILDREN = new Set(['type', 'start', 'end', 'loc', 'range']);

/**
 * The child nodes of an AST node, in source order. A generic walk: no
 * dependency beyond acorn, and nothing of the tree is skipped.
 *
 * @param {Object} node
 * @returns {Object[]}
 */
function childrenOf(node) {
  const children = [];
  for (const [key, value] of Object.entries(node)) {
    if (NOT_CHILDREN.has(key) || !value || typeof value !== 'object') continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child.type === 'string') children.push(child);
    }
  }
  return children;
}

/**
 * The names a binding pattern declares or assigns: `a`, `{ a, b: c }`,
 * `[a, ...b]`, `a = 1`. A member target (`o.a = …`) names none.
 *
 * @param {Object|null} pattern
 * @returns {string[]}
 */
function patternNames(pattern) {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'ObjectPattern':
      return pattern.properties.flatMap(p =>
        patternNames(p.type === 'RestElement' ? p.argument : p.value)
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap(patternNames);
    case 'RestElement':
      return patternNames(pattern.argument);
    case 'AssignmentPattern':
      return patternNames(pattern.left);
    default:
      return [];
  }
}

/** A scope: its bindings (name → `{ helper }`) and whether it is a function's (or the file's). */
class Scope {
  constructor(parent, isFunction) {
    this.parent = parent;
    this.isFunction = isFunction;
    this.bindings = new Map();
  }

  /** Declare a name here; a second declaration of it keeps `helper` only if both are. */
  declare(name, helper = false) {
    const known = this.bindings.get(name);
    if (known) known.helper &&= helper;
    else this.bindings.set(name, { helper });
  }

  /** The binding a name refers to here, or undefined for a global. */
  resolve(name) {
    for (let scope = this; scope; scope = scope.parent) {
      const binding = scope.bindings.get(name);
      if (binding) return binding;
    }
    return undefined;
  }

  /** The nearest function (or file) scope: where a `var` goes. */
  get functionScope() {
    let scope = this;
    while (!scope.isFunction) scope = scope.parent;
    return scope;
  }
}

/** The nodes that open a block scope. */
const BLOCK_SCOPES = new Set([
  'BlockStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'CatchClause',
  'SwitchStatement',
  'StaticBlock'
]);

/** Whether a node is a function (declaration, expression or arrow). */
const isFunctionNode = node =>
  node.type === 'FunctionDeclaration' ||
  node.type === 'FunctionExpression' ||
  node.type === 'ArrowFunctionExpression';

/**
 * Whether a node is, as a whole, a call of one of the helpers
 * (`createAgent(url)`, `await getTlsBypassOptions(url)`).
 *
 * @param {Object|null} node
 * @param {string[]} helpers
 * @returns {boolean}
 */
function isHelperCall(node, helpers) {
  const call = node?.type === 'AwaitExpression' ? node.argument : node;
  return (
    call?.type === 'CallExpression' &&
    call.callee.type === 'Identifier' &&
    helpers.includes(call.callee.name)
  );
}

/**
 * The calls in a file, each with the scope it is made in. The scopes hold the
 * file's bindings, with the names bound to a helper call (`const agent =
 * createAgent(url)`) marked. A name assigned anywhere else (`agent = other`,
 * `agent++`, a destructuring assignment, a `for (agent of …)` target) loses
 * its mark, so only a name that holds the helper's result for its whole life
 * counts; a declaration in one function never marks a name in another.
 *
 * @param {Object} ast - acorn Program
 * @param {string[]} helpers
 * @returns {Array<{node: Object, scope: Scope}>} the CallExpression and NewExpression nodes
 */
function callsWithScopes(ast, helpers) {
  const calls = [];
  const assigned = [];
  const visit = (node, scope) => {
    let inner = scope;
    if (node.type === 'Program') {
      inner = new Scope(null, true);
    } else if (isFunctionNode(node)) {
      if (node.type === 'FunctionDeclaration' && node.id) scope.declare(node.id.name);
      inner = new Scope(scope, true);
      if (node.type === 'FunctionExpression' && node.id) inner.declare(node.id.name);
      for (const param of node.params) for (const name of patternNames(param)) inner.declare(name);
    } else if (BLOCK_SCOPES.has(node.type)) {
      inner = new Scope(scope, false);
      for (const name of node.type === 'CatchClause' ? patternNames(node.param) : []) {
        inner.declare(name);
      }
    }
    switch (node.type) {
      case 'VariableDeclaration': {
        const target = node.kind === 'var' ? scope.functionScope : scope;
        for (const declarator of node.declarations) {
          const helper =
            declarator.id.type === 'Identifier' && isHelperCall(declarator.init, helpers);
          for (const name of patternNames(declarator.id)) target.declare(name, helper);
        }
        break;
      }
      case 'ClassDeclaration':
        if (node.id) scope.declare(node.id.name);
        break;
      case 'ImportSpecifier':
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
        scope.functionScope.declare(node.local.name);
        break;
      case 'AssignmentExpression':
        for (const name of patternNames(node.left)) assigned.push({ name, scope });
        break;
      case 'UpdateExpression':
        for (const name of patternNames(node.argument)) assigned.push({ name, scope });
        break;
      case 'ForInStatement':
      case 'ForOfStatement':
        if (node.left.type !== 'VariableDeclaration') {
          for (const name of patternNames(node.left)) assigned.push({ name, scope: inner });
        }
        break;
      case 'CallExpression':
      case 'NewExpression':
        calls.push({ node, scope });
        break;
      default:
    }
    for (const child of childrenOf(node)) visit(child, inner);
  };
  visit(ast, null);
  // Declarations are hoisted: an assignment is resolved once every scope is complete.
  for (const { name, scope } of assigned) {
    const binding = scope.resolve(name);
    if (binding) binding.helper = false;
  }
  return calls;
}

/**
 * Whether an argument of a call carries one of the helpers: the argument
 * itself a helper call or a name bound to one, or an options object whose
 * `agent` (`agent`, `'agent': …`, `"agent": …`) or a top-level spread
 * (`...<x>`) is such a call or name. A helper anywhere else (a callback body,
 * a nested function, another property, a computed key) does not count.
 *
 * @param {Object} arg
 * @param {Scope} scope - where the call is made
 * @param {string[]} helpers
 * @returns {boolean}
 */
function carriesHelper(arg, scope, helpers) {
  const helperValue = node =>
    isHelperCall(node, helpers) ||
    (node.type === 'Identifier' && scope.resolve(node.name)?.helper === true);
  if (helperValue(arg)) return true;
  if (arg.type !== 'ObjectExpression') return false;
  return arg.properties.some(property => {
    if (property.type === 'SpreadElement') return helperValue(property.argument);
    if (property.computed || property.kind !== 'init') return false;
    return (property.key.name ?? property.key.value) === 'agent' && helperValue(property.value);
  });
}

/** The tree of the last code a rule asked for: the rules of one file share it. */
let parsed = { code: null, sourceType: null, ast: null };

/**
 * The tree of the code. Code acorn cannot parse throws, so the file fails the
 * guard with its path ({@link scan}) instead of passing unread.
 *
 * @param {string} code
 * @param {'module'|'script'} sourceType
 * @returns {Object}
 */
function treeOf(code, sourceType) {
  if (parsed.code !== code || parsed.sourceType !== sourceType) {
    const ast = acorn.parse(code, {
      ...acornOptions(sourceType),
      // A fragment of a function (a fixture's `return fetch(…)`) still parses.
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true
    });
    parsed = { code, sourceType, ast };
  }
  return parsed.ast;
}

/**
 * Whether the code makes a guarded call whose arguments do not carry one of
 * the helpers that apply the SSL whitelist, inline or through a name bound to
 * a helper call in the call's scope.
 *
 * @param {string} code - without comments ({@link codeOf})
 * @param {Object} [context] - `sourceType`
 * @param {(node: Object) => boolean} isGuarded - whether a CallExpression or NewExpression is checked
 * @param {string[]|null} helpers - the function names that make the call honour the whitelist
 * @returns {boolean}
 */
function bareCall(code, context, isGuarded, helpers) {
  const calls = callsWithScopes(treeOf(code, context?.sourceType ?? 'module'), helpers ?? []);
  return calls.some(
    ({ node, scope }) =>
      isGuarded(node) &&
      (!helpers || !node.arguments.some(arg => carriesHelper(arg, scope, helpers)))
  );
}

/** The name of a non-computed member's property (`a.b` → `b`), or undefined. */
const memberName = node =>
  node.type === 'MemberExpression' && !node.computed ? node.property.name : undefined;

/** The rules of this guard. */
export const RULES = Object.freeze({
  // `fetch(` itself, and the same global reached through `globalThis.`,
  // `global.` or `window.`; not `httpFetch(`, `safeFetch(` or another object's
  // method `.fetch(`.
  fetch: (code, context) =>
    bareCall(
      code,
      context,
      ({ type, callee }) =>
        type === 'CallExpression' &&
        ((callee.type === 'Identifier' && callee.name === 'fetch') ||
          (memberName(callee) === 'fetch' &&
            callee.object.type === 'Identifier' &&
            ['globalThis', 'global', 'window'].includes(callee.object.name))),
      null
    ),
  // `http.request(`, `https.get(` (also as a member: `this.https.get(`). Allowed
  // with an agent of `createAgent()` or the options of `getTlsBypassOptions()`.
  'http.request': (code, context) =>
    bareCall(
      code,
      context,
      ({ type, callee }) =>
        type === 'CallExpression' &&
        ['request', 'get'].includes(memberName(callee)) &&
        ['http', 'https'].includes(
          callee.object.type === 'Identifier' ? callee.object.name : memberName(callee.object)
        ),
      ['createAgent', 'getTlsBypassOptions']
    ),
  // Allowed with `getWebSocketTlsOptions(url)` (or `getTlsBypassOptions`) merged into its options.
  'new WebSocket': (code, context) =>
    bareCall(
      code,
      context,
      ({ type, callee }) =>
        type === 'NewExpression' && callee.type === 'Identifier' && callee.name === 'WebSocket',
      ['getWebSocketTlsOptions', 'getTlsBypassOptions']
    )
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
  assert.equal(breaks('fetch', 'const hint = "use fetch(url) here";'), false);
  assert.equal(
    breaks('fetch', 'class Source { async fetch(url) { return httpFetch(url); } }'),
    false
  );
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
  // A helper bound inside the callback does not reach the request's own `agent`.
  assert.equal(
    breaks(
      'http.request',
      'const agent = makeAgent(url);\nhttps.request({ agent }, res => {\n  const agent = createAgent(url);\n});'
    ),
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
  // Call boundaries come from the syntax tree: a regular expression holding `)` does not end the call.
  assert.equal(
    breaks(
      'http.request',
      "https.request(url, {\n  ...getTlsBypassOptions(url),\n  headers: { 'X-Match': /[)]/.source }\n}, cb);"
    ),
    false
  );
  assert.equal(
    breaks('http.request', "https.request(url, { headers: { 'X-Match': /[)(,]/.source } }, cb);"),
    true
  );
  // `agent` quoted or not; any other key, or a computed one, does not count.
  assert.equal(
    breaks('http.request', 'https.request(url, { "agent": createAgent(url) }, cb);'),
    false
  );
  assert.equal(
    breaks('http.request', "https.request(url, { 'agent': createAgent(url) }, cb);"),
    false
  );
  assert.equal(
    breaks('http.request', 'https.request(url, { other: createAgent(url) }, cb);'),
    true
  );
  assert.equal(
    breaks(
      'http.request',
      "const k = 'agent';\nhttps.request(url, { [k]: createAgent(url) }, cb);"
    ),
    true
  );
  // A name counts only where it is bound to the helper's result, and only while it keeps it.
  assert.equal(
    breaks(
      'http.request',
      'function a(u) { const agent = createAgent(u); }\nfunction b(u) { const agent = customAgent; https.request(u, { agent }, cb); }'
    ),
    true
  );
  assert.equal(
    breaks(
      'http.request',
      'let agent = createAgent(u);\nagent = customAgent;\nhttps.request(u, { agent }, cb);'
    ),
    true
  );
  assert.equal(
    breaks(
      'http.request',
      'const agent = createAgent(u);\nfunction b(agent) { https.request(u, { agent }, cb); }'
    ),
    true
  );
  assert.equal(
    breaks('http.request', 'const agent = createAgent(u);\nhttps.request(u, { agent }, cb);'),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      'const agent = createAgent(u);\nfunction b() { https.request(u, { agent }, cb); }'
    ),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      'function b() { var agent = createAgent(u); { https.get(u, { agent }); } }'
    ),
    false
  );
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
  // A file the guard cannot parse fails it with its path, never passes unread.
  await write('tools/broken.js', 'https.request(url, { agent: createAgent(url) };\n');
  await assert.rejects(
    scan(root, RULES, { under: GUARDED_DIRS }),
    /tools\/broken\.js cannot be scanned/
  );
});
