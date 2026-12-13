// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * ConfigStore — the one seam between the server's configuration files and the
 * storage provider that holds them.
 *
 * Every read and write of an installation's `contents/` configuration goes
 * through here: `configLoader` and `resourceLoader` on the read side, the admin
 * routes on the write side. Callers address a file the way they always have —
 * by its path relative to `contents/`, `config/platform.json`,
 * `apps/chat.json`, `locales/de.json` — and this module turns that into the
 * `(namespace, key)` pair the provider understands, using the single mapping in
 * `server/storage/namespaces.js`.
 *
 * Three properties are load-bearing, and each one is a decision rather than an
 * implementation detail:
 *
 * - **The bytes on disk do not change.** The namespaces this store uses are
 *   declared *raw*: the JSON file at `<contents>/<dir>/<key>.json` is the
 *   document body, written with the serializer `atomicWriteJSON` has always
 *   used. An installation's `contents/` is byte-identical before and after a
 *   release that routes config through the provider — which is what makes the
 *   tree safe to keep hand-editing, git-tracking and docker-mounting.
 * - **A read never throws and never invents a value.** Missing, unreadable and
 *   malformed all resolve to `null`, because `configCache` branches on
 *   `data !== null` in eleven places; `{}` or an exception would change boot
 *   behaviour that has held for years. A missing locale override is silent, as
 *   it has always been: an installation without translation overrides is the
 *   normal case, not a fault.
 * - **Configuration never depends on optional runtime storage.** The provider
 *   is itself configured from `platform.json`, so config has to be readable
 *   before a provider exists and after one has failed to come up (a supported
 *   state — see `storage/bootstrap.js`). When no provider serves the namespace,
 *   this store reads and writes the same contained path directly. That path is
 *   the only filesystem access left outside `server/storage/`, and it is
 *   deliberate: without it a malformed `storage` block in `platform.json` would
 *   stop the server from reading the very file that block lives in.
 *
 * Text bodies — `pages/<lang>/<id>.md`, renderers, sources — are not raw
 * documents: they are nested and not JSON, so `namespaces.js` does not declare
 * them and {@link ConfigStore#readText}/{@link ConfigStore#writeText} always
 * use the contained path.
 *
 * There is no caching here. `configCache` is the cache, and a second one below
 * it (the 60-second TTL `configLoader` used to keep) is invisible to
 * `refreshCacheEntry`, which gave every admin save a stale window nobody
 * intended.
 *
 * @module services/config/ConfigStore
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import logger from '../../utils/logger.js';
import { isValidId, resolveAndValidatePath } from '../../utils/pathSecurity.js';
import { atomicCreateJSON, atomicWriteFile, atomicWriteJSON } from '../../utils/atomicWrite.js';
import { withFileLock } from '../../utils/fileLock.js';
import { getStorage } from '../../storage/bootstrap.js';
import {
  CONFIG_NAMESPACES,
  RAW_DOC_EXT,
  getRawNamespace,
  parseRawRelPath
} from '../../storage/namespaces.js';
import { getContentsPath } from '../../utils/contentsPath.js';

const COMPONENT = 'ConfigStore';

/**
 * Page size used when walking a namespace. The store clamps to 1000, and a
 * config directory never holds more than a few hundred files, so this is one
 * round trip in practice while the paging loop still handles more.
 */
const LIST_PAGE_SIZE = 1000;

/** The provider whose capabilities have been read, so they are read once. */
let describedProvider = null;

/** Raw namespace names the described provider serves, or null when it serves none. */
let describedNamespaces = null;

/**
 * The absolute `contents/` directory.
 *
 * Resolved per call rather than at import time: `getRootDir()` is configured
 * during startup and this module is imported before that happens.
 *
 * @returns {string} Absolute path of the contents directory
 */
function contentsDir() {
  return getContentsPath();
}

/**
 * The raw namespaces a provider serves, read from its capabilities.
 *
 * Returns the reason alongside the answer rather than logging it: the caller
 * logs once, so a provider that is not serving configuration says why in the
 * same line instead of in two warnings that read like two problems.
 *
 * @param {Object} provider - An initialized storage provider
 * @returns {{namespaces: Set<string>|null, hint: string|null}} Namespace names,
 *   or null with the reason when the provider does not serve raw configuration
 */
function readRawNamespaces(provider) {
  let capabilities;
  try {
    capabilities = provider.getCapabilities?.() || {};
  } catch (error) {
    return { namespaces: null, hint: `capabilities could not be read: ${error.message}` };
  }
  const declared = capabilities.rawNamespaces;
  if (!Array.isArray(declared) || declared.length === 0) {
    return { namespaces: null, hint: 'the provider declares no raw configuration namespaces' };
  }

  // `createJson()` promises create-or-fail, and three admin POST handlers map
  // its EEXIST onto 409. On the document path that promise is the `etag: null`
  // conditional write, which `conditionalWrites` makes explicitly optional —
  // and the conformance suite skips the whole CAS group for a provider that
  // declares it false. Such a provider would pass conformance and then answer
  // 200 to the second admin creating an app id that already exists, having
  // silently replaced the first.
  //
  // Declining to route is the safe half of that trade: the filesystem path
  // still has `atomicCreateJSON`'s O_EXCL, so the guarantee survives intact
  // and only the routing is lost.
  if (capabilities.conditionalWrites !== true) {
    return {
      namespaces: null,
      hint:
        'the provider declares raw namespaces but not conditionalWrites, and create-or-fail ' +
        'needs compare-and-set — without it two concurrent creates of one id both succeed'
    };
  }
  return { namespaces: new Set(declared), hint: null };
}

/**
 * The document facet to use for a namespace, or null when configuration has to
 * stay on the contained filesystem path.
 *
 * The capability lookup is memoized per provider instance and logged once, so
 * which backend is serving configuration is visible in the boot log instead of
 * being something an operator has to infer.
 *
 * @param {string} ns - Raw namespace name
 * @returns {Object|null} The provider's document store, or null
 */
function documentsFor(ns) {
  const provider = getStorage();
  if (!provider) return null;
  if (provider !== describedProvider) {
    describedProvider = provider;
    const described = readRawNamespaces(provider);
    describedNamespaces = described.namespaces;
    if (describedNamespaces) {
      logger.info('Configuration is served by the storage provider', {
        component: COMPONENT,
        provider: provider.name,
        namespaces: [...describedNamespaces].sort().join(', ')
      });
    } else {
      logger.warn('Storage provider does not serve raw configuration namespaces', {
        component: COMPONENT,
        provider: provider.name,
        reason: described.hint,
        hint: 'Configuration is read and written on the filesystem path instead'
      });
    }
  }
  if (!describedNamespaces?.has(ns)) return null;
  return provider.documents || null;
}

/**
 * Resolve a namespace name or a contents-relative directory to both.
 *
 * `list()` and `resolveIdToPath()` are called with a namespace by the admin
 * routes and with a directory by `resourceLoader`, which is configured with
 * paths (`agents/profiles`) rather than namespace names.
 *
 * @param {string} nsOrDir - Namespace name, or a directory under `contents/`
 * @returns {{ns: string|null, dir: string}|null} The namespace (null when the
 *   directory is not a declared one) and its directory, or null when the
 *   argument names neither
 */
function resolveTarget(nsOrDir) {
  const declared = getRawNamespace(nsOrDir);
  if (declared) return { ns: nsOrDir, dir: declared.dir };
  if (typeof nsOrDir !== 'string' || nsOrDir.length === 0) return null;
  // Trailing slashes are trimmed by scanning rather than with `/\/+$/`, which
  // backtracks quadratically on a run of slashes that does not reach the end
  // of the string. The two remaining patterns are safe: a global replace of a
  // single character, and an anchored two-character prefix.
  let dir = nsOrDir.replaceAll('\\', '/').replace(/^\.\//, '');
  let end = dir.length;
  while (end > 0 && dir[end - 1] === '/') end -= 1;
  dir = dir.slice(0, end);
  if (!dir) return null;
  for (const [ns, descriptor] of Object.entries(CONFIG_NAMESPACES)) {
    if (descriptor.dir === dir) return { ns, dir };
  }
  return { ns: null, dir };
}

/**
 * What the line about a missing file names: the directory of a per-entity
 * file (`projects/`, `apps/`, `agents/profiles/`, every declared namespace but
 * `config`), else the path itself.
 *
 * A per-entity file is read by an id, and the id can be a caller's: E3 of the
 * iFinder browser loads `projects/<projectId>.json` for any `projectId` a user
 * sends, and a project id that names no project must reach no log line (plan
 * 4.8). A global file of `config/` is named by iHub, never by a caller, and
 * its name is what tells an operator which configuration is missing.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @returns {string} e.g. `projects/` for `projects/p_1.json`, `config/ui.json` for itself.
 */
function missingPathOf(relPath) {
  if (typeof relPath !== 'string') return relPath;
  const normalized = relPath.replaceAll('\\', '/').replace(/^\.\//, '');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash <= 0) return relPath;
  const dir = normalized.slice(0, lastSlash);
  const target = resolveTarget(dir);
  return target?.ns && target.ns !== 'config' ? `${dir}/` : relPath;
}

/**
 * Report a configuration file that is not there.
 *
 * A missing locale override stays silent — `configLoader` has always treated it
 * as the ordinary case — and everything else is a debug line, because the
 * layers above (`configCache`, `resourceLoader`) already report a missing
 * configuration in terms their caller understands. The line names the
 * directory of a per-entity file, not the file ({@link missingPathOf}).
 *
 * @param {string} relPath - Path relative to `contents/`
 * @returns {void}
 */
function logMissing(relPath) {
  if (typeof relPath === 'string' && relPath.includes('locales/')) return;
  logger.debug('Configuration file not available', {
    component: COMPONENT,
    path: missingPathOf(relPath)
  });
}

/**
 * Report a configuration file that exists but could not be used.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @param {string} kind - 'JSON' or 'text', for the message
 * @param {Error} error - The underlying failure
 * @returns {void}
 */
function logFailure(relPath, kind, error) {
  logger.error(`Error loading ${kind} ${relPath}:`, { component: COMPONENT, error });
}

/**
 * Resolve a contents-relative path to an absolute one inside `contents/`.
 *
 * A traversal attempt is logged and folded onto the file's base name rather
 * than rejected: the admin routes hand user-derived path fragments in here and
 * have always received a contained path back instead of an exception.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @returns {Promise<string>} Absolute path inside the contents directory
 */
async function resolveConfigPath(relPath) {
  const baseDir = contentsDir();
  const resolved = await resolveAndValidatePath(relPath, baseDir);
  if (resolved) return resolved;
  logger.warn(`Path traversal blocked in ConfigStore: ${relPath}`, { component: COMPONENT });
  return path.join(baseDir, path.basename(String(relPath)));
}

/**
 * Read a file under `contents/` as text, folding every failure into null.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @param {string} kind - 'JSON' or 'text', for the failure message
 * @returns {Promise<string|null>} File contents, or null
 */
/**
 * Page bodies, keyed by their contents-relative path.
 *
 * `loadText` used to sit behind a 60-second cache in `configLoader`, and
 * `configCache` never held page bodies, so removing that cache left its one
 * caller — `GET /api/pages/:id`, which serves every markdown and JSX page —
 * doing a containment walk and a full file read on every request.
 *
 * Validated by mtime and size rather than by a clock: a hit costs one `stat`,
 * and an edit is picked up on the very next request instead of up to a minute
 * later. That is what made the old cache worth removing — it could serve a
 * page an admin had just saved — and this keeps the property while getting the
 * work back.
 *
 * Bounded because the key comes from page configuration: an installation with
 * more pages than this keeps the most recently read ones, and the rest simply
 * pay what they paid before.
 */
const textCache = new Map();

/** Most page bodies an installation caches at once. */
const MAX_CACHED_TEXTS = 256;

/**
 * Forget one cached body. Called by every writer of `contents/` text, so a
 * save is visible on the next read without waiting for the mtime check to
 * disagree — which it would anyway, but only after the write has landed.
 *
 * @param {string} relPath - Path relative to `contents/`
 */
function invalidateText(relPath) {
  textCache.delete(String(relPath));
}

/**
 * Read a text file under `contents/`, reusing the last read while the file on
 * disk has not changed.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @returns {Promise<string|null>} Contents, or null when unreadable
 */
async function readTextCached(relPath) {
  const key = String(relPath);
  const cached = textCache.get(key);
  let filePath = cached?.filePath;
  if (!filePath) filePath = await resolveConfigPath(relPath);

  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (error) {
    textCache.delete(key);
    if (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR') {
      logMissing(relPath);
      return null;
    }
    logFailure(relPath, 'text', error);
    return null;
  }

  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.text;
  }

  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    textCache.delete(key);
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      logMissing(relPath);
      return null;
    }
    logFailure(relPath, 'text', error);
    return null;
  }

  // Oldest out first. Map preserves insertion order, and re-setting a key
  // that is already present does not move it — which is right here: a page
  // read constantly should not keep displacing itself.
  if (!textCache.has(key) && textCache.size >= MAX_CACHED_TEXTS) {
    textCache.delete(textCache.keys().next().value);
  }
  textCache.set(key, { filePath, mtimeMs: stat.mtimeMs, size: stat.size, text });
  return text;
}

