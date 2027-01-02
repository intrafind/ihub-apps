// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool approval in a stored chat (intrafind/ihub-apps#2945).
 *
 * ## How a turn pauses and continues
 *
 * 1. The approval seam stops a gated call: an `approval` interaction is
 *    raised (`interaction/raised`), the loop's transcript gets an
 *    `awaiting_approval` tool message for it, and the turn ends paused.
 * 2. The stored chat transcript only holds user and assistant *text*: tool
 *    calls and tool results are never written to it (`historyForPrompt`
 *    reads `role` + `content`). So the part of the paused turn the model
 *    needs to continue — its tool-call messages and their results, including
 *    the placeholder — is kept on the chat document as
 *    `toolApproval.pending` ({@link pausedTurnTranscript}, bounded).
 * 3. The person answers with the next chat POST, whose single message carries
 *    `approvalResponse { interactionId, decision, grant? }`.
 *    {@link prepareChatApproval} checks it without changing anything; once the
 *    turn is prepared, its `commit()` answers the interaction (exactly once: a
 *    second answer is refused), takes `pending` off the chat (compare-and-set,
 *    `ChatRepository.takeToolApproval`) and, with `grant: 'chat'`, records the
 *    tool in `toolApproval.grants`. A turn refused before its loop starts puts
 *    the approval back with its answer (`restore()`), so the same decision can
 *    be sent again. An approval the sweeper expired or cancelled continues as
 *    `APPROVAL_EXPIRED`.
 * 4. The continuation turn takes the stored transcript instead of the
 *    decision message ({@link continuationMessages}). On approve the loop
 *    runs the stored call with the approved arguments (`AgentLoop` `resume`)
 *    and its result replaces the placeholder; on reject or expiry the
 *    placeholder becomes `USER_REJECTED` / `APPROVAL_EXPIRED`
 *    ({@link replaceToolResult}). Then the model continues.
 *
 * An agent's plan waits the same way (`agents/planApproval.js`). It takes a
 * third answer, `decision: 'changes'`: the message says what to change, and
 * the agent reads it as the result of its call. On approve, `args` may hold the
 * plan as the person changed it.
 *
 * Any other message to the chat supersedes a pending approval: the
 * interaction is cancelled and the stored transcript dropped, so the call
 * never runs.
 *
 * @module services/chat/chatToolApproval
 */
import { splitProjectExcerpts } from '../../../shared/projectExcerpts.js';
import { isCondensedContent } from '../loop/findingsDigest.js';
import { cutBeforeSecrets, installationSecretsOrNone } from '../guardrails/detectors/secrets.js';
import { CONTEXT_WRAP_UP_NUDGE } from '../loop/nudges.js';
import logger from '../../utils/logger.js';
import { changedTurn } from '../../adapters/toolCalling/googleToolCombination.js';
import defaultInteractionService from '../loop/InteractionService.js';
import { authorizeInteraction as defaultAuthorizeInteraction } from '../loop/runAccess.js';
import {
  APPROVAL_DECISIONS,
  APPROVAL_GRANTS,
  MAX_EDITED_ARGS_CHARS,
  applyEditedArgs
} from '../../../shared/toolApproval.js';
import { boundCarriedBasis } from './answerBasis.js';
import { publicPendingConnect } from './chatConnectResume.js';
import { recordSecurityEvent } from '../../telemetry/metrics.js';
import { checkEditedPlan, isPlanCall, MAX_EDITED_PLAN_CHARS } from '../agents/planApproval.js';

const COMPONENT = 'ChatToolApproval';

/** Longest single message content kept in a stored paused transcript. */
export const MAX_TRANSCRIPT_MESSAGE_CHARS = 16 * 1024;
/** Content length a message is cut to when the whole transcript is too long. */
export const TIGHT_TRANSCRIPT_MESSAGE_CHARS = 2 * 1024;
/** Upper bound for a stored paused transcript (serialized). */
export const MAX_TRANSCRIPT_CHARS = 192 * 1024;
/** Tool ids one chat can hold an "allow for this chat" grant for. */
export const MAX_CHAT_GRANTS = 50;

