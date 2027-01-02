// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Migration V303: the shipped Chat app gets new instructions, an edited one stays. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  up,
  precondition,
  version,
  PROMPT_UPDATES
} from '../migrations/V303__chat_app_answer_instructions.js';

const FILE = 'apps/chat.json';

function contextWith(files) {
  const writes = [];
  return {
    files,
    writes,
    fileExists: async path => path in files,
    readJson: async path => structuredClone(files[path]),
    writeJson: async (path, data) => {
      writes.push(path);
      files[path] = data;
    },
    log: () => {}
  };
}

test('needs the Chat app', async () => {
  assert.equal(version, '303');
  assert.equal(await precondition(contextWith({})), false);
  assert.equal(await precondition(contextWith({ [FILE]: {} })), true);
});

test('writes what a fresh install gets', async () => {
  const shipped = JSON.parse(
    await readFile(new URL('../defaults/apps/chat.json', import.meta.url), 'utf8')
  );
  const { en, de } = PROMPT_UPDATES;
  const ctx = contextWith({ [FILE]: { id: 'chat', system: { en: en.from, de: de.from } } });
  await up(ctx);
  assert.deepEqual(ctx.files[FILE], { id: 'chat', system: shipped.system });
  await up(ctx);
  assert.equal(ctx.writes.length, 1, 'a second run changes nothing');
});

test('leaves a text an admin changed, language by language', async () => {
  const ctx = contextWith({
    [FILE]: { system: { en: 'Our own text.', de: PROMPT_UPDATES.de.from } }
  });
  await up(ctx);
  assert.deepEqual(ctx.files[FILE].system, { en: 'Our own text.', de: PROMPT_UPDATES.de.to });

  const own = contextWith({ [FILE]: { system: 'One text for all.' } });
  await up(own);
  assert.equal(own.writes.length, 0);
});
