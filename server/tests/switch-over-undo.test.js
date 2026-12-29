// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an import of a switch-over takes back, and what it refuses beforehand.
 *
 * Pinned here: an assistant that fails leaves nothing behind, neither its parts nor a permission
 * nor lines of the report; what cannot be removed is named, tried again, and never forgotten or
 * taken from somebody who uses it by now; importing again says what an earlier import left; and
 * only the person who uploaded an export, or a full administrator, deletes it.
 */
import { action, BASE, exported, gpt, startSwitchOverApi } from './helpers/switchOverApi.js';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import configStore from '../services/config/ConfigStore.js';
import integrationBuilderService from '../services/integrations/builder/IntegrationBuilderService.js';
import integrationRegistry from '../services/integrations/definitions/IntegrationRegistry.js';
import installedIntegrationService from '../services/integrations/InstalledIntegrationService.js';
import { getProjectService } from '../services/projects/ProjectService.js';
import { switchOverJobs } from '../services/switchOver/jobs.js';
import { switchOverStore } from '../services/switchOver/store.js';

const JSZip = createRequire(import.meta.url)('jszip');
const GROUPS = 'config/groups.json';

let api;
let env;
let call;
let created;
let importAll;
let reportOf;
let appOnDisk;

before(async () => {
  api = await startSwitchOverApi();
  ({ env, call, created, importAll, reportOf, appOnDisk } = api);
});

after(() => api.stop());

beforeEach(() => {
  mock.restoreAll();
  api.who = env.user('ada', ['admins']);
});

const view = async run => (await call('GET', `${BASE}/${run.id}`)).body;
const projectOf = id => getProjectService().repository.get(id);

/** Read the switch-over as the next minute would: recovery runs at most once in one. */
async function later(run) {
  switchOverJobs.recoveredAt = 0;
  return view(run);
}

/** The app of an assistant cannot be written: everything before it was made. */
function failTheApp(id) {
  const createJson = configStore.createJson.bind(configStore);
  mock.method(configStore, 'createJson', (file, ...rest) => {
    if (file === `apps/${id}.json`) throw new Error('disk full');
    return createJson(file, ...rest);
  });
}

const failing = message => () => Promise.reject(new Error(message));

describe('an import that fails and cannot be taken back at once', () => {
  it('names what is left, and removes it later', async () => {
    const run = await created(
      exported([gpt('g-1', 'Stuck', { files: ['a.txt'] })], { 'a.txt': 'x' })
    );
    failTheApp('stuck');
    const undo = mock.method(getProjectService(), 'deleteProject', failing('locked'));
    const [entry] = (await importAll(run)).assistants;
    assert.equal(entry.state, 'failed');
    assert.deepEqual(entry.leftovers, [{ type: 'project', id: 'stuck-files' }]);
    assert.deepEqual((await view(run)).leftovers, entry.leftovers);
    assert.ok(await projectOf('stuck-files'));

    // The export is the only place that knows of them: it stays until they are gone.
    const refused = await call('DELETE', `${BASE}/${run.id}`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.details.reason, 'leftovers');
    assert.match(refused.body.detail, /project "stuck-files"/);

    undo.mock.restore();
    assert.deepEqual((await later(run)).leftovers, []);
    assert.equal(await projectOf('stuck-files'), null);
    assert.equal((await call('DELETE', `${BASE}/${run.id}`)).status, 204);
  });

  it('leaves alone what somebody uses by then', async () => {
    const run = await created(
      exported([gpt('g-1', 'Adopted', { files: ['a.txt'] })], { 'a.txt': 'x' })
    );
    failTheApp('adopted');
    const undo = mock.method(getProjectService(), 'deleteProject', failing('locked'));
    await importAll(run);
    mock.restoreAll();
    assert.equal(undo.mock.callCount(), 1);
    await configStore.createJson('apps/other.json', {
      id: 'other',
      name: { en: 'Other' },
      projects: [{ id: 'adopted-files' }]
    });
    await env.configCache.refreshAppsCache();
    assert.deepEqual((await later(run)).leftovers, []);
    assert.ok(await projectOf('adopted-files'));
  });

  it('removes a connection that was only half made, and goes on without it', async () => {
    const run = await created(
      exported([gpt('g-1', 'Halved', { tools: [action('halved.example.com', 'none')] })])
    );
    mock.method(installedIntegrationService, 'create', failing('no space'));
    const remove = mock.method(integrationRegistry, 'removeInstalled', failing('busy'));
    const [entry] = (await importAll(run)).assistants;
    assert.equal(entry.state, 'done', entry.error);
    assert.deepEqual(entry.integrationIds, []);
    const [left] = entry.leftovers;
    assert.equal(left.type, 'integration');
    assert.ok(integrationRegistry.get(`custom/${left.id}`));
    assert.ok((await reportOf(run)).some(({ why }) => /refused the connection/.test(why)));

    remove.mock.restore();
    assert.deepEqual((await later(run)).leftovers, []);
    assert.equal(integrationRegistry.get(`custom/${left.id}`), null);
  });

  it('puts the report back, also when it was written already', async () => {
    const run = await created(
      exported([gpt('g-1', 'Reported', { files: ['a.txt'] })], { 'a.txt': 'x' })
    );
    const before = await reportOf(run);
    const update = switchOverStore.update;
    let calls = 0;
    mock.method(switchOverStore, 'update', (...args) => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('gone')) : update(...args);
    });
    const [entry] = (await importAll(run)).assistants;
    assert.equal(entry.state, 'failed');
    assert.deepEqual(entry.leftovers, []);
    assert.deepEqual(await reportOf(run), before);
    assert.deepEqual((await view(run)).totals, run.totals);
    assert.equal(appOnDisk('reported'), undefined);
    assert.equal(await projectOf('reported-files'), null);
  });
});