async function readFromDisk(relPath, kind) {
  try {
    const filePath = await resolveConfigPath(relPath);
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      logMissing(relPath);
      return null;
    }
    logFailure(relPath, kind, error);
    return null;
  }
}

/**
 * {@link ConfigStore#updateJson} on the contained filesystem path: the read,
 * the change and the atomic write under a lock file next to the target.
 *
 * Unlike the lenient boot-path read, only a missing file reads as null here;
 * an unreadable or malformed one throws, so the change never replaces data
 * that is still there. With `replaceUnparseable`, a file that was read but is
 * not valid JSON is handed to `mutate` as `null` with `{ unparseable: true }`
 * instead; a file that could not be read (EACCES, EIO, …) still throws.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @param {(current: any|null, info: {unparseable: boolean}) => any|Promise<any>} mutate - See updateJson
 * @param {boolean} replaceUnparseable - See updateJson
 * @returns {Promise<{data: any|null, written: boolean}>}
 */
async function updateOnDisk(relPath, mutate, replaceUnparseable) {
  const filePath = await resolveConfigPath(relPath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  return withFileLock(
    `${filePath}.lock`,
    async () => {
      let text = null;
      try {
        text = await fs.readFile(filePath, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw new Error(`${relPath} exists but could not be read`, { cause: error });
        }
      }
      let current = null;
      let unparseable = false;
      if (text !== null) {
        try {
          current = JSON.parse(text);
        } catch (error) {
          if (!replaceUnparseable) {
            throw new Error(`${relPath} exists but could not be read`, { cause: error });
          }
          unparseable = true;
        }
      }
      const next = await mutate(current, { unparseable });
      if (next === undefined) return { data: current, written: false };
      await atomicWriteJSON(filePath, next);
      return { data: next, written: true };
    },
    { component: COMPONENT }
  );
}

/**
 * Run a whole-file write on the contained filesystem path under the lock
 * `updateOnDisk` and `removeNow` hold, so no writer of the file — in this
 * process or another worker — can land between another's read and write.
 *
 * @param {string} relPath - Path relative to `contents/`
 * @param {(filePath: string) => Promise<void>} write - Performs the write
 * @returns {Promise<void>}
 */
async function writeOnDisk(relPath, write) {
  const filePath = await resolveConfigPath(relPath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await withFileLock(`${filePath}.lock`, () => write(filePath), { component: COMPONENT });
}

/**
 * Delete one configuration file, wherever it lives (see {@link ConfigStore#remove}).
 *
 * @param {string} relPath - Path relative to `contents/`
 * @returns {Promise<boolean>}
 */
async function removeNow(relPath) {
  const location = parseRawRelPath(relPath);
  const documents = location ? documentsFor(location.ns) : null;
  if (documents) return documents.delete(location.ns, location.key);
  const filePath = await resolveConfigPath(relPath);
  // No `invalidateText` here: the next read's `stat` fails and drops the
  // entry on that path already. A line that cannot be made to matter is a
  // line the next reader has to work out is dead.
  return withFileLock(
    `${filePath}.lock`,
    async () => {
      try {
        await fs.unlink(filePath);
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },
    { component: COMPONENT }
  );
}

/**
 * List the JSON file names of a directory under `contents/`.
 *
 * Only names the raw store would accept are returned, so a directory lists the
 * same keys whichever side of the seam answers.
 *
 * @param {string} dir - Directory relative to `contents/`
 * @param {string} [prefix] - Keep only keys starting with this
 * @returns {Promise<string[]>} Keys (file names without `.json`), ascending
 */
async function listFromDisk(dir, prefix) {
  let entries;
  try {
    const dirPath = await resolveConfigPath(dir);
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
      logger.error('Unable to list configuration directory', {
        component: COMPONENT,
        dir,
        error: error.message
      });
    }
    return [];
  }
  const keys = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(RAW_DOC_EXT)) continue;
    const key = entry.name.slice(0, -RAW_DOC_EXT.length);
    if (!isValidId(key)) {
      // The same warning `RawDocumentStore._namespaceKeys` emits, for the same
      // reason, so the two sides of the seam report a dropped file alike: the
      // loader this replaced took every `*.json`, and a name that is not a
      // usable document key now stops appearing with nothing naming it.
      logger.warn('Configuration file name is not a usable document key; not listed', {
        component: COMPONENT,
        dir,
        entry: entry.name,
        hint: 'Rename it to letters, digits, dashes, dots and underscores'
      });
      continue;
    }
    if (prefix && !key.startsWith(prefix)) continue;
    keys.push(key);
  }
  return keys.sort();
}

