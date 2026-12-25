// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a backup is made of: the parts of `contents/` an admin can include or leave out.
 *
 * Every file belongs to exactly one section, decided here from its path. The archive
 * records its sections (`backup-metadata.json`), and an import replaces those and leaves
 * the others on the server as they are.
 *
 * The rule for a path nobody thought of: below the data directory it is `content`, the
 * section only the governance group may export. A new store is therefore never handed out
 * by accident; it is moved to another section here on purpose.
 *
 * @module services/backup/backupSections
 */
import path from 'node:path';
import config from '../../config.js';
import configCache from '../../configCache.js';
import { getContentsPath, localUsersFile } from '../../utils/contentsPath.js';
import { locateConfigFile } from '../../utils/configFileLocation.js';

/** The sections, in the order they are shown. */
export const BACKUP_SECTIONS = Object.freeze([
  /** Settings, groups, apps, models, prompts, pages, skills, workflows, looks. */
  'configuration',
  /** The user accounts: names, groups, password hashes. */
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

/** Entries of the data directory that belong to the installation itself. */
const CONFIGURATION_ENTRIES = new Set(['.gitkeep', 'entity-models', 'installed-version.json']);

/** Hidden entries at the top that go with the configuration, not with the keys. */
const CONFIGURATION_DOTFILES = /^\.(migration|gitkeep$|gitignore$)/;

/**
 * Where the data directory and the user file are, relative to `contents/`. Both can be moved.
 *
 * @returns {{dataDir: string, usersFile: string}} `/`-separated
 */
export function backupLayout() {
  const root = getContentsPath();
  const below = target => path.relative(root, target).split(path.sep).join('/');
  const { relPath } = locateConfigFile(localUsersFile(configCache.getPlatform()?.localAuth));
  return {
    dataDir: below(getContentsPath(config.DATA_DIR || 'data')),
    // Outside `contents/` it is in no backup.
    usersFile: relPath ?? 'config/users.json'
  };
}

/**
 * The section of one file or folder.
 *
 * @param {string} relativePath - Below `contents/`, `/`-separated
 * @param {{dataDir?: string, usersFile?: string}} [layout]
 * @returns {string} One of {@link BACKUP_SECTIONS}
 */
export function sectionOf(
  relativePath,
  { dataDir = 'data', usersFile = 'config/users.json' } = {}
) {
  if (relativePath === usersFile || relativePath === 'config/users.json') return 'users';
  if (relativePath.startsWith(`${dataDir}/`)) {
    const entry = relativePath.slice(dataDir.length + 1).split('/')[0];
    if (LOG_ENTRIES.has(entry)) return 'logs';
    return CONFIGURATION_ENTRIES.has(entry) ? 'configuration' : 'content';
  }
  const [top, second] = relativePath.split('/');
  if (top.startsWith('.')) return CONFIGURATION_DOTFILES.test(top) ? 'configuration' : 'keys';
  // The look of the platform is configuration; anything else uploaded is somebody's file.
  if (top === 'uploads' && second !== undefined && second !== 'assets') return 'content';
  // What agents remember about people, next to the agent profiles an admin writes.
  if (top === 'agents' && second !== undefined && second !== 'profiles') return 'content';
  return 'configuration';
}

/**
 * The folders whose entries belong to different sections, so an import looks inside them.
 *
 * @param {{dataDir?: string, usersFile?: string}} [layout]
 * @returns {Set<string>}
 */
export function mixedFolders({ dataDir = 'data', usersFile = 'config/users.json' } = {}) {
  const folders = new Set(['config', 'uploads', 'agents']);
  for (const inner of [`${dataDir}/x`, usersFile]) {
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
