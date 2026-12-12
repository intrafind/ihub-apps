// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { ADA, ADMIN, BOB, PAGE1, QUERY, TOTAL_HITS } from '../config/ifinder-e2e-scenario.mjs';
import {
  addByApi,
  changeDocument,
  createUserProject,
  deleteUserProject,
  itemRow,
  newBadges,
  readUserProject,
  resetStandIn,
  resultRow,
  signIn
} from './helpers/ifinderHarness.js';
import {
  ScreensDirector,
  VideoDirector,
  installOverlay,
  saveRecording
} from './helpers/walkthroughKit.js';

/**
 * The walkthrough of the iFinder project browser: screens for testers and
 * stakeholders, and a how-to video for end users, made against the real
 * server of the suite (`playwright.ifinder-walkthrough.config.js`,
 * `npm run test:e2e:ifinder:walkthrough`). Nothing in the browser is mocked or
 * intercepted; each step also checks what it shows, so a walkthrough that runs
 * through is one the product really does.
 *
 * Ada works on a bid that already holds two files and one iFinder document.
 * She opens "Add documents", searches iFinder, narrows the results to PDFs,
 * selects three documents (the one she added earlier is marked "In project"),
 * reviews them against the room left in the project, adds them, and jumps to
 * them with "Show". The journey is written once ({@link addFromIFinder}) and
 * played twice: clean screens ({@link ScreensDirector}) and the recorded video
 * with captions and highlights ({@link VideoDirector}).
 *
 * Screens 01–09 are the journey and Undo, 10–11 the phone width, 12–17 the
 * states testers ask for (a full project, a document the adder may no longer
 * read, the admin project editor, dark mode, German).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GERMAN = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'i18n', 'de.json'), 'utf8'));

/** A document of page 1 by its title (titles are unique there, the suite check says). */
const byTitle = title => {
  const hit = PAGE1.find(entry => entry.title === title);
  if (!hit) throw new Error(`No document "${title}" on page 1`);
  return hit;
};

/** The bid's iFinder document from before; its row says "In project". */
const IN_PROJECT = byTitle('Rahmenvertrag Hosting 2025');
/** What Ada selects for the bid (PDFs, so they stay after the filter). */
const CHOSEN = [
  byTitle('Vergabevermerk Rahmenvertrag IT-Dienstleistungen'),
  byTitle('Angebot Rechenzentrumsbetrieb Muster GmbH'),
  byTitle('Master Services Agreement (English version)')
];
const BID_NAME = 'Bid: City of Freiburg, IT services 2027';

/** The files the bid holds before Ada opens iFinder. */
const BID_FILES = [
  {
    name: 'Leistungsverzeichnis IT-Services 2027.md',
    mimeType: 'text/markdown',
    text: '# Leistungsverzeichnis IT-Services 2027\n\nBetrieb, Wartung und Support der Fachverfahren der Stadt Freiburg.\n'
  },
  {
    name: 'Bieterfragen und Antworten.txt',
    mimeType: 'text/plain',
    text: 'Bieterfragen zur Ausschreibung IT-Services 2027\n\n1. Ist ein Rechenzentrum in Deutschland gefordert? Ja.\n'
  }
];

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/**
 * A step that cannot happen fails after a while instead of waiting for the
 * test's timeout (the contexts here are the spec's own, not the fixture's).
 *
 * @param {import('@playwright/test').BrowserContext} context
 */
function limitWaits(context) {
  context.setDefaultTimeout(15 * 1000);
  context.setDefaultNavigationTimeout(30 * 1000);
}

/**
 * A browser context of its own (viewport, scale, colour scheme, language) with
 * a signed-in user.
 *
 * @param {import('@playwright/test').Browser} browser
 * @param {Object} user
 * @param {import('@playwright/test').BrowserContextOptions & {language?: string}} [options]
 */
async function openAs(browser, user, { language, ...options } = {}) {
  const context = await browser.newContext({
    viewport: DESKTOP,
    deviceScaleFactor: 2,
    ...options,
    ...(language ? { locale: language === 'de' ? 'de-DE' : 'en-US' } : {})
  });
  if (language) {
    await context.addInitScript(lng => window.localStorage.setItem('i18nextLng', lng), language);
  }
  limitWaits(context);
  const page = await context.newPage();
  await signIn(page, '', user);
  return { context, page };
}

