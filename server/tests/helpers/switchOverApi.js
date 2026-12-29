// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin API of the switch-over over HTTP, for tests: the real services on an installation of
 * its own (`switchOverEnv.js`), with exports of custom GPTs to feed it. Import it before any
 * server module.
 *
 * @module tests/helpers/switchOverApi
 */
import { startSwitchOverEnv } from './switchOverEnv.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import * as yaml from 'js-yaml';
import errorHandler from '../../middleware/errorHandler.js';
import registerRoutes from '../../routes/admin/switchOvers.js';
import { bootstrapProjects, shutdownProjects } from '../../services/projects/bootstrap.js';
import { switchOverJobs } from '../../services/switchOver/jobs.js';

export const BASE = '/api/admin/switch-overs';

export const openapi = (security = {}) => ({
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

export const action = (domain, auth, spec = openapi()) => ({
  type: 'custom_action',
  action_domain: domain,
  action_openapi_raw: yaml.dump(spec),
  auth_type: auth
});

export function gpt(
  id,
  name,
  { files = [], tools = [], instructions = 'Be brief.', starters = [] } = {}
) {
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

export const exported = (gpts, files = {}) => ({
  'gpts.json': JSON.stringify({ object: 'list', has_more: false, data: gpts }),
  ...files
});

/**
 * @returns {Promise<object>} `env`, the requests, and `who` (the user of the next request)
 */
export async function startSwitchOverApi() {
  const env = await startSwitchOverEnv();
  await bootstrapProjects({ reconcile: false });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = api.who;
    next();
  });
  registerRoutes(app);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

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

  /** Start a job, wait for its end and read it. */
  async function finished(started) {
    assert.equal(started.status, 202, JSON.stringify(started.body));
    await switchOverJobs.idle();
    const path = new URL(started.headers.get('location'), base).pathname;
    const done = await call('GET', path);
    assert.equal(done.status, 200);
    return { path, job: done.body };
  }

  async function importAll(run, more = {}) {
    const started = await call('POST', `${BASE}/${run.id}/_import`, {
      assistants: run.assistants.map(({ key }) => key),
      ...more
    });
    return (await finished(started)).job;
  }

  const api = {
    env,
    base,
    who: env.user('ada', ['admins']),
    call,
    upload,
    created,
    finished,
    importAll,
    reportOf: async run => (await call('GET', `${BASE}/${run.id}/report?limit=1000`)).body.items,
    appOnDisk: id => env.configCache.getApps(true).data.find(app => app.id === id),
    async stop() {
      await switchOverJobs.idle();
      await new Promise(resolve => server.close(resolve));
      shutdownProjects();
      await env.stop();
    }
  };
  return api;
}
