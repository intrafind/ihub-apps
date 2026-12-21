// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The start page: the composer sits near the top of the page, so the "+" menu
 * opens below it, next to the "+", and not above it over the greeting.
 */

defineWalkthrough({
  name: 'start-page-plus-menu',
  title: 'The "+" menu of the start page opens below the composer',
  looks: ['phone'],
  journey: async ({ page, d }) => {
    await page.goto('/start');
    const trigger = page.getByTestId('command-menu-trigger');
    await expect(trigger).toBeVisible();
    await d.step(1, 'Press "+" in the composer of the start page');
    await d.click(trigger);
    const menu = page.getByTestId('command-menu');
    await expect(menu).toBeVisible();

    // Below the "+", not above the composer.
    const triggerBox = await trigger.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(menuBox.y).toBeGreaterThan(triggerBox.y + triggerBox.height);

    await d.pause();
    await d.shot({
      slug: '01-plus-menu-below',
      title: 'The "+" menu opens below the composer',
      description:
        'On the start page the "+" menu opens right under the composer, next to the "+" button, with the greeting still in view above.'
    });
  }
});
