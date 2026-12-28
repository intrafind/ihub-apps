// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isRunnableWorkflow } from '../workflow/legacyInventory.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import configCache from '../../configCache.js';
import { MCP_SCOPES } from './scopes.js';
import { invokeApp } from './appInvoker.js';
import { toolRunner, workflowToolDef } from '../run/ToolRunner.js';
import { requestRunContext } from '../run/principalResolver.js';
import { isValidId } from '../../utils/pathSecurity.js';
import logger from '../../utils/logger.js';
import { userLogFields } from '../../telemetry/identity.js';
import { getLocalizedString } from '../../utils/localize.js';
import { getAppVersion } from '../../utils/versionHelper.js';
import { getA2aTaskStore, isFinalTaskState, taskStatus } from './a2aTaskStore.js';
import { workflowAnswerParts } from '../workflow/answerParts.js';
import { recordTextOutput } from '../provenance/turnProvenance.js';
import { ACCEPTED_TYPES } from '../projects/extractText.js';
import { GENERATED_FILE_MEDIA_TYPES } from '../../../shared/generatedFiles.js';
import { ARTIFACT_KINDS } from '../artifacts/artifactPolicy.js';
import {
  InboundFileError,
  filesFromA2aParts,
  inboundChatId,
  ingestInboundFiles
} from './inboundFiles.js';
import { withA2aTaskSpan } from '../../telemetry/traces.js';
import { productName, resolveUiText } from '../../utils/uiTextRefs.js';

/**
 * Agent-to-Agent (A2A) protocol handler.
 *
 * The A2A wire protocol is JSON-RPC 2.0 over HTTP, task-oriented: a client
 * sends a Message, the agent answers with a Task (or a Message) it can poll
 * and cancel, and a `contextId` groups the messages of one conversation. This
 * module implements A2A 0.3.0 for iHub:
 *
 *   - Agent Card (`buildAgentCard`, served at `/.well-known/agent-card.json`
 *     and the gateway-scoped paths by routes/mcpServer.js) and
 *     `agent/getAuthenticatedExtendedCard` — the skills are the apps and
 *     workflows the caller may use
 *   - `message/send`           – run a skill, return the finished Task (or the
 *                                submitted one when `configuration.blocking`
 *                                is false)
 *   - `message/stream`         – the same over SSE: Task, then
 *                                `status-update` / `artifact-update` events
 *   - `tasks/get`              – a task the caller created
 *   - `tasks/cancel`           – abort a running task
 *
 * Which iHub skill a message runs comes from, in order: the per-skill endpoint
 * the request was sent to (`/a2a/skills/<skillId>`), `metadata.skillId` on the
 * params or the message, the skill the message's `contextId` is bound to, the
 * administrator's default (`platform.mcpServer.a2a.defaultSkill`), and finally
 * the caller's only skill when there is exactly one.
 *
 * Auth + scope enforcement is handled by `mcpAuth`; this module assumes
 * `req.user` is populated and carries the relevant mcp:* scopes.
 */

export const A2A_PROTOCOL_VERSION = '0.3.0';

/** JSON-RPC and A2A-specific error codes (A2A specification §8). */
export const A2A_ERRORS = Object.freeze({
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  PUSH_NOT_SUPPORTED: -32003,
  UNSUPPORTED_OPERATION: -32004,
  CONTENT_TYPE_NOT_SUPPORTED: -32005,
  EXTENDED_CARD_NOT_CONFIGURED: -32007
});

/** Skill id prefixes: an A2A skill is an iHub app or a workflow. */
const APP_SKILL_PREFIX = 'app__';
const WORKFLOW_SKILL_PREFIX = 'workflow__';

/** Per-model-call timeout and whole-task deadline for A2A-driven apps. */
const A2A_MODEL_TIMEOUT_MS = 120_000;
const A2A_TASK_WALL_CLOCK_MS = 10 * 60 * 1000;

/** Largest message text accepted (characters). */
const MAX_MESSAGE_CHARS = 200_000;

/** The text a message that only carries files is answered with. */
const FILES_ONLY_TEXT = 'Please process the attached file(s).';

/** Most bytes of files one task returns as artifacts. */
const MAX_OUTPUT_FILE_BYTES = 20 * 1024 * 1024;

/**
 * Media types the agent reads: text, JSON and every document type the server
 * extracts (PDF, Office, OpenDocument, Markdown, CSV, …) — a `FilePart` of one
 * of these is ingested like an upload.
 */
export const A2A_INPUT_MODES = Object.freeze([
  ...new Set([
    'text/plain',
    'application/json',
    // `text/*` is accepted: the common text types are named for clients that
    // match modes literally
    'text/markdown',
    'text/csv',
    'text/html',
    'application/xml',
    ...ACCEPTED_TYPES.mimeTypes.filter(type => !type.endsWith('/*'))
  ])
]);

