// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Plain-node test (node server/tests/endpointLoadCluster.test.js).
//
// How full an endpoint is counts over all cluster workers, and a chat that
// moved is found where it moved by every worker: the primary decides. Forks
// real workers, like requestThrottlerCluster.test.js.

import assert from 'node:assert';
import cluster from 'node:cluster';

const candidates = ['http://a', 'http://b'].map(url => ({ url, limit: 1 }));

if (cluster.isPrimary) await runPrimary();
else await runWorker();

async function runPrimary() {
  const { initPrimaryBus } = await import('../clusterBus.js');
  await import('../services/loop/endpointLoad.js'); // the primary answers the workers
  const workers = [];
  initPrimaryBus({ getWorkers: () => workers });
  for (let i = 0; i < 2; i++) workers.push(cluster.fork());

  let nextId = 1;
  const ask = (worker, step, args = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`no answer to ${step}`)), 15000);
      const onMessage = msg => {
        if (msg?.testReply !== id) return;
        clearTimeout(timer);
        worker.off('message', onMessage);
        resolve(msg.url);
      };
      worker.on('message', onMessage);
      worker.send({ step, id, ...args });
    });
  await Promise.all(workers.map(w => new Promise(resolve => w.once('online', resolve))));
  await Promise.all(workers.map(w => ask(w, 'ready')));
  const [one, two] = workers;

  assert.equal(await ask(one, 'take', { key: 'chat-1' }), 'http://a');
  // Full because of the other worker's call.
  assert.equal(await ask(two, 'take', { key: 'chat-2' }), 'http://b');
  await ask(one, 'release');
  await ask(two, 'release');
  // Chat 2 stays where it moved, also when the other worker takes its next call.
  assert.equal(await ask(one, 'take', { key: 'chat-2' }), 'http://b');

  await ask(one, 'release');

  // A call that waits in iHub takes no place until it starts.
  assert.equal(await ask(one, 'take', { key: 'chat-1', waits: true }), 'http://a');
  assert.equal(await ask(two, 'take', { key: 'chat-3' }), 'http://a');
  await ask(two, 'release');
  await ask(one, 'start');
  assert.equal(await ask(two, 'take', { key: 'chat-3' }), 'http://b');
  await ask(two, 'release');
  await ask(one, 'release');
  assert.equal(await ask(one, 'take', { key: 'chat-2' }), 'http://b');

  // A worker that dies gives its places back.
  const gone = new Promise(resolve => one.once('exit', resolve));
  one.kill();
  await gone;
  assert.equal(await ask(two, 'take', { key: 'chat-2' }), 'http://b');

  two.kill();
  console.log('endpointLoadCluster: all checks passed');
  process.exit(0);
}

async function runWorker() {
  const { initWorkerBus } = await import('../clusterBus.js');
  initWorkerBus();
  const { takeEndpoint } = await import('../services/loop/endpointLoad.js');
  let release = () => {};
  let start = () => {};
  process.on('message', async ({ step, id, key, waits } = {}) => {
    if (!step) return;
    let url;
    if (step === 'take') {
      ({ url, start, release } = await takeEndpoint({
        modelId: 'm',
        key,
        home: candidates[0].url,
        candidates,
        waits
      }));
    }
    if (step === 'start') start();
    if (step === 'release') release();
    process.send({ testReply: id, url });
  });
}
