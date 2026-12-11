// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import express from 'express';
import { join } from 'node:path';
import { getRootDir } from '../pathUtils.js';
import configCache from '../configCache.js';
import { isFeatureEnabled } from '../featureRegistry.js';
import { authRequired } from '../middleware/authRequired.js';
import { buildServerPath } from '../utils/basePath.js';
import { ServiceError } from '../utils/ServiceError.js';
import {
  buildDocsIndex,
  listDocAssets,
  loadDocPage,
  loadDocsToc,
  searchDocsIndex
} from '../utils/docsLibrary.js';

/** The feature (Admin → Features → Help) that turns these routes on and off. */
export const HELP_FEATURE = 'help';
/** Help shows only the pages written for people who use iHub (front-matter `audience: user`). */
const HELP_AUDIENCE = 'user';

const defaultDocsDir = join(getRootDir(), 'docs');

/** Help switched off: the routes do not exist for this installation. */
function helpEnabled(req, res, next) {
  if (!isFeatureEnabled(HELP_FEATURE, configCache.getFeatures())) {
    throw new ServiceError('NOT_FOUND', 'Help is not available');
  }
  next();
}

/**
 * Help: the user documentation that ships with this build (the pages whose front-matter says
 * `audience: user`), for everyone who may use iHub. The same viewer as Admin → Documentation, which
 * shows every page to admins. Anonymous visitors get it when the platform allows anonymous access.
 */
export default function registerHelpRoutes(app, { docsDir = defaultDocsDir } = {}) {
  // The docs ship with the build and do not change while it runs; in development they do, so the
  // index and the asset list are rebuilt there on every request.
  const cache = process.env.NODE_ENV === 'production';
  const memo = build => {
    let promise = null;
    return () => {
      if (!cache || !promise) {
        promise = build().catch(error => {
          promise = null;
          throw error;
        });
      }
      return promise;
    };
  };
  const options = { audience: HELP_AUDIENCE };
  const getIndex = memo(() => buildDocsIndex(docsDir, options));
  const getAssets = memo(() => listDocAssets(docsDir, options));

  const guard = [authRequired, helpEnabled];

  /**
   * @swagger
   * /api/help/toc:
   *   get:
   *     summary: The contents of Help
   *     description: >
   *       The user pages in SUMMARY.md order: `{ toc, unlisted }`, where `toc` holds
   *       `{ title, path, description?, children }` per page and `{ title, path: null, part: true,
   *       children: [] }` per part heading that has user pages after it.
   *     tags: [Help]
   *     responses:
   *       200: { description: The contents }
   *       401: { description: AUTH_REQUIRED (anonymous access is off) }
   *       404: { description: NOT_FOUND (Help is switched off) }
   */
  app.get(buildServerPath('/api/help/toc'), ...guard, async (req, res) => {
    res.json(await loadDocsToc(docsDir, options));
  });

  /**
   * @swagger
   * /api/help/pages/{pageName}:
   *   get:
   *     summary: One Help page
   *     description: >
   *       `{ path, title, description?, audience, type?, since?, markdown }`; the Markdown comes
   *       without its front-matter. `pageName` is the page's path relative to docs/
   *       (`user-guide.md`). Pages for admins, operators or developers are NOT_FOUND.
   *     tags: [Help]
   *     parameters:
   *       - { in: path, name: pageName, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: The page }
   *       401: { description: AUTH_REQUIRED }
   *       404: { description: NOT_FOUND (no such user page, or Help is switched off) }
   */
  app.get(buildServerPath('/api/help/pages/:pageName'), ...guard, async (req, res) => {
    const page = await loadDocPage(docsDir, req.params.pageName, options);
    if (!page) throw new ServiceError('NOT_FOUND', 'Help page not found');
    res.json(page);
  });

  /**
   * @swagger
   * /api/help/search:
   *   get:
   *     summary: Search Help
   *     description: >
   *       Sections of the user pages that contain every term, best match first:
   *       `{ query, items: [{ path, title, description?, heading, anchor, snippet }] }`.
   *     tags: [Help]
   *     parameters:
   *       - { in: query, name: q, schema: { type: string } }
   *     responses:
   *       200: { description: The matches }
   *       401: { description: AUTH_REQUIRED }
   *       404: { description: NOT_FOUND (Help is switched off) }
   */
  app.get(buildServerPath('/api/help/search'), ...guard, async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
    if (!query.trim()) return res.json({ query: '', items: [] });
    res.json({ query, items: searchDocsIndex(await getIndex(), query) });
  });

  /**
   * GET /api/help/assets/*
   * The images (and other files under docs/assets/) that the user pages refer to. Any other file
   * is NOT_FOUND, so Help never hands out the screenshots of the admin pages.
   */
  const serveAssets = express.static(join(docsDir, 'assets'), {
    dotfiles: 'deny',
    index: false,
    fallthrough: false
  });
  app.use(buildServerPath('/api/help/assets'), ...guard, async (req, res, next) => {
    let requested;
    try {
      requested = decodeURIComponent(req.path.replace(/^\/+/, ''));
    } catch {
      requested = '';
    }
    if (!requested || !(await getAssets()).has(requested)) {
      throw new ServiceError('NOT_FOUND', 'Help file not found');
    }
    serveAssets(req, res, next);
  });
}