/**
 * True for an approval a chat turn raised for a tool call — not a workflow
 * checkpoint, not a scheduled run's approval.
 *
 * @param {Object|null} interaction
 * @returns {boolean}
 */
export function isChatToolApproval(interaction) {
  return (
    !!interaction &&
    interaction.kind === 'approval' &&
    interaction.origin === 'tool' &&
    typeof interaction.source?.chatId === 'string' &&
    interaction.source.chatId.length > 0 &&
    !interaction.source.checkpointId &&
    !interaction.source.scheduledTaskId &&
    // An MCP App view's own call is answered beside the view, not by the next message.
    !interaction.source.viewCall
  );
}

function cut(text, limit) {
  if (typeof text !== 'string' || text.length <= limit) return text;
  // Never through a secret: its first part would reach the model unmasked.
  const at = cutBeforeSecrets(text, limit, installationSecretsOrNone());
  return `${text.slice(0, at)}…[truncated ${text.length - at} chars]`;
}

/**
 * A condensed result (a findings digest, #3819) is bounded already, and cut
 * it would lose the facts it holds for results that are gone from the turn.
 */
const MAX_CONDENSED_MESSAGE_CHARS = 32_000;

function slim(message, limit) {
  const out = { role: message.role };
  if (typeof message.content === 'string') {
    out.content = cut(
      message.content,
      isCondensedContent(message.content) ? Math.max(limit, MAX_CONDENSED_MESSAGE_CHARS) : limit
    );
  } else if (message.content === null) out.content = null;
  else if (Array.isArray(message.content)) {
    // Multimodal parts: keep the text, never the pictures.
    out.content = message.content
      .filter(part => part && part.type === 'text' && typeof part.text === 'string')
      .map(part => cut(part.text, limit))
      .join('\n');
  }
  if (Array.isArray(message.tool_calls)) {
    // Arguments stay valid JSON: an over-long one is replaced, not cut. The
    // approved call never runs from these (its arguments come from the approval).
    out.tool_calls = message.tool_calls.map(call => {
      const args = call?.function?.arguments;
      if (typeof args !== 'string' || args.length <= limit) return call;
      return { ...call, function: { ...call.function, arguments: TRUNCATED_ARGUMENTS } };
    });
  }
  if (message.tool_call_id) out.tool_call_id = message.tool_call_id;
  if (message.name) out.name = message.name;
  // A result a guardrail masks (#4434) is masked again when the turn goes on.
  if (Array.isArray(message.guardrailMask) && message.guardrailMask.length) {
    // Every id: a dropped one would no longer mask its values on resume.
    out.guardrailMask = message.guardrailMask.filter(id => typeof id === 'string');
  }
  // A loop nudge stays one: a resumed turn tells it from the user's own words.
  if (message._nudge) out._nudge = true;
  if (message._steer) out._steer = true;
  // A message the person sent mid-run stays theirs (`loop/steering.js`).
  if (typeof message._steerId === 'string') out._steerId = message._steerId;
  if (message._origin === 'person') out._origin = 'person';
  if (
    Array.isArray(message.thoughtSignatures) &&
    JSON.stringify(message.thoughtSignatures).length <= limit
  ) {
    out.thoughtSignatures = message.thoughtSignatures;
  }
  // The turn as the provider sent it goes back whole or not at all: without its
  // search parts the provider can refuse the call after the approved tool ran.
  // Too long for the whole transcript, the approval is cancelled before that.
  if (message.providerContent) out.providerContent = message.providerContent;
  return out;
}

/** What an over-long tool-call argument string is replaced with in a stored transcript. */
const TRUNCATED_ARGUMENTS = JSON.stringify({ _truncated: 'arguments too long to keep' });

/**
 * The part of a paused turn's loop transcript the continuation needs: every
 * message the loop added after the turn's own question (assistant tool-call
 * messages, tool results, the `awaiting_approval` placeholder), stripped of
 * pictures and bounded in size.
 *
 * @param {Array<Object>} messages - `result.messages` of the paused loop
 * @param {Object} options
 * @param {Object} [options.startMessage] - the last message the turn started with
 *   (found by identity; the loop copies the references)
 * @param {string} options.toolCallId - id of the call waiting for approval
 * @returns {Array<Object>|null} the bounded transcript, or null when the call is not in it
 */
