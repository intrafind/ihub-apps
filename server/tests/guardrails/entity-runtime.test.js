// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSession,
  disableRuntimeTelemetry
} from '../../services/guardrails/detectors/entities/runtime.js';

/** Protocol buffer helpers, enough for a one-node ONNX model. */
function varint(value) {
  const bytes = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}
const field = (number, type) => varint((number << 3) | type);
const int = (number, value) => [...field(number, 0), ...varint(value)];
const bytes = (number, content) => [...field(number, 2), ...varint(content.length), ...content];
const text = (number, value) => bytes(number, [...Buffer.from(value)]);

/** A float tensor of shape [1] named `name`. */
function valueInfo(name) {
  const shape = bytes(2, bytes(1, int(1, 1)));
  const tensorType = bytes(1, [...int(1, 1), ...shape]);
  return [...text(1, name), ...bytes(2, tensorType)];
}

/** An ONNX model whose output `y` is its input `x`. */
function identityModel() {
  const node = [...text(1, 'x'), ...text(2, 'y'), ...text(4, 'Identity')];
  const graph = [
    ...bytes(1, node),
    ...text(2, 'g'),
    ...bytes(11, valueInfo('x')),
    ...bytes(12, valueInfo('y'))
  ];
  return Uint8Array.from([...int(1, 8), ...bytes(7, graph), ...bytes(8, int(2, 13))]);
}

async function runOnce({ ort, session }) {
  const output = await session.run({ x: new ort.Tensor('float32', Float32Array.of(3.5), [1]) });
  return output.y.data[0];
}

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('entity model runtime', () => {
  it('switches off the native runtime telemetry when nothing is set', () => {
    // In a process of its own: the test runner may pass an admin value on.
    const env = { ...process.env };
    delete env.ORT_DISABLE_TELEMETRY;
    const script =
      "await import('./services/guardrails/detectors/entities/runtime.js');" +
      'process.stdout.write(String(process.env.ORT_DISABLE_TELEMETRY));';
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: SERVER_DIR,
      env,
      encoding: 'utf8'
    });
    assert.equal(output, '1');
  });

  it('keeps an admin value of the telemetry switch', () => {
    const before = process.env.ORT_DISABLE_TELEMETRY;
    try {
      process.env.ORT_DISABLE_TELEMETRY = '0';
      disableRuntimeTelemetry();
      assert.equal(process.env.ORT_DISABLE_TELEMETRY, '0');
    } finally {
      if (before === undefined) delete process.env.ORT_DISABLE_TELEMETRY;
      else process.env.ORT_DISABLE_TELEMETRY = before;
    }
  });

  it('runs a model on WebAssembly when asked', async () => {
    const created = await createSession(identityModel(), { engine: 'wasm' });
    assert.equal(created.backend, 'wasm');
    assert.equal(await runOnce(created), 3.5);
  });

  it('takes the native runtime when it loads, and WebAssembly otherwise', async () => {
    const nativeLoads = await import('onnxruntime-node').then(
      () => true,
      () => false
    );
    const created = await createSession(identityModel());
    assert.equal(created.backend, nativeLoads ? 'native-cpu' : 'wasm');
    assert.equal(await runOnce(created), 3.5);
  });

  it('runs on the CPU when a GPU is asked for and none is there', async t => {
    const nativeLoads = await import('onnxruntime-node').then(
      () => true,
      () => false
    );
    if (!nativeLoads) {
      await assert.rejects(createSession(identityModel(), { engine: 'native' }), {
        code: 'RUNTIME_UNAVAILABLE'
      });
      return;
    }
    const created = await createSession(identityModel(), { device: 'gpu' });
    if (created.backend === 'native-gpu') t.diagnostic('A GPU is available on this machine');
    else assert.equal(created.backend, 'native-cpu');
    assert.equal(await runOnce(created), 3.5);
  });
});
