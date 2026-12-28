// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { mockIFinderBrowser } from '../e2e/helpers/ifinderBrowserRoutes.js';

/**
 * A workflow takes its documents from where they are, as a chat does: the
 * start dialog's "Add files" uploads from this device or takes files from a
 * project or from iFinder, and an input of type "iFinder search" takes a
 * search, with its words, filters and search profile. The run goes through
 * every document that search finds; it does not copy the documents now.
 *
 * iFinder is never called: its browser is answered from the shared fixtures
 * (`tests/e2e/helpers/ifinderBrowserRoutes.js`), and the probe that says iFinder
 * hands documents to the user is answered here. The project is a real user
 * project with two typed notes. The journey stops before the run, which would
 * read iFinder. The cleanup deletes the workflow and the project and switches
 * the features back off.
 */

const WORKFLOW_ID = 'walkthrough-lease-review';

const WORKFLOW = {
  id: WORKFLOW_ID,
  name: { en: 'Lease review', de: 'Mietverträge prüfen' },
  description: {
    en: 'Goes through every lease of a search and lists the notice periods.',
    de: 'Geht jeden Mietvertrag einer Suche durch und listet die Kündigungsfristen.'
  },
  version: '1.0.0',
  enabled: true,
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        leases: {
          type: 'search',
          required: true,
          label: { en: 'Which leases', de: 'Welche Mietverträge' }
        },
        references: {
          type: 'files',
          label: { en: 'Reference documents', de: 'Referenzdokumente' },
          description: {
            en: 'Your own rules for notice periods, if any',
            de: 'Ihre eigenen Regeln für Kündigungsfristen, falls vorhanden'
          }
        }
      }
    },
    {
      id: 'find',
      kind: 'find-documents',
      title: { en: 'Find the leases', de: 'Mietverträge finden' },
      source: 'ifinder',
      search: { ref: 'input.leases' },
      limit: 500
    },
    {
      id: 'report',
      kind: 'write-result',
      title: { en: 'Write the list', de: 'Liste schreiben' },
      name: 'leases.md',
      template: '# Leases'
    }
  ],
  results: { report: 'steps.report.output.artifact.text' }
};

const PROJECT_NAME = { en: 'Tenancy rules', de: 'Mietregeln' };

const NOTES = [
  {
    name: 'notice-periods.md',
    text: '# Notice periods\n\nOffice leases: six months to the end of a quarter.'
  },
  {
    name: 'rent-index.md',
    text: '# Rent index\n\nIndexed rents follow the consumer price index, once a year.'
  }
];

/** The search the journey picks, in the language of the look. */
const QUERIES = { en: 'lease', de: 'Mietvertrag' };

/** Projects the play created, for the cleanup. */
const created = new Set();

/** Turn features on and remember which were off. */
async function switchOn(request, ids) {
  const features = await (await request.get('/api/admin/features')).json();
  const off = ids.filter(id => !features.features?.find(feature => feature.id === id)?.enabled);
  const data = Object.fromEntries(ids.map(id => [id, true]));
  expect((await request.put('/api/admin/features', { data })).ok(), 'switch on').toBe(true);
  return off;
}

let switchedOn = [];

