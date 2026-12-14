// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No tool call skips approval unnoticed. The tool runner trusts the
 * `approval` its caller states: `'seam'` claims an approval seam already
 * decided the call, `'caller'` skips the approval policy altogether. Outside
 * `server/services/run/` (whose runner and run service decide approvals
 * themselves), and in its hosts (`server/services/run/hosts/`, which run a
 * surface's turn like any other caller), every `toolRunner.execute(` call that states
 * anything but `approval: 'refuse'` is an entry of
 * `approvalDeciderAllowList.json`, with the approval it states and the
 * reason. A new caller fails here until it is listed; an entry that no
 * longer matches a call fails too.
 *
 * The check reads each file's syntax tree (acorn), so a comment, a string, a
 * regular expression or a template literal can neither hide a call nor fake
 * one; a file that does not parse fails the check with its name. A use of
 * `execute` on `toolRunner` (or on any `….toolRunner`) that is not plainly
 * called, and a call whose `toolContext.approval` a spread, a computed key, a
 * getter or a value other than an object literal could set, is unverified,
 * never refused.
 *
 * Known limitation, not handled: an alias of the runner or of its method
 * (`const r = this.toolRunner; r.execute(…)`, `const { execute } = toolRunner`)
 * is not seen. Nor is a runner reached through two keys known only at run
 * time (`this[a][b](…)`): such a call cannot be told apart from any other
 * `obj[a][b](…)` call. Call the runner as `toolRunner.execute(…)`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { byCodeUnit } from '../golden/byCodeUnit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '../..');
const allowList = JSON.parse(
  await fs.readFile(path.join(here, 'approvalDeciderAllowList.json'), 'utf8')
);

/** The decider no allow-list entry is needed for. */
const REFUSE = "'refuse'";

/** The value a call states for `approval`, when it states none. */
export const UNSTATED = '<not stated in the call>';

/** The value of a call whose approval this check cannot read from the code. */
export const UNVERIFIED = '<not readable from the call>';

async function* jsFiles(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'tests', 'defaults'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsFiles(full);
    else if (/\.(?:c|m)?js$/.test(entry.name)) yield full;
  }
}

/** Whether the key of a member or property is `name`: `.name` or `['name']`. */
function keyIs(node, key, computed, name) {
  if (!computed) {
    return (key.type === 'Identifier' || key.type === 'PrivateIdentifier') && key.name === name;
  }
  if (key.type === 'Literal') return key.value === name;
  return (
    key.type === 'TemplateLiteral' &&
    key.expressions.length === 0 &&
    key.quasis[0].value.cooked === name
  );
}

/** Whether a computed key is a value only known at run time (no literal, no plain template). */
function isDynamicKey(node) {
  if (!node.computed) return false;
  const key = node.property;
  if (key.type === 'Literal') return false;
  return !(key.type === 'TemplateLiteral' && key.expressions.length === 0);
}

/**
 * Whether the node is the runner: `toolRunner`, `this.toolRunner`,
 * `this.#toolRunner`, `deps['toolRunner']`; `'unverified'` for a member with a
 * key only known at run time (`this[key]`), which could be the runner.
 */
function isRunner(node) {
  if (node.type === 'Identifier') return node.name === 'toolRunner';
  if (node.type !== 'MemberExpression') return false;
  if (keyIs(node, node.property, node.computed, 'toolRunner')) return true;
  return isDynamicKey(node) ? 'unverified' : false;
}

/**
 * Whether the member expression may name the runner's `execute`: `true` for
 * `.execute` or `['execute']`, `'unverified'` for a computed key that is no
 * literal (it could be `execute`), `false` for any other member.
 */
function executeMember(node) {
  if (node.type !== 'MemberExpression') return false;
  const runner = isRunner(node.object);
  if (!runner) return false;
  if (keyIs(node, node.property, node.computed, 'execute')) {
    return runner === 'unverified' ? 'unverified' : true;
  }
  return isDynamicKey(node) && runner === true ? 'unverified' : false;
}

/** Every node of the tree, each with its parent, in source order. */
function* nodesOf(node, parent = null) {
  yield { node, parent };
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc') continue;
    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (child && typeof child.type === 'string') yield* nodesOf(child, node);
    }
  }
}

