// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V271 — Make the number of recent chats in the sidebar configurable
 *
 * The sidebar's Recents section used to show a hard-coded five chats. Admins
 * can now set the number under Admin → UI Customization → Start Page, next to
 * the app counts, through `startPage.sidebarChatsCount` in ui.json.
 *
 * The seeded value is the five every install already shows, so upgrading
 * changes nothing on screen.
 */

export const version = '271';
export const description = 'Make the number of recent chats in the sidebar configurable';

export async function precondition(ctx) {
  return await ctx.fileExists('config/ui.json');
}

export async function up(ctx) {
  const ui = await ctx.readJson('config/ui.json');

  ctx.setDefault(ui, 'startPage.sidebarChatsCount', 5);

  await ctx.writeJson('config/ui.json', ui);
  ctx.log('Applied the recent-chats default (startPage.sidebarChatsCount)');
}
