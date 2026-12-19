// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import {
  BASE_PATH,
  openProjectWithIFinder,
  signInAsAdmin,
  tabTo
} from './helpers/ifinderBrowserProject.js';
import { loadFixture } from './helpers/ifinderBrowserRoutes.js';

/**
 * The iFinder browser on a project page, end to end in the browser (plan 5.2
 * S6c): a real user project on the real server, iFinder and the batch add
 * mocked by request interception from the shared fixtures, signed in as the
 * default local admin.
 *
 * - The keyboard-only flow: the iFinder tab → query → Enter → ↓ → three rows
 *   with Space → PageDown → "Review and add" → "Add 3 documents" → Undo, at
 *   1366 × 768 and at 390 × 844. `playwright.subpath.config.js` runs the same
 *   file under `/ihub` (in CI: the subpath step of `app-builder-e2e.yml`).
 * - The layout: at 1366 × 768 (and at 125 % scaling) the header collapses,
 *   three result rows are fully visible and so is the footer with "Review and
 *   add"; at 390 px the dialog is a full-screen sheet without horizontal
 *   scrolling, and Escape in the filter sheet gives focus back to "Filters".
 *   At 390 × 844 the search, the results header and the chips scroll away
 *   with the cards in one box while the footer stays pinned: the first card is
 *   whole below the header at first, three or more once the header is passed,
 *   and PageDown keeps the focused card in view above the footer.
 * - A partial add: "2 of 3 added. 1 could not be added." with the reason and
 *   "Retry failed (1)", which sends that one document only.
 * - A document another member added meanwhile (`alreadyMember`): the banner
 *   counts only the new ones, and Undo leaves the other one in the project.
 * - A saved search with filters (S7): "Keep this search" with two filters, the
 *   search review (count and top 5 now, best 20 → 50), the kept reference;
 *   "Edit search" opens the browser with it, browse only (no checkboxes, no
 *   "Select all shown", no "Keep this search", no selection footer; the footer
 *   holds the meter, Cancel and "Save search"), an unchanged save sends no
 *   PATCH, Cancel sends none either, a changed count updates the same item.
 * - The folder facet (S8), from the synthetic E4 fixtures (`tree-root.json`,
 *   `tree-child.json`): without a query, the "Ordner" group opens, → on a
 *   folder loads its children once and focuses the first, Enter makes it the
 *   filter, the chip and the header name it and the results reload; on a
 *   phone the tree sits in the filter sheet. The same fixtures without
 *   `hasChildren`, as the real server sends folders: each offers →, and a
 *   folder whose children come back empty becomes a leaf.
 * - Exclude a filter group (S13): with PDF ticked, File type's "Include ·
 *   Exclude" switch is one tab stop, → chooses Exclude, E3 runs once with
 *   `exclude: true` and the chip says "not PDF"; unticking the last value
 *   removes the filter and the next tick includes; on a phone the switch is in
 *   the filter sheet.
 * - Add a filter on any field (S14): "+ Add filter" after the last group opens
 *   a combobox over E8's fields (`fields.json`); Escape closes it and focus
 *   returns to the button; typing narrows the list and Enter adds an open
 *   group, focused on its heading; its values come from E4, a tick searches
 *   with the filter, Exclude works on it; "Remove filter Dokumentart" takes
 *   the group and its filter away and focus goes back to "+ Add filter". On a
 *   phone the same works in the filter sheet without horizontal scrolling.
 */

const PAGE1 = loadFixture('search-page1');

const VIEWPORTS = [
  { name: '1366x768', viewport: { width: 1366, height: 768 } },
  { name: '390x844', viewport: { width: 390, height: 844 }, phone: true }
];

/** Whether `locator` lies wholly inside the viewport. */
async function fullyInViewport(page, locator) {
  const box = await locator.boundingBox();
  const { width, height } = page.viewportSize();
  return Boolean(
    box &&
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= width + 0.5 &&
    box.y + box.height <= height + 0.5
  );
}

