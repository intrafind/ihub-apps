// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import UserWorkflowCard from '../../../client/src/features/workflows/components/UserWorkflowCard';
import {
  userWorkflowErrorMessage,
  userWorkflowProblemsByStep
} from '../../../client/src/features/workflows/utils/userWorkflowErrors';

/**
 * Personal workflows in the client: the card shows only the actions the
 * server's permissions allow, and a refused save is shown on the steps it
 * names.
 */

jest.mock('../../../client/src/features/workflows/editor/steps/useStepCatalog', () => ({
  __esModule: true,
  default: () => ({ models: null, tools: null })
}));
const mockTranslation = {
  t: (key, fallback, options) => {
    const text = typeof fallback === 'string' ? fallback : (fallback?.defaultValue ?? key);
    const values = typeof fallback === 'object' ? fallback : options || {};
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '');
  },
  i18n: { language: 'en' }
};
// "When it runs" has its own test (workflow-when-it-runs).
jest.mock('../../../client/src/features/workflows/editor/triggers/WhenItRunsSection', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/workflows/hooks/useUserWorkflows', () => ({
  __esModule: true,
  useUserWorkflowSettings: () => ({ settings: null, loading: false })
}));
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => mockTranslation
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchUserWorkflow: jest.fn(),
  createUserWorkflow: jest.fn(),
  updateUserWorkflow: jest.fn(),
  draftUserWorkflow: jest.fn(),
  draftUserWorkflowSteps: jest.fn()
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => () => {}
}));

// The panel has its own test (workflow-test-panel); here: the fields it is given.
jest.mock('../../../client/src/features/workflows/components/WorkflowTestPanel', () => {
  const { startFieldsOf } = jest.requireActual(
    '../../../client/src/features/workflows/utils/workflowStart'
  );
  return {
    __esModule: true,
    default: ({ workflow }) => (
      <output data-testid="test-fields">{JSON.stringify(startFieldsOf(workflow, 'en'))}</output>
    )
  };
});

const t = mockTranslation.t;

function card(overrides = {}) {
  const handlers = {
    onRun: jest.fn(),
    onEdit: jest.fn(),
    onShare: jest.fn(),
    onDuplicate: jest.fn(),
    onDelete: jest.fn()
  };
  const workflow = {
    id: 'uwf_1',
    name: { en: 'Contract review' },
    description: { en: 'Find contracts and summarise each one.' },
    scope: 'mine',
    stepCount: 4,
    shares: [],
    permissions: {
      canView: true,
      canRun: true,
      canEdit: true,
      canShare: true,
      canDuplicate: true,
      canDelete: true
    },
    ...overrides
  };
  render(
    <MemoryRouter>
      <UserWorkflowCard workflow={workflow} {...handlers} />
    </MemoryRouter>
  );
  return { workflow, handlers };
}

