// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { expect } from '@playwright/test';

/**
 * Drives the chat input's command menu (IntraFind look, `features.intrafindLook`)
 * the way a person does: "+" (named "Commands") opens a dialog with a filter
 * line and a listbox; an on/off row is an `option` with `aria-checked`; an
 * action row (such as "Connect …") is an `option` without it.
 *
 * See `client/src/features/chat/components/command-menu/CommandMenu.jsx`.
 */

const LABEL = 'Commands';

/**
 * The "+" button of the chat input.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {import('@playwright/test').Locator}
 */
export function commandMenuTrigger(page) {
  return page.getByRole('button', { name: LABEL, exact: true }).filter({ visible: true }).first();
}

/**
 * Opens the command menu with "+" (left as it is when it is already open) and
 * returns its listbox of rows.
 *
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<import('@playwright/test').Locator>} The listbox
 */
export async function openCommandMenu(page) {
  const trigger = commandMenuTrigger(page);
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const list = page.getByRole('dialog', { name: LABEL }).getByRole('listbox');
  await expect(list).toBeVisible();
  return list;
}

/**
 * A row of the open command menu, by its accessible name.
 *
 * @param {import('@playwright/test').Locator} list - From {@link openCommandMenu}
 * @param {string|RegExp} name
 * @returns {import('@playwright/test').Locator}
 */
export function commandRow(list, name) {
  return list.getByRole('option', { name });
}

/**
 * Closes the command menu with Escape and waits until it is gone.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function closeCommandMenu(page) {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: LABEL })).toHaveCount(0);
}
