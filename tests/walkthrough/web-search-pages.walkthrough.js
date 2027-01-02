// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The web search settings of an app have a new field, "Pages Read per Search"
 * (`websearch.maxPages`), next to the number of results. The journey opens the
 * settings of the shipped Chat app and looks at the field; it saves nothing.
 */
defineWalkthrough({
  name: 'web-search-pages',
  title: 'Web search: how many pages a search reads',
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
  }
});
