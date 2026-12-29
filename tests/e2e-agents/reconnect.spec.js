// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import {
  composer,
  openApp,
  restartServer,
  sendMessage,
  serverStatus,
  shown,
  signInPage,
  stub,
  transcript,
  unique
} from './helpers.mjs';
import { BASE_URL, USER } from '../config/agents-scenario.mjs';
import { startCutProxy } from '../config/cut-proxy.mjs';

/**
 * The server process dies in the middle of an answer and comes back, with the
 * chat open in a real browser. The server continues the answer
 * (docs/background-runs.md); the page keeps its text, says that it reconnects,
 * and shows the rest without a reload. In both ways a turn is streamed
 * (`@matrix`).
 *
 * The page is opened through a reverse proxy of the test's own, which passes the
 * loss of the server on to the browser (`cut-proxy.mjs`).
 *
 * It restarts the server and is tagged `@slow`: it runs in the full suite and the
 * matrix, never in the pull request gate, so `agents-spec-map.json` has no row for
 * it. A pull request is covered by `tests/unit/client/chat-reconnect.test.jsx`.
 */

/** What the page must never write into an answer whose connection broke. */
const ERROR_TEXT = /Stream reading error|Error parsing server events|network error|Failed to/i;

const WORDS = Array.from({ length: 24 }, (_, index) => `slow-${index + 1}`);

let proxy;
test.beforeEach(async () => {
  proxy = await startCutProxy(BASE_URL);
});
test.afterEach(async () => {
  await proxy.close();
  await stub.releaseAll();
});

test(
  'an answer goes on in the open page after the server was killed while it was written',
  { tag: ['@slow', '@matrix'] },
  async ({ page }) => {
    test.setTimeout(300_000);
    // With `runs.chatJobs` off an answer is not continued: it ends as interrupted.
    const { overlay } = await serverStatus();
    const continues = overlay?.platform?.runs?.chatJobs !== false;
    await signInPage(page, USER);
    await openApp(page, 'chat');
    // The same app through the proxy; the sign-in cookie holds for every port.
    await page.goto(`${proxy.origin}/apps/chat`);
    await expect(composer(page)).toBeEditable();
    let loads = 0;
    page.on('load', () => (loads += 1));

    const question = unique(`e2e-slow:500:${WORDS.length}`);
    await sendMessage(page, question);
    await expect(shown(page, /slow-1 slow-2/)).toBeVisible({ timeout: 30_000 });

    proxy.cut();
    const back = restartServer({ signal: 'SIGKILL' });
    const notice = page.getByTestId('answer-connection').filter({ visible: true });
    await expect(notice).toHaveAttribute('data-state', 'reconnecting', { timeout: 10_000 });
    await expect(notice).toHaveText('Connection lost. Reconnecting…');
    await expect(shown(page, /slow-1 slow-2/), 'what was written stays').toBeVisible();
    await back;
    proxy.restore();

    if (continues) {
      await expect(shown(page, new RegExp(WORDS.join(' ')))).toBeVisible({ timeout: 90_000 });
      await expect(
        page.getByTestId('answer-resumed').filter({ visible: true }),
        'the line that says it was continued'
      ).toBeVisible();
    } else {
      // The server settles such an answer two minutes after its question at the earliest.
      await expect(
        shown(page, /The server stopped while this answer was being written/)
      ).toBeVisible({ timeout: 180_000 });
    }
    await expect(notice).toHaveCount(0);
    await expect(transcript(page).getByText(ERROR_TEXT)).toHaveCount(0);
    expect(loads, 'the page was not reloaded').toBe(0);

    // One question, one answer in the store.
    const chatId = new URL(page.url()).pathname.split('/c/')[1];
    await expect
      .poll(async () => {
        const chat = await (await page.request.get(`/api/chats/${chatId}`)).json();
        return chat.messages.map(message => message.role);
      })
      .toEqual(['user', 'assistant']);
  }
);
