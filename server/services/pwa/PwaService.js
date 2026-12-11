// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createHash } from 'node:crypto';
import { statSync, readFileSync } from 'node:fs';
import { getBasePath } from '../../utils/basePath.js';
import logger from '../../utils/logger.js';
import { PRODUCT_NAME_REF } from '../../../shared/translationRefs.js';
import { productName, resolveUiText } from '../../utils/uiTextRefs.js';

export const DEFAULT_PWA_CONFIG = {
  enabled: false,
  name: PRODUCT_NAME_REF,
  shortName: 'iHub',
  description: 'AI-powered applications platform',
  themeColor: '#003557',
  backgroundColor: '#ffffff',
  display: 'standalone',
  icons: {
    icon192: '/icons/icon-192.png',
    icon512: '/icons/icon-512.png',
    iconApple: '/icons/icon-192.png'
  }
};

/**
 * Merge stored pwa config with defaults. Config section may be partial.
 * Returns a fully-populated config object ready to use in manifest/tag builders.
 */
export function resolvePwaConfig(rawPwaConfig) {
  return {
    ...DEFAULT_PWA_CONFIG,
    ...rawPwaConfig,
    icons: {
      ...DEFAULT_PWA_CONFIG.icons,
      ...rawPwaConfig?.icons
    }
  };
}

/**
 * Resolve the `$t(key)` references in the user-visible texts of a RESOLVED pwa
 * config (`name`, `shortName`, `description`) for the language of the request.
 * The shipped name is `$t(product.name)`, so renaming the product under
 * Admin → Localization renames the installed app too. An empty result falls back
 * to the built-in text; the manifest limits (60 / 15 characters) apply to the
 * resolved value, not to the reference.
 *
 * @param {Object} resolvedConfig - Output of resolvePwaConfig
 * @param {string} [language]
 */
export function localizePwaConfig(resolvedConfig, language = 'en') {
  const name = resolveUiText(resolvedConfig.name, language, productName(language));
  return {
    ...resolvedConfig,
    name: name.slice(0, 60),
    shortName: resolveUiText(resolvedConfig.shortName, language, name).slice(0, 15),
    description: resolveUiText(resolvedConfig.description, language, DEFAULT_PWA_CONFIG.description)
  };
}

/**
 * Compute a short hash of the pwa config for use as an ETag.
 * Includes the basePath so a deploy-path change also busts the cache.
 */
export function computePwaETag(resolvedConfig) {
  const basePath = getBasePath();
  const payload = JSON.stringify({ basePath, pwa: resolvedConfig });
  return createHash('sha256').update(payload).digest('hex').substring(0, 16);
}

/**
 * Escape a string for safe use in an HTML attribute value (double-quoted).
 */
