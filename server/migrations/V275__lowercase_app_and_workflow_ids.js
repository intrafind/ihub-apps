// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// server/migrations/V275__lowercase_app_and_workflow_ids.js
export const version = '275';
export const description = 'lowercase_app_and_workflow_ids';

/**
 * Since 5.5.2 an app or workflow ID may only hold lowercase letters, digits,
 * dots, underscores and hyphens. Items made before kept their uppercase ID: they
 * loaded without their schema defaults and could not be saved in the admin UI
 * (#4163). This migration gives each of them its lowercase ID:
 *
 * 1. The `id` of every `apps/*.json` and `workflows/*.json` whose ID is only
 *    wrong in its case becomes `id.toLowerCase()`. A file named after the old ID
 *    is renamed after the new one (through a temporary name, so a rename that
 *    only changes the case also works on a case-insensitive file system).
 * 2. Two items whose IDs only differ in case (`MyApp` and `myapp`) stay as they
 *    are, with a warning naming both files: an admin has to decide.
 * 3. The stored references to an app or workflow are rewritten to the case of
 *    its ID: prompts, parent apps, app workflows, workflow and agent nodes,
 *    agent profiles, group permissions, start pages, the Office start page,
 *    project default apps, the A2A default skill, OAuth client allow lists,
 *    marketplace installations and the change history folders.
 *
 * A reference is rewritten only when exactly one app (or workflow) has its ID
 * ignoring case, so the migration does nothing a second time.
 *
 * The shipped defaults hold no uppercase ID, so nothing in `server/defaults/`
 * changes.
 */

// Snapshot of APP_ID_PATTERN / APP_ID_MAX_LENGTH (shared/validationPatterns.js)
// and of isUserAppId (shared/userAppContent.js) as of V275.
// Do NOT replace with an import — migrations must be self-contained.
const ID_PATTERN = /^[a-z0-9._-]+$/;
const ID_MAX_LENGTH = 50;
const USER_APP_ID_PATTERN = /^uap_[a-f0-9]{32}$/;
const UNSAFE_ID_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

const KINDS = {
  app: { dir: 'apps', historyDir: 'data/change-history/app', installation: 'app' },
  workflow: { dir: 'workflows', historyDir: 'workflows/.history', installation: 'workflow' }
};

const TEMP_SUFFIX = '.v275-rename';

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** Whether `id` is a valid ID once lowercased: only its case is wrong. */
function lowercaseIsValid(id) {
  const lower = id.toLowerCase();
  return (
    ID_PATTERN.test(lower) &&
    lower.length <= ID_MAX_LENGTH &&
    !USER_APP_ID_PATTERN.test(lower) &&
    !UNSAFE_ID_NAMES.has(lower)
  );
}

async function readJsonSafe(ctx, path) {
  try {
    return await ctx.readJson(path);
  } catch (error) {
    ctx.warn(`Skipped ${path}: ${error.message}`);
    return null;
  }
}

/** Every `*.json` document of a folder, as `{ file, path, data }`. */
async function readDocuments(ctx, dir) {
  const files = (await ctx.listFiles(dir, '*.json')).sort();
  const documents = [];
  for (const file of files) {
    const path = `${dir}/${file}`;
    const data = await readJsonSafe(ctx, path);
    if (isPlainObject(data)) documents.push({ file, path, data });
  }
  return documents;
}

/**
 * Rename `from` to `to` inside `dir` through a temporary name, so a rename that
 * only changes the case also works on a case-insensitive file system. Returns
 * false, changing nothing, when another entry already has the name `to`.
 */
async function renameEntry(ctx, dir, from, to) {
  if (from === to) return false;
  const entries = await ctx.listFiles(dir);
  if (entries.includes(to)) return false;
  const temp = `${from}${TEMP_SUFFIX}`;
  await ctx.moveFile(`${dir}/${from}`, `${dir}/${temp}`);
  await ctx.moveFile(`${dir}/${temp}`, `${dir}/${to}`);
  return true;
}

/**
 * Lowercase the IDs of one kind. Returns the canonical map (lowercased ID → ID)
 * of the IDs that only one item has, ignoring case, after the change.
 */
