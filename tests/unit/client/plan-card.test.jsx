// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The plan card of a planned agent's answer (slice G, G6).
 *
 * - A run that writes its own plan (`refs.planned`) gives its answer one plan
 *   card, live and after a reload: the stored activity keeps the run id.
 * - The card lists the steps with their numbers and statuses, and says how
 *   many are done and how often the plan changed.
 * - The history says for each change which steps were added, changed and
 *   taken out, by their titles, and why, in words a non-developer reads.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createStreamState, reduceRunEvents, getRun } from '../../../shared/run/runReducer.js';
import { buildRunActivity } from '../../../shared/run/runActivity.js';
import { projectMessageRuns } from '../../../client/src/features/chat/runToMessage';
import { transformStoredMessage } from '../../../client/src/features/chat/hooks/useChatMessages';
import {
  numberedSteps,
  revisionText
} from '../../../client/src/features/chat/components/plan/planRevisionText';
import PlanCard from '../../../client/src/features/chat/components/plan/PlanCard';
import { withServerDecision } from './helpers/serverToolDecision.js';

const t = (key, fallback, options) => {
  const template = typeof fallback === 'string' ? fallback : key;
  const vars = (typeof fallback === 'object' ? fallback : options) || {};
  return template.replace(/\{\{(\w+)\}\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
};
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t, i18n: { language: 'en' } })
}));
const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('../../../client/src/api/client', () => ({
  __esModule: true,
  apiClient: { get: (...args) => mockGet(...args), post: (...args) => mockPost(...args) }
}));
let mockAuth = null;
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  __esModule: true,
  useOptionalAuth: () => mockAuth
}));
let mockFlags = {};
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  useFeatureFlags: () => ({ isEnabled: (key, fallback) => mockFlags[key] ?? fallback })
}));
const mockNavigate = jest.fn();
let mockWorkflowSettings = null;
jest.mock('../../../client/src/features/workflows/hooks/useUserWorkflows', () => ({
  __esModule: true,
  useUserWorkflowSettings: () => ({ settings: mockWorkflowSettings, loading: false })
}));
jest.mock('react-router-dom', () => ({
  __esModule: true,
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate
}));
// `debugLog` reads `import.meta`, which this jest setup cannot load.
jest.mock('../../../client/src/utils/debugLog', () => ({
  __esModule: true,
  debugLog: () => {}
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const env = (seq, type, data = {}, runId = 'chat-1') => ({
  v: 2,
  seq,
  runId,
  ts: `2026-12-19T10:00:${String(seq).padStart(2, '0')}.000Z`,
  type,
  data: withServerDecision(type, data)
});

const PLAN = {
  runId: 'plan-1',
  status: 'running',
  revision: 3,
  definitionHash: 'sha256:abc',
  locked: false,
  steps: [
    { id: 'start', kind: 'start', title: 'Start', status: 'completed', chatVisible: false },
    { id: 'research', kind: 'agent-step', title: 'Find suppliers', status: 'completed' },
    { id: 'each', kind: 'for-each', title: 'For each supplier', status: 'running' },
    {
      id: 'draft',
      kind: 'agent-step',
      title: 'Draft a question',
      status: 'running',
      parent: 'each'
    },
    { id: 'write', kind: 'agent-step', title: 'Write the comparison', status: 'pending' }
  ]
};

const REVISIONS = {
  items: [
    { revision: 1, cause: null, changes: null, titles: null, stepCount: 4 },
    {
      revision: 2,
      cause: { callId: 'c1', toolId: 'plan_set', reason: 'Found a second region.' },
      titles: { added: ['For each supplier', 'Draft a question'], changed: [], removed: [] },
      createdAt: '2026-12-19T10:01:00.000Z'
    },
    {
      revision: 3,
      cause: { callId: 'c2', toolId: 'plan_close_step' },
      titles: { added: [], changed: [], removed: ['Check prices'] },
      createdAt: '2026-12-19T10:02:00.000Z'
    }
  ],
  nextCursor: null,
  locked: false
};

beforeEach(() => {
  mockGet.mockReset();
  mockGet.mockImplementation(url =>
    Promise.resolve({ data: url.endsWith('/plan/revisions') ? REVISIONS : PLAN })
  );
});

describe('which answer shows a plan', () => {
  const chatRun = [
    env(1, 'run/started', { kind: 'chat', refs: {} }),
    env(2, 'step/delta', { step: 0, kind: 'text', content: 'The comparison.' }),
    env(3, 'run/ended', { status: 'completed', finishReason: 'stop' })
  ];
  const childRun = planned => [
    env(
      1,
      'run/started',
      { kind: 'workflow', parentRunId: 'chat-1', refs: planned ? { planned: true } : {} },
      'plan-1'
    )
  ];

  it('names the run that writes its own plan, live and after a reload', () => {
    const state = reduceRunEvents(createStreamState(), [...chatRun, ...childRun(true)]);
    const run = getRun(state, 'chat-1');
    const child = getRun(state, 'plan-1');
    expect(projectMessageRuns(run, [child]).extras.planRunId).toBe('plan-1');

    const activity = buildRunActivity(run, [child]);
    expect(activity.planRunId).toBe('plan-1');
    const stored = transformStoredMessage({
      id: 'm1',
      role: 'assistant',
      content: 'The comparison.',
      activity
    });
    expect(stored.planRunId).toBe('plan-1');
  });

  it('shows no plan for a workflow that follows a fixed definition', () => {
    const state = reduceRunEvents(createStreamState(), [...chatRun, ...childRun(false)]);
    const run = getRun(state, 'chat-1');
    const child = getRun(state, 'plan-1');
    expect(projectMessageRuns(run, [child]).extras.planRunId).toBeUndefined();
    expect(buildRunActivity(run, [child])?.planRunId).toBeUndefined();
  });
});

describe('the words of a change to the plan', () => {
  it('names the steps by their titles and says why', () => {
    expect(revisionText(t, REVISIONS.items[0])).toEqual({
      heading: 'First plan',
      changes: [],
      why: null
    });
    expect(revisionText(t, REVISIONS.items[1])).toEqual({
      heading: 'Change 1',
      changes: ['Added: For each supplier, Draft a question'],
      why: 'Found a second region.'
    });
    expect(revisionText(t, REVISIONS.items[2])).toEqual({
      heading: 'Change 2',
      changes: ['Taken out: Check prices'],
      why: 'The agent took out a step it no longer needs.'
    });
  });

  it('says so when no step changed, and why without a reason of the agent', () => {
    const text = revisionText(t, {
      revision: 2,
      cause: { callId: 'c', toolId: 'plan_set' },
      titles: { added: [], changed: [], removed: [] }
    });
    expect(text.changes).toEqual(['No step changed.']);
    expect(text.why).toBe('The agent changed the plan while it worked.');
  });

  it('numbers the steps of a loop under the loop, and leaves out the start', () => {
    expect(numberedSteps(PLAN.steps).map(row => row.number)).toEqual(['1.', '2.', '2.1.', '3.']);
  });
});

describe('the plan card', () => {
  it('lists the steps with their statuses, and how often the plan changed', async () => {
    render(<PlanCard runId="plan-1" />);
    const steps = await screen.findByTestId('plan-steps');
    const rows = within(steps).getAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      '1.Find suppliersDone',
      '2.For each supplierRunning',
      '2.1.Draft a questionRunning',
      '3.Write the comparisonNot started'
    ]);
    expect(screen.getByTestId('plan-summary')).toHaveTextContent('1 of 3 steps done');
    expect(screen.getByText('Changed 2 times')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/runs/plan-1/plan', { params: { lang: 'en' } });
  });

  it('shows under a step what it does', async () => {
    mockGet.mockResolvedValue({
      data: {
        ...PLAN,
        steps: PLAN.steps.map(step =>
          step.id === 'draft'
            ? {
                ...step,
                activity: {
                  items: [{ id: 'x', kind: 'tool', label: 'List tickets', status: 'running' }]
                }
              }
            : step
        )
      }
    });
    render(<PlanCard runId="plan-1" loading />);
    const activity = await screen.findByTestId('step-activity-draft');
    expect(activity.closest('li')).toHaveTextContent('Draft a question');
    expect(within(activity).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByTestId('step-activity-research')).toBeNull();
  });

  it('opens the history of the plan by keyboard-operable button', async () => {
    render(<PlanCard runId="plan-1" />);
    const toggle = await screen.findByRole('button', { name: 'History of the plan' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const history = await screen.findByTestId('plan-history');
    expect(history).toHaveTextContent('First plan');
    expect(history).toHaveTextContent('Added: For each supplier, Draft a question');
    expect(history).toHaveTextContent('Why: Found a second region.');
    expect(history).toHaveTextContent('Taken out: Check prices');
  });

  it('says so when the plan is no longer kept', async () => {
    mockGet.mockImplementation(() => Promise.reject(new Error('404')));
    render(<PlanCard runId="plan-1" />);
    await waitFor(() =>
      expect(screen.getByTestId('plan-card')).toHaveTextContent(
        'The plan of this answer cannot be shown.'
      )
    );
  });

  it('says so when a plan it showed is no longer kept, and keeps it after another failure', async () => {
    const { rerender } = render(<PlanCard runId="plan-1" version="a" />);
    await screen.findByTestId('plan-steps');
    mockGet.mockImplementation(() => Promise.reject(new Error('offline')));
    rerender(<PlanCard runId="plan-1" version="b" />);
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('plan-steps')).toBeInTheDocument();
    mockGet.mockImplementation(() =>
      Promise.reject(Object.assign(new Error('gone'), { response: { status: 404 } }))
    );
    rerender(<PlanCard runId="plan-1" version="c" />);
    await waitFor(() =>
      expect(screen.getByTestId('plan-card')).toHaveTextContent(
        'The plan of this answer cannot be shown.'
      )
    );
  });

  it('says so when the definition of a plan it showed was removed', async () => {
    const { rerender } = render(<PlanCard runId="plan-1" version="a" />);
    await screen.findByTestId('plan-steps');
    mockGet.mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error('gone'), {
          response: { status: 409, data: { code: 'WORKFLOW_DEFINITION_MISSING' } }
        })
      )
    );
    rerender(<PlanCard runId="plan-1" version="b" />);
    await waitFor(() =>
      expect(screen.getByTestId('plan-card')).toHaveTextContent(
        'The plan of this answer cannot be shown.'
      )
    );
  });

  it('keeps a read that a step change overtakes, and reads once more after it', async () => {
    let answer;
    mockGet.mockImplementation(
      () =>
        new Promise(resolve => {
          answer = resolve;
        })
    );
    const { rerender } = render(<PlanCard runId="plan-1" version="a" />);
    rerender(<PlanCard runId="plan-1" version="b" />);
    rerender(<PlanCard runId="plan-1" version="c" />);
    expect(mockGet).toHaveBeenCalledTimes(1);
    await act(async () => {
      answer({ data: PLAN });
    });
    expect(screen.getByTestId('plan-steps')).toBeInTheDocument();
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  });

  it('keeps a slow read and plans the next one after it, also for a paused run', async () => {
    jest.useFakeTimers();
    try {
      let answer;
      mockGet.mockImplementation(
        () =>
          new Promise(resolve => {
            answer = resolve;
          })
      );
      render(<PlanCard runId="plan-1" loading />);
      // Longer than one refresh: no second read starts while the first is open.
      act(() => {
        jest.advanceTimersByTime(10_000);
      });
      expect(mockGet).toHaveBeenCalledTimes(1);
      answer({ data: { ...PLAN, status: 'paused' } });
      await waitFor(() => expect(screen.getByTestId('plan-steps')).toBeInTheDocument());
      act(() => {
        jest.advanceTimersByTime(5_000);
      });
      expect(mockGet).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('saving a finished plan as a workflow', () => {
  const { MemoryRouter } = jest.requireActual('react-router-dom');
  const DONE = { ...PLAN, status: 'completed', locked: false };

  beforeEach(() => {
    mockAuth = { isAuthenticated: true };
    mockFlags = { workflows: true, userWorkflows: true };
    mockWorkflowSettings = { canCreate: true };
    mockPost.mockReset();
    mockNavigate.mockReset();
    mockGet.mockImplementation(url =>
      Promise.resolve({ data: url.endsWith('/plan/revisions') ? REVISIONS : DONE })
    );
  });

  it('saves the plan and opens the new workflow in the editor', async () => {
    mockPost.mockResolvedValue({ data: { id: 'uwf_abc' } });
    render(
      <MemoryRouter>
        <PlanCard runId="plan-1" />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Save as workflow' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/workflows/mine/uwf_abc'));
    expect(mockPost).toHaveBeenCalledWith('/user-workflows/_from-plan', { runId: 'plan-1' });
  });

  it('says why when the plan cannot be saved', async () => {
    mockPost.mockRejectedValue({ response: { data: { detail: 'Web search is not available' } } });
    render(
      <MemoryRouter>
        <PlanCard runId="plan-1" />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Save as workflow' }));
    expect(await screen.findByTestId('plan-save-as-workflow-error')).toHaveTextContent(
      'Web search is not available'
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('is not offered while the plan runs, without personal workflows, or outside a router', async () => {
    mockGet.mockImplementation(() => Promise.resolve({ data: { ...DONE, status: 'running' } }));
    const { unmount } = render(
      <MemoryRouter>
        <PlanCard runId="plan-1" />
      </MemoryRouter>
    );
    await screen.findByTestId('plan-steps');
    expect(screen.queryByTestId('plan-save-as-workflow')).toBeNull();
    unmount();

    mockGet.mockImplementation(() => Promise.resolve({ data: DONE }));
    mockFlags = { workflows: true, userWorkflows: false };
    const second = render(
      <MemoryRouter>
        <PlanCard runId="plan-1" />
      </MemoryRouter>
    );
    await screen.findByTestId('plan-steps');
    expect(screen.queryByTestId('plan-save-as-workflow')).toBeNull();
    second.unmount();

    mockFlags = { workflows: true, userWorkflows: true };
    render(<PlanCard runId="plan-1" />);
    await screen.findByTestId('plan-steps');
    expect(screen.queryByTestId('plan-save-as-workflow')).toBeNull();
  });

  it('is not offered to a person who may not create workflows', async () => {
    mockWorkflowSettings = { canCreate: false };
    render(
      <MemoryRouter>
        <PlanCard runId="plan-1" />
      </MemoryRouter>
    );
    await screen.findByTestId('plan-steps');
    expect(screen.queryByTestId('plan-save-as-workflow')).toBeNull();
  });
});
