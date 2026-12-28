// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import WorkflowEditorPage from '../../../client/src/features/admin/pages/WorkflowEditorPage';
import { apiClient } from '../../../client/src/api/client';

/**
 * The admin workflow editor opens a version 2 workflow in the step list: it
 * saves the list as the editor keeps it, counts a hand-written file as
 * unchanged, and shows the server's messages at the step they are about.
 */

jest.mock('../../../client/src/features/workflows/editor/steps/useStepCatalog', () => ({
  __esModule: true,
  default: () => ({ models: null, tools: null })
}));
// "When it runs" has its own test (workflow-when-it-runs).
jest.mock('../../../client/src/features/workflows/editor/triggers/WhenItRunsSection', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const translate = (key, fallback, values) => {
    const text = typeof lookup(key) === 'string' ? lookup(key) : fallback;
    if (typeof text !== 'string') return key;
    return text.replace(/\{\{(\w+)\}\}/g, (placeholder, name) => String(values?.[name] ?? ''));
  };
  const translation = { t: translate, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/api/client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), put: jest.fn() }
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span aria-hidden="true" />
}));

// The flow canvas needs a browser (ResizeObserver); its own tests cover it.
jest.mock('../../../client/src/features/workflows/editor/flow/FlowEditor', () => ({
  __esModule: true,
  default: () => <div data-testid="flow-editor" />
}));

// The test panel has its own test (workflow-test-panel).
jest.mock('../../../client/src/features/workflows/components/WorkflowTestPanel', () => ({
  __esModule: true,
  default: ({ workflow, workflowId, onProblems }) => (
    <button
      type="button"
      onClick={() =>
        onProblems({
          originalError: {
            response: {
              data: { errors: [{ pointer: '/steps/1/instructions', message: 'Refused' }] }
            }
          }
        })
      }
    >
      {`panel ${workflowId}: ${workflow.steps.length} steps`}
    </button>
  )
}));