async function lowercaseIds(ctx, kind) {
  const { dir } = KINDS[kind];
  const documents = (await readDocuments(ctx, dir)).filter(doc => typeof doc.data.id === 'string');

  const byLower = new Map();
  for (const doc of documents) {
    const lower = doc.data.id.toLowerCase();
    if (!byLower.has(lower)) byLower.set(lower, []);
    byLower.get(lower).push(doc);
  }

  const canonical = new Map();
  for (const [lower, docs] of byLower) {
    if (docs.length > 1) {
      warnCollision(ctx, kind, lower, docs);
    } else if (await lowercaseOne(ctx, kind, docs[0])) {
      canonical.set(lower, docs[0].data.id);
    }
  }
  return canonical;
}

/** Warn about items whose IDs only differ in case, unless all are already lowercase. */
function warnCollision(ctx, kind, lower, docs) {
  if (docs.every(doc => doc.data.id === lower)) return;
  ctx.warn(
    `Left the ${kind}s in ${docs.map(doc => doc.path).join(', ')} unchanged: their IDs only differ in case. Rename or delete all but one of them.`
  );
}

/**
 * Give one item its lowercase ID and rename its file when it is named after
 * the old ID. Returns whether the item now has a lowercase ID.
 */
async function lowercaseOne(ctx, kind, doc) {
  const { dir } = KINDS[kind];
  const oldId = doc.data.id;
  const lower = oldId.toLowerCase();
  if (oldId === lower) return true;
  if (!lowercaseIsValid(oldId)) {
    ctx.warn(
      `Left the ${kind} ${oldId} in ${doc.path} unchanged: its ID is not valid in lowercase either.`
    );
    return false;
  }

  doc.data.id = lower;
  await ctx.writeJson(doc.path, doc.data);

  let where = doc.path;
  if (doc.file === `${oldId}.json`) {
    const target = `${lower}.json`;
    if (await renameEntry(ctx, dir, doc.file, target)) {
      where = `${dir}/${target}`;
    } else {
      ctx.warn(`Kept the file name ${doc.path}: ${dir}/${target} already exists.`);
    }
  }
  ctx.log(`Changed the ${kind} ID ${oldId} to ${lower} (${where})`);
  return true;
}

/** The ID in the case the item has, or the value unchanged. */
function canonicalOf(map, value) {
  if (typeof value !== 'string') return value;
  return map.get(value.toLowerCase()) ?? value;
}

/** Rewrite `obj[key]`. Returns whether it changed. */
function rewriteField(obj, key, map) {
  if (!isPlainObject(obj) || typeof obj[key] !== 'string') return false;
  const next = canonicalOf(map, obj[key]);
  if (next === obj[key]) return false;
  obj[key] = next;
  return true;
}

/** Rewrite each entry of the array `obj[key]`. Returns whether one changed. */
function rewriteList(obj, key, map) {
  if (!isPlainObject(obj) || !Array.isArray(obj[key])) return false;
  let changed = false;
  obj[key] = obj[key].map(entry => {
    const next = canonicalOf(map, entry);
    if (next !== entry) changed = true;
    return next;
  });
  return changed;
}

/** Every node of a workflow definition, nested ones (loop bodies) included. */
function allNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap(node => [node, ...allNodes(node?.nodes), ...allNodes(node?.config?.nodes)]);
}

/** Rewrite the `config.apps` of every node. Returns whether one changed. */
function rewriteNodeApps(nodes, apps) {
  let changed = false;
  for (const node of allNodes(nodes)) {
    if (rewriteList(node?.config, 'apps', apps)) changed = true;
  }
  return changed;
}

/** Apply `change` to every document of `dir`, writing those it changes. */
async function updateDocuments(ctx, dir, change) {
  let count = 0;
  for (const doc of await readDocuments(ctx, dir)) {
    if (change(doc.data)) {
      await ctx.writeJson(doc.path, doc.data);
      count++;
    }
  }
  if (count > 0) ctx.log(`Updated app and workflow references in ${count} file(s) of ${dir}/`);
}

/** Apply `change` to one file, writing it when it changes. */
async function updateFile(ctx, path, change) {
  if (!(await ctx.fileExists(path))) return;
  const data = await readJsonSafe(ctx, path);
  if (!isPlainObject(data)) return;
  if (change(data)) {
    await ctx.writeJson(path, data);
    ctx.log(`Updated app and workflow references in ${path}`);
  }
}

/** A2A skill IDs are `app__<id>` or `workflow__<id>`. */
function rewriteSkillId(value, apps, workflows) {
  if (typeof value !== 'string') return value;
  const match = /^(app|workflow)__(.+)$/.exec(value);
  if (!match) return value;
  const map = match[1] === 'app' ? apps : workflows;
  return `${match[1]}__${canonicalOf(map, match[2])}`;
}

