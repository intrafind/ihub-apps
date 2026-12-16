// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// server/migrations/V281__lowercase_model_ids.js
export const version = '281';
export const description = 'lowercase_model_ids';

/**
 * A model ID may only hold lowercase letters, digits, dots, underscores and
 * hyphens, but the admin API created models with uppercase IDs until this
 * release: they loaded without their schema defaults. V275 lowercased the IDs
 * of apps and workflows; this migration does the same for models:
 *
 * 1. The `id` of every `models/*.json` whose ID is only wrong in its case
 *    becomes `id.toLowerCase()`. A file named after the old ID is renamed after
 *    the new one (through a temporary name, for case-insensitive file systems).
 *    The provider's model name (`modelId`) is left as it is.
 * 2. Two models whose IDs only differ in case stay as they are, with a warning
 *    naming both files: an admin has to decide.
 * 3. The stored references to a renamed model follow. A model is named in many
 *    places (an app's preferred and allowed models, group permissions, workflow
 *    nodes, agent profiles, platform settings for titles, compaction, speech,
 *    text recognition, …), always under a key whose name contains "model"
 *    (`preferredModel`, `allowedModels`, `modelId`, `ttsModelId`, `models`,
 *    `nodeModels`, …). So every string under such a key, at any depth, that is
 *    a renamed ID in any case is rewritten to the new ID. Only the IDs that
 *    changed are matched, and keys ending in `name`, `type` or `label` are
 *    skipped, so a value such as `chat` in `modelType` is never touched. Model files themselves are not searched:
 *    their `modelId` is the provider's name, which can equal the ID.
 *    `installations.json` keys `model:<id>` and the change history folders
 *    follow too.
 *
 * The migration changes nothing a second time: no uppercase ID is left to map.
 * The shipped defaults hold no uppercase model ID, so nothing in
 * `server/defaults/` changes.
 */

// Snapshot of MODEL_ID_PATTERN (shared/validationPatterns.js) as of V281.
// Do NOT replace with an import — migrations must be self-contained.
const ID_PATTERN = /^[a-z0-9._-]+$/;
const UNSAFE_ID_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

const MODELS_DIR = 'models';
const HISTORY_DIR = 'data/change-history/model';
const TEMP_SUFFIX = '.v281-rename';

/** Folders of one JSON document per item that can name a model. */
const DOCUMENT_DIRS = ['apps', 'workflows', 'agents/profiles', 'prompts', 'projects'];

/** Config files that can name a model. */
const CONFIG_FILES = [
  'config/platform.json',
  'config/groups.json',
  'config/ui.json',
  'config/features.json',
  'config/skills.json',
  'config/oauth-clients.json'
];

/** Keys that name a model, apart from those whose value is a name or a type. */
const MODEL_KEY = /model/i;
const NOT_A_MODEL_KEY = /(name|type|label|types)$/i;

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** The parsed JSON object at `path`, or null (with a warning when it cannot be read). */
async function loadObject(ctx, path) {
  let data = null;
  try {
    data = await ctx.readJson(path);
  } catch (error) {
    ctx.warn(`Skipped ${path}: ${error.message}`);
  }
  return isPlainObject(data) ? data : null;
}

/** The JSON objects of a folder, in file name order, as `{ file, path, data }`. */
async function* jsonObjects(ctx, dir) {
  for (const file of (await ctx.listFiles(dir, '*.json')).sort()) {
    const path = `${dir}/${file}`;
    const data = await loadObject(ctx, path);
    if (data) yield { file, path, data };
  }
}

/**
 * Give `dir/from` the name `to`, via a temporary name so that a change of case
 * alone also works on a case-insensitive file system. False when `to` is taken.
 */
async function renameInDir(ctx, dir, from, to) {
  const taken = await ctx.listFiles(dir);
  if (from === to || taken.includes(to)) return false;
  const steps = [from, `${from}${TEMP_SUFFIX}`, to];
  for (let i = 1; i < steps.length; i++) {
    await ctx.moveFile(`${dir}/${steps[i - 1]}`, `${dir}/${steps[i]}`);
  }
  return true;
}

/** Why the model `doc` keeps its ID, or null when it can take the lowercase one. */
function keepReason(doc, sameIdIgnoringCase) {
  const id = doc.data.id;
  const lower = id.toLowerCase();
  if (sameIdIgnoringCase.length > 1) {
    return sameIdIgnoringCase.every(other => other.data.id === lower)
      ? 'none'
      : `Left the models in ${sameIdIgnoringCase.map(other => other.path).join(', ')} unchanged: their IDs only differ in case. Rename or delete all but one of them.`;
  }
  if (id === lower) return 'none';
  if (!ID_PATTERN.test(lower) || UNSAFE_ID_NAMES.has(lower)) {
    return `Left the model ${id} in ${doc.path} unchanged: its ID is not valid in lowercase either.`;
  }
  return null;
}

/**
 * Lowercase the model IDs. Returns the new IDs of the models whose ID changed,
 * as a map lowercased ID → ID.
 */
