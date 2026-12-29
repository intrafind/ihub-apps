// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An app that sets no `delegation` level no longer hands work to sub-agents
 * (the level of such an app is now Off, `shared/delegationLevels.js`). The
 * shipped apps people research with keep the level Normal: the default Chat
 * app and the Web Chat app. Only an app that sets no level changes; a level an
 * admin chose stays. The level has an effect only while the feature
 * `subAgents` is on.
 */
export const version = '301';
export const description = 'sub_agents_for_chat_apps';

/** The shipped apps that keep the level Normal. */
export const APPS = ['apps/chat.json', 'apps/web-chat.json'];

export async function up(ctx) {
  for (const file of APPS) {
    if (!(await ctx.fileExists(file))) continue;
    const app = await ctx.readJson(file);
    if (!app || typeof app !== 'object' || app.delegation !== undefined) continue;
    app.delegation = 'normal';
    await ctx.writeJson(file, app);
    ctx.log(`Set the sub-agent level Normal in ${file}`);
  }
}
