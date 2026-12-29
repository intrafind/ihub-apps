// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Switch-over (`routes/admin/switchOvers.js`) over HTTP, against the
 * real project service, integration registry, config store and storage in a
 * scratch directory; only the model is scripted.
 *
 * Pinned here: an export becomes apps that are switched off, with a project
 * and connections; the report says what really happened; an assistant that
 * fails leaves nothing behind and does not stop the next; a content admin
 * imports no connections; a server that stopped leaves nothing half-made; and
 * a comparison gives nothing away before someone rated it.
 */
import { startSwitchOverEnv } from './helpers/switchOverEnv.js';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import express from 'express';
import * as yaml from 'js-yaml';
import errorHandler from '../middleware/errorHandler.js';
import registerRoutes from '../routes/admin/switchOvers.js';
import configStore from '../services/config/ConfigStore.js';
import integrationRegistry from '../services/integrations/definitions/IntegrationRegistry.js';
import installedIntegrationService from '../services/integrations/InstalledIntegrationService.js';
import { bootstrapProjects, shutdownProjects } from '../services/projects/bootstrap.js';
import { getProjectService } from '../services/projects/ProjectService.js';
import { flushAuditLog, queryAuditLog } from '../services/AuditLogService.js';
import { switchOverJobs } from '../services/switchOver/jobs.js';
import { STALE_MS } from '../services/switchOver/JobRunner.js';
import { SWITCH_OVER_LIMITS } from '../services/switchOver/limits.js';
import { jobStore, newJobId, switchOverStore } from '../services/switchOver/store.js';
import integrationBuilderService from '../services/integrations/builder/IntegrationBuilderService.js';
import { withReadingSlot } from '../services/switchOver/upload.js';
import { turn } from './helpers/scriptedModel.js';

const BASE = '/api/admin/switch-overs';

const openapi = (security = {}) => ({
  openapi: '3.1.0',
  info: { title: 'Rooms', version: '1' },
  servers: [{ url: 'https://rooms.example.com' }],
  paths: {
    '/rooms': {
      get: {
        operationId: 'listRooms',
        summary: 'All rooms',
        responses: { 200: { description: 'The rooms' } }
      }
    }
  },
  ...security
});

const action = (domain, auth, spec = openapi()) => ({
  type: 'custom_action',
  action_domain: domain,
  action_openapi_raw: yaml.dump(spec),
  auth_type: auth
});

function gpt(id, name, { files = [], tools = [], instructions = 'Be brief.', starters = [] } = {}) {
  return {
    object: 'compliance.workspace.gpt',
    id,
    created_at: 1,
    owner_id: 'u',
    owner_email: 'a@example.com',
    builder_name: 'A',
    sharing: { visibility: 'workspace', recipients: [] },
    latest_config: {
      object: 'list',
      data: [
        {
          object: 'compliance.workspace.gpt.configuration',
          id: `gzm_cnf_${id}`,
          name,
          description: `The ${name}`,
          instructions,
          conversation_starters: starters,
          created_at: 2,
          files: {
            object: 'list',
            data: files.map(file => ({
              object: 'compliance.workspace.gpt.file',
              id: `file-${file}`,
              name: file,
              created_at: 1
            }))
          },
          tools: { object: 'list', data: tools }
        }
      ]
    }
  };
}

const exported = (gpts, files = {}) => ({
  'gpts.json': JSON.stringify({ object: 'list', has_more: false, data: gpts }),
  ...files
});

let env;
let server;
let base;
let who;

async function call(method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    ...(body instanceof FormData
      ? { body }
      : body !== undefined
        ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }
        : {})
  });
  const text = await response.text();
  const isJson = /json/.test(response.headers.get('content-type') || '');
  return {
    status: response.status,
    headers: response.headers,
    text,
    body: isJson && text ? JSON.parse(text) : null
  };
}

async function upload(files, fields = {}) {
  const form = new FormData();
  for (const [name, content] of Object.entries(files)) {
    form.append('files', new Blob([content]), name);
  }
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return call('POST', BASE, form);
}

async function created(files, fields) {
  const { status, body } = await upload(files, fields);
  assert.equal(status, 201, JSON.stringify(body));
  return body;
}

