// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the S3 blob store reports to telemetry: every request is an outbound
 * request of kind `storage` in `ihub.outbound.request.duration`, a failure
 * carries the operator code as `error.type`, an absent object the caller asked
 * about is no failure, and no label names a bucket, key or namespace.
 */
import './support/scratchContents.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeS3Server } from './support/fakeS3Server.js';
import { fixedKeys, s3ConfigFor } from './support/blobTestSupport.js';

const keyModule = await import('../crypto/KeyProvider.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');
const { createS3BlobBackend } = await import('../storage/providers/s3/index.js');

/** A meter that keeps what the duration histogram records. */
function fakeMeter() {
  const recorded = [];
  const meter = {
    createHistogram: name => ({
      record: (value, labels) => {
        if (name === 'ihub.outbound.request.duration') recorded.push(labels);
      }
    }),
    createCounter: () => ({ add: () => {} }),
    createUpDownCounter: () => ({ add: () => {} }),
    createObservableGauge: () => ({ addCallback: () => {} })
  };
  return { provider: { getMeter: () => meter }, recorded };
}

let s3;
const open = [];

before(async () => {
  s3 = await startFakeS3Server({ buckets: ['ihub-test'] });
});

after(async () => {
  for (const close of open) await close().catch(() => {});
  await s3.close();
});

function backendFor(config) {
  const backend = createS3BlobBackend(s3ConfigFor(s3, { prefix: 'telemetry', ...config }), {
    loadKeys: async () => fixedKeys(keyModule),
    env: {}
  });
  open.push(() => backend.shutdown());
  return backend;
}

describe('S3 blob store telemetry', () => {
  it('records each request as kind storage, with no bucket, key or namespace', async () => {
    const meter = fakeMeter();
    initializeMetrics(meter.provider);
    const backend = backendFor();
    await backend.initialize();
    await backend.blobs.put('chat-files', 'chat__c1__secret-name.txt', 'hello');
    assert.equal(await backend.blobs.get('chat-files', 'chat__c1__missing.txt'), null);

    assert.ok(meter.recorded.length >= 3);
    for (const labels of meter.recorded) {
      assert.equal(labels['ihub.dependency.kind'], 'storage');
      assert.equal(labels['error.type'], undefined, 'an absent object is no failure');
      assert.ok(!JSON.stringify(labels).match(/ihub-test|secret-name|chat-files|telemetry/));
    }
  });

  it('labels a failed request with the operator code', async () => {
    const meter = fakeMeter();
    initializeMetrics(meter.provider);
    const backend = backendFor({ bucket: 'no-such-bucket' });
    await assert.rejects(backend.initialize());
    assert.ok(
      meter.recorded.some(labels => labels['error.type'] === 's3_bucket_not_found'),
      JSON.stringify(meter.recorded)
    );
  });
});
