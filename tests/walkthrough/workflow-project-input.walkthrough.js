// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A workflow of one's own that works through a project: the Start step asks
 * for a project, Find documents goes through every document of it, and an
 * Ask the assistant step writes a report from them. The person picks the
 * project when starting; the start checks that they may use it. The
 * assistant is the e2e model stub.
 */

const NAME = 'Notes from a project';
const PROJECT_NAME = 'Rivers research';

const NOTES = [
  { name: 'sediment.md', text: '# Sediment\n\nRivers carry sand and silt to the sea.' },
  { name: 'deltas.md', text: '# Deltas\n\nA delta forms where a river drops its sediment.' }
];

const WORKFLOW = {
  name: { en: NAME },
  description: { en: 'Goes through the documents of a project and writes a report.' },
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { project: { type: 'project', label: { en: 'Project' } } }
    },
    {
      id: 'find',
      kind: 'find-documents',
      title: { en: 'Find the notes' },
      source: 'project',
      project: { ref: 'input.project' },
      content: 'full',
      limit: 1000
    },
    {
      id: 'report',
      kind: 'agent-step',
      title: { en: 'Write the report' },
      instructions: 'Write a short report from the notes.',
      variables: { find: { ref: 'steps.find.output.documents' } }
    }
  ],
  results: { report: 'steps.report.output.text' }
};

/** Projects and features the play changed, for the cleanup. */
const created = new Set();
let switchedOn = [];

/** Turn features on and remember which were off. */
async function switchOn(request, ids) {
  const features = await (await request.get('/api/admin/features')).json();
  const off = ids.filter(id => !features.features?.find(feature => feature.id === id)?.enabled);
  const data = Object.fromEntries(ids.map(id => [id, true]));
  expect((await request.put('/api/admin/features', { data })).ok(), 'switch on').toBe(true);
  return off;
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
  name: 'workflow-project-input',
  title: 'Work through the documents of a project',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await removeOwn(request);
    for (const id of created) await request.delete(`/api/projects/${id}`);
    created.clear();
    if (switchedOn.length) {
      await request.put('/api/admin/features', {
        data: Object.fromEntries(switchedOn.map(id => [id, false]))
      });
    }
    switchedOn = [];
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    switchedOn = await switchOn(request, [
      'workflows',
      'userWorkflows',
      'projects',
      'userProjects'
    ]);

    const project = await request.post('/api/projects', { data: { name: PROJECT_NAME } });
    expect(project.status(), `create the project: ${await project.text()}`).toBe(201);
    const projectId = (await project.json()).id;
    created.add(projectId);
    for (const note of NOTES) {
      const item = await request.post(`/api/projects/${projectId}/items`, {
        data: { kind: 'upload', ref: {}, ...note }
      });
      expect(item.ok(), `add ${note.name}: ${await item.text()}`).toBe(true);
    }
    await removeOwn(request);
    const saved = await request.post('/api/user-workflows', { data: { workflow: WORKFLOW } });
    expect(saved.status(), `create the workflow: ${await saved.text()}`).toBe(201);
    const workflowId = (await saved.json()).id;

    // 1 · The step looks in the project picked at the start.
    await d.step(1, 'Look in a project');
    await page.goto(`/workflows/mine/${workflowId}`);
    const list = page.getByTestId('step-list');
    await expect(list).toBeVisible({ timeout: 20_000 });
    await d.click(list.getByRole('button', { name: /Find the notes/ }));
    const form = page.locator('#step-form-find');
    const where = form.getByLabel(t('workflows.simpleSteps.fields.lookIn'));
    await expect(where).toHaveValue('project:input.project');
    await expect(form).toContainText(t('workflows.simpleSteps.hints.lookInProject'));
    await d.point(where);
    await d.pause();
    await d.shot({
      slug: '01-look-in-project',
      title: 'Find documents in a project',
      description:
        'The Start step asks for a project. Find documents looks in it; without search words it goes through every document of the project.'
    });

    // 2 · The start dialog lists the person's projects.
    await d.step(2, 'Pick the project and run');
    await page.goto('/workflows/mine');
    const card = page.getByTestId('user-workflow-card').filter({ hasText: NAME });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await d.click(
      card.getByRole('button', { name: t('workflows.personal.actions.runNamed', { name: NAME }) })
    );
    const dialog = page.getByRole('dialog');
    const picker = dialog.getByLabel(/^Project/);
    await picker.selectOption(projectId);
    await d.point(picker);
    await d.pause();
    await d.shot({
      slug: '02-pick-project',
      title: 'Pick one of your projects',
      description:
        'The start dialog lists the projects you may use. The run checks that you may use the project before it starts.'
    });
    await d.click(dialog.getByRole('button', { name: t('workflows.startModal.start') }));

    // 3 · The report from every document of the project.
    await d.step(3, 'Read the report');
    await expect(page).toHaveURL(/\/workflows\/runs\/[^/]+$/);
    await expect(
      page
        .getByTestId('run-state-badge')
        .filter({ hasText: t('runState.done') })
        .first()
    ).toBeVisible({ timeout: 20_000 });
    const executionId = page.url().split('/').pop();
    const run = await (await request.get(`/api/workflows/executions/${executionId}`)).json();
    const found = run.steps.find.output.documents;
    expect(found.map(doc => doc.title).sort()).toEqual(['Deltas', 'Sediment']);
    expect(found.every(doc => doc.text.includes('river') || doc.text.includes('Rivers'))).toBe(
      true
    );
    const result = page.getByTestId('run-result');
    await expect(result).toBeVisible();
    await d.point(result);
    await d.pause();
    await d.shot({
      slug: '03-report',
      title: 'The report',
      description:
        'Find documents went through both documents of the project and read them. The assistant wrote the report from them.'
    });
  }
});
