// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Agent step (#3772): a model works on the step's instructions with the
 * tools the step names, on the run service (`RunService.runSegment`).
 *
 * By default the step is a segment of the execution's controlling run: it
 * reads the earlier Agent steps of the run (their instructions and answers,
 * in the order of the definition) and its calls are recorded in that run.
 * With `freshContext`, and always inside a For each, it is a sub-agent of
 * that run instead and reads nothing earlier. The workflow's `delegation` decides whether a segment may hand
 * work to a sub-agent (`off`: no `delegate` tool).
 *
 * The step's `variables` are the values it reads; a `{{name}}` of the
 * instructions names one, and the values reach the model as data, never as
 * instructions (`assemble/fromStep.js`). The first step of the run's conversation also
 * reads the chat the run started from ({@link chatValuesOf}). With an `outputSchema` the answer
 * must match it: the output then has `data` too, and an answer that does not
 * match fails the step with `STEP_OUTPUT_INVALID`. A step with tools and an
 * `outputSchema` works with its tools first, then a second call without
 * tools puts its answer in the shape of the schema.
 *
 * The shape is asked for only after the tools, because some providers answer
 * a request with a schema at once, without calling a tool.
 *
 * With `skills` the step works with these skills from its start. A file a skill
 * makes is kept with the run (`runFiles.js`) and named in `files`.
 *
 * A call that needs a person's approval is not made: the step waits and the
 * workflow asks the person it acts for, as an Action step does. After a yes
 * the same call runs once and the model goes on from there; after a no the
 * model is told. The step may ask several times.
 *
 * Output: `{ text, sources, data?, files? }`.
 *
 * @module services/workflow/v2/steps/AgentStep
 */
import { getArtifactRepository } from '../../../artifacts/ArtifactRepository.js';
import { resolveValue } from '../references.js';
import { modelPlanOf } from '../../../agents/planMode.js';
import { keepStepFiles } from '../runFiles.js';
import { approvalPrompt, approves } from './ActionStep.js';
import { budgetOf, modelError, stepError, stepPrincipal, structuredCheck } from './modelStep.js';

/** What the second call of a step with tools and a schema is asked. */
const SHAPE_INSTRUCTIONS =
  'Restate the answer in {{answer}} in the shape of the JSON schema. Keep every fact, figure and source it gives; add nothing.';

/** Why a call of a run that read content from outside asks, said on its card. */
const PARKED_NOTES = Object.freeze({
  en: 'This run read content from outside, such as a mail or a web page. Check the values.',
  de: 'Dieser Lauf hat Inhalte von außen gelesen, zum Beispiel eine Mail oder eine Webseite. Prüfen Sie die Werte.'
});

/** The question that asks the run's person to approve a call the model wants to make. */
function heldCallPrompt({ title, args, parked }, language) {
  const prompt = approvalPrompt(title, args, language);
  if (!parked) return prompt;
  const note = PARKED_NOTES[language] ?? PARKED_NOTES.en;
  return { ...prompt, message: `${note}\n\n${prompt.message}` };
}

/** The values a step reads, by name. */
export function valuesOf(variables, scope) {
  const values = {};
  for (const [name, value] of Object.entries(variables || {})) {
    values[name] = resolveValue(value, scope);
  }
  return values;
}

/**
 * The earlier segments of the controlling run a segment step reads: every
 * Agent step before it in the definition that ran as a segment, outside a
 * For each, and has an answer.
 *
 * @param {Object|null} definition
 * @param {Object} scope
 * @param {Object} step
 * @returns {Array<{instructions: string, text: string}>}
 */
export function transcriptOf(definition, scope, step) {
  const transcript = [];
  for (const earlier of definition?.steps || []) {
    if (earlier.id === step.id) break;
    if (!isConversationStep(earlier)) continue;
    const text = scope?.steps?.[earlier.id]?.output?.text;
    if (typeof text !== 'string') continue;
    const entry = { instructions: earlier.instructions, text };
    // The first answer of the conversation read the chat: its turns,
    // sources and files are replayed with it, so later steps see them too.
    if (transcript.length === 0) {
      const values = chatPartsOf(definition, scope, earlier);
      if (Object.keys(values).length > 0) entry.values = values;
    }
    transcript.push(entry);
  }
  return transcript;
}

/**
 * The values a step of a planned run reads, without the answers it already
 * has in its transcript: a plan's `uses` names an earlier step that is part
 * of the run's conversation too, and sent twice the answer costs its tokens
 * twice and reads like two sources. A plan names each value after its step.
 *
 * @param {Object<string, *>} values
 * @param {Object|null} definition
 * @param {Object} scope
 * @param {Object} step
 * @returns {Object<string, *>}
 */