/** Rename the change history folders of the items whose ID changed case. */
async function renameHistoryFolders(ctx, kind, map) {
  const { historyDir } = KINDS[kind];
  for (const entry of await ctx.listFiles(historyDir)) {
    if (entry.startsWith('.')) continue;
    const target = canonicalOf(map, entry);
    if (target === entry) continue;
    if (await renameEntry(ctx, historyDir, entry, target)) {
      ctx.log(`Moved the change history ${historyDir}/${entry} to ${historyDir}/${target}`);
    } else {
      ctx.warn(
        `Kept the change history ${historyDir}/${entry}: ${historyDir}/${target} already exists.`
      );
    }
  }
}

export async function up(ctx) {
  const apps = await lowercaseIds(ctx, 'app');
  const workflows = await lowercaseIds(ctx, 'workflow');

  await updateDocuments(ctx, 'apps', app => {
    const parent = rewriteField(app, 'parentId', apps);
    const linked = rewriteList(app, 'workflows', workflows);
    return parent || linked;
  });

  await updateDocuments(ctx, 'workflows', workflow => rewriteNodeApps(workflow.nodes, apps));

  await updateDocuments(ctx, 'prompts', prompt => rewriteField(prompt, 'appId', apps));

  await updateDocuments(ctx, 'projects', project => rewriteField(project, 'defaultAppId', apps));

  await updateDocuments(ctx, 'agents/profiles', profile => {
    const workflow = rewriteField(profile.workflow, 'workflowId', workflows);
    const listed = rewriteList(profile, 'apps', apps);
    const nodes = rewriteNodeApps(profile.workflow?.definition?.nodes, apps);
    return workflow || listed || nodes;
  });

  await updateFile(ctx, 'config/groups.json', config => {
    let changed = false;
    const groups = isPlainObject(config.groups) ? Object.values(config.groups) : [];
    for (const group of groups) {
      if (rewriteList(group?.permissions, 'apps', apps)) changed = true;
      if (rewriteList(group?.permissions, 'workflows', workflows)) changed = true;
    }
    return changed;
  });

  await updateFile(ctx, 'config/ui.json', ui => {
    const preferred = rewriteField(ui.startPage, 'defaultAppId', apps);
    const featured = rewriteList(ui.startPage, 'featuredAppIds', apps);
    return preferred || featured;
  });

  await updateFile(ctx, 'config/platform.json', platform => {
    const office = platform.officeIntegration?.startPage;
    const results = [
      rewriteField(office, 'defaultAppId', apps),
      rewriteList(office, 'featuredAppIds', apps),
      rewriteField(platform.projects, 'defaultAppId', apps),
      rewriteList(platform.oauth?.cimd, 'allowedApps', apps)
    ];
    const a2a = platform.mcpServer?.a2a;
    if (isPlainObject(a2a) && typeof a2a.defaultSkill === 'string') {
      const next = rewriteSkillId(a2a.defaultSkill, apps, workflows);
      if (next !== a2a.defaultSkill) {
        a2a.defaultSkill = next;
        results.push(true);
      }
    }
    return results.some(Boolean);
  });

  await updateFile(ctx, 'config/oauth-clients.json', config => {
    let changed = false;
    const clients = isPlainObject(config.clients) ? Object.values(config.clients) : [];
    for (const client of clients) {
      if (rewriteList(client, 'allowedApps', apps)) changed = true;
    }
    return changed;
  });

  await updateFile(ctx, 'config/installations.json', config => {
    if (!isPlainObject(config.installations)) return false;
    let changed = false;
    const next = {};
    for (const [key, manifest] of Object.entries(config.installations)) {
      const match = /^(app|workflow):(.+)$/.exec(key);
      if (!match) {
        next[key] = manifest;
        continue;
      }
      const map = match[1] === 'app' ? apps : workflows;
      const name = canonicalOf(map, match[2]);
      const newKey = `${match[1]}:${name}`;
      if (newKey !== key && Object.hasOwn(config.installations, newKey)) {
        ctx.warn(`Kept the installation ${key}: ${newKey} is recorded as well.`);
        next[key] = manifest;
        continue;
      }
      if (newKey !== key) changed = true;
      if (rewriteField(manifest, 'itemId', map)) changed = true;
      next[newKey] = manifest;
    }
    config.installations = next;
    return changed;
  });

  await renameHistoryFolders(ctx, 'app', apps);
  await renameHistoryFolders(ctx, 'workflow', workflows);
}
