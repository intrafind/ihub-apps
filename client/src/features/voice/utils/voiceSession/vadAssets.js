// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { buildAssetUrl } from '../../../../utils/runtimeBasePath';
import { getPackageAssetUrl } from '../../../../utils/packageAssets';

/** The voice activity detector's files, by their names under `vad/`. */
export const VAD_FILES = Object.freeze({
  worklet: 'vad.worklet.bundle.min.js',
  model: 'silero_vad_v5.onnx',
  ortLoader: 'ort-wasm-simd-threaded.mjs',
  ortWasm: 'ort-wasm-simd-threaded.wasm'
});

/**
 * Where the voice activity detector's files are served from: `<base>/vad/`.
 * The build publishes them there (`client/vite-plugins/vite-plugin-vad-assets.js`:
 * the Silero model, the audio worklet and ONNX Runtime Web's WebAssembly), so
 * nothing is fetched from a CDN. `buildAssetUrl` makes the URL base-path aware
 * (`/ihub/vad/` for a deployment under `/ihub`) and points the Vite dev server
 * at `/vad/`.
 *
 * The URL is made absolute because ONNX Runtime imports its loader module from
 * it, and a relative `import()` resolves against the chunk that runs it, not
 * against the page.
 *
 * @returns {string} Absolute URL ending in `/`.
 */
export function getVadAssetBaseUrl() {
  const path = buildAssetUrl('/vad/');
  try {
    return new URL(path, window.location.href).href;
  } catch {
    return path;
  }
}

/**
 * The URL of each of the detector's files when the app runs from the npm
 * package `<ihub-app>`: the host's bundler has emitted them under names of its
 * own, so they share no folder (src/embed/packageAssets.js). Absolute, like
 * getVadAssetBaseUrl.
 *
 * @returns {{ worklet: string, model: string, ortLoader: string, ortWasm: string } | null}
 *   null on iHub's own page, where `vad/` holds them all.
 */
export function getVadAssetUrls() {
  const urls = {};
  for (const [key, name] of Object.entries(VAD_FILES)) {
    const url = getPackageAssetUrl(`vad/${name}`);
    if (!url) return null;
    urls[key] = new URL(url, window.location.href).href;
  }
  return urls;
}
