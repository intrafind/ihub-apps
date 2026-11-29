// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V269 — remove "apps as tools" from chat
 *
 * A chat app can no longer offer other apps to its model as tools
 * (`app__<appId>`). The setting that chose them and the feature flag that
 * switched them on are gone.
 *
 * What this migration changes:
 *
 * - **Features.** `appAsTool` is removed from `config/features.json`, and a
 *   stale `features.appAsTool` from `config/platform.json`.
 * - **Apps.** The list `apps` (the apps an app could call as tools) is
 *   removed from every app file. Nothing replaces it. An app that listed
 *   `appAsTool` under `requiredFeatures` loses that entry, and
 *   `requiredFeatures` with it when nothing else is listed. Such an app was
 *   hidden from users while the feature was off; if `features.json` did not
 *   have `appAsTool: true`, the app is also disabled (`enabled: false`), so
 *   that the upgrade does not make it visible. An admin can enable it again.
 *
 * Not touched: agent profiles (`apps` of an Agent Factory profile is its own
 * setting), and MCP / A2A, which keep offering apps to external clients.
 *
 * Idempotent: when nothing names the feature or the list any more, nothing is
 * written. Missing files are skipped. Self-contained: no application module is
 * imported (see `server/migrations/README.md`).
 */

export const version = '269';
export const description = 'remove_app_as_tool';

const FEATURES_FILE = 'config/features.json';
const PLATFORM_FILE = 'config/platform.json';
const FEATURE_ID = 'appAsTool';

export async function precondition(ctx) {
  if (await ctx.fileExists(FEATURES_FILE)) return true;
  if (await ctx.fileExists(PLATFORM_FILE)) return true;
  return (await ctx.listFiles('apps', '*.json')).length > 0;
}

/**
 * An app without the app-as-tool list and without `appAsTool` among its
 * required features; disabled when it required the feature and the feature
 * was off.
 *
 * @param {object} app
 * @param {object} [options]
 * @param {boolean} [options.featureWasOn] - whether `appAsTool` was on before the removal
 * @returns {{ app: object, changes: string[] }} `changes` empty when nothing changed
 */
export function migrateApp(app, { featureWasOn = false } = {}) {
  if (!app || typeof app !== 'object' || Array.isArray(app)) return { app, changes: [] };
  const next = { ...app };
  const changes = [];

  if (Object.hasOwn(next, 'apps')) {
    delete next.apps;
    changes.push('apps (apps as tools) removed');
  }

  if (Array.isArray(next.requiredFeatures) && next.requiredFeatures.includes(FEATURE_ID)) {
    const kept = next.requiredFeatures.filter(id => id !== FEATURE_ID);
    if (kept.length) next.requiredFeatures = kept;
    else delete next.requiredFeatures;
    changes.push(`requiredFeatures entry "${FEATURE_ID}" removed`);
    if (!featureWasOn && next.enabled !== false) {
      next.enabled = false;
      changes.push(`disabled: it required "${FEATURE_ID}", which was off, so it stays hidden`);
    }
  }

  return { app: changes.length ? next : app, changes };
}

async function removeFlag(ctx, file, holder) {
  if (!(await ctx.fileExists(file))) return;
  const config = await ctx.readJson(file);
  const flags = holder(config);
  if (!flags || typeof flags !== 'object' || !Object.hasOwn(flags, FEATURE_ID)) return;
  delete flags[FEATURE_ID];
  await ctx.writeJson(file, config);
  ctx.log(`${file}: feature "${FEATURE_ID}" removed`);
}

/** Whether `appAsTool` was on (features.json holds the canonical flags; off by default). */
async function readFeatureWasOn(ctx) {
  if (!(await ctx.fileExists(FEATURES_FILE))) return false;
  try {
    return (await ctx.readJson(FEATURES_FILE))?.[FEATURE_ID] === true;
  } catch {
    return false;
  }
}

async function migrateApps(ctx, featureWasOn) {
  const files = await ctx.listFiles('apps', '*.json');
  for (const file of files) {
    const rel = `apps/${file}`;
    let app;
    try {
      app = await ctx.readJson(rel);
    } catch (error) {
      ctx.warn(`${rel} could not be read and is left as it is: ${error.message}`);
      continue;
    }
    const { app: next, changes } = migrateApp(app, { featureWasOn });
    if (!changes.length) continue;
    await ctx.writeJson(rel, next);
    ctx.log(`${rel}: ${changes.join('; ')}`);
  }
}

export async function up(ctx) {
  // Read before the flag is removed: apps that required it keep its effect.
  const featureWasOn = await readFeatureWasOn(ctx);
  await removeFlag(ctx, FEATURES_FILE, config => config);
  await removeFlag(ctx, PLATFORM_FILE, config => config?.features);
  await migrateApps(ctx, featureWasOn);
}
