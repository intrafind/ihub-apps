// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

const MODEL_ID = 'e2e-stub-tools';

/**
 * The web search settings of an app have a new field, "Pages Read per Search"
 * (`websearch.maxPages`), next to the number of results. The journey opens the
 * settings of the shipped Chat app and looks at the field. Then it shows the
 * setting of a model that makes it decide first whether to search
 * (`decideSearchFirst`). It saves nothing.
 */
defineWalkthrough({
  name: 'web-search-pages',
  title: 'Web search: pages per search, and a model that decides first whether to search',
  looks: ['de', 'phone'],
  journey: async ({ page, d, t }) => {
    await page.goto('/admin/apps/chat');
    await d.step(1, 'Open the web search settings of the Chat app');
    const field = page.getByLabel(t('admin.apps.edit.websearchMaxPages'), { exact: true });
    const group = page.locator('#app-group-knowledge-header');
    await expect(group).toBeVisible();
    if ((await group.getAttribute('aria-expanded')) !== 'true') await d.click(group);
    await expect(field).toBeVisible();
    await expect(field).toHaveValue('3');
    await expect(page.locator('#app-websearch-max-results')).toHaveValue('10');
    await field.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(field);
    await d.pause();
    await d.shot({
      slug: '01-pages-per-search',
      title: 'Pages read per search',
      description:
        'The web search settings of the Chat app: ten results, and the new field that says how many result pages a search reads, 3 by default.'
    });

    await d.step(2, 'A model decides first whether to search');
    await page.goto(`/admin/models/${MODEL_ID}`);
    const decide = page.getByLabel(t('admin.models.fields.decideSearchFirst'), { exact: true });
    await expect(decide).toBeVisible();
    // The model of the test server is one of a local server (provider `local`).
    await expect(decide).toBeChecked();
    await decide.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await d.point(decide);
    await d.pause();
    await d.shot({
      slug: '02-decide-first',
      title: 'Decide first whether to search',
      description:
        'Admin → Models → a model: iHub asks the model before each answer whether a web search is needed. On for models of a local server, off for all others.'
    });
  }
});
