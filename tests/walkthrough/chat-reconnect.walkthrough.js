// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { startCutProxy } from '../config/cut-proxy.mjs';
import { defineWalkthrough } from './kit.js';

/**
 * The connection to the server breaks while an answer is written: the page
 * keeps the text, says that it reconnects, and shows the rest of the answer. A
 * message that never reached the server is offered again, and after two minutes
 * without the server the page stops trying and shows a button.
 *
 * The page is opened through a proxy that can cut the connections
 * (`tests/config/cut-proxy.mjs`). The model is the stub of the end-to-end stack:
 * `e2e-slow:<ms>:<n>` writes n words, one every ms. The page's clock is moved
 * ahead for the two minutes.
 */

const APP_ID = 'chat';
const CLIENT_PORT = Number(process.env.E2E_WALKTHROUGH_CLIENT_PORT) || 5187;
const BASE_URL = `http://localhost:${CLIENT_PORT}`;

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

defineWalkthrough({
  name: 'chat-reconnect',
  title: 'Chat: an answer goes on after the connection was lost',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    const chats = await request.get('/api/chats');
    // Not signed in: the play stopped before the sign-in, so it changed nothing.
    if (chats.status() === 401) return;
    if (!chats.ok()) throw new Error(`Listing the chats failed: HTTP ${chats.status()}`);
    for (const chat of (await chats.json()).items || []) {
      const deleted = await request.delete(`/api/chats/${chat.id}`);
      if (!deleted.ok() && deleted.status() !== 404) {
        throw new Error(`Deleting a chat failed: HTTP ${deleted.status()}`);
      }
    }
  },
  journey: async ({ page, d, t }) => {
    const proxy = await startCutProxy(BASE_URL);
    try {
      // An admin of a fresh install would be sent to the setup wizard first.
      await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
      await page.clock.install();
      await page.goto(`${proxy.origin}/apps/${APP_ID}`);
      await page.waitForFunction(id => {
        const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
        return Boolean(stored && JSON.parse(stored).selectedModel);
      }, APP_ID);
      const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
      const send = () =>
        d.click(visible(page.getByRole('button', { name: t('common.send'), exact: true })));
      const notice = visible(page.getByTestId('answer-connection'));
      const noNotice = () =>
        expect(page.getByTestId('answer-connection')).toHaveCount(0, { timeout: 30_000 });
      const action = visible(page.getByTestId('answer-connection-action'));
      await expect(input).toBeEditable();

      // 1 · The connection breaks in the middle of an answer.
      await d.step(1, 'The connection is lost while an answer is written');
      await d.type(input, 'e2e-slow:400:30');
      await send();
      await expect(visible(page.getByText(/slow-1 slow-2 slow-3/))).toBeVisible({
        timeout: 30_000
      });
      proxy.cut();
      await expect(notice).toHaveText(t('chat.connection.reconnecting'));
      await d.point(notice);
      await d.pause();
      await d.shot({
        slug: '01-reconnecting',
        title: 'The page reconnects on its own',
        description:
          'The text written so far stays. The line under it says "Connection lost. Reconnecting…"; no error text is in the answer.'
      });

      // 2 · The server is back: the answer goes on in the same place.
      await d.step(2, 'The server is back and the answer goes on');
      proxy.restore();
      await expect(visible(page.getByText(/slow-1 slow-2 .*slow-29 slow-30/))).toBeVisible({
        timeout: 60_000
      });
      await noNotice();
      await d.pause();
      await d.shot({
        slug: '02-complete',
        title: 'The whole answer, without a reload',
        description: 'The rest of the answer arrived, each word once, and the line is gone.'
      });

      // 3 · A message is sent into the gap: it never reached the server.
      await d.step(3, 'A message that did not reach the server');
      proxy.cut();
      await d.type(input, 'What does the travel policy say about trains?');
      await send();
      await expect(notice).toHaveText(t('chat.connection.reconnecting'));
      proxy.restore();
      await expect(notice).toContainText(t('chat.connection.notStored'), { timeout: 60_000 });
      await d.point(notice);
      await d.pause();
      await d.shot({
        slug: '03-not-saved',
        title: 'The message was not saved',
        description:
          'The page looked it up: the message is not on the server. It stays in the chat, and "Send again" is offered.'
      });

      // 4 · Send again: one message, one answer.
      await d.step(4, 'Send it again');
      await d.click(action);
      await noNotice();
      await expect(input).toBeEditable();
      await expect(
        page
          .getByText('What does the travel policy say about trains?', { exact: true })
          .filter({ visible: true })
      ).toHaveCount(1);
      await d.pause();
      await d.shot({
        slug: '04-sent-again',
        title: 'Sent once, answered once',
        description: 'The message is in the chat one time, with its answer under it.'
      });

      // 5 · Two minutes without the server: the page asks the person.
      await d.step(5, 'The server stays away for two minutes');
      await d.type(input, 'e2e-slow:400:20');
      await send();
      // The second answer of this kind: the first one stands above it.
      await expect(page.getByText(/^slow-1 slow-2 slow-3/).filter({ visible: true })).toHaveCount(
        2,
        { timeout: 30_000 }
      );
      proxy.cut({ status: 503 });
      await expect(notice).toHaveText(t('chat.connection.reconnecting'));
      await page.clock.fastForward(125_000);
      await expect(notice).toContainText(t('chat.connection.failed'), { timeout: 30_000 });
      await d.point(notice);
      await d.pause();
      await d.shot({
        slug: '05-failed',
        title: 'A clear message and a button',
        description:
          'After two minutes the page stops trying. It says that the answer may still be finished on the server and offers "Try again".'
      });

      // 6 · Try again: the answer was finished meanwhile and is shown.
      await d.step(6, 'Try again shows the answer');
      proxy.restore();
      await d.click(action);
      await expect(visible(page.getByText(/slow-19 slow-20$/))).toBeVisible({ timeout: 60_000 });
      await noNotice();
      await d.pause();
      await d.shot({
        slug: '06-after-retry',
        title: 'The answer after Try again',
        description: 'The server had gone on with the answer. The page shows all of it.'
      });
    } finally {
      await proxy.close();
    }
  }
});