export function pausedTurnTranscript(messages, { startMessage, toolCallId }) {
  const list = Array.isArray(messages) ? messages : [];
  const callAt = list.findLastIndex(
    m =>
      m?.role === 'assistant' &&
      Array.isArray(m.tool_calls) &&
      m.tool_calls.some(c => c?.id === toolCallId)
  );
  if (callAt < 0) return null;
  const startAt = startMessage ? list.lastIndexOf(startMessage) : -1;
  // Compaction can replace the start message; the call's own step is the minimum.
  const from = startAt >= 0 && startAt < callAt ? startAt + 1 : callAt;
  const turn = list
    .slice(from)
    .filter(m => m && (m.role === 'assistant' || m.role === 'tool' || m.role === 'user'));
  const size = msgs => JSON.stringify(msgs).length;
  let bounded = turn.map(m => slim(m, MAX_TRANSCRIPT_MESSAGE_CHARS));
  if (size(bounded) > MAX_TRANSCRIPT_CHARS) {
    bounded = turn.map(m => slim(m, TIGHT_TRANSCRIPT_MESSAGE_CHARS));
  }
  if (size(bounded) > MAX_TRANSCRIPT_CHARS) {
    // Only the step that made the call: its assistant message and the results after it.
    bounded = list.slice(callAt).map(m => slim(m, TIGHT_TRANSCRIPT_MESSAGE_CHARS));
    // A turn that had wrapped up resumes wrapped up (#3819): the nudge that
    // says so is kept in front of the step.
    if (turn.some(m => m.content === CONTEXT_WRAP_UP_NUDGE)) {
      bounded.unshift({ role: 'user', content: CONTEXT_WRAP_UP_NUDGE, _nudge: true });
    }
  }
  // Still too large (a step with very many calls): nothing is stored, and the
  // approval is cancelled by the caller rather than kept unbounded.
  return size(bounded) > MAX_TRANSCRIPT_CHARS ? null : bounded;
}

/**
 * The prompt of a continuation turn: the prepared messages without the
 * decision message (the last user message, which only says "Approved"),
 * followed by the stored transcript of the paused turn.
 *
 * An app that sends no chat history (`sendChatHistory: false`) prepares only
 * the decision message, so the paused turn's question is put back in front of
 * the transcript (`question`, stored with it): a tool call never opens a
 * conversation.
 *
 * @param {Array<Object>} llmMessages - prepared messages of this turn
 * @param {Array<Object>} transcript - `toolApproval.pending.transcript`
 * @param {Object} [options]
 * @param {string|null} [options.question] - the paused turn's question (`pending.question`)
 * @returns {Array<Object>}
 */
export function continuationMessages(llmMessages, transcript, { question = null } = {}) {
  const out = [...(Array.isArray(llmMessages) ? llmMessages : [])];
  if (out.length && out[out.length - 1]?.role === 'user') out.pop();
  if (!out.some(m => m?.role === 'user') && typeof question === 'string' && question) {
    out.push({ role: 'user', content: question });
  }
  for (const message of Array.isArray(transcript) ? transcript : []) out.push({ ...message });
  return out;
}

/**
 * The question a paused turn answered, as stored with its transcript (bounded),
 * or null when the turn did not start from a plain user message.
 *
 * @param {Object|null} startMessage
 * @returns {string|null}
 */
export function pausedTurnQuestion(startMessage) {
  if (startMessage?.role !== 'user' || typeof startMessage.content !== 'string') return null;
  // The question itself: project excerpts in front of it would take its place in the cut.
  return cut(splitProjectExcerpts(startMessage).rest, MAX_TRANSCRIPT_MESSAGE_CHARS) || null;
}

/**
 * Replace the tool message of one call (the placeholder) with a result.
 *
 * @param {Array<Object>} messages - mutated in place
 * @param {string} toolCallId
 * @param {Object} payload - the result (serialized to JSON)
 * @returns {boolean} whether a message was replaced
 */