/** Media types the agent returns: text, JSON, generated files and pictures. */
export const A2A_OUTPUT_MODES = Object.freeze([
  ...new Set([
    'text/plain',
    'application/json',
    ...GENERATED_FILE_MEDIA_TYPES,
    ...(ARTIFACT_KINDS.get('image') || [])
  ])
]);

/** Workflows take files in; their answer is text or JSON. */
const WORKFLOW_OUTPUT_MODES = Object.freeze(['text/plain', 'application/json']);

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INTERNAL_ERROR = -32603;

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

// ---------------------------------------------------------------------------
// A2A 0.3 — skills, Agent Card, messages, tasks
// ---------------------------------------------------------------------------

/** An error a handler throws to answer with a specific JSON-RPC code. */
export class A2aError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function invalidParams(message) {
  return new A2aError(A2A_ERRORS.INVALID_PARAMS, message);
}

function userHasScope(user, scope) {
  return Array.isArray(user?.scopes) && user.scopes.includes(scope);
}

function permitted(set, id) {
  return set instanceof Set && (set.has('*') || set.has(id));
}

/**
 * Whether a skill id is well-formed: `app__<id>` or `workflow__<id>` with a
 * safe inner id. Path-traversal sequences and separators never get past this.
 * @param {unknown} skillId
 * @returns {{kind: 'app'|'workflow', id: string}|null}
 */
export function parseSkillId(skillId) {
  if (typeof skillId !== 'string' || skillId.length > 200) return null;
  if (path.basename(skillId) !== skillId) return null;
  let kind;
  let id;
  if (skillId.startsWith(APP_SKILL_PREFIX)) {
    kind = 'app';
    id = skillId.slice(APP_SKILL_PREFIX.length);
  } else if (skillId.startsWith(WORKFLOW_SKILL_PREFIX)) {
    kind = 'workflow';
    id = skillId.slice(WORKFLOW_SKILL_PREFIX.length);
  } else {
    return null;
  }
  if (path.basename(id) !== id || !isValidId(id)) return null;
  return { kind, id };
}

/**
 * The app skills the caller may run: the gateway exposes apps, the token
 * carries `mcp:apps:invoke`, and the caller's groups grant the app.
 */
function appSkillsFor(user, platform, language) {
  const expose = platform?.mcpServer?.expose || {};
  if (!expose.apps || !userHasScope(user, MCP_SCOPES.APPS_INVOKE)) return [];
  const { data: apps = [] } = configCache.getApps();
  const allowed = user?.permissions?.apps;
  const skills = [];
  for (const app of apps) {
    if (app.enabled === false || !permitted(allowed, app.id)) continue;
    // Only chat apps answer a message; a redaction, redirect or iframe app is a page.
    if (app.type && app.type !== 'chat') continue;
    const examples = (Array.isArray(app.starterPrompts) ? app.starterPrompts : [])
      .map(p => getLocalizedString(p?.message, language))
      .filter(text => typeof text === 'string' && text.trim())
      .slice(0, 5);
    skills.push({
      id: `${APP_SKILL_PREFIX}${app.id}`,
      name: getLocalizedString(app.name, language) || app.id,
      description:
        getLocalizedString(app.description, language) ||
        getLocalizedString(app.name, language) ||
        app.id,
      tags: ['app'],
      ...(examples.length ? { examples } : {}),
      inputModes: [...A2A_INPUT_MODES],
      outputModes: [...A2A_OUTPUT_MODES],
      _kind: 'app',
      _id: app.id
    });
  }
  return skills;
}

/**
 * The workflow skills the caller may run: exposed, `mcp:workflows:run`,
 * chat integration on, and the caller's groups grant the workflow.
 */
function workflowSkillsFor(user, platform, language) {
  const expose = platform?.mcpServer?.expose || {};
  if (!expose.workflows || !userHasScope(user, MCP_SCOPES.WORKFLOWS_RUN)) return [];
  const { data: workflows = [] } = configCache.getWorkflows(true);
  const allowed = user?.permissions?.workflows;
  const skills = [];
  for (const wf of workflows) {
    if (!isRunnableWorkflow(wf) || !wf.chatIntegration?.enabled) continue;
    if (!permitted(allowed, wf.id)) continue;
    skills.push({
      id: `${WORKFLOW_SKILL_PREFIX}${wf.id}`,
      name: getLocalizedString(wf.name, language) || wf.id,
      description:
        getLocalizedString(wf.chatIntegration?.toolDescription, language) ||
        getLocalizedString(wf.description, language) ||
        wf.id,
      tags: ['workflow'],
      inputModes: [...A2A_INPUT_MODES],
      outputModes: [...WORKFLOW_OUTPUT_MODES],
      _kind: 'workflow',
      _id: wf.id
    });
  }
  return skills;
}

