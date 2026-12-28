// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Helpers of the agents end-to-end specs: signing in, sending a message in the
 * chat page or through the chat API, watching the page's chat requests, driving
 * the model stub (what it was sent, releasing a hang), reading the counter of the
 * test tools and restarting the server.
 *
 * The specs run against the real server. They never answer an `/api` request
 * themselves (`page.route(…)` with `route.fulfill(…)`): what a spec needs from the
 * model it gets through the stub's markers (`tests/config/e2e-llm-stub.mjs`), and
 * `server/tests/e2e-agents-suite.test.js` fails the build on a mocked API.
 */

import crypto from 'node:crypto';
import { expect, request as playwrightRequest } from '@playwright/test';
import { BASE_URL, CONTROL, LLM, MODELS } from '../config/agents-scenario.mjs';

/**
 * An API context signed in as `credentials` (local login, `authToken` cookie).
 *
 * @param {{username: string, password: string}} credentials
 * @returns {Promise<import('@playwright/test').APIRequestContext>}
 */
export async function signedIn(credentials) {
  const api = await playwrightRequest.newContext({ baseURL: BASE_URL });
  const login = await api.post('/api/auth/local/login', {
    data: { username: credentials.username, password: credentials.password }
  });
  if (!login.ok()) {
    throw new Error(`sign-in as ${credentials.username}: ${login.status()} ${await login.text()}`);
  }
  return api;
}

/**
 * Do something as a member of the governance group with an open access to a person, who reads
 * that person's chats and runs. The admin joins by hand and leaves afterwards, as on
 * **Admin → Governance**; the access ends with the membership.
 *
 * @param {import('@playwright/test').APIRequestContext} admin - Signed in as an admin
 * @param {string} userId - That admin's id
 * @param {string} personId - Whose chats and runs are read
 * @param {() => Promise<void>} work
 */
export async function withGovernance(admin, userId, personId, work) {
  const members = '/api/admin/governance/members';
  const joined = await admin.post(members, { data: { userIds: [userId] } });
  expect(joined.status(), await joined.text()).toBe(201);
  try {
    const access = await admin.post('/api/admin/governance/accesses', {
      data: { userId: personId, reason: 'End-to-end test' }
    });
    expect(access.status(), await access.text()).toBe(201);
    await work();
  } finally {
    const left = await admin.delete(`${members}/${userId}`);
    expect(left.status(), await left.text()).toBe(204);
  }
}

/**
 * Sign the page in as `credentials` without the sign-in form, and keep the
 * first-visit disclaimer away (it would sit over every click).
 *
 * @param {import('@playwright/test').Page} page
 * @param {{username: string, password: string}} credentials
 */
export async function signInPage(page, credentials) {
  await dismissDisclaimer(page);
  const login = await page.request.post('/api/auth/local/login', {
    data: { username: credentials.username, password: credentials.password }
  });
  expect(login.ok(), `sign in as ${credentials.username}`).toBeTruthy();
}

/** @param {import('@playwright/test').Page} page */
export async function dismissDisclaimer(page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
  });
}

/** The visible copy of a text: the page also holds a hidden one for screen readers. */
export const shown = (page, text) => page.getByText(text).filter({ visible: true }).first();
export const composer = page => page.getByRole('textbox', { name: 'Type your message' });
export const sendButton = page => page.getByRole('button', { name: 'Send', exact: true });
/** The transcript of the chat page. */
export const transcript = page => page.getByRole('log', { name: 'Chat messages' });

/**
 * Open an app's chat page and wait until it knows its models: a message sent
 * before that is shown but never reaches the server.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} appId
 */
export async function openApp(page, appId) {
  const models = page.waitForResponse(
    response => response.url().includes('/api/models') && response.ok()
  );
  await page.goto(`/apps/${appId}`);
  await models;
  await page.waitForLoadState('networkidle');
}

/** Type a message into the composer and send it. */
export async function sendMessage(page, text) {
  await composer(page).fill(text);
  await sendButton(page).click();
}

/** The messages route of a chat (`POST /api/chats/<chatId>/messages`); group 1 is the chat. */
export const MESSAGES_PATH = /\/api\/chats\/([^/]+)\/messages$/;

/**
 * Record what the page sends to an app's chat URL (`/api/apps/<appId>/chat/<chatId>`)
 * and to the messages route (`/api/chats/<chatId>/messages`, where the web client
 * sends a message when the server offers it), to tell on which connection an
 * answer came: the `POST` that sent the message (`text/event-stream`), or a stream
 * `GET` opened before a `POST` that answers JSON. Call it before the message is
 * sent. Nothing is intercepted.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} appId
 * @returns {() => Array<{method: string, type: string|null}>} The requests so far,
 *   oldest first, with the content type of the response (`null` while there is none)
 */
