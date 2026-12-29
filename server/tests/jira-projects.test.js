// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Settings per Jira project (`projectSettings` of the installation): what the
 * Jira actions read and change, whose content a result counts as, and the new
 * actions that list projects and create an issue. The real tool functions and
 * the real `JiraService` against a stand-in of its API request.
 *
 * Run: node --test server/tests/jira-projects.test.js
 */
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import './helpers/scratchContents.js';
import configCache from '../configCache.js';
import JiraService from '../services/integrations/JiraService.js';
import { getIntegrationConnectionService } from '../services/integrations/auth/IntegrationConnectionService.js';
import { INTEGRATION_AUTH_REQUIRED } from '../services/integrations/auth/integrationAuthRequired.js';
import connector from '../services/integrations/protocols/native/connectors/jira/index.js';
import * as jira from '../tools/jira.js';
import { projectSettingsSchema } from '../validators/integrationsConfigSchema.js';
import { ToolRunner } from '../services/run/ToolRunner.js';
import { createRunContext, withToolGrant } from '../services/run/RunContext.js';

const user = { id: 'ada' };
/** Issues by the key they are asked with; `MOVED-1` is in project HR now. */
const ISSUES = { 'DEMO-1': 'DEMO', 'HR-1': 'HR', 'PORTAL-1': 'PORTAL', 'MOVED-1': 'HR' };

let settings;
let requests;
let pages;

/** The stand-in for `makeApiRequest`. */
async function api(endpoint, method, data) {
  requests.push({ endpoint, method, data });
  const url = new URL(endpoint, 'http://jira');
  if (url.pathname === '/project/search') {
    const all = ['DEMO', 'HR', 'PORTAL'].map(key => ({ key, name: `${key} project` }));
    return { values: all, isLast: true };
  }
  if (url.pathname === '/search/jql') {
    const page = Number(url.searchParams.get('nextPageToken') ?? 0);
    return {
      issues: pages[page].map(key => ({ key, fields: { summary: key } })),
      ...(pages[page + 1] ? { nextPageToken: String(page + 1) } : {})
    };
  }
  // HR was called PEOPLE before; Jira still takes that key.
  if (url.pathname.startsWith('/project/')) {
    const asked = url.pathname.split('/')[2];
    return { key: asked === 'PEOPLE' ? 'HR' : asked };
  }
  if (url.pathname.startsWith('/issue/createmeta/')) {
    return { issueTypes: [{ name: 'Task' }, { name: 'Bug' }, { name: 'Sub-task', subtask: true }] };
  }
  if (url.pathname === '/issue' && method === 'POST') return { id: '9', key: 'DEMO-9' };
  const [, , key, rest] = url.pathname.split('/');
  if (rest === 'comment') return { id: '5' };
  return {
    key,
    fields: { summary: key, project: { key: ISSUES[key] }, attachment: [{ id: '100' }] }
  };
}

const writes = () => requests.filter(request => request.method === 'POST');

beforeEach(() => {
  settings = null;
  requests = [];
  pages = [['DEMO-1', 'HR-1', 'PORTAL-1']];
  mock.method(configCache, 'getIntegrations', () => ({
    data: { installed: [{ id: 'jira', ...(settings ? { projectSettings: settings } : {}) }] }
  }));
  mock.method(getIntegrationConnectionService(), 'resolve', async () => ({ ok: true }));
  mock.method(JiraService, 'makeApiRequest', api);
});
afterEach(() => mock.restoreAll());

