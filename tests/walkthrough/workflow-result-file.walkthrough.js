// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The file a workflow writes is kept: started from a chat, the workflow's
 * Write result file is a file of its answer, which opens there, is still
 * there when the chat is opened again, and can be downloaded from the run.
 */

const NAME = 'Write a river brief';
const FILE = 'River brief.md';
/** The chat app the journey lets offer workflows, and the workflow it lists. */
const CHAT_APP = 'chat';
const LISTED = 'law-consultation-upload';

const WORKFLOW = {
  name: { en: NAME },
  description: { en: 'Writes a short brief about a river as a file.' },
  steps: [
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
    {
      id: 'brief',
      kind: 'write-result',
      name: 'River brief',
      template:
        '# {{topic}}\n\nA short brief about {{topic}}.\n\n- Where it rises\n- Where it reaches the sea',
      variables: { topic: 'input.topic' }
    }
  ],
  results: { brief: 'steps.brief.output.artifact' }
};

/** The visible copy of a locator: the chat also holds hidden ones for the other width. */
const visible = locator => locator.filter({ visible: true }).first();

/** Let the chat app offer workflows, or take that back (`on: false`). */
async function offerWorkflows(request, on) {
  const read = await request.get(`/api/admin/apps/${CHAT_APP}`);
  if (!read.ok()) return read;
  const app = await read.json();
  const workflows = (app.workflows || []).filter(id => id !== LISTED);
  const next = { ...app, workflows: on ? [...workflows, LISTED] : workflows };
  if (next.workflows.length === 0) delete next.workflows;
  return request.put(`/api/admin/apps/${CHAT_APP}`, { data: next });
}

/** Removes the personal workflows this journey made. */
async function removeOwn(request) {
  const list = await request.get('/api/user-workflows?scope=mine');
  if (!list.ok()) return;
  for (const item of (await list.json()).items || []) {
    const name = typeof item.name === 'string' ? item.name : item.name?.en;
    if (name === NAME) await request.delete(`/api/user-workflows/${item.id}`);
  }
}

defineWalkthrough({
  name: 'workflow-result-file',
  title: 'The file a workflow writes is kept with the chat and the run',
  cleanup: async ({ request }) => {
    await offerWorkflows(request, false);
    await removeOwn(request);
    await request.put('/api/admin/features', {
      data: { workflows: false, userWorkflows: false }
    });
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    expect(
      (
        await request.put('/api/admin/features', {
          data: { workflows: true, userWorkflows: true }
        })
      ).ok(),
      'switch on workflows and personal workflows'
    ).toBe(true);
    expect((await offerWorkflows(request, true)).ok(), 'let the chat app offer workflows').toBe(
      true
    );
    await removeOwn(request);
    const created = await request.post('/api/user-workflows', { data: { workflow: WORKFLOW } });
    expect(created.status(), `create: ${await created.text()}`).toBe(201);
    const workflowId = (await created.json()).id;

    // 1 · Start the workflow from a chat; the message after the mention is the topic.
    await d.step(1, 'Start the workflow from a chat');
    await page.goto(`/apps/${CHAT_APP}`);
    await page.waitForFunction(id => {
      const stored = window.sessionStorage.getItem(`ai_hub_app_settings_${id}`);
      return Boolean(stored && JSON.parse(stored).selectedModel);
    }, CHAT_APP);
    const input = visible(page.getByRole('textbox', { name: t('chat.inputLabel') }));
    const send = visible(page.getByRole('button', { name: t('common.send'), exact: true }));
    await d.type(input, '@Write');
    const option = page.getByRole('listitem').filter({ hasText: NAME }).first();
    await expect(option).toContainText(t('mentions.myWorkflow'));
    await d.click(option);
    await expect(input).toHaveValue(`@${workflowId} `);
    await input.press('End');
    await input.pressSequentially('Danube');
    await d.click(send);

    // 2 · The answer carries the file the workflow wrote.
    await d.step(2, 'The file is part of the answer');
    const card = visible(page.getByTestId('generated-file-card').filter({ hasText: FILE }));
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(visible(page.getByText('A short brief about Danube.'))).toBeVisible();
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-answer-file',
      title: 'The file in the answer',
      description:
        'The workflow wrote its result as a file. The answer shows the text and the file "River brief.md", which opens, downloads and can be copied to a project like any file of the chat.'
    });

    // 3 · Open the chat again: the file was kept with it.
    await d.step(3, 'Open the chat again');
    await page.reload();
    const kept = visible(page.getByTestId('generated-file-card').filter({ hasText: FILE }));
    await expect(kept).toBeVisible({ timeout: 30_000 });
    await d.click(kept.getByTestId('generated-file-open'));
    await expect(visible(page.getByText('Where it reaches the sea'))).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-open-file',
      title: 'Kept with the chat',
      description:
        'After the chat is opened again the file is still part of the answer, and it opens next to the chat. Later questions in the chat, and workflows started there, can read it.'
    });

    // The run keeps its own copy, which downloads under the file's name.
    const runs = await request.get('/api/workflows/my-executions?limit=50');
    const run = ((await runs.json()).items || []).find(item => item.workflowId === workflowId);
    expect(run, 'the run is listed').toBeTruthy();
    const state = await (await request.get(`/api/workflows/executions/${run.executionId}`)).json();
    const artifactId = state.results?.brief?.artifactId;
    expect(artifactId, 'the result names its file').toMatch(/^[a-f0-9]{32}$/);
    const file = await request.get(
      `/api/workflows/executions/${run.executionId}/artifacts/${artifactId}`
    );
    expect(file.status()).toBe(200);
    expect(file.headers()['content-disposition']).toContain('River brief.md');
    expect(await file.text()).toContain('A short brief about Danube.');
  }
});