export function replaceToolResult(messages, toolCallId, payload) {
  const at = messages.findIndex(m => m?.role === 'tool' && m.tool_call_id === toolCallId);
  if (at < 0) return false;
  messages[at] = { ...messages[at], content: JSON.stringify(payload) };
  return true;
}

/**
 * The `approvalResponse` of a chat message, validated, or null.
 *
 * @param {unknown} raw
 * An approval may carry `args`, the arguments as the person edited them on
 * the card; they are checked against the shown ones in
 * {@link prepareChatApproval}. A rejection ignores them.
 *
 * @param {unknown} raw
 * @param {Object} [options]
 * @param {boolean} [options.plan] - The pending approval holds an agent's plan.
 * @returns {{interactionId: string, decision: 'approve'|'reject'|'changes', grant: 'chat'|null,
 *   args: Object|null}|null}
 */
export function parseApprovalResponse(raw, { plan = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const interactionId = typeof raw.interactionId === 'string' ? raw.interactionId.trim() : '';
  if (!interactionId || interactionId.length > 256) return null;
  if (!APPROVAL_DECISIONS.includes(raw.decision) && !(plan && raw.decision === 'changes')) {
    return null;
  }
  const grant =
    APPROVAL_GRANTS.includes(raw.grant) && raw.decision === 'approve' ? raw.grant : null;
  let args = null;
  if (raw.decision === 'approve' && raw.args !== undefined && raw.args !== null) {
    if (typeof raw.args !== 'object' || Array.isArray(raw.args)) return null;
    const limit = plan ? MAX_EDITED_PLAN_CHARS : MAX_EDITED_ARGS_CHARS;
    if (JSON.stringify(raw.args).length > limit) return null;
    args = raw.args;
  }
  return { interactionId, decision: raw.decision, grant, args };
}

/**
 * The stored transcript with the arguments of one call replaced: after the
 * person edited them, the model sees its call as it ran.
 *
 * @param {Array<Object>} transcript
 * @param {string} toolCallId
 * @param {Object} args
 * @returns {Array<Object>} a new list; messages that change are copied
 */
export function withCallArguments(transcript, toolCallId, args) {
  return (Array.isArray(transcript) ? transcript : []).map(message => {
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) return message;
    if (!message.tool_calls.some(call => call?.id === toolCallId)) return message;
    const edited = {
      ...message,
      tool_calls: message.tool_calls.map(call =>
        call?.id === toolCallId
          ? { ...call, function: { ...call.function, arguments: JSON.stringify(args || {}) } }
          : call
      )
    };
    return changedTurn(message, edited) ?? edited;
  });
}

/**
 * The chat's approval state as stored on the chat document.
 *
 * @param {Object|null} chat
 * @returns {{grants: string[], pending: Object|null}}
 */
export function chatApprovalState(chat) {
  const state =
    chat?.toolApproval && typeof chat.toolApproval === 'object' ? chat.toolApproval : {};
  const grants = Array.isArray(state.grants)
    ? state.grants.filter(id => typeof id === 'string' && id).slice(0, MAX_CHAT_GRANTS)
    : [];
  const pending = state.pending && typeof state.pending === 'object' ? state.pending : null;
  return { grants, pending };
}

/**
 * A chat document as clients receive it: the stored transcript of a paused
 * turn stays on the server (it holds raw tool results, and it is only there
 * for the continuation). The grants and which call waits stay visible.
 *
 * @param {Object|null} chat
 * @returns {Object|null}
 */
export function publicChatView(chat) {
  if (!chat) return chat;
  let visible = chat;
  // The ids of the hidden sub-agent chats a chat started are there for the
  // delete cascade only; the client never reads them.
  // Its token count has a route of its own, which adds the sub-agents'
  // (`GET /api/chats/{chatId}/usage`).
  if (chat.delegateChatIds || chat.tokenUsage) {
    const { delegateChatIds: _internal, tokenUsage: _tokens, ...rest } = chat;
    visible = rest;
  }
  // The record that resumes a call after a connect (#3752) holds raw
  // arguments and tool results: the client sees only its id and integrations.
  if (visible.pendingConnect) {
    const { pendingConnect, ...rest } = visible;
    const shown = publicPendingConnect(pendingConnect);
    visible = shown ? { ...rest, pendingConnect: shown } : rest;
  }
  if (!chat.toolApproval || typeof chat.toolApproval !== 'object') return visible;
  const { grants, pending } = chatApprovalState(chat);
  return {
    ...visible,
    toolApproval: {
      grants,
      pending: pending
        ? {
            interactionId: pending.interactionId,
            // The run that waits: a chat opened again reads its card from it.
            runId: pending.runId || null,
            call: pending.call
              ? { id: pending.call.id, name: pending.call.name, toolId: pending.call.toolId }
              : null,
            createdAt: pending.createdAt || null
          }
        : null
    }
  };
}

