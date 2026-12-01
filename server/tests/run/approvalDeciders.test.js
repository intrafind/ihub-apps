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

/** The value of a call whose approval this check cannot read from the code. */
export const UNVERIFIED = '<not readable from the call>';

async function* jsFiles(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'tests', 'defaults'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* jsFiles(full);
    else if (entry.name.endsWith('.js')) yield full;
  }
}

/** Whether a `/` at `i` starts a regular expression rather than a division. */
function regexAt(text, i) {
  const before = text.slice(Math.max(0, i - 12), i);
  if (i <= 12 && /^\s*$/.test(before)) return true;
  return /(?:[(,=:[!&|?{};+\-*%<>~^]|(?<![\w$])(?:return|typeof|case|do|else|in|of|void|yield|await|throw|delete|new))\s*$/.test(
    before
  );
}

/**
 * The string, template literal, regular expression or comment that starts at
 * `i`, or `null` when none does: its `kind`, the index just past its `end`
 * (`-1` when it does not end in the text) and, for a template literal, whether
 * it holds a `${…}` `substitution`.
 */
function literalAt(text, i) {
  const c = text[i];
  const next = text[i + 1];
  if (c === '/' && next === '/') {
    const end = text.indexOf('\n', i);
    return { kind: 'comment', end: end === -1 ? text.length : end };
  }
  if (c === '/' && next === '*') {
    const end = text.indexOf('*/', i + 2);
    return { kind: 'comment', end: end === -1 ? -1 : end + 2 };
  }
  if (c === "'" || c === '"') {
    for (let j = i + 1; j < text.length && text[j] !== '\n'; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === c) return { kind: 'string', end: j + 1 };
    }
    return { kind: 'string', end: -1 };
  }
  if (c === '`') {
    let substitution = false;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '`') return { kind: 'string', end: j + 1, substitution };
      else if (text[j] === '$' && text[j + 1] === '{') {
        substitution = true;
        j = closingAt(text, j + 1);
        if (j === -1) break;
      }
    }
    return { kind: 'string', end: -1, substitution: true };
  }
  if (c === '/' && regexAt(text, i)) {
    let inClass = false;
    for (let j = i + 1; j < text.length && text[j] !== '\n'; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '[') inClass = true;
      else if (text[j] === ']') inClass = false;
      else if (text[j] === '/' && !inClass) return { kind: 'regex', end: j + 1 };
    }
    return { kind: 'regex', end: -1 };
  }
  return null;
}

/**
 * The index of the bracket that closes the one at `open`, past strings,
 * template literals, regular expressions and comments; `-1` when it does not
 * close in the text.
 */