async function lowercaseModelIds(ctx) {
  const models = [];
  for await (const doc of jsonObjects(ctx, MODELS_DIR)) {
    if (typeof doc.data.id === 'string') models.push(doc);
  }
  const sameLower = doc =>
    models.filter(other => other.data.id.toLowerCase() === doc.data.id.toLowerCase());

  const renamed = new Map();
  const warned = new Set();
  for (const doc of models) {
    const reason = keepReason(doc, sameLower(doc));
    if (reason) {
      if (reason !== 'none' && !warned.has(reason)) ctx.warn(reason);
      warned.add(reason);
      continue;
    }
    const oldId = doc.data.id;
    const newId = oldId.toLowerCase();
    await ctx.writeJson(doc.path, { ...doc.data, id: newId });

    let location = doc.path;
    if (doc.file === `${oldId}.json`) {
      if (await renameInDir(ctx, MODELS_DIR, doc.file, `${newId}.json`)) {
        location = `${MODELS_DIR}/${newId}.json`;
      } else {
        ctx.warn(`Kept the file name ${doc.path}: ${MODELS_DIR}/${newId}.json already exists.`);
      }
    }
    ctx.log(`Changed the model ID ${oldId} to ${newId} (${location})`);
    renamed.set(newId, newId);
  }
  return renamed;
}

/**
 * Rewrite, in place, every string under a model key of `value` that is an old
 * ID. `underModelKey` says whether `value` sits below such a key. Returns
 * whether something changed.
 */
function rewriteModelRefs(value, renamed, underModelKey = false) {
  const target = entry => {
    if (typeof entry !== 'string') return null;
    const next = renamed.get(entry.toLowerCase());
    return next && next !== entry ? next : null;
  };
  let changed = false;
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      if (underModelKey && target(entry)) {
        value[index] = target(entry);
        changed = true;
      } else if (entry && typeof entry === 'object') {
        if (rewriteModelRefs(entry, renamed, underModelKey)) changed = true;
      }
    });
    return changed;
  }
  if (!isPlainObject(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    const isModelKey = underModelKey || (MODEL_KEY.test(key) && !NOT_A_MODEL_KEY.test(key));
    if (typeof entry === 'string') {
      if (isModelKey && target(entry)) {
        value[key] = target(entry);
        changed = true;
      }
    } else if (entry && typeof entry === 'object') {
      if (rewriteModelRefs(entry, renamed, isModelKey)) changed = true;
    }
  }
  return changed;
}

async function updateDocuments(ctx, dir, renamed) {
  let count = 0;
  for await (const doc of jsonObjects(ctx, dir)) {
    if (rewriteModelRefs(doc.data, renamed)) {
      await ctx.writeJson(doc.path, doc.data);
      count++;
    }
  }
  if (count > 0) ctx.log(`Updated model references in ${count} file(s) of ${dir}/`);
}

async function updateFile(ctx, path, change) {
  if (!(await ctx.fileExists(path))) return;
  const data = await loadObject(ctx, path);
  if (!data) return;
  if (change(data)) {
    await ctx.writeJson(path, data);
    ctx.log(`Updated model references in ${path}`);
  }
}

/** Marketplace installations are keyed `model:<id>` and record the `itemId`. */
function rewriteInstallations(config, renamed, ctx) {
  if (!isPlainObject(config.installations)) return false;
  let changed = false;
  const next = {};
  for (const [key, manifest] of Object.entries(config.installations)) {
    const match = /^model:(.+)$/.exec(key);
    const newId = match && renamed.get(match[1].toLowerCase());
    if (newId === match?.[1]) {
      next[key] = manifest;
      continue;
    }
    if (!newId) {
      next[key] = manifest;
      continue;
    }
    const newKey = `model:${newId}`;
    if (Object.hasOwn(config.installations, newKey)) {
      ctx.warn(`Kept the installation ${key}: ${newKey} is recorded as well.`);
      next[key] = manifest;
      continue;
    }
    if (isPlainObject(manifest) && typeof manifest.itemId === 'string') {
      if (manifest.itemId.toLowerCase() === newId) manifest.itemId = newId;
    }
    next[newKey] = manifest;
    changed = true;
  }
  config.installations = next;
  return changed;
}

export async function up(ctx) {
  const renamed = await lowercaseModelIds(ctx);
  if (renamed.size === 0) return;

  for (const dir of DOCUMENT_DIRS) await updateDocuments(ctx, dir, renamed);
  for (const path of CONFIG_FILES) {
    await updateFile(ctx, path, data => rewriteModelRefs(data, renamed));
  }
  await updateFile(ctx, 'config/installations.json', data =>
    rewriteInstallations(data, renamed, ctx)
  );

  for (const entry of await ctx.listFiles(HISTORY_DIR)) {
    const target = renamed.get(entry.toLowerCase());
    if (!target || target === entry) continue;
    if (await renameInDir(ctx, HISTORY_DIR, entry, target)) {
      ctx.log(`Moved the change history ${HISTORY_DIR}/${entry} to ${HISTORY_DIR}/${target}`);
    } else {
      ctx.warn(
        `Kept the change history ${HISTORY_DIR}/${entry}: ${HISTORY_DIR}/${target} already exists.`
      );
    }
  }
}
