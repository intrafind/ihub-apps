// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The sources of a scheduled task: the dialog projects use for their items adds
 * a file, an iHub page and a whole project to a new task. The model is the e2e
 * stub, which repeats what it was sent.
 */

const TASK = { en: 'Weekly project report', de: 'Wöchentlicher Projektbericht' };
const PROJECT = { en: 'Website relaunch', de: 'Website-Relaunch' };
const DOCUMENTS = [
  { name: 'milestones.md', text: '# Milestones\n\nDesign is done. The launch is on 14 March.' },
  { name: 'risks.md', text: '# Risks\n\nThe translation of the help pages is late.' }
];

/** What the play created and switched on, for the cleanup. */
const projects = new Set();
const tasks = new Set();
let switchedOn = [];

defineWalkthrough({
  name: 'scheduled-task-sources',
  title: 'Give a scheduled task files, pages and projects to read',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    for (const id of tasks) await request.delete(`/api/schedules/${id}`);
    tasks.clear();
    for (const id of projects) await request.delete(`/api/projects/${id}`);
    projects.clear();
    if (switchedOn.length > 0) {
      await request.put('/api/admin/features', {
        data: Object.fromEntries(switchedOn.map(id => [id, false]))
      });
    }
    switchedOn = [];
  },
  journey: async ({ page, d, look, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    const known = (await (await request.get('/api/admin/features')).json()).items || [];
    const wanted = ['scheduledTasks', 'projects', 'userProjects'];
    switchedOn = wanted.filter(id => known.find(item => item.id === id)?.enabled === false);
    const on = await request.put('/api/admin/features', {
      data: Object.fromEntries(wanted.map(id => [id, true]))
    });
    expect(on.ok(), 'switch the features on').toBe(true);
    const projectName = PROJECT[look.language];
    const made = await request.post('/api/projects', { data: { name: projectName } });
    expect(made.status(), 'create the project').toBe(201);
    const project = await made.json();
    projects.add(project.id);
    for (const document of DOCUMENTS) {
      const item = await request.post(`/api/projects/${project.id}/items`, {
        data: { kind: 'upload', ref: {}, ...document }
      });
      expect(item.ok(), `add ${document.name}`).toBe(true);
    }

    // 1 · "Add source" opens the dialog of the projects.
    await page.goto('/scheduled/new');
    await page.locator('#task-name').fill(TASK[look.language]);
    await page.locator('#task-app').selectOption('chat');
    await page
      .locator('#task-instructions')
      .fill('Write what is open in the project and what comes next.');
    const section = page.getByTestId('task-files-section');
    const add = section.getByRole('button', { name: t('scheduledTasks.sources.add') });
    await add.scrollIntoViewIfNeeded();
    await d.step(1, 'Add a source to the task');
    await d.click(add);
    const dialog = page.getByRole('dialog');
    const tab = name => dialog.getByRole('tab', { name, exact: true });
    await expect(tab(t('scheduledTasks.sources.projectTab'))).toBeVisible();
    await dialog.locator('#project-item-file').setInputFiles({
      name: 'report-template.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Report\n\n## Open\n\n## Next')
    });
    await d.pause();
    await d.shot({
      slug: '01-add-source',
      title: 'Add source',
      description:
        'The dialog is the one projects use: upload, text, website, page, connected systems and projects.'
    });
    await d.click(dialog.getByRole('button', { name: t('projects.addItem.submit'), exact: true }));
    await expect(dialog).toBeHidden();
    await expect(section.getByText('report-template.md')).toBeVisible();

    // 2 · A page is read again before every run.
    await d.step(2, 'Keep a page up to date');
    await d.click(add);
    await d.click(dialog.locator('[data-tab-id="page"]'));
    await dialog.locator('#project-item-page').selectOption('faq');
    await expect(dialog.getByLabel(t('scheduledTasks.sources.refresh'))).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '02-read-again',
      title: 'Read again before every run',
      description:
        'A page, a website or a document of a connected system is read again before every run, unless you switch it off.'
    });
    await d.click(dialog.getByRole('button', { name: t('projects.addItem.submit'), exact: true }));
    await expect(dialog).toBeHidden();

    // 3 · A whole project, or single documents of it.
    await d.step(3, 'Use a project');
    await d.click(add);
    await d.click(tab(t('scheduledTasks.sources.projectTab')));
    await d.click(dialog.getByRole('option', { name: projectName }));
    await expect(dialog.getByLabel(t('scheduledTasks.sources.wholeProject'))).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '03-whole-project',
      title: 'The whole project',
      description: 'Every run works with the documents the project holds at that time.'
    });
    await d.click(dialog.getByLabel(t('scheduledTasks.sources.singleDocuments')));
    await expect(dialog.getByRole('checkbox', { name: /milestones\.md/ })).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-single-documents',
      title: 'Or single documents',
      description: 'Pick the documents the task needs instead of the whole project.'
    });
    await dialog.getByLabel(t('scheduledTasks.sources.wholeProject')).check();
    await d.click(dialog.getByRole('button', { name: t('scheduledTasks.sources.submitProject') }));
    await expect(dialog).toBeHidden();
    await expect(section.getByText(projectName)).toBeVisible();
    await section.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '05-sources',
      title: 'The sources of the task',
      description:
        'The section lists the project, the file and the page, with what is read again before every run.'
    });

    // 4 · Save and run: the run gets all of them.
    await d.step(4, 'Save the task and run it');
    await d.click(page.getByRole('button', { name: t('scheduledTasks.create') }));
    await expect(page).toHaveURL(/\/scheduled\/(?!new)[^/]+$/);
    const id = page.url().split('/').pop();
    tasks.add(id);
    const task = await (await request.get(`/api/schedules/${id}`)).json();
    expect(task.projectIds).toEqual([project.id]);
    const files = (await (await request.get(`/api/schedules/${id}/files`)).json()).items;
    expect(files.map(file => file.source?.kind ?? 'upload').sort()).toEqual(['page', 'upload']);
    await d.click(page.getByRole('button', { name: t('scheduledTasks.runNow') }));
    const done = page.locator('[data-testid="run-state-badge"][data-state="done"]').first();
    await expect(done).toBeVisible({ timeout: 60_000 });
    await done.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '06-run',
      title: 'A run with the sources',
      description: 'The run finished; Open chat shows what it wrote from the sources.'
    });
  }
});
