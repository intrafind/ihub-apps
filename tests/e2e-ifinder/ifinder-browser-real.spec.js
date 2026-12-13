// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import {
  ADA,
  ADA_ONLY,
  ADMIN,
  BOB,
  FOLDER,
  MAX_FILES,
  PAGE1,
  PROFILE,
  QUERY,
  TOTAL_HITS
} from '../config/ifinder-e2e-scenario.mjs';
import {
  addByApi,
  basePathOf,
  batchBody,
  changeDocument,
  createUserProject,
  deleteUserProject,
  documentIdsOf,
  itemRow,
  newBadges,
  nextBatchAdd,
  openIFinderTab,
  readUserProject,
  resetStandIn,
  resultRow,
  reviewAndAdd,
  search,
  selectByTitle,
  signIn,
  standInRequests,
  standInSearches
} from './helpers/ifinderHarness.js';

/**
 * The iFinder project browser against the real iHub server (plan 5.2 S6c,
 * real-server tier): the page, the iHub server and the batch add are real; the
 * only stand-in is iFinder itself, a real HTTP server that checks iHub's signed
 * token and answers each user with what that user may read
 * (`tests/config/ifinder-e2e-server.mjs`). The mocked spec
 * (`tests/e2e/ifinder-browser.spec.js`) covers layout and keyboard; this one
 * covers what only the real server can show: which names are stored, what a
 * partial add, an unreadable document and a document already in the project
 * do to the project, the admin route (E6), the origin check, and the folder
 * tree (S8) fed by iFinder's own folder call (`getfacetentries`).
 *
 * Each test runs at `/` (project `root`) and under `/ihub` (project `subpath`).
 * See `concepts/ifinder-project-browser/2026-12-10 13 S6c real-server e2e.md`
 * for the scenario list and how each maps to the plan.
 */

/** A document of page 1 by its position (`ifinder-e2e-scenario.mjs`). */
const doc = index => PAGE1[index];

/** A folder's row in the tree: "SharePoint, 99 documents", "Organisation, 1 document". */
const folderItem = (tree, folder) =>
  tree.getByRole('treeitem', {
    name: `${folder.name}, ${folder.count} document${folder.count === 1 ? '' : 's'}`
  });

/** The rows of an open folder's subfolders (its `group`, which follows the row). */
const subfoldersOf = item =>
  item.locator('xpath=following-sibling::*[@role="group"][1]').getByRole('treeitem');

