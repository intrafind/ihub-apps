// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `<ihub-app>` for any page, without a bundler: packages/ihub-app/umd/.
 *
 *   npm run build:umd          (from the repository root)
 *
 * - `bundle.js`: the only script the page adds (src/embed/loader.js).
 * - `app/`: the package build (vite.embed.config.js), unchanged. `bundle.js`
 *   imports it, and the browser loads only the chunks, fonts and files that the
 *   opened page needs.
 *
 * Separate from the package build: that one writes `es/` and does not know
 * this one. To drop it, delete this file, src/embed/loader.js and the script.
 *
 * Any web server can serve the folder. The iHub server does, at
 * `/packages/ihub-app/umd/` (server/routes/staticRoutes.js).
 */
import { copyFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import embedConfig from './vite.embed.config.js';

const UMD_DIR = resolve(__dirname, '../packages/ihub-app/umd');

function loaderPlugin() {
  return {
    name: 'vite-plugin-embed-loader',
    apply: 'build',
    buildStart() {
      rmSync(UMD_DIR, { recursive: true, force: true });
    },
    writeBundle() {
      copyFileSync(resolve(__dirname, 'src/embed/loader.js'), resolve(UMD_DIR, 'bundle.js'));
    }
  };
}

export default defineConfig({
  ...embedConfig,
  plugins: [...embedConfig.plugins, loaderPlugin()],
  build: { ...embedConfig.build, outDir: resolve(UMD_DIR, 'app') }
});
