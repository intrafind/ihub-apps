// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { chatTurn, restartServer, serverStatus, signedIn, stub } from './helpers.mjs';
import { MODELS, TOOLS_APP, USER } from '../config/agents-scenario.mjs';

/**
 * A follow-up wakes its chat (#3197), against the real server and the model
 * stub: the answer schedules a follow-up a few seconds ahead (script
 * `followup-soon`), the chat's events show it pending, and once it is due a
 * new run answers in the same chat. The model gets the follow-up's prompt as
 * the result of a call, inside the data frame, never as a message of the
 * person; the stored answer says what woke it.
 *
 * Follow-ups are a preview feature that ships off, and no follow-up may be due
 * in less than five minutes by default: the spec starts the server once with
 * the feature on and that bound at 0, and once more with the settings it found.
 */
test.describe('A follow-up in a chat', () => {
  let seeded;

  test.beforeAll(async () => {
    seeded = (await serverStatus()).overlay || {};
    await restartServer({
      overlay: {
        ...seeded,
        features: { ...(seeded.features || {}), scheduledTasks: true, followUps: true },
        platform: {
          ...(seeded.platform || {}),
          followUps: { ...(seeded.platform?.followUps || {}), minDelayMinutes: 0 }
        }
      }
    });
  });

  test.afterAll(async () => {
    await restartServer({ overlay: seeded });
  });

  test('wakes the chat once it is due, with its prompt as data', { tag: '@gate' }, async () => {
    test.setTimeout(90_000);
    const api = await signedIn(USER);
    const first = await chatTurn(api, TOOLS_APP, 'e2e-script:followup-soon', {
      modelId: MODELS.tools
    });
    expect(first.status).toBe(200);
    expect(first.answer).toContain('E2E script followup-soon: scheduled');
    const { chatId } = first;

    // The follow-up waits in the chat, then fires once.
    const events = async () => {
      const res = await api.get(`/api/chats/${chatId}/events`);
      expect(res.ok()).toBe(true);
      return (await res.json()).items.filter(item => item.type === 'followup');
    };
    const [scheduled] = await events();
    expect(scheduled.text).toContain('e2e-followup-prompt');
    await expect.poll(async () => (await events())[0]?.state, { timeout: 45_000 }).toBe('consumed');
    const [fired] = await events();
    expect(fired.firedRunId).toMatch(/^followup-/);

    // The woken run answers in the same chat, and the answer says what woke it.
    const messages = async () => (await (await api.get(`/api/chats/${chatId}`)).json()).messages;
    await expect
      .poll(
        async () =>
          (await messages()).some(
            message =>
              message.role === 'assistant' &&
              String(message.content).includes('E2E script followup-soon: woken')
          ),
        { timeout: 45_000 }
      )
      .toBe(true);
    const woken = (await messages()).find(message =>
      String(message.content).includes('E2E script followup-soon: woken')
    );
    expect(woken.wake).toMatchObject({ eventId: fired.id, origin: 'followup', type: 'followup' });
    // No message of the person was stored for it.
    expect((await messages()).filter(message => message.role === 'user')).toHaveLength(1);

    // The model got the prompt as the result of a call, in the data frame.
    const requests = await stub.requests('e2e-followup-prompt');
    const wokenRequest = requests.find(body =>
      (body.messages || []).some(
        message => message.role === 'tool' && /origin="followup"/.test(String(message.content))
      )
    );
    expect(wokenRequest).toBeTruthy();
    const users = wokenRequest.messages.filter(message => message.role === 'user');
    expect(users.some(message => String(message.content).includes('e2e-followup-prompt'))).toBe(
      false
    );
    await api.dispose();
  });
});
