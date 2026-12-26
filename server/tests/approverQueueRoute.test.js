// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/interactions/pending?role=approver` is the approvals queue of the
 * caller: only the interactions that name an approver group the caller is in,
 * also for an admin, who otherwise sees every interaction (AX-B24).
 *
 * Asked of the real route over the run access harness.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startRunAccessHarness, USERS } from './helpers/runAccessHarness.js';

let h;
before(async () => {
  h = await startRunAccessHarness();
});
after(async () => {
  await h.stop();
});

function raise(run, policy) {
  return h.interactionService.raise({
    runId: run.runId,
    kind: 'question',
    origin: 'node',
    prompt: { title: 'Approve', message: 'Send the offer?', inputType: 'confirm' },
    policy,
    source: { principalId: run.principalId, identityMode: 'default' }
  });
}

describe('the approvals queue', () => {
  it('lists only what the caller answers as a member of an approver group', async () => {
    const run = await h.seedUserRun(USERS.owner, { kind: 'chat' });
    const forUsers = await raise(run, { approverGroups: ['users'] });
    const forAdmins = await raise(run, { approverGroups: ['admins'] });
    const ownersOwn = await raise(run, {});

    const ids = res => res.body.items.map(i => i.id).sort();

    const bob = await h.send('get', '/api/interactions/pending?role=approver', {
      user: USERS.otherUser
    });
    assert.equal(bob.status, 200, JSON.stringify(bob.body));
    assert.deepEqual(ids(bob), [forUsers.id]);

    const admin = await h.send('get', '/api/interactions/pending?role=approver', {
      user: USERS.admin
    });
    assert.equal(admin.status, 200);
    assert.deepEqual(ids(admin), [forAdmins.id]);

    // Without the role: an admin gets what they may answer, the governance group everything.
    const admins = await h.send('get', '/api/interactions/pending', { user: USERS.admin });
    assert.ok(ids(admins).includes(forAdmins.id));
    assert.ok(!ids(admins).includes(ownersOwn.id));
    const all = await h.send('get', '/api/interactions/pending', { user: USERS.governance });
    assert.ok(ids(all).includes(ownersOwn.id));
  });

  it('refuses another role with 400', async () => {
    const res = await h.send('get', '/api/interactions/pending?role=owner', {
      user: USERS.owner
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'BAD_REQUEST');
  });
});
