// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Build of the npm package `@intrafind/ihub-app` (packages/ihub-app/): the app
 * as `<ihub-app api-base="…">` for host pages that talk to an iHub server
 * elsewhere. Entry: src/embed/index.js.
 *
 *   npm run build:es           (from the repository root)
 *
 * For a page without a bundler there is
 * vite.embed.umd.config.js, which puts a loader script next to this build.
 *
 * The main build (vite.config.js) with a JavaScript entry instead of the HTML
 * pages:
 * - `es/ihub-app.js` has a fixed name, the package's main module; the app
 *   itself is a lazy chunk under `assets/`, loaded when the first element
 *   connects.
 * - Consumable by the host's bundler (vite-plugin-bundler-friendly.js): a host
 *   that imports the package gets every chunk and file of it in its own build
 *   output. CSS is injected by the chunks, there is no module preload, and
 *   chunks and files are referenced only as `import('./…')` and
 *   `new URL('./…', import.meta.url)`; the build fails on anything else.
 * - The static files (fonts, icons, logos, voice-mode files) are imported by
 *   src/embed/packageAssets.js instead of copied from `public/`: nothing comes
 *   from the iHub server but its API, its theme and uploads.
 * - React and all other dependencies are bundled: a host may use another React
 *   version, or none.
 * - Every CSS rule matches only inside `<ihub-app>`
 *   (vite-plugins/postcss-scope-to-element.js), so the host page keeps its own
 *   look. This replaces postcss.config.js for this build only.
 */
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/postcss';
import { defineConfig } from 'vite';
import baseConfig from './vite.config.js';
import bundlerFriendlyPlugin from './vite-plugins/vite-plugin-bundler-friendly.js';
import scopeToElement from './vite-plugins/postcss-scope-to-element.js';

// The voice-mode files come from src/embed/packageAssets.js, not from `vad/`.
const EXCLUDED_PLUGINS = new Set(['vite-plugin-vad-assets']);

/**
 * The package checks messages with patterns only: the worker of the entity
 * model (#4437) is a file a host's bundler could not follow.
 */
function withoutPiiModelPlugin() {
  const WITHOUT = '\0ihub-no-pii-model-worker';
  return {
    name: 'ihub-without-pii-model',
    enforce: 'pre',
    resolveId: id => (/\/createPiiModelWorker(\.js)?$/.test(id) ? WITHOUT : null),
    load: id =>
      id === WITHOUT ? 'export const hasPiiModelWorker = false; export default () => null;' : null
  };
}

export default defineConfig({
  ...baseConfig,
  plugins: [
    ...baseConfig.plugins.flat().filter(plugin => !EXCLUDED_PLUGINS.has(plugin?.name)),
    withoutPiiModelPlugin(),
    bundlerFriendlyPlugin()
  ],
  css: {
    ...baseConfig.css,
    // Tailwind first, so that its generated rules are scoped too.
    postcss: { plugins: [tailwindcss(), scopeToElement({ element: 'ihub-app' })] }
  },
  base: './',
  publicDir: false,
  build: {
    ...baseConfig.build,
    modulePreload: false,
    // Every file a file of its own: whether to inline small ones is the host's
    // bundler's decision.
    assetsInlineLimit: 0,
    outDir: resolve(__dirname, '../packages/ihub-app/es'),
    emptyOutDir: true,
    rollupOptions: {
      ...baseConfig.build.rollupOptions,
      input: { 'ihub-app': resolve(__dirname, 'src/embed/index.js') },
      output: {
        ...baseConfig.build.rollupOptions.output,
        entryFileNames: '[name].js'
      }
    }
  }
});