describe('UserWorkflowCard', () => {
  test('the owner can run, edit and open the menu; the Start step is not counted', () => {
    const { workflow, handlers } = card();
    expect(screen.getByText('3 steps')).toBeInTheDocument();
    expect(screen.getByText('Only you')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Contract review' }));
    expect(handlers.onRun).toHaveBeenCalledWith(workflow);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Contract review' }));
    expect(handlers.onEdit).toHaveBeenCalledWith(workflow);
    expect(
      screen.getByRole('button', { name: 'More actions for Contract review' })
    ).toBeInTheDocument();
  });

  test('shared for use: run and view steps, no edit, says whose it is', () => {
    card({
      scope: 'shared',
      ownerName: 'Carol',
      shares: undefined,
      permissions: { canView: true, canRun: true, canDuplicate: true }
    });
    expect(screen.getByText('Shared by Carol')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Contract review' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'View steps of Contract review' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Contract review' })).toBeNull();
  });

  test('suspended share: view only, with the reason', () => {
    const { workflow, handlers } = card({
      scope: 'shared',
      ownerName: 'Carol',
      permissions: { canView: true, suspended: true }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Contract review' }));
    expect(handlers.onRun).not.toHaveBeenCalled();
    expect(handlers.onEdit).toHaveBeenCalledWith(workflow);
    expect(screen.getByText(/the owner can no longer share it/)).toBeInTheDocument();
  });
});

describe('userWorkflowProblemsByStep', () => {
  const steps = [
    { id: 'start', kind: 'start' },
    { id: 'find', kind: 'find-documents' },
    { id: 'file', kind: 'action' }
  ];
  const refusal = details => ({ response: { data: { code: 'X', details } } });

  test('a step that is not allowed, a denied capability and a schema issue land on their steps', () => {
    const byStep = userWorkflowProblemsByStep(
      refusal({
        problems: [{ stepId: 'file', message: 'This action is not available.' }],
        denied: [{ steps: ['file', 'find'], message: 'You may not use Jira.' }],
        issues: [{ path: 'steps.1.query', message: 'Required' }]
      }),
      steps
    );
    expect(byStep).toEqual({
      file: ['This action is not available.', 'You may not use Jira.'],
      find: ['You may not use Jira.', 'Required']
    });
  });

  test('nothing to show for an error without details', () => {
    expect(userWorkflowProblemsByStep(new Error('offline'), steps)).toEqual({});
  });
});

describe('userWorkflowErrorMessage', () => {
  test('a conflict and the limit get their own texts; otherwise the server detail', () => {
    const withCode = (code, detail) => ({ response: { data: { code, detail } } });
    expect(userWorkflowErrorMessage(withCode('REVISION_CONFLICT'), t)).toMatch(/changed this/);
    expect(userWorkflowErrorMessage(withCode('QUOTA_USER_WORKFLOWS'), t)).toMatch(/maximum/);
    expect(userWorkflowErrorMessage(withCode('USER_WORKFLOW_FORBIDDEN', 'Nope'), t)).toBe('Nope');
  });

  test('says too many descriptions only when the drafting budget refused', () => {
    const limited = details => ({
      response: { data: { code: 'RATE_LIMITED', detail: 'The model is busy', details } }
    });
    expect(userWorkflowErrorMessage(limited({ limiter: 'appRevise' }), t)).toMatch(
      /described many steps/
    );
    expect(userWorkflowErrorMessage(limited(undefined), t)).toBe('The model is busy');
  });
});

describe('UserWorkflowEditorPage for someone who may only run it', () => {
  it('shows the steps as an outline, with nothing to change and no save bar', async () => {
    const { createMemoryRouter, RouterProvider } = jest.requireActual('react-router-dom');
    const api = jest.requireMock('../../../client/src/api');
    api.fetchUserWorkflow.mockResolvedValue({
      id: 'uwf_1',
      permissions: { canView: true, canRun: true, canEdit: false },
      workflow: {
        name: { en: 'Contract review' },
        steps: [
          { id: 'start', kind: 'start' },
          { id: 'summary', kind: 'agent-step', instructions: 'Summarise.' }
        ]
      }
    });
    const { default: Page } =
      await import('../../../client/src/features/workflows/pages/UserWorkflowEditorPage');
    const router = createMemoryRouter(
      [{ path: '/workflows/mine/:workflowId', element: <Page /> }],
      {
        initialEntries: ['/workflows/mine/uwf_1']
      }
    );
    render(<RouterProvider router={router} />);
    expect(await screen.findByTestId('user-workflow-outline')).toBeInTheDocument();
    expect(screen.getByTestId('outline-step-summary')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove|add step|save/i })).not.toBeInTheDocument();
  });
});

