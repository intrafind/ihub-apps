// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the architecture guards share: the server's own source files and their
 * code without comments, and an allow-list format whose every entry gives its
 * reason.
 *
 * A guard scans a root (the server directory, or the directory of a scratch
 * fixture in its own test) and reports the files whose code makes a call the
 * guard forbids, by the name of the rule. An allow-list entry names a file and
 * the rules it may break; a listed file that no longer breaks one of them is
 * reported too, so the list never outlives what it excuses.
 *
 * @module tests/architecture/sourceScan
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import { byCodeUnit } from '../golden/byCodeUnit.js';

/** The server directory. */
export const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Directories never scanned: dependencies, tests, shipped content. */
const SKIPPED_DIRS = new Set(['node_modules', 'tests', 'defaults']);

/**
 * The JavaScript files under `dir`, as paths relative to `root` with `/`.
 *
 * @param {string} root
 * @param {Object} [options]
 * @param {string[]} [options.under] - only these directories of the root (relative)
 * @param {string[]} [options.skip] - further directories (relative to the root) to leave out
 * @returns {Promise<string[]>} sorted
 */
export async function sourceFiles(root, { under = ['.'], skip = [] } = {}) {
  const skipped = new Set(skip.map(dir => path.normalize(dir)));
  const files = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name) || skipped.has(path.normalize(rel))) continue;
        await walk(full);
      } else if (/\.(c|m)?js$/.test(entry.name)) {
        files.push(rel.split(path.sep).join('/'));
      }
    }
  }
  for (const dir of under) await walk(path.join(root, dir));
  return files.sort(byCodeUnit);
}

/**
 * How acorn reads a file: the module or script grammar by its extension, with
 * a leading `#!` line allowed.
 *
 * @param {string} [sourceType='module'] - `module` or `script`
 * @returns {Object} acorn options
 */
export function acornOptions(sourceType = 'module') {
  return { ecmaVersion: 'latest', sourceType, allowHashBang: true };
}

/**
 * The grammar a file is read with: `script` for `.cjs`, `module` otherwise.
 *
 * @param {string} rel
 * @returns {'module'|'script'}
 */
export function sourceTypeOf(rel) {
  return rel.endsWith('.cjs') ? 'script' : 'module';
}

/**
 * The source without its comments, so a doc comment never counts. acorn's
 * parser finds the comments, so a `//` or `/*` inside a string, a template
 * literal or a regular expression is not one, and a `/` is told apart as a
 * division or a regular expression by the grammar, not by a guess from the
 * token before it (the tokenizer alone guesses, and can guess wrong).
 * Everything else is copied through unchanged; a line comment is dropped (its
 * line break stays), a block comment becomes one space plus the line
 * terminators it held, so tokens stay apart, a statement that a line break
 * ends stays ended, and lines keep their numbers.
 *
 * Source acorn cannot parse throws: a file the guards cannot read fails
 * them instead of being scanned wrongly.
 *
 * @param {string} source
 * @param {Object} [options]
 * @param {'module'|'script'} [options.sourceType='module']
 * @returns {string}
 */
export function codeOf(source, { sourceType = 'module' } = {}) {
  const comments = [];
  acorn.parse(source, {
    ...acornOptions(sourceType),
    // Fragments such as a module's top-level `return` or `await` still parse.
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    onComment: (block, _text, start, end) => comments.push({ block, start, end })
  });
  let out = '';
  let from = 0;
  for (const { block, start, end } of comments) {
    out += source.slice(from, start);
    // Every line terminator stays (LF, CR, U+2028, U+2029): it can end a statement.
    if (block) out += ' ' + source.slice(start, end).replace(/[^\n\r\u2028\u2029]/g, '');
    from = end;
  }
  return out + source.slice(from);
}

/** The parts of a node that are not child nodes. */
const NOT_CHILDREN = new Set(['type', 'start', 'end', 'loc', 'range']);

/**
 * The child nodes of an AST node, in source order. A generic walk: no
 * dependency beyond acorn, and nothing of the tree is skipped.
 *
 * @param {Object} node
 * @returns {Object[]}
 */
