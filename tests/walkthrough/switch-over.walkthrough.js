// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * Admin → Switch-over: an admin uploads an export of custom GPTs, reads what
 * gets lost, imports the assistants, and compares the answers of the new app
 * with the old ones without knowing which is which.
 *
 * The export in `fixtures/switch-over/` is made up for this journey. The new
 * app is answered by the model stub (`switchOverReplyFor`): one answer is as
 * good as the old one, one is better, one is worse.
 */

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'switch-over');
const FEATURES = ['switchOver', 'projects', 'integrations'];
const TRAVEL = 'Travel desk';

let featuresBefore = null;

/** Removes the switch-overs and what they imported. */
async function cleanup({ request }) {
  const list = await request.get('/api/admin/switch-overs');
  if (list.ok()) {
    for (const { id } of (await list.json()).items) {
      const run = await (await request.get(`/api/admin/switch-overs/${id}`)).json();
      for (const { imported } of run.assistants) {
        if (!imported) continue;
        await request.delete(`/api/admin/apps/${imported.appId}`);
        if (imported.projectId) await request.delete(`/api/admin/projects/${imported.projectId}`);
        for (const integration of imported.integrationIds) {
          await request.delete(`/api/admin/integrations/${integration}`);
        }
      }
      const removed = await request.delete(`/api/admin/switch-overs/${id}`);
      if (!removed.ok()) throw new Error(`Deleting the export failed: HTTP ${removed.status()}`);
    }
  }
  if (featuresBefore) await request.put('/api/admin/features', { data: featuresBefore });
}

/** Scroll an element to the top of the window, below the header of the page. */
const show = locator =>
  locator.evaluate(element => {
    element.style.scrollMarginTop = '80px';
    element.scrollIntoView({ block: 'start' });
  });

