// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/admin/pending-interactions` (#3918): an admin sees which runs wait
 * for an answer and for whom, never what is asked, and nothing of a person's
 * own chat. What `mayAnswer` says is what the answer route does.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startRunAccessHarness, USERS } from './helpers/runAccessHarness.js';

const SECRET = 'Pay 4,000 euros to Alice?';

let h;
let rows;
const raised = {};

before(async () => {
  h = await startRunAccessHarness();
  const { default: configCache } = await import('../configCache.js');
  configCache.setCacheEntry('config/groups.json', {
    groups: {
      users: { id: 'users', name: 'Users', permissions: {} },
      legal: { id: 'legal', name: 'Legal team', permissions: {} },
      admins: { id: 'admins', name: 'Admins', permissions: { adminAccess: true } }
    }
  });
  const { getExecutionRegistry } = await import('../services/workflow/ExecutionRegistry.js');
  const registry = getExecutionRegistry();
  registry.get = async id =>
    id.startsWith('gone')
      ? null
      : {
          executionId: id,
          workflowId: 'travel',
          workflowName: { en: 'Travel request' },
          startedAt: '2026-12-28T08:00:00.000Z',
          inputPreview: { note: SECRET }
        };
  const run = await h.seedUserRun(USERS.owner, { kind: 'workflow' });
  const raise = (name, { policy, source, kind = 'question' }) =>
    h.interactionService
      .raise({
        runId: run.runId,
        kind,
        origin: 'node',
        prompt: { title: 'Payment', message: SECRET, draft: SECRET, inputType: 'text' },
        policy,
        source: { principalId: run.principalId, identityMode: 'default', ...source }
      })
      .then(interaction => (raised[name] = interaction));
  await raise('owner', { source: { executionId: run.runId, nodeName: 'Approve the payment' } });
  await raise('group', {
    source: { executionId: run.runId },
    policy: { approverGroups: ['legal', 'removed'] }
  });
  await raise('noPerson', { source: { executionId: run.runId, principalId: 'system' } });
  await raise('gone', { source: { executionId: 'gone-1' } });
  await raise('chat', { source: { chatId: run.chatId }, kind: 'approval' });

  const res = await h.send('get', '/api/admin/pending-interactions', { user: USERS.admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  rows = res.body;
});
after(async () => {
  await h.stop();
});

const rowOf = name => rows.items.find(row => row.id === raised[name].id);

describe('the questions and approvals that wait', () => {
  it('lists those of workflow runs, the oldest first, and none of a person’s own chat', () => {
    assert.deepEqual(
      rows.items.map(row => row.id),
      ['owner', 'group', 'noPerson', 'gone'].map(name => raised[name].id)
    );
    assert.equal(rows.nextCursor, null);
  });

  it('says which run waits and who answers', () => {
    const owner = rowOf('owner');
    assert.equal(owner.runId, raised.owner.runId);
    assert.deepEqual(owner.workflow, { id: 'travel', name: { en: 'Travel request' } });
    assert.equal(owner.stepTitle, 'Approve the payment');
    assert.deepEqual(owner.principal, { type: 'user', id: USERS.owner.id });
    assert.deepEqual(owner.waitsFor, { type: 'owner' });
    assert.equal(owner.mayAnswer, false);

    assert.deepEqual(rowOf('group').waitsFor, {
      type: 'groups',
      // A group that was removed since is still named, by its id.
      groups: [
        { id: 'legal', name: 'Legal team' },
        { id: 'removed', name: null }
      ]
    });
    assert.equal(rowOf('group').mayAnswer, true);
    assert.deepEqual(rowOf('noPerson').waitsFor, { type: 'admins' });
    assert.equal(rowOf('noPerson').mayAnswer, true);
    assert.equal(rowOf('gone').workflow, null);
  });

  it('never holds what is asked', () => {
    assert.ok(!JSON.stringify(rows).includes('euros'));
  });

  it('pages with limit and cursor', async () => {
    const page = async query =>
      (await h.send('get', `/api/admin/pending-interactions?${query}`, { user: USERS.admin })).body;
    const first = await page('limit=3');
    assert.equal(first.items.length, 3);
    const second = await page(`limit=3&cursor=${first.nextCursor}`);
    assert.deepEqual(
      second.items.map(row => row.id),
      [raised.gone.id]
    );
    assert.equal(second.nextCursor, null);
  });

  it('is for admins only', async () => {
    for (const user of [USERS.owner, USERS.governance]) {
      const res = await h.send('get', '/api/admin/pending-interactions', { user });
      assert.equal(res.status, 403);
    }
  });

  it('mayAnswer is what the answer route does', async () => {
    for (const name of ['owner', 'group', 'noPerson']) {
      const { runId, id } = raised[name];
      const res = await h.send(
        'post',
        `/api/runs/${runId}/interactions/${id}/answer`,
        { user: USERS.admin },
        { value: 'yes' }
      );
      assert.equal(res.status === 200, rowOf(name).mayAnswer, `${name}: ${res.status}`);
    }
  });
});