export function childrenOf(node) {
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
 * Whether any node of the tree (the root included) matches.
 *
 * @param {Object} node
 * @param {(node: Object) => boolean} matches
 * @returns {boolean}
 */
export function someNode(node, matches) {
  return matches(node) || childrenOf(node).some(child => someNode(child, matches));
}

/** The tree of the last code a rule asked for (null before the first): the rules of one file share it. */
let parsed = null;

/**
 * The tree of the code. Code acorn cannot parse throws, so the file fails the
 * guard with its path ({@link scan}) instead of passing unread.
 *
 * @param {string} code - without comments ({@link codeOf})
 * @param {'module'|'script'} [sourceType='module']
 * @returns {Object} acorn Program
 */
export function treeOf(code, sourceType = 'module') {
  if (!parsed || parsed.code !== code || parsed.sourceType !== sourceType) {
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
 * The rules a piece of code breaks.
 *
 * @param {string} code - without comments ({@link codeOf})
 * @param {Object<string, (code: string, context: Object) => boolean>} rules - name → whether
 *   the code breaks it
 * @param {Object} [context] - what a rule may need besides the code: `sourceType`
 * @returns {string[]} the names, sorted
 */
export function brokenRules(code, rules, context = {}) {
  return Object.entries(rules)
    .filter(([, breaks]) => breaks(code, context))
    .map(([name]) => name)
    .sort(byCodeUnit);
}

/**
 * Every file under the root that breaks a rule, with the rules it breaks. A
 * file that cannot be read as JavaScript fails the scan with its path.
 *
 * @param {string} root
 * @param {Object<string, Function>} rules
 * @param {Object} [options] - see {@link sourceFiles}; `exclude(rel)` leaves a file out
 * @returns {Promise<Map<string, string[]>>}
 */
export async function scan(root, rules, { exclude = () => false, ...options } = {}) {
  const found = new Map();
  for (const rel of await sourceFiles(root, options)) {
    if (exclude(rel)) continue;
    const source = await fs.readFile(path.join(root, rel), 'utf8');
    const context = { sourceType: sourceTypeOf(rel) };
    let broken;
    try {
      broken = brokenRules(codeOf(source, context), rules, context);
    } catch (error) {
      throw new Error(`${rel} cannot be scanned: ${error.message}`, { cause: error });
    }
    if (broken.length > 0) found.set(rel, broken);
  }
  return found;
}

/**
 * What a scan found that the allow-list does not excuse, and the entries that
 * excuse more than the file does.
 *
 * @param {Map<string, string[]>} found - {@link scan}
 * @param {Array<{path: string, rules: string[]}>} entries
 * @returns {{unlisted: string[], stale: string[]}} `<path>: <rule>` lines, sorted
 */
export function compareWithAllowList(found, entries) {
  const allowed = new Map(entries.map(entry => [entry.path, new Set(entry.rules)]));
  const unlisted = [];
  for (const [rel, rules] of found) {
    for (const rule of rules) if (!allowed.get(rel)?.has(rule)) unlisted.push(`${rel}: ${rule}`);
  }
  const stale = [];
  for (const entry of entries) {
    const rules = found.get(entry.path) || [];
    for (const rule of entry.rules) if (!rules.includes(rule)) stale.push(`${entry.path}: ${rule}`);
  }
  return { unlisted: unlisted.sort(byCodeUnit), stale: stale.sort(byCodeUnit) };
}

/**
 * What is wrong with the entries of an allow-list: an array (empty once the
 * last exception is gone) whose every entry names a file once, the rules it
 * may break (known ones), a reason, and the issue that removes it
 * (`#<number>`) or, where `removal` is null, a reason that says why it stays.
 *
 * @param {Array<Object>} entries
 * @param {string[]} knownRules
 * @param {Object} [options]
 * @param {boolean} [options.removalRequired=true]
 * @returns {string[]}
 */
export function allowListProblems(entries, knownRules, { removalRequired = true } = {}) {
  const problems = [];
  const seen = new Set();
  if (!Array.isArray(entries)) return ['the allow-list has no entries array'];
  for (const entry of entries) {
    const name = typeof entry?.path === 'string' ? entry.path : JSON.stringify(entry);
    if (typeof entry?.path !== 'string') problems.push(`${name}: a path`);
    if (seen.has(entry.path)) problems.push(`${name} is listed twice`);
    seen.add(entry.path);
    if (!Array.isArray(entry.rules) || entry.rules.length === 0) {
      problems.push(`${name}: the rules it may break`);
    } else {
      for (const rule of entry.rules) {
        if (!knownRules.includes(rule)) problems.push(`${name}: unknown rule ${rule}`);
      }
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length <= 20) {
      problems.push(`${name}: a reason`);
    }
    const removal = entry.removal ?? null;
    if (removal === null ? removalRequired : !/^#\d+$/.test(String(removal))) {
      problems.push(`${name}: the removal issue (#<number>)`);
    }
  }
  return problems;
}
