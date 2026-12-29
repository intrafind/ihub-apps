// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import configCache from '../../configCache.js';
import { announceFullConfigReload } from '../../configSync.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { resolveAndValidatePath } from '../../utils/pathSecurity.js';
import logger from '../../utils/logger.js';
import { tryCreateExclusive, readJsonMarker, removeIfExists } from '../../utils/fileLock.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { runConfigMigrations } from '../../migrations/runner.js';
import { logAudit } from '../../services/AuditLogService.js';
import { getContentsPath, localUsersFile } from '../../utils/contentsPath.js';
import { locateConfigFile } from '../../utils/configFileLocation.js';
import { isGovernance } from '../../utils/authorization.js';
import { assertMayChangeSignIn, auditGovernanceMembers } from '../../utils/governanceGuards.js';
import {
  BACKUP_SECTIONS,
  GOVERNANCE_SECTIONS,
  backupLayout,
  mixedFolders,
  parseSections,
  sectionOf,
  sectionsOfArchive
} from '../../services/backup/backupSections.js';

/** The description of the archive, next to its `contents/` folder. */
const METADATA_FILE = 'backup-metadata.json';

/**
 * The directory name the backup archive files the contents under.
 *
 * Fixed rather than taken from `CONTENTS_DIR`, so a backup made on one
 * installation imports into another whatever each names its contents directory.
 */
const ARCHIVE_CONTENTS_DIR = 'contents';

/**
 * Prefix of the per-upload directory an imported archive and its extracted
 * contents live in. {@link removeUploadDir} only ever deletes directories
 * carrying it.
 */
const IMPORT_UPLOAD_DIR_PREFIX = 'ihub-import-';

/** File name of the uploaded archive inside its private upload directory. */
const IMPORT_ARCHIVE_NAME = 'upload.zip';

/** Folder inside the private upload directory the archive is extracted into. */
const IMPORT_EXTRACT_DIR = 'extract';

/**
 * Whether `dir` is an upload directory this module created: a direct child of
 * the system temp directory carrying the import prefix. Every path of an import
 * is built from such a directory and fixed names, never from the request.
 *
 * @param {unknown} dir
 * @returns {boolean}
 */
function isUploadDir(dir) {
  return (
    typeof dir === 'string' &&
    path.dirname(dir) === os.tmpdir() &&
    path.basename(dir).startsWith(IMPORT_UPLOAD_DIR_PREFIX)
  );
}

/**
 * Folder inside the contents directory holding what an import replaced, one
 * `<timestamp>/` folder per import, and the import's staging area while it runs.
 *
 * Inside the contents directory because that is the one place the server can
 * always write to and rename within: in a container the contents directory is a
 * volume mount point, which cannot be renamed, and its parent belongs to root.
 * Never exported, and never restored from an archive.
 */
export const IMPORT_BACKUPS_DIR = '.backups';

/** Prefix of the staging folder inside {@link IMPORT_BACKUPS_DIR}. */
const IMPORT_STAGING_PREFIX = '.staging-';

/** How many import backups are kept; older ones are removed after an import. */
const IMPORT_BACKUPS_TO_KEEP = 3;

/** A staging folder this old is left over from an import that crashed. */
const STALE_STAGING_AGE_MS = 60 * 60 * 1000;

/** Lock file in {@link IMPORT_BACKUPS_DIR} held while an import runs. */
const IMPORT_LOCK_FILE = '.import.lock';

/**
 * An import lock this old is left over from an import that died. Imports take
 * seconds; the margin covers a very large archive on a slow volume.
 */
const STALE_IMPORT_LOCK_MS = 30 * 60 * 1000;

/**
 * Remove the private directory an import upload was stored in.
 *
 * `dir` is the directory this module created for the upload (recorded on the
 * request when it was made), never a path taken from the request itself. It is
 * still refused unless it is a direct child of the system temp directory with
 * the import prefix, so this can never become a recursive delete of anything else.
 *
 * @param {string} dir - Upload directory created by the upload storage below.
 * @returns {Promise<void>}
 */
async function removeUploadDir(dir) {
  if (!isUploadDir(dir)) return;
  await fs.rm(dir, { recursive: true, force: true });
}

/**
 * Get all files recursively from a directory
 */
async function getAllFiles(dirPath, arrayOfFiles = [], skipPaths = new Set()) {
  try {
    const files = await fs.readdir(dirPath, { withFileTypes: true });

    for (const file of files) {
      const fullPath = path.join(dirPath, file.name);
      if (skipPaths.has(fullPath)) {
        continue;
      }
      if (file.isDirectory()) {
        arrayOfFiles = await getAllFiles(fullPath, arrayOfFiles, skipPaths);
      } else {
        arrayOfFiles.push(fullPath);
      }
    }
  } catch (error) {
    logger.warn('Could not read directory', {
      component: 'AdminBackup',
      dirPath,
      error: error.message
    });
  }

  return arrayOfFiles;
}

