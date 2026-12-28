// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Passthrough tools (chat behaviour): a tool marked `passthrough: true`
 * (workflow tools invoked from chat) streams its own answer straight to the
 * user and ends the turn — the model gets no follow-up call. The result is
 * appended to the transcript as an assistant message tagged with `tool_source`.
 * A tool that refuses a call before it starts anything returns
 * `{ passthroughRefused: true, result }`: the model reads `result` as the
 * tool's result and the turn goes on.
 *
 * The seam is constructed with the function that runs the call (the chat's
 * goes through the tool runner, `services/run/ToolRunner.js`) and an optional
 * chunk sink:
 *
 *   passthroughSeam({ execute(info, ctx), onChunk(text, info, ctx), onComplete(text, info, ctx) })
 *
 * @module services/loop/seams/passthroughSeam
 */

/**
 * Ceiling for the text a passthrough tool may leave in the transcript
 * (10 MB, the limit the old in-memory sink enforced). Streaming to the client
 * continues past it; the collected copy is truncated with a marker so a huge
 * or hostile tool response cannot exhaust the heap.
 */
export const MAX_PASSTHROUGH_TEXT_CHARS = 10 * 1024 * 1024;
const TRUNCATION_MARKER = '\n\n[… output truncated: passthrough response exceeded the 10 MB limit]';

/** Accumulates streamed text up to the ceiling; keeps streaming afterwards. */
function boundedCollector(limit = MAX_PASSTHROUGH_TEXT_CHARS) {
  let full = '';
  let truncated = false;
  return {
    add(text) {
      if (truncated) return;
      if (full.length + text.length <= limit) {
        full += text;
        return;
      }
      full += text.slice(0, Math.max(0, limit - full.length)) + TRUNCATION_MARKER;
      truncated = true;
    },
    get text() {
      return full;
    },
    get truncated() {
      return truncated;
    }
  };
}

async function drainToolResponse(response, emit, { limit } = {}) {
  const collected = boundedCollector(limit);
  if (response && typeof response[Symbol.asyncIterator] === 'function') {
    for await (const chunk of response) {
      if (chunk) {
        const text = typeof chunk === 'string' ? chunk : String(chunk);
        collected.add(text);
        await emit(text);
      }
    }
    return collected.text;
  }
  if (response && response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (text) {
          collected.add(text);
          await emit(text);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return collected.text;
  }
  let full;
  if (typeof response === 'string') full = response;
  else if (response && typeof response === 'object') {
    full =
      typeof response.answer === 'string' ? response.answer : JSON.stringify(response, null, 2);
  } else full = String(response);
  if (full) {
    collected.add(full);
    await emit(full);
  }
  return collected.text;
}

export { drainToolResponse };

/**
 * Whether a passthrough tool refused the call before it started anything:
 * `{ passthroughRefused: true, result }`, where `result` is what the model
 * reads. The turn does not end.
 *
 * @param {unknown} response
 * @returns {boolean}
 */
export function isPassthroughRefusal(response) {
  return (
    !!response &&
    typeof response === 'object' &&
    response.passthroughRefused === true &&
    !!response.result &&
    typeof response.result === 'object'
  );
}

/**
 * @param {Object} [options]
 * @param {((info: Object, ctx: Object) => Promise<unknown>)|undefined} options.execute - required:
 *   runs the call and returns its response (text, an async iterable of chunks, or a fetch
 *   response); the seam refuses to be built without it
 * @param {Function} [options.onChunk]
 * @param {Function} [options.onComplete]
 * @param {Function} [options.onError]
 * @param {Function} [options.onRefused] - `(result, info, ctx)`: the tool refused the call
 * @param {number} [options.maxTextChars]
 */
export function passthroughSeam({
  execute,
  onChunk,
  onComplete,
  onError,
  onRefused,
  maxTextChars
} = {}) {
  if (typeof execute !== 'function') {
    throw new TypeError('passthroughSeam needs an execute function');
  }
  return {
    name: 'passthrough',
    /** A passthrough tool writes the answer and ends the turn: never beside another call. */
    mayTakeOver(_ctx, info) {
      return info?.toolDef?.passthrough === true;
    },
    async preTool(ctx, info) {
      const { toolDef, toolId, call } = info;
      if (!toolDef || toolDef.passthrough !== true) return null;
      try {
        const response = await execute(info, ctx);
        // A call the tool refused before it started anything (a plan that is
        // not valid, `agents/planTools.js`): the model gets the refusal as the
        // tool's result and the turn goes on, so it can try again.
        if (isPassthroughRefusal(response)) {
          await onRefused?.(response.result, info, ctx);
          const content = JSON.stringify(response.result);
          return {
            handled: true,
            execution: 'passthrough',
            message: { role: 'tool', tool_call_id: call.id, name: info.name || toolId, content },
            // The ledger records the refusal as the call's result, as the model read it.
            refusal: {
              content,
              code: response.result?.code,
              // A refusal for the rest of the turn (a first plan that stayed
              // invalid): the loop takes the tool away.
              ...(response.result?.fallback === true ? { withdraw: true } : {})
            }
          };
        }
        const text = await drainToolResponse(response, chunk => onChunk?.(chunk, info, ctx), {
          limit: maxTextChars
        });
        await onComplete?.(text, info, ctx);
        return {
          handled: true,
          execution: 'passthrough',
          message: { role: 'assistant', content: text, tool_source: toolId, tool_call_id: call.id },
          terminate: {
            status: 'completed',
            finishReason: 'tool_passthrough_complete',
            toolName: toolId,
            content: text
          }
        };
      } catch (err) {
        await onError?.(err, info, ctx);
        const message = `I encountered an error while processing your request: ${err.message}`;
        return {
          handled: true,
          execution: 'passthrough',
          message: {
            role: 'assistant',
            content: message,
            tool_source: toolId,
            tool_call_id: call.id,
            error: true
          },
          terminate: {
            status: 'completed',
            finishReason: 'tool_passthrough_complete',
            toolName: toolId,
            content: message,
            error: err
          }
        };
      }
    }
  };
}