export function withoutTranscribed(values, definition, scope, step) {
  const kept = { ...values };
  for (const earlier of definition?.steps || []) {
    if (earlier.id === step.id) break;
    if (
      isConversationStep(earlier) &&
      typeof scope?.steps?.[earlier.id]?.output?.text === 'string'
    ) {
      delete kept[earlier.id];
    }
  }
  return kept;
}

/** Whether a step is part of the run's conversation: a top-level, non-fresh Agent step. */
function isConversationStep(step) {
  return step?.kind === 'agent-step' && !step.freshContext && !step.parent;
}

/** The names the chat's parts go by when a step reads them without asking. */
export const CHAT_VALUE_NAMES = Object.freeze({
  messages: 'conversation',
  sources: 'chatSources',
  artifacts: 'chatFiles'
});

/** Whether any step of a definition names a part of the chat itself. */
function readsChatByHand(definition) {
  const text = JSON.stringify(definition?.steps || []);
  return /"chat\.(?:messages|sources|artifacts)/.test(text);
}

/**
 * Whether a run of the definition can use the chat it starts from: a step
 * names `chat.*`, or an Agent step of the run's conversation reads it
 * without asking ({@link chatValuesOf}).
 *
 * @param {Object|null} definition
 * @returns {boolean}
 */
export function usesChat(definition) {
  return readsChatByHand(definition) || (definition?.steps || []).some(isConversationStep);
}

/** The chat's parts a conversation step reads without naming them, possibly none. */
function chatPartsOf(definition, scope, step) {
  const chat = scope?.chat;
  if (!chat || !isConversationStep(step) || readsChatByHand(definition)) return {};
  const values = {};
  for (const [part, name] of Object.entries(CHAT_VALUE_NAMES)) {
    if (Object.hasOwn(step.variables || {}, name)) continue;
    if (Array.isArray(chat[part]) && chat[part].length > 0) values[name] = chat[part];
  }
  return values;
}

/**
 * What a step reads of the chat the run started from without naming it: the
 * first Agent step of the run's conversation (top level, not fresh) that
 * runs gets the chat's turns, sources and files that are not empty, so
 * "Summarise this conversation" works as one step. A step before it that a
 * Branch skipped does not count. The later steps of the conversation read
 * them in its transcript entry ({@link transcriptOf}). A workflow that names
 * `chat.*` anywhere chose itself, and a name the step already uses is not
 * taken.
 *
 * @param {Object|null} definition
 * @param {Object} scope - With `chat` (`chatContext.js`).
 * @param {Object} step
 * @returns {Object} Values by name, possibly none.
 */
export function chatValuesOf(definition, scope, step) {
  if (!scope?.chat || !isConversationStep(step)) return {};
  const answeredBefore = (definition?.steps || []).some(
    other =>
      other.id !== step.id &&
      isConversationStep(other) &&
      typeof scope?.steps?.[other.id]?.output?.text === 'string'
  );
  if (answeredBefore) return {};
  return chatPartsOf(definition, scope, step);
}

/**
 * The plan of a planned agent's run as a step reads it: the step it works
 * on, then the plan in the format `plan_set` takes, with where each step
 * stands. A revision sends the started steps back as they are shown here;
 * `plan_set` drops the `status` again.
 *
 * @param {Object|null} definition
 * @param {Object<string, Object>|null} stepStates
 * @param {string|null} [stepId] - The step that reads it.
 * @returns {string}
 */
export function currentPlanOf(definition, stepStates, stepId = null) {
  const plan = modelPlanOf(definition);
  const shown = {
    doneCriteria: plan.doneCriteria,
    steps: plan.steps.map(step => ({
      ...step,
      status: stepStates?.[step.id]?.status || 'pending'
    }))
  };
  const json = JSON.stringify(shown, null, 2);
  return stepId ? `You work on step "${stepId}".\n${json}` : json;
}

/**
 * Make the Agent step with the run service it runs on (tests pass their own).
 *
 * @param {Object} [deps]
 * @param {{runSegment: Function}} [deps.runService]
 * @param {() => Object} [deps.artifacts] - The artifact store the step's files are kept in.
 * @returns {Function}
 */
