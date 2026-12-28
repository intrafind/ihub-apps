// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V296 specs — the "Document search" app, and its grant to every
 * group that could open iFinder's search page before.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { up, precondition, version } from '../migrations/V296__add_document_search_app.js';

const APP_FILE = 'apps/document-search.json';
const APP = { id: 'document-search', type: 'document-search' };

function makeCtx(files) {
  const writes = [];
  return {
    files,
    writes,
    fileExists: async file => Object.hasOwn(files, file),
    readJson: async file => structuredClone(files[file]),
    readDefaultJson: async () => structuredClone(APP),
    writeJson: async (file, data) => {
      writes.push(file);
      files[file] = data;
    },
    log: () => {}
  };
}

const integrations = searchUiEnabled => ({
  installed: [{ id: 'ifinder', definition: 'com.intrafind/ifinder', values: { searchUiEnabled } }]
});
const groups = () => ({
  groups: {
    users: { permissions: { apps: ['*'], integrations: ['*'] } },
    legal: { permissions: { apps: ['chat'], integrations: ['ifinder'] } },
    noList: { permissions: { integrations: ['com.intrafind/ifinder'] } },
    heir: { inherits: ['users'], permissions: { apps: [], integrations: ['*'] } },
    sales: { permissions: { apps: ['chat'], integrations: ['jira'] } }
  }
});

describe('V296 add_document_search_app', () => {
  it('is version 296 and leaves an app of that ID alone', async () => {
    assert.equal(version, '296');
    assert.equal(await precondition(makeCtx({ [APP_FILE]: {} })), false);
    assert.equal(await precondition(makeCtx({})), true);
  });

  it('only adds the app while the search page is off', async () => {
    for (const files of [
      { 'config/groups.json': groups() },
      { 'config/groups.json': groups(), 'config/integrations.json': integrations(false) }
    ]) {
      const ctx = makeCtx(files);
      await up(ctx);
      assert.deepEqual(ctx.writes, [APP_FILE]);
      assert.deepEqual(ctx.files[APP_FILE], APP);
    }
  });

  it('grants the app to the groups that could open the page', async () => {
    const ctx = makeCtx({
      'config/groups.json': groups(),
      'config/integrations.json': integrations(true)
    });
    await up(ctx);
    const after = ctx.files['config/groups.json'].groups;
    assert.deepEqual(after.users.permissions.apps, ['*']);
    assert.deepEqual(after.legal.permissions.apps, ['chat', 'document-search']);
    assert.deepEqual(after.noList.permissions.apps, ['document-search']);
    assert.deepEqual(after.heir.permissions.apps, [], 'inherits every app');
    assert.deepEqual(after.sales.permissions.apps, ['chat'], 'never had iFinder');
  });

  it('runs again after the groups could not be written', async () => {
    const ctx = makeCtx({
      'config/groups.json': groups(),
      'config/integrations.json': integrations(true)
    });
    const { writeJson } = ctx;
    ctx.writeJson = async () => {
      throw new Error('disk full');
    };
    await assert.rejects(up(ctx), /disk full/);
    assert.equal(await precondition(ctx), true);

    ctx.writeJson = writeJson;
    await up(ctx);
    const after = ctx.files['config/groups.json'].groups;
    assert.deepEqual(after.legal.permissions.apps, ['chat', 'document-search']);
    assert.deepEqual(ctx.files[APP_FILE], APP);
  });
});
