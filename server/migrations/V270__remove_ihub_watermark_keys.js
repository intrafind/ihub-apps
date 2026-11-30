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

export async function precondition(ctx) {
  return (
    (await ctx.fileExists('config/watermark-keys.json')) ||
    (await ctx.fileExists('config/eu-ai-act-self-tests.json')) ||
    (await ctx.fileExists('config/platform.json')) ||
    (await ctx.listFiles('models', '*.json')).length > 0
  );
}

/** The model's text marking without the removed fields, or null when nothing changes. */
function strippedMarking(text) {
  if (!text || typeof text !== 'object') return null;
  const present = REMOVED_MARKING_FIELDS.filter(field => field in text);
  // A detector URL of iHub's own contract (key held by iHub) is no image endpoint.
  if (text.by === 'ihub' && text.detectorUrl && text.keyHolder !== 'model') {
    present.push('detectorUrl');
  }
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

async function stripModels(ctx) {
  let updated = 0;
  let skipped = 0;
  // One file after the other: the migration context writes atomically, not in parallel.
  for (const file of await ctx.listFiles('models', '*.json')) {
    const rel = `models/${file}`;
    let model;
    try {
      model = await ctx.readJson(rel);
    } catch {
      skipped += 1;
      continue;
    }
    const text = strippedMarking(model?.contentMarking?.text);
    if (!text) continue;
    model.contentMarking.text = text;
    await ctx.writeJson(rel, model);
    updated += 1;
  }
  ctx.log(`Removed iHub detector fields from ${updated} model(s), ${skipped} unreadable skipped`);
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
