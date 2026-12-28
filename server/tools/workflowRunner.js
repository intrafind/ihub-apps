// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Workflow Runner Tool - Chat-Workflow Bridge
 *
 * Executes a workflow from within a chat session, bridging workflow SSE events
 * onto the chat's SSE channel so the client receives live progress updates.
 *
 * The workflow engine emits events with chatId = executionId. This bridge
 * listens for those events and re-emits them on the chat's chatId so the
 * chat SSE stream receives workflow progress in real time.
 *
 * @module tools/workflowRunner
 */

import {
  assertRunnableFormat,
  engineForWorkflow,
  startWorkflow
} from '../services/workflow/startWorkflow.js';
import { runnerAccess } from '../services/workflow/workflowAccess.js';
import { PROJECT_INPUT_TYPE } from '../services/workflow/projectNodes.js';
import { reservedProjectInputNames } from '../../shared/workflowProjectInputs.js';
import { chatStartData, takesChatProject } from '../services/workflow/v2/chatInputs.js';
import { readChatContext } from '../services/workflow/v2/chatContext.js';
import { usesChat } from '../services/workflow/v2/steps/AgentStep.js';
import { resultFilesForChat } from '../services/workflow/v2/resultArtifacts.js';
import { runFilesForChat } from '../services/workflow/v2/runFiles.js';
import { withRunLanguage } from '../services/workflow/v2/runLanguage.js';
import { storeGeneratedFilesNow } from '../services/chat/turnArtifacts.js';
import { getArtifactRepository } from '../services/artifacts/ArtifactRepository.js';
import { isValidRunId } from '../services/loop/RunLog.js';
import { getExecutionRegistry } from '../services/workflow/ExecutionRegistry.js';
import {
  recordPendingFinish,
  chatStepOf,
  forgetRunningWorkflow,
  keepRunningWorkflow,
  runningWorkflowFrames,
  setRunningWorkflowQuestion
} from '../services/workflow/chatBridge.js';
import { actionTracker } from '../actionTracker.js';
import {
  RunStreamEmitter,
  bindStreamRun,
  unbindStreamRun,
  checkpointToInteraction,
  getStreamRun
} from '../services/loop/RunStream.js';
import { SSE_V2_EVENTS } from '../../shared/runEvents.js';
import { chatAnswerFormat, chatAnswerOf } from '../../shared/workflowChatOutput.js';
import { hasChatClient } from '../sse.js';
import { createPresenceMap, hasRemote, publish, subscribe } from '../clusterBus.js';
import configCache from '../configCache.js';
import { isUserWorkflowId } from '../services/userWorkflows/UserWorkflowRepository.js';
import logger from '../utils/logger.js';
import { userLogFields } from '../telemetry/identity.js';
import { getLocalizedString } from '../utils/localize.js';

/**
 * Maps chatId → { executionId, engine } for active workflow executions in chat.
 *
 * A presence map: the engine object itself cannot leave this process, but its
 * membership is mirrored cluster-wide so a stop request or an SSE reconnect
 * landing on another worker can find out who is running the workflow and ask
 * that worker to act. See `server/clusterBus.js`.
 */
export const activeWorkflowExecutions = createPresenceMap('workflow');

const CANCEL_CHANNEL = 'workflow:cancel';
const REPLAY_CHANNEL = 'workflow:replay-request';

/**
 * Cancel the workflow execution bridged to a chat, wherever it is running.
 *
 * @param {string} chatId
 * @returns {Promise<boolean>} True if the workflow was cancelled here, or the
 *   request was relayed to the worker running it. False when there is nothing
 *   to cancel, and when the engine refused the cancellation — the execution is
 *   then still running, so callers must not report success.
 */
export async function cancelChatWorkflow(chatId) {
  const workflowExec = activeWorkflowExecutions.get(chatId);
  if (workflowExec) {
    try {
      await workflowExec.engine.cancel(workflowExec.executionId, 'user_cancelled');
    } catch (error) {
      logger.error('Error cancelling workflow', {
        component: 'workflowRunner',
        chatId,
        executionId: workflowExec.executionId,
        error: error.message
      });
      // Keep the registration: the execution is presumably still running, and
      // dropping it here would leave nothing for a retry or the stop route to
      // find.
      return false;
    }
    activeWorkflowExecutions.delete(chatId);
    logger.info('Cancelled workflow', {
      component: 'workflowRunner',
      executionId: workflowExec.executionId,
      chatId
    });
    return true;
  }
  if (hasRemote('workflow', chatId)) {
    publish(CANCEL_CHANNEL, { chatId }, { kind: 'workflow', key: chatId });
    return true;
  }
  return false;
}

