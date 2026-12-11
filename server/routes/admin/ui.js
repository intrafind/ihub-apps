// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import crypto from 'node:crypto';
import multer from 'multer';
import path, { join } from 'node:path';
import fs from 'node:fs';
import { getContentsPath } from '../../utils/contentsPath.js';
import configCache from '../../configCache.js';
import configStore from '../../services/config/ConfigStore.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { authRequired } from '../../middleware/authRequired.js';
import { buildServerPath } from '../../utils/basePath.js';
import { resolveAndValidatePath } from '../../utils/pathSecurity.js';
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';
import { recordUpload } from '../../telemetry/metrics.js';
import { logAudit } from '../../services/AuditLogService.js';
import { APP_ID_PATTERN, APP_ID_MAX_LENGTH } from '../../../shared/validationPatterns.js';
import { sendCreated, segment } from '../../utils/created.js';
import { assertIfMatch, revisionOf, setRevisionHeaders } from '../../utils/configRevision.js';
import { LOOKS, parseLook } from '../../../shared/looks.js';
import { guardContrast, validateImportedTokens } from '../../../shared/theme/ifinderTokens.js';
import { IMPORT_SOURCES, IMPORT_SOURCE_SYNC } from '../../../shared/theme/ifinderThemeImport.js';
import {
  keepServerOwnedSync,
  withoutServerOwnedSync
} from '../../services/theme/themeSyncState.js';
import {
  describeThemeSync,
  forgetThemeSyncIdentity,
  syncThemeFromIfinder
} from '../../services/theme/ifinderThemeSync.js';
import { isIFinderConfigured } from '../../services/integrations/ifinderConfig.js';
import { findInvalidThemeColors } from '../../../shared/theme/themeValidation.js';

/**
 * Views `ui.json → startPage.defaultPage` may name as the "/" route: the
 * personalized start page, the apps browser, a content page (`defaultPageId`)
 * or an app (`defaultPageAppId`). Mirrored on the client in utils/homePage.js.
 */
const VALID_DEFAULT_PAGES = ['start', 'apps', 'page', 'app'];

/**
 * How the start page and the sidebar rank the apps that are neither favorites
 * nor admin-picked defaults. Mirrored on the client in utils/appShortcuts.js.
 */
const VALID_APP_SHORTCUT_MODES = ['order', 'recent'];

/** Upper bound for `startPage.appsCount` / `sidebarAppsCount` / `sidebarChatsCount`. */
const MAX_APP_SHORTCUTS = 12;

/** Nobody curates more default apps than this; the counts cap the lists anyway. */
const MAX_FEATURED_APPS = 50;

/** The UI configuration, as a path relative to `contents/`. */
const UI_FILE = 'config/ui.json';

/**
 * The revision of `ui.json` as the UI form sees it: the stored body without
 * `pages` and without what the iFinder theme sync writes (the status fields of
 * `theme.sync`, a synced `theme.imported`; services/theme/themeSyncState.js).
 * The save keeps the stored page registry and the synced values whatever it is
 * sent, so a page created, changed or deleted after the form loaded, or a sync
 * that ran meanwhile, cannot conflict with it and must not make its save fail
 * with 412. GET, POST and the `If-Match` comparison all use this one definition.
 *
 * @param {Object|null} stored - The stored `ui.json`, `null` when missing
 * @returns {string}
 */
export function uiRevisionOf(stored) {
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) {
    return revisionOf(stored);
  }
  const withoutPages = { ...stored };
  delete withoutPages.pages;
  return revisionOf(withoutServerOwnedSync(withoutPages));
}