function escapeAttr(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Resolve an icon path stored in config to a base-path-aware URL.
 * Stored paths are root-relative (/uploads/... or /icons/...).
 * Absolute https:// URLs are passed through unchanged.
 */
function resolveIconUrl(storedPath) {
  if (!storedPath) return null;
  if (storedPath.startsWith('http://') || storedPath.startsWith('https://')) {
    return storedPath;
  }
  const basePath = getBasePath();
  return basePath ? `${basePath}${storedPath}` : storedPath;
}

/**
 * Build the Web App Manifest JSON object.
 * Accepts a RESOLVED pwa config (output of resolvePwaConfig).
 */
export function buildManifest(resolvedConfig) {
  const basePath = getBasePath();

  const startUrl = basePath ? `${basePath}/` : '/';
  const scope = basePath ? `${basePath}/` : '/';

  const icons = [];
  if (resolvedConfig.icons?.icon192) {
    const src = resolveIconUrl(resolvedConfig.icons.icon192);
    if (src) icons.push({ src, sizes: '192x192', type: 'image/png', purpose: 'any' });
  }
  if (resolvedConfig.icons?.icon512) {
    const src = resolveIconUrl(resolvedConfig.icons.icon512);
    if (src) icons.push({ src, sizes: '512x512', type: 'image/png', purpose: 'any' });
  }

  return {
    name: resolvedConfig.name,
    short_name: resolvedConfig.shortName,
    description: resolvedConfig.description,
    theme_color: resolvedConfig.themeColor,
    background_color: resolvedConfig.backgroundColor,
    display: resolvedConfig.display,
    start_url: startUrl,
    scope,
    icons
  };
}

/**
 * Build the HTML tags to inject into index.html before </head>.
 * Accepts a RESOLVED pwa config (output of resolvePwaConfig).
 * All user-controlled values are HTML-attribute-escaped to prevent injection.
 */
export function buildHtmlTags(resolvedConfig) {
  const basePath = getBasePath();
  const manifestUrl = basePath ? `${basePath}/manifest.json` : '/manifest.json';
  const appleTouchIconUrl = resolveIconUrl(resolvedConfig.icons?.iconApple);

  const tags = [
    `  <link rel="manifest" href="${escapeAttr(manifestUrl)}" />`,
    `  <meta name="theme-color" content="${escapeAttr(resolvedConfig.themeColor || '#003557')}" />`,
    `  <meta name="mobile-web-app-capable" content="yes" />`,
    `  <meta name="apple-mobile-web-app-capable" content="yes" />`,
    `  <meta name="apple-mobile-web-app-status-bar-style" content="default" />`,
    `  <meta name="apple-mobile-web-app-title" content="${escapeAttr(resolvedConfig.shortName || resolvedConfig.name || 'iHub')}" />`
  ];

  if (appleTouchIconUrl) {
    tags.push(`  <link rel="apple-touch-icon" href="${escapeAttr(appleTouchIconUrl)}" />`);
  }

  return tags.join('\n');
}

/**
 * Build the service worker source code as a string.
 * Accepts a RESOLVED pwa config (output of resolvePwaConfig).
 * BASE_PATH and CACHE_VERSION are baked in so the SW works correctly
 * for any deployment subpath and auto-updates when config changes.
 */
export function buildServiceWorkerScript(resolvedConfig) {
  const basePath = getBasePath();
  const cacheVersion = computePwaETag(resolvedConfig);

  const precacheUrls = [
    basePath ? `${basePath}/` : '/',
    basePath ? `${basePath}/manifest.json` : '/manifest.json'
  ];

  return `// iHub Apps Service Worker — network-first, minimal pre-cache
// Auto-generated with baked-in base path. Managed via Admin > UI Customization > PWA.
const BASE_PATH = ${JSON.stringify(basePath)};
const CACHE_NAME = 'ihub-sw-v${cacheVersion}';
const PRECACHE_URLS = ${JSON.stringify(precacheUrls)};

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith('ihub-sw-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Strip the base path prefix to get the relative path for route matching
  const relativePath = BASE_PATH && url.pathname.startsWith(BASE_PATH)
    ? url.pathname.slice(BASE_PATH.length) || '/'
    : url.pathname;

  // Never intercept non-GET, API, uploads, or docs requests
  if (
    event.request.method !== 'GET' ||
    relativePath.startsWith('/api/') ||
    relativePath.startsWith('/uploads/') ||
    relativePath.startsWith('/docs/')
  ) {
    return;
  }

  // Network-first: try network, fall back to cache for offline resilience
  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.status === 200 && PRECACHE_URLS.includes(url.pathname)) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request).then(cached => {
          if (cached) return cached;
          if (event.request.mode === 'navigate') {
            return caches.match(PRECACHE_URLS[0]);
          }
        })
      )
  );
});
`;
}

/**
 * Build the inline <script> that publishes the authoritative deployment base
 * path to the client BEFORE the base-path detection script in index.html runs.
 *
 * The client otherwise has to guess the base path from the URL, which is
 * ambiguous for unknown/404 routes (e.g. `/tools-service` at a root deployment
 * looks identical to a `/tools-service` subpath deployment). The server is the
 * only authority — it knows the real prefix from the X-Forwarded-Prefix header —
 * so it injects it here and the client trusts it via `window.__SERVER_BASE_PATH__`.
 *
 * `basePath` comes from getBasePath() and is validated to contain only
 * `[\w\-/]+`, so it cannot break out of the string or script context; it is
 * JSON-encoded as a belt-and-braces measure.
 */
export function buildBasePathScript(basePath) {
  return `  <script>window.__SERVER_BASE_PATH__ = ${JSON.stringify(basePath || '')};</script>`;
}

// In-memory cache: key = `${indexPath}:${cacheTag}`, value = { content, mtime }
const indexHtmlCache = new Map();

/**
 * Read index.html, inject the authoritative base path (always) and the PWA
 * <head> tags (when a resolved pwa config is provided), and return the modified
 * HTML string. Uses a mtime + config-hash cache to avoid repeated disk reads.
 * Returns null on failure so the caller can fall back gracefully.
 *
 * @param {string} indexPath - Absolute path to index.html
 * @param {Object} [options]
 * @param {string} [options.basePath] - Authoritative deployment base path ('' for root)
 * @param {Object|null} [options.pwaConfig] - RESOLVED pwa config, or null to skip PWA tags
 * @param {'intrafind'|'classic'|null} [options.look] - The resolved look (shared/looks.js),
 *   written as `<html data-look>` so the first paint of a first visit already shows it
 */
export function buildIndexHtml(indexPath, { basePath = '', pwaConfig = null, look = null } = {}) {
  try {
    const stat = statSync(indexPath);
    const mtime = stat.mtimeMs;
    const pwaTag = pwaConfig ? computePwaETag(pwaConfig) : 'nopwa';
    const lookTag = look === 'intrafind' || look === 'classic' ? look : 'nolook';
    const cacheKey = `${indexPath}:${basePath}:${pwaTag}:${lookTag}`;
    const cached = indexHtmlCache.get(cacheKey);

    if (cached && cached.mtime === mtime) {
      return cached.content;
    }

    const html = readFileSync(indexPath, 'utf8');

    // Inject the base path script right after <head> so it runs before the
    // inline detection script. Fall back to prepending if <head> is missing.
    const basePathScript = buildBasePathScript(basePath);
    let modified = html.includes('<head>')
      ? html.replace('<head>', `<head>\n${basePathScript}`)
      : `${basePathScript}\n${html}`;

    // The look on <html>, before any script or stylesheet runs. Only the two
    // known values are written, so nothing from the config reaches the markup.
    if (lookTag !== 'nolook') {
      modified = modified.replace(/<html(\s|>)/, `<html data-look="${lookTag}"$1`);
    }

    // Inject PWA tags before </head> when enabled.
    if (pwaConfig) {
      const tags = buildHtmlTags(pwaConfig);
      modified = modified.replace('</head>', `${tags}\n  </head>`);
    }

    indexHtmlCache.set(cacheKey, { content: modified, mtime });

    // Evict stale entries for the same indexPath to prevent unbounded growth
    for (const [key] of indexHtmlCache) {
      if (key.startsWith(indexPath + ':') && key !== cacheKey) {
        indexHtmlCache.delete(key);
      }
    }

    return modified;
  } catch (error) {
    logger.error('Failed to build index.html', {
      component: 'PwaService',
      error: error?.message || String(error)
    });
    return null; // caller falls back to res.sendFile
  }
}
