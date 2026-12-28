// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import { expect, request as playwrightRequest } from '@playwright/test';
import { ADMIN, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Admin → Governance → Read chats of a person: a member gives a reason, sees the chats of the
 * person and reads one. Without the access the same chat does not open.
 */

/** The client port of `playwright.walkthrough.config.js`, with the same override. */
const CLIENT_PORT = Number(process.env.E2E_WALKTHROUGH_CLIENT_PORT) || 5187;
const MEMBERS = '/api/admin/governance/members';
const ACCESSES = '/api/admin/governance/accesses';
const USERS = '/api/admin/auth/users';
const ADMIN_ID = 'user_demo_admin';
const PERSON = { username: 'mia.berger', name: 'Mia Berger', email: 'mia.berger@example.com' };
const PASSWORD = `Read-${randomUUID()}`;

async function endAccesses(request) {
  const response = await request.get(ACCESSES);
  if (!response.ok()) return;
  const { items } = await response.json();
  for (const { id } of items) await request.delete(`${ACCESSES}/${id}`);
}

async function removePerson(request) {
  const { users = {} } = await (await request.get(USERS)).json();
  for (const [id, { username }] of Object.entries(users)) {
    if (username === PERSON.username) await request.delete(`${USERS}/${id}`);
  }
}

defineWalkthrough({
  name: 'governance-read-chat',
  title: 'Read a chat of another person with a reason',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    await signInByApi({ request }, ADMIN);
    await endAccesses(request);
    await request.delete(`${MEMBERS}/${ADMIN_ID}`);
    await removePerson(request);
  },
  journey: async ({ page, d, t }) => {
    const { request } = page.context();
    await removePerson(request);
    const created = await request.post(USERS, {
      data: { ...PERSON, password: PASSWORD, internalGroups: ['users'], active: true }
    });
    expect(created.ok(), `creating a person: ${await created.text()}`).toBe(true);

    // The person asks something, signed in on their own.
    const theirs = await playwrightRequest.newContext({
      baseURL: `http://localhost:${CLIENT_PORT}`
    });
    await signInByApi({ request: theirs }, { username: PERSON.username, password: PASSWORD });
    const chatId = `chat-${randomUUID()}`;
    const turn = await theirs.post(`/api/apps/chat/chat/${chatId}`, {
      data: { messages: [{ role: 'user', content: 'What is iHub?', messageId: 'm1' }] },
      headers: { accept: 'text/event-stream' },
      timeout: 30_000
    });
    expect(turn.ok(), `asking a question: ${turn.status()}`).toBe(true);
    await theirs.dispose();

    const joined = await request.post(MEMBERS, { data: { userIds: [ADMIN_ID] } });
    expect(joined.ok()).toBe(true);
    await endAccesses(request);
    expect((await request.get(`/api/chats/${chatId}`)).status(), 'without an access').toBe(404);

    // 1 · The card members get.
    await d.step(1, 'Choose a person and give a reason');
    await page.goto('/admin/governance');
    const card = page.getByTestId('chat-access');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.getByRole('button', { name: t('admin.governance.export.person') }).click();
    await card.getByRole('option', { name: PERSON.name }).click();
    const reason = card.getByLabel(t('admin.governance.access.reason'), { exact: true });
    await reason.fill('Ticket 4711: the person asked us to check an answer');
    await card.scrollIntoViewIfNeeded();
    await d.point(reason);
    await d.pause();
    await d.shot({
      slug: '01-reason',
      title: 'A person, a reason and an end',
      description: 'Without a reason, a member cannot open a chat.'
    });

    // 2 · The chats.
    await d.step(2, 'See the chats of this person');
    await card.getByRole('button', { name: t('admin.governance.access.open') }).click();
    const heading = page.getByRole('heading', {
      name: t('admin.governance.access.ofPerson', { name: PERSON.name })
    });
    await expect(heading).toBeVisible();
    const chat = page.getByRole('main').locator(`a[href$="${chatId}"]`);
    await expect(chat).toBeVisible();
    await d.point(chat);
    await d.pause();
    await d.shot({
      slug: '02-chats',
      title: 'The chats of the person',
      description: 'Title, date, app and number of messages, and when the access ends.'
    });

    // 3 · A chat.
    await d.step(3, 'Read a chat');
    await chat.click();
    const note = page.getByRole('note');
    await expect(note).toContainText(PERSON.name);
    await expect(page.getByText('What is iHub?').first()).toBeVisible();
    await d.point(note);
    await d.pause();
    await d.shot({
      slug: '03-read-only',
      title: 'A chat of another person, read-only',
      description: 'The bar on top says whose chat it is, the reason, and that it is on record.'
    });

    // 4 · The open access, and the record.
    await d.step(4, 'See and end open accesses');
    await page.goto('/admin/governance');
    const list = page.getByTestId('chat-access-list');
    await expect(list).toBeVisible({ timeout: 20_000 });
    await list.scrollIntoViewIfNeeded();
    await d.point(list);
    await d.pause();
    await d.shot({
      slug: '04-open-accesses',
      title: 'The open accesses of all members',
      description: 'Every member sees them and can end them.'
    });
    await d.step(5, 'See the accesses on record');
    const record = page.getByTestId('governance-record');
    await record.getByRole('button', { name: t('admin.governance.record.accesses') }).click();
    await expect(record.getByText(/Ticket 4711/).first()).toBeVisible();
    await record.scrollIntoViewIfNeeded();
    await d.point(record);
    await d.pause();
    await d.shot({
      slug: '05-on-record',
      title: 'Accesses on record',
      description: 'Who opened the chats of whom, when and why.'
    });
    await endAccesses(request);
  }
});
