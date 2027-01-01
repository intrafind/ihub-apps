// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a backup is made of: the parts of `contents/` an admin can include or leave out.
 *
 * Every file belongs to exactly one section, decided here from its path. The archive
 * records its sections (`backup-metadata.json`), and an import replaces those and leaves
 * the others on the server as they are.
 *
 * The rule for a path nobody thought of: it is `content`, the section only the governance
 * group may export. A new store or folder is therefore never handed out by accident; it is
 * moved to another section here on purpose.
 *
 * @module services/backup/backupSections
 */
import path from 'node:path';
import config from '../../config.js';
import configCache from '../../configCache.js';
import { getContentsPath, localUsersFile } from '../../utils/contentsPath.js';
import { locateConfigFile } from '../../utils/configFileLocation.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { BLOB_DIR } from '../../storage/providers/filesystem/FilesystemBlobStore.js';
import { resolveFilesystemBaseDir } from '../../storage/providers/filesystem/FilesystemStorageProvider.js';

/** The sections, in the order they are shown. */
export const BACKUP_SECTIONS = Object.freeze([
  /** Settings, groups, apps, models, prompts, pages, skills, workflows, looks. */
  'configuration',
  /** The user accounts: names, groups, password hashes, last active days. */
  'users',
  /** The encryption key, the sign-in keys and the key behind pseudonyms. */
  'keys',
  /** Usage figures, the audit log and the history of settings changes. */
  'logs',
  /** What people wrote and made: chats, runs, files, projects, personal apps, memory. */
  'content'
]);

/** The sections that hold what other people wrote. */
export const GOVERNANCE_SECTIONS = Object.freeze(['content']);

/** Entries of the data directory that are figures and logs, not content. */
const LOG_ENTRIES = new Set([
  'audit-log',
  'change-history',
  'guardrail-events',
  'integration-action-usage',
  'quota-usage.json',
  'usage-daily',
  'usage-events',
  'usage-monthly'
]);

/** Entries of the data directory that go with the accounts: when each was last active. */
const USER_ENTRIES = new Set([RUNTIME_NAMESPACES.userActivity]);

/** Entries of the data directory that belong to the installation itself. */
const CONFIGURATION_ENTRIES = new Set([
  '.gitkeep',
  'entity-models',
  'installed-version.json',
  // The fonts an admin uploaded, with their files.
  RUNTIME_NAMESPACES.fonts,
  `${BLOB_DIR}/${BLOB_NAMESPACES.fontFiles}`
]);

/**
 * The top-level folders an admin writes. `agents` and `uploads` are here for a part of what
 * they hold (`sectionOf`).
 */
const CONFIGURATION_FOLDERS = new Set([
  'agent-templates',
  'agents',
  'apps',
  'config',
  'document-templates',
  'integration-definitions',
  'integrations',
  'locales',
  'models',
  'pages',
  'projects',
  'prompts',
  'renderers',
  'skills',
  'sources',
  'tools',
  'uploads',
  'workflows'
]);

/** Hidden entries at the top that go with the configuration, not with the keys. */
const CONFIGURATION_DOTFILES = /^\.(migration|gitkeep$|gitignore$)/;

/**
 * Where the data directories and the user file are, relative to `contents/`. All can be
 * moved. The stores do not agree on one data directory: some follow `DATA_DIR`, the chat
 * store has a setting of its own (`storage.filesystem`), and others always use `data`.
 *
 * @returns {{dataDirs: string[], usersFile: string}} `/`-separated
 */
export function backupLayout() {
  const root = getContentsPath();
  const below = target => path.relative(root, target).split(path.sep).join('/');
  const platform = configCache.getPlatform();
  const { relPath } = locateConfigFile(localUsersFile(platform?.localAuth));
  const dataDirs = [
    getContentsPath('data'),
    getContentsPath(config.DATA_DIR || 'data'),
    resolveFilesystemBaseDir(platform?.storage?.filesystem)
  ].map(below);
  return {
    // One outside `contents/` is in no backup. One that is `contents/` itself needs no
    // entry: a folder that is not configuration is content anyway.
    dataDirs: [...new Set(dataDirs)].filter(dir => dir && dir !== '..' && !dir.startsWith('../')),
    // Outside `contents/` it is in no backup.
    usersFile: relPath ?? 'config/users.json'
  };
}

