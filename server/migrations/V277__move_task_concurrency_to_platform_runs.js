// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V277 — the concurrency of scheduled runs moves to `platform.runs`
 *
 * Every run limit is in one block, `platform.runs` (docs/usage-limits.md).
 * How many scheduled runs execute at once was set in `platform.scheduledTasks`;
 * it is now the unattended pool of that block:
 *
 *   scheduledTasks.maxConcurrentRuns         → runs.unattended.maxConcurrent
 *   scheduledTasks.maxConcurrentRunsPerUser  → runs.unattended.maxConcurrentPerUser
 *
 * A value is copied one to one, only where the target is not set yet: a value
 * an admin already put under `runs.unattended` wins. Then both old keys are
 * removed, so an admin who edits them later is not misled by a key nothing
 * reads. Every other key of `scheduledTasks` (`maxRunMinutes` among them)
 * stays where it is.
 *
 * A hand-edited file is handled as it is: a value is copied whatever it holds
 * (the server clamps it when it reads it, as it did before), a missing
 * `scheduledTasks` or `runs` block is fine, and a `runs` or
 * `runs.unattended` that is not an object is left alone with a warning — the
 * old keys then stay, since there is nowhere safe to put them.
 *
 * Idempotent: once the old keys are gone, nothing is written. Self-contained:
 * no application module is imported (see `server/migrations/README.md`).
 */

export const version = '277';
export const description = 'move_task_concurrency_to_platform_runs';

const PLATFORM_FILE = 'config/platform.json';

/** Old key in `scheduledTasks` → new key in `runs.unattended`. */
const MOVES = Object.freeze([
  ['maxConcurrentRuns', 'maxConcurrent'],
  ['maxConcurrentRunsPerUser', 'maxConcurrentPerUser']
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function precondition(ctx) {
  return ctx.fileExists(PLATFORM_FILE);
}

/**
 * The platform config with the two keys moved.
 *
 * @param {Object} platform - `config/platform.json` (changed in place)
 * @returns {{changed: boolean, notes: string[], warnings: string[]}}
 */
export function moveTaskConcurrency(platform) {
  const notes = [];
  const warnings = [];
  if (!isPlainObject(platform)) return { changed: false, notes, warnings };
  const tasks = platform.scheduledTasks;
  if (!isPlainObject(tasks)) return { changed: false, notes, warnings };
  const present = MOVES.filter(([from]) => Object.hasOwn(tasks, from));
  if (present.length === 0) return { changed: false, notes, warnings };

  if (platform.runs !== undefined && !isPlainObject(platform.runs)) {
    warnings.push('runs is not an object; scheduledTasks concurrency keys left in place');
    return { changed: false, notes, warnings };
  }
  const runs = platform.runs ?? {};
  if (runs.unattended !== undefined && !isPlainObject(runs.unattended)) {
    warnings.push(
      'runs.unattended is not an object; scheduledTasks concurrency keys left in place'
    );
    return { changed: false, notes, warnings };
  }
  const unattended = runs.unattended ?? {};

  for (const [from, to] of present) {
    const value = tasks[from];
    if (Object.hasOwn(unattended, to)) {
      notes.push(`scheduledTasks.${from} removed; runs.unattended.${to} was already set`);
    } else if (value === null || value === undefined) {
      notes.push(`scheduledTasks.${from} removed (it was empty)`);
    } else {
      unattended[to] = value;
      notes.push(`scheduledTasks.${from} moved to runs.unattended.${to}`);
    }
    delete tasks[from];
  }
  runs.unattended = unattended;
  platform.runs = runs;
  return { changed: true, notes, warnings };
}

export async function up(ctx) {
  const platform = await ctx.readJson(PLATFORM_FILE);
  const { changed, notes, warnings } = moveTaskConcurrency(platform);
  for (const warning of warnings) ctx.warn(warning);
  if (!changed) return;
  await ctx.writeJson(PLATFORM_FILE, platform);
  for (const note of notes) ctx.log(note);
}
