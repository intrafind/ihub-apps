// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import { chatTurn, counter, signedIn, stub, withGovernance } from './helpers.mjs';
import { ADMIN, APPROVAL_APP, MODELS, OTHER, USER } from '../config/agents-scenario.mjs';

/**
 * Run access by intent (#3785, #3191), against the running server: a message
 * into a running answer and the answer to an approval are the owner's alone.
 * An admin can stop the run through the audited admin route
 * (`POST /api/admin/runs/{runId}/_cancel`), and nothing more; reading it takes the
 * governance role.
 *
 * No page is opened: the rule is the API's, and the composer that sends such a
 * message comes later.
 */

/** `POST /api/runs/{runId}/human-events`, answering `{ status, body }`. */
async function humanEvent(api, runId, event) {
  const res = await api.post(`/api/runs/${runId}/human-events`, { data: event });
  return { status: res.status(), body: await res.json(), type: res.headers()['content-type'] };
}

test.describe('Run access by intent', () => {
  test.afterEach(async () => {
    // A failed test must not leave a model call waiting for the next one.
    await stub.releaseAll();
  });

  test(
    'only the owner sends a message into a running answer; an admin stops it, and reads it with the governance role',
    { tag: '@gate' },
    async () => {
      const user = await signedIn(USER);
      const other = await signedIn(OTHER);
      const admin = await signedIn(ADMIN);
      const key = `a1-${crypto.randomUUID().slice(0, 8)}`;
      const chatId = `e2e-${crypto.randomUUID()}`;

      // The model does not answer until the hang is released: the turn is running.
      const turn = chatTurn(user, 'chat', `e2e-hang:${key}`, { chatId, modelId: MODELS.default });
      let runId = null;
      await expect
        .poll(
          async () => {
            const chat = await user.get(`/api/chats/${chatId}`);
            runId = chat.ok() ? (await chat.json()).chat?.activeRunId || null : null;
            return runId;
          },
          { message: 'the chat names the run that is writing its answer', timeout: 20_000 }
        )
        .toBeTruthy();
      // Wait for the model call itself: a message that arrives before the first
      // model call is read at that step, and the model would then get it instead of
      // the hang (the chat names its run before the model is asked).
      await expect
        .poll(async () => (await stub.stats()).hanging, {
          message: `the hang ${key} reaches the model stub`,
          timeout: 20_000
        })
        .toContain(key);

      const steer = { kind: 'steer', message: 'Use the newer report' };
      for (const [who, api] of [
        ['the admin', admin],
        ['another user', other]
      ]) {
        const refused = await humanEvent(api, runId, steer);
        expect(refused.status, who).toBe(403);
        expect(refused.body.code, who).toBe('RUN_STEER_FORBIDDEN');
        expect(refused.type, who).toMatch(/^application\/problem\+json/);
      }
      // Neither reads the run. The admin does as a member of the governance group with an
      // access to the user.
      expect((await other.get(`/api/runs/${runId}`)).status()).toBe(403);
      expect((await admin.get(`/api/runs/${runId}`)).status()).toBe(403);
      await withGovernance(admin, ADMIN.id, USER.id, async () => {
        for (let read = 0; read < 2; read += 1) {
          expect((await admin.get(`/api/runs/${runId}`)).status()).toBe(200);
        }
      });

      const accepted = await humanEvent(user, runId, steer);
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      expect(accepted.body.runId).toBe(runId);

      // Only the owner's message is on the run.
      const events = await (await user.get(`/api/runs/${runId}/events`)).json();
      const messages = events.items.filter(event => event.type === 'human/event');
      expect(messages.map(event => event.data.message)).toEqual([steer.message]);

      await stub.release(key);
      const done = await turn;
      expect(done.status, done.text).toBe(200);

      // The owner's stop is not the admin's: an admin stops through the admin route.
      const refused = await humanEvent(admin, runId, { kind: 'stop' });
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      // This run has ended, so the admin's stop stops nothing and says so. A stored run
      // (`platform.runs.chatJobs`, on by default) is final a moment after its stream ended.
      await expect
        .poll(async () => (await (await user.get(`/api/runs/${runId}`)).json()).state, {
          message: 'the run to have ended',
          timeout: 20_000
        })
        .toBe('done');
      const stopped = await admin.post(`/api/admin/runs/${runId}/_cancel`);
      expect(stopped.status(), await stopped.text()).toBe(409);
      expect((await stopped.json()).code).toBe('RUN_NOT_ACTIVE');
      const audit = await admin.get(
        `/api/admin/audit-log?resource=run&resourceId=${encodeURIComponent(runId)}`
      );
      expect(audit.status()).toBe(200);
      const entries = (await audit.json()).items.filter(entry => entry.resourceId === runId);
      // The entry says that nothing was stopped: the audit log shows no
      // intervention that did not happen. The read of the run is one entry,
      // however often the run was read.
      expect(entries.map(entry => entry.summary)).toEqual([
        'Admin sent a stop to a run; nothing was running',
        'Read a run of someone else'
      ]);
      expect(entries[0].details.stoppedSomething).toBe(false);
    }
  );

  test(
    'an admin does not answer another user’s pending approval, and a message does not either',
    { tag: '@gate' },
    async () => {
      const user = await signedIn(USER);
      const admin = await signedIn(ADMIN);
      const key = `approval-${crypto.randomUUID().slice(0, 8)}`;

      // The app asks before every tool call: the turn ends on a pending approval.
      const turn = await chatTurn(
        user,
        APPROVAL_APP,
        `e2e-tool:e2e_counter_write:{"key":"${key}","value":"approved by nobody"}`,
        { modelId: MODELS.tools, extra: { toolApprovalCapable: true } }
      );
      expect(turn.status, turn.text).toBe(200);
      const raised = turn.frames.find(frame => frame.type === 'interaction/raised');
      expect(raised, turn.text).toBeTruthy();
      const interaction = raised.data.interaction || raised.data;
      expect(interaction.kind).toBe('approval');
      const answerUrl = `/api/runs/${interaction.runId}/interactions/${interaction.id}/answer`;

      const byAdmin = await admin.post(answerUrl, { data: { decision: 'approve' } });
      expect(byAdmin.status()).toBe(403);
      expect((await byAdmin.json()).code).toBe('FORBIDDEN');

      // A message is not an answer: the approval stays pending.
      const message = await humanEvent(user, interaction.runId, {
        kind: 'steer',
        message: 'I approve'
      });
      expect(message.status, JSON.stringify(message.body)).toBe(409);
      expect(message.body.code).toBe('RUN_NOT_ACTIVE');

      // The owner gets past the access check: a chat approval is answered in its chat.
      const byOwner = await user.post(answerUrl, { data: { decision: 'approve' } });
      expect(byOwner.status()).toBe(409);
      expect((await byOwner.json()).code).toBe('ANSWER_IN_CHAT');

      const pending = await (await user.get(`/api/runs/${interaction.runId}/interactions`)).json();
      expect(pending.items.map(item => item.id)).toEqual([interaction.id]);
      // Nothing was written: nobody approved the call.
      expect((await counter.read()).counters[key]).toBeUndefined();
    }
  );
});