export function watchChatRequests(page, appId) {
  const seen = [];
  const chatPath = new RegExp(`/api/apps/${appId}/chat/[^/]+$`);
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (chatPath.test(pathname) || MESSAGES_PATH.test(pathname)) {
      seen.push({ request, method: request.method(), type: null });
    }
  });
  page.on('response', response => {
    const entry = seen.find(item => item.request === response.request());
    if (entry) entry.type = (response.headers()['content-type'] || '').split(';')[0].trim();
  });
  return () => seen.map(({ method, type }) => ({ method, type }));
}

/**
 * A text no other test (and no earlier run of this one) sends, to find one's own
 * requests in `stub.requests(…)`: the stub keeps what the whole run sent.
 *
 * @param {string} text
 * @returns {string}
 */
export const unique = text => `${text} ${crypto.randomUUID().slice(0, 8)}`;

/** Parse an SSE body into `{ type, data }` frames. */
export function parseFrames(text) {
  const frames = [];
  for (const block of String(text).split(/\n\n+/)) {
    const data = block
      .split('\n')
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      const frame = JSON.parse(data);
      frames.push({ type: frame.type, data: frame.data ?? {} });
    } catch {
      // A keep-alive or a non-JSON line.
    }
  }
  return frames;
}

/**
 * One chat turn through `POST /api/apps/:appId/chat/:chatId` with
 * `Accept: text/event-stream`: the response ends with the turn.
 *
 * @param {import('@playwright/test').APIRequestContext} api
 * @param {string} appId
 * @param {string} message
 * @param {{chatId?: string, modelId?: string, extra?: Object}} [options]
 * @returns {Promise<{chatId: string, status: number, frames: Array, text: string, answer: string}>}
 */
export async function chatTurn(api, appId, message, { chatId, modelId, extra = {} } = {}) {
  const id = chatId || `e2e-${crypto.randomUUID()}`;
  const res = await api.post(`/api/apps/${appId}/chat/${id}`, {
    headers: { accept: 'text/event-stream' },
    data: {
      messages: [{ role: 'user', content: message, messageId: `msg-${crypto.randomUUID()}` }],
      modelId: modelId || MODELS.default,
      language: 'en',
      ...extra
    },
    timeout: 60_000
  });
  const text = await res.text();
  const frames = res.ok() ? parseFrames(text) : [];
  const answer = frames
    .filter(frame => frame.type === 'step/delta' && frame.data.kind === 'text')
    .map(frame => frame.data.content || '')
    .join('');
  return { chatId: id, status: res.status(), frames, text, answer };
}

async function stubJson(pathname, init) {
  const res = await fetch(`${LLM}${pathname}`, init);
  if (!res.ok) throw new Error(`model stub ${pathname}: ${res.status}`);
  return res.status === 204 ? null : res.json();
}

/** The model stub (`tests/config/e2e-llm-stub.mjs`). */
export const stub = {
  /**
   * The chat request bodies the stub got, oldest first; with `marker`, the ones
   * with a message that contains it. Use a marker or a text only your test sends:
   * the list is the whole run's.
   *
   * @param {string} [marker]
   * @returns {Promise<Object[]>}
   */
  async requests(marker) {
    const query = marker ? `?marker=${encodeURIComponent(marker)}` : '';
    return (await stubJson(`/__requests${query}`)).items;
  },
  /** @returns {Promise<{aborted: number, hanging: string[]}>} */
  stats: () => stubJson('/__stats'),
  /**
   * End the hang of `e2e-hang:<key>`. Waits for the request to reach the stub
   * first, so a spec may release right after sending the message.
   *
   * @param {string} key
   * @returns {Promise<void>}
   */
  async release(key) {
    await expect
      .poll(
        async () =>
          (await stubJson(`/__release/${encodeURIComponent(key)}`, { method: 'POST' })).released,
        { message: `the hang ${key} never reached the model stub`, timeout: 15_000 }
      )
      .toBeGreaterThan(0);
  },
  /** End every hang, for an `afterEach` that must leave nothing waiting. */
  releaseAll: () => stubJson('/__release-all', { method: 'POST' })
};

/**
 * The counter of the test tools (`tests/config/test-counter.mjs`), hosted by the
 * suite's helper process: what `e2e_counter_write` wrote, counted outside the
 * server. A spec that needs a write to prove something reads it here, never from
 * a fixture of its own.
 */
