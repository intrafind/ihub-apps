// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No tool call skips approval unnoticed. The tool runner trusts the
 * `approval` its caller states: `'seam'` claims an approval seam already
 * decided the call, `'caller'` skips the approval policy altogether. Outside
 * `server/services/run/`, every `toolRunner.execute(` call that states
 * anything but `approval: 'refuse'` is an entry of
 * `approvalDeciderAllowList.json`, with the approval it states and the
 * reason. A new caller fails here until it is listed; an entry that no
 * longer matches a call fails too.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { byCodeUnit } from '../golden/byCodeUnit.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '../..');
const allowList = JSON.parse(
  await fs.readFile(path.join(here, 'approvalDeciderAllowList.json'), 'utf8')
);

/** A call of the runner's `execute(`: `toolRunner.execute(`, `this.toolRunner.execute(`. */
const EXECUTE_CALL = /(?<![\w$])toolRunner\s*\.\s*execute\s*\(/g;

/** The decider no allow-list entry is needed for. */
const REFUSE = "'refuse'";

/** The value a call states for `approval`, when it states none. */
export const UNSTATED = '<not stated in the call>';

async function* jsFiles(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'tests', 'defaults'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsFiles(full);
    else if (entry.name.endsWith('.js')) yield full;
  }
}

/** The source without its comments, line by line, so a doc comment never counts. */
function codeOf(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => line.replace(/(^|\s)\/\/.*$/, ''))
    .join('\n');
}

/** The text between the opening parenthesis at `start` and its match. */
function argumentsAt(code, start) {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return code.slice(start + 1, i);
  }
  return code.slice(start + 1);
}

/**
 * The `approval` each `toolRunner.execute(` call of the code states, as
 * written (`'seam'`, `cond ? 'caller' : 'refuse'`), or {@link UNSTATED}.
 *
 * @param {string} code
 * @returns {string[]}
 */
export function statedApprovals(code) {
  const stated = [];
  for (const match of code.matchAll(EXECUTE_CALL)) {
    const args = argumentsAt(code, match.index + match[0].length - 1);
    const approval = /(?<![\w$])approval\s*:\s*([^,\n}]+)/.exec(args);
    stated.push(approval ? approval[1].trim() : UNSTATED);
  }
  return stated;
}

async function approvalDeciders() {
  const found = new Map();
  for await (const file of jsFiles(serverRoot)) {
    const rel = path.relative(serverRoot, file).split(path.sep).join('/');
    if (rel.startsWith('services/run/')) continue;
    for (const approval of statedApprovals(codeOf(await fs.readFile(file, 'utf8')))) {
      if (approval === REFUSE) continue;
      const key = `${rel} ${approval}`;
      found.set(key, (found.get(key) || 0) + 1);
    }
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

test('no toolRunner.execute( call outside server/services/run/ skips approval unlisted', async () => {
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

test('the check reads the approval a call states, and not a comment', () => {
  const call = approval =>
    `await toolRunner.execute(null, { toolId, toolDef, toolContext: { origin: 'job', ${approval} principal } });`;
  assert.deepEqual(statedApprovals(codeOf(call("approval: 'caller',"))), ["'caller'"]);
  assert.deepEqual(statedApprovals(codeOf(call("approval: 'seam',"))), ["'seam'"]);
  assert.deepEqual(statedApprovals(codeOf(call("approval: 'refuse',"))), [REFUSE]);
  assert.deepEqual(statedApprovals(codeOf(call(''))), [UNSTATED]);
  assert.deepEqual(
    statedApprovals(
      codeOf(
        "this.toolRunner.execute(call, {\n  toolContext: {\n    approval: ok ? 'caller' : 'refuse',\n  }\n})"
      )
    ),
    ["ok ? 'caller' : 'refuse'"]
  );
  assert.deepEqual(
    statedApprovals(codeOf('// toolRunner.execute(null, { approval: "caller" })')),
    []
  );
  assert.deepEqual(statedApprovals(codeOf("runner.run({ approval: 'caller' })")), []);
});