test.describe('iFinder browser on a project page (S6c)', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsAdmin(page);
  });

  for (const { name, viewport, phone } of VIEWPORTS) {
    test(`keyboard only: search, select three, review, add and undo at ${name}${BASE_PATH ? ` under ${BASE_PATH}` : ''}`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      const project = await openProjectWithIFinder(page);
      try {
        // "Add documents" by keyboard; the dialog opens on its first tab.
        await page.getByRole('button', { name: 'Add documents' }).first().focus();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog');
        const iFinderTab = dialog.getByRole('tab', { name: 'iFinder' });
        await expect(dialog.getByRole('tab', { selected: true })).toBeFocused();
        // Each press moves the focus at once and the selection on the next
        // render: wait for the selection to move before looking again, or a
        // slow render lets the loop step past iFinder (#4271). The selected tab
        // is found by its state, not by focus: the iFinder browser moves the
        // focus into its query field once it opens.
        const selectedTab = dialog.getByRole('tab', { selected: true });
        for (let step = 0; step < 10; step += 1) {
          if ((await iFinderTab.getAttribute('aria-selected')) === 'true') break;
          const before = await selectedTab.getAttribute('data-tab-id');
          await page.keyboard.press('ArrowRight');
          await expect(selectedTab).not.toHaveAttribute('data-tab-id', before);
        }
        await expect(iFinderTab).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('dialog', { name: /^Add documents to/ })).toBeVisible();

        // Tab → query → Enter.
        const query = dialog.getByRole('searchbox', { name: 'Search documents in iFinder' });
        await tabTo(page, query);
        await page.keyboard.type('rahmenvertrag');
        await page.keyboard.press('Enter');
        const results = dialog.locator('[role="listbox"][aria-multiselectable="true"]');
        await expect(results.getByRole('option').first()).toBeVisible();

        // ↓ enters the list at row 1 (in the project already); then Space on the next three rows.
        await page.keyboard.press('ArrowDown');
        const options = results.getByRole('option');
        await expect(options.first()).toBeFocused();
        for (let row = 1; row <= 3; row += 1) {
          await page.keyboard.press('ArrowDown');
          await expect(options.nth(row)).toBeFocused();
          await page.keyboard.press('Space');
          await expect(options.nth(row)).toHaveAttribute('aria-selected', 'true');
        }
        await page.keyboard.press('PageDown');
        const review = dialog.getByRole('button', { name: 'Review and add (3)' });
        await expect(review).toBeVisible();

        // Review → Add.
        await tabTo(page, review);
        await page.keyboard.press('Enter');
        await expect(dialog.getByRole('heading', { name: '3 documents selected' })).toBeFocused();
        const add = dialog.getByRole('button', { name: 'Add 3 documents' });
        await tabTo(page, add);
        await page.keyboard.press('Enter');

        // The dialog closes, focus is on "Documents", the rows say "New".
        await expect(page.getByRole('dialog')).toBeHidden();
        await expect(page.getByRole('heading', { name: 'Documents' })).toBeFocused();
        const banner = page.getByTestId('ifinder-added-banner');
        await expect(banner).toContainText('3 documents added from iFinder');
        expect(project.requests.addItems).toHaveLength(1);
        expect(project.requests.addItems[0].body.items.map(item => item.ref.documentId)).toEqual(
          PAGE1.items.slice(1, 4).map(hit => hit.documentId)
        );
        expect(new URL(project.requests.addItems[0].url).pathname).toBe(
          `${BASE_PATH}/api/projects/${project.projectId}/items`
        );
        await expect(page.getByText('New', { exact: true })).toHaveCount(3);

        // Undo removes exactly those three.
        const undo = banner.getByRole('button', { name: 'Undo' });
        await tabTo(page, undo);
        await page.keyboard.press('Enter');
        await expect(banner).toBeHidden();
        expect([...project.deleted].sort()).toEqual(['itm_e2e0001', 'itm_e2e0002', 'itm_e2e0003']);
        await expect(page.getByText('New', { exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Search iFinder' })).toBeVisible();

        if (phone) {
          // No horizontal scrolling anywhere on the page at 390 px.
          const scrolls = await page.evaluate(
            () => document.documentElement.scrollWidth > document.documentElement.clientWidth
          );
          expect(scrolls).toBe(false);
        }
      } finally {
        await project.dispose();
      }
    });
  }

  for (const { name, viewport, deviceScaleFactor } of [
    { name: '1366x768', viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 },
    // 125 % scaling of a 1366 × 768 screen: 1093 × 614 CSS pixels.
    { name: '1366x768 at 125%', viewport: { width: 1093, height: 614 }, deviceScaleFactor: 1.25 }
  ]) {
    test(`layout at ${name}: header collapses, three rows and the footer are visible`, async ({
      browser
    }) => {
      test.setTimeout(120_000);
      const context = await browser.newContext({ viewport, deviceScaleFactor });
      const page = await context.newPage();
      try {
        await signInAsAdmin(page);
        const project = await openProjectWithIFinder(page);
        try {
          const dialog = await project.openBrowser();
          await dialog
            .getByRole('searchbox', { name: 'Search documents in iFinder' })
            .fill('rahmenvertrag');
          await page.keyboard.press('Enter');
          const options = dialog
            .locator('[role="listbox"][aria-multiselectable="true"]')
            .getByRole('option');
          await expect(options.nth(3)).toBeVisible();
          await options.nth(1).click();
          await expect(dialog.getByTestId('add-item-header')).toHaveAttribute(
            'data-compact',
            'true'
          );
          for (let row = 0; row < 3; row += 1) {
            expect(
              await fullyInViewport(page, options.nth(row)),
              `row ${row + 1} is fully visible`
            ).toBe(true);
          }
          const review = dialog.getByRole('button', { name: 'Review and add (1)' });
          expect(await fullyInViewport(page, review), '"Review and add" is visible').toBe(true);
        } finally {
          await project.dispose();
        }
      } finally {
        await context.close();
      }
    });
  }

  test('layout at 390 px: a full-screen sheet without horizontal scrolling', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await project.openBrowser();
      const box = await dialog.boundingBox();
      expect(Math.round(box.x)).toBe(0);
      expect(Math.round(box.width)).toBe(390);
      expect(Math.round(box.height)).toBe(844);
      await dialog
        .getByRole('searchbox', { name: 'Search documents in iFinder' })
        .fill('rahmenvertrag');
      await page.keyboard.press('Enter');
      await expect(
        dialog.locator('[role="listbox"][aria-multiselectable="true"]').getByRole('option').first()
      ).toBeVisible();
      // Nothing in the browser scrolls sideways (the kind tabs above it may: a
      // scrolling tab list is the dialog's pattern for many kinds).
      const sideways = await dialog.getByRole('tabpanel').evaluate(node =>
        [node, ...node.querySelectorAll('*')]
          .filter(element => {
            const { overflowX } = getComputedStyle(element);
            return (
              ['auto', 'scroll'].includes(overflowX) &&
              element.clientWidth > 0 &&
              element.scrollWidth > element.clientWidth + 1
            );
          })
          .map(element => `${element.tagName.toLowerCase()}.${element.className}`)
      );
      expect(sideways, 'elements of the sheet that scroll sideways').toEqual([]);
      // The results header does not run under "Filters" and "Sort": it wraps
      // inside its own box, and that box does not meet the button.
      const header = dialog.getByRole('heading', { name: /^\d+ results? for/ });
      expect(
        await header.evaluate(node => node.scrollWidth <= node.clientWidth + 1),
        'the results header text overflows its box'
      ).toBe(true);
      const filters = dialog.getByRole('button', { name: /^Filters/ });
      const headerBox = await header.boundingBox();
      const filtersBox = await filters.boundingBox();
      const overlaps =
        headerBox.x < filtersBox.x + filtersBox.width &&
        filtersBox.x < headerBox.x + headerBox.width &&
        headerBox.y < filtersBox.y + filtersBox.height &&
        filtersBox.y < headerBox.y + headerBox.height;
      expect(overlaps, 'the results header overlaps "Filters"').toBe(false);
      // The filter sheet: Escape closes it (not the dialog), and focus is back on
      // "Filters", whose container was inert while the sheet was open.
      await filters.click();
      const sheet = page.getByTestId('ifinder-filter-sheet');
      await expect(sheet).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(dialog).toBeVisible();
      await expect(filters).toBeFocused();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth
        )
      ).toBe(false);
    } finally {
      await project.dispose();
    }
  });

  test('layout at 390 × 844: the search scrolls away with the cards, the footer stays pinned', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await project.openBrowser();
      await dialog
        .getByRole('searchbox', { name: 'Search documents in iFinder' })
        .fill('rahmenvertrag');
      await page.keyboard.press('Enter');
      const options = dialog
        .locator('[role="listbox"][aria-multiselectable="true"]')
        .getByRole('option');
      await expect(options.first()).toBeVisible();
      // A filter chip (through the sheet and "Show n results") and three selected.
      await dialog.getByRole('button', { name: /^Filters/ }).click();
      const sheet = page.getByTestId('ifinder-filter-sheet');
      await sheet.getByRole('checkbox', { name: /^PDF, / }).check();
      await sheet.getByRole('button', { name: /^Show \d+ results?/ }).click();
      await expect(sheet).toBeHidden();
      await expect(dialog.getByRole('button', { name: /^Remove filter/ })).toBeVisible();
      await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);
      for (const row of [1, 2, 3]) {
        await options.nth(row).click();
        await expect(options.nth(row)).toHaveAttribute('aria-selected', 'true');
      }
      const footer = dialog.getByTestId('ifinder-footer');
      await expect(footer.getByRole('button', { name: 'Review and add (3)' })).toBeVisible();

      const box = dialog.getByTestId('ifinder-select-scroll');
      /** The cards wholly inside the box, and where the box, the footer and the first card are. */
      const measure = () =>
        box.evaluate(element => {
          const outer = element.getBoundingClientRect();
          const footerBox = element
            .closest('[role="dialog"]')
            .querySelector('[data-testid="ifinder-footer"]')
            .getBoundingClientRect();
          const bottom = Math.min(outer.bottom, footerBox.top);
          const cards = [...element.querySelectorAll('[role="listbox"] [role="option"]')];
          const whole = card => {
            const r = card.getBoundingClientRect();
            return r.top >= outer.top - 0.5 && r.bottom <= bottom + 0.5;
          };
          const list = element.querySelector('[data-testid="ifinder-result-scroll"]');
          return {
            whole: cards.filter(whole).length,
            firstWhole: whole(cards[0]),
            boxScrolls:
              getComputedStyle(element).overflowY === 'auto' &&
              element.scrollHeight > element.clientHeight,
            listScrolls: ['auto', 'scroll'].includes(getComputedStyle(list).overflowY),
            footerBelowBox: footerBox.top >= outer.bottom - 0.5,
            footerAtBottom: Math.round(footerBox.bottom) === window.innerHeight
          };
        });
      // The initial position: ticking the rows scrolled them into view.
      await box.evaluate(element => {
        element.scrollTop = 0;
      });
      const start = await measure();
      expect(start.boxScrolls, 'the select step scrolls as one box').toBe(true);
      expect(start.listScrolls, 'the list has no scroll box of its own').toBe(false);
      expect(start.footerBelowBox && start.footerAtBottom, 'the footer is pinned').toBe(true);
      expect(start.firstWhole, 'the first card is whole below the header').toBe(true);

      // Scrolled past the search and the results header: three cards or more.
      await box.evaluate(element => {
        const listbox = element.querySelector('[role="listbox"]');
        element.scrollTop +=
          listbox.getBoundingClientRect().top - element.getBoundingClientRect().top;
      });
      const scrolled = await measure();
      expect(scrolled.whole, 'cards in view once the header is passed').toBeGreaterThanOrEqual(3);
      await expect(footer.getByRole('button', { name: 'Review and add (3)' })).toBeVisible();

      // PageDown moves by the cards that fit the box; the card it lands on is in view.
      await options.first().focus();
      await page.keyboard.press('PageDown');
      const focused = dialog.locator('[role="option"]:focus');
      await expect(focused).toHaveCount(1);
      const position = Number(await focused.getAttribute('aria-posinset'));
      expect(position, 'PageDown moves more than one card').toBeGreaterThan(2);
      const inView = await focused.evaluate(card => {
        const r = card.getBoundingClientRect();
        const footerTop = card
          .closest('[role="dialog"]')
          .querySelector('[data-testid="ifinder-footer"]')
          .getBoundingClientRect().top;
        return r.top >= 0 && r.bottom <= footerTop + 0.5;
      });
      expect(inView, 'the focused card is not under the footer').toBe(true);
    } finally {
      await project.dispose();
    }
  });

  test('a partial add: "2 of 3 added", the reason, and "Retry failed (1)" sends that one only', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const failed = PAGE1.items[2];
    const project = await openProjectWithIFinder(page, {
      failing: { [failed.documentId]: 'UPSTREAM_ERROR' }
    });
    try {
      const dialog = await project.openBrowser();
      await dialog
        .getByRole('searchbox', { name: 'Search documents in iFinder' })
        .fill('rahmenvertrag');
      await page.keyboard.press('Enter');
      const options = dialog
        .locator('[role="listbox"][aria-multiselectable="true"]')
        .getByRole('option');
      for (const row of [1, 2, 3]) await options.nth(row).click();
      await dialog.getByRole('button', { name: 'Review and add (3)' }).click();
      await dialog.getByRole('button', { name: 'Add 3 documents' }).click();
      await expect(
        dialog.getByRole('heading', { name: '2 of 3 added. 1 could not be added.' })
      ).toBeFocused();
      await expect(dialog.getByTestId('ifinder-add-outcome')).toContainText(failed.title);
      await expect(dialog.getByTestId('ifinder-add-outcome')).toContainText(
        'iFinder did not answer.'
      );
      await dialog.getByRole('button', { name: 'Retry failed (1)' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      expect(project.requests.addItems).toHaveLength(2);
      expect(project.requests.addItems[1].body.items.map(item => item.ref.documentId)).toEqual([
        failed.documentId
      ]);
      await expect(page.getByTestId('ifinder-added-banner')).toContainText(
        '3 documents added from iFinder'
      );
    } finally {
      await project.dispose();
    }
  });
  test('a document someone else added meanwhile: the banner counts only the new ones and Undo leaves it', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const theirs = PAGE1.items[2];
    const project = await openProjectWithIFinder(page, { addedMeanwhile: [theirs.documentId] });
    try {
      const dialog = await project.openBrowser();
      await dialog
        .getByRole('searchbox', { name: 'Search documents in iFinder' })
        .fill('rahmenvertrag');
      await page.keyboard.press('Enter');
      const options = dialog
        .locator('[role="listbox"][aria-multiselectable="true"]')
        .getByRole('option');
      for (const row of [1, 2, 3]) await options.nth(row).click();
      await dialog.getByRole('button', { name: 'Review and add (3)' }).click();
      await dialog.getByRole('button', { name: 'Add 3 documents' }).click();

      await expect(page.getByRole('dialog')).toBeHidden();
      const banner = page.getByTestId('ifinder-added-banner');
      await expect(banner).toContainText('2 documents added from iFinder');
      await expect(page.locator('[data-item-id^="itm_theirs"]')).toContainText(theirs.title);
      await expect(page.getByText('New', { exact: true })).toHaveCount(2);

      await banner.getByRole('button', { name: 'Undo' }).click();
      await expect(banner).toBeHidden();
      expect(project.deleted).toHaveLength(2);
      expect(project.deleted.some(id => id.startsWith('itm_theirs'))).toBe(false);
      await expect(page.locator('[data-item-id^="itm_theirs"]')).toContainText(theirs.title);
    } finally {
      await project.dispose();
    }
  });
});

