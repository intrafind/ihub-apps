// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Makes the build of the npm package `@intrafind/ihub-app`
 * (vite.embed.config.js) consumable by the host's bundler: a host imports the
 * package (`import('@intrafind/ihub-app')`) and its webpack, Vite or Next
 * build emits every chunk and file of iHub into the host's own output, with
 * nothing to copy and nothing loaded from the iHub server.
 *
 * A bundler follows only two kinds of references, and only with a literal
 * relative path:
 *
 *   import('./assets/chunk.js')
 *   new URL('./assets/file.woff2', import.meta.url)
 *
 * Anything else that reads `import.meta.url` at runtime breaks: webpack
 * replaces `import.meta.url` at build time with the module's `file://` path.
 * So this plugin:
 *
 * 1. Injects CSS from the JavaScript chunks instead of emitting `.css` files.
 *    A CSS import becomes the CSS as a string (`?inline`, processed by PostCSS
 *    like any CSS) that the chunk adds as a `<style>` when it is evaluated: the
 *    CSS of a lazy chunk still arrives only with that chunk. Without CSS files
 *    Vite's preload helper has no dependencies to load, which is what made it
 *    build URLs from `import.meta.url`.
 * 2. Rewrites the chunks for a host's bundler (bundler-friendly-output.js):
 *    `./` before the file names of Vite's asset references, which webpack
 *    would otherwise look up in `node_modules`, and `webpackIgnore` (and the
 *    like) on each `import()` of a runtime URL, which webpack would otherwise
 *    break.
 * 3. Fails the build when the output still uses `import.meta.url` in any other
 *    way, still has CSS files, or injects CSS with a `url()` that the browser
 *    would resolve against the host page.
 */

import { parseAst } from 'vite';
import { makeBundlerFriendly } from './bundler-friendly-output.js';

const PLUGIN_NAME = 'vite-plugin-bundler-friendly';
const CSS_FILE = /\.css$/i;
const INJECTED_CSS_PREFIX = '\0ihub-injected-css:';
// The wrapper module's id must not end in `.css`, or Vite's CSS plugin takes it.
const INJECTED_CSS_SUFFIX = '.inject.js';
const STYLE_HELPER_ID = 'virtual:ihub-inject-style';
const RESOLVED_STYLE_HELPER_ID = '\0ihub-inject-style';

const STYLE_HELPER_SOURCE = `
export function injectStyle(css) {
  if (typeof document === 'undefined') return;
  const style = document.createElement('style');
  style.setAttribute('data-ihub-app', '');
  style.textContent = css;
  document.head.append(style);
}
`;

/** A CSS `url(…)`, with the quote as Vite writes it into a JavaScript string. */
const CSS_URL = /url\(\s*(?:\\?["'])?([^)"'\\]*)/gi;

/**
 * Whether a CSS `url()` target is one a browser would resolve against the host
 * page once the CSS is injected: not a complete URL (`data:`, `https:`), not a
 * fragment, not an asset reference Vite still has to write (`__VITE_ASSET__…`,
 * turned into `new URL(…)` later), not a value put together by string
 * concatenation (empty target).
 *
 * @param {string} target
 * @returns {boolean}
 */
function isPageRelative(target) {
  const value = target.trim();
  return value !== '' && !/^(?:[a-z][a-z0-9+.-]*:|#|__VITE_ASSET__)/i.test(value);
}

function excerpt(code, index) {
  return code.slice(Math.max(0, index - 60), index + 60);
}

/**
 * @returns {import('vite').Plugin[]}
 */
export default function bundlerFriendlyPlugin() {
  // By module, so that a watch rebuild replaces what a fixed file reported.
  const cssProblems = new Map();
  const injectCss = {
    name: PLUGIN_NAME,
    enforce: 'pre',
    apply: 'build',

    async resolveId(source, importer, options) {
      if (source === STYLE_HELPER_ID) return RESOLVED_STYLE_HELPER_ID;
      // A CSS file imported by JavaScript; `@import` inside CSS is PostCSS's.
      if (!importer || source.includes('?') || !CSS_FILE.test(source)) return null;
      if (importer.startsWith('\0') || CSS_FILE.test(importer.split('?')[0])) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || resolved.external || resolved.id.includes('?')) return null;
      return `${INJECTED_CSS_PREFIX}${resolved.id}${INJECTED_CSS_SUFFIX}`;
    },

    load(id) {
      if (id === RESOLVED_STYLE_HELPER_ID) return STYLE_HELPER_SOURCE;
      if (!id.startsWith(INJECTED_CSS_PREFIX)) return null;
      const file = id.slice(INJECTED_CSS_PREFIX.length, -INJECTED_CSS_SUFFIX.length);
      return [
        `import css from ${JSON.stringify(`${file}?inline`)};`,
        `import { injectStyle } from ${JSON.stringify(STYLE_HELPER_ID)};`,
        'injectStyle(css);'
      ].join('\n');
    },

    // After Vite's own generateBundle, which writes the preload calls' lists,
    // and after minification, which would drop the comments of IGNORE_COMMENT.
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const problems = [...cssProblems.values()].flat();
        const ignored = [];
        for (const file of Object.values(bundle)) {
          if (file.type === 'asset') {
            if (file.fileName.endsWith('.css')) {
              problems.push(`${file.fileName}: a CSS file; CSS must be injected from JavaScript`);
            }
            continue;
          }
          const result = makeBundlerFriendly(file.code, parseAst);
          file.code = result.code;
          problems.push(...result.errors.map(error => `${file.fileName}: ${error}`));
          if (result.ignoredImports.length > 0) {
            ignored.push(`${file.fileName} (${result.ignoredImports.length})`);
          }
        }
        if (ignored.length > 0) {
          this.info(`import() of runtime URLs, left to the browser: ${ignored.join(', ')}`);
        }
        if (problems.length > 0) {
          this.error(
            `The package would not work when a host bundles it:\n- ${problems.join('\n- ')}`
          );
        }
      }
    }
  };

  // After Vite's CSS plugin: the CSS of an `?inline` import as it will be injected.
  const checkInjectedCss = {
    name: `${PLUGIN_NAME}:check-css`,
    enforce: 'post',
    apply: 'build',
    transform(code, id) {
      if (!id.endsWith('.css?inline')) return null;
      const found = [];
      for (const match of code.matchAll(CSS_URL)) {
        if (!isPageRelative(match[1])) continue;
        found.push(
          `${id.replace(/\?inline$/, '')}: injected CSS would resolve a url() against the host page: …${excerpt(code, match.index)}…`
        );
      }
      if (found.length > 0) cssProblems.set(id, found);
      else cssProblems.delete(id);
      return null;
    }
  };

  return [injectCss, checkInjectedCss];
}
