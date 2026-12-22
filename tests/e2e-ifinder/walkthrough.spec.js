// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import {
  ADA,
  ADMIN,
  BOB,
  FOLDER,
  PAGE1,
  QUERY,
  TOTAL_HITS
} from '../config/ifinder-e2e-scenario.mjs';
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
 * read, the admin project editor, dark mode, German), 18–22 a kept search
 * (steps 12–15, {@link keepAndEditSearch}): "Keep this search" with a filter,
 * the search's row in the project, "Edit search" with the search restored,
 * another filter and a new name saved into the same item; 23–27 the folders
 * (steps 16–19, {@link browseFolders}): the Folder group open, two levels of
 * folders open, a subfolder chosen, a query inside it, and the tree in the
 * filter sheet at phone width; 28 a filter group excluded from its header
 * toggle (step 20): File type with "PDF" ticked leaves the PDFs out, the chip
 * reads "not PDF"; 29–31 a filter on a field the profile does not list (step
 * 21): "+ Add filter" open and narrowed to "Media type", the added group with a
 * value ticked, and the group removed again; 32 the Folder group excluded
 * (step 22): the results lie outside the chosen folder, the chip reads
 * "Not in: …"; 33–38 the browser in a chat (steps 23–26,
 * {@link attachInChat}): "+" → "iFinder documents…", two documents selected,
 * their review, the composer holding them, a search reviewed under a name,
 * and the composer holding the search as a chip; 39–40 the chat's review in
 * German and its selection at phone width.
 * The videos: steps 1–8, a short Undo clip, the kept search, the folders and
 * the chat as clips of their own, so the main video stays about a minute.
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
      'The bid project with two uploaded files and one iFinder document, the meter "Project limits" at "3 of 6 items · 212 B of 500 MB", and the "Add documents" button.'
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
    description: `${TOTAL_HITS} results for "${QUERY}" as cards: the title, its folder path under it, a highlighted snippet, author, date and size; filters with counts on the left and the meter "Project limits" below; the paging waits at the end of the list.`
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
      'The dialog has closed; the banner says "3 documents added from iFinder · Undo · Show" above the documents, and the meter is red at "6 of 6 items" with "Item limit reached".'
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
      'After "Show" the page scrolls to the first new row, marked "New" and named as in iFinder; the meter reads "6 of 6 items" and "Item limit reached".'
  });
  return banner;
}

/** The search profile the journey searches in, as the browser names it. */
const PROFILE_NAME = 'Verträge (SharePoint)';
/** The name the search review offers for the search filtered to PDFs: filters and profile, never the query. */
const KEPT_NAME = `PDF in ${PROFILE_NAME}`;
/** The source Ada narrows the kept search to when she edits it. */
const EDITED_SOURCE = 'SharePoint Einkauf';
/** The name Ada gives the edited search: what the review offers a new search with both filters. */
const EDITED_NAME = `PDF · ${EDITED_SOURCE} in ${PROFILE_NAME}`;
/**
 * How many documents the kept search reads each time: the bid holds 3 of 6
 * items, and a kept search counts as its best N (D-4), so 3 fit.
 */
const KEPT_COUNT = 3;

/** The page's one live region (`AnnouncerProvider`): visually hidden, read by screen readers. */
const announcer = page => page.getByTestId('announcer');

/** Scroll a project item row to the middle of the window: the list and its meter show around it. */
const centre = row => row.evaluate(element => element.scrollIntoView({ block: 'center' }));

/**
 * Scroll the search review to its end, so the name and its hint show above
 * the sticky "Keep this search" bar. (They lie inside the review's scroll
 * area, under the bar, so neither Playwright nor `scrollIntoView` scrolls
 * them out from under it.)
 */
const showName = review =>
  review.evaluate(section => {
    const area = section.querySelector('.overflow-y-auto');
    area.scrollTop = area.scrollHeight;
  });

/**
 * The journey of a kept search, steps 12–15: keep a search with a filter in
 * the project, find it in the document list, open it again with "Edit search",
 * narrow it to one source and save it into the same item. (A second file type
 * cannot be added: once "PDF" is ticked, the file type filter lists only the
 * values of the documents found.) Each step is
 * checked; the director decides how it is shown.
 *
 * @param {import('@playwright/test').Page} page
 * @param {ScreensDirector|VideoDirector} d
 * @param {string} projectId
 */