function closingAt(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const literal = literalAt(text, i);
    if (literal) {
      if (literal.end === -1) return -1;
      i = literal.end - 1;
    } else if ('([{'.includes(text[i])) depth++;
    else if (')]}'.includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}

/**
 * The source without its comments, so a doc comment never counts; a comment
 * marker inside a string is no comment. Each comment leaves its line breaks.
 */
function codeOf(source) {
  let code = '';
  let from = 0;
  for (let i = 0; i < source.length; i++) {
    const literal = literalAt(source, i);
    if (!literal) continue;
    if (literal.kind === 'comment') {
      const end = literal.end === -1 ? source.length : literal.end;
      code += source.slice(from, i) + source.slice(i, end).replace(/[^\n]/g, '');
      from = end;
    }
    if (literal.end === -1) break;
    i = literal.end - 1;
  }
  return code + source.slice(from);
}

/**
 * The text between the opening parenthesis at `start` and its match, or
 * `null` when the call does not end in the text.
 */
function argumentsAt(code, start) {
  const close = closingAt(code, start);
  return close === -1 ? null : code.slice(start + 1, close);
}

/** Whether a template literal in the text substitutes a value (`${…}`). */
function substitutes(text) {
  for (let i = 0; i < text.length; i++) {
    const literal = literalAt(text, i);
    if (!literal) continue;
    if (literal.substitution || literal.end === -1) return true;
    i = literal.end - 1;
  }
  return false;
}

/**
 * The text split at its top-level commas: commas inside brackets, braces,
 * parentheses, a string or a comment do not split it.
 */
function topLevelParts(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const literal = literalAt(text, i);
    if (literal) {
      if (literal.end === -1) break;
      i = literal.end - 1;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

/**
 * The value of the top-level property `name` of an object literal, as
 * written; `undefined` when the literal does not state it; {@link UNVERIFIED}
 * when the text is no object literal or a spread could state it. As in
 * JavaScript, a later entry overrides an earlier one: a spread (or a part this
 * check cannot read, such as a computed key) before the last `name` leaves
 * that value standing, one after it could override it.
 */
function propertyOf(literal, name) {
  if (!literal.startsWith('{') || closingAt(literal, 0) !== literal.length - 1) return UNVERIFIED;
  let value;
  for (const part of topLevelParts(literal.slice(1, -1))) {
    const property = /^([\w$]+|'[^']*'|"[^"]*")\s*(?::\s*([\s\S]*))?$/.exec(part);
    if (!property) {
      value = UNVERIFIED;
      continue;
    }
    if (property[1].replace(/^['"]|['"]$/g, '') !== name) continue;
    value = (property[2] === undefined ? property[1] : property[2]).replace(/\s+/g, ' ').trim();
  }
  return value;
}

/**
 * The `approval` each `toolRunner.execute(` call of the code states: the
 * `approval` of the `toolContext` object of its second argument, as written
 * (`'seam'`, `cond ? 'caller' : 'refuse'`), {@link UNSTATED} when it states
 * none, or {@link UNVERIFIED} when the call passes something this check
 * cannot read (a variable, a spread, a call that does not end, an approval
 * built by a template substitution). Only a literal `'refuse'` there needs no
 * allow-list entry: an `approval` anywhere else (in `args`, say) is not the
 * one the runner reads.
 *
 * @param {string} code
 * @returns {string[]}
 */
export function statedApprovals(code) {
  const stated = [];
  for (const match of code.matchAll(EXECUTE_CALL)) {
    const args = argumentsAt(code, match.index + match[0].length - 1);
    if (args === null) {
      stated.push(UNVERIFIED);
      continue;
    }
    const [, request] = topLevelParts(args);
    if (request === undefined) {
      stated.push(UNSTATED);
      continue;
    }
    const toolContext = propertyOf(request, 'toolContext');
    const approval =
      toolContext === undefined || toolContext === UNVERIFIED
        ? toolContext
        : propertyOf(toolContext, 'approval');
    if (approval === undefined) stated.push(UNSTATED);
    else stated.push(substitutes(approval) ? UNVERIFIED : approval);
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

test('the check reads only toolContext.approval of the second argument', () => {
  // An `approval` in the tool's arguments is not the one the runner reads.
  assert.deepEqual(
    statedApprovals(
      codeOf(
        "toolRunner.execute(x, { args: { approval: 'refuse' }, toolContext: { approval: 'caller' } })"
      )
    ),
    ["'caller'"]
  );
  assert.deepEqual(
    statedApprovals(
      codeOf("toolRunner.execute(x, { args: { approval: 'refuse' }, toolContext: {} })")
    ),
    [UNSTATED]
  );
  assert.deepEqual(
    statedApprovals(
      codeOf("toolRunner.execute({ approval: 'refuse' }, { toolContext: { approval: 'seam' } })")
    ),
    ["'seam'"]
  );
  // A string holding a comma or a brace does not split the call.
  assert.deepEqual(
    statedApprovals(
      codeOf(
        "toolRunner.execute(x, { toolId: 'a,}b', toolContext: { origin: '{,', approval: 'seam' } })"
      )
    ),
    ["'seam'"]
  );
  // As in JavaScript, a key overrides a spread before it, and the last of two keys wins.
  for (const call of [
    "toolRunner.execute(x, { ...base, toolContext: { approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { ...ctx, approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { approval: 'caller', approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: ctx, toolContext: { approval: 'refuse' } })"
  ]) {
    assert.deepEqual(statedApprovals(codeOf(call)), [REFUSE], call);
  }
  // What the check cannot read is unverified, never refused: a spread after
  // the key could override it.
  for (const call of [
    'toolRunner.execute(x, request)',
    "toolRunner.execute(x, { toolContext: ctx, args: { approval: 'refuse' } })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse', ...ctx } })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, ...rest })",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' }, toolContext: ctx })",
    'toolRunner.execute(x, { toolContext: { ...ctx } })',
    'toolRunner.execute(x, { ...rest })'
  ]) {
    assert.deepEqual(statedApprovals(codeOf(call)), [UNVERIFIED], call);
  }
  assert.deepEqual(statedApprovals(codeOf('toolRunner.execute(x)')), [UNSTATED]);
});

test('the check finds the end of a call past strings and comments', () => {
  // A parenthesis or brace in a string does not end the call: the spread after
  // the explicit toolContext could override it, so the call is unverified.
  assert.deepEqual(
    statedApprovals(
      codeOf(
        "toolRunner.execute(call, { toolId, toolDef, args, toolContext: { approval: 'refuse' }, note: '})', ...{ toolContext: { approval: 'caller' } } })"
      )
    ),
    [UNVERIFIED]
  );
  for (const note of ['"})"', '`})`', "'\\')'"]) {
    const call = `toolRunner.execute(x, { toolContext: { approval: 'refuse' }, note: ${note}, ...rest })`;
    assert.deepEqual(statedApprovals(codeOf(call)), [UNVERIFIED], call);
  }
  // A string or comment holding a parenthesis in a harmless place still reads the value.
  for (const call of [
    "toolRunner.execute(x, { toolId: '(', toolContext: { origin: ')', approval: 'caller' } })",
    "toolRunner.execute(x, { toolId: `)`, toolContext: { approval: 'caller' } })",
    "toolRunner.execute(x, { toolId: `a-${f(')')}`, toolContext: { approval: 'caller' } })",
    "toolRunner.execute(x, { toolId: /\\)/.source, toolContext: { approval: 'caller' } })",
    "toolRunner.execute(x, { /* ) */ toolContext: { approval: 'caller' } // )\n })",
    "toolRunner.execute(x, { url: 'http://a', toolContext: { approval: 'caller' } })"
  ]) {
    assert.deepEqual(statedApprovals(codeOf(call)), ["'caller'"], call);
  }
  // A call that does not end in the code is unverified, never refused.
  for (const call of [
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } }",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } }, ')",
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } }, `${a})`"
  ]) {
    assert.deepEqual(statedApprovals(codeOf(call)), [UNVERIFIED], call);
  }
  // A toolContext that is no single object literal, or an approval built by a
  // template substitution, is unverified.
  for (const call of [
    "toolRunner.execute(x, { toolContext: { approval: 'refuse' } || ctx })",
    'toolRunner.execute(x, { toolContext: { approval: `${a}` } })'
  ]) {
    assert.deepEqual(statedApprovals(codeOf(call)), [UNVERIFIED], call);
  }
});