describe('UserWorkflowEditorPage for a workflow that exists', () => {
  it('changes the saved steps in the conversation, which can be closed and opened again', async () => {
    const { createMemoryRouter, RouterProvider } = jest.requireActual('react-router-dom');
    const api = jest.requireMock('../../../client/src/api');
    api.fetchUserWorkflow.mockResolvedValueOnce({
      id: 'uwf_1',
      revision: 1,
      permissions: { canEdit: true },
      workflow: {
        name: { en: 'Digest' },
        steps: [
          { id: 'start', kind: 'start' },
          { id: 'sum', kind: 'agent-step', title: { en: 'Summarise' }, instructions: 'Sum it up.' }
        ]
      }
    });
    api.draftUserWorkflow.mockReset();
    api.draftUserWorkflow.mockResolvedValueOnce({
      name: '',
      description: '',
      reply: 'Done.',
      steps: [
        { id: 'sum', task: 'Two lines.' },
        { kind: 'assistant', title: 'Dates', task: 'List them.' }
      ]
    });
    const { default: Page } =
      await import('../../../client/src/features/workflows/pages/UserWorkflowEditorPage');
    const router = createMemoryRouter(
      [{ path: '/workflows/mine/:workflowId', element: <Page /> }],
      { initialEntries: ['/workflows/mine/uwf_1'] }
    );
    render(<RouterProvider router={router} />);
    const conversation = await screen.findByTestId('workflow-conversation');
    const box = within(conversation).getByLabelText('What should change?');
    fireEvent.change(box, { target: { value: 'Shorter, and list the dates' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await within(conversation).findByText('Done.')).toBeInTheDocument();
    expect(within(conversation).getByText('1 step added. 1 step changed.')).toBeInTheDocument();
    expect(api.draftUserWorkflow.mock.calls[0][0].workflowId).toBe('uwf_1');
    expect(screen.getAllByTestId('conversation-step')).toHaveLength(2);

    fireEvent.click(within(conversation).getByRole('button', { name: 'Close the conversation' }));
    expect(screen.queryByTestId('workflow-conversation')).not.toBeInTheDocument();
    expect(screen.getByTestId('describe-step')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('open-workflow-conversation'));
    expect(screen.getByTestId('workflow-conversation')).toBeInTheDocument();
  });
});

describe('the test of a personal workflow', () => {
  it('asks for the Start inputs', async () => {
    const { createMemoryRouter, RouterProvider } = jest.requireActual('react-router-dom');
    const api = jest.requireMock('../../../client/src/api');
    api.fetchUserWorkflow.mockResolvedValueOnce({
      id: 'uwf_1',
      revision: 1,
      permissions: { canEdit: true },
      workflow: {
        name: { en: 'Digest' },
        steps: [
          { id: 'start', kind: 'start', inputs: { topic: { type: 'text', required: true } } },
          { id: 'sum', kind: 'agent-step', instructions: 'Sum it up.' }
        ]
      }
    });
    const { default: Page } =
      await import('../../../client/src/features/workflows/pages/UserWorkflowEditorPage');
    const router = createMemoryRouter(
      [{ path: '/workflows/mine/:workflowId', element: <Page /> }],
      { initialEntries: ['/workflows/mine/uwf_1'] }
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
    expect(await screen.findByTestId('test-fields')).toHaveTextContent('topic');
  });
});

describe('UserWorkflowEditorPage for a new workflow', () => {
  async function openNew() {
    const { createMemoryRouter, RouterProvider } = jest.requireActual('react-router-dom');
    const { default: Page } =
      await import('../../../client/src/features/workflows/pages/UserWorkflowEditorPage');
    const router = createMemoryRouter(
      [{ path: '/workflows/mine/:workflowId', element: <Page /> }],
      { initialEntries: ['/workflows/mine/new'] }
    );
    render(<RouterProvider router={router} />);
  }

  it("builds the steps from a conversation and sends the person's edits with the next message", async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    api.draftUserWorkflow
      .mockResolvedValueOnce({
        name: 'Contract risks',
        description: '',
        reply: 'I built 2 steps.',
        steps: [
          { kind: 'find', title: 'Find contracts', lookFor: 'supplier contracts' },
          { kind: 'report', title: 'Risk report', task: 'Write a report of the risks.' }
        ]
      })
      .mockResolvedValueOnce({ name: '', description: '', reply: 'Which risks?', steps: null });
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    const box = within(conversation).getByLabelText('What should the workflow do?');
    fireEvent.change(box, { target: { value: 'Find supplier contracts and report the risks' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await within(conversation).findByText('I built 2 steps.')).toBeInTheDocument();
    expect(within(conversation).getByText('2 steps added.')).toBeInTheDocument();
    expect(screen.getAllByTestId('conversation-step')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /: Find contracts$/ })).toBeInTheDocument();
    const [request] = api.draftUserWorkflow.mock.calls[0];
    expect(request.messages).toEqual([
      { role: 'user', text: 'Find supplier contracts and report the risks' }
    ]);
    expect(request.workflowId).toBeNull();
    // No "Describe the next step" beside the conversation.
    expect(screen.queryByTestId('describe-step')).not.toBeInTheDocument();

    const followUp = within(conversation).getByLabelText('What should change?');
    fireEvent.change(followUp, { target: { value: 'Only high risks' } });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    expect(await within(conversation).findByText('Which risks?')).toBeInTheDocument();
    const [second] = api.draftUserWorkflow.mock.calls[1];
    expect(second.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(second.workflow.steps.map(step => step.kind)).toEqual([
      'start',
      'find-documents',
      'agent-step'
    ]);
    expect(second.workflow.name).toEqual({ en: 'Contract risks' });
  });

  it('keeps the words of a failed message to send again', async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    api.draftUserWorkflow.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 502 }));
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    const box = within(conversation).getByLabelText('What should the workflow do?');
    fireEvent.change(box, { target: { value: 'Find contracts' } });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    expect(await screen.findByTestId('workflow-conversation-error')).toBeInTheDocument();
    expect(within(conversation).getByLabelText('What should the workflow do?')).toHaveValue(
      'Find contracts'
    );
    expect(screen.queryByTestId('workflow-conversation-log')).not.toBeInTheDocument();
  });

  it('takes back the last answer with Undo last change', async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    api.draftUserWorkflow.mockResolvedValueOnce({
      name: 'Contract risks',
      description: '',
      reply: 'I built 1 step.',
      steps: [{ kind: 'report', title: 'Risk report', task: 'Write a report of the risks.' }]
    });
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    expect(screen.queryByTestId('workflow-conversation-undo')).not.toBeInTheDocument();
    fireEvent.change(within(conversation).getByLabelText('What should the workflow do?'), {
      target: { value: 'Report the risks' }
    });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('button', { name: /Risk report/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo last change' }));
    expect(screen.queryByRole('button', { name: /Risk report/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-step')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workflow-conversation-undo')).not.toBeInTheDocument();
  });

  it('holds Create while an answer is on its way, and keeps a follow-up typed meanwhile', async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    let fail;
    api.draftUserWorkflow.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    const box = within(conversation).getByLabelText('What should the workflow do?');
    fireEvent.change(box, { target: { value: 'Find contracts' } });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('button', { name: 'Create workflow' })).toBeDisabled();
    fireEvent.change(within(conversation).getByRole('textbox'), {
      target: { value: 'and the end dates' }
    });
    await act(async () => {
      fail(Object.assign(new Error('boom'), { status: 502 }));
    });
    expect(screen.getByRole('button', { name: 'Create workflow' })).toBeEnabled();
    expect(within(conversation).getByRole('textbox')).toHaveValue('and the end dates');
  });

  it('drops an answer that comes after Discard', async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    let answer;
    api.draftUserWorkflow.mockReturnValueOnce(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    fireEvent.change(within(conversation).getByLabelText('What should the workflow do?'), {
      target: { value: 'Find contracts and report' }
    });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    await act(async () => {
      answer({
        name: 'Late',
        description: '',
        reply: 'Too late.',
        steps: [{ kind: 'report', title: 'Late report', task: 'Report.' }]
      });
    });
    expect(screen.queryByRole('button', { name: /Late report/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-step')).not.toBeInTheDocument();
  });

  it('keeps Create held for a message sent after Discard when the earlier answer arrives', async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    let first;
    api.draftUserWorkflow
      .mockReturnValueOnce(
        new Promise(resolve => {
          first = resolve;
        })
      )
      .mockReturnValueOnce(new Promise(() => {}));
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    fireEvent.change(within(conversation).getByLabelText('What should the workflow do?'), {
      target: { value: 'Find contracts and report' }
    });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    const again = await screen.findByTestId('workflow-conversation');
    fireEvent.change(within(again).getByLabelText('What should the workflow do?'), {
      target: { value: 'Find invoices and report' }
    });
    fireEvent.click(within(again).getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('button', { name: 'Create workflow' })).toBeDisabled();
    await act(async () => {
      first({ name: 'Late', description: '', reply: 'Too late.', steps: [] });
    });
    expect(screen.getByRole('button', { name: 'Create workflow' })).toBeDisabled();
  });

  it('keeps a step added by hand meanwhile under the id of a step removed by hand', async () => {
    const api = jest.requireMock('../../../client/src/api');
    api.draftUserWorkflow.mockReset();
    let second;
    api.draftUserWorkflow
      .mockResolvedValueOnce({
        name: 'Risks',
        description: '',
        reply: 'I built 2 steps.',
        steps: [
          { kind: 'report', title: 'First report', task: 'Write the first report.' },
          { kind: 'report', title: 'Second report', task: 'Write the second report.' }
        ]
      })
      .mockReturnValueOnce(
        new Promise(resolve => {
          second = resolve;
        })
      );
    await openNew();
    const conversation = await screen.findByTestId('workflow-conversation');
    fireEvent.change(within(conversation).getByLabelText('What should the workflow do?'), {
      target: { value: 'Report the risks twice' }
    });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    await screen.findByRole('button', { name: /Second report/ });
    const [firstId, secondId] = screen
      .getAllByTestId(/^step-row-/)
      .map(row => row.dataset.testid.slice('step-row-'.length))
      .filter(id => id !== 'start');
    fireEvent.change(within(conversation).getByLabelText('What should change?'), {
      target: { value: 'Only one report' }
    });
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }));
    // While the answer is on its way: remove the second step, then copy the first, which
    // gets the id the second had.
    const rowOf = id => screen.getByTestId(`step-row-${id}`);
    fireEvent.click(within(rowOf(secondId)).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(rowOf(firstId)).getByRole('button', { name: 'Duplicate' }));
    expect(screen.getByTestId(`step-row-${secondId}`)).toBeInTheDocument();
    await act(async () => {
      second({ name: '', description: '', reply: 'I removed a step.', steps: [{ id: firstId }] });
    });
    expect(screen.getByTestId(`step-row-${firstId}`)).toBeInTheDocument();
    expect(screen.getByTestId(`step-row-${secondId}`)).toBeInTheDocument();
  });

  it('closes the conversation for "Start with an empty list" and offers Describe the next step', async () => {
    await openNew();
    fireEvent.click(await screen.findByRole('button', { name: 'Start with an empty list' }));
    expect(screen.queryByTestId('workflow-conversation')).not.toBeInTheDocument();
    expect(screen.getByTestId('describe-step')).toBeInTheDocument();
  });
});
