// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A scheduled run whose model is overloaded or unreachable (#4588): what the
 * run document keeps about it, whether the run waits, and when the model is
 * asked again.
 *
 * - **`run.outage`** `{ modelId, reason, at }`: the run ended, or waits,
 *   because the model did not answer. Kept on the run, so the outages can be
 *   listed and restarted (`modelOutages.js`). `passed` once the run started again.
 * - **`run.waiting`** `{ modelId, since, until, tries, notBefore }`: the run is
 *   `waiting_for_model`. It holds no place among the running ones and starts
 *   from the beginning when the model answers.
 * - **`run.mayHaveChanged`**: the run called something that may change data.
 *   Such a run never starts again by itself.
 *
 * One small question per model says whether it answers again
 * ({@link ModelRecovery}), not every waiting run.
 *
 * @module services/scheduler/tasks/modelWait
 */
import configCache from '../../../configCache.js';
import logger from '../../../utils/logger.js';
import llmClient from '../../loop/LLMClient.js';
import { failoverReasonOf } from '../../routing/failoverReasons.js';
import { isCircuitOpen } from '../../routing/modelCircuit.js';
import { DELEGATE_TOOL_ID } from '../../delegation/delegateToolIds.js';
import { PLAN_SET_TOOL_ID } from '../../agents/planToolIds.js';
import { trustOfTool } from '../../run/seams/taintGate.js';

const COMPONENT = 'ModelWait';
const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;

/** The status of a run that waits until its model answers. */
export const WAITING_FOR_MODEL = 'waiting_for_model';

/** How long an answered question counts: later the model is asked again. */
const READY_MS = MINUTE_MS;
/** Minutes until a model that did not answer is asked again; the last one repeats. */
const ASK_AGAIN_MINUTES = Object.freeze([1, 2, 5, 10]);
/** A model that says nothing for this long does not answer. */
const ASK_TIMEOUT_MS = 30_000;

/** Tools that read, but start runs of their own which may do more. */
const STARTS_OTHER_RUNS = new Set([DELEGATE_TOOL_ID, PLAN_SET_TOOL_ID]);

/**
 * Whether a call may change something, or start something that does. When
 * nobody can say, it may.
 *
 * @param {Object|null} toolDef
 * @returns {Promise<boolean>}
 */
export async function mayChangeSomething(toolDef) {
  if (!toolDef || STARTS_OTHER_RUNS.has(toolDef.id)) return true;
  try {
    return (await trustOfTool(toolDef)).sideEffect !== 'read';
  } catch {
    return true;
  }
}

/**
 * What a run document keeps of a failure for load or an outage; null for any
 * other failure.
 *
 * @param {Error|null} error - The failure of the turn
 * @param {string|null} modelId - The model the run runs on
 * @param {number} now
 * @param {Object} [run] - The run document. A run that waited for this model and
 *   fails again is still in the same outage: `at` stays its first failure.
 * @returns {{modelId: string, reason: string, at: string, lastAt: string}|null}
 *   `at` the first failure, `lastAt` the latest
 */
export function outageOf(error, modelId, now, run = null) {
  const reason = failoverReasonOf(error);
  if (!reason || !modelId) return null;
  const lastAt = new Date(now).toISOString();
  const again = run?.waiting && run.outage?.modelId === modelId;
  return { modelId, reason, at: again ? run.outage.at : lastAt, lastAt };
}

/**
 * How a run waits after an outage; null when it does not wait.
 *
 * It waits only when nothing can happen twice: it changed nothing and does not
 * continue after an approval. The time counts from the first failure, so a
 * run that is tried several times still ends.
 *
 * @param {Object} run - The run document
 * @param {Object|null} outage - From {@link outageOf}
 * @param {Object} options
 * @param {number} options.now
 * @param {number} options.waitHours - `scheduledTasks.modelWaitHours`; 0 switches it off
 * @returns {Object|null} `run.waiting`
 */