/**
 * The A2A skills (apps and workflows) the caller may use, resolved against the
 * gateway's exposure settings, the token's scopes and the caller's groups.
 *
 * @param {Object} user - Authenticated caller (`req.user`)
 * @param {Object} platform - Platform config
 * @param {Object} [options]
 * @param {string} [options.language]
 * @returns {Array<Object>} Skills with internal `_kind`/`_id` markers
 */
export function listA2aSkills(user, platform, { language } = {}) {
  const lang = language || platform?.defaultLanguage || 'en';
  return [...appSkillsFor(user, platform, lang), ...workflowSkillsFor(user, platform, lang)];
}

/** Strip the internal markers off a skill before it leaves the server. */
function publicSkill(skill) {
  const { _kind: _k, _id: _i, ...rest } = skill;
  return rest;
}

/** The product name shown on the Agent Card. */
function agentName() {
  const ui = configCache.getUI?.();
  // The shipped title is `$t(product.name)`: resolved, never sent as a reference.
  return resolveUiText(ui?.data?.title ?? ui?.title, 'en', productName('en'));
}

/**
 * Build the Agent Card (A2A 0.3.0 `AgentCard`).
 *
 * Without a caller the card is public: it names the endpoint, the protocol
 * version, the capabilities and how to authenticate, and lists no skills — a
 * client fetches `agent/getAuthenticatedExtendedCard` (or the card again with
 * credentials) to see the skills its token gives it.
 *
 * @param {Object} params
 * @param {string} params.baseUrl - Public base URL of this iHub (no trailing slash)
 * @param {Object} params.platform - Platform config
 * @param {Object} [params.user] - Authenticated caller; skills are listed for them
 * @param {string} [params.skillId] - Per-skill card: the endpoint is bound to this skill
 * @param {string} [params.language]
 * @returns {Object} AgentCard
 * @throws {A2aError} INVALID_PARAMS when `skillId` is unknown to the caller
 */
export function buildAgentCard({ baseUrl, platform, user = null, skillId = null, language }) {
  const issuer =
    platform?.oauth?.issuer && String(platform.oauth.issuer).startsWith('http')
      ? String(platform.oauth.issuer).replace(/\/$/, '')
      : baseUrl;
  const scopes = {
    [MCP_SCOPES.APPS_INVOKE]: 'Run iHub apps',
    [MCP_SCOPES.WORKFLOWS_RUN]: 'Run iHub workflows'
  };
  let skills = user ? listA2aSkills(user, platform, { language }) : [];
  if (skillId) {
    if (!parseSkillId(skillId)) throw invalidParams(`Invalid skill id: ${skillId}`);
    if (user) {
      skills = skills.filter(skill => skill.id === skillId);
      if (skills.length === 0) throw invalidParams(`Unknown skill: ${skillId}`);
    }
  }
  const skillPath = skillId ? `/a2a/skills/${encodeURIComponent(skillId)}` : '/a2a';
  const name = agentName();
  const one = skillId && skills[0];
  return {
    name: one ? `${name} — ${one.name}` : name,
    description: one
      ? one.description
      : `${name} exposed as an A2A agent: its apps and workflows are the agent's skills. Pass metadata.skillId on a message to choose one, or use a per-skill endpoint.`,
    url: `${baseUrl}${skillPath}`,
    preferredTransport: 'JSONRPC',
    protocolVersion: A2A_PROTOCOL_VERSION,
    version: getAppVersion(),
    provider: { organization: name, url: baseUrl },
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: [...A2A_INPUT_MODES],
    defaultOutputModes: [...A2A_OUTPUT_MODES],
    securitySchemes: {
      oauth2: {
        type: 'oauth2',
        description:
          "iHub's OAuth 2.0 authorization server (authorization code with PKCE for users, client credentials for services)",
        oauth2MetadataUrl: `${issuer}/.well-known/oauth-authorization-server`,
        flows: {
          authorizationCode: {
            authorizationUrl: `${issuer}/api/oauth/authorize`,
            tokenUrl: `${issuer}/api/oauth/token`,
            refreshUrl: `${issuer}/api/oauth/token`,
            scopes
          },
          clientCredentials: { tokenUrl: `${issuer}/api/oauth/token`, scopes }
        }
      },
      bearer: {
        type: 'http',
        scheme: 'bearer',
        description: 'An iHub personal API key or OAuth access token'
      },
      apiKey: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
        description: 'An iHub personal API key'
      }
    },
    security: [{ oauth2: Object.keys(scopes) }, { bearer: [] }, { apiKey: [] }],
    supportsAuthenticatedExtendedCard: true,
    skills: skills.map(publicSkill)
  };
}

// ── messages ────────────────────────────────────────────────────────────────

