// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Seeds an installation's contents directory from `server/defaults`.
 *
 * This is the one part of the configuration plumbing that stays on raw `fs`,
 * for the same reason the bootstrap read of `platform.json` does: it runs
 * inside `prepareContents()`, before the migration runner and long before
 * `bootstrapStorage()`, so there is no storage provider to write through —
 * and the files it copies may be the very `platform.json` the provider is
 * configured from.
 *
 * Its shape is wrong for a document store besides. It walks two directory
 * trees and copies whatever it finds — markdown sources, JSX renderers,
 * nested skill packages, images — comparing raw bytes rather than parsed
 * JSON, and it must not rewrite a file whose content already matches. A
 * document API addresses one JSON document at a time and cannot express
 * that. See the exclusion list in `docs/storage.md`.
 *
 * @module utils/setupUtils
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { getRootDir } from '../pathUtils.js';
import logger from './logger.js';
import { getContentsPath } from './contentsPath.js';
import { importEnvironmentOnFirstStart } from './firstStartEnvironment.js';
import { ensureDemoAccountPasswords } from './demoAccountPasswords.js';

/**
 * The tool files of iHub's own features, retired from `contents/tools/` by
 * migrations V195 (`read_url`), V199 and V202. They are read in place
 * (`services/tools/shippedToolDefinitions.js`): by the iHub integration
 * (`ask_user`, the scheduled-task tools), by the platform tools of workflows,
 * agents and the web search feature (the page reader `read_url`), and by the
 * project knowledge tools. A copy seeded into
 * `contents/tools/` would take the place of the shipped definition again on
 * every start after the migration removed it. Paths relative to
 * server/defaults.
 */
export const RETIRED_IHUB_TOOL_FILES = Object.freeze(
  [
    'ask_user',
    'create_task',
    'delete_scheduled_task',
    'evidence',
    'get_task_run',
    'knowledge',
    'list_scheduled_tasks',
    'list_task_runs',
    'list_tasks',
    'mark_task_done',
    'read_inbox',
    'read_memory',
    'read_url',
    'run_scheduled_task_now',
    'schedule_task',
    'update_scheduled_task',
    'write_artifact',
    'write_inbox',
    'write_memory'
  ].map(id => `tools/${id}.json`)
);

/**
 * Tool files of iHub's own features that were never in `contents/tools/` and
 * are read in place from the start: the chat context tools
 * (`services/chat/chatContextTools.js`), the `delegate` tool of sub-agents
 * (`services/delegation/delegateTools.js`), the follow-up tools
 * (`services/followups/followUpTools.js`), the tools of agent chats
 * (`services/agents/agentTools.js`) and of planned mode
 * (`services/agents/planTools.js`). Paths relative to server/defaults.
 */
export const IN_PLACE_IHUB_TOOL_FILES = Object.freeze(
  [
    'cancel_followup',
    'cancel_sub_agent',
    'chat_artifacts',
    'chat_files',
    'chat_handoff',
    'chat_sources',
    'chat_workflows',
    'check_sub_agent',
    'delegate',
    'finish_run',
    'list_sub_agents',
    'notes_write',
    'notify_user',
    'plan_close_step',
    'plan_set',
    'read_chat',
    'schedule_followup',
    'search_chats',
    'todo_write'
  ].map(id => `tools/${id}.json`)
);

/**
 * Shipped defaults that are never seeded into contents: plaintext files that
 * only exist to be imported into an admin project (the FAQ, the meeting
 * knowledge base, the consolidated documentation). The startup import
 * (`services/projects/projectImport.js`) reads them straight from
 * `server/defaults/` when no installation copy exists, and deletes an
 * installation copy once it is imported, so no plaintext outlives the
 * import. Seeding them would put that plaintext back into `contents/` on
 * every start. Paths are relative to server/defaults; an entry ending in `/`
 * excludes a whole directory.
 */