describe('a content admin whose import fails', () => {
  const editors = async () => (await configStore.readJson(GROUPS)).groups.editors.permissions.apps;

  it('keeps no permission for the app that is gone', async () => {
    api.who = env.user('carl', ['editors']);
    const run = await created(exported([gpt('g-1', 'Granted')]));
    const before = await editors();
    const put = mock.method(switchOverStore, 'putContent', failing('gone'));
    let granted = null;
    put.mock.mockImplementationOnce(async () => {
      granted = await editors();
      throw new Error('gone');
    });
    const [entry] = (await importAll(run)).assistants;
    assert.equal(entry.state, 'failed');
    assert.ok(granted.includes('granted'));
    assert.deepEqual(await editors(), before);
    assert.equal(appOnDisk('granted'), undefined);
  });

  it('keeps one the group had before', async () => {
    api.who = env.user('carl', ['editors']);
    const run = await created(exported([gpt('g-1', 'Known')]));
    await configStore.updateJson(GROUPS, data => {
      data.groups.editors.permissions.apps.push('known');
      return data;
    });
    await env.configCache.refreshCacheEntry(GROUPS);
    mock.method(switchOverStore, 'putContent', failing('gone'));
    const [entry] = (await importAll(run)).assistants;
    assert.equal(entry.state, 'failed');
    assert.ok((await editors()).includes('known'));
  });

  it('takes the permission back later when the groups cannot be written', async () => {
    api.who = env.user('carl', ['editors']);
    const run = await created(exported([gpt('g-1', 'Slow groups')]));
    const updateJson = configStore.updateJson.bind(configStore);
    let writes = 0;
    mock.method(configStore, 'updateJson', (file, ...rest) => {
      if (file === GROUPS && (writes += 1) > 1) throw new Error('locked');
      return updateJson(file, ...rest);
    });
    mock.method(switchOverStore, 'putContent', failing('gone'));
    const [entry] = (await importAll(run)).assistants;
    assert.ok(entry.leftovers.some(({ type, id }) => type === 'app' && id === 'slow-groups'));
    assert.ok((await editors()).includes('slow-groups'));
    mock.restoreAll();
    assert.deepEqual((await later(run)).leftovers, []);
    assert.equal((await editors()).includes('slow-groups'), false);
  });
});

describe('importing again after the app was deleted', () => {
  it('says which project and connections of the first import are still there', async () => {
    const run = await created(
      exported(
        [gpt('g-1', 'Again', { files: ['a.txt'], tools: [action('again.example.com', 'none')] })],
        { 'a.txt': 'x' }
      )
    );
    const [first] = (await importAll(run)).assistants;
    assert.deepEqual(first.earlier, { projectIds: [], integrationIds: [] });
    await configStore.remove(`apps/${first.appId}.json`);
    await env.configCache.refreshAppsCache();
    const { imported } = (await view(run)).assistants[0];
    assert.equal(imported.appExists, false);
    const there = { projectIds: [first.projectId], integrationIds: first.integrationIds };
    assert.deepEqual(imported.stillThere, there);

    const [second] = (await importAll(run)).assistants;
    assert.equal(second.state, 'done', second.error);
    assert.notEqual(second.projectId, first.projectId);
    assert.deepEqual(second.earlier, there);
  });
});