/** A hand-written file: the steps out of list order, no `after`. */
const STORED = {
  id: 'digest',
  name: { en: 'Digest' },
  description: { en: 'Summarises documents' },
  version: '1.0.0',
  schemaVersion: 2,
  steps: [
    {
      id: 'report',
      kind: 'write-result',
      name: 'digest.md',
      template: '{{text}}',
      variables: { text: 'steps.summary.output.text' }
    },
    { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
    {
      id: 'summary',
      kind: 'agent-step',
      instructions: 'Summarise {{topic}}',
      variables: { topic: { ref: 'input.topic' } }
    }
  ],
  results: { report: 'steps.report.output.artifact' }
};

function renderEditor() {
  return render(
    <MemoryRouter initialEntries={['/admin/workflows/digest/edit']}>
      <Routes>
        <Route path="admin/workflows/:id/edit" element={<WorkflowEditorPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('the admin editor of a version 2 workflow', () => {
  beforeEach(() => {
    apiClient.get.mockReset();
    apiClient.put.mockReset();
    apiClient.get.mockResolvedValue({ data: STORED });
  });

  it('opens the step list in run order, and nothing counts as changed', async () => {
    renderEditor();
    const list = await screen.findByTestId('step-list');
    expect(
      within(list)
        .getAllByRole('button', { name: /^Step \d+:/ })
        .map(button => button.textContent)
    ).toEqual(['Step 1: Start', 'Step 2: Agent step', 'Step 3: Write result']);
    expect(screen.queryByText(/unsaved/i)).not.toBeInTheDocument();
  });

  it('tests the steps as they stand, and shows what the server refused at its step', async () => {
    renderEditor();
    await screen.findByTestId('step-list');
    fireEvent.click(screen.getByTestId('workflow-test-button'));
    fireEvent.click(await screen.findByRole('button', { name: 'panel digest: 3 steps' }));
    expect(await screen.findByText(/Refused/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('workflow-test-button'));
    expect(screen.queryByText(/^panel digest/)).not.toBeInTheDocument();
  });

  it('saves the list as the editor keeps it, and shows a refusal at its step', async () => {
    apiClient.put.mockRejectedValue({
      response: {
        data: {
          detail: 'The workflow is not valid',
          errors: [{ pointer: '/steps/1/instructions', message: 'Instructions are too long' }]
        }
      }
    });
    renderEditor();
    await screen.findByTestId('step-list');
    fireEvent.click(screen.getByRole('button', { name: 'Step 2: Agent step' }));
    fireEvent.change(screen.getByRole('textbox', { name: /What the step does/ }), {
      target: { value: 'Summarise {{topic}} in three sentences' }
    });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    const [url, sent] = apiClient.put.mock.calls[0];
    expect(url).toBe('/workflows/digest');
    expect(sent.steps.map(step => step.id)).toEqual(['start', 'summary', 'report']);
    expect(sent.steps[1].instructions).toBe('Summarise {{topic}} in three sentences');
    expect(sent.results).toEqual({ report: 'steps.report.output.artifact' });
    expect(
      await within(screen.getByTestId('step-row-summary')).findByText('Instructions are too long')
    ).toBeInTheDocument();
  });

  it('changes the steps in a conversation, unsaved, and keeps the connections set by hand', async () => {
    renderEditor();
    fireEvent.click(await screen.findByTestId('open-workflow-conversation'));
    const conversation = screen.getByTestId('workflow-conversation');
    apiClient.post.mockResolvedValueOnce({
      data: {
        name: '',
        description: '',
        reply: 'Done.',
        steps: [
          { id: 'summary', task: 'Summarise {{topic}} briefly' },
          { kind: 'assistant', title: 'Dates', task: 'List the dates.' },
          { id: 'report' }
        ]
      }
    });
    const box = within(conversation).getByLabelText('What should change?');
    fireEvent.change(box, { target: { value: 'Shorter, and list the dates' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await within(conversation).findByText('Done.')).toBeInTheDocument();
    const [url, body] = apiClient.post.mock.calls.at(-1);
    expect(url).toBe('/workflows/_draft');
    expect(body.messages).toEqual([{ role: 'user', text: 'Shorter, and list the dates' }]);
    expect(screen.getAllByTestId('conversation-step')).toHaveLength(2);
    expect(apiClient.put).not.toHaveBeenCalled();

    // The flow view hides the conversation and keeps it for the way back.
    fireEvent.click(screen.getByRole('button', { name: 'Flow' }));
    expect(conversation).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(within(conversation).getByText('Done.')).toBeVisible();

    apiClient.put.mockResolvedValueOnce({ data: {} });
    fireEvent.click(screen.getByRole('button', { name: /^save/i }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    const saved = apiClient.put.mock.calls[0][1];
    expect(saved.steps.map(step => step.id)).toEqual(['start', 'summary', 'agent_step', 'report']);
    expect(saved.steps[1].variables).toEqual({ topic: { ref: 'input.topic' } });
    expect(saved.steps[3].variables).toEqual({ text: 'steps.summary.output.text' });
  });
});

describe('the admin editor of a workflow of the removed engine', () => {
  const OLD = {
    id: 'old-review',
    name: { en: 'Old review' },
    version: '1.0.0',
    nodes: [
      { id: 'start', type: 'start', name: { en: 'Start' }, position: { x: 0, y: 0 }, config: {} }
    ],
    edges: []
  };

  it('says that it no longer starts, offers the conversion and nothing to edit or save', async () => {
    apiClient.get.mockReset();
    apiClient.get.mockResolvedValue({ data: OLD });
    apiClient.post.mockReset();
    apiClient.post.mockResolvedValue({
      data: { workflow: { ...STORED, id: 'old-review-steps' }, report: [] }
    });
    render(
      <MemoryRouter initialEntries={['/admin/workflows/old-review/edit']}>
        <Routes>
          <Route path="admin/workflows/:id/edit" element={<WorkflowEditorPage />} />
        </Routes>
      </MemoryRouter>
    );
    const notice = await screen.findByTestId('old-workflow-notice');
    expect(notice).toHaveTextContent('it no longer starts');
    expect(screen.queryByTestId('step-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workflow-test-button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();

    fireEvent.click(within(notice).getByRole('button', { name: 'Convert to steps' }));
    expect(await screen.findByTestId('step-list')).toBeInTheDocument();
    expect(apiClient.post).toHaveBeenCalledWith('/workflows/old-review/_convert', {
      language: 'en'
    });
  });
});
