// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One runner per harness. Each gives the same task (words and files) to its product
 * and returns the same record: the answer, the files it made, what it did step by
 * step (`thought`, `text`, `call`, `result`), tokens and seconds.
 *
 * - `claude` - Claude Code without a terminal (`claude -p`)
 * - `agy` - Google's command line (Antigravity) without a terminal (`agy -p`)
 * - `bare` - the model alone: one call, no instructions, no tools, files as text. It goes
 *   through the plain model endpoint of a started iHub, which adds nothing to the messages
 *   and keeps the provider's key where it is stored. What a harness adds is measured against it.
 * - `ihub` - a chat in an iHub that `start-ihub.mjs` started, over its public API
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DEMO_ADMIN } from '../../config/demo-credentials.mjs';
import { readOutput } from './outputs.mjs';

const MAX_RESULT_CHARS = 20_000;
const MAX_FILE_BYTES = 20_000_000;
const cut = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)} […]` : text;
};

/** The words both command lines and iHub get: the prompt, and the names of the files. */
export function promptOf(task) {
  if (task.files.length === 0) return task.prompt;
  const names = task.files.map(file => file.name).join(', ');
  return `${task.prompt}\n\n${task.language === 'de' ? 'Dateien' : 'Files'}: ${names}`;
}

/**
 * What a command line gets of the environment: what it needs to start, to reach the
 * network and to sign in to its own provider. A task may run any command in it, so no
 * other key of this machine goes along.
 */
const PASSED_ON =
  /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_.*|TERM|TMPDIR|XDG_.*|(?:https?|no)_proxy|.*_CA_CERTS|SSL_CERT_.*)$/i;
/** Only Claude Code gets these: `agy` signs in with its own files. */
const ANTHROPIC =
  /^(?:CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL))$/i;
export const environmentOf = (command, from = process.env) =>
  Object.fromEntries(
    Object.entries(from).filter(
      ([name]) => PASSED_ON.test(name) || (command === 'claude' && ANTHROPIC.test(name))
    )
  );

/** Runs a command in `cwd`; every line of its output that is JSON, its error text and exit code. */
function runJsonLines(command, args, { cwd, timeoutMs }) {
  return new Promise(resolve => {
    const child = spawn(command, args, {
      cwd,
      env: environmentOf(command),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.on('data', data => (out += data));
    child.stderr.on('data', data => (err += data));
    const end = code => {
      clearTimeout(timer);
      const lines = out.split('\n').flatMap(line => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      resolve({ lines, err: err.slice(-2000), code, timedOut });
    };
    child.on('error', error => {
      err += error.message;
      end(-1);
    });
    child.on('close', end);
  });
}

/** A new folder with the files of the task. */
function makeFolder(task) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-task-'));
  for (const file of task.files) fs.writeFileSync(path.join(folder, file.name), file.content);
  return folder;
}

/** The files a command line left behind that it was not given. */
async function newFiles(folder, task, keepIn) {
  const given = new Map(task.files.map(file => [file.name, file.content]));
  const found = [];
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const name = path.relative(folder, full);
    if (/(^|\/)(node_modules|\.[^/]+|__pycache__|venv)(\/|$)/.test(name)) continue;
    const { size } = fs.statSync(full);
    if (size > MAX_FILE_BYTES) {
      // Something it downloaded to work with (a model, an archive), not a result.
      found.push({ name, bytes: size, text: '' });
      continue;
    }
    const buffer = fs.readFileSync(full);
    if (given.get(name) === buffer.toString('utf8')) continue;
    found.push(await readOutput(name, buffer));
    fs.mkdirSync(path.dirname(path.join(keepIn, name)), { recursive: true });
    fs.writeFileSync(path.join(keepIn, name), buffer);
  }
  return found;
}

/** What a person has in Claude Code on any computer; nothing of the environment it runs in. */
const CLAUDE_TOOLS = 'Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,Task,Skill,TodoWrite';

export async function runClaude(task, { model, timeoutMs, keepIn }) {
  const folder = makeFolder(task);
  const started = Date.now();
  const { lines, err, code, timedOut } = await runJsonLines(
    'claude',
    [
      '-p',
      promptOf(task),
      '--model',
      model,
      '--output-format',
      'stream-json',
      '--verbose',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      // Without the first the thoughts come back empty. What comes is a summary, not every
      // word. The rest keeps the commands and the file tools inside the task's folder.
      '--settings',
      '{"showThinkingSummaries":true,"sandbox":{"enabled":true,"failIfUnavailable":true,"allowUnsandboxedCommands":false},"permissions":{"blockReadsOutsideWorkingDirectories":true}}',
      '--permission-mode',
      'acceptEdits',
      '--tools',
      CLAUDE_TOOLS,
      '--allowedTools',
      CLAUDE_TOOLS
    ],
    { cwd: folder, timeoutMs }
  );
  const steps = [];
  const seen = new Set();
  const usage = { input: 0, cached: 0, output: 0 };
  for (const line of lines) {
    if (line.type !== 'assistant' && line.type !== 'user') continue;
    const content = Array.isArray(line.message?.content) ? line.message.content : [];
    for (const part of content) {
      if (part.type === 'thinking') steps.push({ kind: 'thought', text: part.thinking });
      if (part.type === 'text' && line.type === 'assistant')
        steps.push({ kind: 'text', text: part.text });
      if (part.type === 'tool_use') steps.push({ kind: 'call', tool: part.name, args: part.input });
      if (part.type === 'tool_result')
        steps.push({ kind: 'result', error: part.is_error === true, text: cut(part.content) });
    }
    if (line.type === 'assistant' && !seen.has(line.message.id)) {
      seen.add(line.message.id);
      usage.calls = (usage.calls || 0) + 1;
    }
  }
  const init = lines.find(line => line.type === 'system' && line.subtype === 'init');
  const result = lines.find(line => line.type === 'result');
  for (const spent of Object.values(result?.modelUsage || {})) {
    usage.input += (spent.inputTokens || 0) + (spent.cacheCreationInputTokens || 0);
    usage.cached += spent.cacheReadInputTokens || 0;
    usage.output += spent.outputTokens || 0;
  }
  const files = await newFiles(folder, task, keepIn);
  fs.rmSync(folder, { recursive: true, force: true });
  return {
    harness: `claude-code ${init?.claude_code_version || ''}`.trim(),
    model: init?.model || model,
    tools: init?.tools,
    answer: result?.result || '',
    files,
    steps,
    usage,
    costUsd: result?.total_cost_usd,
    seconds: (Date.now() - started) / 1000,
    ...(timedOut
      ? { error: 'timeout' }
      : result && !result.is_error
        ? {}
        : { error: `exit ${code}: ${result?.result || err}` })
  };
}

export async function runAgy(task, { model, timeoutMs, keepIn }) {
  const folder = makeFolder(task);
  const started = Date.now();
  const { lines, err, code, timedOut } = await runJsonLines(
    'agy',
    [
      '--no-server',
      '--sandbox',
      '--mode',
      'auto',
      '--model',
      model,
      '--output-format',
      'stream-json',
      '-p',
      promptOf(task)
    ],
    { cwd: folder, timeoutMs }
  );
  const steps = [];
  const answers = new Map();
  let calls = 0;
  for (const line of lines) {
    const step = line.step_update;
    if (!step) continue;
    if (step.thinking_delta || step.thought_delta) {
      steps.push({ kind: 'thought', text: step.thinking_delta || step.thought_delta });
    }
    if (step.step_type === 'agent_response') {
      answers.set(step.step_index, (answers.get(step.step_index) || '') + (step.text_delta || ''));
      if (step.state === 'DONE') {
        calls += 1;
        // The stream has no words of its thoughts, only how many tokens they took.
        const thinking = step.usage?.thinking_tokens || 0;
        if (thinking > 0) steps.push({ kind: 'thought', text: `[${thinking} tokens, not shown]` });
        const said = answers.get(step.step_index);
        if (said.trim()) steps.push({ kind: 'text', text: said });
      }
    } else if (
      step.step_type !== 'user_input' &&
      !['RUNNING', 'ACTIVE'].includes(step.state) &&
      step.tool_name
    ) {
      steps.push({ kind: 'call', tool: step.tool_name, args: step.tool_info?.parameters });
      steps.push({
        kind: 'result',
        error: step.state === 'ERROR',
        text: cut(step.tool_info?.output)
      });
    }
  }
  const init = lines.find(line => line.init)?.init;
  const result = lines.find(line => line.result)?.result;
  const files = await newFiles(folder, task, keepIn);
  fs.rmSync(folder, { recursive: true, force: true });
  return {
    harness: 'agy',
    model: init?.model || model,
    tools: init?.tools,
    answer: result?.response || '',
    files,
    steps,
    usage: {
      // `input_tokens` leaves the cached ones out already.
      input: result?.usage?.input_tokens || 0,
      cached: result?.usage?.cache_read_tokens || 0,
      output: result?.usage?.output_tokens || 0,
      calls
    },
    seconds: (Date.now() - started) / 1000,
    ...(timedOut
      ? { error: 'timeout' }
      : result?.status === 'SUCCESS'
        ? {}
        : { error: `exit ${code}: ${err}` })
  };
}

/* --------------------------------------------------------------------- iHub */

const sessions = new Map();

/** Everything around the model's turn (sign-in, upload, reading the result) ends within a minute. */
const aside = () => AbortSignal.timeout(60_000);

/** Forgets the sign-in to an iHub that was started anew: it has new signing keys. */
export const forgetSession = base => sessions.delete(base);

async function signIn(base) {
  if (sessions.has(base)) return sessions.get(base);
  const response = await fetch(`${base}/api/auth/local/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: DEMO_ADMIN.username, password: DEMO_ADMIN.password }),
    signal: aside()
  });
  const token = response.headers
    .getSetCookie()
    .map(value => /^authToken=([^;]*)/.exec(value)?.[1])
    .find(Boolean);
  if (!token) throw new Error(`Sign-in to ${base} failed: HTTP ${response.status}`);
  sessions.set(base, `authToken=${token}`);
  return sessions.get(base);
}

