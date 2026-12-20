// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { pruneNativeOnnxRuntime } = require('../../scripts/prune-onnxruntime.cjs');

function makePackage() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-prune-'));
  const files = {
    'linux/x64': [
      'libonnxruntime.so.1',
      'libonnxruntime_providers_cuda.so',
      'libonnxruntime_providers_tensorrt.so',
      'libonnxruntime_providers_shared.so',
      'onnxruntime_binding.node'
    ],
    'linux/arm64': ['libonnxruntime.so.1', 'onnxruntime_binding.node'],
    'win32/x64': ['DirectML.dll', 'onnxruntime_binding.node'],
    'darwin/arm64': ['libonnxruntime.dylib', 'onnxruntime_binding.node']
  };
  for (const [dir, names] of Object.entries(files)) {
    const full = path.join(root, 'bin', 'napi-v6', dir);
    fs.mkdirSync(full, { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(full, name), 'x'.repeat(10));
  }
  return root;
}

describe('prune-onnxruntime', () => {
  it('keeps one system and architecture without CUDA and TensorRT', () => {
    const root = makePackage();
    try {
      const removed = pruneNativeOnnxRuntime(root, { system: 'linux', arch: 'x64' });
      const napi = path.join(root, 'bin', 'napi-v6');
      assert.deepEqual(fs.readdirSync(napi), ['linux']);
      assert.deepEqual(fs.readdirSync(path.join(napi, 'linux')), ['x64']);
      assert.deepEqual(fs.readdirSync(path.join(napi, 'linux', 'x64')).sort(), [
        'libonnxruntime.so.1',
        'libonnxruntime_providers_shared.so',
        'onnxruntime_binding.node'
      ]);
      assert.equal(removed, 8 * 10);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does nothing when the package has no binaries', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ort-prune-'));
    try {
      assert.equal(pruneNativeOnnxRuntime(root), 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