test.describe('iFinder browser against the real server', () => {
  test.beforeEach(async () => {
    await resetStandIn();
  });

  test('adds three documents under the names iFinder gives them, and Undo removes exactly those', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    const projectId = await createUserProject(page.request, base, 'iFinder real add');
    try {
      await page.goto(`${base}/projects/${projectId}`);
      await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
      const dialog = await openIFinderTab(page, 'Add documents');
      await search(dialog);
      const chosen = [doc(1), doc(2), doc(3)];
      await selectByTitle(
        dialog,
        chosen.map(hit => hit.title)
      );

      // The document is renamed in iFinder after the user saw it: the server
      // must store the name iFinder gives it now, never what the page showed.
      const renamed = `${doc(2).title} (rev. 2)`;
      await changeDocument(doc(2).documentId, { title: renamed });

      const added = nextBatchAdd(page, `${base}/api/projects/${projectId}/items`);
      await reviewAndAdd(dialog, 3);
      const response = await added;
      expect(response.status()).toBe(201);
      // The page sends ids and profiles, never a name (control C29).
      const sent = response.request().postDataJSON();
      expect(sent).toEqual(batchBody(chosen.map(hit => hit.documentId)));
      const answer = await response.json();
      expect(answer.added).toEqual(chosen.map(hit => hit.documentId));
      expect(answer.alreadyMember).toEqual([]);
      expect(answer.skipped).toEqual([]);

      // The outcome: the dialog closes, the banner counts three, three rows are new.
      await expect(page.getByRole('dialog')).toBeHidden();
      const banner = page.getByTestId('ifinder-added-banner');
      await expect(banner).toContainText('3 documents added from iFinder');
      await expect(newBadges(page)).toHaveCount(3);

      // Stored under iFinder's names, the renamed one under its new name.
      const stored = await readUserProject(page.request, base, projectId);
      const nameOf = new Map(stored.items.map(item => [item.ref.documentId, item.name]));
      expect(Object.fromEntries(nameOf)).toEqual({
        [doc(1).documentId]: doc(1).title,
        [doc(2).documentId]: renamed,
        [doc(3).documentId]: doc(3).title
      });
      for (const item of stored.items) {
        await expect(itemRow(page, item.id)).toContainText(item.name);
      }

      // iFinder was asked as Ada, with the installation's key, without its query log.
      const existenceCheck = (await standInSearches()).find(request =>
        String(request.body?.query?.query).startsWith('_id:')
      );
      expect(existenceCheck.bearer.claims.sub).toBe(ADA.email);
      expect(existenceCheck.bearer.signedWithInstallationKey).toBe(true);
      expect(existenceCheck.path).toContain(`/search-profiles/${PROFILE}/_search`);

      // Undo removes exactly those three.
      await banner.getByRole('button', { name: 'Undo' }).click();
      await expect(banner).toBeHidden();
      await expect(newBadges(page)).toHaveCount(0);
      expect(documentIdsOf(await readUserProject(page.request, base, projectId))).toEqual([]);
    } finally {
      await deleteUserProject(page.request, base, projectId);
    }
  });

  test('a project that fills up meanwhile: "2 of 3 added" with the reason, and "Retry failed" is refused for lack of room', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    const projectId = await createUserProject(page.request, base, 'iFinder real quota');
    const itemsPath = `${base}/api/projects/${projectId}/items`;
    try {
      // Room for three more when the dialog opens: the review lets all three through.
      const before = [doc(10), doc(11), doc(12)].map(hit => hit.documentId);
      expect((await addByApi(page.request, base, projectId, before)).status()).toBe(201);
      await page.goto(`${base}/projects/${projectId}`);
      const dialog = await openIFinderTab(page, 'Add documents');
      await search(dialog);
      const chosen = [doc(1), doc(2), doc(3)];
      await selectByTitle(
        dialog,
        chosen.map(hit => hit.title)
      );

      // Another add (another tab, another member) takes one place meanwhile.
      expect((await addByApi(page.request, base, projectId, [doc(13).documentId])).status()).toBe(
        201
      );

      const added = nextBatchAdd(page, itemsPath);
      await reviewAndAdd(dialog, 3);
      const response = await added;
      expect(response.status()).toBe(201);
      const answer = await response.json();
      expect(answer.added).toEqual([doc(1).documentId, doc(2).documentId]);
      expect(answer.skipped).toEqual([{ documentId: doc(3).documentId, code: 'QUOTA_FILES' }]);

      // The outcome names the one that did not fit, with the reason.
      const outcome = dialog.getByTestId('ifinder-add-outcome');
      await expect(
        dialog.getByRole('heading', { name: '2 of 3 added. 1 could not be added.' })
      ).toBeFocused();
      await expect(outcome).toContainText(doc(3).title);
      await expect(outcome).toContainText('The project is full.');

      // "Retry failed (1)" sends exactly that one; the server has no room and
      // refuses the batch as a whole (413), which the review shows above the outcome.
      const retried = nextBatchAdd(page, itemsPath);
      await dialog.getByRole('button', { name: 'Retry failed (1)' }).click();
      const retry = await retried;
      expect(retry.request().postDataJSON()).toEqual(batchBody([doc(3).documentId]));
      expect(retry.status()).toBe(413);
      expect((await retry.json()).code).toBe('QUOTA_FILES');
      await expect(dialog.getByText('The project takes no more documents')).toBeVisible();
      await expect(
        dialog.getByRole('heading', { name: '2 of 3 added. 1 could not be added.' })
      ).toBeVisible();

      // The project is full, with nothing of the failed document in it.
      const stored = await readUserProject(page.request, base, projectId);
      expect(stored.items).toHaveLength(MAX_FILES);
      expect(documentIdsOf(stored)).toEqual(
        [...before, doc(13).documentId, doc(1).documentId, doc(2).documentId].sort()
      );

      // "Done": the dialog closes and the page offers Undo for the two added.
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(page.getByTestId('ifinder-added-banner')).toContainText(
        '2 documents added from iFinder'
      );
    } finally {
      await deleteUserProject(page.request, base, projectId);
    }
  });

  test('a document the adder may no longer read is skipped as not found, and the server names it nowhere', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    const projectId = await createUserProject(page.request, base, 'iFinder real unreadable');
    const itemsPath = `${base}/api/projects/${projectId}/items`;
    try {
      await page.goto(`${base}/projects/${projectId}`);
      const dialog = await openIFinderTab(page, 'Add documents');
      await search(dialog);
      const chosen = [doc(4), doc(5), doc(7)];
      await selectByTitle(
        dialog,
        chosen.map(hit => hit.title)
      );

      // iFinder takes Ada's right to read one of them away while she reviews:
      // from now on the stand-in returns it to Bob only.
      const lost = doc(7);
      await changeDocument(lost.documentId, { readers: [BOB.email] });

      const added = nextBatchAdd(page, itemsPath);
      await reviewAndAdd(dialog, 3);
      const response = await added;
      expect(response.status()).toBe(201);
      const text = await response.text();
      const answer = JSON.parse(text);
      expect(answer.added).toEqual([doc(4).documentId, doc(5).documentId]);
      expect(answer.skipped).toEqual([{ documentId: lost.documentId, code: 'NOT_FOUND' }]);
      // The answer carries its id only: neither its title nor its file name.
      expect(text).not.toContain(lost.title);
      expect(text).not.toContain(lost.fileName);

      await expect(
        dialog.getByRole('heading', { name: '2 of 3 added. 1 could not be added.' })
      ).toBeFocused();
      await expect(dialog.getByTestId('ifinder-add-outcome')).toContainText(
        'This document no longer exists in iFinder.'
      );

      // Nothing of it was stored, under any name.
      const stored = await readUserProject(page.request, base, projectId);
      expect(documentIdsOf(stored)).toEqual([doc(4).documentId, doc(5).documentId].sort());
      expect(JSON.stringify(stored)).not.toContain(lost.title);

      await dialog.getByRole('button', { name: 'Remove failed from selection' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(page.getByTestId('ifinder-added-banner')).toContainText(
        '2 documents added from iFinder'
      );
      await expect(page.getByText(lost.title)).toHaveCount(0);
    } finally {
      await deleteUserProject(page.request, base, projectId);
    }
  });

  test('a document only another user may read: hidden from the adder, and a batch that names it skips it as not found', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, BOB);
    const projectId = await createUserProject(page.request, base, 'iFinder real other reader');
    try {
      // Bob's browser does not list the document Ada may read; it lists one result less.
      await page.goto(`${base}/projects/${projectId}`);
      const dialog = await openIFinderTab(page, 'Add documents');
      await search(dialog);
      await expect(
        dialog.getByRole('heading', { name: new RegExp(`^${TOTAL_HITS - 1} results for`) })
      ).toBeVisible();
      await expect(resultRow(dialog, ADA_ONLY.title)).toHaveCount(0);
      await expect(resultRow(dialog, doc(14).title)).toHaveCount(1);
      await page.keyboard.press('Escape');

      // A batch that names it anyway (a forged request) adds the readable one only.
      const response = await addByApi(page.request, base, projectId, [
        ADA_ONLY.documentId,
        doc(14).documentId
      ]);
      expect(response.status()).toBe(201);
      const text = await response.text();
      const answer = JSON.parse(text);
      expect(answer.added).toEqual([doc(14).documentId]);
      expect(answer.skipped).toEqual([{ documentId: ADA_ONLY.documentId, code: 'NOT_FOUND' }]);
      expect(text).not.toContain(ADA_ONLY.title);
      expect(text).not.toContain(ADA_ONLY.fileName);
      const stored = await readUserProject(page.request, base, projectId);
      expect(documentIdsOf(stored)).toEqual([doc(14).documentId]);
      expect(JSON.stringify(stored)).not.toContain(ADA_ONLY.title);

      // iFinder was asked as Bob, with the installation's key; Ada still finds it.
      const searches = await standInSearches();
      expect(searches.length).toBeGreaterThan(0);
      for (const request of searches) {
        expect(request.bearer.claims.sub).toBe(BOB.email);
        expect(request.bearer.signedWithInstallationKey).toBe(true);
      }
      await signIn(page, base, ADA);
      const adaSearch = await page.request.post(
        `${base}/api/integrations/ifinder/documents/_search`,
        { data: { q: QUERY, profileId: PROFILE, limit: 1 } }
      );
      expect(adaSearch.status()).toBe(200);
      expect((await adaSearch.json()).total).toBe(TOTAL_HITS);
    } finally {
      await signIn(page, base, BOB);
      await deleteUserProject(page.request, base, projectId);
    }
  });

  test('a document already in the project: marked in the results, reported as already a member, and Undo leaves it', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    const projectId = await createUserProject(page.request, base, 'iFinder real member');
    const itemsPath = `${base}/api/projects/${projectId}/items`;
    try {
      // In the project before the search: the browser marks its row and does not offer it.
      expect((await addByApi(page.request, base, projectId, [doc(0).documentId])).status()).toBe(
        201
      );
      await page.goto(`${base}/projects/${projectId}`);
      const dialog = await openIFinderTab(page, 'Add documents');
      await search(dialog);
      const member = resultRow(dialog, 'Rahmenvertrag Hosting 2025').first();
      await expect(member).toContainText('In project');
      await expect(member).toHaveAttribute('aria-disabled', 'true');

      const chosen = [doc(15), doc(16), doc(17)];
      await selectByTitle(
        dialog,
        chosen.map(hit => hit.title)
      );
      // One of them is added meanwhile (another tab, another member).
      const theirs = doc(16);
      expect((await addByApi(page.request, base, projectId, [theirs.documentId])).status()).toBe(
        201
      );
      const theirItem = (await readUserProject(page.request, base, projectId)).items.find(
        item => item.ref.documentId === theirs.documentId
      );

      const added = nextBatchAdd(page, itemsPath);
      await reviewAndAdd(dialog, 3);
      const response = await added;
      expect(response.status()).toBe(201);
      const answer = await response.json();
      expect(answer.added).toEqual([doc(15).documentId, doc(17).documentId]);
      expect(answer.alreadyMember).toEqual([theirs.documentId]);
      expect(answer.skipped).toEqual([]);

      // All three are in the project: the dialog closes; only the two new ones count.
      await expect(page.getByRole('dialog')).toBeHidden();
      const banner = page.getByTestId('ifinder-added-banner');
      await expect(banner).toContainText('2 documents added from iFinder');
      await expect(newBadges(page)).toHaveCount(2);
      await expect(itemRow(page, theirItem.id)).toContainText(theirs.title);
      await expect(itemRow(page, theirItem.id).getByText('New', { exact: true })).toHaveCount(0);

      // Undo removes the two it added; the member from before and the one added meanwhile stay.
      await banner.getByRole('button', { name: 'Undo' }).click();
      await expect(banner).toBeHidden();
      expect(documentIdsOf(await readUserProject(page.request, base, projectId))).toEqual(
        [doc(0).documentId, theirs.documentId].sort()
      );
      await expect(itemRow(page, theirItem.id)).toContainText(theirs.title);
    } finally {
      await deleteUserProject(page.request, base, projectId);
    }
  });

  test('the admin adds through the admin project editor (E6) under iFinder names', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADMIN);
    const projectId = `ifinder-e2e-${testInfo.project.name}-${Date.now()}`;
    const created = await page.request.post(`${base}/api/admin/projects`, {
      data: { id: projectId, name: { en: 'iFinder real admin' } }
    });
    expect(created.status(), await created.text()).toBe(201);
    try {
      await page.goto(`${base}/admin/projects/${projectId}`);
      const dialog = await openIFinderTab(page, 'Add item');
      await search(dialog);
      const chosen = [doc(18), doc(19)];
      await selectByTitle(
        dialog,
        chosen.map(hit => hit.title)
      );
      const added = nextBatchAdd(page, `${base}/api/admin/projects/${projectId}/items`);
      await reviewAndAdd(dialog, 2);
      const response = await added;
      expect(response.status()).toBe(201);
      expect(response.request().postDataJSON()).toEqual(
        batchBody(chosen.map(hit => hit.documentId))
      );
      expect((await response.json()).added).toEqual(chosen.map(hit => hit.documentId));

      await expect(page.getByRole('dialog')).toBeHidden();
      for (const hit of chosen) await expect(page.getByText(hit.title)).toBeVisible();

      const stored = await (
        await page.request.get(`${base}/api/admin/projects/${projectId}`)
      ).json();
      expect(
        Object.fromEntries(stored.items.map(item => [item.ref.documentId, item.name]))
      ).toEqual(Object.fromEntries(chosen.map(hit => [hit.documentId, hit.title])));

      const existenceCheck = (await standInSearches()).find(request =>
        String(request.body?.query?.query).startsWith('_id:')
      );
      expect(existenceCheck.bearer.claims.sub).toBe(ADMIN.email);
      expect(existenceCheck.bearer.signedWithInstallationKey).toBe(true);
    } finally {
      await page.request.delete(`${base}/api/admin/projects/${projectId}`);
    }
  });

  test('a batch add from another origin or a plain form is refused before iFinder is asked', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    const projectId = await createUserProject(page.request, base, 'iFinder real origin');
    const itemsPath = `${base}/api/projects/${projectId}/items`;
    const body = batchBody([doc(1).documentId]);
    try {
      // A page of another site, with Ada's cookie.
      const foreign = await page.request.post(itemsPath, {
        data: body,
        headers: { Origin: 'https://evil.example' }
      });
      expect(foreign.status()).toBe(403);
      expect(foreign.headers()['content-type']).toContain('application/problem+json');
      expect((await foreign.json()).code).toBe('FORBIDDEN');

      // No Origin, but the browser says another site sent it.
      const crossSite = await page.request.post(itemsPath, {
        data: body,
        headers: { 'Sec-Fetch-Site': 'cross-site' }
      });
      expect(crossSite.status()).toBe(403);
      expect((await crossSite.json()).code).toBe('FORBIDDEN');

      // A plain HTML form posting the batch as nested form keys.
      const form = await page.request.post(itemsPath, {
        form: {
          'items[0][kind]': 'ifinder-document',
          'items[0][ref][documentId]': doc(1).documentId
        }
      });
      expect(form.status()).toBe(415);
      expect((await form.json()).code).toBe('JSON_REQUIRED');

      // The browser routes refuse another origin the same way.
      const foreignSearch = await page.request.post(
        `${base}/api/integrations/ifinder/documents/_search`,
        { data: { q: QUERY, profileId: PROFILE }, headers: { Origin: 'https://evil.example' } }
      );
      expect(foreignSearch.status()).toBe(403);

      // Nothing was added, and iFinder was never asked.
      expect(documentIdsOf(await readUserProject(page.request, base, projectId))).toEqual([]);
      expect(await standInSearches()).toEqual([]);
    } finally {
      await deleteUserProject(page.request, base, projectId);
    }
  });

  test('browses folders: the Folder group lists the folders iFinder answers, → opens two levels, Enter chooses a subfolder, and the results reload newest first', async ({
    page
  }, testInfo) => {
    const base = basePathOf(testInfo);
    await signIn(page, base, ADA);
    const projectId = await createUserProject(page.request, base, 'iFinder real folders');
    try {
      await page.goto(`${base}/projects/${projectId}`);
      const dialog = await openIFinderTab(page, 'Add documents');
      // No query: a browse of the whole profile, newest first.
      await dialog.getByRole('searchbox', { name: 'Search documents in iFinder' }).press('Enter');
      const count = dialog.getByRole('heading', { name: /documents? in / });
      await expect(count).toHaveText(`${TOTAL_HITS} documents in Verträge (SharePoint)`);

      // The Folder group comes first and closed; opening it asks iFinder for the top level.
      const filters = dialog.getByRole('region', { name: 'Filters' });
      const folderGroup = filters.getByRole('button', { name: 'Folder', exact: true });
      await expect(folderGroup).toHaveAttribute('aria-expanded', 'false');
      await expect(filters.getByRole('heading', { level: 4 }).first()).toHaveText('Folder');
      await folderGroup.click();
      const tree = filters.getByRole('tree', { name: 'Folder' });
      await expect(tree).toHaveAccessibleDescription('Counts include subfolders');
      // In iFinder's order: most documents first. Every folder offers → until it proves a leaf.
      await expect(tree.getByRole('treeitem')).toHaveText(
        FOLDER.top.map(folder => `${folder.name} ${folder.count}`)
      );
      for (const folder of FOLDER.top) {
        const item = folderItem(tree, folder);
        await expect(item).toHaveAttribute('aria-level', '1');
        await expect(item).toHaveAttribute('aria-expanded', 'false');
      }

      // → opens a folder: its subfolders load once, with their counts, and focus moves to the
      // first. Twice: SharePoint, then Einkauf inside it.
      const [first, second] = FOLDER.opened;
      const sharePoint = folderItem(tree, { name: first.path[0], count: first.count });
      await sharePoint.focus();
      await page.keyboard.press('ArrowRight');
      await expect(sharePoint).toHaveAttribute('aria-expanded', 'true');
      const einkauf = folderItem(tree, { name: second.path.at(-1), count: second.count });
      await expect(einkauf).toBeFocused();
      await expect(subfoldersOf(sharePoint)).toHaveText(
        first.children.map(folder => `${folder.name} ${folder.count}`)
      );
      await page.keyboard.press('ArrowRight');
      await expect(einkauf).toHaveAttribute('aria-expanded', 'true');
      await expect(einkauf).toHaveAttribute('aria-level', '2');
      await expect(subfoldersOf(einkauf)).toHaveText(
        second.children.map(folder => `${folder.name} ${folder.count}`)
      );
      await expect(folderItem(tree, second.children[0])).toBeFocused();
      await expect(folderItem(tree, second.children[0])).toHaveAttribute('aria-level', '3');

      // iFinder's folder calls, as Ada: the top level, then each opened folder, once each.
      const folderCalls = async () =>
        (await standInRequests()).filter(request => request.query?.action === 'getfacetentries');
      const calls = await folderCalls();
      expect(calls.map(call => call.query.sPath)).toEqual([
        '',
        ...FOLDER.opened.map(level => level.path.join('\u001f'))
      ]);
      for (const call of calls) {
        expect(call.query.sName).toBe('navigationTree');
        expect(call.bearer.claims.sub).toBe(ADA.email);
        expect(call.bearer.signedWithInstallationKey).toBe(true);
      }

      // A folder whose answer is empty is a leaf: no more →, and focus stays on it.
      const leafName = FOLDER.leaf.path.at(-1);
      const leaf = folderItem(tree, { name: leafName, count: FOLDER.leaf.count });
      await expect(leaf).toHaveAttribute('aria-expanded', 'false');
      await leaf.focus();
      await page.keyboard.press('ArrowRight');
      await expect(leaf).not.toHaveAttribute('aria-expanded', /.*/);
      await expect(leaf).toBeFocused();
      await expect(leaf.locator('[data-tree-toggle]')).toHaveCount(0);
      expect((await folderCalls()).map(call => call.query.sPath)).toEqual([
        '',
        ...FOLDER.opened.map(level => level.path.join('\u001f')),
        FOLDER.leaf.path.join('\u001f')
      ]);

      // ↓ from the first subfolder of Einkauf, then Enter: that folder is the filter.
      const chosenName = FOLDER.chosen.path.at(-1);
      const chosenItem = folderItem(tree, { name: chosenName, count: FOLDER.chosen.count });
      await folderItem(tree, second.children[0]).focus();
      await page.keyboard.press('ArrowDown');
      await expect(chosenItem).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(chosenItem).toHaveAttribute('aria-selected', 'true');
      // The chip names the whole path; the header names the folder.
      const chip = dialog.getByText(`In: ${FOLDER.chosen.path.join(' › ')}`, { exact: true });
      await expect(chip).toBeVisible();
      await expect(count).toHaveText(`${FOLDER.chosen.count} documents in ${chosenName}`);
      await expect(dialog.getByRole('combobox', { name: 'Sort' })).toHaveValue('-modificationDate');
      const lastSearch = (await standInSearches()).at(-1);
      // iFinder gets the folder as one value of the path facet, its levels joined by U+001F.
      expect(lastSearch.body.filters).toContainEqual({
        query: `(navigationTree:"${FOLDER.chosen.path.join('\u001f')}")`,
        query_type: 'QueryStringQuery'
      });

      // A query inside the folder keeps the folder.
      await search(dialog, FOLDER.query);
      await expect(
        dialog.getByRole('heading', {
          name: `${FOLDER.queryHits} results for "${FOLDER.query}" in Verträge (SharePoint)`
        })
      ).toBeVisible();
      await expect(chip).toBeVisible();
    } finally {
      await deleteUserProject(page.request, base, projectId);
    }
  });
});
