// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The trust rules of a run (#3785) hold in code:
 *
 * - Only a person's input speaks with the person's voice. Under
 *   `server/services/run/` and `server/services/loop/`, a `role: 'user'`
 *   message is built only in `services/run/assemble/` (where every event
 *   enters a run, `assemble/dataFrame.js`) and in `services/loop/steering.js`
 *   (a steer, a person's event), and in the files of
 *   `userMessageAllowList.json`, each with its reason. A later producer (a
 *   report, a follow-up, a webhook call) that builds a user message by hand
 *   fails here.
 * - Only the tool runner marks a run tainted: `markRunTainted(` is called in
 *   `services/run/ToolRunner.js` and nowhere else on the server.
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
  scan
} from './sourceScan.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const allowList = JSON.parse(
  await fs.readFile(path.join(here, 'userMessageAllowList.json'), 'utf8')
);

/** The directories whose messages feed a run, relative to the server directory. */
export const GUARDED_DIRS = Object.freeze(['services/run', 'services/loop']);

/** Where a user message may be built. */
const MAY_BUILD_USER_MESSAGES = rel =>
  rel.startsWith('services/run/assemble/') || rel === 'services/loop/steering.js';

/** A property `role` set to the literal `user`, in any quoting. */
const USER_ROLE = /(?:^|[{,\s])['"`]?role['"`]?\s*:\s*['"`]user['"`]/m;

/** The rules of this guard. */
export const RULES = Object.freeze({ 'role user': code => USER_ROLE.test(code) });

/** A call of `markRunTainted(`, never its definition. */
const MARK_TAINTED = /(?<![\w$])markRunTainted\s*\(/g;

/** Whether the code calls `markRunTainted(` anywhere but in its own definition. */
export function callsMarkRunTainted(code) {
  for (const match of code.matchAll(MARK_TAINTED)) {
    const before = code.slice(Math.max(0, match.index - 20), match.index);
    if (!/function\s*$/.test(before)) return true;
  }
  return false;
}

const scanUserMessages = root =>
  scan(root, RULES, { under: GUARDED_DIRS, exclude: MAY_BUILD_USER_MESSAGES });

test('every entry of the allow-list gives its rule and its reason', () => {
  assert.deepEqual(
    allowListProblems(allowList.entries, Object.keys(RULES), { removalRequired: false }),
    []
  );
});

test("a role 'user' message is built only where an event enters a run", async () => {
  const { unlisted, stale } = compareWithAllowList(
    await scanUserMessages(SERVER_ROOT),
    allowList.entries
  );
  assert.deepEqual(
    unlisted,
    [],
    'build the message through services/run/assemble/dataFrame.js, or list the file in userMessageAllowList.json with its reason'
  );
  assert.deepEqual(stale, [], 'listed files that no longer build one');
});

test('only the tool runner marks a run tainted', async () => {
  const found = await scan(SERVER_ROOT, { markRunTainted: callsMarkRunTainted });
  assert.deepEqual([...found.keys()], ['services/run/ToolRunner.js']);
});

test('the check sees a user message in any quoting, and not a comparison or a mention', () => {
  const breaks = source => RULES['role user'](codeOf(source));
  assert.equal(breaks("messages.push({ role: 'user', content: text });"), true);
  assert.equal(breaks('const m = { "role": "user", content };'), true);
  assert.equal(breaks('const m = {\n  role: `user`,\n  content\n};'), true);
  assert.equal(breaks("if (message.role === 'user') count++;"), false);
  assert.equal(breaks("// appends a { role: 'user' } message"), false);
  assert.equal(breaks("const m = { role: 'assistant', content };"), false);
  assert.equal(callsMarkRunTainted(codeOf('markRunTainted(run);')), true);
  assert.equal(callsMarkRunTainted(codeOf('export function markRunTainted(context) {}')), false);
});

test('a hand-built user message in a scratch file fails the guard (negative fixture)', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-arch-trust-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (rel, source) => {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), source);
  };
  // A report that speaks with the person's voice: forbidden.
  await write(
    'services/run/delegation/report.js',
    "export const wake = report => ({ role: 'user', content: report.text });\n"
  );
  // Where events enter a run, and a steer: allowed.
  await write(
    'services/run/assemble/scratch.js',
    "export const m = text => ({ role: 'user', content: text });\n"
  );
  await write(
    'services/loop/steering.js',
    "export const s = t => ({ role: 'user', content: t });\n"
  );
  // Outside the guarded directories: not this guard's business.
  await write(
    'services/chat/scratch.js',
    "export const m = t => ({ role: 'user', content: t });\n"
  );
  await write('services/loop/scratchTaint.js', 'markRunTainted(run);\n');
  const found = await scanUserMessages(root);
  assert.deepEqual(compareWithAllowList(found, []).unlisted, [
    'services/run/delegation/report.js: role user'
  ]);
  const tainting = await scan(root, { markRunTainted: callsMarkRunTainted });
  assert.deepEqual([...tainting.keys()], ['services/loop/scratchTaint.js']);
});
