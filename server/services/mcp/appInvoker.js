// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import path from 'node:path';
import { isValidId } from '../../utils/pathSecurity.js';
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { findByIdCaseInsensitive } from '../../utils/resourceLookup.js';
import { appRunSpec, runService } from '../run/RunService.js';
import { HeadlessHost } from '../run/hosts/HeadlessHost.js';
import { requestRunContext } from '../run/principalResolver.js';
import { auditRefusal } from '../run/runAudit.js';

/**
 * Validate a caller-supplied app id and resolve the app from the config cache.
 *
 * `path.basename` is the canonical CodeQL-recognised sanitiser for path
 * injection; combined with the exact-match check it fails closed on anything
 * containing `/`, `\\` or `..`.
 *
 * @param {unknown} appId
 * @param {Object} [tester] - A content admin trying out an app: finds one that is not
 *   published too (`configCache.getAppForRequest`)
 * @returns {Object} The trusted app config
 * @throws {Error} Invalid id or unknown app
 */
export function resolveInvokableApp(appId, tester = null) {
  if (typeof appId !== 'string') {
    throw new Error(`Invalid app id: ${appId}`);
  }
  const safeAppId = path.basename(appId);
  if (safeAppId !== appId || !isValidId(safeAppId)) {
    throw new Error(`Invalid app id: ${appId}`);
  }
  const app = tester
    ? configCache.getAppForRequest(safeAppId, tester)
    : findByIdCaseInsensitive(configCache.getApps().data || [], safeAppId);
  if (!app) {
    throw new Error(`App not found: ${safeAppId}`);
  }
  return app;
}

/**
 * Run an iHub app headlessly on the run service and return its answer.
 *
 * Shared by the server-side callers that have no browser to stream to: the
 * MCP gateway (`tools/call`) and the A2A endpoint (`message/send`,
 * `message/stream`). The call builds a run spec: the caller's principal,
 * resolved with its permissions, with the origin `person` (the request comes
 * from a person or from a program acting for one), and runs it with a
 * headless host (`services/run/RunService.js`). Prompt templating, variables,
 * model selection, tools and structured output are the app's; a call that needs approval and a
 * question to the user are refused, because nobody can answer. A caller
 * without resolved permissions, or one who may not open the app, is refused
 * before the model is called.
 *
 * @param {Object} params
 * @param {string} params.appId - App id; validated and resolved against the config cache
 * @param {Array<{role: string, content: string}>} params.messages - Conversation, last entry the user's message
 * @param {Object} [params.variables] - App variables for the prompt template
 * @param {Object} params.user - Acting user (req.user-like), used for permissions and the ledger
 * @param {string} [params.modelId] - Optional model override (checked against the app's models)
 * @param {string} [params.language] - Response language; defaults to the platform default
 * @param {string} [params.runId] - Caller's run id (parent in the ledger)
 * @param {number} [params.timeoutMs=60000] - Hard timeout for each model call
 * @param {number} [params.maxWallClockMs] - Deadline for the whole invocation
 * @param {AbortSignal} [params.abortSignal]
 * @param {(text: string) => void} [params.onTextDelta] - Streamed text fragments
 * @param {Array<Object>} [params.files] - Files the caller brought (see `inboundFiles.js`):
 *   ingested into the invocation's chat, attached to the last user message
 * @param {'mcp'|'a2a'} [params.origin='mcp'] - The caller: where the files came from, the run's
 *   caller and the origin of an audited refusal
 * @param {string} [params.chatId] - The chat the caller already stored files under (the message
 *   then carries them as `fileData`); `files` mint and use a chat of their own
 * @param {boolean} [params.includeUnpublished] - A content admin tries out an app that is not
 *   published yet (the switch-over comparison); the gateway callers never set it
 * @param {boolean} [params.promptTemplate=true] - Put the message into the app's prompt; `false`
 *   when it is complete as it is, like the message a start form renders
 * @returns {Promise<{text: string, result: Object}>} Assistant text ('' when none) and the raw
 *   result, which carries the `generatedFiles` and `images` the app produced
 * @throws {Error} Invalid input, unknown app, a refused caller, request preparation or provider
 *   failure (`err.code`)
 */
