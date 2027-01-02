// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import RunPlan from '../../../client/src/features/workflows/components/RunPlan';
import WorkflowTestPanel from '../../../client/src/features/workflows/components/WorkflowTestPanel';
import { stepsThatAct } from '../../../client/src/features/workflows/utils/workflowTest';
import useWorkflowExecution from '../../../client/src/features/workflows/hooks/useWorkflowExecution';
import { apiClient } from '../../../client/src/api/client';

/**
 * Testing a workflow from its editor: the panel names what a test may do,
 * sends the workflow as it stands, and shows the run with what each step read
 * and returned.
 */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span aria-hidden="true" />
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildAppHref: path => path,
  buildApiUrl: path => `/api/${path}`
}));
jest.mock('../../../client/src/api/client', () => ({ apiClient: { get: jest.fn() } }));
jest.mock('../../../client/src/features/workflows/hooks/useWorkflowExecution', () => ({
  __esModule: true,
  default: jest.fn()
}));
jest.mock('../../../client/src/features/workflows/components/RunResult', () => ({
  __esModule: true,
  default: () => <div data-testid="result" />
}));
jest.mock('../../../client/src/features/workflows/components/HumanCheckpoint', () => ({
  __esModule: true,
  default: ({ checkpoint }) => <div data-testid="checkpoint">{checkpoint.message}</div>
}));
jest.mock('../../../client/src/features/chat/components/NeedsAttentionCard', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/upload/components/UnifiedUploader', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/workflows/components/WorkflowFileSources', () => ({
  AddFilesButton: () => null,
  SearchField: () => null
}));

const WORKFLOW = {
  schemaVersion: 2,
  name: { en: 'Brief' },
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text', required: true, label: { en: 'Topic' } } }
    },
    { id: 'write', kind: 'agent-step', title: { en: 'Write it' }, tools: ['crm'] },
    { id: 'look', kind: 'agent-step', title: { en: 'Look it up' }, tools: ['web-search'] },
    { id: 'send', kind: 'action', title: { en: 'Send it' }, tool: 'mail.send' }
  ]
};

const PLAN = {
  runId: 'wf-exec-1',
  status: 'running',
  valuesAvailable: true,
  definitionHash: 'sha256:0123456789abcdef',
  steps: [
    { id: 'start', kind: 'start', title: 'Start', status: 'completed' },
    { id: 'write', kind: 'agent-step', title: 'Write it', status: 'completed' },
    { id: 'send', kind: 'action', title: 'Send it', status: 'pending' }
  ]
};

const VALUES = {
  start: {
    id: 'start',
    kind: 'start',
    status: 'completed',
    inputs: [{ name: 'Topic', from: [{ kind: 'person' }], value: 'Rivers', shortened: false }],
    output: null,
    error: null,
    loop: null
  },
  write: {
    id: 'write',
    kind: 'agent-step',
    status: 'completed',
    model: 'test-model',
    inputs: [
      { name: 'topic', from: [{ kind: 'input', title: 'topic' }], value: 'Rivers', shortened: true }
    ],
    output: { value: { text: 'The Danube is long.' }, shortened: false },
    error: null,
    loop: null
  }
};

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false }
  });
});

beforeEach(() => {
  window.matchMedia = jest.fn().mockReturnValue({
    matches: true,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn()
  });
  apiClient.get.mockReset();
  apiClient.get.mockImplementation(async url => {
    const step = /\/plan\/steps\/(\w+)$/.exec(url)?.[1];
    return { data: step ? VALUES[step] : PLAN };
  });
  useWorkflowExecution.mockReturnValue({
    state: { status: 'running', completedNodes: [], data: {} },
    loading: false,
    error: null,
    respondToCheckpoint: jest.fn(),
    cancelExecution: jest.fn(),
    refetch: jest.fn()
  });
});

const renderPanel = (props = {}) => {
  const all = {
    workflow: WORKFLOW,
    onTest: jest.fn().mockResolvedValue({ executionId: 'wf-exec-1' }),
    errorMessage: err => err.message,
    onProblems: jest.fn(),
    onClose: jest.fn(),
    ...props
  };
  return { ...render(<WorkflowTestPanel {...all} />), props: all };
};