describe('what an import refuses or cleans beforehand', () => {
  it('a model that cannot run the app', async () => {
    const models = env.configCache.getModels().data;
    env.configCache.setCacheEntry('config/models.json', [
      ...models,
      { ...models[0], id: 'no-tools', supportsTools: false }
    ]);
    const run = await created(
      exported([
        gpt('g-1', 'Tooled', { tools: [action('tooled.example.com', 'none')] }),
        gpt('g-2', 'Plain')
      ])
    );
    const stored = await switchOverStore.get(run.id);
    const content = await switchOverStore.content(stored);
    for (const assistant of content.assistants) assistant.model = 'old-model';
    await switchOverStore.putContent(stored, content);
    const [tooled, plain] = run.assistants;
    const start = assistants =>
      call('POST', `${BASE}/${run.id}/_import`, {
        assistants,
        models: { 'old-model': 'no-tools' }
      });
    const refused = await start([tooled.key]);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, 'VALIDATION_FAILED');
    assert.match(refused.body.detail, /"no-tools" cannot run "Tooled"/);
    const { job } = await api.finished(await start([plain.key]));
    assert.equal(appOnDisk(job.assistants[0].appId).preferredModel, 'no-tools');
  });

  it('a file name that becomes a variable of the server only when it is cleaned', async t => {
    const NAME = 'SWITCH_OVER_NAME_SECRET';
    process.env[NAME] = 'invented-value';
    t.after(() => delete process.env[NAME]);
    const name = `a $\u0001{${NAME}}.txt`;
    const zip = new JSZip();
    const files = exported([gpt('g-1', 'Cleaned', { files: [name] })]);
    zip.file('gpts.json', files['gpts.json']);
    zip.file(name, 'x');
    const run = await created({ 'e.zip': await zip.generateAsync({ type: 'uint8array' }) });
    const [{ projectId, state, error }] = (await importAll(run)).assistants;
    assert.equal(state, 'done', error);
    await env.configCache.refresh('config/projects.json');
    const project = env.configCache.getProjects(true).data.find(({ id }) => id === projectId);
    assert.equal(project.items.length, 1);
    assert.equal(JSON.stringify(project).includes('invented-value'), false);
  });

  it('the title of a document that names a variable of the server', async t => {
    const NAME = 'SWITCH_OVER_TITLE_SECRET';
    process.env[NAME] = 'invented-value';
    t.after(() => delete process.env[NAME]);
    const run = await created(
      exported([gpt('g-1', 'Titled', { files: ['a.md'] })], {
        'a.md': `# About \${${NAME}}\n\nAll of \${${NAME}} in one place, for everybody who asks.\n`
      })
    );
    const [{ projectId, state, error }] = (await importAll(run)).assistants;
    assert.equal(state, 'done', error);
    await env.configCache.refresh('config/projects.json');
    const project = env.configCache.getProjects(true).data.find(({ id }) => id === projectId);
    assert.match(project.items[0].title, /^About/);
    assert.equal(JSON.stringify(project).includes('invented-value'), false);
  });

  it('a connection called like a method of every object has no credential', async () => {
    const run = await created(
      exported([gpt('g-1', 'Ctor', { tools: [action('constructor', 'none')] })])
    );
    const [{ integrationIds, state }] = (await importAll(run)).assistants;
    assert.equal(state, 'done');
    assert.deepEqual(integrationIds, ['constructor']);
    assert.equal(installedIntegrationService.get('constructor').auth.mode, 'none');
    await integrationBuilderService.remove('constructor');
  });
});

describe('deleting an export', () => {
  it('is for who uploaded it and for full administrators', async () => {
    api.who = env.user('carl', ['editors']);
    const own = await created(exported([gpt('g-1', 'Of Carl')]));
    const other = await created(exported([gpt('g-1', 'Of Carl too')]));
    assert.equal(own.canDelete, true);
    assert.equal(JSON.stringify(own).includes('creator'), false);

    api.who = env.user('dora', ['editors']);
    const seen = (await call('GET', BASE)).body.items.find(({ id }) => id === own.id);
    assert.equal(seen.canDelete, false);
    const refused = await call('DELETE', `${BASE}/${own.id}`);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'FORBIDDEN');

    api.who = env.user('carl', ['editors']);
    assert.equal((await call('DELETE', `${BASE}/${own.id}`)).status, 204);
    api.who = env.user('ada', ['admins']);
    assert.equal((await call('DELETE', `${BASE}/${other.id}`)).status, 204);
  });
});
