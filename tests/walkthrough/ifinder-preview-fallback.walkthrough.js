// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';
import { mockIFinderBrowser } from '../e2e/helpers/ifinderBrowserRoutes.js';

/**
 * A document from iFinder whose PDF preview cannot be made: the preview shows
 * the extracted text and says why; without a text, it gives the reason and the
 * actions that work.
 *
 * iFinder is never called: its browser is answered from the shared fixtures
 * and the document's content here. The project is a real user project; the
 * cleanup deletes it and switches the features back off.
 */

/** The document's text; the second paragraph is the passage the fixture's first hit found. */
const TEXT = [
  'Rahmenvertrag Hosting 2025',
  'Der Rahmenvertrag regelt den Betrieb der Hosting-Plattform ab 01.01.2025.',
  'Beide Seiten können den Vertrag mit einer Frist von sechs Monaten zum Quartalsende kündigen.',
  'Die Verfügbarkeit beträgt 99,9 Prozent im Monatsmittel.'
].join('\n\n');

const created = new Set();
let switchedOn = [];

defineWalkthrough({
  name: 'ifinder-preview-fallback',
  title: 'Read an iFinder document that has no preview',
  looks: ['phone', 'dark', 'de'],
  cleanup: async ({ request }) => {
    for (const id of created) {
      const removed = await request.delete(`/api/projects/${id}`);
      if (removed.status() === 401) return;
    }
    created.clear();
    if (switchedOn.length) {
      await request.put('/api/admin/features', {
        data: Object.fromEntries(switchedOn.map(id => [id, false]))
      });
    }
    switchedOn = [];
  },
  journey: async ({ page, d, t, look }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('setup_skipped', '1'));
    const { items } = await (await page.request.get('/api/admin/features')).json();
    const off = ['projects', 'userProjects'].filter(
      id => items.find(feature => feature.id === id)?.enabled === false
    );
    if (off.length) {
      const saved = await page.request.put('/api/admin/features', {
        data: Object.fromEntries(off.map(id => [id, true]))
      });
      expect(saved.ok(), 'switch on projects').toBe(true);
      switchedOn = off;
    }
    const project = await page.request.post('/api/projects', {
      data: { name: look.language === 'de' ? 'Mietverträge' : 'Leases' }
    });
    expect(project.status(), await project.text()).toBe(201);
    const { id } = await project.json();
    created.add(id);

    await mockIFinderBrowser(page);
    const answer = { text: TEXT, pdfStatus: 500 };
    await page.route('**/api/integrations/ifinder/files/*/content*', route => {
      const format = new URL(route.request().url()).searchParams.get('format');
      if (format === 'text') return route.fulfill({ contentType: 'text/plain', body: answer.text });
      return route.fulfill({
        status: answer.pdfStatus,
        contentType: 'application/problem+json',
        body: JSON.stringify({ status: answer.pdfStatus, detail: 'Integration content failed' })
      });
    });

    // Find a document in iFinder and open its details.
    await page.goto(`/projects/${id}`);
    await page.getByRole('button', { name: t('projects.items.searchIFinder') }).click();
    const browser = page.getByRole('dialog').last();
    const query = browser.getByRole('searchbox').first();
    await expect(query).toBeVisible({ timeout: 20_000 });
    await query.fill('Rahmenvertrag');
    await query.press('Enter');
    const hit = browser.locator('[role="option"]').first();
    await expect(hit).toBeVisible();
    await hit.getByTitle(t('ifinderBrowser.results.preview')).click();
    const showDocument = browser.getByRole('button', {
      name: t('ifinderBrowser.preview.showDocument')
    });
    await expect(showDocument).toBeVisible();

    // 1 · No PDF, but a text: the text is shown.
    await d.step(1, 'Open a document without a PDF preview');
    await d.click(showDocument);
    const instead = page.getByTestId('preview-text-instead');
    await expect(instead).toContainText(t('documentPreview.unavailable.showingText'));
    await expect(page.getByTestId('text-passage-viewer')).toContainText('Hosting-Plattform');
    await expect(page.locator('[data-testid="text-passage-viewer"] mark')).toHaveCount(1);
    await d.pause();
    await d.shot({
      slug: '01-text-instead',
      title: 'The text instead of the preview',
      description:
        'iFinder could not create the PDF. The preview says so, shows the extracted text with the passage highlighted and offers to try again.'
    });

    // 2 · Neither: the reason and the actions that work.
    await d.step(2, 'A document with no text either');
    answer.text = '';
    answer.pdfStatus = 413;
    await d.click(instead.getByRole('button', { name: t('documentPreview.unavailable.retry') }));
    const card = page.getByTestId('preview-unavailable');
    await expect(card).toContainText(t('documentPreview.unavailable.tooLarge'));
    await d.pause();
    await d.shot({
      slug: '02-reason-and-actions',
      title: 'Why there is no preview',
      description:
        'The document is too large for a preview and has no text. The card gives the reason and offers only what works; "Try again" is not among it.'
    });
  }
});