/**
 * Upload a file to a project, as "Upload" does.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} projectId
 * @param {{name: string, mimeType: string, text: string}} file
 */
async function upload(request, projectId, file) {
  const response = await request.post(`/api/projects/${projectId}/items`, {
    multipart: {
      file: { name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.text) }
    }
  });
  expect(response.status(), await response.text()).toBe(202);
}

/**
 * A user project with the given files and iFinder documents, every item ready.
 *
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {{name: string, files?: Array, documents?: string[]}} seed
 * @returns {Promise<string>} its id
 */
async function seedProject(request, { name, files = [], documents = [] }) {
  const projectId = await createUserProject(request, '', name);
  for (const file of files) await upload(request, projectId, file);
  if (documents.length) {
    expect((await addByApi(request, '', projectId, documents)).status()).toBe(201);
  }
  await expect
    .poll(async () => {
      const project = await readUserProject(request, '', projectId);
      return project.items.every(item => item.status === 'ready') ? project.items.length : -1;
    })
    .toBe(files.length + documents.length);
  return projectId;
}

/** The bid of the journey: two files and one iFinder document (3 of 6 places). */
const seedBid = request =>
  seedProject(request, {
    name: BID_NAME,
    files: BID_FILES,
    documents: [IN_PROJECT.documentId]
  });

