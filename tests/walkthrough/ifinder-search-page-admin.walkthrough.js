// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * An admin turns on the iFinder search page in iHub: Admin → Integrations →
 * iFinder → Settings → "iFinder inside iHub" → Search page in iHub. The
 * colours, the web UI address, its configuration and its settings appear
 * once it is on; the admin overrides one setting of iFinder's web UI; after
 * Save, the sidebar lists "Document search".
 *
 * The play installs iFinder with the search page off (through the admin API,
 * against an address nothing answers on: saving does not call iFinder); the
 * cleanup removes the installation. What a user then sees is
 * `ifinder-search-page.walkthrough.js`.
 */

/** Whether the play installed iFinder, so the cleanup removes only its own. */
let installed = false;

defineWalkthrough({
  name: 'ifinder-search-page-admin',
  title: 'Turn on the iFinder search page',
  looks: ['de'],
  cleanup: async ({ request }) => {
    if (!installed) return;
    const response = await request.delete('/api/admin/integrations/installed/ifinder');
    if (!response.ok() && response.status() !== 404) {
      throw new Error(`Uninstalling iFinder failed: HTTP ${response.status()}`);
    }
    installed = false;
  },
  journey: async ({ page, d, look, t }) => {
    const response = await page.request.post('/api/admin/integrations/installed', {
      data: {
        id: 'ifinder',
        definition: 'com.intrafind/ifinder',
        enabled: true,
        values: {
          baseUrl: 'https://ifinder.example.com',
          authMode: 'ihubSigned',
          useOidcKeyPair: true,
          jwtSubjectField: 'email',
          defaultSearchProfile: 'searchprofile-standard',
          searchUiEnabled: false
        }
      }
    });
    expect(response.ok(), `install iFinder: HTTP ${response.status()}`).toBe(true);
    installed = true;

    const appLink = page
      .getByRole('main')
      .getByRole('link', { name: look.id === 'de' ? 'Dokumentensuche' : 'Document search' });

    // 1 · The iFinder installation's settings: the search page section.
    await page.goto('/admin/integrations/ifinder?tab=settings');
    // The kit's t() leaves nested texts as they are: put in the product name.
    const sectionTitle = t('admin.integrations.editors.ifinder.searchPageSection').replace(
      '$t(product.nameShort)',
      t('product.nameShort')
    );
    const section = page.getByRole('region', { name: sectionTitle });
    // The admin pages load their code on demand; a cold start takes a while.
    await expect(section).toBeVisible({ timeout: 20_000 });
    const toggle = section.getByRole('checkbox');
    await expect(toggle).not.toBeChecked();
    await section.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.step(1, 'iFinder settings: the search page section');
    await d.point(toggle);
    await d.shot({
      slug: '01-section',
      title: 'Search page in iHub, off',
      description:
        'Admin → Integrations → iFinder → Settings has the section "iFinder inside iHub" below the search profiles. The search page is off by default.'
    });

    // 2 · Turned on: the colours and the web UI address appear.
    await d.step(2, 'Turn the search page on');
    await d.click(toggle);
    await expect(toggle).toBeChecked();
    const colours = section.getByRole('combobox');
    await expect(colours).toHaveValue('ihub');
    await section.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.pause();
    await d.shot({
      slug: '02-on',
      title: 'Search page on, with its colours and address',
      description:
        "Once on, the section offers the colours of the search page (iHub's by default), the iFinder web UI address, needed only if iFinder serves its web UI elsewhere than at the base URL, and the web UI's configuration and settings."
    });

    // 3 · One setting of iFinder's web UI, overridden for iHub.
    await d.step(3, "Override a setting of iFinder's web UI");
    // The label is the definition's own title, in English or German.
    const overrides = section.locator('textarea[id^="cf-searchUiConfigOverrides-"]');
    await overrides.scrollIntoViewIfNeeded();
    await d.type(overrides, 'ajax.timeout=60000');
    await d.shot({
      slug: '03-settings',
      title: "A setting of iFinder's web UI",
      description:
        "iFinder web UI settings override single settings of iFinder's config.json for iHub, one key=value per line. iHub already points iFinder's API and translations at the web UI address."
    });

    // 4 · The complete config.json of iFinder's web UI, kept in iHub.
    await d.step(4, "Give iFinder's web UI its complete configuration");
    const completeConfig = section.locator('#ifinder-search-ui-config');
    await completeConfig.scrollIntoViewIfNeeded();
    await d.type(
      completeConfig,
      '{ "ajax.timeout": 60000, "startPage": { "starterApps": ["ifs-search-starter"] } }'
    );
    await d.shot({
      slug: '04-complete-config',
      title: "The complete configuration of iFinder's web UI",
      description:
        'The whole config.json of the search page, as JSON. With it, the page loads no config.json from iFinder; the settings below still override single values. Save names the problem when the text is not one JSON object.'
    });

    // 5 · Saved: the app Document search appears.
    await d.step(5, 'Save: the app Document search appears');
    await d.click(page.getByRole('button', { name: t('admin.ui.save'), exact: true }));
    await expect
      .poll(async () => {
        const saved = await page.request.get('/api/admin/integrations/installed/ifinder');
        return saved.ok() ? (await saved.json()).values?.searchUiEnabled : undefined;
      })
      .toBe(true);
    await page.goto('/apps');
    await expect(appLink.first()).toBeVisible({ timeout: 20_000 });
    await appLink.first().evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(appLink.first());
    await d.shot({
      slug: '05-app',
      title: 'The app Document search',
      description:
        'After Save, signed-in users whose groups may use iFinder find the app "Document search". It opens the iFinder search page.'
    });
  }
});