async function keepAndEditSearch(page, d, projectId) {
  // 12 · Search with a filter, then "Keep this search".
  await page.goto(`/projects/${projectId}`);
  await expect(page.locator('[data-item-id]')).toHaveCount(3);
  await d.step(
    12,
    'Keep a search instead of single documents: the project reads it again each time'
  );
  await d.click(page.getByRole('button', { name: 'Add documents', exact: true }).first());
  const dialog = page.getByRole('dialog');
  await d.click(dialog.getByRole('tab', { name: 'iFinder' }));
  const searchBox = dialog.getByRole('searchbox', { name: 'Search documents in iFinder' });
  await d.type(searchBox, QUERY);
  await d.click(dialog.getByRole('button', { name: 'Search', exact: true }));
  await expect(resultsHeading(dialog)).toContainText(`${TOTAL_HITS} results for "${QUERY}"`);
  await d.click(dialog.getByRole('checkbox', { name: /^PDF, / }));
  await expect(resultsHeading(dialog)).not.toContainText(`${TOTAL_HITS} results`);
  const pdfCount = await resultCount(dialog);
  await d.click(dialog.getByRole('button', { name: 'Keep this search', exact: true }));
  const review = dialog.getByTestId('ifinder-search-review');
  await expect(dialog.getByRole('heading', { name: 'This search, kept up to date' })).toBeFocused();
  await expect(review).toContainText(`${pdfCount} documents match now.`);
  const best = review.getByLabel('Documents the project uses each time');
  await expect(best).toHaveValue('20');
  await expect(
    review.getByRole('button', { name: 'Keep this search', exact: true })
  ).toBeDisabled();
  await d.point(best, 1500);
  await best.selectOption(String(KEPT_COUNT));
  await expect(review).toContainText(`Counts as ${KEPT_COUNT} items of the project.`);
  await expect(review.getByLabel('Name in the project')).toHaveValue(KEPT_NAME);
  await showName(review);
  await d.pause();
  await d.shot({
    slug: '18-keep-search-review',
    title: 'Keep this search: the review',
    description: `The search "${QUERY}" with the filter "PDF", ${pdfCount} documents matching now and the top 5; the project uses the best ${KEPT_COUNT}, which counts as ${KEPT_COUNT} items (the meter reads "3 + 3 of 6 items" and "No room left after these"), and the name is made from the filter and the profile.`
  });

  // 13 · The kept search is one row of the project.
  await d.step(13, 'The search is one row of the project, under the name from its filter');
  await d.click(review.getByRole('button', { name: 'Keep this search', exact: true }));
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(announcer(page)).toHaveText('Search kept in the project.');
  const stored = await readUserProject(page.request, '', projectId);
  const kept = stored.items.find(item => item.kind === 'ifinder-query');
  expect(kept).toMatchObject({
    name: KEPT_NAME,
    ref: {
      query: QUERY,
      maxResults: KEPT_COUNT,
      filters: [{ facet: 'application.keyword', values: ['PDF'] }]
    }
  });
  const row = itemRow(page, kept.id);
  await expect(row).toContainText(KEPT_NAME);
  await centre(row);
  await d.point(row);
  await d.pause();
  await d.shot({
    slug: '19-kept-search-row',
    title: 'The kept search in the project',
    description: `The project's documents list the search as one row "${KEPT_NAME}" next to the two files and the iFinder document, marked "iFinder search" and "Linked", with "Edit search" (the magnifier) among its actions; the meter is red at "6 of 6 items" with "Item limit reached", since the search counts as ${KEPT_COUNT}.`
  });

  // 14 · "Edit search" opens the browser with the search restored.
  await d.step(14, '"Edit search" opens the search again, with its query and filter');
  // The row's actions sit in the table row around the name cell.
  const tableRow = page.getByRole('row').filter({ has: row });
  await d.click(tableRow.getByRole('button', { name: 'Edit search' }));
  const editDialog = page.getByRole('dialog', { name: /^Edit search/ });
  await expect(editDialog).toBeVisible();
  await expect(
    editDialog.getByRole('searchbox', { name: 'Search documents in iFinder' })
  ).toHaveValue(QUERY);
  await expect(resultsHeading(editDialog)).toContainText(`${pdfCount} results for "${QUERY}"`);
  await expect(editDialog.getByRole('checkbox', { name: /^PDF, / })).toBeChecked();
  // Editing changes the search, not the documents: the results are browse only.
  await expect(editDialog.locator('[role="listbox"][aria-multiselectable="true"]')).toHaveCount(0);
  // The edit's action is the footer's "Save search", next to Cancel.
  await expect(editDialog.getByTestId('add-item-edit-search-hint')).toBeVisible();
  await expect(
    editDialog.getByRole('button', { name: 'Keep this search', exact: true })
  ).toHaveCount(0);
  const editFooter = editDialog.getByTestId('ifinder-footer');
  await expect(editFooter.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  const editSave = editFooter.getByRole('button', { name: 'Save search', exact: true });
  await expect(editSave).toBeEnabled();
  await d.pause();
  await d.shot({
    slug: '20-edit-search-restored',
    title: 'Edit search: the search restored',
    description: `"Edit search" opens the browser as "Edit search" in the bid, with one line of help under the title, the query "${QUERY}", the filter "PDF" ticked and its ${pdfCount} results. The footer's meter counts the search as replaced, "3 + 3 of 6 items" with "No room left after these"; next to it Cancel and "Save search", which opens the search review. The results have no checkboxes: editing changes the search, not the documents.`
  });

  // 15 · Another filter, then save into the same item.
  await d.step(15, 'Narrow it to one source, rename it and save: the same row is updated');
  await d.click(editDialog.getByRole('checkbox', { name: new RegExp(`^${EDITED_SOURCE}, `) }));
  await expect(resultsHeading(editDialog)).not.toContainText(`${pdfCount} results`);
  const editedCount = await resultCount(editDialog);
  expect(editedCount).toBeLessThan(pdfCount);
  await d.click(editSave);
  const editReview = editDialog.getByTestId('ifinder-search-review');
  await expect(editDialog.getByRole('heading', { name: 'Edit this search' })).toBeFocused();
  await expect(editReview).toContainText(`${editedCount} documents match now.`);
  await expect(editReview.getByLabel('Documents the project uses each time')).toHaveValue(
    String(KEPT_COUNT)
  );
  // The review offers the stored name, which no longer says what the search reads.
  const name = editReview.getByLabel('Name in the project');
  await expect(name).toHaveValue(KEPT_NAME);
  await showName(editReview);
  await name.fill('');
  await d.type(name, EDITED_NAME);
  await d.pause();
  await d.shot({
    slug: '21-edit-search-review',
    title: 'Edit search: the review',
    description: `The review of the changed search: the filters "PDF" and "${EDITED_SOURCE}", ${editedCount} documents matching now, the project still uses the best ${KEPT_COUNT}, and the name is changed to "${EDITED_NAME}"; the meter reads "3 + 3 of 6 items" and "No room left after these": saving replaces the search's ${KEPT_COUNT} items, so it fits.`
  });
  await d.click(editReview.getByRole('button', { name: 'Save search', exact: true }));
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(announcer(page)).toHaveText('Search saved.');
  const after = await readUserProject(page.request, '', projectId);
  const saved = after.items.filter(item => item.kind === 'ifinder-query');
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    id: kept.id,
    name: EDITED_NAME,
    ref: {
      query: QUERY,
      maxResults: KEPT_COUNT,
      filters: expect.arrayContaining([
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'sourceName.keyword', values: [EDITED_SOURCE] }
      ])
    }
  });
  await expect(row).toContainText(EDITED_NAME);
  await centre(row);
  await d.point(row);
  await d.pause();
  await d.shot({
    slug: '22-edited-search-row',
    title: 'The edited search in the project',
    description: `The same row now reads "${EDITED_NAME}"; no item was added (still four rows, "6 of 6 items"), and the page announces "Search saved." to screen readers only.`
  });
}