describe('testing a workflow from its editor', () => {
  it('knows which steps ask first and which use their tools without asking', () => {
    const { asking, unasked } = stepsThatAct(WORKFLOW);
    expect(asking.map(step => step.id)).toEqual(['send']);
    expect(unasked.map(step => step.id)).toEqual(['write']);
  });

  it('names those steps before the test starts', () => {
    renderPanel();
    expect(screen.getByTestId('test-steps-asking')).toHaveTextContent('“Send it”');
    const unasked = screen.getByTestId('test-steps-unasked');
    expect(unasked).toHaveTextContent('“Write it”');
    expect(unasked).not.toHaveTextContent('Look it up');
  });

  it('does not start without a required input', () => {
    const { props } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    expect(props.onTest).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('This field is required');
  });

  it('is no form, so a button of a file picker inside it starts nothing', () => {
    renderPanel();
    expect(screen.getByTestId('workflow-test-panel').querySelector('form')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start test' })).toHaveAttribute('type', 'button');
  });

  it('runs the workflow as it stands and shows what each step read and returned', async () => {
    const { props, rerender } = renderPanel();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Rivers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    await screen.findByTestId('workflow-test-run');
    expect(props.onTest).toHaveBeenCalledWith({
      workflow: WORKFLOW,
      initialData: { topic: 'Rivers' },
      language: 'en'
    });
    const write = await screen.findByTestId('step-values-write');
    expect(write).toHaveTextContent('from the input “topic”');
    expect(write).toHaveTextContent('Rivers');
    expect(write).toHaveTextContent('Shortened. The run used the full value.');
    expect(within(write).getByText('The Danube is long.')).toBeInTheDocument();
    expect(write).toHaveTextContent('Model: test-model');
    // A step that has not started has nothing to show.
    expect(screen.queryByRole('button', { name: /^Send it/ })).not.toBeInTheDocument();

    expect(screen.queryByText(/You changed the workflow/)).not.toBeInTheDocument();
    const changed = { ...WORKFLOW, steps: WORKFLOW.steps.slice(0, 3) };
    rerender(<WorkflowTestPanel {...props} workflow={changed} />);
    expect(screen.getByText(/You changed the workflow/)).toBeInTheDocument();
  });

  it('says why a test did not start, and hands the problems to the steps', async () => {
    const refused = new Error('The workflow is not valid');
    const { props } = renderPanel({ onTest: jest.fn().mockRejectedValue(refused) });
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Rivers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    expect(await screen.findByTestId('test-start-error')).toHaveTextContent(
      'The workflow is not valid'
    );
    expect(props.onProblems).toHaveBeenLastCalledWith(refused);
  });

  it('hands a failed test to the conversation, with the step and the error', async () => {
    useWorkflowExecution.mockReturnValue({
      state: {
        status: 'failed',
        completedNodes: [],
        data: {},
        errors: [{ message: `Refused ${'x'.repeat(3000)}`, stepId: 'write' }]
      },
      refetch: jest.fn()
    });
    const onFix = jest.fn();
    const { props } = renderPanel({ onFix });
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Rivers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fix it in the conversation' }));
    const [said] = onFix.mock.calls[0];
    expect(said).toMatch(/^The test stopped at the step “Write it” with this error: Refused x/);
    // A message of the conversation holds 2,000 characters.
    expect(said.length).toBeLessThan(2000);
    // Beside the page the panel stays open.
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('keeps the button that started a change focused while the workflow changes', async () => {
    useWorkflowExecution.mockReturnValue({
      state: { status: 'failed', completedNodes: [], data: {}, errors: [{ message: 'Refused' }] },
      refetch: jest.fn()
    });
    const onFix = jest.fn();
    const { props, rerender } = renderPanel({ onFix });
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Rivers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    const button = await screen.findByRole('button', { name: 'Fix it in the conversation' });
    button.focus();
    rerender(<WorkflowTestPanel {...props} disabled />);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(onFix).not.toHaveBeenCalled();
  });

  it('keeps the entered values for another test', async () => {
    useWorkflowExecution.mockReturnValue({
      state: {
        status: 'completed',
        completedNodes: [],
        data: {},
        pendingCheckpoint: null
      },
      refetch: jest.fn()
    });
    renderPanel();
    fireEvent.change(screen.getByLabelText(/Topic/), { target: { value: 'Rivers' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start test' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Test again' }));
    expect(screen.getByLabelText(/Topic/)).toHaveValue('Rivers');
  });
});

describe('the values of a step on the page of a run', () => {
  it('are closed until the person opens a step', async () => {
    render(<RunPlan runId="wf-exec-1" />);
    const step = await screen.findByRole('button', { name: /^Write it/ });
    expect(step).toHaveAttribute('aria-expanded', 'false');
    expect(apiClient.get).toHaveBeenCalledTimes(1);
    fireEvent.click(step);
    expect(await screen.findByText('The Danube is long.')).toBeInTheDocument();
  });

  it('are not offered when the reader may not see them', async () => {
    apiClient.get.mockResolvedValue({ data: { ...PLAN, valuesAvailable: false } });
    render(<RunPlan runId="wf-exec-1" />);
    expect(await screen.findByText('Write it')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Write it/ })).not.toBeInTheDocument();
  });

  it('walk through the items of a For each', async () => {
    const plan = {
      ...PLAN,
      steps: [
        { id: 'each', kind: 'for-each', title: 'Every file', status: 'running' },
        { id: 'read', kind: 'extract', title: 'Read it', parent: 'each' }
      ]
    };
    apiClient.get.mockImplementation(async (url, { params }) => ({
      data: url.endsWith('/plan')
        ? plan
        : {
            ...VALUES.write,
            id: 'read',
            loop: {
              title: 'Every file',
              itemsKept: true,
              item: params.item || 1,
              total: 2,
              label: null
            }
          }
    }));
    render(<RunPlan runId="wf-exec-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /^Read it/ }));
    expect(await screen.findByText('Item 1 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next item' }));
    await waitFor(() => expect(screen.getByText('Item 2 of 2')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Next item' })).toBeDisabled();
  });

  it.each([
    ['pending', 'This step has not started.'],
    ['skipped', 'This step was skipped.']
  ])('say that a %s step did not run for an item', async (status, text) => {
    const plan = {
      ...PLAN,
      steps: [
        { id: 'each', kind: 'for-each', title: 'Every file', status: 'running' },
        { id: 'read', kind: 'extract', title: 'Read it', parent: 'each' }
      ]
    };
    const loop = { title: 'Every file', itemsKept: true, item: 1, total: 2, label: null };
    apiClient.get.mockImplementation(async url => ({
      data: url.endsWith('/plan')
        ? plan
        : { ...VALUES.write, id: 'read', status, inputs: [], output: null, loop }
    }));
    render(<RunPlan runId="wf-exec-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /^Read it/ }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByText('Item 1 of 2')).toBeInTheDocument();
    expect(screen.queryByText('This step reads no values.')).not.toBeInTheDocument();
    expect(screen.queryByText('No output yet')).not.toBeInTheDocument();
  });
});