export function waitAfter(run, outage, { now, waitHours }) {
  if (!outage || !(waitHours > 0)) return null;
  if (run.mayHaveChanged === true || run.continuation || (run.continuations || 0) > 0) return null;
  const since = run.waiting?.since || new Date(now).toISOString();
  const until = run.waiting?.until || new Date(now + waitHours * HOUR_MS).toISOString();
  if (Date.parse(until) <= now) return null;
  const tries = (run.waiting?.tries || 0) + 1;
  // A model that answers a question and then fails the run again: the pause grows.
  const pause = Math.min(60, 2 ** (tries - 1)) * MINUTE_MS;
  return {
    modelId: outage.modelId,
    since,
    until,
    tries,
    notBefore: new Date(now + pause).toISOString()
  };
}

function modelById(modelId) {
  return (configCache.getModels?.()?.data || []).find(model => model?.id === modelId) || null;
}

/** Ask a model for a word. Resolves when it answers, whatever it says. */
async function askModel(modelId) {
  const model = modelById(modelId);
  // Gone or switched off: the run starts and says so.
  if (!model) return;
  try {
    await llmClient.complete({
      model,
      messages: [{ role: 'user', content: 'Say hello!' }],
      timeoutMs: ASK_TIMEOUT_MS,
      retries: 0,
      telemetry: { kind: 'diagnostic', purpose: 'model-recovery' }
    });
  } catch (error) {
    const deadline = error?.providerCode === 'TIMEOUT' || error?.providerCode === 'WALL_CLOCK';
    if (deadline || failoverReasonOf(error)) throw error;
    // Another refusal (a key, a bad request) is an answer: the run says what is wrong.
  }
}

/** Which models answer again, for the runs that wait; on the scheduler process. */
export class ModelRecovery {
  /**
   * @param {Object} [options]
   * @param {(modelId: string) => Promise<void>} [options.ask] - Rejects when the model does not answer
   * @param {(modelId: string) => boolean} [options.inBreak]
   * @param {() => number} [options.now]
   * @param {() => void} [options.onReady] - Called when a model answers again
   */
  constructor({
    ask = askModel,
    inBreak = isCircuitOpen,
    now = () => Date.now(),
    onReady = () => {}
  } = {}) {
    this._ask = ask;
    this._inBreak = inBreak;
    this._now = now;
    this._onReady = onReady;
    /** @type {Map<string, {readyUntil: number, askAt: number, misses: number, asking: Promise|null}>} */
    this._models = new Map();
  }

  /**
   * Whether a model answers now. Asks it in the background when it is time to;
   * the answer counts from the next call on.
   *
   * @param {string} modelId
   * @returns {boolean}
   */
  isReady(modelId) {
    const now = this._now();
    let state = this._models.get(modelId);
    if (!state) {
      state = { readyUntil: 0, askAt: 0, misses: 0, asking: null };
      this._models.set(modelId, state);
    }
    if (this._inBreak(modelId)) return false;
    if (state.readyUntil > now) return true;
    if (!state.asking && state.askAt <= now) this._askNow(modelId, state);
    return false;
  }

  _askNow(modelId, state) {
    state.asking = this._ask(modelId)
      .then(
        () => {
          state.misses = 0;
          state.readyUntil = this._now() + READY_MS;
          logger.info('A model that scheduled runs wait for answers again', {
            component: COMPONENT,
            modelId
          });
          this._onReady();
        },
        () => {
          const minutes = ASK_AGAIN_MINUTES[Math.min(state.misses, ASK_AGAIN_MINUTES.length - 1)];
          state.misses += 1;
          state.askAt = this._now() + minutes * MINUTE_MS;
        }
      )
      .finally(() => {
        state.asking = null;
      });
  }

  /** Forget the models no run waits for. */
  keepOnly(modelIds) {
    for (const modelId of this._models.keys()) {
      if (!modelIds.has(modelId)) this._models.delete(modelId);
    }
  }

  /** Wait for the questions under way (tests). */
  async settled() {
    await Promise.all([...this._models.values()].map(state => state.asking));
  }
}
