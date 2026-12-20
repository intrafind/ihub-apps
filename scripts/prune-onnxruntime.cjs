#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Prune the native ONNX runtime (`onnxruntime-node`) of a build to one system
 * and architecture. The npm package holds the files of every system plus the
 * CUDA and TensorRT providers for Linux, about 600 MB; one system without
 * CUDA and TensorRT is about 25-50 MB. DirectML (Windows) and CoreML (macOS)
 * are part of the kept files. A GPU on Linux needs the npm install, its own
 * image or an NER service.
 *
 * Used by build-sea.cjs (single binary) and docker/Dockerfile.
 *
 * Usage: node scripts/prune-onnxruntime.cjs <package dir> [system] [arch]
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * @param {string} packageDir - The `onnxruntime-node` folder
 * @param {{system?: string, arch?: string}} [target] - Defaults to this machine
 * @returns {number} Bytes removed
 */
function pruneNativeOnnxRuntime(packageDir, { system = os.platform(), arch = process.arch } = {}) {
  const binDir = path.join(packageDir, 'bin');
  if (!fs.existsSync(binDir)) return 0;
  let removed = 0;
  const size = target => {
    const stat = fs.statSync(target);
    if (!stat.isDirectory()) return stat.size;
    return fs.readdirSync(target).reduce((sum, name) => sum + size(path.join(target, name)), 0);
  };
  const drop = target => {
    removed += size(target);
    fs.rmSync(target, { recursive: true, force: true });
  };
  for (const napi of fs.readdirSync(binDir)) {
    for (const each of fs.readdirSync(path.join(binDir, napi))) {
      if (each !== system) {
        drop(path.join(binDir, napi, each));
        continue;
      }
      for (const cpu of fs.readdirSync(path.join(binDir, napi, each))) {
        const dir = path.join(binDir, napi, each, cpu);
        if (cpu !== arch) {
          drop(dir);
          continue;
        }
        for (const file of fs.readdirSync(dir)) {
          if (/providers_(cuda|tensorrt)/.test(file)) drop(path.join(dir, file));
        }
      }
    }
  }
  return removed;
}

module.exports = { pruneNativeOnnxRuntime };

if (require.main === module) {
  const [packageDir, system, arch] = process.argv.slice(2);
  if (!packageDir) {
    console.error('Usage: node scripts/prune-onnxruntime.cjs <package dir> [system] [arch]');
    process.exit(2);
  }
  const removed = pruneNativeOnnxRuntime(path.resolve(packageDir), {
    ...(system ? { system } : {}),
    ...(arch ? { arch } : {})
  });
  console.log(`Pruned the native ONNX runtime: ${Math.round(removed / 1048576)} MB removed`);
}