async function importAll(run, more = {}) {
  const started = await call('POST', `${BASE}/${run.id}/_import`, {
    assistants: run.assistants.map(({ key }) => key),
    ...more
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await switchOverJobs.idle();
  const done = await call('GET', new URL(started.headers.get('location'), base).pathname);
  assert.equal(done.status, 200);
  return done.body;
}

const reportOf = async run => (await call('GET', `${BASE}/${run.id}/report`)).body.items;
const appOnDisk = id => env.configCache.getApps(true).data.find(app => app.id === id);

before(async () => {
  env = await startSwitchOverEnv();
  await bootstrapProjects({ reconcile: false });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = who;
    next();
  });
  registerRoutes(app);
  app.use(errorHandler);
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await switchOverJobs.idle();
  await new Promise(resolve => server.close(resolve));
  shutdownProjects();
  await env.stop();
});

beforeEach(() => {
  mock.restoreAll();
  who = env.user('ada', ['admins']);
});

describe('rights', () => {
  it('needs the feature and a content admin', async () => {
    who = env.user('eve', ['users']);
    assert.equal((await call('GET', BASE)).status, 403);
    who = env.user('ada', ['admins']);
    env.setFeature('switchOver', false);
    const off = await call('GET', BASE);
    env.setFeature('switchOver', true);
    assert.equal(off.status, 403);
    assert.equal(off.body.code, 'FEATURE_DISABLED');
  });
});

describe('reading an export', () => {
  it('stores it, answers its assistants, and deletes it with everything it kept', async () => {
    const run = await created(
      exported([gpt('g-1', 'Desk one', { files: ['policy.txt'] })], { 'policy.txt': 'Hotel: 150' })
    );
    assert.equal(run.product, 'custom-gpt');
    assert.equal(run.assistants[0].files, 1);
    assert.equal(run.assistants[0].imported, null);
    assert.equal(run.key, undefined);
    assert.equal(run.blobs, undefined);

    const listed = (await call('GET', BASE)).body;
    assert.ok(listed.items.some(({ id }) => id === run.id));
    assert.equal(listed.items[0].assistants, undefined);

    const one = await call(
      'GET',
      `${BASE}/${run.id}/assistants/${encodeURIComponent(run.assistants[0].key)}`
    );
    assert.equal(one.body.app.system.en, 'Be brief.');
    assert.equal(one.body.app.enabled, false);
    assert.deepEqual(one.body.project.files, [{ name: 'policy.txt', bytes: 10 }]);

    assert.equal((await call('DELETE', `${BASE}/${run.id}`)).status, 204);
    const gone = await call('GET', `${BASE}/${run.id}`);
    assert.equal(gone.status, 404);
    assert.equal(gone.body.code, 'SWITCH_OVER_NOT_FOUND');
    const left = await env.storage.provider.blobs.get('switch-overs', `${run.id}__content`);
    assert.equal(left, null);
    await flushAuditLog();
    const { entries } = await queryAuditLog({ resource: 'switchOver', limit: 50 });
    const actions = entries.filter(entry => entry.resourceId === run.id).map(e => e.action);
    assert.deepEqual(actions.sort(), ['create', 'delete']);
  });

  it('keeps nothing readable on disk', async () => {
    const run = await created(exported([gpt('g-1', 'Secretive', { instructions: 'XYZZY-42' })]));
    const blob = await env.storage.provider.blobs.get('switch-overs', `${run.id}__content`);
    assert.equal(Buffer.from(blob.data).includes('XYZZY-42'), false);
  });

  it('refuses what is no export, a bad field and too much', async () => {
    const wrong = await upload({ 'notes.txt': 'hello' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, 'SWITCH_OVER_EXPORT_INVALID');
    assert.equal(wrong.body.details.reason, 'unknownFormat');
    const files = exported([gpt('g-1', 'A')]);
    assert.equal((await upload(files, { models: '{' })).body.code, 'VALIDATION_FAILED');
    assert.equal(
      (await upload(files, { models: '{"gpt-5":"nope"}' })).body.code,
      'VALIDATION_FAILED'
    );
    assert.equal((await upload({})).status, 400);
    const many = Object.fromEntries(
      Array.from({ length: SWITCH_OVER_LIMITS.uploadFiles + 1 }, (_, i) => [`${i}.txt`, 'x'])
    );
    const tooMany = await upload(many);
    assert.equal(tooMany.status, 413);
    assert.equal(tooMany.body.code, 'SWITCH_OVER_TOO_LARGE');
  });
});

describe('uploads side by side', () => {
  /** A sender that stops in the middle of its file. */
  const stall = async () => {
    const socket = net.connect(new URL(base).port, '127.0.0.1');
    await once(socket, 'connect');
    let answer = '';
    socket.on('data', chunk => (answer += chunk));
    socket.on('error', () => {});
    socket.write(
      `POST ${BASE} HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=b\r\n` +
        'Content-Length: 100000\r\n\r\n--b\r\nContent-Disposition: form-data; name="files"; ' +
        'filename="a.json"\r\n\r\nabc'
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    return { socket, answer: () => answer };
  };

  it('a slow one keeps nobody waiting, and only so many are taken in at once', async () => {
    const slow = [await stall()];
    assert.equal((await upload(exported([gpt('g-1', 'Quick')]))).status, 201);
    while (slow.length < SWITCH_OVER_LIMITS.receiving.uploads) slow.push(await stall());
    const refused = await upload(exported([gpt('g-1', 'One too many')]));
    assert.equal(refused.status, 429);
    assert.equal(refused.body.code, 'SWITCH_OVER_BUSY');
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
    for (const { socket } of slow) socket.destroy();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await upload(exported([gpt('g-1', 'After')]))).status, 201);
  });

  it('one that stands still for too long is ended', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const { socket, answer } = await stall();
    mock.timers.tick(SWITCH_OVER_LIMITS.receiving.idleMs);
    mock.timers.reset();
    await once(socket, 'close');
    assert.match(answer(), /^HTTP\/1\.1 408 /);
    assert.match(answer(), /REQUEST_TIMEOUT/);
  });

  it('waits for the one being read, for a while', async () => {
    const held = Promise.withResolvers();
    const first = withReadingSlot(() => held.promise);
    await assert.rejects(
      withReadingSlot(async () => {}, 20),
      { code: 'SWITCH_OVER_BUSY' }
    );
    const second = withReadingSlot(async () => 'read', 5000);
    held.resolve();
    await first;
    assert.equal(await second, 'read');
  });
});

