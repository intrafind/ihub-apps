// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import express from 'express';
import { getContentsPath } from '../utils/contentsPath.js';
import path from 'node:path';
import config from '../config.js';
import logger from '../utils/logger.js';
import {
  buildUploadsPath,
  buildDocsPath,
  buildServerPath,
  getRelativeRequestPath,
  getBasePath
} from '../utils/basePath.js';
import configCache from '../configCache.js';
import { pickRequestLanguage } from '../utils/uiTextRefs.js';
import { getEmbedAuthOrigins } from '../utils/embedAuth.js';
import { applyFrameAncestorsCsp } from '../utils/frameAncestors.js';
import { buildIndexHtml, localizePwaConfig, resolvePwaConfig } from '../services/pwa/PwaService.js';
import { resolveLook } from '../../shared/looks.js';

/**
 * Where `<ihub-app>` for host pages is served, from `npm run build:packages`: `es/` is the ES
 * module (`ihub-app.js`), `umd/` the script for a plain `<script>` tag (`bundle.js`).
 */
const IHUB_APP_DIR = path.join('packages', 'ihub-app');
const IHUB_APP_BUILDS = ['es', 'umd'];

/** Folders of the client build whose files have a content hash in their name. */
const HASHED_ASSET_DIRS = [
  'assets',
  path.join(IHUB_APP_DIR, 'es', 'assets'),
  path.join(IHUB_APP_DIR, 'umd', 'app', 'assets')
];

/**
 * Whether a file served from the client build is a content-hashed Vite asset
 * (`<staticPath>/assets/...`), which never changes under the same URL.
 * @param {string} staticPath
 * @param {string} filePath
 * @returns {boolean}
 */
export function isHashedAsset(staticPath, filePath) {
  const relative = path.relative(staticPath, filePath);
  return HASHED_ASSET_DIRS.some(dir => relative.startsWith(`${dir}${path.sep}`));
}

/**
 * Whether a request path (relative to the base path) is an in-app documentation page,
 * `/admin/docs/<page>.md`. Those URLs end in an extension but are client routes rendered
 * by the admin Documentation page, not files, so the SPA must serve them. Only `.md` is
 * exempt: any other extension under `/admin/docs/` is still a missing asset.
 * @param {string} relativePath - Request path with the base path removed
 * @returns {boolean}
 */
export function isAdminDocsPagePath(relativePath) {
  return /^\/admin\/docs\/.+\.md$/i.test(relativePath);
}