/**
 * The section of one file or folder.
 *
 * @param {string} relativePath - Below `contents/`, `/`-separated
 * @param {{dataDirs?: string[], usersFile?: string}} [layout]
 * @returns {string} One of {@link BACKUP_SECTIONS}
 */
export function sectionOf(
  relativePath,
  { dataDirs = ['data'], usersFile = 'config/users.json' } = {}
) {
  if (relativePath === usersFile || relativePath === 'config/users.json') return 'users';
  // The innermost one, when one data directory is inside another.
  const dataDir = dataDirs
    .filter(dir => relativePath.startsWith(`${dir}/`))
    .toSorted((a, b) => b.length - a.length)[0];
  if (dataDir) {
    const [first, second] = relativePath.slice(dataDir.length + 1).split('/');
    // The files of all stores are in one folder, with one folder below it per store.
    const entry = first === BLOB_DIR ? `${first}/${second}` : first;
    if (LOG_ENTRIES.has(entry)) return 'logs';
    if (USER_ENTRIES.has(entry)) return 'users';
    return CONFIGURATION_ENTRIES.has(entry) ? 'configuration' : 'content';
  }
  const [top, ...below] = relativePath.split('/');
  if (top.startsWith('.')) return CONFIGURATION_DOTFILES.test(top) ? 'configuration' : 'keys';
  // The look of the platform is configuration; anything else uploaded is somebody's file.
  if (top === 'uploads' && below.length > 0 && below[0] !== 'assets') return 'content';
  // What agents remember about people, next to the agent profiles an admin writes.
  if (top === 'agents' && below.length > 0 && below[0] !== 'profiles') return 'content';
  return CONFIGURATION_FOLDERS.has(top) ? 'configuration' : 'content';
}

/**
 * The folders whose entries belong to different sections, so an import looks inside them.
 *
 * @param {{dataDirs?: string[], usersFile?: string}} [layout]
 * @returns {Set<string>}
 */
export function mixedFolders({ dataDirs = ['data'], usersFile = 'config/users.json' } = {}) {
  const folders = new Set(['config', 'uploads', 'agents']);
  for (const inner of [...dataDirs.map(dir => `${dir}/${BLOB_DIR}/x`), usersFile]) {
    const parts = inner.split('/').slice(0, -1);
    parts.forEach((_, index) => folders.add(parts.slice(0, index + 1).join('/')));
  }
  return folders;
}

/**
 * The sections of a request: a comma-separated list, or all of them when none is named.
 *
 * @param {unknown} value
 * @returns {string[]|null} In the order of {@link BACKUP_SECTIONS}; null when a name is
 *   unknown or the list is empty
 */
export function parseSections(value) {
  if (value === undefined) return [...BACKUP_SECTIONS];
  if (typeof value !== 'string') return null;
  const names = value
    .split(',')
    .map(name => name.trim())
    .filter(Boolean);
  if (names.length === 0 || names.some(name => !BACKUP_SECTIONS.includes(name))) return null;
  return BACKUP_SECTIONS.filter(name => names.includes(name));
}

/**
 * The sections an archive says it holds. An archive without a list (one from before the
 * choice, or one somebody zipped by hand) counts as complete and replaces everything.
 *
 * @param {Object|null} metadata - `backup-metadata.json`
 * @returns {string[]|null} null when the list is there but cannot be read
 */
export function sectionsOfArchive(metadata) {
  if (metadata?.sections === undefined) return [...BACKUP_SECTIONS];
  if (!Array.isArray(metadata.sections)) return null;
  return parseSections(metadata.sections.join(','));
}
