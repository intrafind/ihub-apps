// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No outbound connection in the tools (`server/tools/`) and the run service
 * (`server/services/run/`) skips the SSL whitelist: a bare `fetch(`, an
 * `http.request(` / `https.request(` / `http.get(` / `https.get(` without an
 * agent of `createAgent()`, or a `new WebSocket(` without `getWebSocketTlsOptions(url)` merged into its
 * options fails this guard. Such a call ignores
 * `ssl.ignoreInvalidCertificates` and `ssl.domainWhitelist` (and the proxy
 * configuration), so a self-hosted endpoint with a private CA fails with
 * "unable to verify the first certificate" (CLAUDE.md, "Outbound Connections
 * and the SSL Whitelist").
 *
 * The way to make one: `httpFetch()` / `createAgent()` of
 * `server/utils/httpConfig.js` for HTTP(S) (both apply the proxy
 * configuration; `getTlsBypassOptions()` alone does not, so it does not count
 * for `http` / `https`), `getWebSocketTlsOptions(url)`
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
import {
  SERVER_ROOT,
  childrenOf,
  codeOf,
  compareWithAllowList,
  scan,
  treeOf
} from './sourceScan.js';

/** The directories this guard scans, relative to the server directory. */
export const GUARDED_DIRS = Object.freeze(['tools', 'services/run']);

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

/**
 * A scope: its bindings and whether it takes a `var` (a function's, a class
 * static block's, or the file's). A
 * binding is `{ kind }`: what the name holds for its whole life, or null.
 * `helper` is a helper call's result (`const agent = createAgent(url)`),
 * `httpModule` the `http` or `https` module under another name (`import
 * transport from 'node:https'`), `httpMethod` its `request` or `get` (`import {
 * get } from 'https'`).
 */
class Scope {
  constructor(parent, isFunction) {
    this.parent = parent;
    this.isFunction = isFunction;
    this.bindings = new Map();
  }

  /** Declare a name here; a second declaration of it keeps the kind only if both have it. */
  declare(name, kind = null) {
    const known = this.bindings.get(name);
    if (!known) this.bindings.set(name, { kind });
    else if (known.kind !== kind) known.kind = null;
  }

  /** The kind of the binding a name refers to here, or null (also for a global). */
  kindOf(name) {
    return this.resolve(name)?.kind ?? null;
  }

  /** The binding a name refers to here, or undefined for a global. */
  resolve(name) {
    for (let scope = this; scope; scope = scope.parent) {
      const binding = scope.bindings.get(name);
      if (binding) return binding;
    }
    return undefined;
  }

  /** The nearest function, static block or file scope: where a `var` goes. */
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

/** The module names of the node `http` and `https` modules. */
const HTTP_MODULES = new Set(['http', 'https', 'node:http', 'node:https']);

/** The methods of those modules this guard checks. */
const HTTP_METHODS = ['request', 'get'];

/** Whether a node is `require('<http module>')`. */
const isHttpRequire = node =>
  node?.type === 'CallExpression' &&
  node.callee.type === 'Identifier' &&
  node.callee.name === 'require' &&
  node.arguments[0]?.type === 'Literal' &&
  HTTP_MODULES.has(node.arguments[0].value);

/**
 * Whether a node is the `http` or `https` module: `require('https')`, `await
 * import('node:https')` or its `.default`.
 */
const isHttpModule = node => {
  if (isHttpRequire(node)) return true;
  const value = memberName(node ?? {}) === 'default' ? node.object : node;
  const imported = value?.type === 'AwaitExpression' ? value.argument : null;
  return (
    imported?.type === 'ImportExpression' &&
    imported.source.type === 'Literal' &&
    HTTP_MODULES.has(imported.source.value)
  );
};

/** The name of a property key or an import's imported name (`a`, `'a'`). */
const keyName = node => node.name ?? node.value;

/**
 * The names a declarator declares, each with its kind (see {@link Scope}):
 * `const agent = createAgent(url)` a helper, `const t = require('https')` the
 * module, `const { get } = require('https')` its method.
 *
 * @param {Object} declarator - acorn VariableDeclarator
 * @param {string[]} helpers
 * @returns {Array<[string, string|null]>}
 */
function declaredKinds({ id, init }, helpers) {
  if (id.type === 'Identifier') {
    if (isHelperCall(init, helpers)) return [[id.name, 'helper']];
    return [[id.name, isHttpModule(init) ? 'httpModule' : null]];
  }
  if (id.type !== 'ObjectPattern' || !isHttpRequire(init)) {
    return patternNames(id).map(name => [name, null]);
  }
  return id.properties.flatMap(property => {
    if (property.type !== 'Property') return patternNames(property).map(name => [name, null]);
    const method =
      !property.computed &&
      property.value.type === 'Identifier' &&
      HTTP_METHODS.includes(keyName(property.key));
    return patternNames(property.value).map(name => [name, method ? 'httpMethod' : null]);
  });
}

/**
 * The kind (see {@link Scope}) of a name an import declares: the module for a
 * default or namespace import of `http` or `https`, the method for its
 * `request` or `get` imported by name, null otherwise.
 *
 * @param {Object} specifier - an acorn ImportSpecifier, ImportDefaultSpecifier or ImportNamespaceSpecifier
 * @param {Object} source - the declaration's module name (Literal)
 * @returns {string|null}
 */
function importedKind(specifier, source) {
  if (!HTTP_MODULES.has(source.value)) return null;
  if (specifier.type !== 'ImportSpecifier') return 'httpModule';
  return HTTP_METHODS.includes(keyName(specifier.imported)) ? 'httpMethod' : null;
}

/**
 * The calls in a file, each with the scope it is made in. The scopes hold the
 * file's bindings, with the names bound to a helper call (`const agent =
 * createAgent(url)`) marked. A name assigned anywhere else (`agent = other`,
 * `agent++`, a destructuring assignment, a `for (agent of …)` target) loses
 * its mark, so only a name that holds the helper's result for its whole life
 * counts; a declaration in one function never marks a name in another. The
 * `http` and `https` modules imported or required under another name, and
 * their `request` and `get` imported by name, are marked the same way.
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
      // A class static block keeps its `var` declarations, like a function.
      inner = new Scope(scope, node.type === 'StaticBlock');
      for (const name of node.type === 'CatchClause' ? patternNames(node.param) : []) {
        inner.declare(name);
      }
    }
    switch (node.type) {
      case 'VariableDeclaration': {
        const target = node.kind === 'var' ? scope.functionScope : scope;
        for (const declarator of node.declarations) {
          for (const [name, kind] of declaredKinds(declarator, helpers)) target.declare(name, kind);
        }
        break;
      }
      case 'ClassDeclaration':
        if (node.id) scope.declare(node.id.name);
        break;
      case 'ImportDeclaration':
        for (const specifier of node.specifiers) {
          scope.functionScope.declare(specifier.local.name, importedKind(specifier, node.source));
        }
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
    if (binding) Object.assign(binding, { kind: null, reassigned: true });
  }
  return calls;
}

/** The options that decide the TLS check of a request: one written after a helper overrides it. */
const TLS_OPTIONS = new Set(['agent', 'rejectUnauthorized', 'checkServerIdentity']);

/**
 * Whether an argument of a call carries one of the helpers: the argument
 * itself a helper call or a name bound to one, or an options object that ends
 * up with the helper's TLS options. The object's properties are read in order
 * and the last write wins, as at run time: a top-level spread (`...<x>`) of a
 * helper call or name, or an `agent` (`agent`, `'agent': …`, `"agent": …`) that
 * is one, gives them; a spread of an object literal is read the same way, key
 * by key; a later spread of anything else, a later `agent`,
 * `rejectUnauthorized` or `checkServerIdentity`, or a later computed key may
 * replace them, so it takes them away. Other keys (`headers`, `timeout`) leave
 * them as they are. A helper anywhere else (a callback body, a nested
 * function, another property) does not count.
 *
 * @param {Object} arg
 * @param {Scope} scope - where the call is made
 * @param {string[]} helpers
 * @returns {boolean}
 */
function carriesHelper(arg, scope, helpers) {
  const helperValue = node =>
    isHelperCall(node, helpers) ||
    (node.type === 'Identifier' && scope.kindOf(node.name) === 'helper');
  if (helperValue(arg)) return true;
  if (arg.type !== 'ObjectExpression') return false;
  const read = (properties, carries) => {
    for (const property of properties) {
      if (property.type === 'SpreadElement') {
        // A literal spread writes its own keys, in order; any other spread may write any key.
        carries =
          property.argument.type === 'ObjectExpression'
            ? read(property.argument.properties, carries)
            : helperValue(property.argument);
      } else if (property.computed) {
        carries = false;
      } else if (TLS_OPTIONS.has(keyName(property.key))) {
        carries =
          keyName(property.key) === 'agent' &&
          property.kind === 'init' &&
          helperValue(property.value);
      }
    }
    return carries;
  };
  return read(arg.properties, false);
}

/**
 * Whether the code makes a guarded call whose arguments do not carry one of
 * the helpers that apply the SSL whitelist, inline or through a name bound to
 * a helper call in the call's scope.
 *
 * @param {string} code - without comments ({@link codeOf})
 * @param {Object} [context] - `sourceType`
 * @param {(node: Object, scope: Scope) => boolean} isGuarded - whether a CallExpression or
 *   NewExpression, made in the scope, is checked
 * @param {string[]|null} helpers - the function names that make the call honour the whitelist
 * @returns {boolean}
 */
function bareCall(code, context, isGuarded, helpers) {
  const calls = callsWithScopes(treeOf(code, context?.sourceType ?? 'module'), helpers ?? []);
  return calls.some(
    ({ node, scope }) =>
      isGuarded(node, scope) &&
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
  // `http.request(`, `https.get(` (also as a member: `this.https.get(`), the
  // same through the module under another name (`import transport from
  // 'node:https'`, `const t = require('https')`), and `request(` / `get(`
  // imported from it by name. Allowed with an agent of `createAgent()`, which
  // also applies the proxy configuration; `getTlsBypassOptions()` does not.
  'http.request': (code, context) =>
    bareCall(
      code,
      context,
      ({ type, callee }, scope) => {
        if (type !== 'CallExpression') return false;
        if (callee.type === 'Identifier') return scope.kindOf(callee.name) === 'httpMethod';
        if (!HTTP_METHODS.includes(memberName(callee))) return false;
        const { object } = callee;
        if (object.type !== 'Identifier') return ['http', 'https'].includes(memberName(object));
        // A name bound in the file is what its binding holds (a parameter `http` may be a
        // cache); a global, or a name assigned after its declaration, goes by its spelling.
        const binding = scope.resolve(object.name);
        if (binding?.kind === 'httpModule') return true;
        return (!binding || binding.reassigned) && ['http', 'https'].includes(object.name);
      },
      ['createAgent']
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
    'an outbound connection that skips ssl.domainWhitelist: use httpFetch() / createAgent() (server/utils/httpConfig.js) for HTTP(S), getWebSocketTlsOptions(url) for a WebSocket'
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
  // TLS options alone skip the proxy configuration: http(s) needs the agent of createAgent().
  assert.equal(
    breaks('http.request', 'https.request(url, { ...getTlsBypassOptions(url) }, cb);'),
    true
  );
  assert.equal(breaks('http.request', 'https.get(url, getTlsBypassOptions(url), cb);'), true);
  // Call boundaries come from the syntax tree: a regular expression holding `)` does not end the call.
  assert.equal(
    breaks(
      'http.request',
      "https.request(url, {\n  agent: createAgent(url),\n  headers: { 'X-Match': /[)]/.source }\n}, cb);"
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
  // An options object is read in order, the last write winning: a later spread, `agent` or TLS
  // key replaces the helper's options; a later key of anything else leaves them.
  assert.equal(
    breaks('http.request', 'https.request(url, { "agent": createAgent(url), ...defaults }, cb);'),
    true
  );
  assert.equal(
    breaks('http.request', 'https.request(url, { ...defaults, agent: createAgent(url) }, cb);'),
    false
  );
  assert.equal(
    breaks('http.request', 'https.request(url, { agent: createAgent(url), headers }, cb);'),
    false
  );
  assert.equal(
    breaks('http.request', 'https.request(url, { agent: createAgent(url), agent: other }, cb);'),
    true
  );
  assert.equal(
    breaks(
      'http.request',
      'https.request(url, { agent: createAgent(url), rejectUnauthorized: false }, cb);'
    ),
    true
  );
  // The http and https modules under another name, and their methods imported by name.
  assert.equal(
    breaks('http.request', "import * as transport from 'node:https';\ntransport.get(url);"),
    true
  );
  assert.equal(
    breaks('http.request', "import transport from 'node:https';\ntransport.request(url, cb);"),
    true
  );
  assert.equal(
    breaks('http.request', "const transport = require('http');\ntransport.get(url, cb);"),
    true
  );
  assert.equal(breaks('http.request', "import { get } from 'node:https';\nget(url);"), true);
  assert.equal(
    breaks('http.request', "import { request as send } from 'https';\nsend(url, cb);"),
    true
  );
  assert.equal(breaks('http.request', "const { get } = require('https');\nget(url);"), true);
  assert.equal(
    breaks(
      'http.request',
      "import { get } from 'node:https';\nget(url, { agent: createAgent(url) }, cb);"
    ),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      "import transport from 'node:https';\ntransport.get(url, { agent: createAgent(url) }, cb);"
    ),
    false
  );
  assert.equal(breaks('http.request', "import { get } from 'lodash';\nget(url);"), false);
  assert.equal(breaks('http.request', "import cache from './cache.js';\ncache.get(url);"), false);
  assert.equal(breaks('http.request', 'cache.get(url);'), false);
  assert.equal(
    breaks(
      'http.request',
      "import transport from 'node:https';\nfunction f(transport) { transport.get(u); }"
    ),
    false
  );
  // A literal spread writes only its own keys; one that writes `agent` replaces the helper.
  assert.equal(
    breaks('http.request', 'https.get(url, { agent: createAgent(url), ...{ headers } }, cb);'),
    false
  );
  assert.equal(
    breaks('http.request', 'https.get(url, { agent: createAgent(url), ...{ agent: a } }, cb);'),
    true
  );
  assert.equal(
    breaks('http.request', 'https.get(url, { ...{ agent: createAgent(url) } });'),
    false
  );
  // A `var` in a class static block stays there: it does not replace the file's binding.
  assert.equal(
    breaks(
      'http.request',
      'const agent = createAgent(url);\nclass C { static { var agent = null; } }\nhttps.get(url, { agent });'
    ),
    false
  );
  assert.equal(
    breaks(
      'http.request',
      'class C { static { var agent = createAgent(url); } }\nhttps.get(url, { agent });'
    ),
    true
  );
  // A local name `http` that is not the module is not checked; the module under that name is.
  assert.equal(
    breaks('http.request', 'function lookup(http, key) { return http.get(key); }'),
    false
  );
  assert.equal(breaks('http.request', 'const https = new Cache();\nhttps.get(key);'), false);
  assert.equal(breaks('http.request', "import http from 'node:http';\nhttp.get(url);"), true);
  assert.equal(breaks('http.request', "const https = require('https');\nhttps.get(url);"), true);
  assert.equal(
    breaks('http.request', "const https = await import('node:https');\nhttps.get(url);"),
    true
  );
  assert.equal(
    breaks('http.request', "const t = (await import('https')).default;\nt.request(url);"),
    true
  );
  assert.equal(breaks('http.request', 'let https;\nhttps = load();\nhttps.get(url);'), true);
  assert.equal(breaks('new WebSocket', 'const ws = new WebSocket(url);'), true);
  assert.equal(
    breaks(
      'new WebSocket',
      'new WebSocket(url, { ...getWebSocketTlsOptions(url), rejectUnauthorized: true });'
    ),
    true
  );
  assert.equal(
    breaks(
      'new WebSocket',
      'new WebSocket(url, { ...getWebSocketTlsOptions(url), checkServerIdentity: () => undefined });'
    ),
    true
  );
  assert.equal(
    breaks(
      'new WebSocket',
      'new WebSocket(url, { ...getWebSocketTlsOptions(url), handshakeTimeout: 5000 });'
    ),
    false
  );
  assert.equal(
    breaks(
      'new WebSocket',
      'new WebSocket(url, { rejectUnauthorized: true, ...getWebSocketTlsOptions(url) });'
    ),
    false
  );
  assert.equal(
    breaks(
      'new WebSocket',
      'new WebSocket(url, { ...getWebSocketTlsOptions(url), ...overrides });'
    ),
    true
  );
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