/**
 * Files people had translated (`services/translation/`) and exports of chats
 * (`services/chatExport/`), copies that expire within days, and the accesses of members of
 * Governance (`services/governance/`). A backup must not keep them longer, or bring back an
 * access that has ended.
 */
const EXPIRING_DIRS = [
  path.join('data', 'translations'),
  path.join('data', 'accessibility-repairs'),
  path.join('data', 'accessibility-repair-files'),
  path.join('data', 'blobs', 'accessibility-repair-contents'),
  path.join('data', 'blobs', 'translation-files'),
  path.join('data', 'chat-exports'),
  path.join('data', 'blobs', 'chat-export-files'),
  path.join('data', 'governance-accesses')
];

/**
 * The configuration files under the contents directory, without the backups
 * earlier imports left in {@link IMPORT_BACKUPS_DIR} and without copies that expire.
 */
function getConfigurationFiles(contentsPath) {
  const skipped = [IMPORT_BACKUPS_DIR, ...EXPIRING_DIRS];
  return getAllFiles(contentsPath, [], new Set(skipped.map(dir => path.join(contentsPath, dir))));
}

/**
 * Ensure directory exists, create if it doesn't
 */
async function ensureDir(dirPath) {
  try {
    await fs.access(dirPath);
  } catch {
    await fs.mkdir(dirPath, { recursive: true });
  }
}

/**
 * Extract ZIP file to destination directory.
 * Returns the number of contents files successfully extracted.
 */
function extractZip(zipPath, extractPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, async (err, zipfile) => {
      if (err) {
        reject(err);
        return;
      }

      // The path validator (resolveAndValidatePath) calls fs.realpath() on the
      // base directory, so the contents/ base must exist before we start
      // validating entries — otherwise every entry is rejected as a path
      // traversal and the import silently extracts nothing.
      const contentsBase = path.join(extractPath, ARCHIVE_CONTENTS_DIR);
      try {
        await ensureDir(contentsBase);
      } catch (mkdirErr) {
        reject(mkdirErr);
        return;
      }

      let extractedCount = 0;

      zipfile.readEntry();

      zipfile.on('entry', async entry => {
        logger.info('ZIP entry', { component: 'AdminBackup', fileName: entry.fileName });

        // Skip directories
        if (/\/$/.test(entry.fileName)) {
          logger.info('Skipping directory', { component: 'AdminBackup', fileName: entry.fileName });
          zipfile.readEntry();
          return;
        }

        // Skip macOS metadata files
        if (
          entry.fileName.includes('__MACOSX/') ||
          entry.fileName.includes('.DS_Store') ||
          entry.fileName.startsWith('._')
        ) {
          logger.info('Skipping metadata', { component: 'AdminBackup', fileName: entry.fileName });
          zipfile.readEntry();
          return;
        }

        // Check if this is a contents file (either direct contents/ or nested */contents/)
        // or the description of the archive, which says what was left out of it.
        const isMetadata = /^(?:[^/]+\/)?backup-metadata\.json$/.test(entry.fileName);
        const contentsMatch = entry.fileName.match(/(?:^|.*\/)contents\/(.+)$/);
        if (!contentsMatch && !isMetadata) {
          logger.info('Skipping non-contents file', {
            component: 'AdminBackup',
            fileName: entry.fileName
          });
          zipfile.readEntry();
          return;
        }

        // Extract the relative path within contents/
        const relativePath = isMetadata ? METADATA_FILE : contentsMatch[1];
        const entryPath = isMetadata
          ? path.join(extractPath, METADATA_FILE)
          : await resolveAndValidatePath(relativePath, contentsBase);

        // Prevent ZIP slip: skip entries that would escape the extract directory
        if (!entryPath) {
          logger.warn('Skipping ZIP entry with path traversal', {
            component: 'AdminBackup',
            fileName: entry.fileName
          });
          zipfile.readEntry();
          return;
        }

        logger.info('Extracting ZIP entry', {
          component: 'AdminBackup',
          fileName: entry.fileName,
          relativePath
        });

        // Ensure the directory exists
        await ensureDir(path.dirname(entryPath));

        // Extract file
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr) {
            reject(streamErr);
            return;
          }

          const writeStream = createWriteStream(entryPath);
          readStream.pipe(writeStream);

          writeStream.on('close', () => {
            if (!isMetadata) extractedCount++;
            zipfile.readEntry();
          });

          writeStream.on('error', writeErr => {
            reject(writeErr);
          });
        });
      });

      zipfile.on('end', () => {
        resolve(extractedCount);
      });

      zipfile.on('error', zipErr => {
        reject(zipErr);
      });
    });
  });
}

/**
 * Drop the ZIP headers set before streaming, so an error answered before any byte was sent is
 * JSON like every other error.
 *
 * @param {import('express').Response} res
 */
function removeArchiveHeaders(res) {
  res.removeHeader('Content-Type');
  res.removeHeader('Content-Disposition');
}

