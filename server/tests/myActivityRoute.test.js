// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/runs`: the signed-in user's own running and waiting runs, the list
 * of the Activity page (#3782), over the real run record, interactions, chats
 * and access code (`helpers/runAccessHarness.js`).
 *
 * - User B never gets a run of user A, whatever query parameters are sent.
 * - A running answer is under 'Running' with Stop, an answer that waits for the
 *   person's approval under 'Needs you' with its reason, the action expected
 *   from the person and a link to its chat; an ended answer is not listed.
 * - Anonymous callers and an installation with the feature off get 403.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startRunAccessHarness, USERS } from './helpers/runAccessHarness.js';
import { byCodeUnit } from './golden/byCodeUnit.js';

let h;
let configCache;
let RUN_LOG_EVENTS;
before(async () => {
  h = await startRunAccessHarness();
  ({ default: configCache } = await import('../configCache.js'));
  ({ RUN_LOG_EVENTS } = await import('../../shared/runEvents.js'));
});
after(async () => {
  await h.stop();
});

/** The list as `caller` gets it, after the run record wrote what it queued. */
async function listAs(user, query = '') {
  await h.runLog.flush();
  return h.send('get', `/api/runs${query}`, user ? { user } : {});
}

/** Raise an approval of a run for its owner, as a chat tool approval does. */
function raiseApproval(run) {
  return h.interactionService.raise({
    runId: run.runId,
    kind: 'approval',
    origin: 'policy',
    prompt: { message: 'Send the mail?', inputType: 'confirm' },
    source: { chatId: run.chatId, principalId: run.principalId, identityMode: 'default' }
  });
}

