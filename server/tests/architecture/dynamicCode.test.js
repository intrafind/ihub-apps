// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No input runs as code on the server: a file that loads `node:vm`, or calls
 * `eval(`, `new Function(` or `Function(`, is an entry of `dynamicCodeAllowList.json` with
 * its reason. A new one fails here until it is listed with a reason a
 * reviewer accepts; an entry whose file no longer does it fails too.
 *
 * The browser libraries vendored under `server/artifactLibraries/` are served
 * to the browser and never run on the server: they are not scanned.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SERVER_ROOT,
  allowListProblems,
  codeOf,
  compareWithAllowList,
  scan,
  someNode,
  treeOf
} from './sourceScan.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const allowList = JSON.parse(
  await fs.readFile(path.join(here, 'dynamicCodeAllowList.json'), 'utf8')
);

/** The module names that load `node:vm`. */
const VM_MODULES = new Set(['vm', 'node:vm']);

/** Whether a node is a string literal naming `vm` or `node:vm`. */
const isVmSource = node => node?.type === 'Literal' && VM_MODULES.has(node.value);

/**
 * Whether the code, read as a syntax tree, has a node that matches: a call is
 * a call node, so a mention of one in a string or a template's text is not.
 *
 * @param {string} code - without comments ({@link codeOf})
 * @param {Object} [context] - `sourceType`
 * @param {(node: Object) => boolean} matches
 * @returns {boolean}
 */
const hasNode = (code, context, matches) =>
  someNode(treeOf(code, context?.sourceType ?? 'module'), matches);

/** The rules of this guard. */
export const RULES = Object.freeze({
  // `import … from 'vm'`, `export … from 'vm'`, `import('vm')`, `require('vm')`.
  vm: (code, context) =>
    hasNode(
      code,
      context,
      node =>
        ((node.type === 'ImportDeclaration' ||
          node.type === 'ExportNamedDeclaration' ||
          node.type === 'ExportAllDeclaration' ||
          node.type === 'ImportExpression') &&
          isVmSource(node.source)) ||
        (node.type === 'CallExpression' &&
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          isVmSource(node.arguments[0]))
    ),
  // `eval(…)` itself; not a method `.eval(` or `evaluate(`.
  eval: (code, context) =>
    hasNode(
      code,
      context,
      node =>
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'eval'
    ),
  // `new Function(…)` and `Function(…)`, which builds a function the same way;
  // not a reference such as `Function.prototype` or `x instanceof Function`.
  'new Function': (code, context) =>
    hasNode(
      code,
      context,
      node =>
        (node.type === 'NewExpression' || node.type === 'CallExpression') &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'Function'
    )
});

/** The directories of the server this guard leaves out, besides tests and dependencies. */
const NOT_RUN_ON_THE_SERVER = ['artifactLibraries'];

test('every entry of the allow-list gives the rules it may break and its reason', () => {
  assert.deepEqual(
    allowListProblems(allowList.entries, Object.keys(RULES), { removalRequired: false }),
    []
  );
});

test('no node:vm, eval( or new Function( on the server except the allow-list', async () => {
  const found = await scan(SERVER_ROOT, RULES, { skip: NOT_RUN_ON_THE_SERVER });
  const { unlisted, stale } = compareWithAllowList(found, allowList.entries);
  assert.deepEqual(
    unlisted,
    [],
    'code that runs input as code: remove it, or list it in server/tests/architecture/dynamicCodeAllowList.json with its reason'
  );
  assert.deepEqual(stale, [], 'listed files that no longer do it');
});