/**
 * The configuration store.
 *
 * Instantiated once below; the class is exported so a test can hold an
 * independent instance.
 */
export class ConfigStore {
  /**
   * Read a JSON configuration file.
   *
   * @param {string} relPath - Path relative to `contents/`, e.g. `config/ui.json`
   * @param {Object} [_options] - Accepted for call-site compatibility. The
   *   former `useCache` flag is ignored: `configCache` is the cache, and the
   *   TTL cache that used to sit here was invisible to `refreshCacheEntry`.
   * @returns {Promise<any|null>} The parsed body, or null when the file is
   *   missing, unreadable or malformed
   */
  async readJson(relPath, _options = {}) {
    const location = parseRawRelPath(relPath);
    const documents = location ? documentsFor(location.ns) : null;
    if (documents) {
      try {
        const document = await documents.get(location.ns, location.key);
        if (document) return document.data ?? null;
        logMissing(relPath);
        return null;
      } catch (error) {
        logFailure(relPath, 'JSON', error);
        return null;
      }
    }
    const text = await readFromDisk(relPath, 'JSON');
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch (error) {
      logFailure(relPath, 'JSON', error);
      return null;
    }
  }

  /**
   * Whether a configuration file is present, whether or not it parses.
   *
   * {@link ConfigStore#readJson} folds missing, unreadable and malformed into
   * one `null`, which is right for the boot path and wrong for every
   * read-modify-write: a caller that reads `null`, treats it as a first run
   * and writes the result back replaces a corrupt file's entire contents with
   * whatever it happened to be adding. This is what separates the two cases.
   *
   * It does not use the namespace listing to answer. A listing drops the
   * documents it cannot parse — which is exactly the case this reports — so a
   * guard built on `list()` is dead precisely when it is needed.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @returns {Promise<boolean>} True when a file exists at that path
   */
  async exists(relPath) {
    const location = parseRawRelPath(relPath);
    const documents = location ? documentsFor(location.ns) : null;
    if (documents?.exists) {
      try {
        return await documents.exists(location.ns, location.key);
      } catch (error) {
        logFailure(relPath, 'existence', error);
        return false;
      }
    }
    const fullPath = await resolveConfigPath(relPath);
    if (!fullPath) return false;
    try {
      return (await fs.stat(fullPath)).isFile();
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      // Present but not readable is still present, and is the case a
      // read-modify-write must refuse to overwrite.
      return true;
    }
  }