/**
 * The value of the property `name` of an object literal: the last property
 * that sets it wins, as in JavaScript. A spread, a computed key, or a method,
 * getter or setter named `name` could set it, so it makes the value
 * {@link UNVERIFIED} until a later plain `name: …` sets it again. `undefined`
 * when nothing sets it.
 */
function propertyOf(object, name) {
  let value;
  for (const property of object.properties) {
    if (property.type === 'SpreadElement' || property.computed) value = UNVERIFIED;
    else if (!keyIs(property, property.key, false, name) && property.key.value !== name) continue;
    else if (property.kind !== 'init' || property.method) value = UNVERIFIED;
    else value = property.value;
  }
  return value;
}

/** The approval as the allow-list writes it. */
function approvalText(node, code) {
  if (node.type === 'Literal' && typeof node.value === 'string') return `'${node.value}'`;
  return code.slice(node.start, node.end).replace(/\s+/g, ' ').trim();
}

/** The approval one plainly called `execute(` states. */
function approvalOfCall(call, code) {
  if (call.arguments.length < 2) return UNSTATED;
  const [, request] = call.arguments;
  if (call.arguments.slice(0, 2).some(arg => arg.type === 'SpreadElement')) return UNVERIFIED;
  if (request.type !== 'ObjectExpression') return UNVERIFIED;
  const toolContext = propertyOf(request, 'toolContext');
  if (toolContext === undefined) return UNSTATED;
  if (toolContext === UNVERIFIED || toolContext.type !== 'ObjectExpression') return UNVERIFIED;
  const approval = propertyOf(toolContext, 'approval');
  if (approval === undefined) return UNSTATED;
  if (approval === UNVERIFIED) return UNVERIFIED;
  return approvalText(approval, code);
}

/**
 * The `approval` each use of the runner's `execute` in the code states: the
 * `approval` of the `toolContext` object of its second argument, as written
 * (`'seam'`, `cond ? 'caller' : 'refuse'`), {@link UNSTATED} when it states
 * none, or {@link UNVERIFIED} when the check cannot read it (a variable, a
 * spread, a computed key, an optional or indirect call, a reference that is
 * not called). Only a literal `'refuse'` there needs no allow-list entry: an
 * `approval` anywhere else (in `args`, say) is not the one the runner reads.
 * Throws a `SyntaxError` when the code does not parse.
 *
 * @param {string} code
 * @returns {string[]}
 */
export function statedApprovals(code) {
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  const stated = [];
  for (const { node, parent } of nodesOf(tree)) {
    const member = executeMember(node);
    if (!member) continue;
    const called =
      member === true &&
      !node.optional &&
      parent?.type === 'CallExpression' &&
      parent.callee === node &&
      !parent.optional;
    stated.push({ at: node.start, approval: called ? approvalOfCall(parent, code) : UNVERIFIED });
  }
  return stated.sort((a, b) => a.at - b.at).map(s => s.approval);
}

/**
 * The approvals stated under `root`, outside `services/run/` but in
 * `services/run/hosts/`, that are not
 * `'refuse'`, counted per file and approval. Throws naming every file that
 * does not parse.
 *
 * @param {string} [root]
 * @returns {Promise<Map<string, number>>}
 */
