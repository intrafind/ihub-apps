// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough, signInByApi } from './kit.js';

/**
 * Reviewer groups (#4515): business experts review approval requests besides
 * the administrators. The admin picks the group "Legal" for the File Analyzer
 * on the Routing tab; the demo user is blocked and asks for approval; the bell
 * tells a reviewer, who is in "Legal leads" (a group that inherits from
 * "Legal"); the notification opens the request in an admin area that shows
 * Approval requests only, and the reviewer approves.
 *
 * Routing is switched on the way an admin does it: `modelRouting.json` in
 * enforce mode and a clearance on the stub model with tools, then a cache
 * refresh. The groups, the reviewer's account and the notifications switch go
 * through the admin API. All are put back afterwards.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CONTENTS = path.join(ROOT, 'contents-e2e-walkthrough');
const ROUTING_FILE = path.join(CONTENTS, 'config', 'modelRouting.json');
const DEFAULT_ROUTING = path.join(ROOT, 'server', 'defaults', 'config', 'modelRouting.json');
const CLEARED_MODEL = path.join(CONTENTS, 'models', 'e2e-stub-tools.json');

const GROUP = 'walkthrough-legal';
// The reviewer's own group: it inherits from Legal, so its members review too.
const LEADS = 'walkthrough-legal-leads';
const REVIEWER = Object.freeze({
  username: 'walkthrough-lena',
  // A throwaway account of this run: a new password each time.
  password: randomUUID(),
  name: 'Lena Legal'
});
const APP = 'file-analysis';

const MESSAGES = {
  en: {
    iban: 'Please check the contract payment to DE02 1203 0000 0000 2020 51.',
    reason: 'The cloud model knows our contract templates.',
    name: 'Legal'
  },
  de: {
    iban: 'Bitte prüfe die Vertragszahlung an DE02 1203 0000 0000 2020 51.',
    reason: 'Das Cloud-Modell kennt unsere Vertragsvorlagen.',
    name: 'Recht'
  }
};

let savedRouting = null;
let savedModel = null;

async function refresh(request) {
  const response = await request.post('/api/admin/cache/_refresh');
  if (!response.ok()) throw new Error(`Refreshing the config failed: HTTP ${response.status()}`);
}

async function acceptDisclaimer(context) {
  const current = await context.request.get('/api/disclaimer/acknowledgements/me');
  if (!current.ok()) return;
  const { version, acknowledged } = await current.json();
  if (acknowledged || !version) return;
  await context.request.post('/api/disclaimer/acknowledgements/me', { data: { version } });
}

/** The reviewer's id, or null. */
async function reviewerId(request) {
  const response = await request.get('/api/admin/auth/users');
  if (!response.ok()) return null;
  const { users } = await response.json();
  return Object.values(users).find(user => user.username === REVIEWER.username)?.id || null;
}

/** Enforce mode, the cleared stub model, the legal group and its member. */
async function switchOn(request) {
  savedRouting = fs.existsSync(ROUTING_FILE) ? fs.readFileSync(ROUTING_FILE, 'utf8') : null;
  savedModel = fs.readFileSync(CLEARED_MODEL, 'utf8');
  const routing = JSON.parse(fs.readFileSync(DEFAULT_ROUTING, 'utf8'));
  fs.writeFileSync(ROUTING_FILE, `${JSON.stringify({ ...routing, mode: 'enforce' }, null, 2)}\n`);
  const model = JSON.parse(savedModel);
  fs.writeFileSync(
    CLEARED_MODEL,
    `${JSON.stringify({ ...model, dataHandling: { maxSensitivity: 'confidential' } }, null, 2)}\n`
  );
  const group = await request.post('/api/admin/groups', {
    data: { id: GROUP, name: 'Legal', permissions: {}, inherits: ['users'] }
  });
  if (!group.ok()) throw new Error(`Creating the legal group failed: HTTP ${group.status()}`);
  const leads = await request.post('/api/admin/groups', {
    data: { id: LEADS, name: 'Legal leads', permissions: {}, inherits: [GROUP] }
  });
  if (!leads.ok()) throw new Error(`Creating the leads group failed: HTTP ${leads.status()}`);
  const user = await request.post('/api/admin/auth/users', {
    data: {
      username: REVIEWER.username,
      password: REVIEWER.password,
      name: REVIEWER.name,
      internalGroups: ['users', LEADS]
    }
  });
  if (!user.ok()) throw new Error(`Creating the reviewer failed: HTTP ${user.status()}`);
  await refresh(request);
  const on = await request.put('/api/admin/features', { data: { notifications: true } });
  if (!on.ok()) throw new Error(`Switching notifications on failed: HTTP ${on.status()}`);
}

async function switchOff(request) {
  if (savedModel !== null) fs.writeFileSync(CLEARED_MODEL, savedModel);
  if (savedRouting !== null) fs.writeFileSync(ROUTING_FILE, savedRouting);
  else if (fs.existsSync(ROUTING_FILE)) fs.unlinkSync(ROUTING_FILE);
  savedModel = null;
  savedRouting = null;
  const id = await reviewerId(request);
  if (id) await request.delete(`/api/admin/auth/users/${id}`);
  await request.delete(`/api/admin/groups/${LEADS}`);
  await request.delete(`/api/admin/groups/${GROUP}`);
  await refresh(request);
  await request.put('/api/admin/features', { data: { notifications: false } });
}

