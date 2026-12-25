// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * A Presidio analyzer the installation runs becomes an entity model for
 * guardrails: Admin → Models, type Entity model, provider Presidio analyzer.
 * The form asks for its address, starts the entity types with PERSON and
 * LOCATION, and needs no model name. Nothing is saved.
 */

defineWalkthrough({
  name: 'guardrail-presidio-model',
  title: 'Guardrails: use a Presidio analyzer as an entity model',
  looks: ['de'],
  journey: async ({ page, d, t }) => {
    await page.goto('/admin/models/new');
    await page.getByLabel(t('admin.models.fields.modelType')).selectOption('entities');
    const provider = page.locator('#provider');
    await expect(provider).toBeVisible();
    await d.step(1, 'Choose the Presidio analyzer');
    await provider.selectOption('presidio');
    await d.type(page.getByLabel(t('admin.models.fields.url')), 'http://presidio-analyzer:3000');
    await expect(page.locator('#modelId')).toHaveCount(0);
    await d.point(provider);
    await d.shot({
      slug: '01-provider',
      title: 'Provider Presidio analyzer',
      description:
        'An entity model with the provider Presidio analyzer needs only the address of the analyzer you run; iHub adds /analyze. There is no model name to enter.'
    });

    const settings = page.getByTestId('entity-model-settings');
    await settings.scrollIntoViewIfNeeded();
    await d.step(2, 'Entity types and languages');
    await d.point(settings);
    await d.shot({
      slug: '02-entity-types',
      title: 'Entity types of the analyzer',
      description:
        'The entity types start as PERSON for names and LOCATION for addresses. Add more if your analyzer finds them, and list the languages to ask it in; iHub asks once in each of the first three languages, in English when none is listed.'
    });
  }
});