test('the check sees vm, eval and new Function, and not a mention', () => {
  const breaks = (rule, source) => RULES[rule](codeOf(source));
  assert.equal(breaks('vm', "import vm from 'node:vm';"), true);
  assert.equal(breaks('vm', "const vm = require('vm');"), true);
  assert.equal(breaks('vm', "const { Script } = await import('node:vm');"), true);
  assert.equal(breaks('vm', "import { vmStats } from './vmStats.js';"), false);
  assert.equal(breaks('eval', 'const value = eval(source);'), true);
  assert.equal(breaks('eval', 'const value = expression.evaluate(source);'), false);
  assert.equal(breaks('eval', '// no eval( here'), false);
  assert.equal(breaks('new Function', "const f = new Function('a', 'return a');"), true);
  assert.equal(breaks('new Function', '/** No `new Function()` */'), false);
  assert.equal(breaks('new Function', "const f = Function('a', 'return a');"), true);
  assert.equal(breaks('new Function', 'const p = Function.prototype;'), false);
  assert.equal(breaks('new Function', 'const ok = x instanceof Function;'), false);
  assert.equal(breaks('new Function', 'const f = factory.Function(source);'), false);
  // A `//` inside a string is not a comment, and a block comment still parts tokens.
  assert.equal(breaks('eval', 'const marker = " //"; eval(source);'), true);
  assert.equal(breaks('eval', 'const pattern = /\\/\\//; eval(source);'), true);
  assert.equal(breaks('eval', 'const t = `${a} // b`; eval(source);'), true);
  assert.equal(breaks('new Function', 'new/**/Function(source)'), true);
  // A `/` is a regular expression or a division as the language reads it, not by
  // the character before it.
  assert.equal(breaks('eval', 'if (ok) /[/*]/.test(value); eval(source);'), true);
  assert.equal(breaks('eval', 'if (ok) /[/*]/.test(value); eval(source); /* x */'), true);
  assert.equal(breaks('eval', 'of / 2; // eval(source)'), false);
  assert.equal(breaks('eval', 'const half = total / 2; // eval(source) / 3'), false);
  // The tokenizer alone reads `++/` here as the start of a regular expression.
  assert.equal(breaks('eval', 'x = a\n++/[/*]/.lastIndex; eval(s); /* */'), true);
  // A call is a call in the syntax tree: a mention in a string or a template's text is not one.
  assert.equal(
    breaks('eval', 'const hint = "Use eval(value) only in the migration guide";'),
    false
  );
  assert.equal(breaks('eval', 'const hint = `see eval(x) ${y}`;'), false);
  assert.equal(breaks('eval', 'const shown = `value: ${eval(x)}`;'), true);
  assert.equal(breaks('new Function', "const hint = 'never new Function(x)';"), false);
  assert.equal(breaks('new Function', 'const hint = `never new Function(x) ${y}`;'), false);
  assert.equal(breaks('new Function', 'const f = `${new Function(source)}`;'), true);
  assert.equal(breaks('vm', 'const hint = "never require(\'vm\') here";'), false);
  assert.equal(breaks('vm', "const hint = `import vm from 'node:vm'`;"), false);
  assert.equal(breaks('vm', "export { Script } from 'node:vm';"), true);
});

test('a block comment keeps every line terminator it held, so a statement it ends stays ended', () => {
  for (const terminator of ['\n', '\r', '\u2028', '\u2029']) {
    const code = codeOf(`const x = 1/*${terminator}*/const y = 2;`);
    assert.equal(code, `const x = 1 ${terminator}const y = 2;`);
    assert.equal(treeOf(code).body.length, 2);
  }
  assert.equal(codeOf('typeof/* x */x;'), 'typeof x;');
});

test('an allow-list may be empty once the last exception is gone, and must be an array', () => {
  assert.deepEqual(allowListProblems([], Object.keys(RULES), { removalRequired: false }), []);
  assert.deepEqual(allowListProblems(undefined, Object.keys(RULES)), [
    'the allow-list has no entries array'
  ]);
  assert.deepEqual(
    allowListProblems([{ path: 'x.js', rules: [], reason: 'short' }], Object.keys(RULES), {
      removalRequired: false
    }),
    ['x.js: the rules it may break', 'x.js: a reason']
  );
});

test('a file is read as a module, a .cjs file as a script, and one that cannot be read fails the scan', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-arch-grammar-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (rel, source) => {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), source);
  };
  // A legacy octal literal is a syntax error in a module, not in a script.
  await write('tools/legacy.cjs', '#!/usr/bin/env node\nvar mode = 0755;\neval(source);\n');
  assert.deepEqual([...(await scan(root, RULES)).entries()], [['tools/legacy.cjs', ['eval']]]);
  await write('tools/legacy.js', 'var mode = 0755;\n');
  await assert.rejects(scan(root, RULES), /^Error: tools\/legacy\.js cannot be scanned: /);
  await fs.rm(path.join(root, 'tools/legacy.js'));
  await write('tools/broken.mjs', "const s = 'never closed;\n");
  await assert.rejects(scan(root, RULES), /tools\/broken\.mjs cannot be scanned/);
});

test('dynamic code in a scratch file fails the guard (negative fixture)', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-arch-dynamic-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (rel, source) => {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), source);
  };
  await write('services/scratch.js', "import vm from 'node:vm';\nconst f = new Function('x');\n");
  await write('tools/scratch.js', 'export const run = source => eval(source);\n');
  await write('artifactLibraries/vendored.min.js', 'eval("x");\n');
  const found = await scan(root, RULES, { skip: NOT_RUN_ON_THE_SERVER });
  assert.deepEqual(compareWithAllowList(found, []).unlisted, [
    'services/scratch.js: new Function',
    'services/scratch.js: vm',
    'tools/scratch.js: eval'
  ]);
});