  /**
   * A cheap change token of a JSON configuration file (inode, mtime and size),
   * for a caller that keeps its own parsed copy and wants to skip re-reading an
   * unchanged file. Equal tokens mean unchanged; null means "cannot tell", so
   * read. A provider without `probe` (not the local filesystem) always answers
   * null.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @returns {Promise<string|null>}
   */
  async probeJson(relPath) {
    const location = parseRawRelPath(relPath);
    const documents = location ? documentsFor(location.ns) : null;
    if (documents) {
      if (typeof documents.probe !== 'function') return null;
      return documents.probe(location.ns, location.key).catch(() => null);
    }
    try {
      const stat = await fs.stat(await resolveConfigPath(relPath));
      return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      return null;
    }
  }

  /**
   * Read a JSON configuration file, refusing to report a corrupt one as absent.
   *
   * Use this wherever the result is merged and written back. `readJson`'s
   * lenient `null` is a boot-path affordance — one broken app definition must
   * not stop the server — but on a write path it silently converts "I could
   * not read this" into "there was nothing here", and the save that follows
   * deletes everything the file held.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @returns {Promise<any|null>} The parsed body, or null when genuinely absent
   * @throws {Error} When the file is present but unreadable or malformed
   */
  async readJsonStrict(relPath) {
    const data = await this.readJson(relPath);
    if (data !== null) return data;
    if (await this.exists(relPath)) {
      throw new Error(`${relPath} exists but could not be read`);
    }
    return null;
  }