const NOT_PENDING = Object.freeze({
  status: 409,
  code: 'APPROVAL_NOT_PENDING',
  message: 'This approval is not pending in this chat (already answered, or superseded)'
});
const ALREADY_ANSWERED = Object.freeze({
  status: 409,
  code: 'APPROVAL_ALREADY_ANSWERED',
  message: 'This approval was already answered'
});

/** Interaction states that mean "nobody will answer this any more". */
const LAPSED = new Set(['expired', 'cancelled']);

/**
 * Take the pending approval off the chat (compare-and-set where the
 * repository offers it).
 */
async function takePending(repository, chatId, interactionId, grants, stored) {
  if (typeof repository?.takeToolApproval === 'function') {
    return repository.takeToolApproval(chatId, interactionId, { grants });
  }
  await repository?.updateChat?.(chatId, { toolApproval: { grants, pending: null } });
  return stored;
}

/**
 * First half of settling the chat's tool approvals for an incoming message:
 * everything that can refuse the request without changing anything.
 *
 * - A message with `approvalResponse` is checked (shape, the chat's pending
 *   approval, the interaction's owner). Nothing is answered yet: the route
 *   calls `commit()` once the turn is prepared, so a request that fails
 *   before the turn can run does not use the approval up.
 * - Any other message cancels pending approvals (`superseded`) and drops the
 *   stored transcript right away.
 *
 * @param {Object} params
 * @param {string} params.chatId
 * @param {Object} params.user
 * @param {Object|null} params.chat - the chat document
 * @param {Object|null} params.lastMessage - the message of this POST
 * @param {Object} params.repository - ChatRepository
 * @param {boolean} [params.chatGrants=true] - `false`: "allow for this chat"
 *   does not exist in this chat (a personal app someone else wrote). The
 *   grants the chat stores are not handed to the turn, and `grant` of an
 *   `approvalResponse` is dropped: the answer approves that one call.
 * @param {Object} [params.interactionService]
 * @param {Function} [params.authorizeInteraction]
 * @returns {Promise<{grants: string[], refusal: Object|null,
 *   commit: (() => Promise<{grants: string[], resume: Object|null, refusal: Object|null}>)|null,
 *   pausedTurn?: {runId: string, interactionId: string}}>}
 *   `refusal` is `{ status, code, message }`: answer the request with it, run no turn.
 *   `pausedTurn` names the run the approval paused, which the turn continues.
 */
