// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The investigation workspace (docs/investigations.md): a person creates a case, adds its documents,
 * lets a model read them and checks the draft. At the end an administrator looks at the settings.
 *
 * Creating the case and adding the files are real. The model stub cannot read a case, so the browser
 * answers for the run and what it made (`page.route`).
 */

const FILES = [
  {
    name: 'Interview Ann Reed.txt',
    text: 'Interview of the witness Ann Reed, 2 March 2026\n\nI was on the loading ramp all evening.\nThe white van left the yard at 21:40.\nBen Cole was at the wheel.\n'
  },
  {
    name: 'Interview Ben Cole.txt',
    text: 'Interview of Ben Cole, 5 March 2026\n\nI had the late shift on 27 February.\nThe van left the yard at 22:10.\nI did not drive it.\n'
  }
];

function sourceOf(index, quote) {
  const start = FILES[index].text.indexOf(quote);
  return { docId: `D0${index + 1}`, page: 1, quote, spans: [[start, start + quote.length]] };
}
const early = sourceOf(0, 'The white van left the yard at 21:40.');
const late = sourceOf(1, 'The van left the yard at 22:10.');

const RESULT = {
  documents: [
    { id: 'D01', person: 'Ann Reed', role: 'Witness', date: '2026-03-02' },
    { id: 'D02', person: 'Ben Cole', role: 'Driver', date: '2026-03-05' }
  ],
  events: [
    {
      id: 'E1',
      date: '2026-02-27',
      time: '21:40',
      kind: 'event',
      text: 'The white van leaves the yard.',
      sources: [early],
      accounts: []
    }
  ],
  contradictions: [
    {
      id: 'W1',
      topic: 'Departure of the van',
      kind: 'time',
      text: 'The two interviews give different times.',
      sides: [
        { text: '21:40', source: early },
        { text: '22:10', source: late }
      ]
    }
  ],
  entities: [],
  links: [],
  protectedPassages: [],
  report: {
    sections: [
      {
        id: 'course',
        title: 'Course of events',
        sentences: [
          { id: 'R1', text: 'According to Ann Reed, the van left at 21:40.', sources: [early] },
          { id: 'R2', text: 'Ben Cole states 22:10.', sources: [late], conflict: 'W1' }
        ]
      },
      { id: 'conclusion', title: 'Conclusion', human: true, sentences: [] }
    ]
  }
};

let featureWasOn = false;

