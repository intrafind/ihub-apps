// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V284 specs — the draw.io editor setting for chat files.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { up, precondition, version } from '../migrations/V284__add_artifact_diagram_editor.js';
import { setDefault } from '../migrations/utils.js';

function fakeCtx(files) {
  const logs = [];
  return {
    files,
    logs,
    fileExists: async p => p in files,
    readJson: async p => JSON.parse(JSON.stringify(files[p])),
    writeJson: async (p, d) => {
      files[p] = d;
    },
    setDefault,
    log: m => logs.push(m),
    warn: m => logs.push(m)
  };
}

test('version is 284', () => {
  assert.equal(version, '284');
});

test('precondition is false when platform.json does not exist', async () => {
  assert.equal(await precondition(fakeCtx({})), false);
  assert.equal(await precondition(fakeCtx({ 'config/platform.json': {} })), true);
});

test('adds the editor beside the existing artifact settings', async () => {
  const ctx = fakeCtx({
    'config/platform.json': { artifacts: { enabled: true, libraryKit: { enabled: true } } }
  });
  await up(ctx);
  assert.deepEqual(ctx.files['config/platform.json'].artifacts, {
    enabled: true,
    libraryKit: { enabled: true },
    diagramEditor: { enabled: true, url: 'https://embed.diagrams.net/' }
  });
});

test('keeps an editor an installation already set', async () => {
  const ctx = fakeCtx({
    'config/platform.json': {
      artifacts: { diagramEditor: { enabled: false, url: 'https://drawio.example.com/' } }
    }
  });
  await up(ctx);
  assert.deepEqual(ctx.files['config/platform.json'].artifacts.diagramEditor, {
    enabled: false,
    url: 'https://drawio.example.com/'
  });
});
