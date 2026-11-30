// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The trust rules of a run (#3785) hold in code:
 *
 * - Only a person's input speaks with the person's voice. Anywhere on the
 *   server, a `role: 'user'` message is built only in
 *   `services/run/assemble/` (where every event enters a run,
 *   `assemble/dataFrame.js`), in `services/loop/steering.js` (a steer, a
 *   person's event), and in the files of `userMessageAllowList.json`, each
 *   with its reason. The whole server is scanned, so a later producer (a
 *   sub-agent's report under `services/delegation/`, a handoff or a webhook
 *   trigger under `services/agents/`, a follow-up under `tools/`) that builds
 *   a user message by hand fails here, wherever its file lives.
 * - A person's envelope is made only where the person's event is received or
 *   rendered: `personEnvelope(` is called in `services/loop/steerMessage.js`
 *   (the steer of the human-events route and of the messages route's
 *   `onBusy`) and `services/loop/steering.js`, and
 *   `personMessage(` only in `services/run/assemble/` and
 *   `services/loop/steering.js`.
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

/** Where a user message may be built. */
const MAY_BUILD_USER_MESSAGES = rel =>
  rel.startsWith('services/run/assemble/') || rel === 'services/loop/steering.js';

/** A property `role` set to the literal `user`, in any quoting. */
const USER_ROLE = /(?:^|[{,\s])['"`]?role['"`]?\s*:\s*['"`]user['"`]/m;

/** The rules of this guard. */
export const RULES = Object.freeze({ 'role user': code => USER_ROLE.test(code) });

/**
 * A rule that the code calls `name(`, never counting its definition.
 *
 * @param {string} name
 * @returns {(code: string) => boolean}
 */
function callsOf(name) {
  const call = new RegExp(String.raw`(?<![\w$])${name}\s*\(`, 'g');
  return code => {
    for (const match of code.matchAll(call)) {
      const before = code.slice(Math.max(0, match.index - 20), match.index);
      if (!/function\s*$/.test(before)) return true;
    }
    return false;
  };
}

/** Whether the code calls `markRunTainted(` anywhere but in its own definition. */
export const callsMarkRunTainted = callsOf('markRunTainted');
const callsPersonEnvelope = callsOf('personEnvelope');
const callsPersonMessage = callsOf('personMessage');

const scanUserMessages = root => scan(root, RULES, { exclude: MAY_BUILD_USER_MESSAGES });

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

test('a person envelope is made only by the steer of a message and the steering', async () => {
  const found = await scan(SERVER_ROOT, {
    personEnvelope: callsPersonEnvelope,
    personMessage: callsPersonMessage
  });
  assert.deepEqual(Object.fromEntries(found), {
    // The human-events route and the messages route (onBusy) send through it.
    'services/loop/steerMessage.js': ['personEnvelope'],
    'services/loop/steering.js': ['personEnvelope', 'personMessage'],
    'services/run/assemble/dataFrame.js': ['personMessage']
  });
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
  // A report, a handoff and a follow-up that speak with the person's voice:
  // forbidden, wherever their files live.
  await write(
    'services/run/delegation/report.js',
    "export const wake = report => ({ role: 'user', content: report.text });\n"
  );
  await write(
    'services/delegation/childRun.js',
    "export const wake = (messages, report) => messages.push({ role: 'user', content: report.text });\n"
  );
  await write(
    'services/agents/handoff.js',
    "export const m = handoff => ({ role: 'user', content: handoff.text });\n"
  );
  await write(
    'tools/followUpTools.js',
    "export const m = followUp => ({ role: 'user', content: followUp.text });\n"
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
  // Listed with its reason: allowed.
  await write(
    'services/chat/scratch.js',
    "export const m = t => ({ role: 'user', content: t });\n"
  );
  await write('services/loop/scratchTaint.js', 'markRunTainted(run);\n');
  const found = await scanUserMessages(root);
  assert.deepEqual(
    compareWithAllowList(found, [{ path: 'services/chat/scratch.js', rules: ['role user'] }])
      .unlisted,
    [
      'services/agents/handoff.js: role user',
      'services/delegation/childRun.js: role user',
      'services/run/delegation/report.js: role user',
      'tools/followUpTools.js: role user'
    ]
  );
  const tainting = await scan(root, { markRunTainted: callsMarkRunTainted });
  assert.deepEqual([...tainting.keys()], ['services/loop/scratchTaint.js']);
});
