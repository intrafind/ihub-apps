// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test, expect } from '@playwright/test';
import { DEMO_ADMIN } from '../config/demo-credentials.mjs';

/**
 * End-to-end: a customer primary colour set under Admin → UI Customization →
 * Theme & styles reaches the screen (#4216, #4217).
 *
 * Signs in as the default local admin (`admin`, password from tests/config/demo-credentials.mjs), sets
 * `theme.primaryColor` to IntraFind red through the admin UI-config API, and
 * checks that the primary fill, primary text, the selected-item tint and the
 * focus ring follow it in light and dark mode: the customer's `--ih-primary`
 * from /api/theme.css wins over the token default. The stored configuration
 * is restored afterwards.
 *
 * The UI configuration is platform-wide state: never run this side by side
 * with another test that saves it.
 */

const ADMIN = DEMO_ADMIN;
const CUSTOMER_RED = '#e30613';
const CUSTOMER_RED_RGB = 'rgb(227, 6, 19)';
const CLASSIC_INDIGO = '#4f46e5';
const INTRAFIND_GREEN = '#2e843d';
/** The IntraFind look's focus colours, light and dark (styles/looks/intrafind.css). */
const INTRAFIND_FOCUS = '#1b7298';
const INTRAFIND_FOCUS_DARK = '#5ab9e2';

/** Parses `rgb(…)` into 0–255 channels. */
function channels(color) {
  const rgb = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color);
  return rgb ? rgb.slice(1, 4).map(Number) : null;
}

/** Whether a colour reads as red (the customer's), not indigo or gray. */
const isReddish = color => {
  const [r, g, b] = channels(color) ?? [0, 0, 0];
  return r > g + 20 && r > b + 20;
};

/**
 * Renders probe elements with the classes shared components use and returns
 * their computed colours.
 */
async function probeColors(page) {
  return page.evaluate(() => {
    const make = className => {
      const el = document.createElement('span');
      el.className = className;
      el.textContent = 'probe';
      document.body.appendChild(el);
      return el;
    };
    const fill = make('bg-primary');
    const text = make('text-primary-fg');
    const selected = make('bg-primary-subtle');
    const style = {
      fill: getComputedStyle(fill).backgroundColor,
      text: getComputedStyle(text).color,
      selected: getComputedStyle(selected).backgroundColor,
      primary: getComputedStyle(document.documentElement).getPropertyValue('--if-primary').trim(),
      focus: getComputedStyle(document.documentElement).getPropertyValue('--if-focus').trim()
    };
    // The focus ring colour as painted: an outline in the focus token.
    const focus = make('');
    focus.style.outline = '2px solid var(--if-focus)';
    style.focusPainted = getComputedStyle(focus).outlineColor;
    [fill, text, selected, focus].forEach(el => el.remove());
    // Computed colours can be `oklab(…)` (from color-mix); paint each on a
    // canvas to read it back as sRGB.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const toRgb = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    };
    for (const key of ['fill', 'text', 'selected', 'focusPainted']) style[key] = toRgb(style[key]);
    return style;
  });
}

/** A CSS colour (such as a `color-mix(…)`) as the page paints it, in `rgb(…)`. */
async function paintedColor(page, color) {
  return page.evaluate(value => {
    const el = document.createElement('span');
    el.style.color = value;
    document.body.appendChild(el);
    const computed = getComputedStyle(el).color;
    el.remove();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = computed;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  }, color);
}

