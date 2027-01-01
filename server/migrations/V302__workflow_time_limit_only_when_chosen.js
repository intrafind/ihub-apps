// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The time limit of a workflow (`config.maxExecutionTime`) now stops a run.
 * Until now only a chat kept to it, and saving a workflow in the admin area
 * wrote the default of 5 minutes into the file without anybody choosing it.
 * Exactly that value goes, so no workflow gets a limit it never had; without a
 * value a chat still waits 5 minutes. Any other value was chosen and stays.
 */
export const version = '302';
export const description = 'workflow_time_limit_only_when_chosen';

/** The value a save wrote by itself. */
const WRITTEN_DEFAULT_MS = 300000;

export async function up(ctx) {
  for (const file of await ctx.listFiles('workflows', '*.json')) {
    const path = `workflows/${file}`;
    let workflow;
    try {
      workflow = await ctx.readJson(path);
    } catch {
      ctx.warn(`Skipped ${path}: it is not readable JSON`);
      continue;
    }
    if (workflow?.config?.maxExecutionTime !== WRITTEN_DEFAULT_MS) continue;
    ctx.removeKey(workflow, 'config.maxExecutionTime');
    await ctx.writeJson(path, workflow);
    ctx.log(`Removed the time limit of 5 minutes nobody chose from ${path}`);
  }
}