export async function approvalDeciders(root = serverRoot) {
  const found = new Map();
  const unparsed = [];
  for await (const file of jsFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (rel.startsWith('services/run/') && !rel.startsWith('services/run/hosts/')) continue;
    let approvals;
    try {
      approvals = statedApprovals(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      unparsed.push(`${rel}: ${error.message}`);
      continue;
    }
    for (const approval of approvals) {
      if (approval === REFUSE) continue;
      const key = `${rel} ${approval}`;
      found.set(key, (found.get(key) || 0) + 1);
    }
  }
  if (unparsed.length > 0) {
    throw new Error(
      `files the approval check cannot parse:\n${unparsed.sort(byCodeUnit).join('\n')}`
    );
  }
  return found;
}

test('every entry of the allow-list gives its approval, its count and its reason', () => {
  assert.ok(Array.isArray(allowList.entries) && allowList.entries.length > 0);
  const seen = new Set();
  for (const entry of allowList.entries) {
    assert.equal(typeof entry.path, 'string', JSON.stringify(entry));
    assert.equal(typeof entry.approval, 'string', JSON.stringify(entry));
    assert.notEqual(entry.approval, REFUSE, `${entry.path}: 'refuse' needs no entry`);
    const key = `${entry.path} ${entry.approval}`;
    assert.ok(!seen.has(key), `${key} is listed twice`);
    seen.add(key);
    assert.ok(Number.isInteger(entry.count) && entry.count > 0, `${key}: a count`);
    assert.ok(
      typeof entry.reason === 'string' && entry.reason.trim().length > 20,
      `${key}: a reason`
    );
  }
});

test('no toolRunner.execute( call outside server/services/run/ or in its hosts skips approval unlisted', async () => {
  const found = await approvalDeciders();
  const listed = new Map(allowList.entries.map(e => [`${e.path} ${e.approval}`, e.count]));
  const unlisted = [...found]
    .filter(([key, count]) => listed.get(key) !== count)
    .map(([key, count]) => `${key} (${count}x)`)
    .sort(byCodeUnit);
  assert.deepEqual(
    unlisted,
    [],
    "a tool call whose approval is not 'refuse': list it, with its reason, in server/tests/run/approvalDeciderAllowList.json"
  );
  const stale = [...listed.keys()].filter(key => !found.has(key)).sort(byCodeUnit);
  assert.deepEqual(stale, [], 'listed calls that no longer exist');
});

test('a file that does not parse fails the check with its name', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'approval-deciders-'));
  try {
    await fs.mkdir(path.join(root, 'services/chat'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'services/chat/ok.js'),
      "toolRunner.execute(x, { toolContext: { approval: 'seam' } });\n"
    );
    await fs.writeFile(path.join(root, 'services/chat/broken.js'), 'toolRunner.execute(x, {\n');
    await assert.rejects(approvalDeciders(root), /services\/chat\/broken\.js/);
    await fs.rm(path.join(root, 'services/chat/broken.js'));
    assert.deepEqual([...(await approvalDeciders(root))], [["services/chat/ok.js 'seam'", 1]]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('the check reads the approval a call states, and not a comment', () => {
  const call = approval =>
    `await toolRunner.execute(null, { toolId, toolDef, toolContext: { origin: 'job', ${approval} principal } });`;
  assert.deepEqual(statedApprovals(call("approval: 'caller',")), ["'caller'"]);
  assert.deepEqual(statedApprovals(call("approval: 'seam',")), ["'seam'"]);
  assert.deepEqual(statedApprovals(call("approval: 'refuse',")), [REFUSE]);
  assert.deepEqual(statedApprovals(call('approval: "refuse",')), [REFUSE]);
  assert.deepEqual(statedApprovals(call('')), [UNSTATED]);
  assert.deepEqual(
    statedApprovals(
      "this.toolRunner.execute(call, {\n  toolContext: {\n    approval: ok ? 'caller' : 'refuse',\n  }\n})"
    ),
    ["ok ? 'caller' : 'refuse'"]
  );
  assert.deepEqual(
    statedApprovals("deps.toolRunner.execute(x, { toolContext: { approval: 'seam' } })"),
    ["'seam'"]
  );
  assert.deepEqual(statedApprovals('// toolRunner.execute(null, { approval: "caller" })'), []);
  assert.deepEqual(statedApprovals("const s = 'toolRunner.execute(x, {})';"), []);
  assert.deepEqual(statedApprovals("runner.run({ approval: 'caller' })"), []);
  assert.deepEqual(statedApprovals('myToolRunner.execute(x, { toolContext: {} })'), []);
  // Other members of the runner run no tool.
  assert.deepEqual(statedApprovals('toolRunner.checkGrant(x, { toolContext: {} })'), []);
  assert.deepEqual(statedApprovals("this.toolRunner['checkGrant'](x)"), []);
  // A private field and a plain template key name the runner as well.
  assert.deepEqual(
    statedApprovals(
      "class A { #toolRunner; run() { return this.#toolRunner.execute(x, { toolContext: { approval: 'caller' } }); } }"
    ),
    ["'caller'"]
  );
  assert.deepEqual(
    statedApprovals("this[`toolRunner`].execute(x, { toolContext: { approval: 'caller' } })"),
    ["'caller'"]
  );
  // A runner reached through a key known only at run time could be any runner.
  assert.deepEqual(
    statedApprovals("this[key].execute(x, { toolContext: { approval: 'refuse' } })"),
    [UNVERIFIED]
  );
  assert.deepEqual(statedApprovals('this[key].checkGrant(x)'), []);
});

test('the check reads only toolContext.approval of the second argument', () => {
  // An `approval` in the tool's arguments is not the one the runner reads.
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute(x, { args: { approval: 'refuse' }, toolContext: { approval: 'caller' } })"
    ),
    ["'caller'"]
  );
  assert.deepEqual(
    statedApprovals("toolRunner.execute(x, { args: { approval: 'refuse' }, toolContext: {} })"),
    [UNSTATED]
  );
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute({ approval: 'refuse' }, { toolContext: { approval: 'seam' } })"
    ),
    ["'seam'"]
  );
  // A string holding a comma or a brace changes nothing.
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute(x, { toolId: 'a,}b', toolContext: { origin: '{,', approval: 'seam' } })"
    ),
    ["'seam'"]
  );
  // As in JavaScript, a key overrides a spread before it, and the last of two keys wins.
  for (const call of [
    "toolRunner.execute(x, { ...base, toolContext: { approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { ...ctx, approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { approval: 'caller', approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { [k]: 'caller', approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: ctx, toolContext: { approval: 'refuse' } })",
    "toolRunner.execute(x, { 'toolContext': { 'approval': 'refuse' } })"
  ]) {
    assert.deepEqual(statedApprovals(call), [REFUSE], call);
  }
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute(x, { toolContext: { approval: 'refuse', approval: 'caller' } })"
    ),
    ["'caller'"]
  );
  // What the check cannot read is unverified, never refused: a spread, a
  // computed key or an accessor after the key could override it.
  for (const call of [
    'toolRunner.execute(x, request)',
    "toolRunner.execute(x, { toolContext: ctx, args: { approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse', ...ctx } })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, ...rest })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, toolContext: ctx })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, [key]: ctx })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, ['toolContext']: ctx })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse', [key]: 'caller' } })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, get toolContext() { return c; } })",
    "toolRunner.execute(x, { toolContext() { return { approval: 'refuse' }; } })",
    "toolRunner.execute(x, { toolContext: { get approval() { return 'refuse'; } } })",
    'toolRunner.execute(x, { toolContext: { ...ctx } })',
    'toolRunner.execute(x, { ...rest })',
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } || ctx })",
    "toolRunner.execute(...[x, { toolContext: { approval: 'caller' } }], { toolContext: { approval: 'refuse' } })",
    "toolRunner.execute(x, ...[{ toolContext: { approval: 'refuse' } }])",
    "toolRunner.execute(...args, { toolContext: { approval: 'refuse' } })"
  ]) {
    assert.deepEqual(statedApprovals(call), [UNVERIFIED], call);
  }
  assert.deepEqual(statedApprovals('toolRunner.execute(x)'), [UNSTATED]);
  assert.deepEqual(statedApprovals('toolRunner.execute(x, {})'), [UNSTATED]);
  // An approval that is no string literal is read as written: never 'refuse'.
  assert.deepEqual(
    statedApprovals('toolRunner.execute(x, { toolContext: { approval: `${a}` } })'),
    ['`${a}`']
  );
  assert.deepEqual(statedApprovals('toolRunner.execute(x, { toolContext: { approval } })'), [
    'approval'
  ]);
});