defineWalkthrough({
  name: 'switch-over',
  title: 'An admin moves custom GPTs to iHub and compares the answers',
  looks: ['phone', 'dark', 'de'],
  cleanup,
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const { items } = await (await page.request.get('/api/admin/features')).json();
    featuresBefore = Object.fromEntries(
      FEATURES.map(id => [id, items.find(feature => feature.id === id)?.enabled === true])
    );
    const switched = await page.request.put('/api/admin/features', {
      data: Object.fromEntries(FEATURES.map(id => [id, true]))
    });
    expect(switched.ok()).toBe(true);
    const text = (key, values) => t(`admin.switchOver.${key}`, values);
    // The lines of the report come from the server, in the language of the UI.
    // The video has no look of its own: it plays in English.
    const line = texts => texts[d.look?.language ?? 'en'];

    // 1 · Upload.
    await page.goto('/admin/switch-over');
    await d.step(1, 'Upload an export');
    const upload = page.getByTestId('switch-over-upload');
    await expect(upload.getByText(text('upload.limits', { files: 20, size: 200 }))).toBeVisible();
    await upload
      .getByLabel(text('upload.files'))
      .setInputFiles(fs.readdirSync(FIXTURES).map(name => path.join(FIXTURES, name)));
    await d.pause();
    await d.shot({
      slug: '01-upload',
      title: 'Upload an export',
      description:
        'The limits are said before the upload. "Which files do I need?" lists the files of each product.'
    });
    await d.click(upload.getByRole('button', { name: text('upload.submit') }));

    // 2 · The assistants, and the whole export in numbers.
    const run = page.getByTestId('admin-switch-over');
    await expect(run).toBeVisible({ timeout: 30_000 });
    await d.step(2, 'See what the export holds');
    await expect(
      run.getByRole('checkbox', { name: text('assistants.choose', { name: TRAVEL }) })
    ).toBeChecked();
    await d.pause();
    await d.shot({
      slug: '02-assistants',
      title: 'The assistants of the export',
      description:
        'Five numbers for the whole export, then each assistant with what it holds and how much of it gets lost.'
    });

    // 3 · What gets lost.
    await d.step(3, 'Read what gets lost');
    const lost = run.getByTestId('switch-over-lines-lost');
    await expect(lost).toHaveAttribute('open', '');
    await expect(
      lost.getByText(line({ en: 'File hotel-list-2026.xlsx', de: 'Datei hotel-list-2026.xlsx' }))
    ).toBeVisible();
    await show(run.locator('#switch-over-report'));
    await d.pause();
    await d.shot({
      slug: '03-losses',
      title: 'What gets lost, with the reason',
      description:
        'Losses are open and come first. Lines with the same reason stand together; the button says how many more there are.'
    });

    // 4 · The values behind a line.
    await d.step(4, 'Open the values behind a line');
    const manual = run.getByTestId('switch-over-lines-manual');
    const values = manual.getByRole('button', {
      name: text('report.showValues_other').replace('{{count, number}}', '17')
    });
    await expect(values).toHaveAttribute('aria-expanded', 'false');
    await values.scrollIntoViewIfNeeded();
    await d.click(values);
    await expect(manual.getByText('robin.demo@example.com', { exact: true })).toBeVisible();
    const hide = manual.getByRole('button', { name: text('report.hideValues_other') });
    await show(hide.locator('..'));
    await d.pause();
    await d.shot({
      slug: '04-values',
      title: 'All values a line stands for',
      description:
        'One line per decision. The button says how many values stand behind it, and opens them with their place in the export.'
    });
    await d.click(hide);

    // 5 · Import.
    await d.step(5, 'Import the assistants');
    const form = run.getByTestId('switch-over-import');
    const submit = form.getByRole('button', { name: text('import.submit_other', { count: 3 }) });
    await expect(submit).toBeDisabled();
    await expect(form.getByRole('combobox')).toHaveCount(1);
    await show(run.locator('#switch-over-import'));
    await d.click(form.getByRole('checkbox', { name: text('import.read') }));
    await expect(submit).toBeEnabled();
    await d.pause();
    await d.shot({
      slug: '05-import',
      title: 'The import names the losses once more',
      description:
        'The button works only after the admin ticked that they read the losses. A connection shows where it leads.'
    });
    await d.click(submit);
    const result = run.getByTestId('switch-over-import-result');
    await expect(result).toBeVisible({ timeout: 60_000 });
    await expect(result).toContainText(text('import.result_other', { done: 3, count: 3 }));
    await show(run.locator('#switch-over-assistants'));
    await d.pause();
    await d.shot({
      slug: '06-imported',
      title: 'The imported assistants',
      description: 'Each has a link to its app, which is switched off, and to the comparison.'
    });

    // 6 · Compare.
    await d.step(6, 'Ask the new app the same questions');
    await d.click(run.getByRole('link', { name: text('assistants.compareOf', { name: TRAVEL }) }));
    const start = page.getByTestId('switch-over-compare-form');
    await expect(start).toBeVisible();
    await start.getByLabel(text('start.judge')).selectOption({ index: 1 });
    await d.pause();
    await d.shot({
      slug: '07-start-comparison',
      title: 'Start a comparison',
      description:
        'The questions come from the export or are typed in. A model can rate too; people always can.'
    });
    await d.click(start.getByRole('button', { name: text('start.submit') }));

    // 7 · Rate blind.
    const comparison = page.getByTestId('admin-switch-over-comparison');
    await expect(comparison).toBeVisible();
    await d.step(7, 'Rate the answers blind');
    const reveal = comparison.getByRole('button', { name: text('compare.reveal') });
    await expect(reveal).toBeVisible({ timeout: 60_000 });
    const first = comparison.getByTestId('switch-over-question-1');
    await expect(first).toContainText(text('compare.answer', { side: 'A' }));
    await expect(comparison.getByText(text('compare.newAnswer', {}), { exact: true })).toHaveCount(
      0
    );
    await d.pause();
    await d.shot({
      slug: '08-rate-blind',
      title: 'Two answers, A and B',
      description: 'Nothing says which answer is the old one, also not after a question is rated.'
    });
    await d.click(first.getByRole('button', { name: text('compare.better.same') }));
    await expect(first).toContainText(text('compare.ratedHidden'));
    const second = comparison.getByTestId('switch-over-question-2');
    // The person knows the policy: the train is the rule for a trip of four hours.
    const trainIsA = /No\. Take the train[\s\S]*Yes, you can book/.test(await second.innerText());
    await d.click(
      second.getByRole('button', { name: text(`compare.better.${trainIsA ? 'A' : 'B'}`) })
    );
    await expect(second).toContainText(text('compare.ratedHidden'));

    // 8 · Reveal.
    await d.step(8, 'See which is which');
    await d.click(reveal);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(text('compare.revealMessage_one', { count: 1 }));
    await d.pause();
    await d.shot({
      slug: '09-reveal',
      title: 'What is not rated stays unrated',
      description: 'The dialog says how many questions can no longer be rated afterwards.'
    });
    await d.click(dialog.getByRole('button', { name: text('compare.reveal') }));
    const verdicts = comparison.getByTestId('switch-over-result');
    await expect(verdicts).toBeVisible();
    await expect(second).toContainText(text('verdict.better'));
    await expect(dialog).toHaveCount(0);
    await show(verdicts);
    await d.pause();
    await d.shot({
      slug: '10-result',
      title: 'The result',
      description:
        'How often the answers of iHub were better, equal or worse, for people and for the model, and each answer with its origin and the model that gave it.'
    });
  }
});
