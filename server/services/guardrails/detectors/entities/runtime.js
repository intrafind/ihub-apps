// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Picks the ONNX runtime an entity model runs on (#4433 slice 3).
 *
 * - **native** (`onnxruntime-node`): about five times faster on a CPU,
 *   because it uses the CPU's wide vector and int8 instructions, and the
 *   only one that can use a GPU (CUDA). It needs glibc, so it does not load
 *   on an Alpine image.
 * - **wasm** (`onnxruntime-web`): runs everywhere, also in the browser.
 *
 * `engine: "auto"` (the default) takes native when it loads and WebAssembly
 * otherwise. `device: "gpu"` asks native for the system's GPU provider
 * (DirectML on Windows, CoreML on macOS, CUDA on Linux x64) and falls back to
 * its CPU when that is not there. The backend that ran is returned, so a measurement
 * says what it measured.
 *
 * @module services/guardrails/detectors/entities/runtime
 */
import os from 'node:os';

/**
 * Keep the native runtime from sending usage data. onnxruntime-node 1.31 on
 * Linux reports to Microsoft's telemetry service unless this is set. The
 * runtime reads it from the operating system's environment, which only the
 * main thread can change: entityPool.js calls this before it starts the
 * model thread, and an administrator's own value is kept.
 */
export function disableRuntimeTelemetry() {
  process.env.ORT_DISABLE_TELEMETRY ??= '1';
}

disableRuntimeTelemetry();

/** The GPU provider of the native runtime per system: DirectML, CoreML, CUDA. */
const GPU_PROVIDERS = { win32: 'dml', darwin: 'coreml', linux: 'cuda' };

/** Threads a model uses on the CPU when `labels.json` sets none. */
export const DEFAULT_THREADS = 2;

let nativeModule;

/** The native runtime, or `null` when it is not installed or does not load here. */
async function loadNative() {
  if (nativeModule === undefined) {
    try {
      const imported = await import('onnxruntime-node');
      nativeModule = imported.default?.InferenceSession ? imported.default : imported;
    } catch {
      nativeModule = null;
    }
  }
  return nativeModule;
}

/** For tests: forget whether the native runtime loaded. */
export function _resetRuntimeForTests() {
  nativeModule = undefined;
}

function threadCount(threads) {
  const available = os.availableParallelism?.() ?? os.cpus().length;
  return Math.max(1, Math.min(threads || DEFAULT_THREADS, available));
}

/**
 * Create an inference session for a model on the best runtime allowed.
 *
 * @param {Uint8Array} modelBytes - Contents of `model.onnx`
 * @param {{engine?: 'auto'|'native'|'wasm', device?: 'cpu'|'gpu', threads?: number}} [options]
 * @returns {Promise<{ort: Object, session: Object, backend: 'native-gpu'|'native-cpu'|'wasm'}>}
 * @throws {Error} with code `RUNTIME_UNAVAILABLE` when `engine` is `native` and it does not load
 */
export async function createSession(modelBytes, { engine = 'auto', device = 'cpu', threads } = {}) {
  const count = threadCount(threads);
  const native = engine === 'wasm' ? null : await loadNative();
  if (native) {
    const base = {
      graphOptimizationLevel: 'all',
      intraOpNumThreads: count,
      interOpNumThreads: 1
    };
    const gpuProvider = GPU_PROVIDERS[process.platform];
    if (device === 'gpu' && gpuProvider) {
      try {
        const session = await native.InferenceSession.create(modelBytes, {
          ...base,
          // A missing GPU library is expected here, not an error to print.
          logSeverityLevel: 4,
          executionProviders: [gpuProvider]
        });
        return { ort: native, session, backend: 'native-gpu' };
      } catch {
        // No usable GPU here: run on the CPU instead.
      }
    }
    const session = await native.InferenceSession.create(modelBytes, {
      ...base,
      executionProviders: ['cpu']
    });
    return { ort: native, session, backend: 'native-cpu' };
  }
  if (engine === 'native') {
    const error = new Error('The native ONNX runtime does not load on this system');
    error.code = 'RUNTIME_UNAVAILABLE';
    throw error;
  }
  const web = await import('onnxruntime-web');
  web.env.wasm.numThreads = count;
  web.env.logLevel = 'error';
  const session = await web.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all'
  });
  return { ort: web, session, backend: 'wasm' };
}