test('a use of execute that is not plainly called is unverified', () => {
  for (const call of [
    "toolRunner.execute?.(x, { toolContext: { approval: 'refuse' } })",
    "toolRunner?.execute(x, { toolContext: { approval: 'refuse' } })",
    "this.toolRunner?.execute(x, { toolContext: { approval: 'refuse' } })",
    "toolRunner[name](x, { toolContext: { approval: 'refuse' } })",
    "toolRunner[`exe${c}`](x, { toolContext: { approval: 'refuse' } })",
    "toolRunner.execute.call(toolRunner, x, { toolContext: { approval: 'refuse' } })",
    "toolRunner.execute.apply(toolRunner, [x, { toolContext: { approval: 'refuse' } }])",
    'const run = toolRunner.execute.bind(toolRunner);',
    'const run = toolRunner.execute;',
    'calls.map(toolRunner.execute);',
    "(0, toolRunner.execute)(x, { toolContext: { approval: 'refuse' } })",
    'toolRunner.execute`x`',
    "new toolRunner.execute(x, { toolContext: { approval: 'refuse' } })"
  ]) {
    assert.deepEqual(statedApprovals(call), [UNVERIFIED], call);
  }
  // A computed 'execute' is the same member as `.execute`.
  assert.deepEqual(
    statedApprovals("toolRunner[`execute`](x, { toolContext: { approval: 'caller' } })"),
    ["'caller'"]
  );
  assert.deepEqual(
    statedApprovals("toolRunner['execute'](x, { toolContext: { approval: 'caller' } })"),
    ["'caller'"]
  );
  assert.deepEqual(
    statedApprovals("this['toolRunner'].execute(x, { toolContext: { approval: 'seam' } })"),
    ["'seam'"]
  );
  // A comment between the runner and its member does not hide the call.
  assert.deepEqual(
    statedApprovals("toolRunner/* c */.execute(x, { toolContext: { approval: 'caller' } })"),
    ["'caller'"]
  );
  assert.deepEqual(
    statedApprovals("toolRunner // c\n  .execute(x, { toolContext: { approval: 'caller' } })"),
    ["'caller'"]
  );
});

