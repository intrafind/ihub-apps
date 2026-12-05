// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Guard: `userLogFields()` (and `actorLogFields()` / `systemActorFields()`,
 * built on the same rule) feeds log lines and nothing else.
 *
 * It returns `{ 'user.hash': … }` or nothing unless the mode is `clear`, so
 * spread into an object that is not a log entry it silently drops the user id
 * from real data. The migration of the log call sites did that twice: the OAuth
 * consent ticket lost the user it is bound to (`issueConsentTicket`), and a
 * finished inbox item recorded `system` as its author (`writeInboxLocked`).
 *
 * The rule: inside one function, the nearest call around a `userLogFields()`
 * call is a log call (`<…logger|log>.<level>(…)`), or there is none (a helper
 * that builds log fields and returns or stores them, such as `ntlmLogFields`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import * as acorn from 'acorn';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIPPED_DIRS = new Set(['node_modules', 'tests', '__tests__', 'coverage']);
/** The logger itself merges the fields into the entry it is writing. */
const EXEMPT_FILES = new Set([path.join(SERVER_DIR, 'utils', 'logger.js')]);
const LEVELS = new Set(['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly']);
/** The helpers of `telemetry/identity.js` that build log fields only. */
const LOG_FIELD_HELPERS = new Set(['userLogFields', 'actorLogFields', 'systemActorFields']);
const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression'
]);

function serverSourceFiles(dir = SERVER_DIR, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) serverSourceFiles(full, out);
    else if (/\.(?:js|mjs)$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) out.push(full);
  }
  return out;
}

function receiverName(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'ThisExpression') return 'this';
  if (node.type === 'MemberExpression' && !node.computed) return node.property.name;
  return '';
}

function isLogCall(call) {
  const { callee } = call;
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    LEVELS.has(callee.property.name) &&
    /(?:[lL]ogger|^log)$/.test(receiverName(callee.object))
  );
}

/** Lines of log-field helper calls whose nearest enclosing call is not a log call. */
export function findMisusedUserLogFields(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  const hits = [];
  const walk = (node, parents) => {
    if (!node || typeof node.type !== 'string') return;
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      LOG_FIELD_HELPERS.has(node.callee.name)
    ) {
      let enclosing = null;
      for (let i = parents.length - 1; i >= 0; i--) {
        const parent = parents[i];
        if (FUNCTION_TYPES.has(parent.type)) break;
        if (parent.type === 'CallExpression' || parent.type === 'NewExpression') {
          enclosing = parent;
          break;
        }
      }
      if (enclosing && !(enclosing.type === 'CallExpression' && isLogCall(enclosing))) {
        hits.push(node.loc.start.line);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc') continue;
      if (Array.isArray(value)) value.forEach(child => walk(child, [...parents, node]));
      else if (value && typeof value === 'object') walk(value, [...parents, node]);
    }
  };
  walk(ast, []);
  return hits;
}

describe('the userLogFields placement scanner', () => {
  test('Given userLogFields spread into a log call, When scanned, Then nothing is reported', () => {
    const source = "logger.info('x', { component: 'A', ...userLogFields(id) });";
    expect(findMisusedUserLogFields(source)).toEqual([]);
  });

  test('Given userLogFields spread into a this.logger call, When scanned, Then nothing is reported', () => {
    const source = "class A { f() { this.logger.warn('x', { ...userLogFields(id, 'target') }); } }";
    expect(findMisusedUserLogFields(source)).toEqual([]);
  });

  test('Given a helper that returns log fields, When scanned, Then nothing is reported', () => {
    const source = 'function fields(n) {\n  return { a: 1, ...userLogFields(n.user) };\n}';
    expect(findMisusedUserLogFields(source)).toEqual([]);
  });

  test('Given userLogFields spread into the arguments of a data call, When scanned, Then its line is reported', () => {
    const source = [
      'const ticket = issueConsentTicket({',
      '  clientId,',
      '  ...userLogFields(currentUser.sub)',
      '});'
    ].join('\n');
    expect(findMisusedUserLogFields(source)).toEqual([3]);
  });

  test('Given actorLogFields spread into the arguments of a data call, When scanned, Then its line is reported', () => {
    const source = "await writeInbox(id, { body, ...actorLogFields(updatedBy, 'author') });";
    expect(findMisusedUserLogFields(source)).toEqual([1]);
  });
});

describe('server sources', () => {
  test('Given every server source file, When scanned, Then userLogFields only feeds log calls', () => {
    const files = serverSourceFiles().filter(file => !EXEMPT_FILES.has(file));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.flatMap(file =>
      findMisusedUserLogFields(fs.readFileSync(file, 'utf8')).map(
        line => `server/${path.relative(SERVER_DIR, file)}:${line}`
      )
    );
    expect(offenders).toEqual([]);
  });
});
