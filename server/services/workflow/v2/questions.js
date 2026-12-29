// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The questions of the Ask a person step (#3774) on the new engine. A step
 * that waits raises one interaction of the run (`InteractionService`), kind
 * `question`, with `source.workflowStep` naming the step, and inside a For
 * each the loop, the item and the round. The interaction is answered through
 * the one answer endpoint by the owner of the run; the answer becomes the
 * step's output `{ answer }`.
 *
 * The interaction id follows from the execution, the step, the item and the
 * round, so a step that runs again after a restart finds its question instead
 * of asking twice. The answer is read from the interaction: an answered
 * question continues its execution once it is paused (`registerStepAnswers`);
 * inside a For each whose other items still run, the loop takes the answer
 * itself before it pauses.
 *
 * A question with a `checkpointId` belongs to a run of the removed engine; its
 * answer is refused (`../legacyRuns.js`). These have none.
 *
 * @module services/workflow/v2/questions
 */
import crypto from 'node:crypto';
import logger from '../../../utils/logger.js';
import { ITEM_STATUS } from './forEach.js';
import { STEP_STATUS } from './plan.js';

/**
 * The id of the question a step asks.
 *
 * @param {string} executionId
 * @param {{stepId: string, loopId?: string|null, index?: number|null, round?: number|null}} at
 * @returns {string}
 */