/**
 * Keep a search and edit it (plan 5.2 S7): the single add of the saved search
 * and its PATCH are answered here and remembered, so the project page lists
 * the kept search and "Edit search" opens it again. The real server is not
 * asked to store an `ifinder-query` item: the e2e server has no iFinder to
 * check its profile against.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Awaited<ReturnType<typeof openProjectWithIFinder>>} project
 * @returns {Promise<{kept: Object[], patched: Object[]}>} The bodies of the add and the PATCHes.
 */
async function rememberSavedSearches(page, project) {
  const kept = [];
  const patched = [];
  const itemsPath = `${BASE_PATH}/api/projects/${project.projectId}/items`;
  await page.route(
    url => url.pathname === itemsPath,
    async route => {
      const request = route.request();
      let body = null;
      try {
        body = request.method() === 'POST' ? request.postDataJSON() : null;
      } catch {
        body = null;
      }
      if (body?.kind !== 'ifinder-query') return route.fallback();
      kept.push(body);
      const item = {
        id: 'itm_search1',
        kind: 'ifinder-query',
        name: body.name,
        ref: body.ref,
        storage: 'link',
        pinned: false,
        status: 'ready',
        error: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      project.added.push(item);
      return route.fulfill({ status: 201, json: item, headers: { Location: itemsPath } });
    }
  );
  await page.route(
    url => url.pathname === `${itemsPath}/itm_search1`,
    route => {
      const request = route.request();
      if (request.method() !== 'PATCH') return route.fallback();
      const changes = request.postDataJSON();
      patched.push(changes);
      const index = project.added.findIndex(item => item.id === 'itm_search1');
      project.added[index] = { ...project.added[index], ...changes };
      return route.fulfill({ status: 200, json: project.added[index] });
    }
  );
  return { kept, patched };
}

test.describe('iFinder browser: a saved search with filters (S7)', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsAdmin(page);
  });

  test(`keep a search with two filters, then edit it: unchanged sends nothing, a change updates the same item${BASE_PATH ? ` under ${BASE_PATH}` : ''}`, async ({
    page
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const project = await openProjectWithIFinder(page);
    try {
      const saved = await rememberSavedSearches(page, project);
      const dialog = await project.openBrowser();
      await dialog
        .getByRole('searchbox', { name: 'Search documents in iFinder' })
        .fill('rahmenvertrag');
      await page.keyboard.press('Enter');
      const filters = dialog.getByRole('region', { name: 'Filters' });
      for (const name of ['PDF, 64 documents', 'Fileshare Recht, 33 documents']) {
        const filtered = page.waitForResponse(response =>
          response.url().includes('/api/integrations/ifinder/documents/_search')
        );
        await filters.getByRole('checkbox', { name }).check();
        await filtered;
      }
      await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);

      // "Keep this search": the definition, the count now and the top 5 (E7).
      await dialog.getByRole('button', { name: 'Keep this search' }).click();
      await expect(
        dialog.getByRole('heading', { name: 'This search, kept up to date' })
      ).toBeFocused();
      const review = dialog.getByTestId('ifinder-search-review');
      await expect(review.getByText('Dateityp: PDF')).toBeVisible();
      await expect(review.getByText('Quelle: Fileshare Recht')).toBeVisible();
      await expect(review.getByText(/documents? match(es)? now\./)).toBeVisible();
      const sample = project.requests.search.at(-1).body;
      expect(sample).toMatchObject({ q: 'rahmenvertrag', limit: 5, facets: false });
      expect(sample.filters).toEqual([
        { facet: 'application.keyword', values: ['PDF'] },
        { facet: 'sourceName.keyword', values: ['Fileshare Recht'] }
      ]);
      const count = review.getByLabel('Documents the project uses each time');
      await expect(count).toHaveValue('20');
      await expect(review).toContainText('Counts as 20 items of the project.');
      await count.selectOption('50');
      await expect(review).toContainText('Counts as 50 items of the project.');
      await expect(review.getByLabel('Name in the project')).toHaveValue(
        'PDF · Fileshare Recht in Verträge (SharePoint)'
      );
      await review.getByRole('button', { name: 'Keep this search' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      expect(saved.kept).toHaveLength(1);
      expect(saved.kept[0]).toEqual({
        kind: 'ifinder-query',
        name: 'PDF · Fileshare Recht in Verträge (SharePoint)',
        ref: {
          query: 'rahmenvertrag',
          searchProfile: 'contracts',
          maxResults: 50,
          filters: [
            { facet: 'application.keyword', values: ['PDF'] },
            { facet: 'sourceName.keyword', values: ['Fileshare Recht'] }
          ],
          sort: 'relevance'
        }
      });

      // "Edit search": the browser opens with the search and runs it.
      const searchesBefore = project.requests.search.length;
      await page.getByRole('button', { name: 'Edit search' }).click();
      const editDialog = page.getByRole('dialog', { name: /^Edit search/ });
      await expect(
        editDialog.getByRole('searchbox', { name: 'Search documents in iFinder' })
      ).toHaveValue('rahmenvertrag');
      await expect(
        editDialog.getByRole('button', { name: 'Remove filter Dateityp: PDF' })
      ).toBeVisible();
      await expect.poll(() => project.requests.search.length).toBeGreaterThan(searchesBefore);
      expect(project.requests.search[searchesBefore].body).toMatchObject({
        profileId: 'contracts',
        q: 'rahmenvertrag',
        filters: saved.kept[0].ref.filters,
        sort: 'relevance'
      });
      // Browse only: the search is edited, no document is picked. The rows are
      // a single-select listbox without checkboxes; preview and keys stay.
      const editRows = editDialog.getByRole('listbox').getByRole('option');
      await expect(editRows.first()).toBeVisible();
      await expect(editDialog.getByRole('listbox')).not.toHaveAttribute('aria-multiselectable');
      await expect(editDialog.getByTestId('ifinder-result-checkbox')).toHaveCount(0);
      await expect(editDialog.getByRole('button', { name: 'Select all shown' })).toHaveCount(0);
      await expect(editDialog.getByRole('button', { name: /^Review and add/ })).toHaveCount(0);
      await expect(editDialog.getByText(/^\d+ selected$/)).toHaveCount(0);
      await expect(editDialog.getByText('The project takes no more documents')).toHaveCount(0);
      await expect(editDialog.getByTestId('ifinder-footer')).toBeVisible();
      await editRows.first().focus();
      await page.keyboard.press('ArrowDown');
      await expect(editRows.nth(1)).toBeFocused();
      await page.keyboard.press('Space');
      await expect(editRows.nth(1)).not.toHaveAttribute('aria-selected');
      await page.keyboard.press('Enter');
      await expect(editDialog.getByRole('button', { name: 'Show document' })).toBeVisible();
      await expect(editDialog.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0);
      await editDialog.getByRole('button', { name: 'Close preview' }).click();
      await expect(editRows.nth(1)).toBeFocused();
      // The edit's action is the footer's "Save search"; it opens the review.
      await expect(editDialog.getByRole('button', { name: 'Keep this search' })).toHaveCount(0);
      const editSave = editDialog
        .getByTestId('ifinder-footer')
        .getByRole('button', { name: 'Save search' });
      await expect(editSave).toBeEnabled();
      await editSave.click();
      await expect(editDialog.getByRole('heading', { name: 'Edit this search' })).toBeFocused();
      await editDialog.getByRole('button', { name: 'Save search' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      expect(saved.patched).toEqual([]);

      // Cancel closes the dialog and sends nothing.
      await page.getByRole('button', { name: 'Edit search' }).click();
      const cancelled = page.getByRole('dialog', { name: /^Edit search/ });
      await cancelled.getByTestId('ifinder-footer').getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      expect(saved.patched).toEqual([]);

      // A changed count updates the same item through its PATCH.
      await page.getByRole('button', { name: 'Edit search' }).click();
      const again = page.getByRole('dialog', { name: /^Edit search/ });
      await again
        .getByTestId('ifinder-footer')
        .getByRole('button', { name: 'Save search' })
        .click();
      await again.getByLabel('Documents the project uses each time').selectOption('30');
      await again.getByRole('button', { name: 'Save search' }).click();
      await expect(page.getByRole('dialog')).toBeHidden();
      expect(saved.patched).toEqual([{ ref: { ...saved.kept[0].ref, maxResults: 30 } }]);
      expect(saved.kept).toHaveLength(1);
    } finally {
      await project.dispose();
    }
  });
});

test.describe('iFinder browser: the folder facet (S8)', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsAdmin(page);
  });

  /**
   * The folder calls (E4 on the tree facet) the page made, as their `node`s.
   *
   * A tree opened while the browse search still settles asks a folder for the
   * search before as well, and aborts that call when the next search arrives
   * (#4257). Such a call, followed at once by the same folder for another search,
   * is left out; the same folder asked twice for one search still counts twice.
   */
  const folderNodes = project => {
    const bodies = project.requests.facetValues
      .filter(request => new URL(request.url).pathname.endsWith('/facets/navigationTree/_search'))
      .map(request => request.body);
    const searchOf = ({ node: _node, ...search }) => JSON.stringify(search);
    return bodies
      .filter((body, index) => {
        const next = bodies[index + 1];
        const superseded =
          next &&
          JSON.stringify(next.node) === JSON.stringify(body.node) &&
          searchOf(next) !== searchOf(body);
        return !superseded;
      })
      .map(body => body.node);
  };

  test(`browse a folder by keyboard: expand, choose, the chip shows and the results reload${BASE_PATH ? ` under ${BASE_PATH}` : ''}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await project.openBrowser();
      // No query: browse, newest first.
      await dialog.getByRole('searchbox', { name: 'Search documents in iFinder' }).focus();
      await page.keyboard.press('Enter');
      const results = dialog.locator('[role="listbox"][aria-multiselectable="true"]');
      await expect(results.getByRole('option').first()).toBeVisible();
      expect(project.requests.search.at(-1).body.q).toBe('');

      // The Folder group comes first; the profile keeps it closed until it is opened.
      const filters = dialog.getByRole('region', { name: 'Filters' });
      const folderGroup = filters.getByRole('button', { name: 'Ordner' });
      await folderGroup.click();
      const tree = filters.getByRole('tree', { name: 'Ordner' });
      await expect(tree).toBeVisible();
      await expect(tree).toHaveAccessibleDescription('Counts include subfolders');
      const sharePoint = tree.getByRole('treeitem', { name: 'SharePoint, 99 documents' });
      await expect(sharePoint).toHaveAttribute('tabindex', '0');
      expect(folderNodes(project)).toEqual([[]]);

      // → loads the children once, with counts, and focuses the first.
      await sharePoint.focus();
      await page.keyboard.press('ArrowRight');
      const contracts = tree.getByRole('treeitem', { name: 'Verträge, 37 documents' });
      await expect(contracts).toBeFocused();
      await expect(sharePoint).toHaveAttribute('aria-expanded', 'true');
      expect(folderNodes(project)).toEqual([[], ['SharePoint']]);
      await page.keyboard.press('ArrowLeft');
      await expect(sharePoint).toBeFocused();
      await page.keyboard.press('ArrowLeft');
      await expect(sharePoint).toHaveAttribute('aria-expanded', 'false');
      await page.keyboard.press('ArrowRight');
      await expect(contracts).toBeFocused();
      expect(folderNodes(project)).toEqual([[], ['SharePoint']]);

      // Enter: the folder becomes the filter, as a list of levels, and the results reload.
      const searched = page.waitForResponse(response =>
        response.url().includes('/api/integrations/ifinder/documents/_search')
      );
      await page.keyboard.press('Enter');
      await searched;
      expect(project.requests.search.at(-1).body).toMatchObject({
        q: '',
        filters: [{ facet: 'navigationTree', node: ['SharePoint', 'Verträge'] }]
      });
      expect(project.requests.search.at(-1).body.sort).toBeUndefined();
      await expect(contracts).toHaveAttribute('aria-selected', 'true');
      await expect(dialog.getByText('In: SharePoint › Verträge', { exact: true })).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: 'Remove filter Ordner: In: SharePoint › Verträge' })
      ).toBeVisible();
      await expect(
        dialog.getByRole('heading', { name: `${PAGE1.total} documents in Verträge` })
      ).toBeVisible();
      await expect(dialog.getByRole('combobox', { name: 'Sort' })).toHaveValue('-modificationDate');
      await expect(results.getByRole('option').first()).toBeVisible();
      // Choosing the folder asked the tree nothing.
      expect(folderNodes(project)).toEqual([[], ['SharePoint']]);
    } finally {
      await project.dispose();
    }
  });

  test('folders as the real server sends them (no hasChildren): → opens one, an empty one becomes a leaf', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    /** A tree fixture without `hasChildren`: iFinder does not say whether a folder has any. */
    const asSent = name => {
      const fixture = loadFixture(name);
      return {
        ...fixture,
        items: fixture.items.map(folder => {
          const sent = { ...folder };
          delete sent.hasChildren;
          return sent;
        })
      };
    };
    const project = await openProjectWithIFinder(page, {
      answers: {
        facetValues: (body, { params }) => {
          if (params.facetId !== 'navigationTree') return null;
          const node = body.node ?? [];
          if (node.length === 0) return { json: asSent('tree-root') };
          // Fileshare has no subfolders; the others answer the child fixture.
          if (node[0] === 'Fileshare') return { json: { ...asSent('tree-child'), items: [] } };
          return { json: asSent('tree-child') };
        }
      }
    });
    try {
      const dialog = await project.openBrowser();
      await dialog.getByRole('searchbox', { name: 'Search documents in iFinder' }).focus();
      await page.keyboard.press('Enter');
      await expect(
        dialog.locator('[role="listbox"][aria-multiselectable="true"]').getByRole('option').first()
      ).toBeVisible();
      const filters = dialog.getByRole('region', { name: 'Filters' });
      await filters.getByRole('button', { name: 'Ordner' }).click();
      const tree = filters.getByRole('tree', { name: 'Ordner' });
      const sharePoint = tree.getByRole('treeitem', { name: 'SharePoint, 99 documents' });
      const fileshare = tree.getByRole('treeitem', { name: 'Fileshare, 33 documents' });
      await expect(sharePoint).toHaveAttribute('aria-expanded', 'false');
      await expect(fileshare).toHaveAttribute('aria-expanded', 'false');

      await sharePoint.focus();
      await page.keyboard.press('ArrowRight');
      await expect(tree.getByRole('treeitem', { name: 'Verträge, 37 documents' })).toBeFocused();
      await expect(sharePoint).toHaveAttribute('aria-expanded', 'true');

      await fileshare.focus();
      await page.keyboard.press('ArrowRight');
      await expect(fileshare).not.toHaveAttribute('aria-expanded', /.*/);
      await expect(fileshare).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(fileshare).toBeFocused();
      expect(folderNodes(project)).toEqual([[], ['SharePoint'], ['Fileshare']]);
    } finally {
      await project.dispose();
    }
  });

  test('on a phone the tree sits in the filter sheet and keeps its folders when the sheet closes', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await project.openBrowser();
      await dialog
        .getByRole('searchbox', { name: 'Search documents in iFinder' })
        .fill('rahmenvertrag');
      await page.keyboard.press('Enter');
      await expect(
        dialog.locator('[role="listbox"][aria-multiselectable="true"]').getByRole('option').first()
      ).toBeVisible();
      const filtersButton = dialog.getByRole('button', { name: /^Filters/ });
      await filtersButton.click();
      const sheet = page.getByTestId('ifinder-filter-sheet');
      await sheet.getByRole('button', { name: 'Ordner' }).click();
      const sharePoint = sheet.getByRole('treeitem', { name: 'SharePoint, 99 documents' });
      await sharePoint.focus();
      await page.keyboard.press('ArrowRight');
      await expect(sheet.getByRole('treeitem', { name: 'Verträge, 37 documents' })).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await filtersButton.click();
      await expect(sharePoint).toHaveAttribute('aria-expanded', 'true');
      await expect(sheet.getByRole('treeitem', { name: 'Verträge, 37 documents' })).toBeVisible();
      expect(folderNodes(project)).toEqual([[], ['SharePoint']]);
    } finally {
      await project.dispose();
    }
  });
});

test.describe('iFinder browser: exclude a filter group (S13)', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsAdmin(page);
  });

  /** Wait for the next E3 call the page makes. */
  const nextSearch = page =>
    page.waitForResponse(response =>
      response.url().includes('/api/integrations/ifinder/documents/_search')
    );

  /** Search "rahmenvertrag" in a new project's browser and wait for the rows. */
  async function searchContracts(project) {
    const dialog = await project.openBrowser();
    await dialog
      .getByRole('searchbox', { name: 'Search documents in iFinder' })
      .fill('rahmenvertrag');
    await dialog.page().keyboard.press('Enter');
    await expect(
      dialog.locator('[role="listbox"][aria-multiselectable="true"]').getByRole('option').first()
    ).toBeVisible();
    return dialog;
  }

  /** The heading (h4) of the group `facet`, with or without its "(excluded)". */
  const groupHeadingOf = (scope, facet) =>
    scope.getByRole('heading', { level: 4, name: new RegExp(`^${facet}( \\(excluded\\))?$`) });

  /** The exclude toggle in the header row of the group `facet`. */
  const toggleOf = (scope, facet) =>
    groupHeadingOf(scope, facet)
      .locator('xpath=..')
      .getByRole('button', { name: /^Exclude (ticked values|chosen folder)$/ });

  test(`File type: the header toggle excludes by keyboard, the chip says "not PDF", "not" and a strike-through show it, and the mode outlives the last tick${BASE_PATH ? ` under ${BASE_PATH}` : ''}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await searchContracts(project);
      const filters = dialog.getByRole('region', { name: 'Filters' });
      // Every terms group has the toggle in its header row; the date group has none.
      for (const facet of ['Quelle', 'Dateityp', 'Autor']) {
        const toggle = toggleOf(filters, facet);
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await expect(toggle).toHaveAttribute('title', 'Exclude (is not)');
        await expect(toggle).toHaveAccessibleDescription(facet);
      }
      await expect(toggleOf(filters, 'Geändert')).toHaveCount(0);
      await expect(filters.getByRole('radio', { name: 'Exclude' })).toHaveCount(0);
      // A compact hit area, at least 24 × 24 (WCAG 2.5.8), in the heading's row.
      const toggle = toggleOf(filters, 'Dateityp');
      const box = await toggle.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.width).toBeLessThanOrEqual(32);
      expect(box.height).toBeGreaterThanOrEqual(24);
      const headingBox = await groupHeadingOf(filters, 'Dateityp').boundingBox();
      expect(
        Math.abs(box.y + box.height / 2 - (headingBox.y + headingBox.height / 2))
      ).toBeLessThan(4);

      let searched = nextSearch(page);
      await filters.getByRole('checkbox', { name: 'PDF, 64 documents' }).check();
      await searched;

      // The toggle is the tab stop after the group's heading; Enter presses it.
      await filters.getByRole('button', { name: 'Dateityp', exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(toggle).toBeFocused();
      const before = project.requests.search.length;
      searched = nextSearch(page);
      await page.keyboard.press('Enter');
      await searched;
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).toBeFocused();
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'application.keyword', values: ['PDF'], exclude: true }
      ]);
      await expect(
        dialog.getByRole('button', { name: 'Remove filter Dateityp: not PDF' })
      ).toBeVisible();
      // Not by colour alone: the heading shows "not", the ticked value is struck through.
      await expect(filters.getByRole('button', { name: 'Dateityp (excluded)' })).toBeVisible();
      await expect(filters.getByTestId('ifinder-excluded-badge')).toHaveText('not(excluded)');
      const pdf = filters.getByRole('checkbox', { name: 'not PDF, 64 documents' });
      await expect(pdf).toBeChecked();
      await expect(pdf.locator('xpath=..').locator('[data-excluded]')).toHaveCSS(
        'text-decoration-line',
        'line-through'
      );
      await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);
      expect(project.requests.search.length).toBe(before + 1);

      // Unticking the last value removes the filter; the group stays excluding.
      searched = nextSearch(page);
      await pdf.uncheck();
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([]);
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      searched = nextSearch(page);
      await filters.getByRole('checkbox', { name: 'Word, 31 documents' }).check();
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'application.keyword', values: ['Word'], exclude: true }
      ]);

      // A group with nothing ticked: Space sets the mode, nothing is searched.
      const source = toggleOf(filters, 'Quelle');
      await source.focus();
      const quiet = project.requests.search.length;
      await page.keyboard.press('Space');
      await expect(source).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(600);
      expect(project.requests.search.length).toBe(quiet);
      searched = nextSearch(page);
      await filters.getByRole('checkbox', { name: /^Fileshare Recht/ }).check();
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'application.keyword', values: ['Word'], exclude: true },
        { facet: 'sourceName.keyword', values: ['Fileshare Recht'], exclude: true }
      ]);
    } finally {
      await project.dispose();
    }
  });

  test('the Folder group excludes the chosen folder from its header', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await searchContracts(project);
      const filters = dialog.getByRole('region', { name: 'Filters' });
      await filters.getByRole('button', { name: 'Ordner', exact: true }).click();
      const tree = filters.getByRole('tree', { name: 'Ordner' });
      await tree.getByRole('treeitem', { name: 'SharePoint, 99 documents' }).focus();
      await page.keyboard.press('ArrowRight');
      await expect(tree.getByRole('treeitem', { name: 'Verträge, 37 documents' })).toBeFocused();
      let searched = nextSearch(page);
      await page.keyboard.press('Enter');
      await searched;

      const toggle = toggleOf(filters, 'Ordner');
      await expect(toggle).toHaveAccessibleName('Exclude chosen folder');
      searched = nextSearch(page);
      await toggle.click();
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'navigationTree', node: ['SharePoint', 'Verträge'], exclude: true }
      ]);
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(
        dialog.getByText('Not in: SharePoint › Verträge', { exact: true })
      ).toBeVisible();
      const chosen = tree.getByRole('treeitem', { name: 'not Verträge, 37 documents' });
      await expect(chosen).toHaveAttribute('aria-selected', 'true');
      await expect(chosen.locator('[data-excluded]')).toHaveCSS(
        'text-decoration-line',
        'line-through'
      );
      await expect(filters.getByRole('button', { name: 'Ordner (excluded)' })).toBeVisible();
    } finally {
      await project.dispose();
    }
  });

  test('on a phone the header toggle is in the filter sheet', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await searchContracts(project);
      await dialog.getByRole('button', { name: /^Filters/ }).click();
      const sheet = page.getByTestId('ifinder-filter-sheet');
      let searched = nextSearch(page);
      await sheet.getByRole('checkbox', { name: 'PDF, 64 documents' }).check();
      await searched;
      const toggle = toggleOf(sheet, 'Dateityp');
      searched = nextSearch(page);
      await toggle.click();
      await searched;
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'application.keyword', values: ['PDF'], exclude: true }
      ]);
      // The header row fits the sheet: no horizontal scrolling.
      const overflow = await sheet.evaluate(node => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const box = await toggle.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(24);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(
        dialog.getByRole('button', { name: 'Remove filter Dateityp: not PDF' })
      ).toBeVisible();
    } finally {
      await project.dispose();
    }
  });
});