subscribe(CANCEL_CHANNEL, ({ chatId }) => {
  if (!activeWorkflowExecutions.has(chatId)) return;
  cancelChatWorkflow(chatId).catch(error => {
    logger.error('Error cancelling workflow on behalf of another worker', {
      component: 'workflowRunner',
      chatId,
      error: error.message
    });
  });
});

/**
 * Re-emit step progress for a still-running workflow so a reconnecting chat
 * catches up on what it missed.
 *
 * When the workflow is running on another worker, ask that worker to do it
 * rather than trying to read its engine state from here: it emits through
 * `actionTracker`, and the SSE relay carries the events back to whichever
 * worker now holds the stream. Persisted workflow state is cached in-process,
 * so a remote read could also serve a stale snapshot.
 *
 * @param {string} chatId
 * @returns {Promise<number>} Number of replayed steps (0 when relayed).
 */
export async function replayChatWorkflowProgress(chatId) {
  const active = activeWorkflowExecutions.get(chatId);
  if (!active) {
    if (hasRemote('workflow', chatId))
      publish(REPLAY_CHANNEL, { chatId }, { kind: 'workflow', key: chatId });
    return 0;
  }
  const frames = await runningWorkflowFrames(chatId);
  const steps = frames.filter(frame => frame.type === SSE_V2_EVENTS.PROGRESS_NODE).length;
  const replayStream = new RunStreamEmitter({ streamId: chatId, runId: active.executionId });
  for (const { type, data } of frames) replayStream.emit(type, data);
  if (steps > 0) {
    logger.info('Replayed workflow steps on SSE reconnect', {
      component: 'workflowRunner',
      chatId,
      executionId: active.executionId,
      steps
    });
  }
  return steps;
}

subscribe(REPLAY_CHANNEL, ({ chatId }) => {
  if (!activeWorkflowExecutions.has(chatId)) return;
  replayChatWorkflowProgress(chatId).catch(error => {
    logger.warn('Workflow replay on behalf of another worker failed', {
      component: 'workflowRunner',
      chatId,
      error: error.message
    });
  });
});

function resolveLocalized(value, lang = 'en') {
  return getLocalizedString(value, lang);
}

/**
 * Coerce an error-shaped value into a readable string. Workflow events may
 * carry `error` as a string, a plain {message,code,...} object, or a real
 * Error instance — direct interpolation produces `[object Object]` for the
 * latter two, which is what users see in chat. Walks common shapes to get
 * a useful message.
 */
function coerceErrorMessage(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value !== 'object') return String(value);
  // Common shapes: { message }, { error: { message } }, nested details.
  if (typeof value.message === 'string' && value.message) return value.message;
  if (typeof value.error === 'string' && value.error) return value.error;
  if (value.error && typeof value.error.message === 'string') return value.error.message;
  if (value.originalError && typeof value.originalError === 'string') return value.originalError;
  if (typeof value.code === 'string' && value.code) return value.code;
  try {
    return JSON.stringify(value);
  } catch {
    return 'Unknown error';
  }
}

/** Input types that never take the chat message: uploads and project picks. */
const NON_TEXT_INPUT_TYPES = new Set(['file', 'image', PROJECT_INPUT_TYPE]);

/**
 * The start-node input variable a chat message fills: the first one that is
 * not a file, an image or a project. With the current input shape (files,
 * project picks and one user text slot) this picks the text slot without an
 * explicit marker; a project input takes a project id, never the sentence.
 *
 * @param {Array<{name: string, type?: string}>} inputVars
 * @returns {Object|undefined}
 */
export function chatTextVariable(inputVars) {
  if (!Array.isArray(inputVars)) return undefined;
  return inputVars.find(v => v && !NON_TEXT_INPUT_TYPES.has(v.type));
}