const TYPES = {
  '.csv': 'text/csv',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json'
};

/** The frames of an event stream as `{ type, data }`. */
function framesOf(text) {
  return text.split('\n').flatMap(line => {
    if (!line.startsWith('data: ')) return [];
    try {
      const frame = JSON.parse(line.slice(6));
      return [{ type: frame.type, data: frame.data || {}, runId: frame.runId }];
    } catch {
      return [];
    }
  });
}

export async function runIhub(task, { base, app, fileApp, model, timeoutMs, keepIn }) {
  const cookie = await signIn(base);
  const appId = task.files.length > 0 && fileApp ? fileApp : app;
  const chatId = crypto.randomUUID();
  const fileIds = [];
  for (const file of task.files) {
    const form = new FormData();
    form.append('appId', appId);
    form.append(
      'file',
      new Blob([file.content], { type: TYPES[path.extname(file.name)] || 'text/plain' }),
      file.name
    );
    const response = await fetch(`${base}/api/chats/${chatId}/files`, {
      method: 'POST',
      headers: { cookie },
      body: form,
      signal: aside()
    });
    if (!response.ok)
      throw new Error(`Upload of ${file.name}: HTTP ${response.status} ${await response.text()}`);
    fileIds.push((await response.json()).id);
  }
  const started = Date.now();
  let text = '';
  let error = null;
  try {
    const response = await fetch(`${base}/api/apps/${appId}/chat/${chatId}`, {
      method: 'POST',
      headers: { cookie, accept: 'text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({
        modelId: model,
        language: task.language,
        websearchEnabled: true,
        thinkingThoughts: true,
        messages: [
          {
            role: 'user',
            content: promptOf(task),
            messageId: `msg-${crypto.randomUUID()}`,
            ...(fileIds.length > 0 ? { fileIds } : {})
          }
        ]
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${await response.text()}`);
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) text += chunk;
  } catch (failure) {
    error = failure.name === 'TimeoutError' ? 'timeout' : failure.message;
    // A kept chat goes on without its reader: end it, so it does not run beside the next task.
    await fetch(`${base}/api/apps/${appId}/chat/${chatId}/stop`, {
      method: 'POST',
      headers: { cookie },
      signal: aside()
    }).catch(() => {});
  }
  const seconds = (Date.now() - started) / 1000;
  const frames = framesOf(text);
  const steps = [];
  const add = (kind, content) => {
    if (steps.at(-1)?.kind === kind) steps.at(-1).text += content;
    else steps.push({ kind, text: content });
  };
  for (const { type, data } of frames) {
    if (type === 'step/delta' && data.kind === 'thinking') add('thought', data.content || '');
    if (type === 'step/delta' && data.kind === 'text') add('text', data.content || '');
    if (type === 'tool/started')
      steps.push({ kind: 'call', tool: data.toolId, callId: data.callId, args: data.args });
    if (type === 'tool/completed') {
      const call = steps.find(step => step.kind === 'call' && step.callId === data.callId);
      if (call && data.args && !call.args) call.args = data.args;
      const shown = data.error || data.resultPreview || data.result || data.summary || undefined;
      steps.push({
        kind: 'result',
        callId: data.callId,
        // Null: the stream did not say, which is not the same as no error.
        error: data.error || shown?.error ? true : shown === undefined ? null : false,
        text: shown === undefined ? '[not in the stream]' : cut(shown)
      });
    }
    // A search the provider ran itself has no tool event, only its queries and sources.
    if (type === 'sources/added' && !data.callId) {
      steps.push({ kind: 'call', tool: 'provider_search', args: { queries: data.queries } });
      steps.push({
        kind: 'result',
        error: false,
        text: cut((data.items || []).map(item => `${item.title}: ${item.url}`).join('\n'))
      });
    }
    if (type === 'stream/error') error = error || cut(data.message || data);
    if (type === 'run/ended' && data.status && !['completed', 'done'].includes(data.status)) {
      error = error || `run ${data.status}: ${cut(data.error || data.reason || '')}`;
    }
  }
  // A result that cannot be read back is noted; the answer and the steps stay.
  const notRead = [];
  const get = async (pathname, read = 'json') => {
    try {
      const response = await fetch(`${base}${pathname}`, { headers: { cookie }, signal: aside() });
      if (response.ok) return await response[read]();
      notRead.push(`${pathname}: HTTP ${response.status}`);
    } catch (failure) {
      notRead.push(`${pathname}: ${failure.message}`);
    }
    return null;
  };
  const chat = await get(`/api/chats/${chatId}`);
  const last = (chat?.messages || [])
    .filter(message => message.role === 'assistant')
    .at(-1)?.content;
  const spent = await get(`/api/chats/${chatId}/usage`);
  const cached =
    frames.filter(frame => frame.type === 'run/ended').at(-1)?.data.usage?.cacheReadTokens || 0;
  const files = [];
  for (const item of (await get(`/api/chats/${chatId}/artifacts`))?.items || []) {
    const name = item.name || item.fileName || item.title || item.id;
    const content = await get(`/api/chats/${chatId}/artifacts/${item.id}`, 'arrayBuffer');
    if (!content) continue;
    const buffer = Buffer.from(content);
    files.push(await readOutput(name, buffer));
    fs.mkdirSync(keepIn, { recursive: true });
    fs.writeFileSync(path.join(keepIn, path.basename(name)), buffer);
  }
  // A file that could not be read is no missing file: the run is repeated.
  const unread = notRead.filter(reason => reason.includes('/artifacts'));
  if (unread.length > 0) error ??= `files not read: ${unread.join('; ')}`;
  const answer =
    typeof last === 'string' ? last : steps.filter(step => step.kind === 'text').at(-1)?.text || '';
  return {
    harness: `ihub:${appId}`,
    model,
    answer,
    files,
    steps,
    usage: {
      // Not known is not zero: the report leaves it out of its averages.
      input: spent ? Math.max(0, (spent.inputTokens || 0) - cached) : null,
      cached,
      output: spent ? spent.outputTokens || 0 : null,
      calls: frames.filter(frame => frame.type === 'step/completed').length
    },
    seconds,
    chatId,
    runId: frames.find(frame => frame.type === 'run/started')?.runId,
    ...(notRead.length > 0 ? { notRead } : {}),
    eventTypes: [...new Set(frames.map(frame => frame.type))],
    ...(error ? { error } : {})
  };
}

/* ------------------------------------------------------- the model alone */

export async function runBare(task, { base, model, timeoutMs }) {
  const cookie = await signIn(base);
  const files = task.files.map(file => `--- ${file.name} ---\n${file.content}`);
  const started = Date.now();
  let body = null;
  let error = null;
  try {
    const response = await fetch(`${base}/api/inference/v1/chat/completions`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: [promptOf(task), ...files].join('\n\n') }]
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${await response.text()}`);
    body = await response.json();
  } catch (failure) {
    error = failure.name === 'TimeoutError' ? 'timeout' : failure.message;
  }
  const message = body?.choices?.[0]?.message || {};
  const thinking = body?.usage?.completion_tokens_details?.reasoning_tokens || 0;
  const thought =
    message.reasoning_content ||
    message.reasoning ||
    (thinking > 0 ? `[${thinking} tokens, not shown]` : '');
  const answer = typeof message.content === 'string' ? message.content : '';
  return {
    harness: 'none',
    model,
    tools: [],
    answer,
    files: [],
    steps: [
      ...(thought ? [{ kind: 'thought', text: thought }] : []),
      ...(answer ? [{ kind: 'text', text: answer }] : [])
    ],
    usage: {
      input: body?.usage?.prompt_tokens || 0,
      cached: 0,
      output: body?.usage?.completion_tokens || 0,
      calls: 1
    },
    seconds: (Date.now() - started) / 1000,
    ...(error ? { error } : {})
  };
}

export const RUNNERS = { claude: runClaude, agy: runAgy, ihub: runIhub, bare: runBare };