// `integration-definitions/` are shipped catalog entries the IntegrationRegistry
// reads in place; a copy under contents/ would shadow every later update.
// `tools/iFinder.json` (V192) and `config/mcpServers.json` (V193) are retired:
// the iFinder built-in and the installed MCP integrations own them now. Both
// files are kept only for the older migrations that read them. iHub's own
// tool files ({@link RETIRED_IHUB_TOOL_FILES}, {@link IN_PLACE_IHUB_TOOL_FILES}) are
// read in place by the server.
export const IMPORT_ONLY_DEFAULT_FILES = [
  'sources/',
  'integration-definitions/',
  'tools/iFinder.json',
  ...RETIRED_IHUB_TOOL_FILES,
  ...IN_PLACE_IHUB_TOOL_FILES,
  'config/mcpServers.json',
  // Shipped guardrail evaluation sets are read in place from server/defaults.
  'guardrail-eval/'
];

/**
 * Whether a path relative to server/defaults falls under an import-only entry.
 * @param {string} relPath - Posix path relative to server/defaults
 * @returns {boolean}
 */
function isImportOnlyDefault(relPath) {
  return IMPORT_ONLY_DEFAULT_FILES.some(entry =>
    entry.endsWith('/') ? `${relPath}/`.startsWith(entry) : relPath === entry
  );
}

/**
 * Recursively copies files and directories from source to destination,
 * but only if they don't already exist at the destination. Import-only
 * defaults ({@link IMPORT_ONLY_DEFAULT_FILES}) are skipped.
 * @param {string} src - Source directory path
 * @param {string} dest - Destination directory path
 * @param {number} copiedCount - Running count of copied items (for logging)
 * @param {string} relDir - Posix path of `src` relative to the defaults root
 * @param {Set<string>} [skip] - Posix paths relative to the defaults root not to copy
 * @returns {Promise<number>} Number of items copied
 */
async function copyMissingFiles(src, dest, copiedCount = 0, relDir = '', skip = new Set()) {
  try {
    // Ensure destination directory exists
    await fs.mkdir(dest, { recursive: true });

    const entries = await fs.readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      // Skip hidden files and directories (starting with a dot)
      if (entry.name.startsWith('.')) {
        continue;
      }

      // Skip filesystem-specific files and directories
      const skipNames = [
        'lost+found', // Linux filesystem recovery directory
        'Thumbs.db', // Windows thumbnail cache
        'desktop.ini', // Windows folder customization
        '$RECYCLE.BIN', // Windows recycle bin
        'System Volume Information' // Windows system folder
      ];

      if (skipNames.includes(entry.name)) {
        continue;
      }

      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isImportOnlyDefault(relPath) || skip.has(relPath)) {
        continue;
      }

      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        // Recursively process subdirectories
        copiedCount = await copyMissingFiles(srcPath, destPath, copiedCount, relPath, skip);
      } else {
        // Check if file already exists at destination
        try {
          await fs.stat(destPath);
          // File exists, skip copying
          logger.debug('Skipping existing file', {
            component: 'Setup',
            file: path.relative(dest, destPath)
          });
        } catch (error) {
          if (error.code === 'ENOENT') {
            // File doesn't exist, copy it
            await fs.copyFile(srcPath, destPath);
            copiedCount++;
            logger.info('Copied file', { component: 'Setup', file: path.relative(dest, destPath) });
          } else {
            throw error;
          }
        }
      }
    }

    return copiedCount;
  } catch (error) {
    logger.error('Error copying missing files', { component: 'Setup', src, dest, error });
    throw error;
  }
}

/**
 * Copies missing default configuration files from server/defaults to the contents directory
 * Only copies files that don't already exist in the destination
 * @param {Object} [options]
 * @param {string} [options.defaultsPath] - Absolute path of the defaults directory
 * @param {string} [options.contentsPath] - Absolute path of the contents directory
 * @param {string[]} [options.skip] - Posix paths relative to the defaults directory not to copy
 * @returns {Promise<boolean>} True if any files were copied
 */
export async function copyDefaultConfiguration({
  defaultsPath: defaultConfigPath = path.join(getRootDir(), 'server', 'defaults'),
  contentsPath = getContentsPath(),
  skip = []
} = {}) {
  try {
    // Check if default config directory exists
    try {
      await fs.stat(defaultConfigPath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        logger.warn('Default configuration directory not found', {
          component: 'Setup',
          defaultConfigPath
        });
        return false;
      }
      throw error;
    }

    logger.info('Copying missing default configuration files', {
      component: 'Setup',
      defaultConfigPath,
      contentsPath
    });

    // Copy only missing files and directories
    const copiedCount = await copyMissingFiles(
      defaultConfigPath,
      contentsPath,
      0,
      '',
      new Set(skip)
    );

    if (copiedCount > 0) {
      logger.info('Default configuration files copied successfully', {
        component: 'Setup',
        count: copiedCount
      });
      return true;
    } else {
      logger.info('All default configuration files already exist, no files copied', {
        component: 'Setup'
      });
      return false;
    }
  } catch (error) {
    logger.error('Failed to copy default configuration', { component: 'Setup', error });
    throw error;
  }
}