/**
 * The sections an export was asked for (`?include=configuration,users`), all without the
 * parameter.
 *
 * @param {import('express').Request} req
 * @returns {string[]}
 * @throws {ServiceError} `BAD_REQUEST` for an unknown section, `FORBIDDEN` when it includes
 *   what other people wrote and the caller is not in the governance group. Never a smaller
 *   archive instead: a backup must not turn out to be incomplete on the day it is needed.
 */
function requestedSections(req) {
  const sections = parseSections(req.query?.include);
  if (!sections) {
    throw new ServiceError(
      'BAD_REQUEST',
      `include must be a list of ${BACKUP_SECTIONS.join(', ')}, separated by commas`
    );
  }
  if (sections.some(name => GOVERNANCE_SECTIONS.includes(name)) && !isGovernance(req.user)) {
    throw new ServiceError(
      'FORBIDDEN',
      'A backup with chats and files can only be made by a member of the Governance group. Leave them out with include=configuration,users,keys,logs.'
    );
  }
  return sections;
}

/**
 * Export the chosen parts of the contents as ZIP file
 */
export async function exportConfig(req, res, next) {
  try {
    const sections = requestedSections(req);
    const layout = backupLayout();
    logger.info('Starting configuration export', { component: 'AdminBackup', sections });

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `ihub-config-backup-${timestamp}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    // The archive holds the encryption key, the JWT signing keys and password
    // hashes: no browser or proxy cache may keep a copy.
    res.setHeader('Cache-Control', 'no-store');

    const archive = new ZipArchive({
      zlib: { level: 9 } // Maximum compression
    });

    archive.on('error', err => {
      logger.error('Archive error', { component: 'AdminBackup', error: err });
      if (!res.headersSent) {
        removeArchiveHeaders(res);
        next(
          new ServiceError('INTERNAL_ERROR', 'Failed to create the backup archive', { cause: err })
        );
      }
    });

    // Pipe archive data to response
    archive.pipe(res);

    // Get all files from contents directory
    const contentsPath = getContentsPath();
    const allFiles = await getConfigurationFiles(contentsPath);

    let fileCount = 0;

    for (const filePath of allFiles) {
      try {
        // Path inside the archive, under ARCHIVE_CONTENTS_DIR whatever the
        // live directory is called. ZIP entry names are `/`-separated.
        const relativePath = path.posix.join(
          ARCHIVE_CONTENTS_DIR,
          ...path.relative(contentsPath, filePath).split(path.sep)
        );

        const section = sectionOf(
          path.relative(contentsPath, filePath).split(path.sep).join('/'),
          layout
        );
        if (!sections.includes(section)) continue;

        // One line per file (user ids in the paths): debug only.
        logger.debug('Adding to archive', { component: 'AdminBackup', relativePath, filePath });

        // Add file to archive
        archive.file(filePath, { name: relativePath });
        fileCount++;
      } catch (error) {
        logger.warn('Could not add file to archive', {
          component: 'AdminBackup',
          filePath,
          error: error.message
        });
      }
    }

    logger.info('Added files to backup archive', { component: 'AdminBackup', fileCount });

    // Add metadata file with backup information
    const metadata = {
      backupDate: new Date().toISOString(),
      version: '1.1',
      description: 'iHub Apps Configuration Backup',
      fileCount: fileCount,
      // An import replaces these and leaves the others on the server alone.
      sections,
      leftOut: BACKUP_SECTIONS.filter(name => !sections.includes(name))
    };

    archive.append(JSON.stringify(metadata, null, 2), { name: METADATA_FILE });

    await archive.finalize();
    await logAudit({
      req,
      action: 'export',
      resource: 'backup',
      resourceId: 'backup',
      summary: `Exported configuration backup (${fileCount} files): ${sections.join(', ')}`
    });
    logger.info('Configuration export completed', { component: 'AdminBackup' });
  } catch (error) {
    logger.error('Export error', { component: 'AdminBackup', error });
    if (!res.headersSent) {
      removeArchiveHeaders(res);
      next(error);
    }
  }
}

/**
 * What an admin can do about a filesystem error during an import, by error code.
 * The import runs as the server's user inside the contents directory, so these
 * are the failures a deployment can actually cause.
 */
const IMPORT_FS_ERROR_HINTS = {
  EACCES:
    'The server is not allowed to write in the configuration directory. Make sure the user running iHub owns the contents directory and everything in it.',
  EPERM:
    'The server is not allowed to write in the configuration directory. Make sure the user running iHub owns the contents directory and everything in it.',
  EROFS: 'The configuration directory is on a read-only filesystem.',
  ENOSPC:
    'Not enough disk space. An import needs room for a second copy of the configuration next to the current one.',
  EDQUOT:
    'The disk quota is exhausted. An import needs room for a second copy of the configuration next to the current one.',
  EBUSY:
    'A folder inside the contents directory is a separate mount point, which cannot be replaced. Mount the volume on the contents directory itself (or its parent), not on folders inside it.',
  EXDEV:
    'A folder inside the contents directory is on a separate filesystem, which cannot be replaced. Mount the volume on the contents directory itself (or its parent), not on folders inside it.'
};

/**
 * An import step failed on the filesystem: an `IMPORT_FAILED` error whose message says what
 * happened to the live configuration and whose `details.hint` says, where known, how to fix
 * the cause (`details.reason` is the filesystem error code). The hint is a fixed text, safe
 * to show to an admin.
 *
 * @param {string} outcome - What the failure means for the live configuration.
 * @param {Error} cause - The underlying filesystem error.
 * @param {string} [mountPoint] - Folder (relative to the contents directory) the
 *   failure came from, when that folder is a separate mount point.
 * @returns {ServiceError} `IMPORT_FAILED`, with the hint and the reason in `details`.
 */
function importStepError(outcome, cause, mountPoint) {
  const hint = mountPoint
    ? `The folder "${mountPoint}" in the contents directory is a separate mount point, which cannot be replaced. Mount the volume on the contents directory itself (or its parent), not on folders inside it.`
    : IMPORT_FS_ERROR_HINTS[cause?.code];
  return new ServiceError('IMPORT_FAILED', outcome, {
    details: hint ? { hint, reason: cause.code } : undefined,
    cause
  });
}

/**
 * The entry of the contents directory a failed rename was about, if that entry
 * is a mount point of its own. Moving one fails with EBUSY as root but with
 * EACCES for any other user, so the error code alone would blame permissions.
 *
 * @param {string} contentsPath - Live contents directory.
 * @param {Error} error - Error from fs.rename, carrying `path` and `dest`.
 * @returns {Promise<string|undefined>} Entry name relative to the contents directory.
 */
async function findMountPointEntry(contentsPath, error) {
  for (const candidate of [error?.path, error?.dest]) {
    if (!candidate) continue;
    // A partial import moves entries inside a folder: the folder can be the mount point.
    const name = path.relative(contentsPath, candidate).split(path.sep)[0];
    if (!name || name === '..' || name === IMPORT_BACKUPS_DIR) continue;
    if (await isMountPoint(path.join(contentsPath, name))) return name;
  }
  return undefined;
}

/**
 * Whether `target` is a mount point. Docker volumes are bind mounts from the
 * host's filesystem and share its device id, so on Linux the mount table is
 * the reliable answer; elsewhere a device change from the parent is.
 *
 * @param {string} target - Absolute path.
 * @returns {Promise<boolean>}
 */
async function isMountPoint(target) {
  try {
    const resolved = await fs.realpath(target);
    try {
      const mountInfo = await fs.readFile('/proc/self/mountinfo', 'utf8');
      // Field 5 is the mount point, with spaces and the like escaped as \ooo.
      return mountInfo
        .split('\n')
        .map(line =>
          line
            .split(' ')[4]
            ?.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCodePoint(Number.parseInt(oct, 8)))
        )
        .includes(resolved);
    } catch {
      const [entry, parent] = await Promise.all([
        fs.stat(resolved),
        fs.stat(path.dirname(resolved))
      ]);
      return entry.dev !== parent.dev;
    }
  } catch {
    // Not there (any more); not a mount point we can name.
    return false;
  }
}

/**
 * Undo recorded renames, newest first.
 *
 * @param {Array<[string, string]>} moves - `[from, to]` pairs, in the order done.
 * @returns {Promise<Error|null>} The first error, or null if every move was undone.
 */
async function undoMoves(moves) {
  let firstError = null;
  for (const [from, to] of [...moves].reverse()) {
    try {
      await fs.rename(to, from);
    } catch (error) {
      firstError ??= error;
      logger.error('Could not undo import move', { component: 'AdminBackup', from, to, error });
    }
  }
  return firstError;
}

/**
 * Best-effort removal of an import work folder. A leftover folder is harmless
 * (old staging folders are pruned later), so a failure is only logged.
 *
 * @param {string} target - Folder to remove.
 * @param {object} [options] - `{ onlyIfEmpty: true }` uses rmdir, which refuses
 *   a folder that still holds anything.
 */
async function removeImportFolder(target, { onlyIfEmpty = false } = {}) {
  try {
    await (onlyIfEmpty ? fs.rmdir(target) : fs.rm(target, { recursive: true, force: true }));
  } catch (error) {
    logger.warn('Could not remove import folder', { component: 'AdminBackup', target, error });
  }
}

/**
 * Refuse a backup name that is not a plain, visible folder name: it becomes a
 * folder inside {@link IMPORT_BACKUPS_DIR}, next to the hidden staging folders.
 */
function assertPlainBackupName(backupName) {
  if (path.basename(backupName) !== backupName || backupName.startsWith('.')) {
    throw new Error('Refusing to stage imported configuration: backup name is invalid.');
  }
}

/**
 * Copy the extracted configuration into the staging folder and create the
 * (empty) backup folder. On failure nothing of either is left behind.
 */
async function stageImport({ extractRoot, extractedContentsPath, stagingPath, backupPath }) {
  // extractedContentsPath is derived from the uploaded file's temp path; verify it
  // resolves within the extraction root before using it as a copy source. Kept
  // next to the copy so the check visibly guards it.
  const resolvedExtractRoot = path.resolve(extractRoot);
  const extractRootWithSep = resolvedExtractRoot.endsWith(path.sep)
    ? resolvedExtractRoot
    : resolvedExtractRoot + path.sep;
  const sourcePath = path.resolve(extractedContentsPath);
  if (!sourcePath.startsWith(extractRootWithSep)) {
    throw new Error('Refusing to stage imported configuration: source path is invalid.');
  }

  const skippedSource = path.join(sourcePath, IMPORT_BACKUPS_DIR);
  let backupCreated = false;
  try {
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    await fs.mkdir(backupPath);
    backupCreated = true;
    await fs.cp(sourcePath, stagingPath, {
      recursive: true,
      filter: source => source !== skippedSource
    });
  } catch (error) {
    await removeImportFolder(stagingPath);
    if (backupCreated) {
      await removeImportFolder(backupPath, { onlyIfEmpty: true });
    }
    throw importStepError(
      'Failed to stage the imported configuration; the live configuration was not modified',
      error
    );
  }
}

/**
 * The entries below `root` that move as one: the top-level entries, and inside a folder whose
 * entries belong to different sections, those entries.
 *
 * @param {string} root
 * @param {{mixed: Set<string>, takes: (relativePath: string) => boolean}} scope
 * @param {string} [folder] - Below `root`, `/`-separated; empty for the top
 * @returns {Promise<string[]>} Paths below `root` of the entries the import takes
 */
async function entriesInScope(root, scope, folder = '') {
  const found = [];
  for (const entry of await fs.readdir(path.join(root, folder), { withFileTypes: true })) {
    const relativePath = folder ? `${folder}/${entry.name}` : entry.name;
    if (relativePath === IMPORT_BACKUPS_DIR) continue;
    if (scope.mixed.has(relativePath) && !entry.isFile()) {
      found.push(...(await entriesInScope(root, scope, relativePath)));
    } else if (scope.takes(relativePath)) {
      found.push(relativePath);
    }
  }
  return found;
}

/**
 * What an import replaces. A complete archive replaces every top-level entry, whatever it
 * is called. A partial one replaces the files of its sections and leaves the others alone,
 * on the server as well as in the archive.
 *
 * @param {string[]} sections
 * @returns {{mixed: Set<string>, takes: (relativePath: string) => boolean}}
 */
function importScope(sections) {
  if (sections.length === BACKUP_SECTIONS.length) return { mixed: new Set(), takes: () => true };
  const layout = backupLayout();
  return {
    mixed: mixedFolders(layout),
    takes: relativePath => sections.includes(sectionOf(relativePath, layout))
  };
}

/**
 * Move the entries of the live contents the import replaces into the backup folder, then
 * the staged ones into the live contents.
 *
 * @returns {Promise<Array<[string, string]>>} The renames done, in order.
 * @throws The rename error, with `moves` set to the renames done before it.
 */
async function swapEntries({ liveContentsPath, stagingPath, backupPath, scope }) {
  const moves = [];
  const move = async (from, to) => {
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
    moves.push([from, to]);
  };
  try {
    for (const name of await entriesInScope(liveContentsPath, scope)) {
      await move(path.join(liveContentsPath, name), path.join(backupPath, name));
    }
    for (const name of await entriesInScope(stagingPath, scope)) {
      await move(path.join(stagingPath, name), path.join(liveContentsPath, name));
    }
  } catch (error) {
    error.moves = moves;
    throw error;
  }
  return moves;
}

/**
 * Remove a folder that holds nothing but empty folders. Anything else stays.
 *
 * @param {string} target
 */
async function removeEmptyFolders(target) {
  const entries = await fs.readdir(target, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.filter(item => item.isDirectory())) {
    await removeEmptyFolders(path.join(target, entry.name));
  }
  await removeImportFolder(target, { onlyIfEmpty: true });
}

/**
 * Stage an extracted configuration and swap it in for the live one, keeping the
 * replaced configuration in `<contents>/.backups/<backupName>/`.
 *
 * The contents directory itself is never renamed or removed: in a container it
 * is a volume mount point, which Linux refuses to rename (EBUSY), and its
 * parent is not writable for the server (EACCES). Instead each top-level entry
 * is renamed, all within the contents directory and so on one filesystem. Every
 * rename is recorded; if one fails, the recorded ones are undone so the live
 * configuration is exactly what it was. Staging failures leave it untouched.
 *
 * @param {object} params
 * @param {string} params.contentsPath - Live contents directory.
 * @param {string} params.extractedContentsPath - Source directory (from the extracted ZIP).
 * @param {string} params.extractRoot - Directory extractedContentsPath must resolve within
 *   (the temp extraction directory) — validated to guard against a tainted/traversal path.
 * @param {string} params.backupName - Folder name for the replaced configuration.
 * @param {string[]} [params.sections] - What the archive holds (`backupSections.js`); the
 *   live files of every other section stay where they are.
 * @returns {Promise<string>} Absolute path of the backup folder.
 */
export async function stageAndSwapContents({
  contentsPath: liveContentsPath,
  extractedContentsPath,
  extractRoot,
  backupName,
  sections = BACKUP_SECTIONS
}) {
  assertPlainBackupName(backupName);

  const backupsRoot = path.join(liveContentsPath, IMPORT_BACKUPS_DIR);
  const stagingPath = path.join(backupsRoot, `${IMPORT_STAGING_PREFIX}${backupName}`);
  const backupPath = path.join(backupsRoot, backupName);

  await stageImport({ extractRoot, extractedContentsPath, stagingPath, backupPath });

  try {
    await swapEntries({
      liveContentsPath,
      stagingPath,
      backupPath,
      scope: importScope(sections)
    });
  } catch (error) {
    const undoError = await undoMoves(error.moves);
    const mountPoint = await findMountPointEntry(liveContentsPath, error);
    if (undoError) {
      // Leave staging and backup in place: they hold whatever could not be moved back.
      throw importStepError(
        `Failed to activate the imported configuration, and the rollback failed as well; the previous configuration is in ${IMPORT_BACKUPS_DIR}/${backupName}`,
        error,
        mountPoint
      );
    }
    await removeImportFolder(stagingPath);
    await removeEmptyFolders(backupPath);
    throw importStepError(
      'Failed to activate the imported configuration; rolled back to the previous configuration',
      error,
      mountPoint
    );
  }

  await removeImportFolder(stagingPath);
  return backupPath;
}

/**
 * Staging folders in `backupsRoot` old enough to be left over from an import
 * that crashed; a younger one may belong to an import still running.
 *
 * @param {string} backupsRoot - The {@link IMPORT_BACKUPS_DIR} folder.
 * @param {import('node:fs').Dirent[]} entries - Its entries.
 * @returns {Promise<string[]>} Folder names.
 */
async function findStaleStagingFolders(backupsRoot, entries) {
  const staging = entries.filter(
    entry => entry.isDirectory() && entry.name.startsWith(IMPORT_STAGING_PREFIX)
  );
  const stale = [];
  for (const entry of staging) {
    const { mtimeMs } = await fs.stat(path.join(backupsRoot, entry.name));
    if (Date.now() - mtimeMs > STALE_STAGING_AGE_MS) {
      stale.push(entry.name);
    }
  }
  return stale;
}

/**
 * Remove all but the newest {@link IMPORT_BACKUPS_TO_KEEP} import backups, and
 * staging folders left behind by an import that crashed.
 *
 * Backups sit on the same volume as the live configuration, so without this
 * every import would grow it by a full copy.
 *
 * @param {string} contentsPath - Live contents directory.
 */
export async function pruneImportBackups(contentsPath) {
  const backupsRoot = path.join(contentsPath, IMPORT_BACKUPS_DIR);
  try {
    const entries = await readImportBackupsDir(backupsRoot);
    const expired = [
      ...findExpiredBackups(entries),
      ...(await findStaleStagingFolders(backupsRoot, entries))
    ];
    for (const name of expired) {
      await fs.rm(path.join(backupsRoot, name), { recursive: true, force: true });
      logger.info('Removed old import backup', { component: 'AdminBackup', name });
    }
  } catch (error) {
    logger.warn('Could not prune old import backups', { component: 'AdminBackup', error });
  }
}

/**
 * Entries of the {@link IMPORT_BACKUPS_DIR} folder; none before the first import.
 *
 * @param {string} backupsRoot - The backups folder.
 * @returns {Promise<import('node:fs').Dirent[]>}
 */
async function readImportBackupsDir(backupsRoot) {
  try {
    return await fs.readdir(backupsRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

/**
 * Import backups beyond the newest {@link IMPORT_BACKUPS_TO_KEEP}. Their names
 * are timestamps, so sorting by name sorts them by age.
 *
 * @param {import('node:fs').Dirent[]} entries - Entries of the backups folder.
 * @returns {string[]} Folder names.
 */
function findExpiredBackups(entries) {
  return entries
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a))
    .slice(IMPORT_BACKUPS_TO_KEEP);
}

/**
 * Take the import lock, so only one import at a time works on the contents
 * directory. Two imports swapping entries at once would interleave their moves
 * and could split the replaced configuration (and its encryption key) across
 * two backups, neither of them complete. The lock is a file every cluster
 * worker sees, created exclusively; one older than STALE_IMPORT_LOCK_MS is
 * taken over.
 *
 * @param {string} contentsPath - Live contents directory.
 * @returns {Promise<string>} Path of the lock file, to pass to releaseImportLock.
 * @throws {ServiceError} `IMPORT_IN_PROGRESS` (409) while another import runs.
 */
export async function acquireImportLock(contentsPath) {
  const lockPath = path.join(contentsPath, IMPORT_BACKUPS_DIR, IMPORT_LOCK_FILE);
  const owner = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  if (await tryCreateExclusive(lockPath, owner)) {
    return lockPath;
  }
  const held = await readJsonMarker(lockPath);
  if (!held || Date.now() - held.mtimeMs > STALE_IMPORT_LOCK_MS) {
    logger.warn('Taking over a stale import lock', { component: 'AdminBackup' });
    await removeIfExists(lockPath);
    if (await tryCreateExclusive(lockPath, owner)) {
      return lockPath;
    }
  }
  throw new ServiceError(
    'IMPORT_IN_PROGRESS',
    'Another configuration import is in progress. Try again once it has finished.'
  );
}

/**
 * Release a lock taken by acquireImportLock; does nothing without one.
 *
 * @param {string|null} lockPath - What acquireImportLock returned, if anything.
 */
export async function releaseImportLock(lockPath) {
  if (!lockPath) {
    return;
  }
  try {
    await removeIfExists(lockPath);
  } catch (error) {
    logger.warn('Could not release the import lock', { component: 'AdminBackup', error });
  }
}

/** A JSON file of an archive or of the live contents; null when it cannot be read. */
async function readJsonIfThere(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The user accounts on disk, by id; none when there is no readable file. */
async function usersNow() {
  const { fullPath } = locateConfigFile(localUsersFile(configCache.getPlatform()?.localAuth));
  return (await readJsonIfThere(fullPath))?.users || {};
}

/**
 * The user accounts the server would have after an import. The archive's configuration can
 * name another user file, and that file can be in the archive or on the server.
 *
 * @param {string} contentsPath - Live contents directory
 * @param {string} extractedContentsPath - `contents/` of the archive
 * @param {string[]} sections - What the import replaces
 * @returns {Promise<Object<string, Object>>} Users by id
 */
async function usersAfterImport(contentsPath, extractedContentsPath, sections) {
  const { takes } = importScope(sections);
  const inEffect = async relativePath =>
    readJsonIfThere(
      path.join(
        takes(relativePath) ? extractedContentsPath : contentsPath,
        ...relativePath.split('/')
      )
    );
  const platform = await inEffect('config/platform.json');
  const { relPath, fullPath } = locateConfigFile(localUsersFile(platform?.localAuth));
  const file = relPath ? await inEffect(relPath) : await readJsonIfThere(fullPath);
  return file?.users || {};
}

/**
 * Import configuration from uploaded ZIP file
 */
export async function importConfig(req, res) {
  const contentsPath = getContentsPath();
  let importLock = null;

  try {
    logger.info('Starting configuration import', { component: 'AdminBackup' });

    // Check if file was uploaded
    // The archive is stored under a fixed name in the private directory the
    // upload storage created; nothing of the upload's own path is used.
    if (!req.file || !isUploadDir(req.importUploadDir)) {
      throw new ServiceError('BAD_REQUEST', 'No ZIP file uploaded');
    }

    // Held until the response is sent: staging, swap, pruning, migrations and
    // the cache reload all work on the contents directory.
    importLock = await acquireImportLock(contentsPath);

    const uploadDir = req.importUploadDir;
    const tempZipPath = path.join(uploadDir, IMPORT_ARCHIVE_NAME);
    const tempExtractPath = path.join(uploadDir, IMPORT_EXTRACT_DIR);

    logger.info('Extracting ZIP file', { component: 'AdminBackup', tempExtractPath });

    // Extract ZIP file
    await fs.mkdir(tempExtractPath, { recursive: true });
    const extractedCount = await extractZip(tempZipPath, tempExtractPath);

    // Debug: List what was actually extracted
    const extractedItems = await fs.readdir(tempExtractPath, { withFileTypes: true });
    logger.info('Extracted items from ZIP', {
      component: 'AdminBackup',
      items: extractedItems.map(item => `${item.name}${item.isDirectory() ? '/' : ''}`),
      extractedCount
    });

    // Verify the ZIP actually contained contents/ files
    const extractedContentsPath = path.join(tempExtractPath, ARCHIVE_CONTENTS_DIR);
    if (extractedCount === 0) {
      throw new ServiceError('BAD_REQUEST', 'Invalid backup file: No contents directory found');
    }

    // Get backup metadata if available
    let metadata = null;
    try {
      const metadataPath = path.join(tempExtractPath, METADATA_FILE);
      const metadataContent = await fs.readFile(metadataPath, 'utf-8');
      metadata = JSON.parse(metadataContent);
      logger.info('Backup metadata loaded', { component: 'AdminBackup', metadata });
    } catch {
      logger.info('No metadata found in backup (this is normal for manual backups)', {
        component: 'AdminBackup'
      });
    }

    const sections = sectionsOfArchive(metadata);
    if (!sections) {
      throw new ServiceError(
        'BAD_REQUEST',
        'Invalid backup file: the list of what it contains cannot be read'
      );
    }

    // Milliseconds included so two imports in the same second get their own backup.
    const backupName = new Date().toISOString().replace(/[:.]/g, '-');

    logger.info('Staging and swapping in imported configuration', {
      component: 'AdminBackup',
      backupName
    });

    const usersBefore = await usersNow();
    const usersNext = await usersAfterImport(contentsPath, extractedContentsPath, sections);
    for (const [id, record] of Object.entries(usersBefore)) {
      assertMayChangeSignIn(
        req.user,
        id,
        record,
        Object.hasOwn(usersNext, id) ? usersNext[id] : undefined
      );
    }
    try {
      await stageAndSwapContents({
        contentsPath,
        extractedContentsPath,
        extractRoot: tempExtractPath,
        backupName,
        sections
      });
    } catch (error) {
      logger.error('Failed to swap in imported configuration', { component: 'AdminBackup', error });
      throw error;
    }

    logger.info('Configuration files replaced', { component: 'AdminBackup' });
    await pruneImportBackups(contentsPath);

    // Run pending migrations against the imported configuration. The backup
    // carries contents/.migration-history.json, so the runner only applies the
    // delta between the backup's version and this server's available migrations.
    let migrationResult = null;
    let migrationError = null;
    try {
      logger.info('Running configuration migrations on imported files', {
        component: 'AdminBackup'
      });
      migrationResult = await runConfigMigrations();
      logger.info('Migrations complete', { component: 'AdminBackup', migrationResult });
    } catch (error) {
      migrationError = error.message;
      logger.error('Migration failed during import', { component: 'AdminBackup', error });
      // Continue with cache reload — the contents are already replaced, and the
      // admin needs to see the partial state plus the error in the response.
    }

    // Reload configuration cache
    logger.info('Reloading configuration cache', { component: 'AdminBackup' });
    await configCache.clear();
    await configCache.initialize();
    // An import replaces every file under contents/, so the other workers have
    // to drop everything they hold rather than a named set of entries.
    announceFullConfigReload();
    logger.info('Configuration cache reloaded', { component: 'AdminBackup' });

    // Count imported files
    const importedFiles = await getConfigurationFiles(contentsPath);

    await logAudit({
      req,
      action: 'import',
      resource: 'backup',
      resourceId: 'backup',
      summary: `Imported configuration backup (${importedFiles.length} files): ${sections.join(', ')}`
    });
    // Who may read other people's chats can change with the user accounts of the file.
    auditGovernanceMembers(req, usersBefore, await usersNow(), 'Backup import');
    res.json({
      message: migrationError
        ? 'Configuration imported, but one or more migrations failed. See server logs and the migrations field for details.'
        : 'Configuration imported successfully',
      importedFiles: importedFiles.length,
      backupPath: `${IMPORT_BACKUPS_DIR}/${backupName}`,
      metadata: metadata,
      sections,
      migrations: migrationResult,
      migrationError,
      note: 'What the backup contains has been replaced and the cache has been reloaded. What it leaves out stays as it was.'
    });

    logger.info('Configuration import completed', {
      component: 'AdminBackup',
      importedCount: importedFiles.length
    });
  } finally {
    await releaseImportLock(importLock);

    // Clean up temporary files: the archive and what was extracted from it
    // both live in the upload directory.
    try {
      if (req.importUploadDir) {
        await removeUploadDir(req.importUploadDir);
      }
    } catch (error) {
      logger.warn('Could not clean up temporary files', { component: 'AdminBackup', error });
    }
  }
}

/**
 * Register backup routes
 */
export default async function registerBackupRoutes(app) {
  // Setup multer for file uploads
  const multer = (await import('multer')).default;
  // The archive and the contents extracted from it hold the whole configuration,
  // secrets included, so each upload gets a private (mode 0700) directory instead
  // of sharing the system temp directory with every other local user.
  const storage = multer.diskStorage({
    destination: (req, _file, cb) => {
      fs.mkdtemp(path.join(os.tmpdir(), IMPORT_UPLOAD_DIR_PREFIX)).then(dir => {
        req.importUploadDir = dir;
        cb(null, dir);
      }, cb);
    },
    // One archive per directory, under a fixed name the import reads it from.
    filename: (_req, _file, cb) => cb(null, IMPORT_ARCHIVE_NAME)
  });
  const upload = multer({
    storage,
    limits: {
      fileSize: 100 * 1024 * 1024 // 100MB limit
    },
    fileFilter: (req, file, cb) => {
      if (file.mimetype === 'application/zip' || file.originalname.endsWith('.zip')) {
        cb(null, true);
      } else {
        cb(new Error('Only ZIP files are allowed'), false);
      }
    }
  });

  // Export configuration
  app.get(buildServerPath('/api/admin/backup/export'), adminAuth, exportConfig);

  // Import configuration
  app.post(
    buildServerPath('/api/admin/backup/_import'),
    adminAuth,
    upload.single('backup'),
    importConfig
  );
}
