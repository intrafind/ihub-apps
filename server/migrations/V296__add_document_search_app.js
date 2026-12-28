// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V296 — Add the "Document search" app
 *
 * iFinder's own search page is an app of type `document-search`, no longer an
 * entry of the sidebar. A fresh installation gets `apps/document-search.json`
 * from the defaults, an existing one gets it here when it has no app of that
 * ID yet. Nobody sees the app while the search page is off in the iFinder
 * settings (`searchUiEnabled`).
 *
 * Until now the grant of iFinder was enough to open the page; an app also
 * needs the group permission `apps`. Where the page is already on, every group
 * that grants iFinder gets the app too, unless it grants all apps.
 */

export const version = '296';
export const description = 'add_document_search_app';

const APP_ID = 'document-search';
const APP_FILE = `apps/${APP_ID}.json`;
const GROUPS_FILE = 'config/groups.json';
const INTEGRATIONS_FILE = 'config/integrations.json';
/** What grants iFinder: everything, the installation, its definition. */
const IFINDER_GRANTS = ['*', 'ifinder', 'com.intrafind/ifinder'];

export async function precondition(ctx) {
  return !(await ctx.fileExists(APP_FILE));
}

async function isSearchPageOn(ctx) {
  if (!(await ctx.fileExists(INTEGRATIONS_FILE))) return false;
  const { installed } = (await ctx.readJson(INTEGRATIONS_FILE)) || {};
  const ifinder = (Array.isArray(installed) ? installed : []).find(
    entry => entry?.id === 'ifinder'
  );
  return ifinder?.values?.searchUiEnabled === true;
}

/** Whether the group grants every app, itself or through a group it inherits. */
function grantsAllApps(groups, id, seen = new Set()) {
  if (seen.has(id)) return false;
  seen.add(id);
  const group = groups[id];
  if (group?.permissions?.apps?.includes?.('*')) return true;
  const parents = Array.isArray(group?.inherits) ? group.inherits : [];
  return parents.some(parent => grantsAllApps(groups, parent, seen));
}

async function grantToIFinderGroups(ctx) {
  if (!(await isSearchPageOn(ctx)) || !(await ctx.fileExists(GROUPS_FILE))) return;
  const config = await ctx.readJson(GROUPS_FILE);
  const groups = config?.groups && typeof config.groups === 'object' ? config.groups : {};
  const granted = [];
  for (const [id, group] of Object.entries(groups)) {
    const integrations = group?.permissions?.integrations;
    if (!Array.isArray(integrations)) continue;
    if (!integrations.some(key => IFINDER_GRANTS.includes(key))) continue;
    if (grantsAllApps(groups, id)) continue;
    const apps = Array.isArray(group.permissions.apps) ? group.permissions.apps : [];
    if (apps.includes(APP_ID)) continue;
    group.permissions.apps = [...apps, APP_ID];
    granted.push(id);
  }
  if (granted.length === 0) return;
  await ctx.writeJson(GROUPS_FILE, config);
  ctx.log(`Granted the app ${APP_ID} to the groups that may use iFinder: ${granted.join(', ')}`);
}

export async function up(ctx) {
  // The app last: its file is what marks the migration as done, so a run that
  // stops at the groups is repeated.
  await grantToIFinderGroups(ctx);
  await ctx.writeJson(APP_FILE, await ctx.readDefaultJson(APP_FILE));
  ctx.log(`Added the app ${APP_ID}; it shows once the search page is on in the iFinder settings`);
}