test('strings, comments, regular expressions and divisions neither end nor hide a call', () => {
  // A parenthesis or brace in a string does not end the call: the spread after
  // the explicit toolContext could override it, so the call is unverified.
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute(call, { toolId, toolDef, args, toolContext: { approval: 'refuse' }, note: '})', ...{ toolContext: { approval: 'caller' } } })"
    ),
    [UNVERIFIED]
  );
  for (const note of ['"})"', '`})`', "'\\')'", '/\\}\\)/', '`${"})"}`']) {
    const call = `toolRunner.execute(x, { toolContext: { approval: 'refuse' }, note: ${note}, ...rest })`;
    assert.deepEqual(statedApprovals(call), [UNVERIFIED], call);
  }
  // A division is no regular expression, a regular expression no comment.
  for (const call of [
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: {}/1, ...{ toolContext: { approval: 'caller' } }, j: 1/1 })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: a++ /1, ...{ toolContext: { approval: 'caller' } }, j: 1/1 })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: (a)/1, ...{ toolContext: { approval: 'caller' } }, j: 1/1 })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: a.in / 2, ...{ toolContext: { approval: 'caller' } }, j: 1 / 1 })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: /\\/*/, /* , */ ...rest })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: /[/]/, ...rest })"
  ]) {
    assert.deepEqual(statedApprovals(call), [UNVERIFIED], call);
  }
  for (const code of [
    "toolRunner.execute(x, { k: a.in / 2 / b, toolContext: { approval: 'caller' } })",
    "if (a) {}\n/\\/*/.test(s);\ntoolRunner.execute(x, { toolContext: { approval: 'caller' } });\n// */",
    "if (a) /\\/*/.test(s);\ntoolRunner.execute(x, { toolContext: { approval: 'caller' } });\n// */",
    "toolRunner.execute(x, { toolId: '(', toolContext: { origin: ')', approval: 'caller' } })",
    "toolRunner.execute(x, { toolId: `)`, toolContext: { approval: 'caller' } })",
    "toolRunner.execute(x, { toolId: `a-${f(')')}`, toolContext: { approval: 'caller' } })",
    "toolRunner.execute(x, { toolId: /\\)/.source, toolContext: { approval: 'caller' } })",
    "toolRunner.execute(x, { /* ) */ toolContext: { approval: 'caller' } // )\n })",
    "toolRunner.execute(x, { url: 'http://a', toolContext: { approval: 'caller' } })"
  ]) {
    assert.deepEqual(statedApprovals(code), ["'caller'"], code);
  }
  // A regular expression that looks like a comment opener hides no spread:
  // the spread after it is read.
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, k: /\\/*/ // */\n, ...{ toolContext: { approval: 'caller' } } })"
    ),
    [UNVERIFIED]
  );
  // A call inside a comment or a string is no call; a commented-out spread is no spread.
  assert.deepEqual(
    statedApprovals(
      "toolRunner.execute(x, { toolContext: { approval: 'refuse' } /* , ...rest */ })"
    ),
    [REFUSE]
  );
  assert.deepEqual(
    statedApprovals("const t = `${'toolRunner.execute(x, {})'}`; /* toolRunner.execute(y) */"),
    []
  );
  // Code that does not parse is no answer.
  for (const code of [
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } }",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } }, ')",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } }, `${a})`"
  ]) {
    assert.throws(() => statedApprovals(code), SyntaxError, code);
  }
});