/** The text of a message: its text parts, joined. */
function messageText(message) {
  return (message.parts || [])
    .filter(part => part?.kind === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n')
    .trim();
}

/** The structured data of a message: its data parts, merged in order. */
function messageData(message) {
  const out = {};
  for (const part of message.parts || []) {
    if (part?.kind === 'data' && part.data && typeof part.data === 'object') {
      Object.assign(out, part.data);
    }
  }
  return out;
}

/** A file part as the task stores it: its name and type, not its content. */
function redactFilePart(part) {
  if (part?.kind !== 'file') return part;
  const { name, mimeType } = part.file && typeof part.file === 'object' ? part.file : {};
  return {
    kind: 'file',
    file: {
      ...(typeof name === 'string' ? { name } : {}),
      ...(typeof mimeType === 'string' ? { mimeType } : {})
    }
  };
}

/** The JSON-RPC error of a file that cannot be taken. */
function inboundFileError(error) {
  if (!(error instanceof InboundFileError)) return error;
  if (error.code === 'UNSUPPORTED_TYPE') {
    return new A2aError(A2A_ERRORS.CONTENT_TYPE_NOT_SUPPORTED, error.message);
  }
  if (error.code === 'STORAGE_UNAVAILABLE') {
    return new A2aError(A2A_ERRORS.INTERNAL, error.message);
  }
  return invalidParams(error.message);
}

/** Whether a media type is one of the client's `acceptedOutputModes` (none listed: every one). */
function accepts(modes, mimeType) {
  if (!Array.isArray(modes) || modes.length === 0) return true;
  return modes.some(
    mode =>
      typeof mode === 'string' &&
      (mode === '*/*' ||
        mode.toLowerCase() === mimeType ||
        (mode.endsWith('/*') && mimeType.startsWith(mode.slice(0, -1).toLowerCase())))
  );
}

/**
 * The artifacts for the files and pictures an app produced: one artifact per
 * file with a `FilePart` (`{ kind: 'file', file: { name, mimeType, bytes } }`,
 * bytes base64). Types the client did not accept and files past the size
 * budget are left out and named in `omitted`.
 *
 * @param {{generatedFiles?: Array<Object>, images?: Array<Object>}|null} outputs
 * @param {string[]|undefined} acceptedOutputModes
 * @returns {{artifacts: Array<Object>, omitted: string[]}}
 */
export function fileArtifactsOf(outputs, acceptedOutputModes) {
  const artifacts = [];
  const omitted = [];
  let total = 0;
  const entries = [
    ...(outputs?.generatedFiles || []).map(file => ({
      name: file.name,
      mimeType: file.mimeType,
      data: file.data
    })),
    ...(outputs?.images || []).map((image, index) => ({
      name: image.name || `image-${index + 1}.${String(image.mimeType).split('/')[1] || 'png'}`,
      mimeType: image.mimeType,
      data: image.data,
      provenance: image.provenance
    }))
  ];
  for (const entry of entries) {
    if (!entry.data || !entry.mimeType) continue;
    const name = String(entry.name || 'file');
    const bytes = Buffer.byteLength(entry.data, 'base64');
    if (!accepts(acceptedOutputModes, String(entry.mimeType).toLowerCase())) {
      omitted.push(name);
      continue;
    }
    if (total + bytes > MAX_OUTPUT_FILE_BYTES) {
      omitted.push(name);
      continue;
    }
    total += bytes;
    artifacts.push({
      artifactId: randomUUID(),
      name,
      parts: [{ kind: 'file', file: { name, mimeType: entry.mimeType, bytes: entry.data } }],
      // The generated picture's provenance (EU AI Act Art. 50(2), #3328).
      ...(entry.provenance?.outputId
        ? {
            metadata: {
              provenance: {
                output_id: entry.provenance.outputId,
                content_hash: {
                  alg: 'sha-256',
                  normalization: 'none',
                  value: entry.provenance.contentHash
                }
              }
            }
          }
        : {})
    });
  }
  return { artifacts, omitted };
}

/**
 * Validate the incoming A2A Message and normalise it for storage.
 * @throws {A2aError}
 */
function normalizeIncomingMessage(params) {
  if (!params || typeof params !== 'object') throw invalidParams('params required');
  const message = params.message;
  if (!message || typeof message !== 'object') throw invalidParams('message required');
  if (message.role !== undefined && message.role !== 'user') {
    throw invalidParams("message.role must be 'user'");
  }
  if (!Array.isArray(message.parts) || message.parts.length === 0) {
    throw invalidParams('message.parts must be a non-empty array');
  }
  for (const part of message.parts) {
    if (!part || typeof part !== 'object') throw invalidParams('Invalid message part');
    if (part.kind !== 'text' && part.kind !== 'data' && part.kind !== 'file') {
      throw invalidParams(`Unsupported part kind: ${String(part.kind)}`);
    }
  }
  const fileParts = message.parts.filter(part => part.kind === 'file');
  // A message that only carries files is a request to work with them.
  const text = messageText(message) || (fileParts.length > 0 ? FILES_ONLY_TEXT : '');
  if (!text) throw invalidParams('message has no text');
  if (text.length > MAX_MESSAGE_CHARS) throw invalidParams('message text too long');
  for (const key of ['contextId', 'taskId', 'messageId']) {
    const value = message[key];
    if (value !== undefined && (typeof value !== 'string' || !value || value.length > 200)) {
      throw invalidParams(`message.${key} must be a non-empty string`);
    }
    if (typeof value === 'string' && !isValidId(value)) {
      throw invalidParams(`message.${key} contains unsupported characters`);
    }
  }
  return {
    text,
    data: messageData(message),
    fileParts,
    stored: {
      kind: 'message',
      role: 'user',
      messageId: message.messageId || randomUUID(),
      // The task keeps which files came, never what is in them.
      parts: message.parts.map(redactFilePart),
      ...(message.contextId ? { contextId: message.contextId } : {}),
      ...(message.taskId ? { taskId: message.taskId } : {}),
      ...(message.metadata && typeof message.metadata === 'object'
        ? { metadata: message.metadata }
        : {})
    }
  };
}

/**
 * Decide which skill a message runs (see the module doc for the order) and
 * check that the caller may use it.
 *
 * @returns {Object} The resolved skill (with `_kind`/`_id`)
 * @throws {A2aError}
 */
function resolveSkill({ params, message, context, fixedSkillId, user, platform }) {
  const explicit = params.metadata?.skillId ?? message.metadata?.skillId;
  if (explicit !== undefined && typeof explicit !== 'string') {
    throw invalidParams('metadata.skillId must be a string');
  }
  if (fixedSkillId && explicit && explicit !== fixedSkillId) {
    throw invalidParams(
      `This endpoint runs skill ${fixedSkillId}; metadata.skillId ${explicit} does not match`
    );
  }
  const skills = listA2aSkills(user, platform);
  const configured = platform?.mcpServer?.a2a?.defaultSkill;
  const wanted =
    fixedSkillId ||
    explicit ||
    context?.skillId ||
    (typeof configured === 'string' && configured) ||
    (skills.length === 1 ? skills[0].id : null);
  if (!wanted) {
    throw invalidParams(
      skills.length === 0
        ? 'No skill available to this caller'
        : 'No skill selected: pass metadata.skillId (see the Agent Card for your skills) or ask the administrator to configure a default skill'
    );
  }
  if (!parseSkillId(wanted)) throw invalidParams(`Invalid skill id: ${wanted}`);
  const skill = skills.find(entry => entry.id === wanted);
  if (!skill) {
    throw invalidParams(
      `Unknown skill: ${wanted}. Fetch the Agent Card for the skills available to you`
    );
  }
  return skill;
}

/** History of a context as chat messages for an app. */
function contextMessages(context) {
  const out = [];
  for (const message of context?.history || []) {
    const text = messageText(message);
    if (!text) continue;
    out.push({ role: message.role === 'agent' ? 'assistant' : 'user', content: text });
  }
  return out;
}

/** A Task as returned to the client, with its history trimmed as requested. */
function presentTask(task, historyLength) {
  if (!task) return task;
  const out = { ...task };
  if (Number.isInteger(historyLength) && historyLength >= 0) {
    out.history = historyLength === 0 ? [] : (task.history || []).slice(-historyLength);
  }
  return out;
}

function agentMessage(text, { contextId, taskId }) {
  return {
    kind: 'message',
    role: 'agent',
    messageId: randomUUID(),
    parts: [{ kind: 'text', text }],
    contextId,
    taskId
  };
}

function isAbort(error) {
  return (
    error?.name === 'AbortError' ||
    /abort|cancel/i.test(String(error?.message || '')) ||
    error?.code === 'ABORT_ERR'
  );
}

/**
 * Run a task inside its span (`a2a.task {kind}`); see {@link runTaskTraced}.
 *
 * @param {Object} params - As for `runTaskTraced`
 * @returns {Promise<*>}
 */
function runTask(params) {
  return withA2aTaskSpan(
    {
      skillKind: params?.skill?._kind,
      skillId: params?.skill?._id,
      stream: typeof params?.emit === 'function',
      userId: params?.user?.id
    },
    () => runTaskTraced(params)
  );
}

/**
 * Run the skill for a task and drive the task through its states, emitting
 * A2A streaming events on the way when `emit` is given.
 */
async function runTaskTraced({
  task,
  skill,
  text,
  data,
  inbound = null,
  acceptedOutputModes,
  userMessage,
  user,
  platform,
  store,
  emit
}) {
  const controller = new AbortController();
  store.registerRun(task.id, controller);
  const language = platform?.defaultLanguage || 'en';
  const { contextId } = task;
  const artifactId = randomUUID();
  let streamed = '';

  const send = event => {
    if (typeof emit === 'function') emit(event);
  };

  await store.setStatus(task.id, 'working');
  send({
    kind: 'status-update',
    taskId: task.id,
    contextId,
    status: taskStatus('working'),
    final: false
  });

  let finalState = 'completed';
  let statusMessage = null;
  try {
    let answer;
    // A workflow's JSON answer, as a `data` part next to its text
    let answerData = null;
    // Files and pictures the skill produced, returned as `FilePart` artifacts
    let outputs = null;
    // Provenance of the answer (EU AI Act Art. 50(2)), set by the branch below.
    let provenance = null;
    if (skill._kind === 'app') {
      const history = contextMessages(await store.getContext(contextId, user.id));
      const { text: result, result: run } = await invokeApp({
        appId: skill._id,
        // The user's message carries the files the caller sent as `fileData`
        messages: [...history, inbound?.message || { role: 'user', content: text }],
        variables: data,
        user,
        language,
        runId: `a2a-${task.id}`,
        // The caller of the run and the origin of its audited refusals.
        origin: 'a2a',
        ...(inbound?.chatId ? { chatId: inbound.chatId } : {}),
        timeoutMs: A2A_MODEL_TIMEOUT_MS,
        maxWallClockMs: A2A_TASK_WALL_CLOCK_MS,
        abortSignal: controller.signal,
        onTextDelta: emit
          ? delta => {
              send({
                kind: 'artifact-update',
                taskId: task.id,
                contextId,
                artifact: { artifactId, name: 'response', parts: [{ kind: 'text', text: delta }] },
                append: streamed.length > 0,
                lastChunk: false
              });
              streamed += delta;
            }
          : undefined
      });
      answer = result;
      provenance = run?.provenance || null;
      outputs = { generatedFiles: run?.generatedFiles || [], images: run?.images || [] };
    } else {
      const toolDef = workflowToolDef(skill._id);
      // The task may run the workflow its skill names, and nothing else; a
      // caller without resolved permissions runs nothing.
      const run = requestRunContext(user, { toolGrant: [toolDef.id] });
      if (!run.ok) throw new A2aError(A2A_ERRORS.INTERNAL, run.message);
      const output = await toolRunner.execute(null, {
        toolId: toolDef.id,
        toolDef,
        args: { input: text, ...data },
        toolContext: {
          origin: 'a2a',
          // The agent starts the workflow by name, as a person does on the
          // workflow page: no tool approval.
          approval: 'caller',
          argsFrom: 'caller',
          run: run.context,
          principal: user,
          chatId: inbound?.chatId || `a2a-${task.id}`,
          language,
          fileData: inbound?.fileData?.length ? inbound.fileData : undefined
        }
      });
      // The answer and nothing else: text as text, JSON as a `data` part
      // (with the same JSON written out as text for a client that reads
      // only text). A run that did not finish with an answer fails the task.
      const parts = workflowAnswerParts(output);
      if (!parts.ok) throw new Error(parts.error);
      answer = parts.text;
      answerData = parts.json;
      provenance = await recordTextOutput({
        text: answer,
        model: { id: `workflow:${skill._id}` },
        user
      });
    }
    if (controller.signal.aborted) throw new A2aError(A2A_ERRORS.INTERNAL, 'Task cancelled');

    const { artifacts: fileArtifacts, omitted } = fileArtifactsOf(outputs, acceptedOutputModes);
    if (omitted.length > 0) {
      logger.info('A2A task files left out of the artifacts', {
        component: 'A2A',
        taskId: task.id,
        omitted: omitted.length
      });
    }

    const artifact = {
      artifactId,
      name: 'response',
      parts: [
        { kind: 'text', text: answer },
        ...(answerData ? [{ kind: 'data', data: answerData }] : [])
      ],
      ...(provenance ? { metadata: { provenance } } : {})
    };
    // Streamed fragments came from every model step; the artifact is the
    // final answer. When they differ, the last event replaces what was
    // streamed (append: false); otherwise it just closes the artifact.
    if (streamed === answer) {
      send({
        kind: 'artifact-update',
        taskId: task.id,
        contextId,
        artifact: {
          artifactId,
          name: 'response',
          parts: [],
          ...(provenance ? { metadata: { provenance } } : {})
        },
        append: true,
        lastChunk: true
      });
    } else {
      send({
        kind: 'artifact-update',
        taskId: task.id,
        contextId,
        artifact,
        append: false,
        lastChunk: true
      });
    }
    for (const fileArtifact of fileArtifacts) {
      send({
        kind: 'artifact-update',
        taskId: task.id,
        contextId,
        artifact: fileArtifact,
        append: false,
        lastChunk: true
      });
    }
    statusMessage = agentMessage(answer, { contextId, taskId: task.id });
    await store.setArtifact(task.id, artifact);
    // The final Task carries the provenance object in `metadata.provenance`.
    if (provenance) {
      await store.updateTask(task.id, t => {
        if (isFinalTaskState(t.status?.state)) return false;
        t.metadata = { ...(t.metadata || {}), provenance };
      });
    }
    for (const fileArtifact of fileArtifacts) await store.setArtifact(task.id, fileArtifact);
    const updated = await store.setStatus(task.id, 'completed', statusMessage);
    finalState = updated?.status?.state || 'completed';
    // No task any more (its owner was deleted meanwhile): no conversation to continue either.
    if (updated && finalState === 'completed') {
      await store.appendToContext({
        contextId,
        ownerId: user.id,
        skillId: skill.id,
        messages: [userMessage, statusMessage]
      });
    }
  } catch (error) {
    const cancelled = controller.signal.aborted || isAbort(error);
    finalState = cancelled ? 'canceled' : 'failed';
    logger.warn('A2A task failed', {
      component: 'A2A',
      taskId: task.id,
      skillId: skill.id,
      ...userLogFields(user.id),
      state: finalState,
      error: error.message
    });
    statusMessage = cancelled
      ? null
      : agentMessage(`Task failed: ${error.message || 'unknown error'}`, {
          contextId,
          taskId: task.id
        });
    const updated = await store.setStatus(task.id, finalState, statusMessage || undefined);
    finalState = updated?.status?.state || finalState;
  } finally {
    store.releaseRun(task.id);
  }
  const finalTask = await store.getTask(task.id, user.id);
  send({
    kind: 'status-update',
    taskId: task.id,
    contextId,
    status: finalTask?.status || taskStatus(finalState, statusMessage || undefined),
    final: true
  });
  return finalTask;
}

/**
 * `message/send` and `message/stream`. With `emit`, events are streamed and
 * the returned promise resolves when the task is final; without it the
 * finished Task is returned (or the submitted one when non-blocking).
 */
async function handleMessage(params, { user, platform, fixedSkillId, store, emit }) {
  const { text, data, stored, fileParts } = normalizeIncomingMessage(params);
  const configuration =
    params.configuration && typeof params.configuration === 'object' ? params.configuration : {};
  if (configuration.pushNotificationConfig) {
    throw new A2aError(A2A_ERRORS.PUSH_NOT_SUPPORTED, 'Push notifications are not supported');
  }
  if (stored.taskId) {
    const existing = await store.getTask(stored.taskId, user.id);
    if (!existing)
      throw new A2aError(A2A_ERRORS.TASK_NOT_FOUND, `Task not found: ${stored.taskId}`);
    throw invalidParams(
      `Task ${stored.taskId} is ${existing.status?.state} and does not accept further messages; start a new task in the same contextId instead`
    );
  }
  const context = stored.contextId ? await store.getContext(stored.contextId, user.id) : null;
  const skill = resolveSkill({ params, message: stored, context, fixedSkillId, user, platform });

  // The message's files are taken before a task exists: a file that cannot be
  // read answers the request with an error instead of starting a task that
  // fails.
  let inbound = null;
  if (fileParts.length > 0) {
    try {
      const files = await filesFromA2aParts(fileParts);
      const chatId = inboundChatId(`a2a-${randomUUID()}`);
      const ingested = await ingestInboundFiles({
        files,
        chatId,
        user,
        origin: 'a2a',
        message: { role: 'user', content: text }
      });
      inbound = { chatId, message: ingested.message, fileData: ingested.fileData };
    } catch (error) {
      throw inboundFileError(error);
    }
  }

  const task = await store.createTask({
    ownerId: user.id,
    skillId: skill.id,
    contextId: stored.contextId,
    message: stored
  });
  const userMessage = { ...stored, contextId: task.contextId, taskId: task.id };
  await store.updateTask(task.id, t => {
    t.history = [userMessage];
  });

  logger.info('A2A task created', {
    component: 'A2A',
    taskId: task.id,
    contextId: task.contextId,
    skillId: skill.id,
    ...userLogFields(user.id),
    streaming: typeof emit === 'function',
    blocking: configuration.blocking !== false
  });

  const run = () =>
    runTask({
      task: { ...task, history: [userMessage] },
      skill,
      text,
      data,
      inbound,
      acceptedOutputModes: configuration.acceptedOutputModes,
      userMessage,
      user,
      platform,
      store,
      emit
    });

  if (typeof emit === 'function') {
    emit({ ...task, history: [userMessage] });
    await run();
    return null;
  }
  if (configuration.blocking === false) {
    run().catch(error =>
      logger.error('A2A background task crashed', {
        component: 'A2A',
        taskId: task.id,
        error: error.message
      })
    );
    return presentTask({ ...task, history: [userMessage] }, configuration.historyLength);
  }
  const finished = await run();
  return presentTask(finished || task, configuration.historyLength);
}

async function handleTasksGet(params, { user, store }) {
  const id = params?.id;
  if (typeof id !== 'string' || !id) throw invalidParams('id required');
  const task = await store.getTask(id, user.id);
  if (!task) throw new A2aError(A2A_ERRORS.TASK_NOT_FOUND, `Task not found: ${id}`);
  return presentTask(task, params.historyLength);
}

async function handleTasksCancel(params, { user, store }) {
  const id = params?.id;
  if (typeof id !== 'string' || !id) throw invalidParams('id required');
  const { task, cancelable } = await store.cancelTask(id, user.id);
  if (!task) throw new A2aError(A2A_ERRORS.TASK_NOT_FOUND, `Task not found: ${id}`);
  if (!cancelable) {
    throw new A2aError(
      A2A_ERRORS.TASK_NOT_CANCELABLE,
      `Task ${id} is already ${task.status?.state}`
    );
  }
  return task;
}

/**
 * Dispatch a single JSON-RPC request. Returns a JSON-RPC response object
 * (with either `result` or `error`), or — for `message/stream` with a
 * `stream` callback — `null` after every event was handed to `stream`.
 *
 * @param {Object} message - JSON-RPC request
 * @param {Object} context
 * @param {Object} context.user - Authenticated caller
 * @param {Object} context.platform - Platform config
 * @param {string} [context.baseUrl] - Public base URL (Agent Card)
 * @param {string} [context.fixedSkillId] - Skill the endpoint is bound to (`/a2a/skills/<id>`)
 * @param {(event: Object) => void} [context.stream] - Receives `message/stream` events, each
 *   already wrapped as a JSON-RPC response; without it `message/stream` is refused
 * @param {import('./a2aTaskStore.js').A2aTaskStore} [context.store]
 * @returns {Promise<Object|null>}
 */
export async function dispatchA2A(
  message,
  { user, platform, baseUrl, fixedSkillId, stream, store }
) {
  if (!message || typeof message !== 'object') {
    return rpcError(null, JSONRPC_PARSE_ERROR, 'Invalid JSON-RPC message');
  }
  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return rpcError(message.id, JSONRPC_INVALID_REQUEST, 'Not a JSON-RPC 2.0 request');
  }
  const taskStore = store || getA2aTaskStore();
  const ctx = { user, platform, baseUrl, fixedSkillId, store: taskStore };

  try {
    let handler;
    switch (message.method) {
      case 'message/send':
        handler = handleMessage;
        break;
      case 'message/stream': {
        if (typeof stream !== 'function') {
          return rpcError(
            message.id,
            JSONRPC_INVALID_REQUEST,
            'message/stream needs a streaming response (Accept: text/event-stream) and cannot be batched'
          );
        }
        await handleMessage(message.params, {
          ...ctx,
          emit: event => stream(rpcResult(message.id, event))
        });
        return null;
      }
      case 'tasks/get':
        handler = handleTasksGet;
        break;
      case 'tasks/cancel':
        handler = handleTasksCancel;
        break;
      case 'agent/getAuthenticatedExtendedCard':
        handler = () =>
          buildAgentCard({
            baseUrl: baseUrl || '',
            platform,
            user,
            skillId: fixedSkillId || null,
            language: platform?.defaultLanguage
          });
        break;
      case 'tasks/resubscribe':
      case 'tasks/pushNotificationConfig/set':
      case 'tasks/pushNotificationConfig/get':
      case 'tasks/pushNotificationConfig/list':
      case 'tasks/pushNotificationConfig/delete':
        return rpcError(
          message.id,
          message.method === 'tasks/resubscribe'
            ? A2A_ERRORS.UNSUPPORTED_OPERATION
            : A2A_ERRORS.PUSH_NOT_SUPPORTED,
          `${message.method} is not supported`
        );
      default:
        return rpcError(
          message.id,
          JSONRPC_METHOD_NOT_FOUND,
          `Method not found: ${message.method}`
        );
    }

    const result = await handler(message.params, ctx);
    return rpcResult(message.id, result);
  } catch (err) {
    if (err instanceof A2aError) {
      return rpcError(message.id, err.code, err.message, err.data);
    }
    logger.error('A2A dispatch error', {
      component: 'A2A',
      method: message.method,
      error: err.message
    });
    return rpcError(message.id, JSONRPC_INTERNAL_ERROR, err.message || 'internal error');
  }
}
