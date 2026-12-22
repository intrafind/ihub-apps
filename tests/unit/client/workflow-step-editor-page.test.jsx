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

jest.mock('../../../client/src/features/workflows/editor/WorkflowEditor', () => ({
  WorkflowEditor: () => <div data-testid="canvas" />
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

  it('opens the step list in run order, not the canvas, and nothing counts as changed', async () => {
    renderEditor();
    const list = await screen.findByTestId('step-list');
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(
      within(list)
        .getAllByRole('button', { name: /^Step \d+:/ })
        .map(button => button.textContent)
    ).toEqual(['Step 1: Start', 'Step 2: Agent step', 'Step 3: Write result']);
    expect(screen.queryByText(/unsaved/i)).not.toBeInTheDocument();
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
});