defineWalkthrough({
  name: 'workflow-file-sources',
  title: 'Give a workflow files from a project and a search from iFinder',
  looks: ['de'],
  cleanup: async ({ request }) => {
    const removed = await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    if (removed.status() === 401) return;
    for (const id of created) await request.delete(`/api/projects/${id}`);
    created.clear();
    if (switchedOn.length) {
      await request.put('/api/admin/features', {
        data: Object.fromEntries(switchedOn.map(id => [id, false]))
      });
    }
    switchedOn = [];
  },
  journey: async ({ page, d, t, look }) => {
    const de = look.language === 'de';
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const request = page.request;
    switchedOn = await switchOn(request, ['workflows', 'projects', 'userProjects']);

    await request.delete(`/api/workflows/${WORKFLOW_ID}`);
    const saved = await request.post('/api/workflows', { data: WORKFLOW });
    expect(saved.status(), `save the workflow: ${await saved.text()}`).toBe(201);

    const project = await request.post('/api/projects', {
      data: { name: de ? PROJECT_NAME.de : PROJECT_NAME.en }
    });
    expect(project.status(), `create the project: ${await project.text()}`).toBe(201);
    const projectId = (await project.json()).id;
    created.add(projectId);
    for (const note of NOTES) {
      const item = await request.post(`/api/projects/${projectId}/items`, {
        data: { kind: 'upload', ref: {}, ...note }
      });
      expect(item.ok(), `add ${note.name}: ${await item.text()}`).toBe(true);
    }

    // iFinder hands documents to this user; its browser answers from the fixtures.
    await mockIFinderBrowser(page);
    await page.route('**/api/integrations/ifinder/files', route =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { integration: 'ifinder', kind: 'document-provider' } })
        : route.fallback()
    );

    // 1 · The start dialog asks for a search and offers files from several places.
    await page.goto('/workflows');
    const cardName = de ? WORKFLOW.name.de : WORKFLOW.name.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await d.step(1, 'Start the workflow');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog');
    const pick = dialog.getByRole('button', { name: de ? 'Welche Mietverträge' : 'Which leases' });
    await expect(pick).toHaveText(t('workflows.searchInput.pick'));
    await d.pause();
    await d.shot({
      slug: '01-start-dialog',
      title: 'A search and files',
      description:
        'The start dialog asks for a search in iFinder and for reference documents. The run goes through every document the search finds.'
    });

    // 2 · The iFinder browser, in search mode: words and filters, no picking of documents.
    await d.step(2, 'Pick a search in iFinder');
    await d.click(pick);
    const browser = page.getByRole('dialog').last();
    const query = browser.getByRole('searchbox').first();
    await expect(query).toBeVisible({ timeout: 20_000 });
    await d.type(query, QUERIES[look.language]);
    await query.press('Enter');
    const keep = browser.getByRole('button', {
      name: t('ifinderBrowser.workflow.results.keepSearch')
    });
    await expect(keep).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '02-search',
      title: 'The search in iFinder',
      description:
        'The iFinder browser shows what the search finds. "Use this search" takes the words, the filters and the search profile, not the documents.'
    });

    // 3 · The search is kept under a name and shows in the start dialog.
    await d.step(3, 'Use this search');
    await d.click(keep);
    const submit = browser.getByRole('button', {
      name: t('ifinderBrowser.workflow.review.submitSearch'),
      exact: true
    });
    await expect(submit).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-search-review',
      title: 'A search for the workflow',
      description:
        'The review names the search and says that the run reads the documents it finds when it starts, with the rights of the person who starts it.'
    });
    await d.click(submit);
    const chip = page.getByTestId('workflow-search-leases');
    await expect(pick).toHaveText(t('workflows.searchInput.change'), { timeout: 10_000 });
    await expect(chip).toContainText('contracts');

    // 4 · "Add files": upload, a project or iFinder.
    await d.step(4, 'Add reference documents');
    const add = dialog.getByRole('button', {
      name: de ? 'Referenzdokumente' : 'Reference documents'
    });
    await d.click(add);
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem')).toHaveCount(3);
    await d.pause();
    await d.shot({
      slug: '04-add-files',
      title: 'Files from where they are',
      description:
        'Add files uploads from this device or takes files from a project or from iFinder. A connected storage shows here too when it is set up.'
    });

    // 5 · Some documents of a project.
    await d.step(5, 'Take two documents from a project');
    await d.click(menu.getByRole('menuitem', { name: t('workflows.fileSources.fromProject') }));
    const projectDialog = page.getByTestId('project-files-dialog');
    await expect(projectDialog).toBeVisible();
    await projectDialog.getByTestId('project-files-project').selectOption(projectId);
    await d.click(projectDialog.getByTestId('project-files-some'));
    const items = projectDialog.getByTestId('project-files-item');
    await expect(items).toHaveCount(NOTES.length, { timeout: 20_000 });
    await d.click(items.nth(0));
    await d.click(items.nth(1));
    await d.pause();
    await d.shot({
      slug: '05-project-files',
      title: 'Documents of a project',
      description:
        'Pick a project you may use, then the whole project or some of its documents. The run reads them when it starts.'
    });

    // 6 · The start dialog lists the search and the two documents.
    await d.step(6, 'Ready to start');
    await d.click(projectDialog.getByTestId('project-files-add'));
    await expect(projectDialog).toBeHidden();
    const files = page.getByTestId('workflow-files-references');
    for (const note of NOTES) await expect(files).toContainText(note.name);
    await d.pause();
    await d.shot({
      slug: '06-ready',
      title: 'A search and two documents',
      description:
        'The start dialog shows the search and the two project documents. Each can be removed; nothing is copied until the run starts.'
    });
  }
});