/** The dialog's heading of the result count: "143 results for …". */
const resultsHeading = dialog => dialog.getByRole('heading', { name: /results? for "/ });

/** The number in the result heading. */
async function resultCount(dialog) {
  const text = await resultsHeading(dialog).innerText();
  return Number(text.replace(/[^\d].*$/s, '').replace(/\D/g, ''));
}

/**
 * The journey, steps 1–8: from the project page to the added documents.
 * Each step is checked; the director decides how it is shown.
 *
 * @param {import('@playwright/test').Page} page
 * @param {ScreensDirector|VideoDirector} d
 * @param {string} projectId
 * @returns {Promise<import('@playwright/test').Locator>} the banner
 */
async function addFromIFinder(page, d, projectId) {
  // 1 · The project page.
  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole('heading', { name: BID_NAME })).toBeVisible();
  await expect(page.locator('[data-item-id]')).toHaveCount(3);
  await d.step(1, 'Open your project: it already holds three documents');
  await d.pause();
  await d.shot({
    slug: '01-project-page',
    title: 'The project before the add',
    description:
      'The bid project with two uploaded files and one iFinder document, 3 of 6 items used, and the "Add documents" button.'
  });

  // 2 · "Add documents", the iFinder tab, the search profile.
  await d.step(2, 'Choose "Add documents", then iFinder, then where to search');
  await d.click(page.getByRole('button', { name: 'Add documents', exact: true }).first());
  const dialog = page.getByRole('dialog');
  await d.click(dialog.getByRole('tab', { name: 'iFinder' }));
  const searchBox = dialog.getByRole('searchbox', { name: 'Search documents in iFinder' });
  await expect(searchBox).toBeVisible();
  const scope = dialog.getByRole('button', { name: /^Search in/ });
  await d.click(scope);
  const profiles = dialog.getByRole('listbox');
  await expect(profiles.getByRole('option')).toHaveCount(3);
  await d.pause(1500);
  await d.shot({
    slug: '02-choose-search-profile',
    title: 'Choose the search profile',
    description:
      'The iFinder tab of "Add documents" with the profile menu open: the default profile "Verträge (SharePoint)" and two more.'
  });
  await d.click(profiles.getByRole('option', { name: 'Verträge (SharePoint)' }));
  await expect(scope).toContainText('Verträge (SharePoint)');

  // 3 · Search.
  await d.step(3, 'Search iFinder from the project');
  await d.type(searchBox, QUERY);
  await d.click(dialog.getByRole('button', { name: 'Search', exact: true }));
  await expect(resultsHeading(dialog)).toContainText(`${TOTAL_HITS} results for "${QUERY}"`);
  await expect(resultRow(dialog, CHOSEN[0].title)).toHaveCount(1);
  await d.pause();
  await d.shot({
    slug: '03-search-results',
    title: 'Search results',
    description: `${TOTAL_HITS} results for "${QUERY}" with highlighted snippets, path, author, date and size, and filters with counts on the left.`
  });

  // 4 · A filter.
  await d.step(4, 'Narrow the results with a filter: only PDFs');
  await d.click(dialog.getByRole('checkbox', { name: /^PDF, / }));
  await expect(resultsHeading(dialog)).not.toContainText(`${TOTAL_HITS} results`);
  const filtered = await resultCount(dialog);
  expect(filtered).toBeLessThan(TOTAL_HITS);
  await d.pause();
  await d.shot({
    slug: '04-filter-applied',
    title: 'A filter narrows the results',
    description: `The file type filter "PDF" is on: the count drops from ${TOTAL_HITS} to ${filtered} results and the filter shows as a chip.`
  });

  // 5 · Select three; the document from before is marked.
  await d.step(5, 'Select documents; the one already in the project is marked');
  const member = resultRow(dialog, IN_PROJECT.title).first();
  await expect(member).toContainText('In project');
  await expect(member).toHaveAttribute('aria-disabled', 'true');
  await d.point(member.getByText('In project', { exact: true }));
  for (const hit of CHOSEN) {
    const row = resultRow(dialog, hit.title);
    await d.click(row);
    await expect(row).toHaveAttribute('aria-selected', 'true');
  }
  await expect(dialog.getByText('3 selected', { exact: true })).toBeVisible();
  await member.scrollIntoViewIfNeeded();
  await d.pause();
  await d.shot({
    slug: '05-selection',
    title: 'Three documents selected',
    description:
      'Three PDFs are selected: the bar below counts them and the meter "Project limits" shows "3 + 3 of 6 items" and "No room left after these"; "Rahmenvertrag Hosting 2025", already in the project, says "In project", and the rows that no longer fit say so.'
  });

  // 6 · Review.
  await d.step(6, 'Review: grouped by search profile, with the room left in the project');
  await d.click(dialog.getByRole('button', { name: 'Review and add (3)' }));
  await expect(dialog.getByRole('heading', { name: '3 documents selected' })).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Verträge (SharePoint)' })).toContainText(
    CHOSEN[0].title
  );
  await expect(dialog).toContainText('3 + 3 of 6 items');
  await d.point(
    dialog.getByText('3 + 3 of 6 items', { exact: true }).filter({ visible: true }).first()
  );
  await d.pause();
  await d.shot({
    slug: '06-review',
    title: 'Review before the add',
    description:
      'The review lists the three documents under their search profile and the usage meter shows "3 + 3 of 6 items": they fit, and no room is left after them.'
  });

  // 7 · Add.
  await d.step(7, 'Add: the documents arrive marked "New", with Undo');
  await d.click(dialog.getByRole('button', { name: 'Add 3 documents', exact: true }));
  await expect(page.getByRole('dialog')).toBeHidden();
  const banner = page.getByTestId('ifinder-added-banner');
  await expect(banner).toContainText('3 documents added from iFinder');
  await expect(newBadges(page)).toHaveCount(3);
  await d.pause();
  await d.shot({
    slug: '07-added-banner',
    title: 'Added, with Undo and Show',
    description:
      'The dialog has closed; the banner says "3 documents added from iFinder · Undo · Show" above the documents.'
  });

  // 8 · Show.
  await d.step(8, '"Show" takes you to the new documents');
  await d.click(banner.getByRole('button', { name: 'Show' }));
  const stored = await readUserProject(page.request, '', projectId);
  const firstNew = stored.items.find(item => item.ref?.documentId === CHOSEN[0].documentId);
  await expect(itemRow(page, firstNew.id)).toBeInViewport();
  await d.pause(2500);
  await d.shot({
    slug: '08-show-new-documents',
    title: 'The new documents',
    description:
      'After "Show" the page scrolls to the first new row, marked "New" and named as in iFinder; the project now holds 6 of 6.'
  });
  return banner;
}

