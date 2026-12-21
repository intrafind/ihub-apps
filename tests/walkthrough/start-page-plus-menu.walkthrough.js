// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

/**
 * The "+" menu opens at the "+" button, a short way for the pointer: on the
 * start page, where the composer sits near the top, below it; in a chat, where
 * the composer sits at the bottom, above it and over the message field.
 */

defineWalkthrough({
  name: 'start-page-plus-menu',
  title: 'The "+" menu opens at the "+" button',
  looks: ['phone'],
  journey: async ({ page, d, t }) => {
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
    await page.keyboard.press('Escape');

    // 2 · In a chat the menu opens up from the "+", over the message field.
    await page.goto('/apps/chat');
    const chatTrigger = page.getByTestId('command-menu-trigger').filter({ visible: true }).first();
    await expect(chatTrigger).toBeEnabled();
    await d.step(2, 'In a chat, "+" opens the menu right above the button');
    await d.click(chatTrigger);
    const chatMenu = page.getByTestId('command-menu').filter({ visible: true }).first();
    await expect(chatMenu).toBeVisible();
    const input = page
      .getByRole('textbox', { name: t('chat.inputLabel') })
      .filter({ visible: true })
      .first();
    const plusBox = await chatTrigger.boundingBox();
    const chatMenuBox = await chatMenu.boundingBox();
    const inputBox = await input.boundingBox();
    // It ends just above the "+". From `sm` up it hangs off the "+" and so lies
    // over the message field; on a phone it spans the composer, above it.
    expect(chatMenuBox.y + chatMenuBox.height).toBeLessThanOrEqual(plusBox.y);
    if (page.viewportSize().width >= 640) {
      expect(chatMenuBox.y + chatMenuBox.height).toBeGreaterThan(inputBox.y);
    }
    await d.pause();
    await d.shot({
      slug: '02-plus-menu-in-chat',
      title: 'In a chat the "+" menu opens above the button',
      description:
        'In a chat the "+" menu opens straight up from the "+" button and covers the message field, so the pointer has only a short way to go.'
    });
  }
});