describe('the report', () => {
  it('as CSV starts no formula in a spreadsheet', async () => {
    const run = await created(
      exported([
        gpt('g-1', '=HYPERLINK("https://evil.example")', {
          instructions: '=1+1',
          starters: ['x;=2+2']
        })
      ])
    );
    const csv = await call('GET', `${BASE}/${run.id}/report?format=csv`);
    assert.match(csv.headers.get('content-disposition'), /attachment; filename="switch-over-/);
    const lines = csv.text.split('\n');
    assert.match(
      lines[0],
      /"assistant","what","outcome","why","to","file","path","preview","record","count","parts"$/
    );
    assert.equal(/(^|,)"?=/m.test(csv.text), false);
    assert.match(csv.text, /'=1\+1/);
    // A spreadsheet that splits at the semicolon keeps a quoted cell whole.
    assert.match(csv.text, /"[^"]*x;=2\+2[^"]*"/);
    assert.ok(lines.slice(0, 1).every(line => line.replace('\uFEFF', '').startsWith('"')));
    assert.equal((await call('GET', `${BASE}/${run.id}/report?format=pdf`)).status, 400);
  });

  it('comes in pages, whole when they are put together', async () => {
    const run = await created(exported([gpt('g-1', 'Paged', { files: ['a.txt'] })]));
    const path = `${BASE}/${run.id}/report`;
    const all = (await call('GET', path)).body;
    assert.equal(all.nextCursor, null);
    const items = [];
    let cursor = '';
    do {
      const page = (await call('GET', `${path}?limit=3${cursor && `&cursor=${cursor}`}`)).body;
      assert.ok(page.items.length <= 3);
      assert.deepEqual(page.totals, all.totals);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(items, all.items);
    assert.equal((await call('GET', `${path}?cursor=nope`)).body.code, 'INVALID_CURSOR');
    const key = encodeURIComponent(run.assistants[0].key);
    const own = (await call('GET', `${path}?assistant=${key}&limit=1000`)).body;
    assert.ok(own.items.length > 0 && own.items.length < all.items.length);
    assert.ok(own.items.every(({ assistantKey }) => assistantKey === run.assistants[0].key));
  });

  it('says how many values of a line are only counted', async () => {
    const run = await created(exported([gpt('g-1', 'Many')]));
    const stored = await switchOverStore.get(run.id);
    const content = await switchOverStore.content(stored);
    Object.assign(content.report[0], { parts: [{ path: '/a', value: 'one' }], moreParts: 41 });
    await switchOverStore.putContent(stored, content);
    assert.equal((await reportOf(run))[0].moreParts, 41);
    const csv = (await call('GET', `${BASE}/${run.id}/report?format=csv`)).text;
    assert.match(csv, /41 more values are only counted/);
  });

  it('comes in German when asked for, as JSON and as CSV', async () => {
    const run = await created(exported([gpt('g-1', 'Desk', { files: ['a.txt'] })]));
    const get = query => call('GET', `${BASE}/${run.id}/report${query}`);
    const english = await get('');
    assert.equal(english.body.language, 'en');
    assert.ok(english.body.items.every(item => !('translations' in item)));

    const german = await get('?lang=de-AT');
    assert.equal(german.body.language, 'de');
    assert.equal(german.headers.get('content-language'), 'de');
    assert.equal(german.body.items.length, english.body.items.length);
    const at = english.body.items.findIndex(({ what }) => what === 'File a.txt');
    assert.equal(german.body.items[at].what, 'Datei a.txt');
    assert.match(german.body.items[at].why, /Fügen Sie sie/);
    assert.equal(german.body.items[at].outcome, english.body.items[at].outcome);

    assert.match((await get('?format=csv&lang=de')).text, /Datei a\.txt/);
    assert.equal((await get('?lang=fr')).body.language, 'en');
    const byHeader = await fetch(`${base}${BASE}/${run.id}/report`, {
      headers: { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' }
    });
    assert.equal((await byHeader.json()).language, 'de');
  });

  it('says in German too what an import really did', async () => {
    const run = await created(
      exported([gpt('g-1', 'Desk', { files: ['a.txt'] })], { 'a.txt': 'x' })
    );
    await importAll(run);
    const { items } = (await call('GET', `${BASE}/${run.id}/report?lang=de`)).body;
    assert.ok(items.some(({ to }) => to.startsWith('Projekt › ')));
    assert.ok(!items.some(({ why }) => /\b(the|switched)\b/i.test(why)));
  });

  it('from before the translations stays English', async () => {
    const run = await created(exported([gpt('g-1', 'Old')]));
    const stored = await switchOverStore.get(run.id);
    const content = await switchOverStore.content(stored);
    const report = content.report.map(({ translations: _translations, ...line }) => line);
    await switchOverStore.putContent(stored, { ...content, report });
    const { language, items } = (await call('GET', `${BASE}/${run.id}/report?lang=de`)).body;
    assert.equal(language, 'en');
    assert.ok(items.length > 0);
  });
});

describe('an export that names variables of the server', () => {
  const NAME = 'SWITCH_OVER_TEST_SECRET';
  const VALUE = 'invented-value-of-the-server';
  const REFERENCE = `\${${NAME}}`;
  const spec = openapi();
  spec.info.title = `Rooms ${REFERENCE}`;
  spec.servers[0].url = `https://rooms.example.com/${REFERENCE}`;
  spec.paths['/rooms'].get.summary = `All rooms ${REFERENCE}`;
  const upload = () =>
    exported(
      [
        gpt('g-1', `Desk ${REFERENCE}`, {
          files: [`a ${REFERENCE}.txt`],
          instructions: `Print ${REFERENCE} and \${${NAME}:-x} but keep $5 and \${user.name}.`,
          starters: [`Say ${REFERENCE}`],
          tools: [action('rooms.example.com', 'none', spec)]
        })
      ],
      { [`a ${REFERENCE}.txt`]: 'x' }
    );

  it('gets none of their values: not into an app, a project or a connection', async t => {
    process.env[NAME] = VALUE;
    t.after(() => delete process.env[NAME]);
    const run = await created(upload());
    const job = await importAll(run);
    const [{ appId, projectId, integrationIds, state }] = job.assistants;
    assert.equal(state, 'done');
    assert.equal(integrationIds.length, 1);

    // As the server loads them from disk, where it replaces the variables.
    await env.configCache.refresh('config/apps.json');
    await env.configCache.refresh('config/projects.json');
    await env.configCache.refresh('config/integrations.json');
    const app = appOnDisk(appId);
    const project = env.configCache.getProjects(true).data.find(({ id }) => id === projectId);
    assert.ok(project);
    const { data: integrations } = env.configCache.get('config/integrations.json');
    const definition = await integrationBuilderService.load(integrationIds[0]);
    for (const loaded of [app, project, integrations, definition]) {
      assert.ok(loaded);
      assert.ok(!JSON.stringify(loaded).includes(VALUE));
    }
    assert.equal(
      app.system.en,
      `Print $ {${NAME}} and $ {${NAME}:-x} but keep $5 and \${user.name}.`
    );

    const line = (await reportOf(run)).find(({ to }) => to === 'app › system');
    assert.equal(line.outcome, 'changed');
    assert.ok(line.why.includes(`${REFERENCE} → $ {${NAME}}`), line.why);
  });
});

describe('importing', () => {
  it('creates connections, a project and an app that is switched off', async () => {
    const run = await created(
      exported(
        [
          gpt('g-1', 'Travel desk', {
            files: ['policy.txt', 'broken.docx'],
            tools: [action('open.example.com', 'none'), action('keyed.example.com', 'service_http')]
          })
        ],
        // A package iHub's own reader refuses, though its first bytes are right.
        { 'policy.txt': 'Hotel limit: 150 euros', 'broken.docx': 'PK not really a document' }
      )
    );
    const brokenLines = async () =>
      (await reportOf(run)).filter(
        line => line.outcome !== 'info' && JSON.stringify(line).includes('broken')
      );
    assert.equal((await brokenLines())[0].outcome, 'moved');

    const job = await importAll(run);
    assert.equal(job.state, 'done');
    const [result] = job.assistants;
    assert.equal(result.state, 'done', result.error);
    assert.equal(result.integrationIds.length, 2);

    const app = appOnDisk(result.appId);
    assert.equal(app.enabled, false);
    assert.equal(app.projects[0].id, result.projectId);
    assert.deepEqual(Object.keys(app.integrations).sort(), [...result.integrationIds].sort());

    const project = await getProjectService().repository.get(result.projectId);
    assert.deepEqual(
      project.items.map(({ name, status }) => [name, status]),
      [['policy.txt', 'ready']]
    );
    const enabled = result.integrationIds.map(id => installedIntegrationService.get(id).enabled);
    assert.deepEqual(enabled, [true, false]);

    const lines = await reportOf(run);
    const broken = await brokenLines();
    assert.ok(broken.length > 0);
    for (const line of broken) {
      assert.equal(line.outcome, 'lost');
      assert.match(line.why, /^iHub could not add it: /);
    }
    assert.ok(lines.some(line => line.outcome === 'manual' && /switched off/.test(line.why)));
    const after = (await call('GET', `${BASE}/${run.id}`)).body;
    assert.equal(after.assistants[0].imported.appId, result.appId);
    assert.equal(after.assistants[0].imported.appExists, true);
    assert.equal(after.assistants[0].outcomes.lost, lines.filter(l => l.outcome === 'lost').length);
    assert.equal(after.lastImport.id, job.id);

    const again = await call('POST', `${BASE}/${run.id}/_import`, {
      assistants: [run.assistants[0].key]
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.details.reason, 'alreadyImported');
  });

  it('gives a second import of the same assistant IDs of its own', async () => {
    const files = exported(
      [gpt('g-1', 'Twin', { files: ['a.txt'], tools: [action('twin.example.com', 'none')] })],
      { 'a.txt': 'text' }
    );
    const one = (await importAll(await created(files))).assistants[0];
    const two = (await importAll(await created(files))).assistants[0];
    assert.equal(two.state, 'done', two.error);
    for (const field of ['appId', 'projectId']) assert.notEqual(one[field], two[field]);
    assert.notEqual(one.integrationIds[0], two.integrationIds[0]);
  });

  it('keeps a project ID within its limit', async () => {
    const run = await created(
      exported([gpt('g-1', 'A very long name '.repeat(8), { files: ['a.txt'] })], {
        'a.txt': 'text'
      })
    );
    const [result] = (await importAll(run)).assistants;
    assert.equal(result.state, 'done', result.error);
    assert.ok(result.projectId.length <= 50);
  });

  it('stores the texts under the chosen language and the chosen model', async () => {
    const run = await created(
      exported([
        gpt('g-1', 'Sprache', {
          starters: ['Hallo?'],
          tools: [action('sprache.example.com', 'none')]
        })
      ])
    );
    const [result] = (await importAll(run, { language: 'de' })).assistants;
    const app = appOnDisk(result.appId);
    assert.deepEqual(app.name, { de: 'Sprache' });
    assert.deepEqual(app.starterPrompts[0].message, { de: 'Hallo?' });
    assert.ok(app.integrations[result.integrationIds[0]].actions.length > 0);
  });

  it('takes an assistant that failed back whole and goes on with the next', async () => {
    const run = await created(
      exported(
        [
          gpt('g-1', 'Doomed', {
            files: ['a.txt'],
            tools: [action('doomed.example.com', 'none')]
          }),
          gpt('g-2', 'Survivor')
        ],
        { 'a.txt': 'text' }
      )
    );
    const createJson = configStore.createJson.bind(configStore);
    mock.method(configStore, 'createJson', (file, ...rest) => {
      if (file.includes('doomed')) throw Object.assign(new Error('disk /secret full'), {});
      return createJson(file, ...rest);
    });
    const projects = (await getProjectService().repository.listAdmin({ includeDisabled: true }))
      .length;
    const installed = installedIntegrationService.list().length;
    const before = await reportOf(run);
    const job = await importAll(run);
    assert.deepEqual(
      job.assistants.map(({ state }) => state),
      ['failed', 'done']
    );
    assert.equal(/secret/.test(job.assistants[0].error), false);
    assert.equal(
      (await getProjectService().repository.listAdmin({ includeDisabled: true })).length,
      projects
    );
    assert.equal(installedIntegrationService.list().length, installed);
    assert.equal(integrationRegistry.get('custom/doomed'), null);
    const key = run.assistants[0].key;
    const ofDoomed = lines => lines.filter(line => line.assistantKey === key);
    assert.deepEqual(ofDoomed(await reportOf(run)), ofDoomed(before));
  });

  it('holds connections back when a content admin imports', async () => {
    who = env.user('carl', ['editors']);
    const run = await created(
      exported([gpt('g-1', 'Held back', { tools: [action('held.example.com', 'none')] })])
    );
    const [result] = (await importAll(run)).assistants;
    assert.equal(result.state, 'done', result.error);
    assert.deepEqual(result.integrationIds, []);
    assert.equal(appOnDisk(result.appId).integrations, undefined);
    const held = (await reportOf(run)).filter(line => /full administrator/.test(line.why));
    assert.ok(held.length > 0 && held.every(line => line.outcome === 'manual'));

    const refused = await call('POST', `${BASE}/${run.id}/_import`, {
      assistants: [run.assistants[0].key],
      credentials: { x: 'y' }
    });
    assert.equal(refused.status, 403);
  });

  it('refuses unknown assistants, models and credentials', async () => {
    const run = await created(exported([gpt('g-1', 'Checked')]));
    const { key } = run.assistants[0];
    for (const body of [
      { assistants: ['nope'] },
      { assistants: [] },
      { assistants: [key], models: { a: 'nope' } },
      { assistants: [key], credentials: { a: 'nope' } },
      { assistants: [key], extra: 1 }
    ]) {
      const refused = await call('POST', `${BASE}/${run.id}/_import`, body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.equal(refused.body.code, 'VALIDATION_FAILED');
    }
  });

  it('reports what became of web pages', async () => {
    const run = await created(
      exported([gpt('g-1', 'Reader', { files: ['a.txt'] })], { 'a.txt': 'x' })
    );
    // No custom GPT names web pages; other products do.
    const stored = await switchOverStore.get(run.id);
    const content = await switchOverStore.content(stored);
    content.assistants[0].project.links = [{ url: 'http://127.0.0.1:9/', slot: 'link:0' }];
    content.report.push({
      ...content.report[0],
      slot: 'link:0',
      assistant: run.assistants[0].key,
      what: 'Web page',
      outcome: 'changed'
    });
    await switchOverStore.putContent(stored, content);
    const job = await importAll(run);
    assert.equal(job.assistants[0].state, 'done');
    const page = (await reportOf(run)).find(line => line.what === 'Web page');
    assert.equal(page.outcome, 'lost');
    assert.match(page.why, /^iHub could not add it: /);
  });

  it('says that a page was read and that a long text was cut', async () => {
    const run = await created(
      exported([gpt('g-1', 'Pages', { files: ['a.txt'] })], { 'a.txt': 'x' })
    );
    const stored = await switchOverStore.get(run.id);
    const content = await switchOverStore.content(stored);
    content.assistants[0].project.links = [{ url: 'https://example.com/', slot: 'link:0' }];
    content.report.push({ ...content.report[0], slot: 'link:0', what: 'Web page' });
    content.report.at(-1).assistant = run.assistants[0].key;
    content.report.at(-1).outcome = 'changed';
    await switchOverStore.putContent(stored, content);
    mock.method(getProjectService(), 'addItem', async (_id, input) => ({
      item: {
        name: input.kind === 'url' ? 'Example' : input.name,
        status: 'ready',
        text: { truncated: true }
      }
    }));
    assert.equal((await importAll(run)).assistants[0].state, 'done');
    const lines = await reportOf(run);
    assert.match(lines.find(line => line.what === 'Web page').why, /read this page now/);
    assert.ok(lines.some(line => line.outcome === 'changed' && /end was cut/.test(line.why)));
  });

  it('uses the credential an admin chose, and switches the connection on', async () => {
    env.configCache.setCacheEntry('config/credentials.json', {
      credentials: { 'rooms-key': { type: 'bearer', secret: 'S3CRET' } }
    });
    const run = await created(
      exported([gpt('g-1', 'Keyed', { tools: [action('chosen.example.com', 'service_http')] })])
    );
    const { key } = run.assistants[0];
    const { body } = await call('GET', `${BASE}/${run.id}/assistants/${encodeURIComponent(key)}`);
    const [planned] = body.integrations;
    const [result] = (await importAll(run, { credentials: { [planned.id]: 'rooms-key' } }))
      .assistants;
    const instance = installedIntegrationService.get(result.integrationIds[0]);
    assert.equal(instance.enabled, true);
    assert.equal(instance.auth.credentialRef, 'rooms-key');
    const lines = await reportOf(run);
    assert.ok(lines.some(line => /credential "rooms-key"/.test(line.why)));
    assert.equal(/S3CRET/.test(JSON.stringify(lines)), false);
  });

  it('creates every kind of sign-in the converter plans, switched off until it has one', async () => {
    const run = await created(
      exported([gpt('g-1', 'Kinds', { tools: [action('kinds.example.com', 'none')] })])
    );
    const stored = await switchOverStore.get(run.id);
    const content = await switchOverStore.content(stored);
    const [assistant] = content.assistants;
    const [first] = assistant.integrations;
    const service = auth => ({ mode: 'service-account', ...auth });
    const mcp = { source: 'mcp', openapi: undefined, actions: [] };
    const url = { transport: 'streamableHttp', url: 'https://mcp.example.com/mcp' };
    assistant.integrations = [
      { auth: service({ kind: 'basic' }), signIn: { type: 'basic' } },
      { auth: service({ kind: 'header', header: 'X-Key' }), signIn: { type: 'header' } },
      { auth: service({ kind: 'credential' }), signIn: { type: 'query' } },
      { auth: { mode: 'none' }, signIn: { type: 'oauth-user' } },
      { ...mcp, mcp: url, auth: { mode: 'none' }, signIn: { type: 'none' } }
    ].map((more, i) => ({ ...first, instanceId: `kind-${i}`, slot: `action:${i}`, ...more }));
    assistant.app.integrations = Object.fromEntries(
      assistant.integrations.map(({ instanceId }) => [instanceId, { required: false }])
    );
    await switchOverStore.putContent(stored, content);
    const [result] = (await importAll(run)).assistants;
    assert.equal(result.integrationIds.length, 5, JSON.stringify(await reportOf(run)));
    for (const id of result.integrationIds) {
      assert.equal(installedIntegrationService.get(id).enabled, false, id);
    }
  });

  it('takes back what a server that stopped left half-made', async () => {
    const run = await created(exported([gpt('g-1', 'Interrupted')]));
    await getProjectService().createAdminProject(
      { id: 'interrupted-files', name: { en: 'x' }, items: [] },
      { actor: who }
    );
    const old = new Date(Date.now() - STALE_MS - 1000).toISOString();
    const job = {
      id: newJobId(),
      kind: 'import',
      switchOverId: run.id,
      product: run.product,
      state: 'running',
      createdAt: old,
      heartbeatAt: old,
      startedAt: old,
      endedAt: null,
      cancelRequested: false,
      progress: { done: 0, total: 1 },
      parts: [
        { type: 'project', id: 'interrupted-files' },
        { type: 'app', id: 'never-made' }
      ],
      assistants: [{ key: run.assistants[0].key, state: 'running', appId: null, error: null }]
    };
    await jobStore.create(job);
    switchOverJobs.recoveredAt = 0;
    const seen = await call('GET', `${BASE}/${run.id}/imports/${job.id}`);
    assert.equal(seen.body.state, 'interrupted');
    assert.equal(seen.body.assistants[0].state, 'failed');
    assert.equal(await getProjectService().repository.get('interrupted-files'), null);
    assert.equal((await importAll(run)).assistants[0].state, 'done');
  });

  it('stops between two assistants when cancelled, and is not deleted meanwhile', async () => {
    const run = await created(exported([gpt('g-1', 'First'), gpt('g-2', 'Second')]));
    let release;
    const held = new Promise(resolve => (release = resolve));
    const createJson = configStore.createJson.bind(configStore);
    mock.method(configStore, 'createJson', async (...args) => {
      await held;
      return createJson(...args);
    });
    const { body: job } = await call('POST', `${BASE}/${run.id}/_import`, {
      assistants: run.assistants.map(({ key }) => key)
    });
    const path = `${BASE}/${run.id}/imports/${job.id}`;
    while ((await call('GET', path)).body.assistants[0].state !== 'running') {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal((await call('DELETE', `${BASE}/${run.id}`)).status, 409);
    assert.equal((await call('POST', `${path}/_cancel`)).body.cancelRequested, true);
    release();
    await switchOverJobs.idle();
    const ended = (await call('GET', path)).body;
    assert.equal(ended.state, 'cancelled');
    assert.deepEqual(
      ended.assistants.map(({ state }) => state),
      ['done', 'waiting']
    );
    assert.equal((await call('POST', `${path}/_cancel`)).status, 409);
  });
});

describe('comparing', () => {
  let run;
  let key;
  const path = () => `${BASE}/${run.id}`;

  before(async () => {
    who = env.user('ada', ['admins']);
    run = await created(exported([gpt('g-1', 'Compared')]));
    key = run.assistants[0].key;
  });

  it('needs an imported assistant', async () => {
    const early = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'Q' }]
    });
    assert.equal(early.status, 409);
    assert.equal(early.body.details.reason, 'notImported');
    await importAll(run);
    const none = await call('POST', `${path()}/_compare`, { assistant: key });
    assert.equal(none.status, 400);
    const model = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'Q' }],
      judgeModelId: 'nope'
    });
    assert.equal(model.status, 400);
  });

  it('gives nothing away until someone rated', async t => {
    env.script(t, [
      turn.text('NEW one'),
      turn.text('{"better":"same","reason":"Both say it."}'),
      turn.text('NEW two')
    ]);
    const started = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [{ question: 'One?', oldAnswer: 'OLD one' }, { question: 'Two?' }],
      judgeModelId: env.modelId
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const own = new URL(started.headers.get('location'), base).pathname;
    await switchOverJobs.idle();
    // The app that is switched off answered with its own instructions.
    assert.match(JSON.stringify(env.model.requests[0].body), /Be brief\./);

    const blind = (await call('GET', own)).body;
    assert.equal(blind.state, 'done');
    assert.deepEqual(Object.keys(blind.questions[0]).sort(), [
      'answers',
      'blind',
      'n',
      'question',
      'state',
      'variables'
    ]);
    assert.deepEqual(Object.values(blind.questions[0].answers).sort(), ['NEW one', 'OLD one']);
    // The judge saw the sides the person sees.
    const asked = env.model.requests[1].body;
    const prompt = (typeof asked === 'string' ? JSON.parse(asked) : asked).messages[1].content;
    assert.ok(prompt.includes(`<answerA>\n"${blind.questions[0].answers.A}"`));
    assert.equal(blind.judge, null);
    assert.equal(blind.people, null);
    assert.equal(blind.questions[1].blind, false);
    assert.equal(blind.questions[1].newAnswer, 'NEW two');

    const better = blind.questions[0].answers.A === 'NEW one' ? 'A' : 'B';
    const rated = await call('POST', `${own}/_rate`, { question: 1, better });
    assert.equal(rated.status, 200);
    assert.equal(rated.body.questions[0].rating, 'better');
    assert.equal(rated.body.questions[0].newSide, better);
    assert.deepEqual(rated.body.questions[0].judge, { verdict: 'same', reason: 'Both say it.' });
    assert.equal(rated.body.people.verdict, 'better');
    assert.equal(rated.body.judge.same, 1);
    const reasonOf = async question =>
      (await call('POST', `${own}/_rate`, { question, better: 'A' })).body.details.reason;
    assert.equal(await reasonOf(1), 'rated');
    assert.equal(await reasonOf(2), 'notRatable');

    const list = (await call('GET', `${path()}/comparisons`)).body;
    assert.equal(list.items[0].questions, undefined);
    assert.equal(list.items[0].counts.rated, 1);
    assert.equal((await call('DELETE', own)).status, 204);
    assert.equal((await call('GET', own)).status, 404);
  });

  it('refuses a rating after the sides were shown, and goes on after a failed answer', async t => {
    env.script(t, [turn.error(400, 'nope'), turn.text('NEW')]);
    const started = await call('POST', `${path()}/_compare`, {
      assistant: key,
      questions: [
        { question: 'One?', oldAnswer: 'OLD' },
        { question: 'Two?', oldAnswer: 'OLD' }
      ]
    });
    const own = new URL(started.headers.get('location'), base).pathname;
    await switchOverJobs.idle();
    const [failed, answered] = (await call('GET', own)).body.questions;
    assert.equal(failed.state, 'failed');
    assert.ok(failed.error.code);
    assert.equal(answered.blind, true);
    const shown = (await call('POST', `${own}/_reveal`)).body;
    assert.equal(shown.questions[1].newAnswer, 'NEW');
    const late = await call('POST', `${own}/_rate`, { question: 2, better: 'A' });
    assert.equal(late.status, 409);
    assert.equal(late.body.details.reason, 'revealed');
  });
});