export function createAgentStep({ runService = null, artifacts = getArtifactRepository } = {}) {
  return async function runAgentStep({
    step,
    scope,
    user,
    executionId,
    origin = 'person',
    readOutside = false,
    definition = null,
    loop = null,
    language = 'en',
    planned = false,
    stepStates = null,
    approval = null,
    withoutAsking = false,
    signal
  }) {
    const principal = stepPrincipal(user, 'An Agent step');
    if (signal?.aborted) throw stepError('STEP_CANCELLED', 'The run was stopped');
    // Never start over after an answer: the person approved one call, not a new try.
    if (approval && !approval.state) {
      throw stepError(
        'STEP_PAUSE_LOST',
        'What the step did before it asked is no longer known, so the approved action was not run'
      );
    }
    const service = runService ?? (await import('../../../run/RunService.js')).runService;
    // Inside a For each every item is a run of its own: items may run side by
    // side, and one item never reads another's conversation.
    const fresh = step.freshContext === true || loop !== null;
    const segment = `step:${step.id}`;
    const shapeLater =
      Boolean(step.outputSchema) && (step.tools?.length > 0 || step.skills?.length > 0);
    // A step of a planned agent's run may change the plan (`agents/planTools.js`)
    // and reads it as it stands now; a sub-agent does neither.
    const changesPlan = planned === true && !fresh;
    const planValues = changesPlan
      ? { currentPlan: currentPlanOf(definition, stepStates, step.id) }
      : {};
    const result = await service.runSegment(executionId, {
      stepId: step.id,
      segment,
      principal,
      origin,
      ...(readOutside ? { taint: true } : {}),
      mode: fresh ? 'fresh' : 'segment',
      instructions: step.instructions,
      system: step.system,
      transcript: fresh ? [] : transcriptOf(definition, scope, step),
      // The step's own values first: a long block is cut at its far end.
      values: {
        ...(changesPlan
          ? withoutTranscribed(valuesOf(step.variables, scope), definition, scope, step)
          : valuesOf(step.variables, scope)),
        ...chatValuesOf(definition, scope, step),
        ...planValues
      },
      // With tools, the schema waits for the second call: a schema given with
      // the tools makes some providers force the answer at once, without a
      // single tool call (Anthropic pins its `json` tool).
      schema: shapeLater ? null : step.outputSchema || null,
      tools: step.tools || [],
      ...(step.skills?.length ? { skills: step.skills } : {}),
      ...(changesPlan ? { planTools: true } : {}),
      modelId: step.model || null,
      delegation: definition?.delegation || 'normal',
      language,
      budget: budgetOf(step),
      ...(withoutAsking ? { withoutAsking: true } : {}),
      ...(approval?.state
        ? { resume: { state: approval.state, approved: approves(approval.answer) } }
        : {}),
      signal
    });
    // The files a skill made before the step asked are kept, not made again.
    const keepFiles = async () => [
      ...(approval?.state?.files || []),
      ...(step.skills?.length
        ? await keepStepFiles({ executionId, files: result.generatedFiles, store: artifacts() })
        : [])
    ];
    if (result?.status === 'approval') {
      return {
        wait: {
          kind: 'approval',
          prompt: heldCallPrompt(result, language),
          state: { ...result.state, files: await keepFiles() }
        }
      };
    }
    if (result?.status !== 'ok') throw modelError(result, 'The Agent step could not answer');
    let text = String(result.text ?? '');
    const tainted = result.tainted === true;
    if (shapeLater) {
      // The answer the tools found, in the shape of the schema: one more call,
      // without tools, that only restates it.
      const shaped = await service.runSegment(executionId, {
        stepId: step.id,
        segment: `${segment}:shape`,
        principal,
        origin,
        mode: 'structured',
        instructions: SHAPE_INSTRUCTIONS,
        values: { answer: text },
        schema: step.outputSchema,
        modelId: step.model || null,
        language,
        budget: budgetOf(step),
        signal
      });
      if (shaped?.status !== 'ok') throw modelError(shaped, 'The Agent step could not answer');
      text = String(shaped.text ?? '');
    }
    const files = await keepFiles();
    const output = { text, sources: result.sources ?? [], ...(files.length ? { files } : {}) };
    if (step.outputSchema) {
      const verdict = structuredCheck(step.outputSchema, step.limits)(text);
      if (!verdict.valid) {
        throw stepError(
          'STEP_OUTPUT_INVALID',
          `The answer does not match the step's output schema: ${verdict.errors
            .map(error => `${error.path} ${error.message}`)
            .join('; ')}`
        );
      }
      output.data = verdict.value;
    }
    return {
      output,
      evidence: {
        runId: result.runId,
        ...(fresh ? {} : { segment }),
        ...(result.model ? { model: result.model } : {}),
        ...(result.usage ? { usage: result.usage } : {}),
        // The step read content from outside: a later change of a plan asks again.
        ...(tainted ? { tainted: true } : {})
      }
    };
  };
}

/** The Agent step on the server's run service. */
export const runAgentStep = createAgentStep();