/** The profile's name in the result heading of a browse. */
const ALL_IN_PROFILE = `${TOTAL_HITS} documents in ${PROFILE_NAME}`;
/** A folder's row in the tree: "SharePoint, 99 documents", "Organisation, 1 document". */
const folderItem = (tree, folder) =>
  tree.getByRole('treeitem', {
    name: `${folder.name}, ${folder.count} document${folder.count === 1 ? '' : 's'}`
  });
/** The heading of the filter group `facet`: "File type", or "File type (excluded)" when excluded. */
const groupHeadingOf = (filters, facet) =>
  filters.getByRole('heading', { level: 4, name: new RegExp(`^${facet}( \\(excluded\\))?$`) });
/** The exclude toggle in the header row of the filter group `facet` (plan S13). */
const groupToggleOf = (filters, facet) =>
  groupHeadingOf(filters, facet)
    .locator('xpath=..')
    .getByRole('button', { name: /^Exclude (ticked values|chosen folder)$/ });
/** The subfolder the journey chooses, with its count (`FOLDER` of the scenario). */
const CHOSEN_FOLDER = { name: FOLDER.chosen.path.at(-1), count: FOLDER.chosen.count };
/** The chosen folder's path as its chip and the screens show it: "SharePoint › Einkauf › Verträge". */
const CHOSEN_PATH = FOLDER.chosen.path.join(' › ');

/**
 * Open "Add documents" → iFinder and browse the profile without a query
 * (newest first).
 *
 * @param {import('@playwright/test').Page} page
 * @param {ScreensDirector|VideoDirector} d
 * @returns {Promise<import('@playwright/test').Locator>} the dialog
 */
async function browseProfile(page, d) {
  await d.click(page.getByRole('button', { name: 'Add documents', exact: true }).first());
  const dialog = page.getByRole('dialog').first();
  await d.click(dialog.getByRole('tab', { name: 'iFinder' }));
  await d.click(dialog.getByRole('button', { name: 'Search', exact: true }));
  await expect(dialog.getByRole('heading', { name: ALL_IN_PROFILE })).toBeVisible();
  return dialog;
}

/**
 * The journey of the folders, steps 16–19: browse the profile without a
 * query, open the Folder group (first among the filters), open a folder and
 * a folder inside it (their subfolders load with their counts), choose a
 * subfolder (newest first, the header names it, a chip "In: …" with its
 * path), then search inside it.
 *
 * @param {import('@playwright/test').Page} page
 * @param {ScreensDirector|VideoDirector} d
 * @param {string} projectId
 */