export async function prepareChatApproval({
  chatId,
  user,
  chat,
  lastMessage,
  repository,
  chatGrants = true,
  interactionService = defaultInteractionService,
  authorizeInteraction = defaultAuthorizeInteraction
}) {
  const state = chatApprovalState(chat);
  const honoured = chatGrants !== false;
  const parsed = parseApprovalResponse(lastMessage?.approvalResponse, {
    plan: isPlanCall(state.pending?.call)
  });
  let response = parsed && !honoured ? { ...parsed, grant: null } : parsed;
  const result = { grants: honoured ? state.grants : [], refusal: null, commit: null };

  if (lastMessage?.approvalResponse !== undefined && !response) {
    result.refusal = {
      status: 400,
      code: 'INVALID_APPROVAL_RESPONSE',
      message: 'approvalResponse needs an interactionId and a decision (approve or reject)'
    };
    return result;
  }

  let pendingList = [];
  try {
    pendingList = (await interactionService.listPending({ chatId, kind: 'approval' })).filter(
      isChatToolApproval
    );
  } catch (err) {
    logger.warn('Chat approvals could not be listed', {
      component: COMPONENT,
      chatId,
      error: err.message
    });
  }

  const cancelOthers = async keepId => {
    for (const interaction of pendingList) {
      if (interaction.id === keepId) continue;
      // Superseding is the owner's own message moving on, so it takes the
      // owner's right (`answer`), not the `cancel` an admin also holds.
      if (!(await authorizeInteraction(interaction, user, { intent: 'answer' }))) continue;
      await interactionService.cancel(interaction.id, 'superseded').catch(() => {});
    }
  };

  if (!response) {
    await cancelOthers(null);
    if (state.pending) {
      await repository?.updateChat?.(chatId, {
        toolApproval: { grants: state.grants, pending: null }
      });
    }
    return result;
  }

  const stored = state.pending;
  if (!stored || stored.interactionId !== response.interactionId) {
    result.refusal = { ...NOT_PENDING };
    return result;
  }

  const interaction = await interactionService.get(response.interactionId);
  // Only the owner of the run approves: the approved call runs with the
  // owner's rights, so an admin does not answer in the owner's place.
  if (interaction && !(await authorizeInteraction(interaction, user, { intent: 'answer' }))) {
    result.refusal = {
      status: 403,
      code: 'APPROVAL_FORBIDDEN',
      message: 'This approval belongs to another user'
    };
    return result;
  }

  // Arguments the person edited on the card: only values the card lets them
  // change, each to one of the same kind (`applyEditedArgs`). Unchanged ones
  // are no edit.
  if (response.args) {
    const shown = interaction?.prompt?.displayData?.args ?? stored.call?.args ?? {};
    const edit = interaction?.prompt?.displayData?.plan
      ? await checkEditedPlan(response.args, interaction.prompt.displayData)
      : applyEditedArgs(shown, response.args);
    if (!edit.ok) {
      result.refusal = { status: 400, code: 'INVALID_APPROVAL_RESPONSE', message: edit.reason };
      return result;
    }
    response = edit.changed.length
      ? { ...response, args: edit.args, changedArgs: edit.changed }
      : { ...response, args: null };
  }

  if (stored.runId) {
    result.pausedTurn = { runId: stored.runId, interactionId: stored.interactionId };
  }
  result.commit = async () => {
    const committed = await commitChatApproval({
      chatId,
      user,
      response,
      stored,
      interaction,
      grants: state.grants,
      repository,
      interactionService,
      cancelOthers
    });
    // Whatever the chat stored: the turn is handed no grant.
    return honoured ? committed : { ...committed, grants: [] };
  };
  return result;
}

/**
 * Second half: answer the approval exactly once, take it off the chat, and
 * hand over what the continuation needs. An approval the sweeper already
 * expired or cancelled continues as `expired` (the model gets
 * `APPROVAL_EXPIRED`), except changes to a plan, which reach the agent. One
 * that a refused turn put back (`settled`) is used with the answer it already
 * has.
 *
 * @private
 */
