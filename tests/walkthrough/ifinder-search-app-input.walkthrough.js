// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect, request as playwrightRequest } from '@playwright/test';
import { ADMIN, USER, defineWalkthrough } from './kit.js';

/**
 * The iFinder Search app has a single-line input: a user opens the app and
 * types a search into a field of one line, not five rows.
 *
 * The app is shown only while the `ifinder` installation exists, so the play
 * installs iFinder through the admin API, against an address nothing answers
 * on, as `ifinder-search-page-admin.walkthrough.js` does: opening the app and
 * typing do not call iFinder, and nothing is sent. The cleanup removes the
 * installation.
 */

const CLIENT_PORT = Number(process.env.E2E_WALKTHROUGH_CLIENT_PORT) || 5187;

/** The search of the journey, in the language of the look. */
const QUERIES = {
  en: 'travel expense policy',
  de: 'Reisekostenrichtlinie'
};

/** A request context signed in as the local admin, for seeding and cleanup. */
async function adminRequest() {
  const context = await playwrightRequest.newContext({
    baseURL: `http://localhost:${CLIENT_PORT}`
  });
  const login = await context.post('/api/auth/local/login', { data: ADMIN });
  if (!login.ok()) throw new Error(`Admin sign-in failed: HTTP ${login.status()}`);
  return context;
}

/** Install iFinder, so the app is shown; saving does not call iFinder. */
async function installIFinder() {
  const admin = await adminRequest();
  try {
    const response = await admin.post('/api/admin/integrations/installed', {
      data: {
        id: 'ifinder',
        definition: 'com.intrafind/ifinder',
        enabled: true,
        values: {
          baseUrl: 'https://ifinder.example.com',
          authMode: 'ihubSigned',
          useOidcKeyPair: true,
          jwtSubjectField: 'email',
          defaultSearchProfile: 'searchprofile-standard'
        }
      }
    });
    if (!response.ok()) {
      throw new Error(
        `Installing iFinder failed: HTTP ${response.status()} ${await response.text()}`
      );
    }
  } finally {
    await admin.dispose();
  }
}

/**
 * How many lines the input is tall: its height without the vertical padding,
 * divided by its line height.
 */
function inputLines(input) {
  return input.evaluate(el => {
    const style = getComputedStyle(el);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    return Math.round((el.clientHeight - padding) / parseFloat(style.lineHeight));
  });
}

defineWalkthrough({
  name: 'ifinder-search-app-input',
  title: 'Search in the iFinder Search app',
  looks: ['phone'],
  user: USER,
  cleanup: async () => {
    const admin = await adminRequest();
    try {
      const response = await admin.delete('/api/admin/integrations/installed/ifinder');
      if (!response.ok() && response.status() !== 404) {
        throw new Error(`Uninstalling iFinder failed: HTTP ${response.status()}`);
      }
    } finally {
      await admin.dispose();
    }
  },
  journey: async ({ page, d, look, t }) => {
    await installIFinder();
    const query = QUERIES[look.language];

    // 1 · The app opens with a single-line input.
    await page.goto('/apps/ifinder-search');
    const input = page.getByRole('textbox', { name: t('chat.inputLabel') });
    await expect(input).toBeVisible({ timeout: 20_000 });
    await expect(input).toBeEditable();
    await expect(input).toHaveClass(/chat-input-textarea--one-line/);
    expect(await inputLines(input)).toBe(1);
    await d.step(1, 'Open the iFinder Search app');
    await d.point(input);
    await d.pause();
    await d.shot({
      slug: '01-app-input',
      title: 'The iFinder Search app',
      description:
        'The app opens with its starter prompts and a search field of one line at the bottom, where it had five rows before.'
    });

    // 2 · A search is typed into the one line; Enter would send it.
    await d.step(2, 'Type a search');
    await d.type(input, query);
    await expect(input).toHaveValue(query);
    expect(await inputLines(input)).toBe(1);
    await d.pause(800);
    await d.shot({
      slug: '02-search-typed',
      title: 'A search in the input',
      description: `The search "${query}" fits the one line of the input, ready to send with Enter.`
    });
  }
});