export default function registerStaticRoutes(app, { isPackaged, rootDir, basePath }) {
  // Only serve static files in production or packaged mode
  // In development, Vite serves the frontend directly
  if (isPackaged || config.NODE_ENV === 'production') {
    const staticPath = path.join(rootDir, 'public');
    logger.info('Serving static files', { component: 'StaticRoutes', staticPath });

    // Serve static files at base path.
    // `index: false` disables automatic directory-index serving so that all
    // HTML entry points (`/`, subpath root, and any deep link) flow through the
    // SPA handler below, which injects the authoritative base path into
    // index.html. Serving the raw file here would skip that injection.
    //
    // Files under assets/ carry a content hash in their name (Vite output), so
    // a changed file always gets a new URL: browsers may keep them for a year
    // without revalidating. Everything else (fonts, icons, sw.js, manifest)
    // keeps the default revalidation.
    const staticOptions = {
      index: false,
      setHeaders: (res, filePath) => {
        if (isHashedAsset(staticPath, filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
        // `/index.html` asked for by name is served from here, not by the SPA handler below, and
        // is the same page: it gets the same framing policy. Other HTML files keep what their
        // own routes say (the Nextcloud embed pages set theirs).
        if (filePath === path.join(staticPath, 'index.html')) {
          const framingOrigins = getEmbedAuthOrigins(configCache.getPlatform());
          if (framingOrigins.length > 0) applyFrameAncestorsCsp(res, framingOrigins);
        }
      }
    };
    if (basePath) {
      app.use(basePath, express.static(staticPath, staticOptions));
    } else {
      app.use(express.static(staticPath, staticOptions));
    }
  } else {
    logger.info('Development mode: Static files served by Vite on port 5173', {
      component: 'StaticRoutes'
    });
    // Vite does not serve these builds. After `npm run build:es` or `build:umd`, a host page can
    // load them from the development server, at the same address as from a production one.
    for (const build of IHUB_APP_BUILDS) {
      app.use(
        buildServerPath(`/packages/ihub-app/${build}`),
        express.static(path.join(rootDir, IHUB_APP_DIR, build), { index: false })
      );
    }
  }

  // Serve uploaded assets
  const uploadsPath = getContentsPath('uploads');
  logger.info('Serving uploaded assets', {
    component: 'StaticRoutes',
    uploadsPath,
    mountPath: buildUploadsPath('/')
  });
  app.use(buildUploadsPath('/'), express.static(uploadsPath));

  // The documentation used to be an mdBook site mounted here. It now lives in the admin UI
  // (Admin → Documentation, rendered from the shipped Markdown); old links land there.
  app.use(buildDocsPath('/'), (req, res) => {
    res.redirect(302, buildServerPath('/admin/docs'));
  });

  // Only set up SPA routing in production or packaged mode
  // In development, Vite handles all frontend routing
  if (isPackaged || config.NODE_ENV === 'production') {
    const indexPath = path.join(rootDir, 'public/index.html');
    logger.info('SPA will be served', { component: 'StaticRoutes', indexPath });

    // SPA routing handler
    const spaHandler = (req, res, next) => {
      const relativePath = getRelativeRequestPath(req.path);

      // Don't serve SPA for API routes
      if (relativePath.startsWith('/api')) {
        return next();
      }

      // Don't serve SPA for office add-in routes — handled by registerOfficeRoutes
      if (relativePath.startsWith('/office')) {
        return next();
      }

      // Don't serve SPA for nextcloud embed routes — handled by registerNextcloudEmbedPageRoutes
      if (relativePath.startsWith('/nextcloud')) {
        return next();
      }

      // Don't serve SPA for requests that look like static assets (have file extensions)
      // If they weren't served by the static middleware above, they don't exist.
      // Exception: the in-app documentation routes end in `.md` (`/admin/docs/<page>.md`);
      // those are client routes, so a reload, bookmark or shared link must get the SPA.
      if (/\.[a-z0-9]+$/i.test(relativePath) && !isAdminDocsPagePath(relativePath)) {
        return res.status(404).send('File not found');
      }

      // The base path is authoritative here (resolved from X-Forwarded-Prefix)
      // and is injected into index.html so the client never has to guess it
      // from the URL — which breaks for unknown/404 routes.
      const serverBasePath = getBasePath();
      const uiConfig = configCache.getUI();
      const rawPwaConfig = uiConfig?.data?.pwa;
      const pwaConfig = rawPwaConfig?.enabled
        ? localizePwaConfig(resolvePwaConfig(rawPwaConfig), pickRequestLanguage(req))
        : null;

      // The look the client would resolve from /api/configs/ui (shared/looks.js),
      // so a first visit paints in it instead of Classic.
      const look = resolveLook(uiConfig?.data?.theme);
      const html = buildIndexHtml(indexPath, { basePath: serverBasePath, pwaConfig, look });
      // A shared chat page may be public, and a public page that reaches a
      // crawler stays in its index long after the link was revoked.
      if (relativePath.startsWith('/share/')) {
        res.set('X-Robots-Tag', 'noindex, nofollow');
      }
      // With host origins configured for the sign-in in a frame, only those sites may frame iHub.
      const framingOrigins = getEmbedAuthOrigins(configCache.getPlatform());
      if (framingOrigins.length > 0) applyFrameAncestorsCsp(res, framingOrigins);
      if (html !== null) {
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.set('Cache-Control', 'no-cache');
        if (pwaConfig) res.set('Vary', 'Accept-Language');
        return res.send(html);
      }
      // buildIndexHtml logged the error; fall through to sendFile
      res.sendFile(indexPath);
    };

    // Catch-all for SPA routing (but exclude API and docs paths)
    // Register under basePath if configured, otherwise at root
    // Express 5 (path-to-regexp v8) requires named wildcards; {*splat} also
    // matches the bare prefix/root path like the old '*' did.
    if (basePath) {
      app.get(`${basePath}/{*splat}`, spaHandler);
    } else {
      app.get('/{*splat}', spaHandler);
    }
  } else {
    logger.info('Development mode: SPA routing handled by Vite on port 5173', {
      component: 'StaticRoutes'
    });
  }
}