export const counter = {
  /**
   * @returns {Promise<{total: number, counters: Record<string, {count: number, values: string[]}>}>}
   */
  async read() {
    const res = await fetch(`${CONTROL}/__counter`);
    if (!res.ok) throw new Error(`the test counter: ${res.status}`);
    return res.json();
  },
  /** How often `key` was written. */
  async count(key) {
    return (await counter.read()).counters[key]?.count ?? 0;
  },
  /** Set every counter to zero. Ends a hold and answers the reads that waited. */
  async reset() {
    const res = await fetch(`${CONTROL}/__counter/reset`, { method: 'POST' });
    if (!res.ok) throw new Error(`reset of the test counter: ${res.status}`);
  },
  /**
   * Make every read of the counter (`e2e_counter_read`) wait until it is released:
   * a tool call that reads stays "running" for as long as the spec needs it to.
   */
  async hold() {
    const res = await fetch(`${CONTROL}/__counter/hold`, { method: 'POST' });
    if (!res.ok) throw new Error(`hold of the test counter: ${res.status}`);
  },
  /**
   * Make every write of the counter (`e2e_counter_write`) wait for its answer: the
   * write is counted when it arrives, and the tool call stays "running" until the
   * spec releases it, or the server is stopped with the write in flight.
   */
  async holdWrites() {
    const res = await fetch(`${CONTROL}/__counter/hold-writes`, { method: 'POST' });
    if (!res.ok) throw new Error(`hold of the writes of the test counter: ${res.status}`);
  },
  /**
   * The keys of the writes that wait for their answer, in the order they arrived.
   *
   * @returns {Promise<string[]>}
   */
  async waitingWrites() {
    const res = await fetch(`${CONTROL}/__counter/waiting`);
    if (!res.ok) throw new Error(`the waiting writes of the test counter: ${res.status}`);
    return (await res.json()).waitingWrites;
  },
  /**
   * The keys of the reads that wait, in the order they arrived. Two keys in the
   * list were read at the same time.
   *
   * @returns {Promise<string[]>}
   */
  async waiting() {
    const res = await fetch(`${CONTROL}/__counter/waiting`);
    if (!res.ok) throw new Error(`the waiting reads of the test counter: ${res.status}`);
    return (await res.json()).waiting;
  },
  /**
   * Answer the reads that wait now; later reads wait again.
   *
   * @returns {Promise<number>} How many were answered
   */
  async release() {
    const res = await fetch(`${CONTROL}/__counter/release`, { method: 'POST' });
    if (!res.ok) throw new Error(`release of the test counter: ${res.status}`);
    return (await res.json()).released;
  }
};

/**
 * Jobs (runs that wait to start or to continue) in a given state, written by the
 * suite's helper process through the server's job store so that their seal is
 * valid (`tests/config/agents-jobs.mjs`). A sealed record cannot be a fixture.
 */
export const jobs = {
  /**
   * @param {Object} body - `{ recipe, principal, state?, runId?, kind?, origin?,
   *   capturedAt?, waitingOn?, endCode?, workerId? }`
   * @returns {Promise<{runId: string, state: string, epoch: number}>}
   */
  async seed(body) {
    const res = await fetch(`${CONTROL}/__seed-job`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (res.status !== 201) throw new Error(`seed of a job: ${res.status} ${await res.text()}`);
    return res.json();
  }
};

/**
 * What the suite's server runs with: how often it was started, and the overlay
 * laid over the seeded settings (`{}` for the seeded ones; see `agents-server.mjs`).
 *
 * @returns {Promise<{starts: number, overlay: {platform?: Object, features?: Object}, running: boolean}>}
 */
export async function serverStatus() {
  const res = await fetch(`${CONTROL}/__status`);
  if (!res.ok) throw new Error(`status of the iHub server: ${res.status}`);
  return res.json();
}

/**
 * Stop the iHub server and start it again on the same contents directory; resolves
 * once it is healthy. The model stub keeps running, with what it has seen.
 *
 * @param {Object} [options]
 * @param {'SIGTERM'|'SIGKILL'} [options.signal] - `SIGKILL` for a server that dies
 * @param {{platform?: Object, features?: Object}} [options.overlay] - Start with
 *   these settings laid over the seeded `platform.json` / `features.json`; `{}` goes
 *   back to the seeded ones. Without it the files stay as they are.
 * @returns {Promise<{starts: number, overlay: Object, running: boolean}>}
 */
export async function restartServer({ signal, overlay } = {}) {
  const res = await fetch(`${CONTROL}/__restart`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signal, overlay })
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`restart of the iHub server: ${res.status} ${body.error}`);
  return body;
}
