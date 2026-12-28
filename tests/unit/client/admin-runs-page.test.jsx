// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import AdminRunsPage, {
  runListQuery
} from '../../../client/src/features/admin/pages/AdminRunsPage';
import AdminScheduledTasksPage, {
  runsLinkOf
} from '../../../client/src/features/admin/pages/AdminScheduledTasksPage';
import {
  drainMinutesFrom,
  drainMinutesLeft
} from '../../../client/src/features/admin/components/runs/UnattendedPauseCard';
import {
  elapsedMs,
  formatElapsed,
  isStoppable,
  processParts,
  runBadgeState
} from '../../../client/src/features/admin/components/runs/adminRunFormat';
import { makeAdminApiCall } from '../../../client/src/api/adminApi';
import { AnnouncerProvider } from '../../../client/src/shared/announce/AnnouncerProvider';
import { PlatformConfigContext } from '../../../client/src/shared/contexts/platformConfigContextValue';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

/**
 * Admin → Runs (#3782): the page lists every run of `GET /api/admin/runs` with its state, user,
 * kind and times; the details drawer shows the fields about the server process in plain words;
 * stop and pause ask first and work by keyboard; the pause shows as a card from what the server
 * stores, so it is there after a reload. The page reads nothing but the admin runs API.
 */

// `t` reads the real English strings, so a key the page uses but en.json lacks shows as the key.
// With a `count` it reads the `_one` or `_other` form, as i18next does for English.
jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const plural =
      typeof options?.count === 'number'
        ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`)
        : undefined;
    const found = plural ?? lookup(key);
    const text = typeof found === 'string' ? found : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(),
  getAdminApiErrorMessage: err => err?.response?.data?.detail || err?.message || 'error'
}));

const mockApi = { fetchPendingInteractions: jest.fn(), answerInteraction: jest.fn() };
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchPendingInteractions: (...args) => mockApi.fetchPendingInteractions(...args),
  answerInteraction: (...args) => mockApi.answerInteraction(...args)
}));

// Times are set relative to the start of the run, so nothing needs a fake clock.
const NOW = Date.now();
const at = minutes => new Date(NOW + minutes * 60_000).toISOString();

const runningChat = {
  runId: 'chat-1111',
  kind: 'chat',
  origin: 'person',
  pool: 'interactive',
  state: 'running',
  endReason: null,
  needsAttention: false,
  stalled: false,
  cancelRequested: false,
  attempts: 2,
  worker: '637e0e4512ef:0:17388',
  claimedAt: at(-2),
  claimAgeSeconds: 120,
  reservedUntil: at(3),
  lastActivityAt: at(-0.5),
  createdAt: at(-5),
  principal: { type: 'user', id: 'user_e2e_user' },
  model: 'e2e-stub',
  appId: 'chat',
  chatId: 'e2e-chat-1',
  taskId: null,
  parentRunId: null
};

const queuedTask = {
  ...runningChat,
  runId: 'st-1.r1',
  kind: 'scheduled',
  origin: 'schedule',
  pool: 'unattended',
  state: 'queued',
  attempts: 0,
  worker: null,
  claimedAt: null,
  claimAgeSeconds: null,
  reservedUntil: null,
  lastActivityAt: at(-10),
  createdAt: at(-10),
  principal: { type: 'user', id: 'user_other' },
  model: null,
  appId: null,
  chatId: null,
  taskId: 'st-1'
};

const doneTask = {
  ...queuedTask,
  runId: 'st-1.r0',
  state: 'done',
  endReason: 'DONE',
  attempts: 1,
  lastActivityAt: at(-20),
  createdAt: at(-30)
};

const NOT_PAUSED = {
  paused: false,
  since: null,
  drainMinutes: null,
  drainEndsAt: null,
  draining: false,
  resumedAt: null
};

/** What the fake server holds; each test sets it up. */
let server;

function mockServer() {
  makeAdminApiCall.mockImplementation(async (url, options = {}) => {
    const method = options.method || 'GET';
    if (url.startsWith('/admin/runs?') && method === 'GET') {
      server.listCalls.push(new URLSearchParams(url.slice('/admin/runs?'.length)));
      return { data: { items: server.items, nextCursor: null, unattendedPause: server.pause } };
    }
    if (url.startsWith('/admin/pending-interactions?') && method === 'GET') {
      return { data: { items: server.waiting, nextCursor: null } };
    }
    const cancel = /^\/admin\/runs\/([^/]+)\/_cancel$/.exec(url);
    if (cancel && method === 'POST') {
      const runId = decodeURIComponent(cancel[1]);
      server.cancelled.push(runId);
      server.items = server.items.map(item =>
        item.runId === runId ? { ...item, state: 'cancelled', endReason: 'CANCELLED' } : item
      );
      return { data: { runId, effect: 'chat_aborted', jobState: 'running', children: [] } };
    }
    if (url === '/admin/runs/_pause-unattended' && method === 'POST') {
      server.pauseBodies.push(options.body);
      server.pause = {
        paused: true,
        since: new Date(NOW).toISOString(),
        drainMinutes: options.body.drainMinutes,
        drainEndsAt: new Date(NOW + options.body.drainMinutes * 60_000).toISOString(),
        draining: options.body.drainMinutes > 0,
        resumedAt: null
      };
      return { data: server.pause };
    }
    if (url === '/admin/runs/_resume' && method === 'POST') {
      server.resumed += 1;
      server.pause = { ...NOT_PAUSED, resumedAt: new Date(NOW).toISOString() };
      return { data: server.pause };
    }
    throw new Error(`unexpected admin call ${method} ${url}`);
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

/** The platform config the page reads: by default the workflows feature is off, as shipped. */
const platformConfigOf = (featuresMap = {}) => ({
  platformConfig: { featuresMap },
  isLoading: false,
  error: null,
  refreshConfig: () => {}
});

async function renderPage(entry = '/admin/runs', { featuresMap } = {}) {
  const view = render(
    <PlatformConfigContext.Provider value={platformConfigOf(featuresMap)}>
      <AnnouncerProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route
              path="/admin/runs"
              element={
                <>
                  <AdminRunsPage />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </AnnouncerProvider>
    </PlatformConfigContext.Provider>
  );
  await screen.findByRole('heading', { level: 1, name: 'Runs' });
  // The list has loaded: its pause is known and its rows are drawn.
  await waitFor(() =>
    expect(screen.getByTestId('unattended-pause-card')).not.toHaveAttribute(
      'data-paused',
      'unknown'
    )
  );
  await waitFor(() => expect(screen.getAllByRole('row').length).toBe(server.items.length + 1));
  return view;
}

/** The table row of a run, found by a text in it. */
function rowOf(text) {
  return screen
    .getAllByRole('row')
    .find(row => within(row).queryAllByText(text, { exact: false }).length > 0);
}

/** Lets the pending promise callbacks of the page run. */
async function settle(rounds = 10) {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  });
}

/** The state badges of the table rows, top to bottom. */
const rowStates = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map(row => within(row).getByTestId('run-state-badge').textContent.trim());

/** Compares two strings by their UTF-16 code units, the order of a plain `sort()`. */
function byCodeUnit(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

beforeEach(() => {
  server = {
    // Not in time order: the page sorts the rows by when they started.
    items: [doneTask, runningChat, queuedTask],
    waiting: [],
    pause: NOT_PAUSED,
    listCalls: [],
    cancelled: [],
    pauseBodies: [],
    resumed: 0
  };
  makeAdminApiCall.mockReset();
  mockServer();
});

const user = () => userEvent.setup();

describe('Admin → Runs: the list', () => {
  test('lists every run with user, chat or task, kind, state, started, elapsed and last activity', async () => {
    await renderPage();
    const headers = screen.getAllByRole('columnheader').map(th => th.textContent.trim());
    expect(headers).toEqual([
      'User',
      'Agent',
      'Chat, task or workflow',
      'Kind',
      'State',
      'Started',
      'Elapsed',
      'Last activity',
      'Actions'
    ]);

    const chat = rowOf('user_e2e_user');
    expect(within(chat).getByText('Chat in chat')).toBeInTheDocument();
    expect(within(chat).getByText('e2e-chat-1')).toBeInTheDocument();
    expect(within(chat).getByText('Chat answer')).toBeInTheDocument();
    expect(within(chat).getByTestId('run-state-badge')).toHaveTextContent('Running');
    // Five minutes since it was created, still running.
    expect(within(chat).getByText('5 min')).toBeInTheDocument();

    expect(screen.getAllByText('Scheduled task').length).toBeGreaterThanOrEqual(2);
    // Newest first: the server sends the rows in the order of their run ids, not by time, and
    // the page sorts them by when they started (createdAt).
    expect(server.items.map(item => item.runId)).toEqual(['st-1.r0', 'chat-1111', 'st-1.r1']);
    expect(rowStates()).toEqual(['Running', 'Queued', 'Done']);
  });

  test('only the answer of the latest list call is shown, whatever comes back first', async () => {
    const u = user();
    await renderPage();
    const pending = [];
    makeAdminApiCall.mockImplementation(
      url =>
        new Promise(resolve => {
          pending.push({ url, resolve });
        })
    );
    const answer = items => ({ data: { items, nextCursor: null, unattendedPause: NOT_PAUSED } });

    await u.selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'scheduled');
    await waitFor(() => expect(pending).toHaveLength(1));
    await u.selectOptions(screen.getByRole('combobox', { name: 'State' }), 'running');
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[1].url).toContain('state=running');

    // The newer call answers first, the older one last.
    pending[1].resolve(answer([runningChat]));
    await settle();
    pending[0].resolve(answer([doneTask, queuedTask]));
    await settle();

    expect(rowStates()).toEqual(['Running']);
    expect(rowOf('user_other')).toBeUndefined();
  });

  test('a run can be stopped only while it waits, runs or waits for an answer', async () => {
    await renderPage();
    expect(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Stop run…' })).toBeVisible();
    const stopButtons = screen.getAllByRole('button', { name: 'Stop run…' });
    // The running chat answer and the queued task, not the done one.
    expect(stopButtons).toHaveLength(2);
  });

  test('the filters live in the query string and go to the API by the same names', async () => {
    const u = user();
    await renderPage('/admin/runs?kind=scheduled&state=queued');
    expect(server.listCalls.at(-1).get('kind')).toBe('scheduled');
    expect(server.listCalls.at(-1).get('state')).toBe('queued');
    expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveValue('scheduled');

    await u.click(screen.getByRole('checkbox', { name: 'Only runs that need attention' }));
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(screen.getByTestId('location')).toHaveTextContent('needsAttention=true');
    expect(server.listCalls.at(-1).get('needsAttention')).toBe('true');

    await u.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/admin\/runs$/);
  });

  test('links to the legacy workflow executions while the workflows feature is on', async () => {
    await renderPage('/admin/runs', { featuresMap: { workflows: true } });
    expect(screen.getByRole('link', { name: 'Workflow runs (old engine)' })).toHaveAttribute(
      'href',
      '/admin/workflows/executions'
    );
  });

  test('offers no link to the workflow executions while the workflows feature is off', async () => {
    // That page answers 403 then, as the Workflows item of the sidebar is hidden too.
    await renderPage('/admin/runs', { featuresMap: { workflows: false } });
    expect(screen.queryByRole('link', { name: 'Workflow runs (old engine)' })).toBeNull();
    expect(screen.queryByText('Workflow runs of the old engine are not listed here.')).toBeNull();
  });
});

describe('Admin → Runs: the details drawer', () => {
  test('names the server process, the reservation, the starts, whom it runs as and the model', async () => {
    const u = user();
    await renderPage();
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    expect(within(drawer).getByTestId('run-detail-picked-up-by')).toHaveTextContent(
      'Server process 0, process ID 17388'
    );
    // The first part of the process is a random ID of the server start, named as an ID.
    expect(within(drawer).getByTestId('run-detail-picked-up-by')).toHaveTextContent(
      'Server start ID 637e0e4512ef'
    );
    expect(within(drawer).getByTestId('run-detail-reserved-until')).toHaveTextContent(
      'If its server process shows no sign of life until then, another one takes the run over.'
    );
    expect(within(drawer).getByTestId('run-detail-times-started')).toHaveTextContent('2');
    expect(within(drawer).getByTestId('run-detail-runs-as')).toHaveTextContent('user_e2e_user');
    expect(within(drawer).getByTestId('run-detail-model')).toHaveTextContent('e2e-stub');
    // No developer word in what the drawer says.
    expect(drawer.textContent).not.toMatch(/\b(jobs?|lease|workers?)\b/i);
  });

  test('a run that has not started says so instead of naming a process', async () => {
    const u = user();
    await renderPage();
    const queuedRow = screen
      .getAllByRole('row')
      .find(row => within(row).queryByText('Queued', { exact: true }));
    await u.click(within(queuedRow).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    expect(within(drawer).getByTestId('run-detail-picked-up-by')).toHaveTextContent(
      'Not picked up yet: it waits to start.'
    );
    expect(within(drawer).getByTestId('run-detail-times-started')).toHaveTextContent('0');
  });
});

const failedWorkflow = {
  ...runningChat,
  runId: 'wf-exec-1',
  kind: 'workflow',
  origin: 'user',
  pool: null,
  state: 'failed',
  endReason: 'RUN_FAILED',
  attempts: 1,
  worker: null,
  claimedAt: null,
  claimAgeSeconds: null,
  reservedUntil: null,
  lastActivityAt: at(-3),
  createdAt: at(-8),
  principal: { type: 'user', id: 'user_wf' },
  model: null,
  appId: null,
  chatId: null,
  workflowId: 'lease-review',
  workflowName: { en: 'Lease review' },
  failureCategory: 'input',
  failureCode: 'STEP_SOURCE_GONE',
  failure: {
    stepId: 'find',
    stepKind: 'find-documents',
    stepTitle: { en: 'Find the leases' },
    requestId: 'req-42'
  }
};

describe('Admin → Runs: workflow runs', () => {
  test('a workflow run shows its workflow, and its details say what went wrong', async () => {
    const u = user();
    server.items = [failedWorkflow, runningChat];
    await renderPage();
    const row = rowOf('user_wf');
    expect(within(row).getByText('Lease review')).toBeInTheDocument();
    expect(within(row).getByText('lease-review')).toBeInTheDocument();
    await u.click(within(row).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    expect(within(drawer).getByTestId('run-detail-failure')).toHaveTextContent(
      'A file, project or search it was given could not be read'
    );
    const step = within(drawer).getByTestId('run-detail-failed-step');
    expect(step).toHaveTextContent('Find the leases');
    expect(step).toHaveTextContent('Find documents');
    expect(within(drawer).getByTestId('run-detail-error-code')).toHaveTextContent(
      'STEP_SOURCE_GONE'
    );
    expect(within(drawer).getByTestId('run-detail-request-id')).toHaveTextContent('req-42');
    expect(within(drawer).getByRole('link', { name: 'Lease review' })).toHaveAttribute(
      'href',
      '/admin/workflows/lease-review'
    );
    // A workflow run has no server process of its own to describe.
    expect(within(drawer).queryByTestId('run-detail-picked-up-by')).toBeNull();
  });

  test('a test of a workflow that was never saved names it without a link', async () => {
    const u = user();
    server.items = [{ ...failedWorkflow, workflowId: 'unsaved-draft' }];
    await renderPage();
    await u.click(within(rowOf('user_wf')).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    expect(within(drawer).getByTestId('run-detail-workflow')).toHaveTextContent('Lease review');
    expect(within(drawer).queryByRole('link', { name: 'Lease review' })).toBeNull();
  });

  test('the kind Workflow, a workflow and "failed or stuck" go to the API as filters', async () => {
    const u = user();
    await renderPage('/admin/runs?kind=workflow&workflow=lease-review');
    expect(server.listCalls.at(-1).get('kind')).toBe('workflow');
    expect(server.listCalls.at(-1).get('workflow')).toBe('lease-review');
    expect(screen.getByTestId('runs-filter-workflow')).toHaveTextContent(
      'Only runs of the workflow lease-review'
    );
    await u.click(screen.getByRole('checkbox', { name: 'Only runs that failed or are stuck' }));
    await settle(5);
    expect(server.listCalls.at(-1).get('failedOrStuck')).toBe('true');
    await u.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/admin\/runs$/);
  });
});

describe('Admin → Runs: the agent of a run (#4582)', () => {
  const AGENT = `agt_${'a'.repeat(32)}`;
  const GONE = `agt_${'b'.repeat(32)}`;
  const agentChat = {
    ...runningChat,
    runId: 'chat-agent',
    appId: AGENT,
    agentId: AGENT,
    agentName: 'Contract watch',
    agentKind: 'shared',
    actsAs: null
  };
  const ownIdentity = {
    ...queuedTask,
    runId: 'st-9.r1',
    agentId: AGENT,
    agentName: 'Contract watch',
    agentKind: 'provided',
    actsAs: 'agent'
  };
  const deleted = {
    ...queuedTask,
    runId: 'st-8.r1',
    agentId: GONE,
    agentName: null,
    agentKind: 'deleted',
    actsAs: null
  };

  test('names the agent, never its id, and the agent instead of the admin when it runs as itself', async () => {
    const u = user();
    server.items = [agentChat, ownIdentity, deleted, doneTask];
    await renderPage();
    const table = screen.getByRole('table');
    expect(within(table).getByText('The agent itself')).toBeInTheDocument();
    expect(within(table).getByText('Deleted agent')).toBeInTheDocument();
    expect(within(table).getByText('Chat with an agent')).toBeInTheDocument();
    expect(table).not.toHaveTextContent('agt_');

    const row = within(table).getByText('The agent itself').closest('tr');
    await u.click(within(row).getByRole('button', { name: 'Show details' }));
    expect(await screen.findByTestId('run-detail-agent')).toHaveTextContent(
      /Contract watch.*Provided/
    );
    expect(screen.getByTestId('run-detail-runs-as')).toHaveTextContent(
      /Contract watch \(the agent itself\).*Set up by user_other/
    );
  });

  test('filters by agent, and offers the agents of the runs on screen', async () => {
    const u = user();
    server.items = [agentChat, deleted];
    await renderPage();
    await u.selectOptions(screen.getByLabelText('Agent'), 'Contract watch');
    await waitFor(() => expect(server.listCalls.at(-1).get('agentId')).toBe(AGENT));
  });
});

describe('Admin → Runs: stop', () => {
  test('asks first, names the user, and a cancel stops nothing', async () => {
    const u = user();
    await renderPage();
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Stop run…' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Stop this run of user_e2e_user?'
    });
    expect(dialog).toHaveTextContent('The stop is recorded in the audit log');
    expect(dialog).not.toHaveTextContent(/message/i);
    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(server.cancelled).toEqual([]);
  });

  test('works by keyboard: Enter on Stop opens the dialog on Cancel, Enter on Stop run stops', async () => {
    const u = user();
    await renderPage();
    const stop = within(rowOf('user_e2e_user')).getByRole('button', { name: 'Stop run…' });
    stop.focus();
    await u.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog');
    // Focus starts on Cancel, the safe choice.
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    const confirm = within(dialog).getByRole('button', { name: 'Stop run' });
    // Tab order inside the dialog is the focus trap's, checked in a real browser
    // (tests/e2e-agents/admin-runs.spec.js); here the confirm button is activated by key.
    confirm.focus();
    await u.keyboard('{Enter}');
    await settle();
    expect(server.cancelled).toEqual(['chat-1111']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(await screen.findByTestId('runs-notice')).toHaveTextContent('The run was stopped.');
    // Said once through the page's one live region, not through a region of its own.
    expect(screen.getByTestId('announcer')).toHaveTextContent('The run was stopped.');
    expect(
      screen
        .getAllByRole('status')
        .filter(region => region.textContent.includes('The run was stopped.'))
    ).toEqual([screen.getByTestId('announcer')]);
    // The list was read again: the run is stopped and has no Stop any more.
    expect(within(rowOf('user_e2e_user')).getByTestId('run-state-badge')).toHaveTextContent(
      'Stopped'
    );
    expect(
      within(rowOf('user_e2e_user')).queryByRole('button', { name: 'Stop run…' })
    ).not.toBeInTheDocument();
    // Focus does not fall to the page body.
    expect(screen.getByRole('heading', { level: 1, name: 'Runs' })).toHaveFocus();
  });

  test('a run that ended meanwhile keeps the dialog open with the server’s answer', async () => {
    const u = user();
    await renderPage();
    makeAdminApiCall.mockImplementationOnce(async () => {
      // The run finished while the admin read the confirmation.
      server.items = server.items.map(item =>
        item.runId === 'chat-1111' ? { ...item, state: 'done', endReason: 'DONE' } : item
      );
      const error = new Error('Request failed with status code 409');
      error.response = {
        status: 409,
        data: { detail: 'The run and the runs it started have ended', code: 'RUN_NOT_ACTIVE' }
      };
      throw error;
    });
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Stop run…' }));
    const dialog = await screen.findByRole('alertdialog');
    const callsBefore = server.listCalls.length;
    await u.click(within(dialog).getByRole('button', { name: 'Stop run' }));
    // The server's answer, by its code (apiErrors.RUN_NOT_ACTIVE), not a generic failure text.
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This run is not in progress.'
    );
    await settle();
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(within(dialog).getByRole('button', { name: 'Stop run' })).toBeEnabled();
    expect(screen.queryByTestId('runs-notice')).not.toBeInTheDocument();
    expect(screen.queryByText('The run was stopped.')).not.toBeInTheDocument();
    // The list was read again, so the row shows the run as it is now.
    expect(server.listCalls.length).toBe(callsBefore + 1);
    expect(within(rowOf('user_e2e_user')).getByTestId('run-state-badge')).toHaveTextContent('Done');

    await u.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(
      within(rowOf('user_e2e_user')).queryByRole('button', { name: 'Stop run…' })
    ).not.toBeInTheDocument();
  });

  test('a stop from the details keeps focus in the drawer, which stays open', async () => {
    const u = user();
    await renderPage();
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    within(drawer).getByRole('button', { name: 'Stop run…' }).focus();
    await u.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog');
    within(dialog).getByRole('button', { name: 'Stop run' }).focus();
    await u.keyboard('{Enter}');
    await settle();
    expect(server.cancelled).toEqual(['chat-1111']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Run details' })).toBe(drawer);
    expect(within(drawer).queryByRole('button', { name: 'Stop run…' })).not.toBeInTheDocument();
    expect(within(drawer).getByRole('heading', { name: 'Overview' })).toHaveFocus();
  });

  test('a stop that also stopped one run it started says “1 run”', async () => {
    const u = user();
    await renderPage();
    const serve = makeAdminApiCall.getMockImplementation();
    makeAdminApiCall.mockImplementation(async (url, options = {}) => {
      const result = await serve(url, options);
      return url.endsWith('/_cancel')
        ? { data: { ...result.data, children: ['child-1'] } }
        : result;
    });
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Stop run…' }));
    const dialog = await screen.findByRole('alertdialog');
    await u.click(within(dialog).getByRole('button', { name: 'Stop run' }));
    expect(await screen.findByTestId('runs-notice')).toHaveTextContent(
      'The run and 1 run it started were stopped.'
    );
  });
});

describe('Admin → Runs: the sub-agents of a run (#4663)', () => {
  const withSubAgents = {
    ...runningChat,
    subAgentCount: 2,
    subAgents: [
      {
        runId: 'child-2222',
        state: 'running',
        reason: null,
        startedAt: at(-2),
        endedAt: null,
        tokens: null,
        background: true,
        actions: ['cancel']
      },
      {
        runId: 'child-1111',
        state: 'time',
        reason: 'time',
        startedAt: at(-4),
        endedAt: at(-3),
        tokens: 15300,
        background: false,
        actions: []
      }
    ]
  };

  beforeEach(() => {
    server.items = [doneTask, withSubAgents, queuedTask];
  });

  test('a row says how many sub-agents its run started, and the details list them', async () => {
    const u = user();
    await renderPage();
    expect(within(rowOf('user_e2e_user')).getByTestId('run-sub-agent-count')).toHaveTextContent(
      '2 sub-agents'
    );
    expect(screen.getAllByTestId('run-sub-agent-count')).toHaveLength(1);

    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    const [newest, older] = within(drawer).getAllByTestId('run-sub-agent');
    expect(within(newest).getByTestId('run-sub-agent-state')).toHaveTextContent('Running');
    expect(newest).toHaveTextContent('Works on after the answer');
    expect(newest).toHaveTextContent('Not ended yet');
    expect(newest).toHaveTextContent('Not counted');
    expect(within(older).getByTestId('run-sub-agent-state')).toHaveTextContent('Out of time');
    expect(within(older).getByTestId('run-sub-agent-reason')).toHaveTextContent(
      'It ran out of time before it finished'
    );
    expect(older).toHaveTextContent('15,300');
    // Only the one that works on after the answer can be stopped by itself.
    expect(within(drawer).getAllByTestId('run-sub-agent-stop')).toHaveLength(1);
    expect(within(older).queryByTestId('run-sub-agent-stop')).not.toBeInTheDocument();
  });

  test('an admin stops a sub-agent that works on after the answer, after a question', async () => {
    const u = user();
    await renderPage();
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    await u.click(within(drawer).getByRole('button', { name: 'Stop sub-agent 2…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Stop this run of user_e2e_user?');
    expect(dialog).toHaveTextContent('Sub-agent, started');
    expect(server.cancelled).toEqual([]);
    await u.click(within(dialog).getByRole('button', { name: 'Stop run' }));
    await settle();
    expect(server.cancelled).toEqual(['child-2222']);
  });

  test('the filter goes to the API, and is offered while sub-agents are on', async () => {
    const u = user();
    await renderPage('/admin/runs', { featuresMap: { subAgents: true } });
    await u.click(screen.getByLabelText('Only runs that started sub-agents'));
    await waitFor(() => expect(server.listCalls.at(-1).get('withSubAgents')).toBe('true'));
    expect(screen.getByTestId('location')).toHaveTextContent('withSubAgents=true');
  });

  test('the filter is not offered while sub-agents are off', async () => {
    await renderPage();
    expect(screen.queryByLabelText('Only runs that started sub-agents')).not.toBeInTheDocument();
  });

  test('the row of a sub-agent says where it stands, and offers its stop', async () => {
    const u = user();
    server.items = [
      {
        ...runningChat,
        runId: 'child-2222',
        kind: 'subagent',
        worker: null,
        parentRunId: 'chat-1111',
        subAgentCount: 0,
        subAgents: [],
        subAgent: { ...withSubAgents.subAgents[0] }
      }
    ];
    await renderPage('/admin/runs?kind=subagent');
    await u.click(within(rowOf('user_e2e_user')).getByRole('button', { name: 'Show details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Run details' });
    expect(within(drawer).getByTestId('run-detail-sub-agent')).toHaveTextContent('Running');
    expect(within(drawer).getByRole('button', { name: 'Stop run…' })).toBeVisible();
  });
});

describe('Admin → Runs: pause of unattended runs', () => {
  test('pause asks first, sends the drain time, and the card shows the pause', async () => {
    const u = user();
    await renderPage();
    const card = screen.getByTestId('unattended-pause-card');
    expect(card).toHaveTextContent('Running normally');
    const drain = within(card).getByRole('spinbutton', { name: 'Drain time (minutes)' });
    await u.clear(drain);
    await u.type(drain, '5');
    await u.click(within(card).getByRole('button', { name: 'Pause unattended runs…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Pause unattended runs?' });
    expect(dialog).toHaveTextContent('may finish for 5 minutes');
    await u.click(within(dialog).getByRole('button', { name: 'Pause unattended runs' }));
    await settle();
    expect(server.pauseBodies).toEqual([{ drainMinutes: 5 }]);
    // Focus moves to the card, as the Pause button is gone; the pause is said once.
    expect(within(card).getByRole('heading', { name: 'Unattended runs' })).toHaveFocus();
    expect(screen.getByTestId('announcer')).toHaveTextContent('Unattended runs are paused.');
    expect(within(card).queryByRole('status')).not.toBeInTheDocument();
    expect(card).toHaveAttribute('data-paused', 'true');
    expect(card).toHaveTextContent('may finish for 5 more minutes');
    // A queued unattended run waits for the resume, and says so.
    const queuedRow = screen
      .getAllByRole('row')
      .find(row => within(row).queryByText('st-1') && within(row).queryByText('Paused'));
    expect(queuedRow).toBeTruthy();
  });

  test('a stored pause shows as a card on a fresh load, and resume asks first', async () => {
    server.pause = {
      paused: true,
      since: at(-60),
      drainMinutes: 0,
      drainEndsAt: at(-60),
      draining: false,
      resumedAt: null
    };
    const u = user();
    await renderPage();
    const card = screen.getByTestId('unattended-pause-card');
    expect(card).toHaveAttribute('data-paused', 'true');
    expect(within(card).getByTestId('unattended-pause-status')).toHaveTextContent(
      'No unattended run starts until you resume them.'
    );
    expect(within(card).queryByRole('spinbutton')).not.toBeInTheDocument();

    const resume = within(card).getByRole('button', { name: 'Resume unattended runs…' });
    resume.focus();
    await u.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: 'Resume unattended runs?' });
    await u.click(within(dialog).getByRole('button', { name: 'Resume unattended runs' }));
    await settle();
    expect(server.resumed).toBe(1);
    expect(card).toHaveAttribute('data-paused', 'false');
  });

  test('one minute of drain time is “1 minute”, in the question and on the card', async () => {
    const u = user();
    await renderPage();
    const card = screen.getByTestId('unattended-pause-card');
    const drain = within(card).getByRole('spinbutton', { name: 'Drain time (minutes)' });
    await u.clear(drain);
    await u.type(drain, '1');
    await u.click(within(card).getByRole('button', { name: 'Pause unattended runs…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Pause unattended runs?' });
    expect(dialog).toHaveTextContent('may finish for 1 minute. After that');
    await u.click(within(dialog).getByRole('button', { name: 'Pause unattended runs' }));
    await settle();
    expect(within(card).getByTestId('unattended-pause-status')).toHaveTextContent(
      'may finish for 1 more minute.'
    );
  });

  test('a drain time outside 0 to 1440 whole minutes cannot be sent', async () => {
    const u = user();
    await renderPage();
    const card = screen.getByTestId('unattended-pause-card');
    const drain = within(card).getByRole('spinbutton', { name: 'Drain time (minutes)' });
    await u.clear(drain);
    await u.type(drain, '2000');
    expect(within(card).getByRole('button', { name: 'Pause unattended runs…' })).toBeDisabled();
    expect(drain).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('Admin → Scheduled Tasks links to the runs', () => {
  test('the Runs link of a task opens Admin → Runs filtered to its owner, and says so', async () => {
    expect(runsLinkOf({ ownerId: 'user_1' })).toBe('/admin/runs?kind=scheduled&user=user_1');
    expect(runsLinkOf({})).toBe('/admin/runs?kind=scheduled');

    makeAdminApiCall.mockReset();
    makeAdminApiCall.mockImplementation(async url => {
      if (url === '/admin/schedules') {
        return {
          data: {
            status: { active: true },
            settings: { enabled: true },
            items: [
              {
                id: 'st-1',
                name: 'Morning digest',
                appId: 'chat',
                ownerId: 'user_1',
                owner: { name: 'Owner 1' },
                status: 'active',
                scheduleDescription: 'Every day',
                consecutiveFailures: 0
              }
            ]
          }
        };
      }
      throw new Error(`unexpected admin call ${url}`);
    });
    render(
      <MemoryRouter>
        <AdminScheduledTasksPage />
      </MemoryRouter>
    );
    // The page has no filter for one task: the name says it lists all of the owner's runs.
    const link = await screen.findByRole('link', {
      name: 'Runs of all scheduled tasks of Owner 1'
    });
    expect(link).toHaveAttribute('href', '/admin/runs?kind=scheduled&user=user_1');
  });
});

describe('Admin → Runs: words and helpers', () => {
  const texts = (node, out = []) => {
    for (const value of Object.values(node)) {
      if (typeof value === 'string') out.push(value);
      else if (value && typeof value === 'object') texts(value, out);
    }
    return out;
  };

  test.each([
    ['en', en],
    ['de', de]
  ])('no text of the page in %s says job, lease or worker', (_, locale) => {
    const all = [...texts(locale.admin.runs), locale.admin.nav.runs];
    expect(all.length).toBeGreaterThan(80);
    expect(all.filter(text => /\b(jobs?|lease[sd]?|workers?|worker[ns]?)\b/i.test(text))).toEqual(
      []
    );
  });

  test('the English and German page have the same keys', () => {
    const keys = (node, prefix = '') =>
      Object.entries(node).flatMap(([key, value]) =>
        value && typeof value === 'object' ? keys(value, `${prefix}${key}.`) : [`${prefix}${key}`]
      );
    expect(keys(de.admin.runs).sort(byCodeUnit)).toEqual(keys(en.admin.runs).sort(byCodeUnit));
  });

  test('runListQuery sends only filters the API accepts', () => {
    const query = params => runListQuery(name => params[name] ?? '').toString();
    expect(query({ kind: 'chat', state: 'running', user: 'u1', needsAttention: 'true' })).toBe(
      'kind=chat&state=running&user=u1&needsAttention=true'
    );
    // A kind the API does not know is not sent: a hand-edited address would fail the list call,
    // and with it the pause card.
    expect(
      query({ kind: 'Chat answer', state: 'bogus', user: 'two words', needsAttention: 'yes' })
    ).toBe('');
  });

  test('the badge state comes from the server fields', () => {
    expect(runBadgeState({ state: 'cancelled' })).toBe('stopped');
    expect(runBadgeState({ state: 'running', stalled: true })).toBe('stalled');
    expect(runBadgeState({ state: 'failed', endReason: 'INTERRUPTED' })).toBe('interrupted');
    expect(runBadgeState({ state: 'queued', pool: 'unattended' }, { paused: true })).toBe('paused');
    expect(runBadgeState({ state: 'queued', pool: 'interactive' }, { paused: true })).toBe(
      'queued'
    );
    expect(runBadgeState({ state: 'needs_attention' })).toBe('needs_attention');
  });

  test('stop, elapsed time, process id and drain time', () => {
    expect(isStoppable({ state: 'waiting' })).toBe(true);
    expect(isStoppable({ state: 'running', cancelRequested: true })).toBe(false);
    expect(isStoppable({ state: 'needs_attention' })).toBe(false);
    // A sub-agent the answer waits for stops with the run that started it; one that works on
    // after the answer is stopped by itself, when the server offers it.
    expect(isStoppable({ kind: 'subagent', state: 'running' })).toBe(false);
    expect(
      isStoppable({ kind: 'subagent', state: 'running', subAgent: { actions: ['cancel'] } })
    ).toBe(true);
    expect(formatElapsed(45_000)).toBe('45 s');
    expect(formatElapsed(125 * 60_000)).toBe('2 h 5 min');
    expect(formatElapsed(26 * 3_600_000)).toBe('1 d 2 h');
    expect(elapsedMs(doneTask, NOW)).toBe(10 * 60_000);
    expect(processParts('abc:1:42')).toEqual({ start: 'abc', number: '1', pid: '42' });
    expect(processParts('something else')).toBeNull();
    expect(drainMinutesFrom('0')).toBe(0);
    expect(drainMinutesFrom('1440')).toBe(1440);
    expect(drainMinutesFrom('1441')).toBeNull();
    expect(drainMinutesFrom('1.5')).toBeNull();
    expect(
      drainMinutesLeft({ paused: true, drainEndsAt: new Date(NOW + 61_000).toISOString() }, NOW)
    ).toBe(2);
    expect(drainMinutesLeft({ paused: false }, NOW)).toBe(0);
  });
});

describe('Admin → Runs: waiting for an answer', () => {
  const waitingRow = (id, extra) => ({
    id,
    runId: `wf-${id}`,
    kind: 'question',
    createdAt: at(-90),
    expiresAt: null,
    workflow: { id: 'travel', name: { en: `Travel ${id}` } },
    stepTitle: 'Approve the trip',
    runStartedAt: at(-95),
    principal: { type: 'user', id: 'user_other' },
    waitsFor: { type: 'owner' },
    mayAnswer: false,
    ...extra
  });
  const forGroup = waitingRow('group', {
    waitsFor: { type: 'groups', groups: [{ id: 'legal', name: 'Legal team' }] },
    mayAnswer: true
  });

  /** Open the page and its second tab. */
  async function openWaiting(u) {
    await renderPage();
    await u.click(await screen.findByRole('tab', { name: /Waiting for an answer/ }));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Waiting for an answer/ })).toHaveAttribute(
        'aria-selected',
        'true'
      )
    );
  }

  beforeEach(() => {
    mockApi.fetchPendingInteractions.mockReset();
    mockApi.answerInteraction.mockReset().mockResolvedValue({});
    server.waiting = [
      waitingRow('owner'),
      forGroup,
      waitingRow('nobody', {
        principal: { type: 'system', id: 'system' },
        waitsFor: { type: 'admins' },
        mayAnswer: true
      })
    ];
  });

  test('says who can answer, and offers the answer only where an admin may give it', async () => {
    const u = user();
    await openWaiting(u);
    expect(screen.getByRole('tab', { name: /Waiting for an answer/ })).toHaveTextContent('3');
    expect(screen.getByTestId('location')).toHaveTextContent('/admin/runs?view=waiting');
    const answer = row => within(row).queryByRole('button', { name: 'Answer…' });

    const owner = rowOf('Travel owner');
    expect(within(owner).getByText('The person who started the run')).toBeInTheDocument();
    expect(within(owner).getByText('Step: Approve the trip')).toBeInTheDocument();
    expect(answer(owner)).toBeNull();
    expect(within(rowOf('Travel group')).getByText('Members of Legal team')).toBeInTheDocument();
    expect(answer(rowOf('Travel group'))).toBeVisible();
    const nobody = rowOf('Travel nobody');
    expect(within(nobody).getByText('An admin')).toBeInTheDocument();
    expect(within(nobody).getByText('No person')).toBeInTheDocument();
    expect(answer(nobody)).toBeVisible();
    // The question itself is read only when it is opened.
    expect(mockApi.fetchPendingInteractions).not.toHaveBeenCalled();
  });

  test('answers for a group, and the row goes away', async () => {
    const u = user();
    mockApi.fetchPendingInteractions.mockResolvedValue({
      items: [
        {
          id: 'group',
          runId: 'wf-group',
          kind: 'question',
          prompt: { message: 'Book this trip?', inputType: 'text' },
          policy: { approverGroups: ['legal'] },
          source: {},
          createdAt: at(-90)
        }
      ]
    });
    await openWaiting(u);
    await u.click(within(rowOf('Travel group')).getByRole('button', { name: 'Answer…' }));
    const drawer = await screen.findByTestId('waiting-answer-drawer');
    expect(await within(drawer).findByText('Book this trip?')).toBeInTheDocument();
    expect(drawer).toHaveTextContent('continues with the rights of user_other');
    await u.type(within(drawer).getByRole('textbox'), 'yes');
    server.waiting = server.waiting.filter(row => row.id !== 'group');
    await u.click(within(drawer).getByRole('button', { name: /submit|answer|send/i }));
    await waitFor(() =>
      expect(mockApi.answerInteraction).toHaveBeenCalledWith(
        'wf-group',
        'group',
        expect.objectContaining({ value: 'yes' }),
        { channel: 'queue' }
      )
    );
    await waitFor(() => expect(rowOf('Travel group')).toBeUndefined());
    expect(screen.getByTestId('runs-notice')).toHaveTextContent('The answer was sent.');
  });

  test('says so when the question was answered meanwhile', async () => {
    const u = user();
    mockApi.fetchPendingInteractions.mockResolvedValue({ items: [] });
    await openWaiting(u);
    await u.click(within(rowOf('Travel group')).getByRole('button', { name: 'Answer…' }));
    expect(await screen.findByTestId('waiting-answer-error')).toHaveTextContent(
      'This question was answered'
    );
  });

  test('stops the run of a question only its owner can answer', async () => {
    const u = user();
    await openWaiting(u);
    await u.click(within(rowOf('Travel owner')).getByRole('button', { name: 'Stop run…' }));
    server.waiting = [];
    await u.click(await screen.findByRole('button', { name: 'Stop run' }));
    await waitFor(() => expect(server.cancelled).toEqual(['wf-owner']));
    expect(await screen.findByText('No workflow run waits for an answer.')).toBeInTheDocument();
  });
});
