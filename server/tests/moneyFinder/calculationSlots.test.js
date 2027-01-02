// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Two calculations run at once, the others wait, and the metrics say so without a name. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runInCalculationSlot } from '../../services/moneyFinder/calculationSlots.js';
import { initializeMetrics } from '../../telemetry/metrics.js';

const recorded = [];
const keep = name => (value, labels) => {
  if (name.startsWith('ihub.money_finder.')) recorded.push([name.split('.').at(-1), value, labels]);
};
initializeMetrics({
  getMeter: () => ({
    createHistogram: name => ({ record: keep(name) }),
    createCounter: () => ({ add: () => {} }),
    createUpDownCounter: name => ({ add: keep(name) }),
    createObservableGauge: () => ({ addCallback: () => {} })
  })
});

/** A calculation that runs until it is told to end. */
function job(signal) {
  const self = { started: false };
  const gate = new Promise((resolve, reject) =>
    Object.assign(self, { end: resolve, fail: reject })
  );
  self.done = runInCalculationSlot(() => {
    self.started = true;
    return gate;
  }, signal);
  self.done.catch(() => {});
  return self;
}
const turn = () => new Promise(resolve => setImmediate(resolve));

describe('money finder: calculations at once', () => {
  it('runs two, in order, and gives the place on when one fails or its run is stopped', async () => {
    const stop = new AbortController();
    const [a, b, c, d] = [job(), job(), job(stop.signal), job()];
    await turn();
    assert.deepEqual(
      [a, b, c, d].map(j => j.started),
      [true, true, false, false]
    );
    stop.abort();
    await assert.rejects(c.done, { name: 'AbortError' });
    a.fail(new Error('x'));
    await assert.rejects(a.done, /x/);
    await turn();
    assert.ok(d.started && !c.started);
    b.end();
    d.end();
    await Promise.all([b.done, d.done]);

    const queued = recorded.filter(([name]) => name === 'queued');
    assert.equal(
      queued.reduce((sum, [, delta]) => sum + delta, 0),
      0
    );
    const waits = recorded.filter(([name]) => name === 'duration').map(([, , labels]) => labels);
    assert.deepEqual(waits, [
      { 'ihub.money_finder.wait_outcome': 'started' },
      { 'ihub.money_finder.wait_outcome': 'started' },
      { 'ihub.money_finder.wait_outcome': 'cancelled' },
      { 'ihub.money_finder.wait_outcome': 'started' }
    ]);
  });

  it('refuses when twenty wait, and takes new ones when they are through', async () => {
    const jobs = Array.from({ length: 22 }, () => job());
    await assert.rejects(job().done, { code: 'SERVICE_UNAVAILABLE' });
    for (const { end } of jobs) end();
    await Promise.all(jobs.map(({ done }) => done));
    const next = job();
    await turn();
    assert.ok(next.started);
    next.end();
    await next.done;
  });
});