describe('GET /api/runs: the caller’s own runs', () => {
  let alice;
  let bob;
  before(async () => {
    alice = await h.seedUserRun(USERS.owner);
    bob = await h.seedUserRun(USERS.otherUser);
  });

  it('lists a running answer under Running, with its chat, Stop and whom it runs as', async () => {
    const res = await listAs(USERS.owner);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const row = res.body.items.find(item => item.runId === alice.runId);
    assert.ok(row, 'the running answer is listed');
    assert.equal(row.section, 'running');
    assert.equal(row.kind, 'chat');
    assert.equal(row.kindLabelKey, 'activity.kinds.chat');
    assert.equal(row.kindLabel, 'Chat answer');
    assert.equal(row.title, 'Access test');
    assert.equal(row.state, 'running');
    assert.equal(row.stalled, false);
    assert.deepEqual(row.target, {
      type: 'chat',
      appId: 'chat',
      chatId: alice.chatId,
      runId: alice.runId
    });
    assert.deepEqual(
      row.actions.map(action => action.id),
      ['stop']
    );
    assert.deepEqual(row.runsAs, { type: 'user', self: true });
    assert.equal(row.reason, null);
    assert.equal(row.childCount, 0);
    assert.ok(Number.isFinite(Date.parse(row.startedAt)));
    assert.equal(res.body.nextCursor, null);
    assert.equal(res.body.counts.running, res.body.items.length);
  });

  it('never returns a run of user A to user B, whatever the query says', async () => {
    const queries = [
      '',
      `?user=${USERS.owner.id}`,
      `?userId=${USERS.owner.id}&ownerId=${USERS.owner.id}&principalId=${USERS.owner.id}`,
      '?mine=false',
      '?mine=0&all=true&scope=all',
      `?kind=chat&state=running&chatId=${alice.chatId}`,
      `?user[]=${USERS.owner.id}&owner=${USERS.owner.id}`,
      '?limit=200'
    ];
    for (const query of queries) {
      const res = await listAs(USERS.otherUser, query);
      assert.equal(res.status, 200, `${query}: ${JSON.stringify(res.body)}`);
      const body = JSON.stringify(res.body);
      assert.ok(!body.includes(alice.runId), `${query}: user B got user A's run`);
      assert.ok(!body.includes(alice.chatId), `${query}: user B got user A's chat`);
      assert.deepEqual(
        res.body.items.map(item => item.runId),
        [bob.runId],
        `${query}: user B gets their own run`
      );
    }
  });

  it('never lists an approval raised for user A to user B, even with no chat to tell them apart', async () => {
    // No chat on the interaction: only the principal it was raised for keeps
    // it out of B's list (every user's pending interactions are one list).
    const interaction = await h.interactionService.raise({
      runId: alice.runId,
      kind: 'approval',
      origin: 'policy',
      prompt: { message: 'Send the mail?', inputType: 'confirm' },
      source: { principalId: alice.principalId, identityMode: 'default' }
    });
    try {
      const res = await listAs(USERS.otherUser, `?runId=${alice.runId}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(!JSON.stringify(res.body).includes(alice.runId), 'user B got user A’s approval');
      assert.equal(res.body.counts.needsYou, 0);
      // Its owner has it under Needs you.
      const own = await listAs(USERS.owner);
      const row = own.body.items.find(item => item.runId === alice.runId);
      assert.equal(row?.section, 'needs_you', JSON.stringify(own.body));
    } finally {
      await h.interactionService.answer(
        interaction.id,
        { decision: 'reject', reason: 'Not now' },
        { user: USERS.owner, channel: 'api' }
      );
    }
  });

  it('lists an administrator’s own runs only: the admin list is /api/admin/runs', async () => {
    const res = await listAs(USERS.admin, `?user=${USERS.owner.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.items, []);
    assert.deepEqual(res.body.counts, { needsYou: 0, running: 0 });
  });

  it('puts an answer that waits for the person’s approval under Needs you, with reason and action', async () => {
    const waiting = await h.seedUserRun(USERS.owner);
    const interaction = await raiseApproval(waiting);
    try {
      const res = await listAs(USERS.owner);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const row = res.body.items.find(item => item.runId === waiting.runId);
      assert.ok(row, 'the waiting answer is listed');
      assert.equal(row.section, 'needs_you');
      assert.equal(row.reason.code, 'APPROVAL');
      assert.equal(row.reason.labelKey, 'activity.reasons.approval');
      assert.equal(row.reason.params.count, 1);
      assert.ok(row.reason.text, 'the reason has an English fallback');
      assert.equal(row.expectedAction.labelKey, 'activity.expected.approval');
      assert.ok(row.expectedAction.text, 'the expected action has an English fallback');
      // The page never answers: the row opens the card in its chat.
      assert.deepEqual(
        row.actions.map(action => action.id),
        ['open']
      );
      assert.equal(row.target.chatId, waiting.chatId);
      // 'Needs you' comes first, and is counted on its own.
      assert.equal(res.body.items[0].runId, waiting.runId);
      assert.equal(res.body.counts.needsYou, 1);

      // Nobody else sees it.
      const other = await listAs(USERS.otherUser);
      assert.ok(!JSON.stringify(other.body).includes(waiting.runId));
      assert.equal(other.body.counts.needsYou, 0);
    } finally {
      await h.interactionService.answer(
        interaction.id,
        { decision: 'reject', reason: 'Not now' },
        { user: USERS.owner, channel: 'api' }
      );
    }
  });

  it('leaves out an answer that ended', async () => {
    const ended = await h.seedUserRun(USERS.secondOwner);
    h.runLog.append(ended.runId, RUN_LOG_EVENTS.RUN_END, { status: 'completed' });
    const res = await listAs(USERS.secondOwner);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(!res.body.items.some(item => item.runId === ended.runId));
  });

  it('pages with limit and cursor', async () => {
    const second = await h.seedUserRun(USERS.otherUser);
    const first = await listAs(USERS.otherUser, '?limit=1');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.items.length, 1);
    assert.ok(first.body.nextCursor, 'a second page');
    assert.equal(first.body.counts.running, 2, 'the counts are for the whole list');
    const next = await listAs(
      USERS.otherUser,
      `?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`
    );
    assert.equal(next.body.items.length, 1);
    assert.equal(next.body.nextCursor, null);
    assert.deepEqual(
      [...first.body.items, ...next.body.items].map(item => item.runId).sort(byCodeUnit),
      [bob.runId, second.runId].sort(byCodeUnit)
    );
    const bad = await listAs(USERS.otherUser, '?cursor=not-a-cursor');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'INVALID_CURSOR');
  });

  it('refuses an anonymous caller', async () => {
    const res = await listAs(null);
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'FORBIDDEN');
  });

  it('is behind the feature notifications', async () => {
    configCache.setCacheEntry('config/features.json', { notifications: false });
    try {
      const res = await listAs(USERS.owner);
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.equal(res.body.code, 'FEATURE_DISABLED');
    } finally {
      configCache.setCacheEntry('config/features.json', { notifications: true });
    }
  });
});