/**
 * Run a workflow as a chat tool.
 *
 * @param {Object} params
 * @param {string} params.workflowId - The workflow definition ID
 * @param {string} params.chatId - The chat session ID (for SSE bridging)
 * @param {Object} params.user - The authenticated user object
 * @param {string} [params.input] - The user's message / primary input
 * @param {Array}  [params._chatHistory] - Prior chat messages for context
 * @param {Array}  [params._fileData] - Uploaded file data to pass to the workflow
 * @param {string} [params._typedInput] - What the person typed, without the host item
 * @param {number} [params._revision] - A personal workflow's saved revision to run (a fixed agent's pin)
 * @param {{workflow: Object, context: Object, onEnd?: Function}} [params._plan] - The plan of an
 *   agent in planned mode, built by the server (`agents/planTools.js`), never a caller's argument:
 *   the run writes its own plan (`engine.start(…, { planned: true })`), and `onEnd({ status, code })`
 *   hears how it ended
 * @param {string} [params._messageId] - The message an @mention answers, for a client that
 *   comes back while the workflow runs
 * @param {string} [params.language] - User language for localized names
 * @returns {Promise<Object>} { status, executionId, output }
 */
export default async function workflowRunner(params = {}) {
  const {
    workflowId,
    chatId,
    user,
    input,
    modelId,
    passthrough,
    runId: chatRunId,
    appConfig: _appConfig,
    _messageId,
    _chatStored,
    _chatHistory,
    _fileData,
    _typedInput,
    _revision,
    _plan,
    language = 'en',
    ...extraInputVars
  } = params;

  if (!workflowId) {
    throw new Error('workflowId is required');
  }

  // 1. Load workflow definition. A personal workflow (`uwf_…`) comes from the
  // person's store, after the checks every start of it makes; it is never a
  // model's tool, so only a chat mention reaches this.
  const personal = isUserWorkflowId(workflowId);
  // The plan of an agent in planned mode: the person's own agent wrote it in
  // their chat, and its steps use only the agent's tools (`agents/planMode.js`).
  const planned =
    Boolean(_plan) && typeof _plan === 'object' && _plan.workflow?.schemaVersion === 2;
  let workflow;
  if (planned) {
    workflow = _plan.workflow;
  } else if (personal) {
    const { personalWorkflowForChat } = await import('../routes/userWorkflowRoutes.js');
    workflow =
      (
        await personalWorkflowForChat(user, workflowId, {
          ...(Number.isInteger(_revision) ? { revision: _revision } : {})
        })
      )?.workflow ?? null;
  } else {
    workflow = configCache.getWorkflowById(workflowId);
  }
  if (!workflow) {
    throw new Error(`Workflow '${workflowId}' not found`);
  }
  // Whoever starts a run, a person or a model acting for one, may only run what
  // that person may run (`workflowAccess.js`). Checked before anything else is
  // said about the workflow, and answered like a workflow that does not exist,
  // so a refusal does not confirm that it does. A personal workflow was
  // checked by its own rules above.
  if (!personal && !planned && !runnerAccess({ user, app: _appConfig, workflow })) {
    logger.warn('Workflow run refused: the caller may not run this workflow', {
      component: 'workflowRunner',
      workflowId,
      ...userLogFields(user?.id),
      appId: _appConfig?.id || null
    });
    throw new Error(`Workflow '${workflowId}' not found`);
  }
  if (workflow.enabled === false) {
    throw new Error(`Workflow '${workflowId}' is disabled`);
  }
  assertRunnableFormat(workflow);

  const workflowName = resolveLocalized(workflow.name, language);

  // Note: workflows with human-checkpoint nodes are supported in chat. The
  // engine emits `workflow.human.required` when it pauses; the bridge below
  // forwards it as a `workflow.checkpoint` chat event so the chat UI can
  // render the prompt and answer it through the one answer endpoint
  // (POST /api/runs/:runId/interactions/:interactionId/answer).

  // 3. Prepare initial data from input variables
  const initialData = {
    input: input || '',
    ...extraInputVars,
    _workflowDefinition: workflow
  };

  // Pass chat-selected model as override so agent nodes use it
  if (modelId) {
    initialData._modelOverride = modelId;
  }

  // The chat the run belongs to, so its ledger run, "My Executions" and the
  // execution page can lead back to it — only a stored chat, which is the only
  // kind there is to go back to. Both come from the server (`appConfig` and
  // `_chatStored` are set after the model's arguments), never from arguments.
  // The engine takes them from `options.chat` only (`WorkflowEngine.start`).
  const appId = typeof _appConfig?.id === 'string' && _appConfig.id ? _appConfig.id : null;
  const chatRefs = chatId && _chatStored === true ? { chatId, appId } : null;

  // Map the chat-message `input` to the workflow's text slot (see
  // `chatTextVariable`). A project id given separately stays where it is.
  const startNode = (workflow.nodes || []).find(n => n.type === 'start');
  const inputVars = startNode?.config?.inputVariables;
  // `input` is reserved for the message: the schema refuses a project input
  // of that name, and one in a workflow loaded anyway never gets the sentence
  // as its project id.
  if (reservedProjectInputNames(inputVars).includes('input')) delete initialData.input;
  if (inputVars?.length > 0 && input) {
    const textVar = chatTextVariable(inputVars);
    if (textVar && textVar.name !== 'input' && !initialData[textVar.name]) {
      initialData[textVar.name] = input;
    }
    // Store user text as a hint for agent context (e.g., infer analysisType)
    initialData._userHint = input;
  }

  // Build a per-file shape summary so we can diagnose missing-content issues
  // (e.g. chat resend sending file metadata without the extracted content).
  const fileDiagnostic = (() => {
    if (!_fileData) return null;
    const arr = Array.isArray(_fileData) ? _fileData : [_fileData];
    return arr.map((f, i) => ({
      index: i,
      fileName: f?.fileName || f?.name || '(no name)',
      type: f?.type,
      fileType: f?.fileType,
      hasContent: typeof f?.content === 'string' && f.content.length > 0,
      contentLength: typeof f?.content === 'string' ? f.content.length : 0,
      hasPageImages: Array.isArray(f?.pageImages) && f.pageImages.length > 0,
      pageImageCount: Array.isArray(f?.pageImages) ? f.pageImages.length : 0,
      topLevelKeys: f && typeof f === 'object' ? Object.keys(f).join(',') : null
    }));
  })();

  logger.info('Workflow runner invoked', {
    component: 'workflowRunner',
    workflowId,
    hasFileData: !!_fileData,
    fileDataCount: Array.isArray(_fileData) ? _fileData.length : _fileData ? 1 : 0,
    fileDiagnostic,
    hasInput: !!input,
    extraInputVarKeys: Object.keys(extraInputVars).join(', '),
    paramKeys: Object.keys(params).join(', ')
  });

  if (_chatHistory) {
    initialData._chatHistory = _chatHistory;
  }
  if (_fileData) {
    // Map file data to the workflow's declared file/image input variable.
    // Avoid duplicating the (often multi-MB) payload — only fall back to
    // `_fileData` when no input variable matched. With both names set, every
    // state checkpoint serialised the same files twice, contributing to the
    // 50MB state-size limit being hit on bigger uploads.
    let mappedToVar = false;
    if (inputVars?.length > 0) {
      const fileVar = inputVars.find(v => v.type === 'file' || v.type === 'image');
      if (fileVar) {
        initialData[fileVar.name] = _fileData;
        mappedToVar = true;
      }
    }
    if (!mappedToVar) {
      initialData._fileData = _fileData;
    }
  }

  // A version 2 workflow reads the chat it starts from (`chat.*`): its turns,
  // the sources its answers found and the files it created, read now with
  // the rights of the person chatting.
  const chatContext =
    workflow.schemaVersion === 2 && chatId && (usesChat(workflow) || takesChatProject(workflow))
      ? await readChatContext({ chatId, user, history: _chatHistory })
      : null;

  // A version 2 workflow declares its inputs on the Start step: the model's
  // values, the message, the attached files and the chat's project fill them
  // (`chatInputs.js`).
  if (workflow.schemaVersion === 2) {
    Object.assign(
      initialData,
      chatStartData({
        workflow,
        input,
        typed: _typedInput,
        values: extraInputVars,
        files: _fileData,
        project: chatContext?.projectId
      })
    );
    delete initialData._fileData;
  }

  // 4. Start workflow
  // The engine the workflow is written for (startWorkflow.js); it is kept for
  // the cancel below and for the chat's stop.
  const engine = engineForWorkflow(workflow);
  let state;
  try {
    // A chat-launched workflow is the run the chat stream announced: the
    // execution adopts that run id so its ledger, interactions and answer
    // endpoint all key off one id.
    // A version 2 run speaks in the chat's language (its questions, a plan
    // approval), as a run started on the workflow pages does.
    const startData =
      workflow.schemaVersion === 2 ? withRunLanguage(workflow, initialData, language) : initialData;
    state = await startWorkflow(workflow, startData, {
      user,
      checkpointOnNode: true,
      ...(chatContext ? { chatContext } : {}),
      ...(isValidRunId(chatRunId) ? { executionId: chatRunId } : {}),
      ...(chatRefs ? { chat: chatRefs } : {}),
      ...(planned ? { planned: true, plan: _plan.context } : {})
    });
  } catch (error) {
    logger.error('Failed to start workflow', {
      component: 'workflowRunner',
      workflowId,
      error
    });
    if (planned) _plan.onEnd?.({ status: 'failed' });
    return {
      status: 'error',
      error: `Failed to start workflow: ${error.message}`
    };
  }

  const executionId = state.executionId;

  // 4b. Register execution in ExecutionRegistry so it appears in "My Executions"
  try {
    const userId = user?.id || user?.sub || user?.username || 'anonymous';
    const registry = getExecutionRegistry();
    registry.register(executionId, {
      userId,
      workflowId,
      workflowName: workflow.name,
      status: 'running',
      engine: state.engine,
      startedAt: new Date().toISOString(),
      source: 'chat',
      ...(chatRefs ? { chatId: chatRefs.chatId, appId: chatRefs.appId } : {})
    });
  } catch (error) {
    logger.warn('Failed to register execution', {
      component: 'workflowRunner',
      error
    });
  }

  // 5. Bridge workflow events to the chat's SSE v2 stream. The workflow is
  // its own run (run id === execution id, matching its ledger and its
  // interactions). For a direct @mention launch the route minted that id and
  // announced the run; inside a chat turn (passthrough tool) the workflow is a
  // child of the chat run: announce it here with the chat run as parent.
  const stream = chatId ? new RunStreamEmitter({ streamId: chatId, runId: executionId }) : null;
  const parent = stream && !chatRunId ? getStreamRun(chatId) : null;
  if (stream && !chatRunId) {
    stream.emit(SSE_V2_EVENTS.RUN_STARTED, {
      kind: 'workflow',
      ...(parent?.runId ? { parentRunId: parent.runId } : {}),
      // A planned agent's run writes its own plan: the answer shows its plan card.
      refs: { chatId, executionId, workflowId, ...(planned ? { planned: true } : {}) }
    });
  }
  let bridgeStep = 0;
  const emitStep = ({ nodeId, nodeName, nodeType, status, chatVisible }) => {
    if (!stream) return;
    bridgeStep += 1;
    stream.emit(SSE_V2_EVENTS.PROGRESS_NODE, {
      executionId,
      nodeId: String(nodeId || `${executionId}:${nodeType || 'step'}:${bridgeStep}`),
      ...(nodeName ? { nodeName: String(nodeName) } : {}),
      ...(nodeType ? { nodeType: String(nodeType) } : {}),
      status,
      progress: { workflowName, chatVisible: chatVisible !== false }
    });
  };
  const emitResult = ({ status, error, outputFormat }) => {
    if (!stream) return;
    stream.emit(SSE_V2_EVENTS.META, {
      executionId,
      extra: {
        workflow: {
          status,
          workflowName,
          outputFormat: outputFormat || 'markdown',
          ...(error ? { error: String(error) } : {})
        }
      }
    });
  };
  // The workflow run ends here in both cases. A direct (@mention) launch also
  // streams the answer on this run; a passthrough launch leaves the answer to
  // the chat turn (the passthrough seam streams it on the chat run).
  const emitDirectAnswer = (text, { status, finishReason, error, files }) => {
    if (!stream) return;
    if (text && !passthrough) {
      stream.emit(SSE_V2_EVENTS.STEP_DELTA, { step: 0, kind: 'text', content: text });
    }
    stream.emit(SSE_V2_EVENTS.RUN_ENDED, {
      status,
      finishReason,
      ...(error ? { error: { message: String(error) } } : {}),
      // The files the run produced, as download cards of the answer.
      ...(files?.length ? { files: files.map(cardOf) } : {})
    });
  };
  // A file as the card of the answer shows it: without what the store keeps.
  const cardOf = ({ artifact: _artifact, ...card }) => card;
  // The files a finished run produced become files of the chat's answer: a
  // stored chat keeps them as its artifacts, so they open, are read by later
  // turns and go with the chat; an unstored one gets their bytes on the card.
  const chatFilesOf = async output => {
    if (!chatId || passthrough) return [];
    try {
      const store = getArtifactRepository();
      const files = [
        ...resultFilesForChat(output?.results),
        ...(await runFilesForChat({ executionId, results: output?.results, store }))
      ];
      if (files.length === 0) return [];
      const kept = await storeGeneratedFilesNow({
        chatId,
        runId: executionId,
        files,
        store: chatRefs ? store : null
      });
      return kept.files;
    } catch (error) {
      logger.warn('The result files of a workflow could not be kept with the chat', {
        component: 'workflowRunner',
        executionId,
        error: error?.code || error?.message
      });
      return [];
    }
  };

  if (chatId && chatRunId && stream) bindStreamRun(chatId, chatRunId, stream);

  if (chatId) {
    // Register for cancellation support
    activeWorkflowExecutions.set(chatId, { executionId, engine });
    // For a client that opens the chat again while the workflow runs.
    keepRunningWorkflow(chatId, {
      executionId,
      workflowId,
      parentRunId: parent?.runId || null,
      messageId: chatRunId ? _messageId : null,
      planned,
      workflow,
      workflowName,
      language,
      engine
    });

    const inputPreview = input
      ? `Starting: "${input.substring(0, 80)}${input.length > 80 ? '...' : ''}"`
      : 'Starting workflow...';

    // Only opens the run: the chat does not list it as a step.
    emitStep({ nodeName: inputPreview, nodeType: 'start', status: 'running', chatVisible: false });
  }

  // 6. Wait for workflow completion by listening to events
  const maxExecutionTime = (workflow.config?.maxExecutionTime || 300000) + 10000;

  const result = await new Promise(resolve => {
    let settled = false;
    let timeoutId;
    let isPaused = false;

    // The run can continue on another cluster worker (a checkpoint answered
    // there resumes it there); watching relays its events back to this bridge.
    const stopWatchingRun = actionTracker.watchRun(executionId);
    const stopBridge = () => {
      actionTracker.off('fire-sse', bridgeHandler);
      stopWatchingRun();
    };

    // (Re-)arm the safety-net timeout. While the workflow is paused waiting
    // for human input we suspend the timer so the user can take as long as
    // they want; it re-arms once execution actually resumes.
    const armTimeout = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        if (settled) return;
        settled = true;
        stopBridge();
        activeWorkflowExecutions.delete(chatId);
        engine.cancel(executionId, 'timeout').catch(() => {});
        if (planned) _plan.onEnd?.({ status: 'failed' });
        if (chatId) {
          emitResult({ status: 'failed', error: 'Workflow execution timed out' });
          emitDirectAnswer('Workflow failed: Workflow execution timed out', {
            status: 'error',
            finishReason: 'error',
            error: 'Workflow execution timed out'
          });
        }
        resolve({
          status: 'failed',
          executionId,
          error: 'Workflow execution timed out',
          outputText: 'Workflow failed: Workflow execution timed out'
        });
      }, maxExecutionTime);
    };

    // The run finished: its answer (and its files) go to the chat, and the
    // caller gets the outcome.
    const finishCompleted = async event => {
      // The answer is the `output` of the end step the run finished at. A
      // bubble holds text, so JSON is written out for it and shown as JSON.
      const outputText = chatAnswerOf(event.output);
      const files = await chatFilesOf(event.output);
      const answerFormat = chatAnswerFormat(
        event.output,
        workflow.chatIntegration?.outputFormat || 'markdown'
      );

      if (chatId) {
        emitResult({ status: 'completed', outputFormat: answerFormat });

        // In passthrough mode the chat turn streams the answer and ends the
        // run. In @mention / direct mode we own the run.
        emitDirectAnswer(outputText, { status: 'completed', finishReason: 'stop', files });

        // If the chat SSE client disconnected, stash the finish so it can be
        // delivered when the user reconnects (final output backfill).
        if (!hasChatClient(chatId)) {
          recordPendingFinish(chatId, {
            workflowName,
            executionId,
            runId: stream?.runId || null,
            status: 'completed',
            outputText,
            outputFormat: answerFormat,
            passthrough,
            // The download cards of the answer, for the backfilled end.
            ...(files.length ? { files: files.map(cardOf) } : {})
          });
        }
      }

      // Return readable output string for passthrough (the chat passthrough seam streams it),
      // or full output object for @mention / non-chat callers. `outputText`
      // rides along on the object form because it is the text the run
      // streamed to the chat, and a persisted chat has to store the answer
      // the user actually read rather than re-derive it.
      resolve(
        passthrough
          ? outputText || ''
          : {
              status: 'completed',
              executionId,
              output: event.output,
              outputText: outputText || '',
              ...(files.length ? { generatedFiles: files } : {})
            }
      );
    };

    const bridgeHandler = event => {
      // Only handle events from this specific workflow execution
      if (event.chatId !== executionId) return;

      const eventType = event.event;

      // Human checkpoint: forward to chat as a paused step + dedicated event
      // so the chat UI can render an interactive prompt. Suspend the
      // safety-net timeout; the user shouldn't be racing it.
      if (eventType === 'workflow.human.required' && chatId) {
        isPaused = true;
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        const shown = chatStepOf(workflow, event.checkpoint?.nodeId, language);
        const nodeName = shown?.nodeName || event.checkpoint?.nodeId;
        emitStep({
          nodeId: event.checkpoint?.nodeId,
          nodeName,
          nodeType: shown?.nodeType || 'human',
          status: 'paused',
          chatVisible: shown?.chatVisible !== false
        });
        if (stream) {
          const interaction = checkpointToInteraction(
            { ...event.checkpoint, nodeName },
            // The interaction belongs to the execution's run — that is the
            // run id the answer endpoint expects.
            { runId: executionId, executionId, chatId }
          );
          setRunningWorkflowQuestion(chatId, executionId, interaction);
          stream.emit(SSE_V2_EVENTS.INTERACTION_RAISED, { interaction });
          stream.emit(SSE_V2_EVENTS.RUN_PAUSED, {
            reason: 'interaction',
            interactionId: interaction.id
          });
        }
        return;
      }

      // A version 2 workflow asks a person (Ask a person, plan approval): the
      // engine already raised the question as an interaction of the execution's
      // run, so the bridge forwards it as it is.
      if (eventType === 'workflow.human.asked' && chatId && event.interaction) {
        isPaused = true;
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        const stepId = event.interaction.source?.workflowStep?.stepId;
        const shown = chatStepOf(workflow, stepId, language);
        emitStep({
          nodeId: stepId,
          nodeName: shown?.nodeName || stepId,
          nodeType: shown?.nodeType || 'human',
          status: 'paused',
          chatVisible: shown?.chatVisible !== false
        });
        if (stream) {
          setRunningWorkflowQuestion(chatId, executionId, event.interaction);
          stream.emit(SSE_V2_EVENTS.INTERACTION_RAISED, { interaction: event.interaction });
          stream.emit(SSE_V2_EVENTS.RUN_PAUSED, {
            reason: 'interaction',
            interactionId: event.interaction.id
          });
        }
        return;
      }

      // A version 2 workflow goes on after its question was answered.
      if (eventType === 'workflow.resumed' && chatId && isPaused) {
        isPaused = false;
        armTimeout();
        setRunningWorkflowQuestion(chatId, executionId, null);
        stream?.emit(SSE_V2_EVENTS.RUN_RESUMED, {});
        return;
      }

      // Workflow resumed past the checkpoint — re-arm the timeout.
      if (eventType === 'workflow.human.responded' && chatId) {
        if (isPaused) {
          isPaused = false;
          armTimeout();
        }
        setRunningWorkflowQuestion(chatId, executionId, null);
        stream?.emit(SSE_V2_EVENTS.RUN_RESUMED, {
          ...(event.checkpointId || event.checkpoint?.id
            ? { interactionId: String(event.checkpointId || event.checkpoint?.id) }
            : {})
        });
        return;
      }

      if (eventType === 'workflow.node.start' && chatId) {
        // The server decides which steps a chat shows (`chatStepOf`).
        const shown = chatStepOf(workflow, event.nodeId, language);
        if (shown?.hiddenByAdmin) return;
        emitStep({
          nodeId: event.nodeId,
          nodeName: shown?.nodeName || event.title || event.nodeId,
          nodeType: shown?.nodeType || event.stepType || event.nodeType || 'unknown',
          status: 'running',
          chatVisible: shown?.chatVisible !== false
        });
      }

      // Bridge for in-node progress events emitted by executors that run
      // INSIDE a loop body. Loop body nodes don't go through
      // WorkflowEngine.executeNode, so no `workflow.node.start` fires for
      // them. Executors (StructuredRecord, QuoteValidator, TemplateRender) fire
      // `workflow.node.progress` with a descriptive `message`; this bridge
      // re-emits it on the chat's real chatId so the client renders it as a
      // normal workflow step. (The executor's `context.chatId` is the
      // executionId — not the chat's chatId — because workflowRunner doesn't
      // pass chatId into engine.start; that's why direct trackWorkflowStep
      // calls from inside the executor never reached the chat.)
      if (eventType === 'workflow.node.progress') {
        if (chatId) {
          // Honor the event's status so executors can emit 'running' for
          // start-of-iteration events. The chat client (useAppChat.js:198)
          // auto-completes the previous 'running' step when a new 'running'
          // step arrives — that gives a clean one-step-per-iteration UX
          // for loop bodies.
          // A step of the new engine reports on its own row (its id), so a
          // For each over 240 documents shows one row that counts up.
          const shown =
            workflow.schemaVersion === 2 ? chatStepOf(workflow, event.nodeId, language) : null;
          emitStep(
            shown
              ? {
                  nodeId: event.nodeId,
                  nodeName: event.message ? `${shown.nodeName}: ${event.message}` : shown.nodeName,
                  nodeType: shown.nodeType,
                  status: event.status || 'running',
                  chatVisible: shown.chatVisible
                }
              : {
                  nodeName: event.message || event.nodeId || 'progress',
                  nodeType: 'prompt',
                  status: event.status || 'running',
                  chatVisible: true
                }
          );
        }
      }

      if (eventType === 'workflow.node.complete' && chatId) {
        // The server decides which steps a chat shows (`chatStepOf`).
        const shown = chatStepOf(workflow, event.nodeId, language);
        if (shown?.hiddenByAdmin) return;
        emitStep({
          nodeId: event.nodeId,
          nodeName: shown?.nodeName || event.title || event.nodeId,
          nodeType: shown?.nodeType || event.stepType || event.nodeType || 'unknown',
          status: 'completed',
          chatVisible: shown?.chatVisible !== false
        });
      }

      if (eventType === 'workflow.complete' && !settled) {
        settled = true;
        clearTimeout(timeoutId);
        stopBridge();
        activeWorkflowExecutions.delete(chatId);

        try {
          getExecutionRegistry().updateStatus(executionId, 'completed');
        } catch (_e) {
          /* non-fatal */
        }

        void finishCompleted(event);
      }

      if ((eventType === 'workflow.failed' || eventType === 'workflow.cancelled') && !settled) {
        settled = true;
        clearTimeout(timeoutId);
        stopBridge();
        activeWorkflowExecutions.delete(chatId);

        const isCancelled = eventType === 'workflow.cancelled';
        const finalStatus = isCancelled ? 'cancelled' : 'failed';
        if (planned) _plan.onEnd?.({ status: finalStatus, code: event.reason || null });

        try {
          getExecutionRegistry().updateStatus(executionId, finalStatus);
        } catch (_e) {
          /* non-fatal */
        }

        const errorMsg =
          coerceErrorMessage(event.error) ||
          coerceErrorMessage(event.message) ||
          (isCancelled ? 'Workflow cancelled' : 'Workflow execution failed');
        const errorContent = isCancelled
          ? `Workflow cancelled: ${errorMsg}`
          : `Workflow failed: ${errorMsg}`;

        if (chatId) {
          emitResult({ status: finalStatus, error: errorMsg });
          emitDirectAnswer(errorContent, {
            status: isCancelled ? 'aborted' : 'error',
            finishReason: isCancelled ? 'cancelled' : 'error',
            error: errorMsg
          });

          // Stash for backfill if the chat client is no longer connected.
          if (!hasChatClient(chatId)) {
            recordPendingFinish(chatId, {
              workflowName,
              executionId,
              runId: stream?.runId || null,
              status: finalStatus,
              outputText: errorContent,
              outputFormat: 'markdown',
              errorMsg,
              isCancelled,
              passthrough
            });
          }
        }

        resolve(
          passthrough
            ? errorContent
            : {
                status: finalStatus,
                executionId,
                error: errorMsg,
                outputText: errorContent
              }
        );
      }
    };

    actionTracker.on('fire-sse', bridgeHandler);

    // Initial arming of the safety-net timeout. armTimeout() (defined above)
    // also re-arms when the workflow resumes after a human checkpoint.
    armTimeout();
  });

  if (chatId) forgetRunningWorkflow(chatId, executionId);
  if (chatId && chatRunId) unbindStreamRun(chatId, chatRunId);

  logger.info('Workflow execution finished', {
    component: 'workflowRunner',
    workflowId,
    executionId,
    status: result.status
  });

  return result;
}