/**
 * Default files whose shipped copy is authoritative: unlike ordinary defaults,
 * which are copied once and then belong to the installation, these are
 * overwritten in contents whenever the shipped default differs, so generated
 * or vendor-maintained content is never left stale after an upgrade. Paths
 * are relative to both server/defaults and the contents directory; an entry
 * ending in `/` is a directory whose files are all managed (recursively).
 *
 * - `skills/ifinder-search/` — the shipped iFinder search skill. Its guidance
 *   moves with the iFinder tools and the search app prompt in the same
 *   release, so an installation must not keep an older copy. Customize it by
 *   copying it under another skill id, not by editing it in place.
 *
 * The consolidated documentation (`sources/ihub-documentation.md`) is no
 * longer copied: the `ihub-documentation` admin project imports it from the
 * shipped defaults whenever it changes (`services/projects/projectImport.js`),
 * and it is an import-only default ({@link IMPORT_ONLY_DEFAULT_FILES}).
 */
export const MANAGED_DEFAULT_FILES = ['skills/ifinder-search/'];

/**
 * Files under `dir`, recursively, as paths relative to `dir` (posix separators).
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function listFilesRecursive(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const nested = await listFilesRecursive(path.join(dir, entry.name));
      files.push(...nested.map(f => `${entry.name}/${f}`));
    } else if (entry.isFile()) {
      files.push(entry.name);
    }
  }
  return files;
}

/**
 * The managed entries expanded to individual files: a directory entry becomes
 * every file the shipped default holds under it.
 * @param {string} defaultsPath - Absolute path of server/defaults
 * @param {string[]} entries - Managed paths (files, or directories ending in `/`)
 * @returns {Promise<string[]>} Relative file paths, in order
 */
