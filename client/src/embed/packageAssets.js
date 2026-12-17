// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The static files of the npm package `@intrafind/ihub-app`: the fonts, icons
 * and logos of `public/` and the voice-mode files, by the path they have on
 * iHub's own page (`icons/apps-svg-logo.svg`, `vad/silero_vad_v5.onnx`).
 *
 * Each file is imported (`?url`), so the build writes it as
 * `new URL('./file', import.meta.url)`: the host's bundler sees the reference,
 * emits the file into the host's build output and gives the app its URL there.
 * Nothing is copied, and nothing of the UI is loaded from the iHub server
 * (vite.embed.config.js, vite-plugin-bundler-friendly.js).
 *
 * SVGs are the exception: they are inlined as `data:` URLs (`?inline`).
 * Create React App sends every SVG a script references through SVGR, which
 * turns it into a React component, so a file would reach the app as a module,
 * not a URL. The three logos are small.
 *
 * A stylesheet of fonts (`fonts/Lato/lato.css`) cannot be one of these files:
 * the browser would resolve its `url()`s against the stylesheet, which the
 * host's bundler does not know. It is rebuilt with the fonts' URLs instead and
 * served as a `blob:` URL under the same path, so the code that links it stays
 * the same.
 */
import interCss from '../../public/fonts/Inter Web/inter.css?raw';
import latoCss from '../../public/fonts/Lato/lato.css?raw';
import vadWorklet from '@ricky0123/vad-web/dist/vad.worklet.bundle.min.js?url';
import vadModel from '@ricky0123/vad-web/dist/silero_vad_v5.onnx?url';
import ortLoader from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { rewriteFontFaces } from './fontFaces';

const PUBLIC_PREFIX = '../../public/';

// Literal patterns: Vite expands them at build time into one import per file.
const publicFiles = import.meta.glob(
  [
    '../../public/*.{png,webp,ico}',
    '../../public/icons/*.{png,webp}',
    '../../public/fonts/Inter Web/*.woff2',
    '../../public/fonts/Lato/*.woff2'
  ],
  { query: '?url', import: 'default', eager: true }
);
const publicSvgs = import.meta.glob(['../../public/*.svg', '../../public/icons/*.svg'], {
  query: '?inline',
  import: 'default',
  eager: true
});

/** The voice-mode files, by the names the voice code asks for (vadAssets.js). */
const VAD_FILES = {
  'vad/vad.worklet.bundle.min.js': vadWorklet,
  'vad/silero_vad_v5.onnx': vadModel,
  'vad/ort-wasm-simd-threaded.mjs': ortLoader,
  'vad/ort-wasm-simd-threaded.wasm': ortWasm
};

function stylesheetUrl(css) {
  return URL.createObjectURL(new Blob([css], { type: 'text/css' }));
}

/**
 * The package's static files: their URLs by path under `public/`.
 *
 * @returns {Record<string, string>}
 */
export function createPackageAssets() {
  const urls = {};
  for (const [file, url] of Object.entries({ ...publicFiles, ...publicSvgs })) {
    urls[file.slice(PUBLIC_PREFIX.length)] = url;
  }
  Object.assign(urls, VAD_FILES);
  urls['fonts/Inter Web/inter.css'] = stylesheetUrl(
    rewriteFontFaces(interCss, 'fonts/Inter Web', urls)
  );
  urls['fonts/Lato/lato.css'] = stylesheetUrl(rewriteFontFaces(latoCss, 'fonts/Lato', urls));
  return urls;
}