test.describe('iFinder browser: add a filter on any field (S14)', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsAdmin(page);
  });

  /** Wait for the next E3 call the page makes. */
  const nextSearch = page =>
    page.waitForResponse(response =>
      response.url().includes('/api/integrations/ifinder/documents/_search')
    );

  /** Search "rahmenvertrag" in a new project's browser and wait for the rows. */
  async function searchContracts(project) {
    const dialog = await project.openBrowser();
    await dialog
      .getByRole('searchbox', { name: 'Search documents in iFinder' })
      .fill('rahmenvertrag');
    await dialog.page().keyboard.press('Enter');
    await expect(
      dialog.locator('[role="listbox"][aria-multiselectable="true"]').getByRole('option').first()
    ).toBeVisible();
    return dialog;
  }

  test(`add "Dokumentart" by keyboard, tick a value, exclude it, remove the group${BASE_PATH ? ` under ${BASE_PATH}` : ''}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await searchContracts(project);
      const filters = dialog.getByRole('region', { name: 'Filters' });
      expect(project.requests.fields).toHaveLength(1);
      expect(project.requests.fields[0].url).toContain('/profiles/contracts/fields');

      // Escape closes only the popup; focus returns to the button.
      const addFilter = filters.getByRole('button', { name: 'Add filter' });
      await addFilter.click();
      const field = filters.getByRole('combobox', { name: 'Find a field' });
      await expect(field).toBeFocused();
      await expect(filters.getByRole('option')).toHaveCount(4);
      // The popup fits the filter column: nothing scrolls sideways, so the
      // group headings and the button itself stay whole.
      const popup = page.getByTestId('ifinder-add-filter-popup');
      const scrolled = await popup.evaluate(node => {
        const sideways = [];
        for (let up = node.parentElement; up; up = up.parentElement) {
          if (up.scrollLeft !== 0) sideways.push(up.tagName);
          if (up.matches('[role="dialog"], dialog')) break;
        }
        return sideways;
      });
      expect(scrolled).toEqual([]);
      const [inner, outer] = [await popup.boundingBox(), await filters.boundingBox()];
      expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
      expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
      await page.keyboard.press('Escape');
      await expect(field).toHaveCount(0);
      await expect(addFilter).toBeFocused();
      await expect(dialog).toBeVisible();

      // Enter opens it again; typing narrows; Enter adds the active field.
      await page.keyboard.press('Enter');
      await expect(field).toBeFocused();
      await page.keyboard.type('dok');
      await expect(filters.getByRole('option')).toHaveCount(1);
      const before = project.requests.search.length;
      await page.keyboard.press('Enter');
      const heading = filters.getByRole('button', { name: 'Dokumentart', exact: true });
      await expect(heading).toBeFocused();
      await expect(heading).toHaveAttribute('aria-expanded', 'true');
      // Adding the group searches nothing; its values come from E4.
      expect(project.requests.search.length).toBe(before);
      await expect
        .poll(() => project.requests.facetValues.map(entry => entry.url))
        .toContainEqual(expect.stringContaining('/facets/cust.documentType.keyword/_search'));

      let searched = nextSearch(page);
      await filters.getByRole('checkbox', { name: 'Vertrag, 98 documents' }).check();
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'cust.documentType.keyword', values: ['Vertrag'] }
      ]);
      await expect(
        dialog.getByRole('button', { name: 'Remove filter Dokumentart: Vertrag' })
      ).toBeVisible();

      // S13's header toggle works on an added group too; the remove button follows it.
      const row = filters
        .getByRole('heading', { level: 4, name: /^Dokumentart( \(excluded\))?$/ })
        .locator('xpath=..');
      const exclude = row.getByRole('button', { name: 'Exclude ticked values' });
      const remove = row.getByRole('button', { name: 'Remove filter Dokumentart' });
      expect(
        await row.evaluate(node =>
          Array.from(node.children, child => child.getAttribute('aria-label') ?? child.tagName)
        )
      ).toEqual(['H4', 'Exclude ticked values', 'Remove filter Dokumentart']);
      searched = nextSearch(page);
      await exclude.focus();
      await page.keyboard.press('Enter');
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([
        { facet: 'cust.documentType.keyword', values: ['Vertrag'], exclude: true }
      ]);

      // The group's remove button takes the group and its filter away.
      searched = nextSearch(page);
      await remove.click();
      await searched;
      expect(project.requests.search.at(-1).body.filters).toEqual([]);
      await expect(heading).toHaveCount(0);
      await expect(addFilter).toBeFocused();
    } finally {
      await project.dispose();
    }
  });

  test('on a phone "+ Add filter" is in the filter sheet and its popup fits', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const project = await openProjectWithIFinder(page);
    try {
      const dialog = await searchContracts(project);
      await dialog.getByRole('button', { name: /^Filters/ }).click();
      const sheet = page.getByTestId('ifinder-filter-sheet');
      await sheet.getByRole('button', { name: 'Add filter' }).click();
      await expect(sheet.getByRole('combobox', { name: 'Find a field' })).toBeFocused();
      const overflow = await sheet.evaluate(node => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await sheet.getByRole('option', { name: /Erstellt/ }).click();
      await expect(sheet.getByRole('button', { name: 'Erstellt', exact: true })).toBeFocused();
      const searched = nextSearch(page);
      await sheet.getByText('Last 30 days', { exact: true }).last().click();
      await searched;
      const filter = project.requests.search.at(-1).body.filters[0];
      expect(filter.facet).toBe('creationDate');
      expect(filter.range.from).toEqual(expect.any(String));
      // Escape closes the sheet (no popup is open); the chip names the added field.
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(dialog.getByRole('button', { name: /^Remove filter Erstellt/ })).toBeVisible();
    } finally {
      await project.dispose();
    }
  });
});
