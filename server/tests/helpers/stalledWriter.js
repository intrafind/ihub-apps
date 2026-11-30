// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A writer that stalls at a chosen place, for the stalled-writer case every
 * claim has (claim by create, section 2.8 of the implementation plan): a pause
 * injected into one worker between its read and its write, longer than the
 * takeover of the lease in question, while another worker acts.
 *
 * Code under test calls a hook at its named points (`JobStore`'s `pause`
 * option: `claim.beforeCreate`, `claim.afterCreate`, `holder.beforeWrite`).
 * The stall holds the first call that matches until the test releases it.
 * With a fake clock (`helpers/fakeClock.js`) the release first moves the
 * clock by `pauseMs`, so code that reads the time afterwards sees the whole
 * pause: 20 s by default, longer than the 15 s after which a file lease is
 * taken over.
 *
 * ```js
 * const stall = stalledWriter({ at: 'claim.beforeCreate', clock });
 * const stalled = new JobStore({ documents, seal, now: clock.now, pause: stall.pause });
 * const claim = stalled.claimNext(runId, { reason: 'start', workerId: 'boot:0:1' });
 * await stall.reached;          // worker 1 listed and planned, and now stands still
 * await other.claimNext(runId, { reason: 'start', workerId: 'boot:1:2' }); // acts in the pause
 * stall.release();              // the clock moves 20 s, worker 1 goes on
 * await claim;                  // its create fails
 * ```
 *
 * The fault tier stalls a whole process with SIGSTOP instead; this helper is
 * for the pull-request tier.
 *
 * @module tests/helpers/stalledWriter
 */

/** The default pause: longer than the 15 s after which a stalled file lease is taken over. */
export const DEFAULT_STALL_MS = 20_000;

/**
 * @param {Object} params
 * @param {string} params.at - The point to stall at
 * @param {(info: Object) => boolean} [params.match] - Stall only a call this accepts
 * @param {{advance: (ms: number) => void}} [params.clock] - A fake clock, moved on release
 * @param {number} [params.pauseMs=DEFAULT_STALL_MS]
 * @returns {{pause: (point: string, info: Object) => Promise<void>, reached: Promise<Object>,
 *   release: () => void, passed: Promise<Object>, calls: Array<{point: string, info: Object}>}}
 */
export function stalledWriter({ at, match = () => true, clock, pauseMs = DEFAULT_STALL_MS }) {
  if (typeof at !== 'string' || !at)
    throw new TypeError('stalledWriter needs the point to stall at');
  let stalled = false;
  let reach;
  let pass;
  let resume = null;
  const reached = new Promise(resolve => (reach = resolve));
  const passed = new Promise(resolve => (pass = resolve));
  const calls = [];

  return {
    calls,
    reached,
    passed,
    async pause(point, info = {}) {
      calls.push({ point, info });
      // One call stalls: the first that matches.
      if (point !== at || stalled || !match(info)) return;
      stalled = true;
      await new Promise(resolve => {
        resume = resolve;
        reach(info);
      });
      pass(info);
    },
    release() {
      if (!resume) throw new Error('stalledWriter: nothing is stalled');
      clock?.advance(pauseMs);
      const go = resume;
      resume = null;
      go();
    }
  };
}

export default stalledWriter;