defineWalkthrough({
  name: 'investigations',
  title: 'Work on a case: from documents to a checked draft',
  looks: ['phone', 'de'],
  cleanup: async ({ request }) => {
    const response = await request.get('/api/investigations');
    if (!response.ok()) return;
    for (const { id } of (await response.json()).items) {
      const deleted = await request.delete(`/api/investigations/${id}`);
      if (!deleted.ok()) throw new Error(`Deleting a case failed: HTTP ${deleted.status()}`);
    }
    if (!featureWasOn) {
      await request.put('/api/admin/features', { data: { investigations: false } });
    }
  },
  journey: async ({ page, d, t }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const features = await (await page.request.get('/api/admin/features')).json();
    featureWasOn = features.items?.find(({ id }) => id === 'investigations')?.enabled === true;
    const switched = await page.request.put('/api/admin/features', {
      data: { investigations: true }
    });
    expect(switched.ok()).toBe(true);

    // 1 · A new case.
    await page.goto('/investigations');
    await expect(
      page.getByRole('heading', { name: t('investigation.list.title'), level: 1 })
    ).toBeVisible();
    await d.step(1, 'Create a case');
    await d.click(page.getByRole('button', { name: t('investigation.list.new') }));
    const dialog = page.getByRole('dialog');
    await d.type(
      dialog.getByLabel(t('investigation.new.title'), { exact: true }),
      'Van at the depot'
    );
    await d.type(dialog.getByLabel(t('investigation.new.reference')), 'A-2026-017');
    await d.shot({
      slug: '01-new-case',
      title: 'A new case',
      description: 'The dialog asks for a title, a reference number and the language of the report.'
    });
    await d.click(dialog.getByRole('button', { name: t('investigation.new.create') }));

    // 2 · Its documents.
    await expect(page).toHaveURL(/\/investigations\/[^/]+$/);
    const id = page.url().split('/').pop();
    await d.step(2, 'Add the documents');
    await page.locator('input[type=file]').setInputFiles([
      ...FILES.map(({ name, text }) => ({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from(text)
      })),
      { name: 'Scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('damaged') }
    ]);
    await expect(page.getByText('Interview Ben Cole', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('Scan.pdf')).toBeVisible();
    await expect(page.getByLabel(t('investigation.setup.model'))).toBeEnabled();
    await d.pause();
    await d.shot({
      slug: '02-documents',
      title: 'The documents of the case',
      description:
        'Two files are in the case. The damaged one was not added, and the page says why. Below: the model and Start.'
    });

    // 3 · The run. From here on the browser answers for it.
    const record = await (await page.request.get(`/api/investigations/${id}`)).json();
    let state = { status: 'running', step: 'pages', progress: { done: 1, total: 2 } };
    const review = {
      revision: 0,
      review: { sentences: {}, added: [], conflicts: {}, conclusion: { text: '' } }
    };
    await page.route(`**/api/investigations/${id}`, route =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { ...record, ...state } })
        : route.fallback()
    );
    await page.route(`**/api/investigations/${id}/_run`, route =>
      route.fulfill({ status: 202, json: { ...record, ...state } })
    );
    await page.route(`**/api/investigations/${id}/result`, route =>
      route.fulfill({ json: RESULT })
    );
    await page.route(`**/api/investigations/${id}/review`, route => {
      if (route.request().method() === 'PUT') {
        review.revision += 1;
        review.review = route.request().postDataJSON().review;
      }
      return route.fulfill({ json: review });
    });
    await d.step(3, 'Let a model read the case');
    const models = page.getByLabel(t('investigation.setup.model'));
    await expect.poll(() => models.locator('option').count()).toBeGreaterThan(1);
    await models.selectOption({ index: 1 });
    await d.click(page.getByRole('button', { name: t('investigation.setup.run'), exact: true }));
    await expect(
      page.getByRole('button', { name: t('investigation.setup.stop'), exact: true })
    ).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '03-running',
      title: 'The run',
      description: 'The page shows the step and how far it is, with a button to stop.'
    });

    // 4 · The draft, sentence by sentence.
    state = { status: 'done', hasResult: true, finishedAt: '2026-03-06T10:00:00Z', modelId: 'm' };
    const report = page.getByRole('tab', { name: t('investigation.tabs.report') });
    await expect(report).toBeVisible({ timeout: 15_000 });
    await d.step(4, 'Check each sentence at its source');
    await d.click(report);
    await d.click(
      page
        .getByRole('tabpanel')
        .getByRole('button', { name: /Ann Reed/ })
        .first()
    );
    await expect(page.locator('mark').first()).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '04-report',
      title: 'The draft and its source',
      description:
        'The sentence is selected, and the document it comes from is open with the passage marked. No page number, because a text file has none.'
    });

    // 5 · An own sentence, removed and offered back.
    await d.step(5, 'Write your own sentence, and take back a removal');
    await d.click(
      page.getByRole('button', { name: t('investigation.report.add'), exact: true }).first()
    );
    const sentence = page.getByRole('button', {
      name: 'The depot was visited on 3 March 2026.',
      exact: true
    });
    const own = page.getByRole('textbox', { name: t('investigation.report.ownSentence') });
    await d.type(own, 'The depot was visited on 3 March 2026.');
    await d.click(page.getByRole('button', { name: t('investigation.report.save'), exact: true }));
    await expect(sentence).toBeVisible();
    await page.keyboard.press('Backspace');
    const undo = page.getByRole('button', { name: t('investigation.report.undo') });
    await expect(undo).toBeVisible();
    await d.pause();
    await d.shot({
      slug: '05-undo',
      title: 'A removed sentence can come back',
      description: 'The own sentence is out of the draft. The bar above names it and offers Undo.'
    });
    await d.click(undo);
    await expect(sentence).toBeVisible();

    // 6 · The settings of the installation.
    await d.step(6, 'Set how long cases are kept and which models may read them');
    await page.goto('/admin/features');
    const settings = page.getByTestId('investigation-settings');
    await expect(
      settings.getByLabel(t('admin.features.investigations.allowCloudModels.label'))
    ).not.toBeChecked();
    await page
      .locator('#feature-name-investigations')
      .evaluate(element => element.scrollIntoView({ block: 'start' }));
    await d.pause();
    await d.shot({
      slug: '06-settings',
      title: 'The settings',
      description:
        'Below the switch: how long cases are kept, how long and how many runs may work, and whether models outside the organization may read a case. That is off, and the page says what it means.'
    });
  }
});