async function browseFolders(page, d, projectId) {
  // 16 · Browse, then the Folder group.
  await page.goto(`/projects/${projectId}`);
  await expect(page.locator('[data-item-id]')).toHaveCount(3);
  await d.step(16, 'Browse iFinder without a query, then open the Folder group');
  const dialog = await browseProfile(page, d);
  const filters = dialog.getByRole('region', { name: 'Filters' });
  const folderGroup = filters.getByRole('button', { name: 'Folder', exact: true });
  await expect(folderGroup).toHaveAttribute('aria-expanded', 'false');
  await d.click(folderGroup);
  const tree = filters.getByRole('tree', { name: 'Folder' });
  await expect(tree).toHaveAccessibleDescription('Counts include subfolders');
  for (const folder of FOLDER.top) await expect(folderItem(tree, folder)).toBeVisible();
  await d.point(tree, 1500);
  await d.pause();
  await d.shot({
    slug: '23-folder-tree',
    title: 'The Folder group',
    description: `A browse without a query lists all ${TOTAL_HITS} documents newest first; the Folder group, first among the filters, is open with iFinder's top folders ${FOLDER.top.map(folder => `${folder.name} (${folder.count})`).join(', ')} and the note "Counts include subfolders".`
  });

  // 17 · Open a folder, then one inside it, by their chevrons (a click on the name chooses).
  await d.step(17, 'Open a folder and one inside it: their subfolders load, with counts');
  for (const level of FOLDER.opened) {
    const item = folderItem(tree, { name: level.path.at(-1), count: level.count });
    await d.click(item.locator('[data-tree-toggle]'));
    await expect(item).toHaveAttribute('aria-expanded', 'true');
    for (const child of level.children) await expect(folderItem(tree, child)).toBeVisible();
  }
  const deepest = FOLDER.opened.at(-1);
  await d.point(folderItem(tree, { name: deepest.path.at(-1), count: deepest.count }), 1500);
  await d.pause();
  await d.shot({
    slug: '24-subfolders-open',
    title: 'Folders opened',
    description: `${FOLDER.opened.map(level => level.path.at(-1)).join(' and then ')} are open: their subfolders loaded from iFinder with their counts (${deepest.children.map(folder => `${folder.name} ${folder.count}`).join(', ')}), indented under the folder they are in.`
  });

  // 18 · Choose the subfolder.
  await d.step(18, 'Choose a subfolder: its documents, newest first');
  const chosen = folderItem(tree, CHOSEN_FOLDER);
  await d.click(chosen);
  await expect(chosen).toHaveAttribute('aria-selected', 'true');
  const chip = dialog.getByText(`In: ${CHOSEN_PATH}`, { exact: true });
  await expect(chip).toBeVisible();
  await expect(
    dialog.getByRole('heading', {
      name: `${CHOSEN_FOLDER.count} documents in ${CHOSEN_FOLDER.name}`,
      exact: true
    })
  ).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Sort' })).toHaveValue('-modificationDate');
  await d.point(chip);
  await d.pause();
  await d.shot({
    slug: '25-subfolder-chosen',
    title: 'A subfolder chosen',
    description: `"${CHOSEN_FOLDER.name}" is chosen: the header reads "${CHOSEN_FOLDER.count} documents in ${CHOSEN_FOLDER.name}", the list is newest first, and the chip "In: ${CHOSEN_PATH}" names its path.`
  });

  // 19 · A query inside the folder.
  await d.step(19, 'Search inside the folder');
  const searchBox = dialog.getByRole('searchbox', { name: 'Search documents in iFinder' });
  await d.type(searchBox, FOLDER.query);
  await d.click(dialog.getByRole('button', { name: 'Search', exact: true }));
  await expect(
    dialog.getByRole('heading', {
      name: `${FOLDER.queryHits} results for "${FOLDER.query}" in ${PROFILE_NAME}`,
      exact: true
    })
  ).toBeVisible();
  await expect(chip).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Sort' })).toHaveValue('relevance');
  await d.pause();
  await d.shot({
    slug: '26-search-in-folder',
    title: 'Searching inside a folder',
    description: `The query "${FOLDER.query}" inside "${CHOSEN_FOLDER.name}": ${FOLDER.queryHits} results by relevance, the chip "In: ${CHOSEN_PATH}" still on, and the folder counts follow the query.`
  });
}

/** The chat app of the journey: the default iFinder Search app, which binds iFinder. */
const CHAT_APP = '/apps/ifinder-search';
/** What Ada attaches to the chat: two of the bid's documents. */
const CHAT_CHOSEN = CHOSEN.slice(0, 2);
/** The name Ada gives the attached search. */
const CHAT_SEARCH_NAME = 'Framework contracts';

/**
 * "+" → "iFinder documents…" in the open chat; returns the dialog.
 *
 * @param {import('@playwright/test').Page} page
 * @param {ScreensDirector|VideoDirector} d
 * @param {{commands: string, menu: string, title: string, search: string}} [labels]
 */
async function openChatAttach(page, d, labels = CHAT_ENGLISH) {
  const trigger = page
    .getByRole('button', { name: labels.commands, exact: true })
    .filter({ visible: true })
    .first();
  const row = page
    .getByRole('dialog', { name: labels.commands })
    .getByRole('option', { name: labels.menu });
  // Right after the page opens it is still loading its models and settings, and
  // a click in that moment can be lost: the menu does not open. Click again
  // until it is open, but never on an open menu, which would close it.
  await expect(async () => {
    if (!(await row.isVisible())) await d.click(trigger);
    await expect(row).toBeVisible({ timeout: 2000 });
    // The page can also close a menu that just opened, when its loading ends.
    await page.waitForTimeout(400);
    expect(await row.isVisible()).toBe(true);
  }).toPass({ timeout: 15_000 });
  return { row, dialog: page.getByRole('dialog', { name: labels.title }) };
}

