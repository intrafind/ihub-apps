// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V270 — iHub holds no text watermark key (RAG-1183)
 *
 * The vLLM server holds the watermark key (iFinder's if-vllm image), and the
 * watermark is detected where the model is served: at the image's own
 * detection endpoint, or at the iFinder Model Gateway the model's chat goes
 * through. iHub's key store, its detector contract and the separate gateway
 * setting are gone:
 *
 * 1. `config/watermark-keys.json` (iHub's key store) is deleted.
 * 2. `config/eu-ai-act-self-tests.json` is deleted: its results tested keys and
 *    routes that no longer exist. The status page shows "not run" until the next
 *    self-test.
 * 3. Every model: `contentMarking.text` loses `keyHolder`,
 *    `detectorCredentialRef`, `tokenizer`, `algorithm`, `prf` and
 *    `contextWidth`, which the model schema no longer accepts. A `detectorUrl`
 *    goes too unless the model image already held the key (`keyHolder:
 *    "model"`): it pointed at a detector of iHub's own contract, and would now
 *    be taken for an image endpoint. Unreadable files are skipped.
 *
 *    That decision reads `keyHolder`, which the same step removes, so it is made
 *    for every model before any model file is written and kept in
 *    `config/.v270-detector-urls.json`. A rerun (after a partial failure, or
 *    after a run whose success could not be recorded) takes the decision from
 *    that file instead of from a model it already stripped, where a kept URL
 *    would look like one to drop. The file also lists the model files a run
 *    could not read: still unmigrated, they are decided once a rerun reads them.
 * 4. `config/platform.json`: `provenance.watermark.gatewayUrl` and
 *    `gatewayCredentialRef` are removed.
 */

export const version = '270';
export const description = 'remove_ihub_watermark_keys';

const REMOVED_MARKING_FIELDS = [
  'keyHolder',
  'detectorCredentialRef',
  'tokenizer',
  'algorithm',
  'prf',
  'contextWidth'
];

/** Where the detector URL decisions of the first run are kept for a rerun. */
export const DECISIONS_FILE = 'config/.v270-detector-urls.json';

export async function precondition(ctx) {
  return (
    (await ctx.fileExists('config/watermark-keys.json')) ||
    (await ctx.fileExists('config/eu-ai-act-self-tests.json')) ||
    (await ctx.fileExists('config/platform.json')) ||
    (await ctx.listFiles('models', '*.json')).length > 0
  );
}

/**
 * What to do with the model's detector URL, from the unmigrated marking: a URL of
 * iHub's own contract (key held by iHub, the default) is no image endpoint.
 *
 * @returns {'drop'|'keep'|null} null when the model has no iHub detector URL
 */
function detectorUrlDecision(text) {
  if (!text || typeof text !== 'object' || text.by !== 'ihub' || !text.detectorUrl) return null;
  return text.keyHolder === 'model' ? 'keep' : 'drop';
}

/**
 * The model's text marking without the removed fields, or null when nothing changes.
 *
 * @param {Object} text
 * @param {'drop'|'keep'|null} urlDecision - From {@link detectorUrlDecision}, made before any write
 */
function strippedMarking(text, urlDecision) {
  if (!text || typeof text !== 'object') return null;
  const present = REMOVED_MARKING_FIELDS.filter(field => field in text);
  if (urlDecision === 'drop' && 'detectorUrl' in text) present.push('detectorUrl');
  if (present.length === 0) return null;
  const next = { ...text };
  for (const field of present) delete next[field];
  return next;
}

async function deleteStoreFiles(ctx) {
  for (const file of ['config/watermark-keys.json', 'config/eu-ai-act-self-tests.json']) {
    if (await ctx.fileExists(file)) {
      await ctx.deleteFile(file);
      ctx.log(`Deleted ${file}`);
    }
  }
}

/** The readable model files, by path, and the paths of the unreadable ones (left alone). */
async function readModels(ctx) {
  const models = new Map();
  const unreadable = [];
  // One file after the other: the migration context reads and writes atomically, not in parallel.
  for (const file of await ctx.listFiles('models', '*.json')) {
    const rel = `models/${file}`;
    try {
      models.set(rel, await ctx.readJson(rel));
    } catch {
      unreadable.push(rel);
    }
  }
  return { models, unreadable };
}

/**
 * The detector URL decision per model file. A decision a previous run recorded
 * wins: that run read the model before it removed `keyHolder`. A model it did
 * not record is decided now, and the decisions are saved before any model is
 * written. On a rerun only a model that still carries a removed field, or one
 * an earlier run could not read (so it is still unmigrated), is decided: any
 * other is migrated already or was written after the first run, and its detector
 * URL is an image endpoint.
 */
async function urlDecisions(ctx, models, unreadable) {
  const rerun = await ctx.fileExists(DECISIONS_FILE);
  const state = rerun ? (await ctx.readJson(DECISIONS_FILE)) || {} : {};
  const recorded = state.models || {};
  const unread = new Set(state.unreadable || []);
  const decisions = { ...recorded };
  for (const [rel, model] of models) {
    if (rel in decisions) continue;
    const text = model?.contentMarking?.text;
    const legacy =
      text && typeof text === 'object' && REMOVED_MARKING_FIELDS.some(field => field in text);
    if (rerun && !legacy && !unread.has(rel)) continue;
    const decision = detectorUrlDecision(text);
    if (decision) decisions[rel] = decision;
  }
  // A file stays "never read" until a run reads it: then it is decided above.
  const stillUnread = [...new Set([...unread].filter(rel => !models.has(rel)).concat(unreadable))];
  const changed =
    Object.keys(decisions).length > Object.keys(recorded).length ||
    stillUnread.length !== unread.size ||
    stillUnread.some(rel => !unread.has(rel));
  // Written on a first run even when empty as soon as a model is marked by iHub:
  // its presence tells a rerun that the models without removed fields are
  // migrated or newer. An installation without such a model gets no file.
  const marksText = [...models.values()].some(model => model?.contentMarking?.text?.by === 'ihub');
  if (changed || (!rerun && marksText)) {
    await ctx.writeJson(DECISIONS_FILE, {
      models: decisions,
      ...(stillUnread.length
        ? { unreadable: stillUnread.toSorted((a, b) => a.localeCompare(b)) }
        : {})
    });
  }
  return decisions;
}

async function stripModels(ctx) {
  const { models, unreadable } = await readModels(ctx);
  const decisions = await urlDecisions(ctx, models, unreadable);
  let updated = 0;
  for (const [rel, model] of models) {
    const text = strippedMarking(model?.contentMarking?.text, decisions[rel] ?? null);
    if (!text) continue;
    model.contentMarking.text = text;
    await ctx.writeJson(rel, model);
    updated += 1;
  }
  ctx.log(
    `Removed iHub detector fields from ${updated} model(s), ${unreadable.length} unreadable skipped`
  );
}

async function stripPlatform(ctx) {
  if (!(await ctx.fileExists('config/platform.json'))) return;
  const platform = await ctx.readJson('config/platform.json');
  const watermark = platform?.provenance?.watermark;
  if (!watermark || !('gatewayUrl' in watermark || 'gatewayCredentialRef' in watermark)) return;
  ctx.removeKey(platform, 'provenance.watermark.gatewayUrl');
  ctx.removeKey(platform, 'provenance.watermark.gatewayCredentialRef');
  await ctx.writeJson('config/platform.json', platform);
  ctx.log('Removed provenance.watermark.gatewayUrl and gatewayCredentialRef');
}

export async function up(ctx) {
  await deleteStoreFiles(ctx);
  await stripModels(ctx);
  await stripPlatform(ctx);
}