export async function expandManagedDefaultFiles(defaultsPath, entries = MANAGED_DEFAULT_FILES) {
  const files = [];
  for (const entry of entries) {
    if (!entry.endsWith('/')) {
      files.push(entry);
      continue;
    }
    const dir = path.join(defaultsPath, entry);
    try {
      const nested = await listFilesRecursive(dir);
      files.push(...nested.map(f => path.posix.join(entry, f)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      logger.warn('Managed default directory not found in defaults, skipping refresh', {
        component: 'Setup',
        directory: entry
      });
    }
  }
  return files;
}

/**
 * Refreshes managed default files into the contents directory.
 * Overwrites only when the content differs to avoid needless writes (and to
 * keep the filesystem source cache, which is keyed on mtime, from churning).
 * Missing source files (e.g. a dev checkout where docs were never exported)
 * are skipped with a warning.
 * @param {Object} [options]
 * @param {string} [options.defaultsPath] - Absolute path of the defaults directory
 * @param {string} [options.contentsPath] - Absolute path of the contents directory
 * @param {string[]} [options.entries] - Managed paths to refresh
 * @returns {Promise<number>} Number of files refreshed
 */
export async function syncManagedDefaultFiles({
  defaultsPath = path.join(getRootDir(), 'server', 'defaults'),
  contentsPath = getContentsPath(),
  entries = MANAGED_DEFAULT_FILES
} = {}) {
  let updated = 0;

  for (const relPath of await expandManagedDefaultFiles(defaultsPath, entries)) {
    const srcPath = path.join(defaultsPath, relPath);
    const destPath = path.join(contentsPath, relPath);

    try {
      const srcContent = await fs.readFile(srcPath);

      let destContent = null;
      try {
        destContent = await fs.readFile(destPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }

      if (destContent && srcContent.equals(destContent)) {
        continue; // Already up to date
      }

      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, srcContent);
      updated++;
      logger.info('Refreshed managed default file', { component: 'Setup', file: relPath });
    } catch (error) {
      if (error.code === 'ENOENT') {
        logger.warn('Managed default file not found in defaults, skipping refresh', {
          component: 'Setup',
          file: relPath
        });
        continue;
      }
      logger.error('Failed to refresh managed default file', {
        component: 'Setup',
        file: relPath,
        error
      });
    }
  }

  return updated;
}

let freshlySeeded = false;
let createdFromDefaults = false;
let guardrailsUpdatePending = false;

/**
 * Carries the pending state from the cluster primary, which runs the setup,
 * to its workers (set before they are forked, see startup/primary.js).
 */
export const GUARDRAILS_UPDATE_PENDING_ENV = 'IHUB_GUARDRAILS_UPDATE_PENDING';

/**
 * Entries a new, empty volume or folder can hold that belong to no installation.
 * `run-boots` holds the boot record a start writes before the setup runs
 * (`services/run/jobs/processRegister.js`).
 */
const NOT_INSTALLATION_ENTRIES = new Set([
  'lost+found',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  'run-boots'
]);

/**
 * Whether `dir` is missing or holds nothing of an installation. Empty
 * subdirectories count as nothing: Docker mounts `contents/data` and
 * `contents/uploads` as volumes of their own, which appear as empty
 * directories on a new installation. A volume that holds files from an
 * earlier installation makes the directory non-empty.
 * @param {string} dir
 * @returns {Promise<boolean>}
 */
async function isEmptyDirectory(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    return error.code === 'ENOENT';
  }
  for (const entry of entries) {
    if (NOT_INSTALLATION_ENTRIES.has(entry.name)) continue;
    if (!entry.isDirectory() || !(await isEmptyDirectory(path.join(dir, entry.name)))) {
      return false;
    }
  }
  return true;
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** The guardrails file, relative to the contents directory. */
const GUARDRAILS_FILE = path.join('config', 'guardrails.json');

/** Shipped guardrails that only new installations start with switched on. */
export const NEW_INSTALLATION_ONLY_GUARDRAILS = ['installation-secrets'];

/** The ids of {@link NEW_INSTALLATION_ONLY_GUARDRAILS} in `config`, switched off in place. */
function switchOffIn(config) {
  const switchedOff = [];
  for (const guardrail of config.guardrails || []) {
    if (NEW_INSTALLATION_ONLY_GUARDRAILS.includes(guardrail.id) && guardrail.enabled) {
      guardrail.enabled = false;
      switchedOff.push(guardrail.id);
    }
  }
  return switchedOff;
}

/**
 * An existing installation that gets the guardrails file on this update gets
 * it with the guardrails of {@link NEW_INSTALLATION_ONLY_GUARDRAILS} switched
 * off: a guardrail that blocks must not appear on its own after an update. A
 * new installation keeps the shipped file as it is.
 *
 * The adjusted file is written before the defaults are copied, to a temporary
 * file that is then renamed: the file appears whole and already adjusted, or
 * not at all. A start that fails here leaves no file, so the next start tries
 * again; an admin's file is never touched, because this runs only when none
 * exists.
 *
 * @param {Object} [options]
 * @param {string} [options.contentsPath] - Absolute path of the contents directory
 * @param {string} [options.defaultsPath] - Absolute path of the defaults directory
 * @returns {Promise<string[]>} The ids switched off
 */
export async function installGuardrailsForUpdate({
  contentsPath = getContentsPath(),
  defaultsPath = path.join(getRootDir(), 'server', 'defaults')
} = {}) {
  const source = path.join(defaultsPath, 'config', 'guardrails.json');
  const target = path.join(contentsPath, GUARDRAILS_FILE);
  const config = JSON.parse(await fs.readFile(source, 'utf8'));
  const switchedOff = switchOffIn(config);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`);
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  if (switchedOff.length > 0) {
    logger.info('Guardrails added by this update start switched off', {
      component: 'Setup',
      guardrails: switchedOff
    });
  }
  return switchedOff;
}

/**
 * Whether the last performInitialSetup() could not write the guardrails file
 * that an update brings. A missing guardrails file then means "not installed
 * yet", not "lost": its guardrails stay off as an update installs them.
 * @returns {boolean}
 */
export function isGuardrailsUpdatePending() {
  // A cluster worker runs no setup: it learns it from the primary's environment.
  return guardrailsUpdatePending || process.env[GUARDRAILS_UPDATE_PENDING_ENV] === '1';
}

/**
 * Whether the last performInitialSetup() found no platform.json, i.e. seeded the
 * contents directory from server/defaults. False when it has not run.
 * @returns {boolean}
 */
export function wasContentsFreshlySeeded() {
  return freshlySeeded;
}

/**
 * Whether the last performInitialSetup() created the contents directory from
 * server/defaults alone: the directory was missing or empty before it ran.
 * Stricter than {@link wasContentsFreshlySeeded}: a contents directory that
 * already held files (apps or groups copied in from an older installation,
 * say) has to be migrated, even without a platform.json. False when it has
 * not run.
 * @returns {boolean}
 */
export function wasContentsCreatedFromDefaults() {
  return createdFromDefaults;
}

/**
 * Performs initial setup by copying any missing default configuration files
 * This function should be called during server startup
 * @returns {Promise<boolean>} True if any files were copied
 */
export async function performInitialSetup() {
  try {
    // Whether this start creates the installation: no platform.json yet. The
    // migration runner records such an install at its baseline instead of
    // treating an old contents directory as fresh.
    freshlySeeded = !(await pathExists(path.join(getContentsPath(), 'config', 'platform.json')));
    createdFromDefaults = await isEmptyDirectory(getContentsPath());
    logger.info('Checking for missing default configuration files', { component: 'Setup' });

    // An update brings the guardrails file: its blocking guardrails start
    // off. Written before the copy, so the copy finds it and leaves it alone.
    const hadGuardrails = await pathExists(path.join(getContentsPath(), GUARDRAILS_FILE));
    let guardrailsInstalled = false;
    guardrailsUpdatePending = false;
    delete process.env[GUARDRAILS_UPDATE_PENDING_ENV];
    if (!freshlySeeded && !hadGuardrails) {
      try {
        await installGuardrailsForUpdate();
        guardrailsInstalled = true;
      } catch (error) {
        // Until a start writes the file, the missing file must not fall back
        // to the shipped secrets guardrail, which blocks (configCache).
        guardrailsUpdatePending = true;
        process.env[GUARDRAILS_UPDATE_PENDING_ENV] = '1';
        logger.error('Could not add the guardrails of this update; the next start tries again', {
          component: 'Setup',
          error: error.code || error.name
        });
      }
    }

    const filesCopied =
      (await copyDefaultConfiguration({
        skip: [
          // It switches features on for a new installation. Without the file every
          // feature of an existing one stays at its own default.
          ...(createdFromDefaults ? [] : ['config/features.json']),
          // A failed adjustment must not be replaced by the shipped file, whose
          // secrets guardrail blocks: without a file the next start tries again.
          ...(!freshlySeeded && !hadGuardrails && !guardrailsInstalled
            ? ['config/guardrails.json']
            : [])
        ]
      })) || guardrailsInstalled;

    // A new installation runs no migration, so the environment variables
    // migrations used to fold into the configuration are applied here.
    if (createdFromDefaults) await importEnvironmentOnFirstStart();

    // The demo accounts ship without a password; a new installation gets its own.
    // A users file that cannot be written (a read-only mount) leaves them
    // without one: nobody can sign in with them, and the start goes on.
    try {
      await ensureDemoAccountPasswords();
    } catch (error) {
      logger.error('Could not set passwords for the demo accounts', {
        component: 'Setup',
        error: error.code || error.name
      });
    }

    if (filesCopied) {
      logger.info('Initial setup completed - missing default files have been copied', {
        component: 'Setup'
      });
    } else {
      logger.info('All default configuration files already exist, no setup needed', {
        component: 'Setup'
      });
    }

    // Always keep build-managed (generated) default files in sync, even when
    // the contents directory already exists from a previous run.
    const refreshed = await syncManagedDefaultFiles();
    if (refreshed > 0) {
      logger.info('Refreshed build-managed default files', {
        component: 'Setup',
        count: refreshed
      });
    }

    return filesCopied;
  } catch (error) {
    // A half-seeded directory is not one the migrations may skip.
    createdFromDefaults = false;
    logger.error('Error during initial setup', { component: 'Setup', error });
    throw error;
  }
}