/** The composer's visible count line, "2 file(s) attached" (the page keeps a hidden copy). */
const attachedCount = (page, count) =>
  page.getByText(`${count} file(s) attached`).filter({ visible: true });

/**
 * The journey of the chat, steps 23–26: "+" → "iFinder documents…" opens the
 * browser over the chat; two documents are selected, reviewed and attached
 * (the server reads them from iFinder with Ada's rights); then the search
 * itself is attached under a name of Ada's, and every iFinder search of the
 * chat runs only inside it.
 *
 * @param {import('@playwright/test').Page} page
 * @param {ScreensDirector|VideoDirector} d
 */
async function attachInChat(page, d) {
  // 23 · "+" in the chat.
  await page.goto(CHAT_APP);
  await d.step(23, 'In a chat, "+" offers "iFinder documents…"');
  const { row } = await openChatAttach(page, d);
  await d.point(row, 1500);
  await d.pause();
  await d.shot({
    slug: '33-chat-attach-menu',
    title: 'iFinder documents in the chat\'s "+" menu',
    description:
      'In the iFinder Search app, "+" lists "iFinder documents…" among the ways to add files to the message.'
  });

  // 24 · The browser over the chat: search and select.
  await d.step(24, 'Search iFinder and select two documents');
  await d.click(row);
  const dialog = page.getByRole('dialog', { name: CHAT_ENGLISH.title });
  const box = dialog.getByRole('searchbox', { name: ENGLISH.search });
  await expect(box).toBeVisible();
  await d.type(box, QUERY);
  await d.click(dialog.getByRole('button', { name: 'Search', exact: true }));
  await expect(resultRow(dialog, CHAT_CHOSEN[0].title)).toHaveCount(1);
  for (const hit of CHAT_CHOSEN) {
    const result = resultRow(dialog, hit.title);
    await d.click(result);
    await expect(result).toHaveAttribute('aria-selected', 'true');
  }
  const review = dialog.getByRole('button', { name: CHAT_ENGLISH.review(2) });
  await expect(review).toBeVisible();
  await d.point(review, 1500);
  await d.pause();
  await d.shot({
    slug: '34-chat-selection',
    title: 'The iFinder browser over a chat',
    description:
      'The dialog "Attach from iFinder" is the project browser with the chat\'s words: two documents are selected and the footer reads "Review and attach (2)"; there is no project meter.'
  });

  // 25 · Review and attach: the files arrive in the composer.
  await d.step(25, 'Review and attach: the documents arrive as files in the message');
  await d.click(review);
  await expect(dialog.getByRole('heading', { name: ENGLISH.heading(2) })).toBeVisible();
  const submit = dialog.getByRole('button', { name: 'Attach 2 documents', exact: true });
  await d.point(submit, 1500);
  await d.pause();
  await d.shot({
    slug: '35-chat-review',
    title: 'Reviewing documents for a chat',
    description:
      'The review says each document is attached as a file read from iFinder with the user\'s rights and goes with the next message; it offers "Attach this search instead" and "Attach 2 documents".'
  });
  await d.click(submit);
  await expect(dialog).toBeHidden();
  await expect(attachedCount(page, 2)).toBeVisible();
  await expect(page.getByTestId('attached-file-stored').filter({ visible: true })).toHaveCount(2);
  await d.pause();
  await d.shot({
    slug: '36-chat-composer-documents',
    title: 'Two iFinder documents in the message',
    description:
      'The composer holds the two documents as files, each "Saved to this chat": the server read them from iFinder with the user\'s rights.'
  });

  // 26 · The search itself: the chat searches inside it.
  await d.step(26, 'Or attach the search itself: the chat then searches only inside it');
  const again = await openChatAttach(page, d);
  await d.click(again.row);
  const searchBox = again.dialog.getByRole('searchbox', { name: ENGLISH.search });
  await d.type(searchBox, QUERY);
  await d.click(again.dialog.getByRole('button', { name: 'Search', exact: true }));
  await expect(resultRow(again.dialog, CHAT_CHOSEN[0].title)).toHaveCount(1);
  await d.click(again.dialog.getByRole('button', { name: 'Attach this search' }).first());
  await expect(
    again.dialog.getByRole('heading', { name: 'This search, for the chat to search in' })
  ).toBeVisible();
  await expect(again.dialog.getByTestId('ifinder-search-scope')).toBeVisible();
  const name = again.dialog.getByRole('textbox', { name: 'Name in the chat' });
  await name.fill('');
  await d.type(name, CHAT_SEARCH_NAME);
  const attach = again.dialog
    .getByRole('button', { name: 'Attach this search', exact: true })
    .last();
  await d.point(attach, 1500);
  await d.pause();
  await d.shot({
    slug: '37-chat-search-review',
    title: 'Attaching a search to a chat',
    description: `The search for "${QUERY}" reviewed for the chat: the hint that every iFinder search of the chat runs only inside it, the name "${CHAT_SEARCH_NAME}" and "Attach this search".`
  });
  await d.click(attach);
  await expect(again.dialog).toBeHidden();
  const chip = page.locator('[data-chip="search-ifinder"]').filter({ visible: true });
  await expect(chip).toContainText(CHAT_SEARCH_NAME);
  await expect(attachedCount(page, 2)).toBeVisible();
  await d.point(chip, 1500);
  await d.pause();
  await d.shot({
    slug: '38-chat-composer-search',
    title: 'A search the chat searches in',
    description: `The composer holds the two documents as files and the chip "Search in: ${CHAT_SEARCH_NAME}": every iFinder search of this chat runs only inside the query and filters of that search, until the user removes the chip.`
  });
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
          'At 390 px three PDFs are selected; the two-row footer shows the meter "3 + 3 of 6 items" with "No room left after these", then "3 selected", the ⋮ button that holds View, Clear and Add now, and "Review and add (3)".'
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
          'A colleague took a place during the review, so 2 of 3 documents were added; the third is listed with "The project is full." and "Retry failed". The outcome view shows no meter.'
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
          'An administrator adds two iFinder documents to a managed project from Admin > Projects; the same review step as for users, with the meter at "0 + 2 of 6 items".'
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
              ? 'The review of three documents with the usage meter, in German ("3 Dokumente ausgewählt", "Projektlimits", "3 + 3 von 6 Elementen", "Danach ist kein Platz mehr frei").'
              : 'The review of three documents with the usage meter "3 + 3 of 6 items", in dark mode.'
        });
      } finally {
        await deleteUserProject(page.request, '', projectId);
        await context.close();
      }
    }
  });

  test('screens: keep a search and edit it later (desktop)', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedBid(page.request);
    try {
      await keepAndEditSearch(page, new ScreensDirector(page), projectId);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: browse a folder (desktop)', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedBid(page.request);
    try {
      await browseFolders(page, new ScreensDirector(page), projectId);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: the folder tree in the filter sheet at phone width', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA, {
      viewport: PHONE,
      isMobile: true,
      hasTouch: true
    });
    const projectId = await seedBid(page.request);
    try {
      const d = new ScreensDirector(page);
      await d.step(16);
      await page.goto(`/projects/${projectId}`);
      const dialog = await browseProfile(page, d);
      await dialog.getByRole('button', { name: /^Filters/ }).click();
      const sheet = page.getByTestId('ifinder-filter-sheet');
      await expect(sheet).toBeVisible();
      await sheet.getByRole('button', { name: 'Folder', exact: true }).click();
      const tree = sheet.getByRole('tree', { name: 'Folder' });
      for (const folder of FOLDER.top) await expect(folderItem(tree, folder)).toBeVisible();
      // One folder open, so the indent of a level shows at this width too.
      const [first] = FOLDER.opened;
      const opened = folderItem(tree, { name: first.path[0], count: first.count });
      await opened.locator('[data-tree-toggle]').click();
      for (const child of first.children) await expect(folderItem(tree, child)).toBeVisible();
      await d.pause();
      await d.shot({
        slug: '27-phone-folder-tree',
        title: 'Folders at phone width',
        description: `At 390 px the Folder group sits first in the filter sheet, with ${first.path[0]} open: its subfolders ${first.children.map(folder => `${folder.name} (${folder.count})`).join(' and ')} indented under it.`
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: exclude a filter group (desktop)', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedBid(page.request);
    try {
      const d = new ScreensDirector(page);
      await d.step(20);
      await page.goto(`/projects/${projectId}`);
      await page.getByRole('button', { name: ENGLISH.add, exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('tab', { name: 'iFinder' }).click();
      await searchFor(dialog);
      const filters = dialog.getByRole('region', { name: 'Filters' });
      await filters.getByRole('checkbox', { name: /^PDF, / }).click();
      await expect(resultsHeading(dialog)).not.toContainText(`${TOTAL_HITS} results`);
      const pdfs = await resultCount(dialog);
      // The exclude toggle in the group's header row leaves the PDFs out.
      const toggle = groupToggleOf(filters, 'File type');
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(resultsHeading(dialog)).toContainText(`${TOTAL_HITS - pdfs} results`);
      await expect(
        dialog.getByRole('button', { name: 'Remove filter File type: not PDF' })
      ).toBeVisible();
      // The heading carries "not"; iFinder no longer counts the PDFs, so the
      // tick stays without a count, struck through.
      await expect(groupHeadingOf(filters, 'File type')).toHaveAccessibleName(
        'File type (excluded)'
      );
      const struck = filters.getByRole('checkbox', { name: 'not PDF', exact: true });
      await expect(struck).toBeChecked();
      await d.pause();
      await d.shot({
        slug: '28-filter-group-excluded',
        title: 'A filter group that leaves its values out',
        description: `With "PDF" ticked, the exclude toggle in the header of File type is pressed: the ${pdfs} PDFs leave the results, ${TOTAL_HITS - pdfs} remain, the heading shows "not", PDF stays ticked but struck through, and the chip reads "File type: not PDF".`
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: add a filter on a field the profile does not list (desktop)', async ({
    browser
  }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedBid(page.request);
    try {
      const d = new ScreensDirector(page);
      await d.step(21);
      await page.goto(`/projects/${projectId}`);
      await page.getByRole('button', { name: ENGLISH.add, exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('tab', { name: 'iFinder' }).click();
      await searchFor(dialog);
      const filters = dialog.getByRole('region', { name: 'Filters' });

      // "+ Add filter" lists the fields iFinder knows that the profile does not
      // show; "Media type" carries the administrator's label from iFinder.
      const addFilter = filters.getByRole('button', { name: 'Add filter' });
      await addFilter.click();
      const field = filters.getByRole('combobox', { name: 'Find a field' });
      await expect(field).toBeFocused();
      await expect(filters.getByRole('option', { name: /^Media type/ })).toBeVisible();
      await expect(filters.getByRole('option', { name: /^Language/ })).toBeVisible();
      await field.fill('med');
      await expect(filters.getByRole('option')).toHaveCount(1);
      await d.pause();
      await d.shot({
        slug: '29-add-filter-popup',
        title: '"+ Add filter" with its field list open',
        description:
          'Below the filter groups of the profile, "+ Add filter" opens a searchable list of the other fields iFinder knows (here "Language" and "Media type"). Typing "med" narrows it to "Media type"; Enter or a click adds it as a filter group.'
      });

      // Adding the field opens its group; ticking a value searches with it.
      await page.keyboard.press('Enter');
      const heading = filters.getByRole('button', { name: 'Media type', exact: true });
      await expect(heading).toBeFocused();
      await expect(heading).toHaveAttribute('aria-expanded', 'true');
      await filters.getByRole('checkbox', { name: /^application\/pdf, / }).click();
      await expect(resultsHeading(dialog)).not.toContainText(`${TOTAL_HITS} results`);
      const pdfs = await resultCount(dialog);
      await expect(
        dialog.getByRole('button', { name: 'Remove filter Media type: application/pdf' })
      ).toBeVisible();
      await d.pause();
      await d.shot({
        slug: '30-added-group-value-ticked',
        title: 'An added filter group with a value ticked',
        description: `"Media type" is now a filter group of its own: its header row holds the exclude toggle of any group and, after it, a button that removes the group. Ticking "application/pdf" narrows the results to ${pdfs}; the chip reads "Media type: application/pdf".`
      });

      // The group's remove button takes the group and its filter away.
      await filters.getByRole('button', { name: 'Remove filter Media type', exact: true }).click();
      await expect(heading).toHaveCount(0);
      await expect(resultsHeading(dialog)).toContainText(`${TOTAL_HITS} results`);
      await expect(addFilter).toBeFocused();
      await d.pause();
      await d.shot({
        slug: '31-added-group-removed',
        title: 'The added filter group removed',
        description: `"Remove filter Media type" takes the group and its ticked value away: all ${TOTAL_HITS} results are back, the chip is gone, and focus returns to "+ Add filter", which offers the field again.`
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: exclude the Folder group (desktop)', async ({ browser }) => {
    const { context, page } = await openAs(browser, ADA);
    const projectId = await seedBid(page.request);
    try {
      const d = new ScreensDirector(page);
      await d.step(22);
      await page.goto(`/projects/${projectId}`);
      const dialog = await browseProfile(page, d);
      const filters = dialog.getByRole('region', { name: 'Filters' });
      await filters.getByRole('button', { name: 'Folder', exact: true }).click();
      const tree = filters.getByRole('tree', { name: 'Folder' });
      for (const level of FOLDER.opened) {
        const item = folderItem(tree, { name: level.path.at(-1), count: level.count });
        await item.locator('[data-tree-toggle]').click();
        await expect(item).toHaveAttribute('aria-expanded', 'true');
      }
      await folderItem(tree, CHOSEN_FOLDER).click();
      await expect(
        dialog.getByRole('heading', {
          name: `${CHOSEN_FOLDER.count} documents in ${CHOSEN_FOLDER.name}`,
          exact: true
        })
      ).toBeVisible();

      // The exclude toggle in the Folder group's header: everything outside the folder.
      const toggle = groupToggleOf(filters, 'Folder');
      await expect(toggle).toHaveAccessibleName('Exclude chosen folder');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      const outside = TOTAL_HITS - CHOSEN_FOLDER.count;
      await expect(
        dialog.getByRole('heading', {
          name: `${outside} documents outside ${CHOSEN_FOLDER.name}`,
          exact: true
        })
      ).toBeVisible();
      await expect(dialog.getByText(`Not in: ${CHOSEN_PATH}`, { exact: true })).toBeVisible();
      // The folder stays chosen, struck through; the tree's counts leave its own filter out.
      const chosen = tree.getByRole('treeitem', {
        name: `not ${CHOSEN_FOLDER.name}, ${CHOSEN_FOLDER.count} documents`
      });
      await expect(chosen).toHaveAttribute('aria-selected', 'true');
      await d.pause();
      await d.shot({
        slug: '32-folder-group-excluded',
        title: 'The Folder group excluded',
        description: `"${CHOSEN_FOLDER.name}" is chosen and the exclude toggle in the header of Folder is pressed: the header reads "${outside} documents outside ${CHOSEN_FOLDER.name}", the folder stays chosen but struck through, and the chip reads "Not in: ${CHOSEN_PATH}".`
      });
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
  });

  test('screens: attach iFinder documents and a search to a chat (desktop)', async ({
    browser
  }) => {
    const { context, page } = await openAs(browser, ADA);
    try {
      await attachInChat(page, new ScreensDirector(page));
    } finally {
      await context.close();
    }
  });

  test('screens for testers: the chat in German and at phone width', async ({ browser }) => {
    {
      const look = { theme: 'light', language: 'de' };
      const { context, page } = await openAs(browser, ADA, { language: 'de' });
      try {
        const d = new ScreensDirector(page, look);
        await d.step(25);
        const labels = chatGermanLabels();
        await page.goto(CHAT_APP);
        const { row, dialog } = await openChatAttach(page, d, labels);
        await row.click();
        const box = dialog.getByRole('searchbox', { name: labels.search });
        await box.fill(QUERY);
        await box.press('Enter');
        await selectRows(dialog, CHAT_CHOSEN);
        await dialog.getByRole('button', { name: labels.review(2) }).click();
        await expect(dialog.getByRole('heading', { name: labels.heading(2) })).toBeVisible();
        await expect(
          dialog.getByRole('button', { name: labels.submit(2), exact: true })
        ).toBeVisible();
        await d.pause();
        await d.shot({
          slug: '39-chat-review-german',
          title: 'Reviewing documents for a chat, in German',
          description: `The chat's review in German: "${labels.heading(2)}", "${labels.submit(2)}" and the hint that each document goes with the next message.`
        });
      } finally {
        await context.close();
      }
    }
    {
      const { context, page } = await openAs(browser, ADA, {
        viewport: PHONE,
        isMobile: true,
        hasTouch: true
      });
      try {
        const d = new ScreensDirector(page);
        await d.step(24);
        await page.goto(CHAT_APP);
        const { row, dialog } = await openChatAttach(page, d);
        await row.click();
        const box = dialog.getByRole('searchbox', { name: ENGLISH.search });
        await box.fill(QUERY);
        await box.press('Enter');
        await selectRows(dialog, CHAT_CHOSEN);
        await expect(dialog.getByRole('button', { name: CHAT_ENGLISH.review(2) })).toBeVisible();
        await d.pause();
        await d.shot({
          slug: '40-chat-phone-selection',
          title: 'The iFinder browser over a chat at phone width',
          description:
            'At 390 px the dialog fills the screen; two documents are selected and the footer reads "Review and attach (2)".'
        });
      } finally {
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

  // A clip of its own, as the Undo clip: the main video stays about a minute.
  test('video: keep a search and edit it later (steps 12–15)', async ({ browser }, testInfo) => {
    const { context, page, projectId, startedAt } = await recordingAs(browser, testInfo);
    const d = new VideoDirector(page, startedAt);
    try {
      await keepAndEditSearch(page, d, projectId);
      await d.pause(2500);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
    await saveRecording(
      page.video(),
      'ifinder-browser-saved-search',
      d,
      'Keep an iFinder search in a project and edit it later'
    );
  });

  // A short clip of its own, as the Undo clip.
  test('video: browse a folder (steps 16–19)', async ({ browser }, testInfo) => {
    const { context, page, projectId, startedAt } = await recordingAs(browser, testInfo);
    const d = new VideoDirector(page, startedAt);
    try {
      await browseFolders(page, d, projectId);
      await d.pause(2500);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
    await saveRecording(page.video(), 'ifinder-browser-folders', d, 'Browse iFinder by folder');
  });

  // A short clip of its own, as the Undo clip.
  test('video: attach from iFinder in a chat (steps 23–26)', async ({ browser }, testInfo) => {
    const { context, page, projectId, startedAt } = await recordingAs(browser, testInfo);
    const d = new VideoDirector(page, startedAt);
    try {
      await attachInChat(page, d);
      await d.pause(2500);
    } finally {
      await deleteUserProject(page.request, '', projectId);
      await context.close();
    }
    await saveRecording(
      page.video(),
      'ifinder-browser-chat',
      d,
      'Attach iFinder documents and a search to a chat'
    );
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

/** The chat's labels the screens click, in English. */
const CHAT_ENGLISH = {
  commands: 'Commands',
  menu: 'iFinder documents…',
  title: 'Attach from iFinder',
  search: ENGLISH.search,
  review: count => `Review and attach (${count})`
};

/** The chat's labels in German, from `shared/i18n/de.json`. */
function chatGermanLabels() {
  const fill = (text, count) => text.replace('{{count}}', String(count));
  const browser = GERMAN.ifinderBrowser;
  return {
    commands: GERMAN.commandMenu.label,
    menu: browser.chatAttach.menu,
    title: browser.chatAttach.title,
    search: browser.query.label,
    review: count => fill(browser.chat.selection.review, count),
    heading: count => fill(browser.review[count === 1 ? 'heading_one' : 'heading_other'], count),
    submit: count =>
      fill(
        browser.chat.review[count === 1 ? 'submitDocuments_one' : 'submitDocuments_other'],
        count
      )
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
