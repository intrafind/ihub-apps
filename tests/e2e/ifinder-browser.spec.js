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
 * - A partial add: "2 of 3 added. 1 could not be added." with the reason and
 *   "Retry failed (1)", which sends that one document only.
 * - A document another member added meanwhile (`alreadyMember`): the banner
 *   counts only the new ones, and Undo leaves the other one in the project.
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
        for (let step = 0; step < 10; step += 1) {
          if ((await iFinderTab.getAttribute('aria-selected')) === 'true') break;
          await page.keyboard.press('ArrowRight');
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
