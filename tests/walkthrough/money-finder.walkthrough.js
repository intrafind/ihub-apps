// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { mockIFinderBrowser } from '../e2e/helpers/ifinderBrowserRoutes.js';

/**
 * The money finder ships as a workflow: the Workflows page lists it, and its
 * start dialog takes two iFinder searches, the payment export and the name of
 * the company.
 *
 * The journey stops before the run: its steps need iFinder and a model that
 * reads contracts and invoices, which the stand-ins of the walkthroughs do not
 * provide. `server/tests/moneyFinder/workflow.test.js` runs it to its report.
 */

const NAME = {
  en: 'Find overpaid supplier invoices',
  de: 'Überzahlte Lieferantenrechnungen finden'
};

const PAYMENTS = [
  'Zahldatum;Lieferant;Verwendungszweck;Betrag',
  '05.02.2025;Beispiel Reinigung GmbH;RE-2025-0107;4.760,00',
  '19.02.2025;Beispiel Reinigung GmbH;RE-2025-0107;4.760,00'
].join('\n');

defineWalkthrough({
  name: 'money-finder',
  title: 'Look for overpaid supplier invoices',
  looks: ['de'],
  cleanup: async ({ request }) => {
    await request.put('/api/admin/features', { data: { workflows: false } });
  },
  journey: async ({ page, d, t, look }) => {
    const de = look.language === 'de';
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    expect(
      (await page.request.put('/api/admin/features', { data: { workflows: true } })).ok(),
      'switch on workflows'
    ).toBe(true);
    await mockIFinderBrowser(page);
    await page.route('**/api/integrations/ifinder/files', route =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { integration: 'ifinder', kind: 'document-provider' } })
        : route.fallback()
    );

    // 1 · The Workflows page lists the money finder.
    await page.goto('/workflows');
    const cardName = de ? NAME.de : NAME.en;
    const card = page
      .getByTestId('workflows-group-provided')
      .getByTestId('workflow-card')
      .filter({ has: page.getByRole('button', { name: cardName, exact: true }) });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.scrollIntoViewIfNeeded();
    await d.step(1, 'Find the money finder on the Workflows page');
    await d.point(card);
    await d.pause();
    await d.shot({
      slug: '01-workflow-card',
      title: 'The money finder',
      description: 'Workflows lists the money finder and says what it needs to start.'
    });

    // 2 · The start dialog: two searches, the payments and the company.
    await d.step(2, 'Say which contracts and invoices to read');
    await d.click(card.getByRole('button', { name: cardName, exact: true }));
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    const searches = [
      {
        label: de ? 'Suche nach Verträgen' : 'Search for contracts',
        words: de ? 'Vertrag' : 'contract',
        name: de ? 'Verträge Beispiel Reinigung' : 'Contracts of Example Cleaning'
      },
      {
        label: de
          ? 'Suche nach Rechnungen und Gutschriften'
          : 'Search for invoices and credit notes',
        words: de ? 'Rechnung' : 'invoice',
        name: de ? 'Rechnungen Beispiel Reinigung' : 'Invoices of Example Cleaning'
      }
    ];
    for (const { label, words, name } of searches) {
      await d.click(dialog.getByRole('button', { name: label }));
      const browser = page.getByRole('dialog').last();
      const query = browser.getByRole('searchbox').first();
      await expect(query).toBeVisible({ timeout: 20_000 });
      await d.type(query, words);
      await query.press('Enter');
      await d.click(
        browser.getByRole('button', { name: t('ifinderBrowser.workflow.results.keepSearch') })
      );
      // iHub never puts the words into the name, so two searches look the same without one.
      await d.type(browser.getByRole('textbox').first(), name);
      await d.click(
        browser.getByRole('button', {
          name: t('ifinderBrowser.workflow.review.submitSearch'),
          exact: true
        })
      );
      await expect(page.getByRole('dialog')).toHaveCount(1);
    }

    await d.step(3, 'Add the payment export and the company');
    await dialog
      .locator('input[type="file"]')
      .first()
      .setInputFiles({
        name: 'zahlungen-2025.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(PAYMENTS)
      });
    await expect(dialog).toContainText('zahlungen-2025.csv');
    await d.type(dialog.getByRole('textbox').last(), 'Muster AG');
    await d.pause();
    await d.shot({
      slug: '02-start-dialog',
      title: 'Searches, payments and company',
      description:
        'The two searches say what is read from iFinder. The payment export is a CSV file. Index values are optional.'
    });
  }
});