describe('access per project', () => {
  it('asks nothing extra and allows everything while no project has settings', async () => {
    assert.equal((await jira.getTicket({ issueKey: 'HR-1', user })).success, true);
    assert.equal(requests.length, 1);
    assert.equal((await jira.searchTickets({ jql: 'x', user })).issues.length, 3);
  });

  it('reads but does not change a read-only project', async () => {
    settings = { projects: { HR: { access: 'read' } } };
    assert.equal((await jira.getTicket({ issueKey: 'HR-1', user })).success, true);
    for (const call of [
      jira.addComment({ issueKey: 'HR-1', comment: 'c', user }),
      jira.transitionTicket({ issueKey: 'HR-1', transitionId: '3', user }),
      jira.createTicket({ projectKey: 'hr', summary: 's', user })
    ]) {
      const result = await call;
      assert.equal(result.error, 'PROJECT_NOT_ALLOWED');
      assert.match(result.message, /read only/);
    }
    assert.deepEqual(writes(), []);
  });

  it('leaves a project out of searches, reads and lists, also by an old issue key', async () => {
    settings = { projects: { HR: { access: 'none' } } };
    const found = await jira.searchTickets({ jql: 'project = HR', user });
    assert.deepEqual(
      found.issues.map(issue => issue.key),
      ['DEMO-1', 'PORTAL-1']
    );
    assert.equal(found.total, undefined, 'no total that tells how many were left out');
    for (const issueKey of ['HR-1', 'MOVED-1']) {
      assert.equal((await jira.getTicket({ issueKey, user })).error, 'PROJECT_NOT_ALLOWED');
      assert.equal((await jira.getTransitions({ issueKey, user })).error, 'PROJECT_NOT_ALLOWED');
    }
    const listed = await jira.listProjects({ user });
    assert.deepEqual(
      listed.projects.map(project => project.key),
      ['DEMO', 'PORTAL']
    );
  });

  it('fills a search up from further pages', async () => {
    settings = { defaultAccess: 'none', projects: { DEMO: { access: 'write' } } };
    pages = [
      ['HR-1', 'HR-2'],
      ['HR-3', 'DEMO-1'],
      ['DEMO-2', 'DEMO-3']
    ];
    const found = await jira.searchTickets({ jql: 'x', maxResults: 2, user });
    assert.deepEqual(
      found.issues.map(issue => issue.key),
      ['DEMO-1', 'DEMO-2']
    );
  });

  it('says that a search stopped before it saw everything', async () => {
    settings = { defaultAccess: 'none', projects: { DEMO: { access: 'write' } } };
    pages = [['DEMO-1'], ['HR-1'], ['HR-2'], ['HR-3'], ['HR-4'], ['DEMO-2']];
    const found = await jira.searchTickets({ jql: 'x', user });
    assert.equal(found.truncated, true);
    assert.match(found.message, /There may be more/);
    pages = [['DEMO-1'], ['HR-1']];
    assert.equal((await jira.searchTickets({ jql: 'x', user })).truncated, undefined);
  });

  it('needs the issue of an attachment, and checks that it holds it', async () => {
    settings = { projects: { HR: { access: 'none' } } };
    const ask = args => jira.getAttachment({ ...args, user });
    assert.equal((await ask({ attachmentId: '100' })).error, 'ISSUE_KEY_REQUIRED');
    assert.equal(
      (await ask({ attachmentId: '100', issueKey: 'HR-1' })).error,
      'PROJECT_NOT_ALLOWED'
    );
    assert.equal(
      (await ask({ attachmentId: '7', issueKey: 'DEMO-1' })).error,
      'ATTACHMENT_NOT_FOUND'
    );
  });

  it('never sends a key that would change the API path', async () => {
    for (const issueKey of ['../myself', 'DEMO-1/comment', 'DEMO-1?x=1', '']) {
      assert.equal((await jira.getTicket({ issueKey, user })).error, 'GET_TICKET_FAILED');
    }
    for (const projectKey of ['..', '../myself', 'DEMO/x', '']) {
      const result = await jira.createTicket({ projectKey, summary: 's', user });
      assert.equal(result.error, 'CREATE_TICKET_FAILED');
    }
    assert.deepEqual(requests, []);
  });
});

describe('creating an issue', () => {
  it('creates it with the type of the project, whatever its case', async () => {
    const result = await jira.createTicket({
      projectKey: 'demo',
      summary: 'Printer broken',
      description: 'Line one\n\nLine two',
      issueType: 'bug',
      user
    });
    assert.equal(result.key, 'DEMO-9');
    const { fields } = writes()[0].data;
    assert.deepEqual(fields.project, { key: 'DEMO' });
    assert.deepEqual(fields.issuetype, { name: 'Bug' });
    assert.equal(fields.description.content.length, 2);
  });

  it('holds an old key of a project to the settings of the project', async () => {
    const create = reportContent =>
      jira.createTicket({ projectKey: 'PEOPLE', summary: 's', user, reportContent });
    for (const access of ['read', 'none']) {
      settings = { projects: { HR: { access } } };
      assert.equal((await create()).error, 'PROJECT_NOT_ALLOWED');
    }
    assert.deepEqual(writes(), []);

    settings = { projects: { HR: { content: 'outside' } } };
    const contents = [];
    assert.equal((await create(content => contents.push(content))).success, true);
    assert.deepEqual(contents, ['outside']);
    assert.deepEqual(writes()[0].data.fields.project, { key: 'HR' });
  });

  it('reads every page of issue types', async () => {
    JiraService.makeApiRequest.mock.mockImplementation(async (endpoint, method, data) => {
      if (!endpoint.startsWith('/issue/createmeta/')) return api(endpoint, method, data);
      const at = Number(new URL(endpoint, 'http://jira').searchParams.get('startAt'));
      return { total: 2, issueTypes: [{ name: at === 0 ? 'Task' : 'Late' }] };
    });
    const result = await jira.createTicket({
      projectKey: 'DEMO',
      summary: 's',
      issueType: 'Late',
      user
    });
    assert.equal(result.key, 'DEMO-9');
  });

  it('names the types of the project when the asked one does not exist', async () => {
    const result = await jira.createTicket({
      projectKey: 'DEMO',
      summary: 's',
      issueType: 'Epic',
      user
    });
    assert.equal(result.error, 'INVALID_ISSUE_TYPE');
    assert.match(result.message, /Task, Bug$/);
    assert.deepEqual(writes(), []);
  });
});