test.describe('walkthrough of the iFinder project browser', () => {
  // Each test seeds and removes its own project: one that fails does not stop the others.
  test.beforeEach(async () => {
    await resetStandIn();
  });

  test('screens: add documents from iFinder, then Undo (desktop)', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedBid(page.request);
    try {
      const d = new ScreensDirector(page);
      const banner = await addFromIFinder(page, d, projectId);

      // 9 · Undo.
      await d.step(9);
      await banner.getByRole('button', { name: 'Undo' }).click();
      await expect(banner).toBeHidden();
      await expect(page.locator('[data-item-id]')).toHaveCount(3);
      await expect(newBadges(page)).toHaveCount(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await d.shot({
        slug: '09-undo',
        title: 'Undo',
        description:
          'After "Undo" the three documents are gone and the project holds the three documents it had before.'
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: filter sheet and selection at phone width', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA, {
      viewport: PHONE,
      isMobile: true,
      hasTouch: true
    });
    const projectId = await seedBid(page.request);
    try {
      const d = new ScreensDirector(page);
      await d.step(10);
      await page.goto(`/projects/${projectId}`);
      await page.getByRole('button', { name: 'Add documents', exact: true }).first().click();
      const dialog = page.getByRole('dialog').first();
      await dialog.getByRole('tab', { name: 'iFinder' }).click();
      const box = dialog.getByRole('searchbox', { name: 'Search documents in iFinder' });
      await box.fill(QUERY);
      await box.press('Enter');
      await expect(resultRow(dialog, CHOSEN[0].title)).toHaveCount(1);

      await dialog.getByRole('button', { name: /^Filters \(\d+\)$/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Filters' });
      await expect(sheet).toBeVisible();
      await sheet.getByRole('checkbox', { name: /^PDF, / }).click();
      await expect(sheet.getByRole('button', { name: /^Show \d+ results?$/ })).not.toHaveText(
        `Show ${TOTAL_HITS} results`
      );
      await d.pause();
      await d.shot({
        slug: '10-phone-filter-sheet',
        title: 'Filters at phone width',
        description:
          'At 390 px the filters open as a bottom sheet; "PDF" is ticked and the button says how many results it will show.'
      });
      await sheet.getByRole('button', { name: /^Show \d+ results?$/ }).click();
      await expect(sheet).toBeHidden();

      for (const hit of CHOSEN) {
        const row = resultRow(dialog, hit.title);
        await row.click();
        await expect(row).toHaveAttribute('aria-selected', 'true');
      }
      await expect(dialog.getByText('3 selected', { exact: true })).toBeVisible();
      await d.pause();
      await d.shot({
        slug: '11-phone-selection',
        title: 'Selection at phone width',
        description:
          'At 390 px three PDFs are selected; the bar at the bottom counts them and offers "Review and add (3)".'
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  // Screens for testers (step 11): each state in a test of its own, so the stand-in is reset
  // before each (a state changes who may read a document).
  test('screens for testers: a partial add when the project is full', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedProject(page.request, {
      name: 'Bid: District of Emmendingen, hosting renewal',
      files: BID_FILES,
      documents: [IN_PROJECT.documentId]
    });
    try {
      const d = new ScreensDirector(page);
      await d.step(11);
      const dialog = await openAndSelect(page, projectId, CHOSEN);
      // A colleague adds one document meanwhile: one place is left for three.
      expect((await addByApi(page.request, '', projectId, [PAGE1[13].documentId])).status()).toBe(
        201
      );
      await reviewAndSubmit(dialog, 3);
      await expect(
        dialog.getByRole('heading', { name: '2 of 3 added. 1 could not be added.' })
      ).toBeVisible();
      await expect(dialog.getByTestId('ifinder-add-outcome')).toContainText('The project is full.');
      await d.shot({
        slug: '12-partial-add-project-full',
        title: 'Partial add: the project is full',
        description:
          'A colleague took a place during the review, so 2 of 3 documents were added; the third is listed with "The project is full." and "Retry failed".'
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens for testers: a document the user may no longer read', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedProject(page.request, {
      name: 'Bid: City of Lörrach, service desk 2027'
    });
    try {
      const d = new ScreensDirector(page);
      await d.step(11);
      const dialog = await openAndSelect(page, projectId, CHOSEN);
      await changeDocument(CHOSEN[2].documentId, { readers: [BOB.email] });
      await reviewAndSubmit(dialog, 3);
      await expect(dialog.getByTestId('ifinder-add-outcome')).toContainText(
        'This document no longer exists in iFinder.'
      );
      await d.shot({
        slug: '13-document-no-longer-readable',
        title: 'A document the user may no longer read',
        description:
          "iFinder took away Ada's right to read one document during the review: 2 of 3 were added and the third is reported as no longer existing in iFinder."
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens for testers: the admin project editor', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADMIN);
    const projectId = `walkthrough-tender-library-${Date.now()}`;
    const created = await page.request.post('/api/admin/projects', {
      data: { id: projectId, name: { en: 'Tender library: public sector' } }
    });
    expect(created.status(), await created.text()).toBe(201);
    try {
      const d = new ScreensDirector(page);
      await d.step(11);
      await page.goto(`/admin/projects/${projectId}`);
      await page.getByRole('button', { name: 'Add item', exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('tab', { name: 'iFinder' }).click();
      await searchFor(dialog);
      await selectRows(dialog, CHOSEN.slice(0, 2));
      await dialog.getByRole('button', { name: 'Review and add (2)' }).click();
      await expect(dialog.getByRole('heading', { name: '2 documents selected' })).toBeVisible();
      await d.shot({
        slug: '14-admin-editor-review',
        title: 'Admin project editor: review',
        description:
          'An administrator adds two iFinder documents to a managed project from Admin > Projects; the same review step as for users.'
      });
      await dialog.getByRole('button', { name: 'Add 2 documents', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      for (const hit of CHOSEN.slice(0, 2)) {
        await expect(page.getByText(hit.title)).toBeVisible();
      }
      await page.getByText(CHOSEN[0].title).scrollIntoViewIfNeeded();
      await d.shot({
        slug: '15-admin-editor-added',
        title: 'Admin project editor: added',
        description:
          "The managed project's item list in the admin editor now holds the two documents under their iFinder titles."
      });
    } finally {
      await page.request.delete(`/api/admin/projects/${projectId}`);
      await context.close();
    }
  });

  test('screens for testers: the review step in dark mode and in German', async ({ browser }) => {
    for (const look of [
      { theme: 'dark', language: 'en', slug: '16-review-dark-mode' },
      { theme: 'light', language: 'de', slug: '17-review-german' }
    ]) {
      const { context, page } = await openAs(browser, ADA, {
        colorScheme: look.theme,
        language: look.language
      });
      const projectId = await seedBid(page.request);
      try {
        const d = new ScreensDirector(page, look);
        await d.step(11);
        const labels = look.language === 'de' ? germanLabels() : undefined;
        const dialog = await openAndSelect(page, projectId, CHOSEN, labels);
        await dialog.getByRole('button', { name: (labels ?? ENGLISH).review(3) }).click();
        await expect(
          dialog.getByRole('heading', { name: (labels ?? ENGLISH).heading(3) })
        ).toBeVisible();
        if (look.theme === 'dark') {
          await expect(page.locator('html')).toHaveClass(/dark/);
        }
        await d.shot({
          slug: look.slug,
          title: look.language === 'de' ? 'Review step in German' : 'Review step in dark mode',
          description:
            look.language === 'de'
              ? 'The review of three documents with the usage meter, in German ("3 Dokumente ausgewählt", "3 + 3 von 6 Elementen").'
              : 'The review of three documents with the usage meter "3 + 3 of 6 items", in dark mode.'
        });
      } finally {
        await deleteUserProject(page.request, '', projectId);
        await context.close();
      }
    }
  });

  test('video: add documents from iFinder (steps 1–8)', async ({ browser }, testInfo) => {
    const { context, page, projectId, startedAt } = await recordingAs(browser, testInfo);
    const d = new VideoDirector(page, startedAt);
    try {
      await addFromIFinder(page, d, projectId);
      await d.pause(3000);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
    const saved = await saveRecording(
      page.video(),
      'ifinder-browser-walkthrough',
      d,
      'Add iFinder documents to a project'
    );
    testInfo.annotations.push({ type: 'video', description: JSON.stringify(saved) });
  });

  test('video: Undo an add (short clip)', async ({ browser }, testInfo) => {
    const { context, page, projectId, startedAt } = await recordingAs(browser, testInfo);
    const d = new VideoDirector(page, startedAt);
    try {
      await page.goto(`/projects/${projectId}`);
      await expect(page.locator('[data-item-id]')).toHaveCount(3);
      await d.step('9a', 'Two documents are added from iFinder (shown quickly)');
      const dialog = await openAndSelect(page, projectId, CHOSEN.slice(0, 2), ENGLISH, {
        navigate: false
      });
      await d.redrawCaption();
      await reviewAndSubmit(dialog, 2);
      await expect(page.getByRole('dialog')).toBeHidden();
      const banner = page.getByTestId('ifinder-added-banner');
      await expect(banner).toContainText('2 documents added from iFinder');
      await d.pause(1500);

      await d.step('9b', 'Changed your mind? "Undo" removes exactly what was added');
      await d.click(banner.getByRole('button', { name: 'Undo' }));
      await expect(banner).toBeHidden();
      await expect(page.locator('[data-item-id]')).toHaveCount(3);
      await d.pause(1000);
      await d.step('9c', 'The project is as it was: three documents');
      await d.pause(2500);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
    await saveRecording(page.video(), 'ifinder-browser-undo', d, 'Undo an add from iFinder');
  });
});

/** The labels the tester screens click, in English. */
const ENGLISH = {
  add: 'Add documents',
  search: 'Search documents in iFinder',
  review: count => `Review and add (${count})`,
  heading: count => `${count} document${count === 1 ? '' : 's'} selected`
};

/** The same labels in German, from `shared/i18n/de.json`. */
function germanLabels() {
  const fill = (text, count) => text.replace('{{count}}', String(count));
  return {
    add: GERMAN.projects.items.add,
    search: GERMAN.ifinderBrowser.query.label,
    review: count => fill(GERMAN.ifinderBrowser.selection.review, count),
    heading: count =>
      fill(GERMAN.ifinderBrowser.review[count === 1 ? 'heading_one' : 'heading_other'], count)
  };
}

/**
 * A context whose page is recorded at 1440×900, with the overlay, Ada signed
 * in and the bid seeded before the page exists: the recording starts with the
 * page, so it opens on the project rather than on a blank page.
 *
 * @param {import('@playwright/test').Browser} browser
 * @param {import('@playwright/test').TestInfo} testInfo
 * @returns {Promise<{context: import('@playwright/test').BrowserContext,
 *   page: import('@playwright/test').Page, projectId: string, startedAt: number}>}
 */
async function recordingAs(browser, testInfo) {
  const context = await browser.newContext({
    viewport: DESKTOP,
    deviceScaleFactor: 1,
    recordVideo: { dir: testInfo.outputPath('video'), size: DESKTOP }
  });
  await installOverlay(context);
  limitWaits(context);
  // As signIn() does, without a page: skip the first-visit disclaimer.
  await context.addInitScript(() => {
    window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
  });
  const login = await context.request.post('/api/auth/local/login', {
    data: { username: ADA.username, password: ADA.password }
  });
  expect(login.status(), await login.text()).toBe(200);
  const projectId = await seedBid(context.request);
  const page = await context.newPage();
  return { context, page, projectId, startedAt: Date.now() };
}

/** Search the dialog for {@link QUERY} and wait for the rows the screens use. */
async function searchFor(dialog, label = ENGLISH.search) {
  const box = dialog.getByRole('searchbox', { name: label });
  await box.fill(QUERY);
  await box.press('Enter');
  await expect(resultRow(dialog, CHOSEN[0].title)).toHaveCount(1);
}

/** Select rows by title and check each is selected. */
async function selectRows(dialog, hits) {
  for (const hit of hits) {
    const row = resultRow(dialog, hit.title);
    await row.click();
    await expect(row).toHaveAttribute('aria-selected', 'true');
  }
}

/**
 * Open the project, "Add documents", iFinder, search and select `hits`.
 *
 * @returns {Promise<import('@playwright/test').Locator>} the dialog
 */
async function openAndSelect(page, projectId, hits, labels = ENGLISH, { navigate = true } = {}) {
  if (navigate) await page.goto(`/projects/${projectId}`);
  await page.getByRole('button', { name: labels.add, exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'iFinder' }).click();
  await searchFor(dialog, labels.search);
  await selectRows(dialog, hits);
  return dialog;
}

/** "Review and add (n)", then "Add n documents" (English). */
async function reviewAndSubmit(dialog, count) {
  await dialog.getByRole('button', { name: ENGLISH.review(count) }).click();
  await expect(dialog.getByRole('heading', { name: ENGLISH.heading(count) })).toBeVisible();
  await dialog.getByRole('button', { name: `Add ${count} documents`, exact: true }).click();
}
