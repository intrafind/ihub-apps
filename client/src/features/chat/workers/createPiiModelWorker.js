// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import PiiModelWorker from './piiModel.worker.js?worker';
import { buildAssetUrl } from '../../../utils/runtimeBasePath';

/** Whether this build has the worker at all; the npm package has not. */
export const hasPiiModelWorker = true;

/**
 * A new worker of the entity model of the browser check (#4437), or `null`
 * where the browser has none. The npm package `<ihub-app>` leaves this module
 * out (`vite.embed.config.js`). In its own module because of the `?worker`
 * import, which the tests cannot load.
 *
 * @returns {{worker: Worker, runtime: {mjs: string, wasm: string}}|null} `runtime`: the addresses
 *   of the ONNX runtime, the files voice mode uses too
 */
export default function createPiiModelWorker() {
  if (typeof Worker === 'undefined') return null;
  // Absolute: a worker resolves an address against its own file.
  const url = name => new URL(buildAssetUrl(`/vad/${name}`), window.location.href).href;
  try {
    return {
      worker: new PiiModelWorker(),
      runtime: {
        mjs: url('ort-wasm-simd-threaded.mjs'),
        wasm: url('ort-wasm-simd-threaded.wasm')
      }
    };
  } catch {
    return null;
  }
}