describe('a failure as the connector returns it', () => {
  const run = (name, args) => connector.actions[name].run(args, { user });

  it('is marked as every integration marks it, so a workflow step fails', async () => {
    settings = { projects: { HR: { access: 'read' } } };
    const refused = await run('addComment', { issueKey: 'HR-1', comment: 'c' });
    assert.equal(refused.error, true);
    assert.equal(refused.code, 'PROJECT_NOT_ALLOWED');
    assert.equal((await run('getTicket', { issueKey: 'HR-1' })).error, undefined);
  });

  it('keeps the shape that offers to connect', async () => {
    getIntegrationConnectionService().resolve.mock.mockImplementation(async () => ({
      ok: false,
      error: { reason: 'not_connected' }
    }));
    const result = await run('getTicket', { issueKey: 'HR-1' });
    assert.equal(result.error, INTEGRATION_AUTH_REQUIRED);
  });
});

describe('whose content a project holds', () => {
  /** Whether a run is tainted after a search through the real runner. */
  async function taintedAfterSearch(trust, keys) {
    pages = [keys];
    return taintedAfter(trust, options =>
      jira.searchTickets({ jql: 'x', user, reportContent: options.reportContent })
    );
  }

  async function taintedAfter(trust, call) {
    const run = withToolGrant(
      createRunContext({
        principal: { id: 'ada', groups: [], permissions: {} },
        origin: 'followup'
      }),
      ['jira_searchTickets'],
      { runId: 'jira-taint' }
    );
    const runner = new ToolRunner({ runTool: (_id, _params, options) => call(options) });
    runner._trustOf = async () => ({ sideEffect: 'read', dataFlow: 'external', ...trust });
    runner._integrationRefusal = async () => null;
    await runner.execute(
      { id: 'c1' },
      {
        toolId: 'jira_searchTickets',
        toolDef: { id: 'jira_searchTickets', _integration: { instanceId: 'jira' } },
        args: {},
        toolContext: { approval: 'seam', run }
      }
    );
    return run.taint === true;
  }

  it('a project from outside taints a run in a trusted Jira, the others do not', async () => {
    settings = { projects: { PORTAL: { content: 'outside' } } };
    const trusted = { untrustedInput: false };
    assert.equal(await taintedAfterSearch(trusted, ['DEMO-1']), false);
    assert.equal(await taintedAfterSearch(trusted, ['DEMO-1', 'PORTAL-1']), true);
  });

  it('the name of a project from outside in a list taints too, unless it is left out', async () => {
    const list = options => jira.listProjects({ user, reportContent: options.reportContent });
    settings = { projects: { PORTAL: { content: 'outside' } } };
    assert.equal(await taintedAfter({ untrustedInput: false }, list), true);
    settings = { projects: { PORTAL: { content: 'outside', access: 'none' } } };
    assert.equal(await taintedAfter({ untrustedInput: false }, list), false);
  });

  it('a trusted project does not taint in a Jira from outside, unless the action is marked', async () => {
    settings = { projects: { DEMO: { content: 'company' } } };
    const outside = { untrustedInput: true, untrustedByContent: true };
    assert.equal(await taintedAfterSearch(outside, ['DEMO-1']), false);
    assert.equal(await taintedAfterSearch(outside, ['DEMO-1', 'HR-1']), true);
    assert.equal(await taintedAfterSearch({ untrustedInput: true }, ['DEMO-1']), true);
  });
});

describe('the stored settings', () => {
  it('take project keys, access and content only', () => {
    const ok = { defaultAccess: 'read', projects: { DEMO: { name: 'Demo', access: 'write' } } };
    assert.deepEqual(projectSettingsSchema.parse(ok), ok);
    for (const bad of [
      { defaultAccess: 'admin' },
      { projects: { 'demo-1': { access: 'read' } } },
      { projects: { DEMO: { content: 'trusted' } } },
      { other: true }
    ]) {
      assert.equal(projectSettingsSchema.safeParse(bad).success, false, JSON.stringify(bad));
    }
  });
});
