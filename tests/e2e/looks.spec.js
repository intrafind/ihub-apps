// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * End-to-end: the two looks (#4220, #4221) as the browser computes them.
 *
 * The server runs with the internal switch on (IHUB_FEATURES__INTRAFIND_LOOK=true,
 * tests/config/e2e-server.mjs). Signed in as the default local admin, each test
 * sets `theme.look` through the admin UI-config API and checks, on /apps:
 * `<html data-look>`, the resolved colour of a `bg-primary` probe, the body font,
 * the keyboard focus outline and that the look adds no colour-contrast failure.
 * The stored UI configuration is restored afterwards.
 *
 * Pixels are not compared: the repository keeps no screenshot baselines, and
 * computed styles say the same without depending on font rendering.
 *
 * Run with `npm run test:e2e:looks` (tests/config/playwright.looks.config.js).
 */

const ADMIN = { username: 'admin', password: 'password123' };

/** The expected values per variant (shared/looks.js, client/src/styles). */
const VARIANTS = [
  {
    name: 'Classic light',
    look: 'classic',
    primary: 'rgb(79, 70, 229)',
    font: /Inter/
  },
  {
    name: 'IntraFind light',
    look: 'intrafind',
    primary: 'rgb(46, 132, 61)',
    focus: 'rgb(27, 114, 152)',
    focusWidth: '2px',
    font: /^Lato/
  },
  {
    name: 'IntraFind dark',
    look: 'intrafind',
    dark: true,
    primary: 'rgb(46, 132, 61)',
    focus: 'rgb(90, 185, 226)',
    focusWidth: '2px',
    font: /^Lato/
  },
  {
    name: 'IntraFind enhanced contrast',
    look: 'intrafind',
    contrast: true,
    // color-mix(in oklab, #2e843d 78%, black)
    primary: /^(rgb\(30, 93, 41\)|oklab|color\()/,
    focus: 'rgb(15, 85, 115)',
    focusWidth: '3px',
    font: /^Lato/
  }
];

/** colour-contrast nodes axe finds on the current page. */
async function contrastFailures(page) {
  const results = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  return results.violations.reduce((sum, violation) => sum + violation.nodes.length, 0);
}

test.describe('Looks', () => {
  test.describe.configure({ mode: 'serial' });
  let original;
  let classicContrastFailures = null;

  test.beforeAll(async ({ request }) => {
    const login = await request.post('/api/auth/local/login', { data: ADMIN });
    expect(login.ok(), 'sign in as the default admin').toBeTruthy();
    const current = await request.get('/api/admin/ui/config');
    expect(current.ok()).toBeTruthy();
    original = await current.json();
  });

  test.afterAll(async ({ request }) => {
    if (!original) return;
    await request.post('/api/auth/local/login', { data: ADMIN });
    const restore = await request.post('/api/admin/ui/config', { data: { config: original } });
    expect(restore.ok(), 'restore the UI configuration').toBeTruthy();
  });

  for (const variant of VARIANTS) {
    test(variant.name, async ({ page }) => {
      await page.addInitScript(({ dark, contrast }) => {
        window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
        window.localStorage.setItem('ih-dark-mode', dark ? 'dark' : 'light');
        window.localStorage.setItem('ih-contrast', contrast ? 'more' : 'standard');
      }, variant);
      const login = await page.request.post('/api/auth/local/login', { data: ADMIN });
      expect(login.ok()).toBeTruthy();
      const save = await page.request.post('/api/admin/ui/config', {
        data: { config: { ...original, theme: { ...original.theme, look: variant.look } } }
      });
      expect(save.ok(), `save theme.look ${variant.look}`).toBeTruthy();
      const ui = await (await page.request.get('/api/configs/ui')).json();
      expect(ui.look).toBe(variant.look);

      await page.goto('/apps');
      const html = page.locator('html');
      await expect(html).toHaveAttribute('data-look', variant.look);
      if (variant.contrast) await expect(html).toHaveAttribute('data-contrast', 'more');

      // The resolved colour of a primary fill.
      const primary = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.className = 'bg-primary';
        document.body.appendChild(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      });
      if (variant.primary instanceof RegExp) expect(primary).toMatch(variant.primary);
      else expect(primary).toBe(variant.primary);

      // The body font, and for IntraFind a Lato face that really loads.
      const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
      expect(font).toMatch(variant.font);
      if (variant.look === 'intrafind') {
        const loaded = await page.evaluate(
          async () => (await document.fonts.load('500 14px Lato')).length
        );
        expect(loaded, 'Lato Medium loads from /fonts/Lato').toBeGreaterThan(0);
      }

      // The keyboard focus ring: an outline in the focus colour.
      if (variant.focus) {
        await page.locator('main a, main button').first().waitFor();
        await page.keyboard.press('Tab');
        const outline = await page.evaluate(() => {
          const el = document.activeElement;
          const style = getComputedStyle(el);
          return {
            style: style.outlineStyle,
            color: style.outlineColor,
            width: style.outlineWidth
          };
        });
        expect(outline).toEqual({
          style: 'solid',
          color: variant.focus,
          width: variant.focusWidth
        });
      }

      // No more colour-contrast failures than Classic light on the same page.
      const failures = await contrastFailures(page);
      if (variant.look === 'classic' && !variant.dark) classicContrastFailures = failures;
      else if (classicContrastFailures !== null) {
        expect(failures).toBeLessThanOrEqual(classicContrastFailures);
      }
    });
  }

  test('switching back to Classic restores the Classic tokens', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
      window.localStorage.setItem('ih-look', 'intrafind');
    });
    await page.request.post('/api/auth/local/login', { data: ADMIN });
    await page.request.post('/api/admin/ui/config', {
      data: { config: { ...original, theme: { ...original.theme, look: 'classic' } } }
    });
    await page.goto('/apps');
    // The cached look paints first; the server's answer replaces it.
    await expect(page.locator('html')).toHaveAttribute('data-look', 'classic');
    expect(await page.evaluate(() => window.localStorage.getItem('ih-look'))).toBe('classic');
  });
});