export async function invokeApp({
  appId,
  messages,
  variables = {},
  user,
  modelId,
  language,
  runId,
  timeoutMs = 60000,
  maxWallClockMs,
  abortSignal,
  onTextDelta,
  files = [],
  origin = 'mcp',
  chatId: callerChatId,
  includeUnpublished = false,
  promptTemplate = true
}) {
  const app = resolveInvokableApp(appId, includeUnpublished ? user : null);
  let list = Array.isArray(messages) ? messages : [];
  const last = list.at(-1);
  if (!last || last.role !== 'user' || typeof last.content !== 'string' || !last.content.trim()) {
    throw new Error("Missing required argument: 'message'");
  }

  // Files the caller brought join the invocation's own chat, so the app (and
  // the document skills it calls) read them like an upload.
  let chatId = typeof callerChatId === 'string' && callerChatId ? callerChatId : undefined;
  const effectiveRunId = runId || `mcp-${Date.now()}`;
  if (Array.isArray(files) && files.length > 0) {
    const { ingestInboundFiles, inboundChatId } = await import('./inboundFiles.js');
    chatId = inboundChatId(effectiveRunId);
    const ingested = await ingestInboundFiles({ files, chatId, user, origin, message: last });
    list = [...list.slice(0, -1), ingested.message];
  }

  // Inbound requests act for a person: the origin is `person`, and the
  // principal keeps the flags it has on the request. A caller without
  // resolved permissions is refused before anything runs.
  const resolved = requestRunContext(user, {
    // The caller's run id: the parent of this run in the ledger.
    parentRunId: effectiveRunId,
    budget: { timeoutMs, ...(maxWallClockMs ? { maxWallClockMs } : {}) }
  });
  if (!resolved.ok) {
    // No run starts, so the run service never sees the refusal: audit it here.
    auditRefusal({
      principal: user,
      resource: 'app',
      resourceId: app.id,
      code: resolved.code,
      origin: origin === 'a2a' ? 'a2a' : 'mcp',
      parentRunId: effectiveRunId,
      summary: `Refused to run app ${app.id}: ${resolved.message}`
    });
    const err = new Error(resolved.message);
    err.code = resolved.code;
    throw err;
  }
  const result = await runService.run(
    appRunSpec({
      context: resolved.context,
      appId: app.id, // trusted value from configCache, not user input
      messages: list,
      variables,
      modelId, // undefined → RequestBuilder picks app.preferredModel
      language: language || configCache.getPlatform()?.defaultLanguage || 'en',
      ...(chatId ? { chatId } : {}),
      signal: abortSignal,
      caller: origin === 'a2a' ? 'a2a' : 'mcp',
      includeUnpublished,
      promptTemplate
    }),
    new HeadlessHost({ onTextDelta })
  );

  if (result.status !== 'ok') {
    const err = new Error(result.error?.message || 'App invocation failed');
    err.code = result.error?.code || 'APP_INVOCATION_FAILED';
    throw err;
  }

  const text = result.finalMessage?.content || '';
  if (!text) {
    logger.warn('App invocation produced empty content', {
      component: 'McpAppInvoker',
      appId: app.id,
      modelId: result.model,
      finishReason: result.finishReason,
      toolCallCount: result.toolCalls?.length ?? 0
    });
  }
  return { text, result };
}

/**
 * Invoke an iHub app through the MCP gateway in **non-streaming** mode and
 * return the assistant text as a plain string.
 *
 * The iHub web UI drives apps via SSE streaming over `/api/chat`. MCP
 * `tools/call` is request-response, so we reuse `RequestBuilder` (which
 * already handles prompt templating, system prompt, variables, model
 * selection, API key resolution, and token budgeting) and run the turn
 * headlessly on the run service (`invokeApp`): tools execute server-side,
 * interactive tools are refused because no user can answer, and the model
 * calls go through `LLMClient` (throttling, retries, `LLMError` taxonomy, run
 * ledger).
 *
 * @param {Object} params
 * @param {string} params.appId - App id; validated against the configCache app list
 * @param {Object} params.args - MCP tool arguments. `message` is required, `modelId` is an
 *   optional override, every other key is passed to the app as a prompt variable
 * @param {Object} params.user - Acting user (req.user-like), used for permissions and the ledger
 * @param {string} [params.language] - Response language; defaults to the platform default
 * @param {number} [params.timeoutMs=60000] - Hard timeout for the model call
 * @param {AbortSignal} [params.abortSignal] - The client's cancellation of the call
 * @param {(outputs: {generatedFiles: Array<Object>, images: Array<Object>, provenance: (Object|null)}) => void} [params.onOutputs] -
 *   Receives the provenance object of the answer and the files and pictures the app produced (`{ id, name, mimeType, bytes, data }` /
 *   `{ mimeType, data, name? }`, `data` base64); the return value stays the text
 * @returns {Promise<string>} Assistant text ('' when the model produced none)
 * @throws {Error} Invalid input, unknown app, request preparation or provider failure (`err.code`)
 */
export async function invokeAppNonStreaming({
  appId,
  args,
  user,
  language,
  timeoutMs = 60000,
  abortSignal,
  onOutputs
}) {
  const message = args?.message;
  if (typeof message !== 'string' || !message.trim()) {
    // Validate the app first so an unknown app is reported as such even
    // without a message — but only after the id itself proved safe.
    resolveInvokableApp(appId);
    throw new Error("Missing required argument: 'message'");
  }

  // Optional model override. RequestBuilder checks it against the app's
  // allowed/compatible models and falls back to the preferred model if the
  // requested one is missing or incompatible, so an unknown id can't error.
  // RequestBuilder also enforces the caller's `permissions.models` here,
  // same as the chat route: a model outside the user's group allowlist
  // throws `modelAccessDeniedForUser` instead of silently substituting.
  const modelId =
    typeof args?.modelId === 'string' && args.modelId.trim() ? args.modelId.trim() : undefined;

  // The MCP tool surface treats every remaining non-reserved arg as an app
  // variable so the prompt template can interpolate ${var}.
  const variables = { ...args };
  delete variables.message;
  delete variables.modelId;

  // `files: [{ name, mimeType?, data (base64) | text }]` is the file input of
  // the tool, not a prompt variable (an app variable that happens to be named
  // `files` is a string and stays one).
  let files = [];
  if (Array.isArray(args?.files)) {
    const { normalizeMcpFiles } = await import('./inboundFiles.js');
    files = normalizeMcpFiles(args.files);
    delete variables.files;
  }

  const { text, result } = await invokeApp({
    appId,
    messages: [{ role: 'user', content: message }],
    variables,
    user,
    modelId,
    language,
    timeoutMs,
    files,
    origin: 'mcp',
    ...(abortSignal ? { abortSignal } : {})
  });
  if (typeof onOutputs === 'function') {
    onOutputs({
      generatedFiles: result?.generatedFiles || [],
      images: result?.images || [],
      provenance: result?.provenance || null
    });
  }
  return text;
}
