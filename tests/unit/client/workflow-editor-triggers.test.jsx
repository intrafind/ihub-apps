// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin editor of a version 2 workflow shows "When it runs" below the
 * steps, with the state of each saved trigger, and saves the triggers without
 * what the server shows beside them (whether a secret is set, the owner).
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

jest.mock('../../../client/src/features/workflows/editor/steps/useStepCatalog', () => ({
  __esModule: true,
  default: () => ({ models: null, tools: null })
}));
const mockSection = jest.fn();
jest.mock('../../../client/src/features/workflows/editor/triggers/WhenItRunsSection', () => ({
  __esModule: true,
  default: props => {
    mockSection(props);
    return (
      <button
        type="button"
        onClick={() =>
          props.onChange([
            ...props.triggers,
            { id: 'nightly', type: 'schedule', cron: '0 2 * * *', timezone: 'UTC' }
          ])
        }
      >
        Add a schedule
      </button>
    );
  }
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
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

const { apiClient } = jest.requireMock('../../../client/src/api/client');
const WorkflowEditorPage =
  require('../../../client/src/features/admin/pages/WorkflowEditorPage').default;

const STORED = {
  id: 'digest',
  name: { en: 'Digest' },
  version: '1.0.0',
  schemaVersion: 2,
  steps: [{ id: 'start', kind: 'start' }],
  triggers: [{ id: 'crm', type: 'webhook', hasSecret: true, owner: { id: 'admin', name: 'Admin' } }]
};

const ROW = {
  workflowId: 'digest',
  triggerId: 'crm',
  kind: 'webhook',
  personal: false,
  owner: { id: 'admin', name: 'Admin' },
  paused: { reason: 'admin' }
};

beforeEach(() => {
  jest.clearAllMocks();
  apiClient.get.mockImplementation(async url =>
    url === '/admin/workflow-triggers' ? { data: { items: [ROW] } } : { data: STORED }
  );
  apiClient.put.mockResolvedValue({ data: STORED });
});

async function renderEditor() {
  render(
    <MemoryRouter initialEntries={['/admin/workflows/digest/edit']}>
      <Routes>
        <Route path="admin/workflows/:id/edit" element={<WorkflowEditorPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

it('shows each saved trigger with its state', async () => {
  await renderEditor();
  expect(apiClient.get).toHaveBeenCalledWith('/admin/workflow-triggers', {
    params: { workflow: 'digest' }
  });
  const props = mockSection.mock.calls.at(-1)[0];
  expect(props.mode).toBe('admin');
  expect(props.workflowId).toBe('digest');
  expect(props.states.crm).toMatchObject({ paused: { reason: 'admin' } });
  expect([...props.savedIds]).toEqual(['crm']);
});

it('saves the triggers without what the server shows beside them', async () => {
  await renderEditor();
  fireEvent.click(screen.getByRole('button', { name: 'Add a schedule' }));
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Save Changes' }));
  });
  expect(apiClient.put).toHaveBeenCalledTimes(1);
  const [url, body] = apiClient.put.mock.calls[0];
  expect(url).toBe('/workflows/digest');
  expect(body.triggers).toEqual([
    { id: 'crm', type: 'webhook' },
    { id: 'nightly', type: 'schedule', cron: '0 2 * * *', timezone: 'UTC' }
  ]);
});