export function questionIdOf(executionId, { stepId, loopId = null, index = null, round = null }) {
  const key = [executionId, stepId, loopId ?? '', index ?? '', round ?? ''].join('\u0000');
  return `int-wfq-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
}

/** How often one step of one item and round asks before the ids repeat. */
const MAX_ASKS_PER_STEP = 50;

/**
 * Whether an interaction is the question of a step of this engine.
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isStepQuestion(interaction) {
  const at = interaction?.source?.workflowStep;
  return (
    !!at &&
    typeof at.stepId === 'string' &&
    typeof interaction.source.executionId === 'string' &&
    interaction.source.executionId.length > 0
  );
}

/** The answer to a text to approve: `approve` with the approved text, or `reject`. */
class ReviewAnswer {
  constructor(answer, text) {
    this.answer = answer;
    this.text = text;
  }
}

/**
 * What an Ask a person step gives once it was answered.
 *
 * @param {unknown} answer - As {@link answerOf} returns it.
 * @returns {{answer: unknown, text?: string|null}}
 */
export function outputOfAnswer(answer) {
  return answer instanceof ReviewAnswer ? { ...answer } : { answer };
}

/**
 * The value of an answered question: the chosen option, the text, or the
 * confirmation. A skipped question is null. A text to approve is the decision
 * with the text the person approved ({@link outputOfAnswer}).
 *
 * @param {Object} interaction
 * @returns {unknown}
 */
export function answerOf(interaction) {
  const answer = interaction?.answer || {};
  if (answer.skipped) return null;
  if (interaction?.prompt?.inputType === 'review') {
    const approved = answer.value === 'approve';
    return new ReviewAnswer(answer.value, approved ? (answer.data?.text ?? null) : null);
  }
  return answer.value ?? answer.decision ?? null;
}

/**
 * The questions the steps of an execution wait for: top-level steps and the
 * body steps of the items of a For each (also while its other items run).
 *
 * @param {Object<string, Object>} steps - The state entry of each step.
 * @returns {Array<{stepId: string, loopId?: string, index?: number, interactionId: string}>}
 */
export function waitingQuestionsOf(steps = {}) {
  const waiting = [];
  for (const [id, entry] of Object.entries(steps || {})) {
    if (entry?.status === STEP_STATUS.WAITING && entry.wait?.interactionId) {
      waiting.push({ stepId: id, interactionId: entry.wait.interactionId });
    }
    // An item of a For each waits while the other items may still run.
    if (entry?.status !== STEP_STATUS.WAITING && entry?.status !== STEP_STATUS.RUNNING) continue;
    for (const [key, item] of Object.entries(entry.items || {})) {
      if (item?.status !== ITEM_STATUS.WAITING) continue;
      for (const [bodyId, bodyEntry] of Object.entries(item.steps || {})) {
        if (bodyEntry?.status === STEP_STATUS.WAITING && bodyEntry.wait?.interactionId) {
          waiting.push({
            stepId: bodyId,
            loopId: id,
            index: Number(key),
            interactionId: bodyEntry.wait.interactionId
          });
        }
      }
    }
  }
  return waiting;
}

/**
 * The question a paused execution shows on its page, in the shape of a
 * legacy checkpoint (what the run page renders): the first open question of
 * its steps, or null.
 *
 * @param {Object} state - The execution state.
 * @param {Object} interactions - The interaction service (`get`).
 * @returns {Promise<Object|null>}
 */
export async function pendingQuestionOf(state, interactions) {
  for (const waiting of waitingQuestionsOf(state?.steps)) {
    const interaction = await interactions.get(waiting.interactionId);
    if (interaction?.status !== 'pending') continue;
    return checkpointOfQuestion(interaction);
  }
  return null;
}

/**
 * A question as the run page's checkpoint.
 *
 * @param {Object} interaction
 * @returns {Object}
 */
export function checkpointOfQuestion(interaction) {
  const prompt = interaction.prompt || {};
  return {
    id: interaction.id,
    nodeId: interaction.source?.nodeId,
    ...(interaction.source?.nodeName ? { nodeName: interaction.source.nodeName } : {}),
    type: 'input',
    message: prompt.message,
    inputType: prompt.inputType || 'text',
    ...(prompt.draft !== undefined ? { draft: prompt.draft } : {}),
    ...(prompt.options ? { options: prompt.options } : {}),
    ...(prompt.title ? { title: prompt.title } : {}),
    inputSchema: null,
    showData: null,
    expiresAt: interaction.policy?.expiresAt ?? null,
    timeout: null,
    // Who answers when it is not the run's person: the run page says so.
    ...(Array.isArray(interaction.policy?.approverGroups) &&
    interaction.policy.approverGroups.length > 0
      ? { approverGroups: interaction.policy.approverGroups }
      : {}),
    createdAt: interaction.createdAt
  };
}

/**
 * Raise the question of a step, or find the one it raised before.
 *
 * @param {Object} params
 * @param {Object} params.interactions - The interaction service (`get`, `raise`).
 * @param {Object} params.ledger - The run ledger (`getRunMeta`, optional).
 * @param {string} params.executionId
 * @param {{stepId: string, loopId?: string|null, index?: number|null, round?: number|null}} params.at
 * @param {string} params.title - The step's title (the item's number added inside a For each).
 * @param {Object} params.prompt - What the step asks (`AskPersonStep.promptOf`).
 * @param {{approverGroups?: string[]}} [params.policy] - Who answers, when not the run's person.
 * @param {Object} [params.filled] - The defaults the prompt shows; an answer approves these.
 * @param {string|null} [params.paused] - What an Agent step kept of its work
 *   (`stepState.js#keepPause`): the answer decides the call that work was held at.
 * @returns {Promise<Object>} The interaction. A question found again keeps its own defaults
 *   (`source.workflowStep.filled`): they are the ones its card shows. So does `paused`.
 */
export async function raiseQuestion({
  interactions,
  ledger,
  executionId,
  at,
  title,
  prompt,
  policy = null,
  filled = null,
  paused = null
}) {
  // The question a step raised before (a restart while it waited) is asked
  // again only while it is open. One that was answered, cancelled with its
  // run or expired is settled: the step asks anew, under the next id.
  const base = questionIdOf(executionId, at);
  let id = base;
  for (let n = 2; ; n += 1) {
    const existing = await interactions.get(id);
    if (!existing) break;
    if (existing.status === 'pending') return existing;
    if (n > MAX_ASKS_PER_STEP) break;
    id = `${base}-${n}`;
  }
  const meta = ledger?.getRunMeta?.(executionId) || null;
  return interactions.raise({
    id,
    runId: executionId,
    kind: 'question',
    origin: 'node',
    prompt: { ...prompt, title },
    ...(Array.isArray(policy?.approverGroups) && policy.approverGroups.length > 0
      ? { policy: { approverGroups: policy.approverGroups } }
      : {}),
    source: {
      executionId,
      // The run page marks this step (a For each for a question of an item).
      nodeId: at.loopId ?? at.stepId,
      nodeName: title,
      workflowStep: {
        stepId: at.stepId,
        ...(at.loopId ? { loopId: at.loopId, index: at.index } : {}),
        ...(at.round ? { round: at.round } : {}),
        ...(filled ? { filled } : {}),
        ...(paused ? { paused } : {})
      },
      ...(meta?.principalId ? { principalId: String(meta.principalId) } : {}),
      ...(meta?.identityMode ? { identityMode: meta.identityMode } : {}),
      ...(meta?.anonymous ? { anonymous: true } : {})
    }
  });
}

/**
 * How long an answer waits for the execution to be written paused. A step
 * raises its question just before the pause is written, so an answer that
 * comes at once can find the execution still running. Inside a For each, the
 * other items go on running after an item asks, for minutes or hours: the
 * answer waits for the For each to pause, then continues it. The interaction
 * service drops a settled question after a minute, so the For each cannot
 * be relied on to find the answer there itself.
 */
export const PAUSE_SETTLE_MS = 6 * 60 * 60 * 1000;
const PAUSE_SETTLE_INTERVAL_MS = 50;
const PAUSE_SETTLE_MAX_INTERVAL_MS = 2000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Continue the execution an answered question belongs to, once it is paused.
 * An execution that keeps running (the other items of its For each) may take
 * the answer itself before it pauses (`engine.js#_runForEach`); otherwise the
 * answer continues it as soon as it pauses.
 *
 * @param {Object} engine - The new engine (`getState`, `resume`).
 * @param {Object} interaction - The answered interaction.
 * @param {{settleMs?: number}} [options]
 * @returns {Promise<void>}
 */
export async function continueWithAnswer(engine, interaction, { settleMs = PAUSE_SETTLE_MS } = {}) {
  if (!isStepQuestion(interaction) || interaction.status !== 'answered') return;
  const { executionId, workflowStep: at } = interaction.source;
  const deadline = Date.now() + settleMs;
  let state = await engine.getState(executionId);
  let interval = PAUSE_SETTLE_INTERVAL_MS;
  while (state?.status === 'running' && Date.now() < deadline) {
    await sleep(Math.min(interval, Math.max(0, deadline - Date.now())));
    interval = Math.min(interval * 2, PAUSE_SETTLE_MAX_INTERVAL_MS);
    state = await engine.getState(executionId);
  }
  if (state?.status !== 'paused') return;
  try {
    await engine.resume(executionId, {
      stepId: at.stepId,
      ...(at.loopId ? { loopId: at.loopId, index: at.index } : {}),
      answer: answerOf(interaction)
    });
  } catch (error) {
    // Another path took the answer first, or the run ended meanwhile.
    if (error?.code === 'INVALID_STATE_FOR_RESUME' || error?.code === 'EXECUTION_NOT_FOUND') {
      return;
    }
    throw error;
  }
}

/**
 * Wire the answers to step questions into the interaction service: an
 * answered question continues its paused execution.
 *
 * @param {Object} service - The interaction service (an EventEmitter).
 * @param {() => Object} getEngine - The new engine.
 * @param {{settleMs?: number}} [options]
 * @returns {() => void} unregister
 */
export function registerStepAnswers(service, getEngine, options = {}) {
  const onAnswered = interaction => {
    if (!isStepQuestion(interaction)) return;
    continueWithAnswer(getEngine(), interaction, options).catch(error => {
      logger.warn('A workflow could not continue with an answer', {
        component: 'WorkflowEngine',
        executionId: interaction.source.executionId,
        code: error?.code || 'RESUME_FAILED'
      });
    });
  };
  service.on('answered', onAnswered);
  return () => service.off('answered', onAnswered);
}
