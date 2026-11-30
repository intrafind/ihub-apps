// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The last watermark self-test per model (#3329), kept so the status page can say
 * "passed", "failed" or "outdated since the detection route changed" without running the
 * test (which costs tokens) again. One small file, written under the config
 * store's cluster-safe update; holds no key and no generated text.
 *
 * @module services/euAiAct/selfTestStore
 */
import configStore from '../config/ConfigStore.js';
import logger from '../../utils/logger.js';

export const SELF_TESTS_FILE = 'config/eu-ai-act-self-tests.json';

/** Self-test states the status reports (the diagnosis of step 4 mapped onto them). */
export const SELF_TEST_STATE = Object.freeze({
  NEVER: 'never',
  PASSED: 'passed',
  FAILED: 'failed',
  INCONCLUSIVE: 'inconclusive',
  STALE: 'stale'
});

/**
 * Map the diagnosis of `runSelfTest` to a state. `too_short` is inconclusive
 * (temperature-1 text may stop early); everything else that is not a match is a
 * failure of the chain.
 *
 * @param {string} diagnosis
 * @returns {'passed'|'failed'|'inconclusive'}
 */
export function stateOfDiagnosis(diagnosis) {
  if (diagnosis === 'watermark_found') return SELF_TEST_STATE.PASSED;
  if (diagnosis === 'too_short') return SELF_TEST_STATE.INCONCLUSIVE;
  return SELF_TEST_STATE.FAILED;
}

/**
 * Remember a self-test result. Never throws: a failed write must not fail the
 * test the admin just ran.
 *
 * @param {string} modelId
 * @param {{diagnosis: string}} result
 * @param {{now?: Date, detector?: {api: string, url: string|null}|null}} [options] - `detector`:
 *   the route as it was when the test started
 */
export async function recordSelfTest(modelId, result, { now = new Date(), detector = null } = {}) {
  const entry = {
    at: now.toISOString(),
    diagnosis: result.diagnosis,
    state: stateOfDiagnosis(result.diagnosis),
    // Where the text was detected (image or gateway): a test of one route says
    // nothing about another one.
    ...(detector ? { detector: { api: detector.api, url: detector.url ?? null } } : {})
  };
  try {
    await configStore.updateJson(SELF_TESTS_FILE, current => ({
      ...(current && typeof current === 'object' ? current : {}),
      [modelId]: entry
    }));
  } catch (error) {
    logger.warn('Could not store the self-test result', {
      component: 'EuAiActSelfTest',
      error: error.message
    });
  }
}

/** @returns {Promise<Object<string, {at: string, diagnosis: string, state: string, detector?: Object}>>} */
export async function readSelfTests() {
  try {
    const data = await configStore.readJson(SELF_TESTS_FILE);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/**
 * The state of a model's last test. A test is stale after the detection route or
 * its address changed, a failed one too: it says nothing about the new route (an
 * entry without `detector` cannot tell and is not aged by it). The diagnosis is
 * kept.
 *
 * @param {Object|undefined} entry
 * @param {{api: string, url: string|null}|null} [detector] - The current route
 */
export function selfTestSummary(entry, detector = null) {
  if (!entry) return { state: SELF_TEST_STATE.NEVER, at: null, diagnosis: null };
  const routeChanged =
    Boolean(entry.detector && detector) &&
    (entry.detector.api !== detector.api ||
      (entry.detector.url ?? null) !== (detector.url ?? null));
  const stale = routeChanged;
  return {
    state: stale ? SELF_TEST_STATE.STALE : entry.state,
    at: entry.at,
    diagnosis: entry.diagnosis ?? null
  };
}