  /**
   * Read a text file under `contents/` — a page body, a renderer, a markdown
   * source.
   *
   * These are not raw documents: they are nested (`pages/<lang>/<id>.md`) and
   * not JSON, so `namespaces.js` does not declare them and the read stays on
   * the contained path.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @returns {Promise<string|null>} File contents, or null when it cannot be read
   */
  async readText(relPath) {
    return readTextCached(relPath);
  }

  /**
   * Write a JSON configuration file, atomically and byte for byte the way it
   * has always been written (`JSON.stringify(data, null, 2)`, no trailing
   * newline).
   *
   * @param {string} relPath - Path relative to `contents/`
   * @param {any} data - JSON-serializable body
   * @returns {Promise<void>}
   * @throws {Error} When the write fails; callers map that onto a response
   */
  async writeJson(relPath, data) {
    // Every save of the platform configuration passes here, and several routes
    // build it from the runtime cache, which holds secrets decrypted.
    if (path.posix.normalize(String(relPath)) === 'config/platform.json') {
      // Loaded on demand: it pulls in TokenStorageService, which resolves the
      // contents directory when first imported — too early for most callers.
      const { encryptPlatformSecrets } = await import('../../utils/configSecrets.js');
      data = await encryptPlatformSecrets(data);
    }
    // Behind and under the same locks as `updateJson`: a bare write landing
    // between an update's read and its write was erased by that write.
    await this.#serialize(relPath, async () => {
      const location = parseRawRelPath(relPath);
      const documents = location ? documentsFor(location.ns) : null;
      if (documents) {
        await documents.put(location.ns, location.key, data);
        return;
      }
      await writeOnDisk(relPath, filePath => atomicWriteJSON(filePath, data));
    });
  }

  /**
   * Write a JSON configuration file only when it does not exist yet.
   *
   * The create-or-fail check is atomic, so two concurrent admin creates cannot
   * both win and silently overwrite one another.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @param {any} data - JSON-serializable body
   * @returns {Promise<void>}
   * @throws {Error} With `code === 'EEXIST'` when the file already exists, the
   *   same shape `atomicCreateJSON` throws, so callers can map it onto 409
   */
  async createJson(relPath, data) {
    await this.#serialize(relPath, async () => {
      const location = parseRawRelPath(relPath);
      const documents = location ? documentsFor(location.ns) : null;
      if (documents) {
        try {
          await documents.put(location.ns, location.key, data, { etag: null });
        } catch (error) {
          if (error?.code !== 'ETAG_MISMATCH') throw error;
          const conflict = new Error(`Configuration file already exists: ${relPath}`, {
            cause: error
          });
          conflict.code = 'EEXIST';
          throw conflict;
        }
        return;
      }
      await writeOnDisk(relPath, filePath => atomicCreateJSON(filePath, data));
    });
  }

  /**
   * Read, change and write a JSON configuration file as one step, so that
   * concurrent writers — cluster workers sharing `contents/` — cannot drop
   * each other's changes.
   *
   * A `readJson` followed by a `writeJson` is last-write-wins: two workers
   * that read the same body and each add a record both write, and the second
   * write erases the first record. Here the write only lands on the body the
   * change was computed from. On the document path that is the provider's
   * `update` under the document's lock when it has one, else its etag
   * compare-and-set (a provider only serves configuration when it declares
   * conditional writes), retried with a fresh read on a conflict; on the
   * filesystem path it is a lock file every worker honours.
   *
   * `mutate` may run more than once, so it must derive everything from the
   * body it is handed and keep no effect of an earlier run.
   *
   * `mutate` runs while the file's lock is held, so it must not take another
   * file lock (no `updateJson`, `writeJson` or `withFileLock` of another file):
   * two workers doing that in opposite orders would wait on each other until
   * both time out. Read what it needs before the call, write the rest after.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @param {(current: any|null) => any|Promise<any>} mutate - Gets a private
   *   copy of the current body (null when the file does not exist) and returns
   *   the body to write, or `undefined` to leave the file as it is
   * @param {Object} [options]
   * @param {number} [options.attempts=16] - Conflicting writes tolerated before giving up
   * @param {boolean} [options.replaceUnparseable=false] - On the filesystem
   *   path, call `mutate(null, { unparseable: true })` under the same lock when
   *   the file was read but is not valid JSON, so a full replacement can repair
   *   it. A file that could not be read still throws, and so does the document
   *   path, which cannot tell a malformed document from an unreadable one.
   * @returns {Promise<{data: any|null, written: boolean, etag?: string|null}>} The
   *   body now stored and whether this call wrote it; on a write through the
   *   provider also the stored etag (see ConfigCache#setCacheEntry)
   * @throws {Error} When the file exists but cannot be read or parsed (a
   *   change computed from nothing would erase it), when `mutate` throws, or
   *   with `code === 'ETAG_MISMATCH'` when every attempt met a conflicting write
   */
  async updateJson(relPath, mutate, { attempts = 16, replaceUnparseable = false } = {}) {
    // Updates of one file from this process queue behind each other, so the
    // compare-and-set below only ever races other processes — a handful of
    // workers — rather than every request this worker is serving.
    return this.#serialize(relPath, () =>
      this.#updateJsonNow(relPath, mutate, attempts, replaceUnparseable)
    );
  }

  /** Writers of each file in flight in this process, by path. */
  #updateQueues = new Map();

  /** The paths whose writer slot the current async call chain already holds. */
  #held = new AsyncLocalStorage();

  /**
   * Run `task` as the only writer of `relPath` in this process: behind every
   * earlier `updateJson`, `writeJson`, `createJson`, `writeText` and `remove`
   * of the same path. Across processes the disk path then takes the file lock.
   *
   * The slot is not reentrant — a writer waiting for its own slot would wait
   * forever — so a write to a path from inside a `mutate` of that same path
   * fails at once with a message naming the cause instead of hanging until the
   * lock times out. Return the new body from `mutate` instead.
   */
  #serialize(relPath, task) {
    const queueKey = String(relPath);
    const held = this.#held.getStore();
    if (held?.has(queueKey)) {
      return Promise.reject(
        new Error(
          `Nested write to ${queueKey} from inside an update of the same file would deadlock; ` +
            'return the new body from the mutate function instead'
        )
      );
    }
    const previous = this.#updateQueues.get(queueKey) || Promise.resolve();
    const run = previous.then(() => this.#held.run(new Set([...(held || []), queueKey]), task));
    const settled = run.catch(() => {
      /* a failed write is reported to its caller, not to the next in line */
    });
    this.#updateQueues.set(queueKey, settled);
    settled.then(() => {
      if (this.#updateQueues.get(queueKey) === settled) this.#updateQueues.delete(queueKey);
    });
    return run;
  }

  async #updateJsonNow(relPath, mutate, attempts, replaceUnparseable) {
    const location = parseRawRelPath(relPath);
    const documents = location ? documentsFor(location.ns) : null;
    if (!documents) return updateOnDisk(relPath, mutate, replaceUnparseable);

    // A provider that can change a document under its lock does: the compare-and-set
    // below, with a users.json rewrite per acknowledgement from several workers at once,
    // lost round after round and ran out of attempts (a 409 to the person confirming).
    if (typeof documents.update === 'function') {
      const outcome = await documents.update(location.ns, location.key, mutate);
      if (outcome) return outcome;
    }

    for (let attempt = 1; ; attempt++) {
      const document = await documents.get(location.ns, location.key);
      if (!document && (await this.exists(relPath))) {
        throw new Error(`${relPath} exists but could not be read`);
      }
      const current = document ? structuredClone(document.data ?? null) : null;
      const next = await mutate(current, { unparseable: false });
      if (next === undefined) return { data: current, written: false };
      try {
        const stored = await documents.put(location.ns, location.key, next, {
          etag: document ? document.etag : null
        });
        return { data: next, written: true, etag: stored?.etag ?? null };
      } catch (error) {
        if (error?.code !== 'ETAG_MISMATCH' || attempt >= attempts) throw error;
        // Another process wrote in between. Spread the retries so two workers
        // that collided once do not collide again on the same tick.
        await new Promise(resolve => setTimeout(resolve, Math.random() * 10 * attempt));
      }
    }
  }

  /**
   * Write a text file under `contents/` — the counterpart of
   * {@link ConfigStore#readText}, on the contained path for the same reason.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @param {string} text - File contents
   * @returns {Promise<void>}
   */
  async writeText(relPath, text) {
    await this.#serialize(relPath, () =>
      writeOnDisk(relPath, filePath => atomicWriteFile(filePath, text, 'utf8'))
    );
    // The mtime check catches almost every edit on its own. What it cannot
    // catch is a write that lands within the filesystem's mtime resolution of
    // the cached read *and* produces the same number of bytes — a one-word
    // correction saved twice in a second, on a filesystem with coarse
    // timestamps. Dropping the entry outright makes the store's own writes
    // exact rather than probable.
    invalidateText(relPath);
  }

  /**
   * Delete a configuration file.
   *
   * @param {string} relPath - Path relative to `contents/`
   * @returns {Promise<boolean>} True when a file was removed, false when there
   *   was nothing to remove
   */
  remove(relPath) {
    // Behind the updates of the same file from this process, and on disk
    // under the same file lock `updateOnDisk` takes: a delete that slipped
    // between an update's read and its atomic write was undone by that
    // write, and reported success for a file that survived.
    return this.#serialize(relPath, () => removeNow(relPath));
  }

  /**
   * The keys a namespace holds.
   *
   * Keys are file names without the `.json` extension. A document's own `id`
   * field may differ from its key — see {@link ConfigStore#resolveIdToPath}.
   *
   * @param {string} nsOrDir - Namespace name, or a directory under `contents/`
   * @param {Object} [options]
   * @param {string} [options.prefix] - Keep only keys starting with this
   * @returns {Promise<string[]>} Keys in ascending order; empty when the
   *   namespace holds nothing or cannot be listed
   */
  async list(nsOrDir, { prefix } = {}) {
    const target = resolveTarget(nsOrDir);
    if (!target) return [];
    const documents = target.ns ? documentsFor(target.ns) : null;
    if (!documents) return listFromDisk(target.dir, prefix);
    try {
      const keys = [];
      let cursor = null;
      do {
        const page = await documents.list(target.ns, {
          prefix,
          includeData: false,
          limit: LIST_PAGE_SIZE,
          cursor: cursor || undefined
        });
        for (const item of page.items) keys.push(item.key);
        cursor = page.nextCursor || null;
      } while (cursor);
      return keys;
    } catch (error) {
      logger.error('Unable to list configuration namespace', {
        component: COMPONENT,
        namespace: target.ns,
        error: error.message
      });
      return [];
    }
  }

  /**
   * Every document a namespace holds, with the path each one came from.
   *
   * One pass instead of a listing followed by a read per key: the store reads
   * each file to page a namespace anyway. Files that do not parse are skipped,
   * exactly as a single read of them would resolve to null.
   *
   * @param {string} nsOrDir - Namespace name, or a directory under `contents/`
   * @param {Object} [options]
   * @param {string} [options.prefix] - Keep only keys starting with this
   * @param {boolean} [options.strict=false] - Throw instead of skipping when
   *   a document cannot be read or the namespace cannot be listed
   * @returns {Promise<Array<{key: string, path: string, data: any}>>} Documents
   *   in ascending key order
   */
  async listDocuments(nsOrDir, { prefix, strict = false } = {}) {
    const target = resolveTarget(nsOrDir);
    if (!target) return [];
    const documents = target.ns ? documentsFor(target.ns) : null;
    if (documents) {
      try {
        const items = [];
        let cursor = null;
        do {
          const page = await documents.list(target.ns, {
            prefix,
            limit: LIST_PAGE_SIZE,
            cursor: cursor || undefined
          });
          // `strict`: a document the store passed over makes the set short.
          if (strict && page.skipped > 0) {
            throw new Error(
              `${page.skipped} configuration document(s) in ${target.dir} could not be read`
            );
          }
          for (const item of page.items) {
            items.push({
              key: item.key,
              path: `${target.dir}/${item.key}${RAW_DOC_EXT}`,
              data: item.data
            });
          }
          cursor = page.nextCursor || null;
        } while (cursor);
        return items;
      } catch (error) {
        logger.error('Unable to read configuration namespace', {
          component: COMPONENT,
          namespace: target.ns,
          error: error.message
        });
        // `strict`: a caller that must know the whole set (a sweep that
        // deletes what no document names) gets the failure, not a short list.
        if (strict) throw error;
        return [];
      }
    }
    const keys = await listFromDisk(target.dir, prefix);
    const items = [];
    for (const key of keys) {
      const relPath = `${target.dir}/${key}${RAW_DOC_EXT}`;
      const data = await this.readJson(relPath);
      if (data === null) {
        if (strict) throw new Error(`Configuration document ${relPath} could not be read`);
        continue;
      }
      items.push({ key, path: relPath, data });
    }
    return items;
  }

  /**
   * The path a resource id lives at.
   *
   * A file name is allowed to diverge from the `id` inside it, so writing an
   * app back to `<id>.json` without looking would fork it into two files. This
   * mirrors what the admin routes have always done by hand: the expected file
   * name wins when it exists, otherwise the namespace is searched for the
   * document carrying the id, and only a resource that exists nowhere falls
   * back to `<id>.json` — which is the right answer when creating one.
   *
   * @param {string} nsOrDir - Namespace name, or a directory under `contents/`
   * @param {string} id - Resource id
   * @param {Object} [options]
   * @param {boolean} [options.createIfMissing=true] - Fall back to
   *   `<id>.json` for a resource that exists nowhere. False answers null
   *   instead, which is what a read wants: a 404, rather than a path to a file
   *   that does not exist and an update that quietly creates it.
   * @returns {Promise<string|null>} Path relative to `contents/`, or null when
   *   the namespace or the id is not usable as a file name — or when the
   *   resource does not exist and `createIfMissing` is false
   */
  async resolveIdToPath(nsOrDir, id, { createIfMissing = true } = {}) {
    const target = resolveTarget(nsOrDir);
    if (!target || !isValidId(id)) return null;
    const expected = `${target.dir}/${id}${RAW_DOC_EXT}`;
    if ((await this.readJson(expected)) !== null) return expected;
    const documents = await this.listDocuments(target.ns || target.dir);
    const match = documents.find(item => item.data?.id === id);
    if (match) return match.path;
    // `createIfMissing: false` is what a *read* wants: null, so the caller can
    // answer 404 rather than be handed a path to a file that does not exist
    // and quietly create it. Writers want the opposite, which is why the
    // default stays as it is.
    return createIfMissing ? expected : null;
  }
}

/** The process-wide configuration store. */
export const configStore = new ConfigStore();

export default configStore;
