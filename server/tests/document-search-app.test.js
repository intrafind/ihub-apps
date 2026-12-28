// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The app type `document-search` (iFinder's own search page): nobody gets the
 * app while the search page is off, and then only signed-in people whose
 * groups grant both the app and iFinder.
 */
import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import configCache from '../configCache.js';
import {
  getIntegrationStatus,
  missingAppIntegrations,
  IFINDER_SEARCH_PAGE_KEY
} from '../integrationRegistry.js';
import { appConfigSchema } from '../validators/appConfigSchema.js';

const APP = { id: 'document-search', type: 'document-search', enabled: true };
const APPS = [{ id: 'chat', enabled: true }, APP];

const ifinder = (searchUiEnabled, enabled = true) => ({
  id: 'ifinder',
  definition: 'com.intrafind/ifinder',
  enabled,
  values: { baseUrl: 'https://ifinder.example.com', searchUiEnabled }
});

function serve(installed) {
  mock.method(configCache, 'get', key => {
    if (key === 'config/apps.json') return { data: APPS, etag: '"apps-etag"' };
    if (key === 'config/integrations.json') return { data: { installed } };
    return null;
  });
}

const user = (integrations, apps = ['*'], id = 'u1') => ({
  id,
  permissions: { apps: new Set(apps), integrations: new Set(integrations) }
});

const idsFor = async who => (await configCache.getAppsForUser(who, {})).data.map(app => app.id);

afterEach(() => mock.restoreAll());

describe('an app of type document-search', () => {
  it('ships as a valid app', async () => {
    const shipped = JSON.parse(
      await fs.readFile(new URL('../defaults/apps/document-search.json', import.meta.url), 'utf8')
    );
    assert.equal(shipped.type, 'document-search');
    const result = appConfigSchema.safeParse(shipped);
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  });

  it('needs iFinder and its search page', () => {
    const missing = installed => missingAppIntegrations(APP, { installedIntegrations: installed });
    assert.deepEqual(missing([]), ['ifinder']);
    assert.deepEqual(missing([ifinder(true, false)]), ['ifinder']);
    assert.deepEqual(missing([ifinder(false)]), [IFINDER_SEARCH_PAGE_KEY]);
    assert.deepEqual(missing([ifinder(true)]), []);
  });

  it('is told apart from iFinder in the integration status', () => {
    const status = getIntegrationStatus({ installedIntegrations: [ifinder(false)] });
    assert.equal(status.ifinder, true);
    assert.equal(status[IFINDER_SEARCH_PAGE_KEY], false);
    assert.equal(IFINDER_SEARCH_PAGE_KEY in getIntegrationStatus({}), false);
  });

  it('is listed only while the search page is on', async () => {
    serve([ifinder(false)]);
    assert.deepEqual(await idsFor(user(['*'])), ['chat']);
    mock.restoreAll();
    serve([ifinder(true)]);
    assert.deepEqual(await idsFor(user(['*'])), ['chat', 'document-search']);
  });

  it('is listed only for signed-in people whose groups grant the app and iFinder', async () => {
    serve([ifinder(true)]);
    assert.deepEqual(await idsFor(user(['ifinder'])), ['chat', 'document-search']);
    assert.deepEqual(await idsFor(user(['jira'])), ['chat']);
    assert.deepEqual(await idsFor(user(['ifinder'], ['chat'])), ['chat']);
    assert.deepEqual(await idsFor(user(['*'], ['*'], 'anonymous')), ['chat']);
  });

  it('gives a list without the app its own ETag', async () => {
    serve([ifinder(true)]);
    const all = await configCache.getAppsForUser(user(['*']), {});
    const without = await configCache.getAppsForUser(user([]), {});
    assert.notEqual(all.etag, without.etag);
  });
});
