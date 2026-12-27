// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat channel — projects the agent loop's streamed chunks onto SSE v2 frames
 * for the chat stream (`services/loop/RunStream.js`).
 *
 * One channel per turn. It carries the little per-turn state the projection
 * needs (whether any answer output was produced, whether the iAssistant
 * conversation id was announced) so the loop itself stays surface-agnostic.
 *
 * @module services/chat/chatChannel
 */
import { SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import conversationStateManager from '../integrations/ConversationStateManager.js';
import { publicImageProvenance } from '../provenance/mediaMarking.js';

function thoughtToDelta(thought) {
  if (typeof thought === 'string') return { content: thought };
  if (!thought || typeof thought !== 'object') return { content: String(thought ?? '') };
  const { content, ...rest } = thought;
  const meta = Object.keys(rest).length > 0 ? rest : undefined;
  return { content: typeof content === 'string' ? content : String(content ?? ''), meta };
}

/**
 * @param {Object} params
 * @param {string} params.chatId
 * @param {string} [params.runId] - Run of the turn; remembered with the iAssistant response id
 * @param {import('../loop/RunStream.js').RunStreamEmitter} params.stream
 * @returns {{ state: {answerOutput: boolean}, onChunk: Function, onSources: Function }}
 */
export function createChatChannel({ chatId, runId = null, stream }) {
  const state = { answerOutput: false, conversationIdEmitted: false };
  const emit = (type, data) => stream?.emit(type, data);

  // iAssistant conversation adapter: search status, title, conversation id
  // and the response message id ride along with the chunks (its documents
  // come as `chunk.sources`, reported by the loop like every producer's).
  const emitConversationEvents = (chunk, request, ctx) => {
    if (chunk.sources && ctx.model?.provider === 'iassistant-conversation') {
      ctx.addKnowledgeSource('iassistant');
    }
    if (chunk.searchStatus) {
      emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
        step: ctx.iteration,
        phase: 'search.status',
        data: chunk.searchStatus
      });
    }
    if (chunk.conversationTitle) {
      emit(SSE_V2_EVENTS.META, { chatId, title: String(chunk.conversationTitle) });
    }
    const conversationId = request?._conversationId;
    if (conversationId && chunk.content?.length > 0 && !state.conversationIdEmitted) {
      emit(SSE_V2_EVENTS.META, { chatId, conversationId: String(conversationId) });
      state.conversationIdEmitted = true;
    }
    if (chunk.responseMessageId) {
      conversationStateManager.updateParentId(chatId, chunk.responseMessageId, { runId });
      emit(SSE_V2_EVENTS.META, { chatId, responseMessageId: String(chunk.responseMessageId) });
    }
  };

  return {
    state,
    onChunk(chunk, ctx) {
      const step = ctx.iteration;
      // An answer a model check withdrew (#4435): the reader drops what it
      // showed first, then gets the guardrail's message in its place.
      const withdrawn = chunk.guardrail?.kind && chunk.guardrail.withdrawn === true;
      if (withdrawn) emit(SSE_V2_EVENTS.GUARDRAIL_NOTICE, { step, ...chunk.guardrail });
      for (const text of chunk.content || []) {
        if (!text) continue;
        state.answerOutput = true;
        emit(SSE_V2_EVENTS.STEP_DELTA, { step, kind: 'text', content: text });
      }
      if (Array.isArray(chunk.images) && chunk.images.length > 0) {
        for (const image of chunk.images) {
          if (!image?.mimeType || !image?.data) continue;
          state.answerOutput = true;
          const provenance = publicImageProvenance(image.provenance);
          emit(SSE_V2_EVENTS.STEP_DELTA, {
            step,
            kind: 'image',
            image: {
              mimeType: String(image.mimeType),
              data: String(image.data),
              // Stamped once in `ResultAccumulator.push` (EU AI Act Art. 50(2)):
              // the provenance object of the picture (model, time, output id,
              // hash of the raw bytes). The server decides, the client renders
              // the "AI generated" details from it; `data` is never touched.
              ...(provenance ? { provenance } : {}),
              ...(image.thoughtSignature
                ? { thoughtSignature: String(image.thoughtSignature) }
                : {})
            }
          });
        }
      }
      for (const thought of chunk.thinking || []) {
        const { content, meta } = thoughtToDelta(thought);
        emit(SSE_V2_EVENTS.STEP_DELTA, {
          step,
          kind: 'thinking',
          content,
          ...(meta ? { meta } : {})
        });
      }
      if (chunk.groundingMetadata) {
        emit(SSE_V2_EVENTS.TOOL_PROGRESS, {
          step,
          phase: 'grounding',
          data: chunk.groundingMetadata
        });
      }
      // A content guardrail's notice on this answer (the ledger has it from `LLMClient`).
      if (chunk.guardrail?.kind && !withdrawn) {
        emit(SSE_V2_EVENTS.GUARDRAIL_NOTICE, { step, ...chunk.guardrail });
      }
      emitConversationEvents(chunk, ctx.stream?.meta?.request, ctx);
    },
    // Every producer's sources — tool calls, the iAssistant adapter,
    // provider-run web search — as the loop reported them (`ctx.addSources`).
    onSources(frame) {
      emit(SSE_V2_EVENTS.SOURCES_ADDED, frame);
    },
    // A content guardrail on a tool call (#4434): a call it stopped, a result
    // it withheld, arguments it masked (the ledger has it from the loop).
    onGuardrailNotice(notice) {
      emit(SSE_V2_EVENTS.GUARDRAIL_NOTICE, notice);
    }
  };
}