test.describe('Customer theme colours', () => {
  test.describe.configure({ mode: 'serial' });
  let original;

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
    });
    const login = await page.request.post('/api/auth/local/login', { data: ADMIN });
    expect(login.ok(), 'sign in as the default admin').toBeTruthy();
  });

  test.afterEach(async ({ page }) => {
    if (!original) return;
    const restore = await page.request.post('/api/admin/ui/config', {
      data: { config: original }
    });
    expect(restore.ok(), 'restore the UI configuration').toBeTruthy();
    original = undefined;
  });

  test("the stock theme emits no customer variable and keeps the look's primary", async ({
    page
  }) => {
    const res = await page.request.get('/api/theme.css');
    expect(res.ok()).toBeTruthy();
    expect(await res.text()).not.toMatch(/--ih-/);

    // The stock primary is the one of the look the server resolved (shared/looks.js).
    const { look } = await (await page.request.get('/api/configs/ui')).json();
    await page.goto('/apps');
    await expect(page.locator('html')).toHaveAttribute('data-look', look);
    const colors = await probeColors(page);
    if (look === 'intrafind') {
      expect(colors.primary).toBe(INTRAFIND_GREEN);
      expect(colors.fill).toBe('rgb(46, 132, 61)');
    } else {
      expect(colors.primary).toBe(CLASSIC_INDIGO);
      expect(colors.fill).toBe('rgb(79, 70, 229)');
    }
  });

  test('a custom primary colour paints fills, text, selection and focus in light and dark', async ({
    page
  }) => {
    const current = await page.request.get('/api/admin/ui/config');
    expect(current.ok()).toBeTruthy();
    original = await current.json();

    const save = await page.request.post('/api/admin/ui/config', {
      data: { config: { ...original, theme: { ...original.theme, primaryColor: CUSTOMER_RED } } }
    });
    expect(save.ok(), 'save the custom primary colour').toBeTruthy();

    const themeCss = await page.request.get('/api/theme.css');
    expect(await themeCss.text()).toContain(`--ih-primary: ${CUSTOMER_RED};`);

    await page.goto('/apps');

    // The theme stylesheet comes after the app CSS that defines the tokens.
    await expect(page.locator('head > link#ih-theme-css')).toHaveCount(1);
    // index.html loads it early (before the app CSS); once the UI config is
    // in, the app moves it behind its own CSS.
    const headOrder = () =>
      page.evaluate(() => {
        const children = [...document.head.children];
        const themeIndex = children.findIndex(el => el.id === 'ih-theme-css');
        const tokensIndex = children.findIndex(el => {
          try {
            return [...(el.sheet?.cssRules || [])].some(rule =>
              rule.cssText.includes('--if-gray-50')
            );
          } catch {
            return false;
          }
        });
        return tokensIndex >= 0 && themeIndex > tokensIndex;
      });
    await expect.poll(headOrder, { message: 'theme.css after the app CSS' }).toBe(true);

    // A real primary button on the page.
    const button = page.locator('.bg-primary:visible').first();
    await expect(button).toBeVisible();
    await expect(button).toHaveCSS('background-color', CUSTOMER_RED_RGB);

    const light = await probeColors(page);
    expect(light.primary).toBe(CUSTOMER_RED);
    expect(light.fill).toBe(CUSTOMER_RED_RGB);
    // Primary text is the primary itself in the Classic look; the IntraFind look
    // darkens it a little for contrast on white (styles/looks/intrafind.css).
    const { look } = await (await page.request.get('/api/configs/ui')).json();
    const expectedText =
      look === 'intrafind'
        ? await paintedColor(page, `color-mix(in oklab, ${CUSTOMER_RED} 94%, black)`)
        : CUSTOMER_RED_RGB;
    expect(light.text).toBe(expectedText);
    // The selected-item tint is a light mix of the primary: warm, not indigo-blue.
    const [tintR, , tintB] = channels(light.selected);
    expect(tintR, `selected tint ${light.selected}`).toBeGreaterThan(tintB);
    // The focus ring follows the primary in the Classic look. The IntraFind look
    // keeps its own focus blue whatever the primary (styles/looks/intrafind.css).
    if (look === 'intrafind') {
      expect(light.focusPainted, 'focus ring').toBe(await paintedColor(page, INTRAFIND_FOCUS));
    } else {
      expect(isReddish(light.focusPainted), `focus ring ${light.focusPainted}`).toBeTruthy();
    }

    // Dark mode: the stock dark primary means "follow the light primary".
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    const dark = await probeColors(page);
    expect(dark.primary).toBe(CUSTOMER_RED);
    expect(dark.fill).toBe(CUSTOMER_RED_RGB);
    // Dark primary text is a lighter shade of the customer's colour.
    expect(dark.text).not.toBe(CUSTOMER_RED_RGB);
    expect(isReddish(dark.text), `dark primary text ${dark.text}`).toBeTruthy();
    if (look === 'intrafind') {
      expect(dark.focusPainted, 'dark focus ring').toBe(
        await paintedColor(page, INTRAFIND_FOCUS_DARK)
      );
    } else {
      expect(isReddish(dark.focusPainted), `dark focus ring ${dark.focusPainted}`).toBeTruthy();
    }
  });
});