async function commitChatApproval({
  chatId,
  user,
  response,
  stored,
  interaction,
  grants: currentGrants,
  repository,
  interactionService,
  cancelOthers
}) {
  const out = { grants: currentGrants, resume: null, refusal: null, restore: null };
  // What to change in a plan still reaches the agent when the approval ran out:
  // nothing runs either way, and the person's text is not lost.
  const lapsed = response.decision === 'changes' ? 'changes' : 'expired';
  let outcome;
  if (stored.settled?.outcome) {
    outcome = stored.settled.outcome;
  } else if (!interaction || LAPSED.has(interaction.status)) {
    // Settled by the sweeper (expired, superseded) or evicted: it cannot run.
    outcome = lapsed;
  } else if (interaction.status === 'answered') {
    out.refusal = { ...ALREADY_ANSWERED };
    return out;
  } else {
    try {
      await interactionService.answer(
        response.interactionId,
        response.decision === 'approve'
          ? {
              decision: 'approve',
              ...(response.grant || response.args
                ? {
                    data: {
                      ...(response.grant ? { grant: response.grant } : {}),
                      // What ran, beside what the assistant asked for (the prompt).
                      ...(response.args ? { editedArgs: response.args } : {})
                    }
                  }
                : {})
            }
          : {
              decision: 'reject',
              reason:
                response.decision === 'changes'
                  ? 'Changes requested in the chat'
                  : 'Rejected in the chat'
            },
        { user, channel: 'chat' }
      );
      outcome = { approve: 'approved', changes: 'changes' }[response.decision] || 'rejected';
      // A plan sent back or cancelled is no refused access: only a tool call counts.
      if (outcome === 'rejected' && !isPlanCall(stored.call))
        recordSecurityEvent('tool_approval_denied');
    } catch (err) {
      if (err?.code === 'EXPIRED' || err?.code === 'NOT_FOUND') {
        outcome = lapsed;
      } else if (err?.code === 'NOT_PENDING') {
        const current = await interactionService.get(response.interactionId).catch(() => null);
        if (current && LAPSED.has(current.status)) outcome = lapsed;
        else {
          out.refusal = { ...ALREADY_ANSWERED };
          return out;
        }
      } else if (err?.code === 'ANSWER_IN_PROGRESS') {
        // A second answer (double click, a retried request): the first one runs the call.
        out.refusal = { ...ALREADY_ANSWERED };
        return out;
      } else {
        throw err;
      }
    }
  }

  const toolId = stored.call?.toolId || interaction?.source?.toolId || null;
  const grants =
    outcome === 'approved' && response.grant === 'chat' && toolId && !currentGrants.includes(toolId)
      ? [...currentGrants, toolId].slice(-MAX_CHAT_GRANTS)
      : currentGrants;
  // Exactly one request takes the approval off the chat.
  const taken = await takePending(repository, chatId, response.interactionId, grants, stored);
  if (!taken) {
    out.refusal = { ...ALREADY_ANSWERED };
    return out;
  }
  await cancelOthers(response.interactionId);

  logger.info('Chat tool approval settled', {
    component: COMPONENT,
    chatId,
    interactionId: response.interactionId,
    toolId,
    outcome,
    grant: outcome === 'approved' ? response.grant : null,
    // How many arguments the person changed; never their names or values.
    editedArgs: outcome === 'approved' && response.args ? response.changedArgs.length : 0
  });

  out.grants = grants;
  out.resume = {
    interactionId: response.interactionId,
    outcome,
    call: stored.call,
    // The arguments the person saw and approved — the interaction holds them;
    // the stored call is the fallback for one that was evicted.
    // An answer the person sent with edited arguments runs with those.
    args:
      (outcome === 'approved' && response.args) ||
      interaction?.answer?.data?.editedArgs ||
      interaction?.prompt?.displayData?.args ||
      stored.call?.args ||
      {},
    argsEdited: Boolean(
      outcome === 'approved' && (response.args || interaction?.answer?.data?.editedArgs)
    ),
    transcript: Array.isArray(stored.transcript) ? stored.transcript : [],
    question: typeof stored.question === 'string' ? stored.question : null,
    // What the paused turn had used, for the basis of the continuation's answer.
    basis: boundCarriedBasis(stored.basis)
  };
  // A turn refused before its loop started puts the approval back, with its
  // answer, so the same decision can be sent again.
  out.restore = async () => {
    const { settled: _previous, ...rest } = stored;
    try {
      return await repository?.restoreToolApproval?.(chatId, { ...rest, settled: { outcome } });
    } catch (err) {
      logger.warn('Tool approval could not be put back after a refused turn', {
        component: COMPONENT,
        chatId,
        interactionId: response.interactionId,
        error: err.message
      });
      return false;
    }
  };
  return out;
}

/**
 * Settle the chat's tool approvals for an incoming message in one step
 * ({@link prepareChatApproval} then its `commit`).
 *
 * @param {Object} params - see {@link prepareChatApproval}
 * @returns {Promise<{grants: string[], resume: Object|null, refusal: Object|null,
 *   restore: (() => Promise<boolean>)|null}>}
 */
export async function settleChatApprovals(params) {
  const prepared = await prepareChatApproval(params);
  if (prepared.refusal || !prepared.commit) {
    return { grants: prepared.grants, resume: null, refusal: prepared.refusal, restore: null };
  }
  return prepared.commit();
}