defineWalkthrough({
  name: 'model-routing-reviewers',
  title: 'Let business experts review approval requests',
  looks: ['phone', 'dark', 'de'],
  user: ADMIN,
  cleanup: async ({ request }) => {
    // The context's request carries the cookie of whoever signed in last.
    const context = { request };
    await signInByApi(context, USER);
    const response = await request.get('/api/chats');
    if (response.ok()) {
      const { items } = await response.json();
      await Promise.all(items.map(chat => request.delete(`/api/chats/${chat.id}`)));
    }
    await signInByApi(context, ADMIN);
    await switchOff(request);
  },
  journey: async ({ page, d, look, t }) => {
    const context = page.context();
    await switchOn(context.request);
    await acceptDisclaimer(context);
    const text = MESSAGES[look.language];

    // 1 · The admin adds a reviewer group for the File Analyzer, picking the group.
    await d.step(1, 'Add a reviewer group');
    await page.goto('/admin/model-routing');
    await expect(page.getByTestId('model-routing-coverage')).toBeVisible({ timeout: 20_000 });
    const add = page.getByTestId('routing-reviewer-add');
    await add.scrollIntoViewIfNeeded();
    await d.click(add);
    const entry = page.getByTestId('routing-reviewer-0');
    await expect(entry).toBeVisible();
    await d.type(entry.getByLabel(t('admin.modelRouting.reviewers.name')), text.name);
    const groups = entry.getByLabel(t('admin.modelRouting.reviewers.groups'));
    await d.type(groups, GROUP);
    await groups.press('Enter');
    await expect(entry.getByText('Legal', { exact: true }).last()).toBeVisible();
    await d.type(entry.getByLabel(t('admin.modelRouting.reviewers.apps')), APP);
    await entry.scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '01-reviewer-group',
      title: 'A reviewer group',
      description:
        'On the Routing tab, under Models picked by hand: the group Legal, picked from the list, reviews the requests from the File Analyzer. Empty fields match every request.'
    });
    const save = page.getByRole('button', { name: t('admin.ui.save', 'Save Changes') });
    await d.click(save);
    await expect(save).toBeHidden({ timeout: 10_000 });

    // 2 · The demo user is blocked and asks for approval.
    await d.step(2, 'A user asks for approval');
    await signInByApi(context, USER);
    await acceptDisclaimer(context);
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    const send = () => page.getByRole('button', { name: t('common.send'), exact: true });
    const dialog = page.getByTestId('model-clearance-dialog');
    await page.goto(`/apps/${APP}`);
    await expect(input).toBeEditable();
    await page.waitForLoadState('networkidle');
    await expect(async () => {
      if ((await input.inputValue()) !== text.iban) {
        await input.fill('');
        await d.type(input, text.iban);
      }
      await expect(input).toHaveValue(text.iban, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await d.click(send());
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await d.type(dialog.getByTestId('model-clearance-reason'), text.reason);
    await d.click(dialog.getByTestId('model-clearance-request-review'));
    await expect(dialog.getByTestId('model-clearance-review-requested')).toBeVisible({
      timeout: 30_000
    });

    // 3 · The bell tells the reviewer; the notification opens the request.
    await d.step(3, 'The reviewer is told');
    await context.request.post('/api/auth/logout').catch(() => {});
    await signInByApi(context, REVIEWER);
    await acceptDisclaimer(context);
    await page.goto('/apps');
    const bell = page.getByTestId('notification-bell').filter({ visible: true }).first();
    await expect(bell.getByTestId('notification-bell-dot')).toBeVisible({ timeout: 30_000 });
    await d.click(bell);
    const note = page.getByTestId('notification-panel').getByTestId('notification-row').first();
    await expect(note).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-reviewer-notified',
      title: 'The reviewer is told',
      description:
        'The reviewer is in Legal leads, which inherits from Legal. The bell says that someone asked for a model; it names only the model.'
    });
    await d.click(note.getByRole('link').first());
    await expect(page).toHaveURL(/\/admin\/routing-reviews\/[^/]+$/);
    const detail = page.getByTestId('routing-review-detail');
    await expect(detail.getByTestId('routing-review-transcript')).toBeVisible({ timeout: 30_000 });
    await d.pause();
    await d.shot({
      slug: '03-reviewer-request',
      title: 'The request opens',
      description:
        'The reviewer has no other admin rights: the admin area shows Approval requests only, here the chat the user shared.'
    });

    // 4 · The reviewer reads the shared chat and approves.
    await d.step(4, 'The reviewer approves');
    const approve = detail.getByTestId('routing-review-approve');
    await approve.scrollIntoViewIfNeeded();
    await d.click(approve);
    await expect(detail.getByTestId('routing-review-outcome')).toBeVisible();
    await detail.getByTestId('routing-review-outcome').scrollIntoViewIfNeeded();
    await d.pause();
    await d.shot({
      slug: '04-approved',
      title: 'Approved by a reviewer',
      description:
        'The reviewer read the chat the user shared and approved the model for that chat. The decision is in the audit log like an administrator’s.'
    });
  }
});