export default function registerAdminUIRoutes(app) {
  // Configure multer for file uploads
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      const uploadDir = getContentsPath('uploads', 'assets');
      // Create directory if it doesn't exist
      if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
      }
      cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
      // Generate unique filename with timestamp
      const uniqueSuffix = Date.now() + '-' + crypto.randomBytes(6).toString('hex');
      const ext = path.extname(file.originalname);
      const name = path.basename(file.originalname, ext);
      cb(null, `${name}-${uniqueSuffix}${ext}`);
    }
  });

  const fileFilter = (req, file, cb) => {
    // Allow only specific file types for UI assets
    const allowedTypes = [
      'image/svg+xml',
      'image/png',
      'image/jpeg',
      'image/jpg',
      'image/x-icon',
      'image/vnd.microsoft.icon'
    ];
    const allowedExtensions = ['.svg', '.png', '.jpg', '.jpeg', '.ico'];

    const ext = path.extname(file.originalname).toLowerCase();

    if (allowedTypes.includes(file.mimetype) && allowedExtensions.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only SVG, PNG, JPG, and ICO files are allowed.'), false);
    }
  };

  const upload = multer({
    storage,
    limits: {
      fileSize: 2 * 1024 * 1024, // 2MB limit
      files: 1 // Single file per request
    },
    fileFilter
  });

  /**
   * Upload asset file (logo, icon, favicon, etc.)
   */
  app.post(
    buildServerPath('/api/admin/ui/upload-asset'),
    authRequired,
    adminAuth,
    upload.single('asset'),
    (req, res) => {
      if (!req.file) {
        recordUpload('admin_asset', 'rejected_other');
        throw new ServiceError('BAD_REQUEST', 'No file uploaded');
      }
      recordUpload('admin_asset', 'accepted', req.file.size);

      const { assetType = 'general', description = '' } = req.body;

      // Generate public URL for the uploaded file
      const publicUrl = `/uploads/assets/${req.file.filename}`;

      const assetInfo = {
        id: req.file.filename,
        originalName: req.file.originalname,
        filename: req.file.filename,
        path: req.file.path,
        publicUrl,
        size: req.file.size,
        mimetype: req.file.mimetype,
        assetType,
        description,
        uploadedAt: new Date().toISOString(),
        uploadedBy: req.user?.username || 'admin'
      };

      logAudit({
        req,
        action: 'create',
        resource: 'uiAsset',
        resourceId: assetInfo.filename,
        summary: `Uploaded UI asset ${assetInfo.filename}`
      });

      sendCreated(res, `/uploads/assets/${segment(req.file.filename)}`, assetInfo);
    }
  );

  /**
   * List uploaded assets
   */
  app.get(buildServerPath('/api/admin/ui/assets'), authRequired, adminAuth, (req, res) => {
    const assetsDir = getContentsPath('uploads', 'assets');

    // Create directory if it doesn't exist
    if (!fs.existsSync(assetsDir)) {
      fs.mkdirSync(assetsDir, { recursive: true });
      return res.json({ items: [] });
    }

    const files = fs.readdirSync(assetsDir);
    const assets = files
      .filter(filename => {
        // Filter out hidden files and directories
        return !filename.startsWith('.') && filename.length > 0;
      })
      .map(filename => {
        try {
          const filepath = join(assetsDir, filename);
          const stats = fs.statSync(filepath);

          // Skip directories
          if (stats.isDirectory()) {
            return null;
          }

          const ext = path.extname(filename).toLowerCase();

          return {
            id: filename,
            filename,
            publicUrl: `/uploads/assets/${filename}`,
            size: stats.size,
            mimetype: getMimeType(ext),
            uploadedAt: stats.mtime.toISOString(),
            isImage: ['.svg', '.png', '.jpg', '.jpeg', '.ico'].includes(ext)
          };
        } catch (statError) {
          logger.warn('Error reading file stats', {
            component: 'AdminUI',
            filename,
            error: statError.message
          });
          return null;
        }
      })
      .filter(asset => asset !== null)
      .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));

    res.json({ items: assets });
  });

  /**
   * Delete asset
   */
  app.delete(
    buildServerPath('/api/admin/ui/assets/:id'),
    authRequired,
    adminAuth,
    async (req, res) => {
      const { id } = req.params;
      const assetsDir = getContentsPath('uploads', 'assets');

      // Validate path stays within assets directory (prevents traversal)
      const filepath = await resolveAndValidatePath(id, assetsDir);
      if (!filepath) {
        throw new ServiceError('BAD_REQUEST', 'Invalid asset id');
      }

      if (!fs.existsSync(filepath)) {
        throw new ServiceError('NOT_FOUND', 'Asset not found');
      }

      fs.unlinkSync(filepath);

      logAudit({
        req,
        action: 'delete',
        resource: 'uiAsset',
        resourceId: id,
        summary: `Deleted UI asset ${id}`
      });

      res.status(204).end();
    }
  );

  /**
   * Get UI configuration
   */
  app.get(buildServerPath('/api/admin/ui/config'), authRequired, adminAuth, async (req, res) => {
    // Body and revision come from the same read of the stored file, which is
    // what a save with `If-Match` is compared against. The runtime cache can
    // lag behind another worker's write, and a stale body paired with a fresh
    // revision would let a save erase that write. The cache is only the
    // fallback when there is no readable file (the revision is then that of a
    // missing file, as the save sees it).
    const stored = await configStore.readJson(UI_FILE);
    const body = stored ?? configCache.getUI()?.data ?? {};

    setRevisionHeaders(res, uiRevisionOf(stored));
    res.json(body);
  });

  /**
   * Update UI configuration.
   *
   * Replaces `ui.json` with `config`, except `pages`: the content pages are
   * owned by the pages routes (`/api/admin/pages`), so the registry stored on
   * disk is always kept and a `pages` member in the request is ignored. A UI
   * form opened before a page was created can therefore no longer delete it.
   *
   * Optional `If-Match` (the `ETag` of GET /api/admin/ui/config): a stale one
   * is refused with 412 `PRECONDITION_FAILED` and nothing is written. The 204
   * carries the new `ETag`.
   *
   * `theme.imported: null` removes the stored iFinder import; a missing
   * `theme.imported` keeps colours synced from iFinder (`keepServerOwnedSync`).
   */
  app.post(buildServerPath('/api/admin/ui/config'), authRequired, adminAuth, async (req, res) => {
    const { config } = req.body;

    if (!config || typeof config !== 'object') {
      throw new ServiceError('BAD_REQUEST', 'Invalid configuration data');
    }

    // Validate the configuration structure (basic validation)
    validateUIConfig(config);

    // Read, compare and write under the file's update lock, the repair of an
    // unparseable file included: two repairs cannot both pass the check.
    const { data: stored } = await configStore.updateJson(
      UI_FILE,
      (current, { unparseable } = {}) => {
        if (unparseable) {
          // The stored file was read but is not valid JSON (edited by hand). A
          // full save replaces the whole file, so it is the admin's way to
          // repair it. There is no stored body: the read answered the revision
          // of a missing file and served the runtime cache, so `If-Match` is
          // checked against a missing file, and the `pages` registry is the one
          // the form sent (from that cache), since none can be read from disk.
          // A file that could not be read at all (EACCES, EIO) is not repaired:
          // `updateJson` throws for it.
          logger.warn('ui.json could not be parsed; the UI configuration save replaces it', {
            component: 'AdminUI'
          });
          assertIfMatch(req, null, 'ui', uiRevisionOf);
          const repaired = { ...config };
          // `theme.imported: null` asks to remove the import; it is not stored.
          if (repaired.theme?.imported === null) {
            repaired.theme = { ...repaired.theme };
            delete repaired.theme.imported;
          }
          return repaired;
        }
        assertIfMatch(req, current, 'ui', uiRevisionOf);
        const next = { ...config };
        if (current?.pages !== undefined) next.pages = current.pages;
        else delete next.pages;
        return keepServerOwnedSync(next, current);
      },
      { replaceUnparseable: true }
    );

    // Refresh the cache
    await configCache.refreshCacheEntry(UI_FILE);

    // With the iFinder theme sync off, the daily run needs nobody to sign in
    // as: the stored admin identity goes (#4233, personal data).
    if (stored?.theme?.sync?.enabled !== true) await forgetThemeSyncIdentity();

    logAudit({
      req,
      action: 'update',
      resource: 'uiConfig',
      summary: 'Updated UI configuration'
    });

    setRevisionHeaders(res, uiRevisionOf(stored));
    res.status(204).end();
  });

  /**
   * The iFinder theme sync (#4233) as Theme & styles shows it: whether an
   * iFinder integration is set up (`available`), whether the sync is on, how
   * the last attempt went, when the daily run comes next, and as whom it
   * signs in to iFinder.
   */
  app.get(
    buildServerPath('/api/admin/ui/theme/ifinder-sync'),
    authRequired,
    adminAuth,
    async (req, res) => {
      res.json(await describeThemeSync());
    }
  );

  /**
   * Sync the theme from iFinder now (#4233): fetch iFinder's token values,
   * validate them and store them as `theme.imported` (`source: 'ifinder-sync'`).
   * When iFinder accepts the sign-in and the sync is on, the admin who asks is
   * who the daily run signs in to iFinder as from then on.
   *
   * 200 with `{ outcome, accepted, rejected, fallbacks, theme: { imported, sync }, state }`
   * when iFinder answered with values (`synced`) or with "not changed"
   * (`not_modified`). A click while a sync is already running in this process
   * (the daily run, or another admin's click) gets that run's result instead of
   * starting another, so the 200 can also be `{ outcome: 'disabled' }`: a daily
   * run that found the sync switched off; nothing was asked or stored. 409 THEME_SYNC_NOT_CONFIGURED without an iFinder
   * integration; 502 THEME_SYNC_FAILED (`details: { status, reason }`) when
   * iFinder could not be asked, refused, or sent nothing usable: the colours of
   * the last good sync stay, and `theme.sync` records the failure.
   */
  app.post(
    buildServerPath('/api/admin/ui/theme/_sync-from-ifinder'),
    authRequired,
    adminAuth,
    async (req, res) => {
      if (!isIFinderConfigured()) {
        throw new ServiceError(
          'THEME_SYNC_NOT_CONFIGURED',
          'Set up the iFinder integration before syncing the theme from iFinder'
        );
      }
      const result = await syncThemeFromIfinder({ trigger: 'manual', user: req.user });
      logAudit({
        req,
        action: 'update',
        resource: 'uiConfig',
        summary: `Synced the theme from iFinder: ${result.outcome}`
      });
      if (result.outcome === 'failed' || result.outcome === 'invalid') {
        throw new ServiceError('THEME_SYNC_FAILED', 'The theme could not be synced from iFinder', {
          details: { status: result.outcome, reason: result.reason || 'unknown' }
        });
      }
      res.json({
        outcome: result.outcome,
        accepted: result.accepted ?? 0,
        rejected: result.rejected ?? 0,
        fallbacks: result.fallbacks ?? 0,
        theme: { imported: result.theme?.imported ?? null, sync: result.theme?.sync ?? null },
        state: await describeThemeSync()
      });
    }
  );

  /**
   * Replace the disclaimer (welcome popup, chat hint, version). It has its own page
   * (Admin → Disclaimer), so it is saved on its own: a stale UI Customization tab
   * cannot overwrite it, and saving it cannot overwrite the rest of the config.
   */
  app.put(
    buildServerPath('/api/admin/ui/disclaimer'),
    authRequired,
    adminAuth,
    async (req, res) => {
      const disclaimer = req.body;
      validateDisclaimer(disclaimer);

      const current = configCache.getUI()?.data;
      if (!current || typeof current !== 'object') {
        throw new ServiceError('INTERNAL_ERROR', 'UI configuration is not loaded');
      }

      await configStore.writeJson('config/ui.json', { ...current, disclaimer });
      await configCache.refreshCacheEntry('config/ui.json');

      logAudit({
        req,
        action: 'update',
        resource: 'uiConfig',
        resourceId: 'disclaimer',
        summary: 'Updated disclaimer'
      });

      res.json(disclaimer);
    }
  );

  /**
   * Backup UI configuration
   */
  app.post(buildServerPath('/api/admin/ui/backup'), authRequired, adminAuth, async (req, res) => {
    const uiConfig = configCache.getUI();
    const currentConfig = uiConfig?.data || {};
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    // `backups/` is not a configuration namespace, so this lands on the
    // contained path — the store creates the directory on the way.
    await configStore.writeJson(`backups/ui-config-backup-${timestamp}.json`, currentConfig);

    logAudit({
      req,
      action: 'export',
      resource: 'uiConfig',
      resourceId: `ui-config-backup-${timestamp}.json`,
      summary: 'Backed up UI configuration'
    });

    res.json({ backupPath: `backups/ui-config-backup-${timestamp}.json` });
  });

  // Helper functions (defined within the scope of registerAdminUIRoutes)
  function getMimeType(ext) {
    const mimeTypes = {
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.ico': 'image/x-icon'
    };
    return mimeTypes[ext] || 'application/octet-stream';
  }

  function validateLocalizedMap(value, name) {
    if (value === undefined || value === null) return;
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new ServiceError('BAD_REQUEST', `${name} must be a localized object`);
    }
    for (const [language, text] of Object.entries(value)) {
      if (typeof text !== 'string') {
        throw new ServiceError('BAD_REQUEST', `${name}.${language} must be a string`);
      }
    }
  }

  function validateDisclaimer(disclaimer) {
    if (!disclaimer || typeof disclaimer !== 'object' || Array.isArray(disclaimer)) {
      throw new ServiceError('BAD_REQUEST', 'disclaimer must be an object');
    }
    if (disclaimer.enabled !== undefined && typeof disclaimer.enabled !== 'boolean') {
      throw new ServiceError('BAD_REQUEST', 'disclaimer.enabled must be a boolean');
    }
    for (const field of ['title', 'text', 'hint']) {
      validateLocalizedMap(disclaimer[field], `disclaimer.${field}`);
    }
    for (const field of ['version', 'updated']) {
      const value = disclaimer[field];
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new ServiceError('BAD_REQUEST', `disclaimer.${field} must be a string`);
      }
    }
    // The link ends up in `window.open` on the chat hint: a web address or a path.
    const { link } = disclaimer;
    if (link !== undefined && link !== null && link !== '') {
      if (typeof link !== 'string' || !/^(https?:\/\/|\/(?!\/))/i.test(link)) {
        throw new ServiceError(
          'BAD_REQUEST',
          'disclaimer.link must be an http(s) address or a path starting with /'
        );
      }
    }
  }

  /**
   * Validates `theme.imported`, an iFinder theme imported under Theme & styles
   * (#4222) or synced from iFinder (#4233):
   * `{ source: 'ifinder-file' | 'ifinder-sync', importedAt, tokens }`. Every token is
   * checked with the same rules as the import and the host theme bridge
   * (`validateImportedTokens`) and the same contrast guard (`guardContrast`,
   * shared/theme/ifinderTokens.js), which the editor applied already; a refused token
   * is answered as one entry of `errors`, pointing at the token.
   *
   * `null` is accepted: it removes the stored import (`keepServerOwnedSync`).
   *
   * @param {unknown} imported
   * @throws {ServiceError} BAD_REQUEST for a wrong shape, VALIDATION_FAILED for refused tokens
   */
  function validateImportedTheme(imported) {
    if (imported === null) return;
    if (typeof imported !== 'object' || Array.isArray(imported)) {
      throw new ServiceError('BAD_REQUEST', 'theme.imported must be an object');
    }
    const unknown = Object.keys(imported).filter(
      key => !['source', 'importedAt', 'tokens'].includes(key)
    );
    if (unknown.length > 0) {
      throw new ServiceError(
        'BAD_REQUEST',
        `theme.imported has unknown keys: ${unknown.join(', ')}`
      );
    }
    if (!IMPORT_SOURCES.includes(imported.source)) {
      throw new ServiceError(
        'BAD_REQUEST',
        `theme.imported.source must be one of: ${IMPORT_SOURCES.join(', ')}`
      );
    }
    if (
      imported.importedAt !== undefined &&
      (typeof imported.importedAt !== 'string' || Number.isNaN(Date.parse(imported.importedAt)))
    ) {
      throw new ServiceError('BAD_REQUEST', 'theme.imported.importedAt must be a date');
    }
    // Synced colours are the server's: the save replaces them with the stored
    // ones (keepServerOwnedSync), so the form's copy is not validated.
    if (imported.source === IMPORT_SOURCE_SYNC) return;
    const { accepted, rejected } = validateImportedTokens(imported.tokens);
    // The contrast guard, as in the editor: a crafted request must not store
    // colours that make text unreadable (shared/theme/ifinderTokens.js).
    if (rejected.length === 0) {
      for (const fallback of guardContrast(accepted).fallbacks) {
        for (const token of fallback.tokens) rejected.push({ key: token, reason: 'contrast' });
      }
    }
    if (rejected.length > 0) {
      throw new ServiceError('VALIDATION_FAILED', 'theme.imported.tokens has invalid values', {
        details: rejected.map(({ key, reason }) => ({
          path:
            key === '*' ? ['theme', 'imported', 'tokens'] : ['theme', 'imported', 'tokens', key],
          code: reason,
          message: `${key === '*' ? 'tokens' : key}: ${reason}`
        }))
      });
    }
  }

  /**
   * Validates `theme.sync`, the iFinder theme sync (#4233). The form sets only
   * `enabled`; the status fields are the server's and are replaced by the
   * stored ones on save (`keepServerOwnedSync`).
   *
   * @param {unknown} sync
   * @throws {ServiceError} BAD_REQUEST for a wrong shape
   */
  function validateThemeSync(sync) {
    if (sync === null || typeof sync !== 'object' || Array.isArray(sync)) {
      throw new ServiceError('BAD_REQUEST', 'theme.sync must be an object');
    }
    if (sync.enabled !== undefined && typeof sync.enabled !== 'boolean') {
      throw new ServiceError('BAD_REQUEST', 'theme.sync.enabled must be a boolean');
    }
  }

  function validateUIConfig(config) {
    // Basic validation for UI configuration structure
    const requiredSections = ['title', 'header', 'footer'];

    for (const section of requiredSections) {
      if (!config.hasOwnProperty(section)) {
        throw new ServiceError('BAD_REQUEST', `Missing required section: ${section}`);
      }
    }

    // The site title is a `{ lang: text }` map; each text may be `$t(product.name)`.
    validateLocalizedMap(config.title, 'title');

    // The disclaimer has its own endpoint, but a full save carries it along.
    if (config.disclaimer !== undefined) validateDisclaimer(config.disclaimer);

    // Theme colours become CSS custom properties: an invalid one (`e30613`
    // without `#`) would make every colour derived from it invalid on screen.
    const colorProblems = findInvalidThemeColors(config.theme);
    if (colorProblems.length > 0) {
      throw new ServiceError('VALIDATION_FAILED', 'Invalid theme colour', {
        details: colorProblems.map(({ pointer, code, message }) => ({
          path: pointer.split('/').slice(1),
          code,
          message
        }))
      });
    }

    // Validate header section
    if (config.header && typeof config.header !== 'object') {
      throw new ServiceError('BAD_REQUEST', 'Header section must be an object');
    }

    // Validate footer section
    if (config.footer && typeof config.footer !== 'object') {
      throw new ServiceError('BAD_REQUEST', 'Footer section must be an object');
    }

    // Validate theme section if present: `theme.look` picks the IntraFind or
    // Classic look (shared/looks.js); a missing key means IntraFind.
    if (config.theme !== undefined) {
      if (
        typeof config.theme !== 'object' ||
        config.theme === null ||
        Array.isArray(config.theme)
      ) {
        throw new ServiceError('BAD_REQUEST', 'theme section must be an object');
      }
      if (config.theme.look !== undefined && parseLook(config.theme.look) === null) {
        throw new ServiceError('BAD_REQUEST', `theme.look must be one of: ${LOOKS.join(', ')}`);
      }
      if (config.theme.imported !== undefined) validateImportedTheme(config.theme.imported);
      if (config.theme.sync !== undefined) validateThemeSync(config.theme.sync);
    }

    // Validate pwa section if present
    if (config.pwa !== undefined) {
      if (typeof config.pwa !== 'object') {
        throw new ServiceError('BAD_REQUEST', 'pwa section must be an object');
      }
      const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
      const VALID_DISPLAYS = ['standalone', 'fullscreen', 'minimal-ui', 'browser'];
      const { pwa } = config;
      if (pwa.themeColor && !HEX_COLOR.test(pwa.themeColor)) {
        throw new ServiceError(
          'BAD_REQUEST',
          'pwa.themeColor must be a valid 6-digit hex color (e.g. #003557)'
        );
      }
      if (pwa.backgroundColor && !HEX_COLOR.test(pwa.backgroundColor)) {
        throw new ServiceError(
          'BAD_REQUEST',
          'pwa.backgroundColor must be a valid 6-digit hex color'
        );
      }
      if (pwa.display && !VALID_DISPLAYS.includes(pwa.display)) {
        throw new ServiceError(
          'BAD_REQUEST',
          `pwa.display must be one of: ${VALID_DISPLAYS.join(', ')}`
        );
      }
      if (pwa.name && typeof pwa.name !== 'string') {
        throw new ServiceError('BAD_REQUEST', 'pwa.name must be a string');
      }
      if (pwa.shortName && typeof pwa.shortName !== 'string') {
        throw new ServiceError('BAD_REQUEST', 'pwa.shortName must be a string');
      }
    }

    // Validate errorPages section if present. Each screen is an object of
    // localized `{ lang: value }` fields; unset fields fall back to i18n.
    if (config.errorPages !== undefined) {
      if (typeof config.errorPages !== 'object' || Array.isArray(config.errorPages)) {
        throw new ServiceError('BAD_REQUEST', 'errorPages section must be an object');
      }
      for (const [pageKey, page] of Object.entries(config.errorPages)) {
        if (page !== null && (typeof page !== 'object' || Array.isArray(page))) {
          throw new ServiceError('BAD_REQUEST', `errorPages.${pageKey} must be an object`);
        }
      }
    }

    // Validate startPage section if present. `defaultAppId` ends up in a URL
    // path (/apps/<id>) and an API call on the client, so it must look like an
    // app id; `title` and `subtitle` are localized `{ lang: value }` objects.
    if (config.startPage !== undefined) {
      const { startPage } = config;
      if (typeof startPage !== 'object' || startPage === null || Array.isArray(startPage)) {
        throw new ServiceError('BAD_REQUEST', 'startPage section must be an object');
      }
      if (startPage.showDefaultApp !== undefined && typeof startPage.showDefaultApp !== 'boolean') {
        throw new ServiceError('BAD_REQUEST', 'startPage.showDefaultApp must be a boolean');
      }
      if (startPage.showUserName !== undefined && typeof startPage.showUserName !== 'boolean') {
        throw new ServiceError('BAD_REQUEST', 'startPage.showUserName must be a boolean');
      }
      if (
        startPage.defaultAppId !== undefined &&
        startPage.defaultAppId !== null &&
        startPage.defaultAppId !== ''
      ) {
        if (
          typeof startPage.defaultAppId !== 'string' ||
          startPage.defaultAppId.length > APP_ID_MAX_LENGTH ||
          !APP_ID_PATTERN.test(startPage.defaultAppId)
        ) {
          throw new ServiceError('BAD_REQUEST', 'startPage.defaultAppId must be a valid app id');
        }
      }
      for (const field of ['title', 'subtitle']) {
        const value = startPage[field];
        if (value === undefined || value === null) continue;
        if (typeof value !== 'object' || Array.isArray(value)) {
          throw new ServiceError('BAD_REQUEST', `startPage.${field} must be a localized object`);
        }
      }
      // The optional "Search with iFinder" card of the home page. A missing key means no card.
      // The URL ends up in a link, so only an absolute http(s) URL is accepted.
      if (startPage.searchCard !== undefined && startPage.searchCard !== null) {
        const { searchCard } = startPage;
        if (typeof searchCard !== 'object' || Array.isArray(searchCard)) {
          throw new ServiceError('BAD_REQUEST', 'startPage.searchCard must be an object');
        }
        if (
          typeof searchCard.url !== 'string' ||
          searchCard.url.length > 2048 ||
          !/^https?:\/\/[^\s]+$/i.test(searchCard.url)
        ) {
          throw new ServiceError(
            'BAD_REQUEST',
            'startPage.searchCard.url must be an absolute http(s) URL'
          );
        }
        if (searchCard.description !== undefined && searchCard.description !== null) {
          validateLocalizedMap(searchCard.description, 'startPage.searchCard.description');
        }
      }
      // `defaultPage` decides what the "/" route shows. Anything but "start"
      // redirects to another route, so the ids it points at reach a URL path
      // and get the same treatment as `defaultAppId` above.
      if (
        startPage.defaultPage !== undefined &&
        startPage.defaultPage !== null &&
        startPage.defaultPage !== ''
      ) {
        if (!VALID_DEFAULT_PAGES.includes(startPage.defaultPage)) {
          throw new ServiceError(
            'BAD_REQUEST',
            `startPage.defaultPage must be one of: ${VALID_DEFAULT_PAGES.join(', ')}`
          );
        }
      }
      for (const field of ['defaultPageId', 'defaultPageAppId']) {
        const value = startPage[field];
        if (value === undefined || value === null || value === '') continue;
        if (
          typeof value !== 'string' ||
          value.length > APP_ID_MAX_LENGTH ||
          !APP_ID_PATTERN.test(value)
        ) {
          throw new ServiceError('BAD_REQUEST', `startPage.${field} must be a valid id`);
        }
      }
      // App shortcuts: which apps lead the start-page grid and the sidebar's
      // Apps section, how the rest rank, and how many each list shows.
      if (
        startPage.appsMode !== undefined &&
        startPage.appsMode !== null &&
        startPage.appsMode !== ''
      ) {
        if (!VALID_APP_SHORTCUT_MODES.includes(startPage.appsMode)) {
          throw new ServiceError(
            'BAD_REQUEST',
            `startPage.appsMode must be one of: ${VALID_APP_SHORTCUT_MODES.join(', ')}`
          );
        }
      }
      for (const field of ['appsCount', 'sidebarAppsCount', 'sidebarChatsCount']) {
        const value = startPage[field];
        // Unset means "use the built-in default", which the client applies.
        if (value === undefined || value === null || value === '') continue;
        if (!Number.isInteger(value) || value < 0 || value > MAX_APP_SHORTCUTS) {
          throw new ServiceError(
            'BAD_REQUEST',
            `startPage.${field} must be an integer between 0 and ${MAX_APP_SHORTCUTS}`
          );
        }
      }
      if (startPage.featuredAppIds !== undefined && startPage.featuredAppIds !== null) {
        const { featuredAppIds } = startPage;
        if (!Array.isArray(featuredAppIds)) {
          throw new ServiceError(
            'BAD_REQUEST',
            'startPage.featuredAppIds must be an array of app ids'
          );
        }
        if (featuredAppIds.length > MAX_FEATURED_APPS) {
          throw new ServiceError(
            'BAD_REQUEST',
            `startPage.featuredAppIds must not hold more than ${MAX_FEATURED_APPS} ids`
          );
        }
        // These ids end up in /apps/<id> links on the client, so they get the
        // same treatment as every other app id in this config.
        for (const id of featuredAppIds) {
          if (typeof id !== 'string' || id.length > APP_ID_MAX_LENGTH || !APP_ID_PATTERN.test(id)) {
            throw new ServiceError(
              'BAD_REQUEST',
              'startPage.featuredAppIds must only contain valid app ids'
            );
          }
        }
        if (new Set(featuredAppIds).size !== featuredAppIds.length) {
          throw new ServiceError(
            'BAD_REQUEST',
            'startPage.featuredAppIds must not contain duplicates'
          );
        }
      }
    }
  }
}
