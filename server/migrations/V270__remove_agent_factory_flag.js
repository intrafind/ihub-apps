// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V270 — remove the `agentFactory` feature flag
 *
 * The Agent Factory is removed, and with it its switch in Admin → Features.
 * A stored `agentFactory` value did nothing any more, but it stayed in
 * `config/features.json`: V042 writes it on every installation, a fresh one
 * too. This migration removes it from `config/features.json`, and a stale
 * `features.agentFactory` from `config/platform.json`.
 *
 * Not touched: agent profiles, memory files, inboxes, artifacts and runs (see
 * docs/agents.md, "Stored files"), and apps: an app that lists `agentFactory`
 * under `requiredFeatures` was already hidden, because an id the feature
 * registry does not know counts as off.
 *
 * Idempotent: when no file names the flag, nothing is written. Missing files
 * are skipped. Self-contained: no application module is imported (see
 * `server/migrations/README.md`).
 */

export const version = '270';
export const description = 'remove_agent_factory_flag';

const FEATURES_FILE = 'config/features.json';
const PLATFORM_FILE = 'config/platform.json';
const FEATURE_ID = 'agentFactory';

export async function precondition(ctx) {
  return (await ctx.fileExists(FEATURES_FILE)) || (await ctx.fileExists(PLATFORM_FILE));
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

export async function up(ctx) {
  await removeFlag(ctx, FEATURES_FILE, config => config);
  await removeFlag(ctx, PLATFORM_FILE, config => config?.features);
}
