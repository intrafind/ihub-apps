// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The personal workflow editor shows "When it runs" to the owner only, counts
 * a changed trigger as unsaved, and saves the triggers on their own: the steps
 * are not saved again when only a trigger changed.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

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
            { id: 'schedule', type: 'schedule', cron: '0 8 * * 1-5', timezone: 'UTC' }
          ])
        }
      >
        Add a schedule
      </button>
    );
  }
}));
jest.mock('../../../client/src/features/workflows/hooks/useUserWorkflows', () => ({
  __esModule: true,
  useUserWorkflowSettings: () => ({
    settings: { canSetTriggers: true, triggers: { minIntervalMinutes: 60 } },
    loading: false
  })
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/workflows/editor/steps/StepListEditor', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchUserWorkflow: jest.fn(),
  fetchUserWorkflowTriggers: jest.fn(),
  updateUserWorkflow: jest.fn(),
  updateUserWorkflowTriggers: jest.fn(),
  newUserWorkflowTriggerSecret: jest.fn(),
  createUserWorkflow: jest.fn(),
  draftUserWorkflowSteps: jest.fn()
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => () => {}
}));

const api = jest.requireMock('../../../client/src/api');

const detail = permissions => ({
  id: 'uwf_1',
  revision: 3,
  permissions,
  workflow: { name: { en: 'Digest' }, steps: [{ id: 'start', kind: 'start' }] }
});

async function renderEditor() {
  const { createMemoryRouter, RouterProvider } = jest.requireActual('react-router-dom');
  const { default: Page } =
    await import('../../../client/src/features/workflows/pages/UserWorkflowEditorPage');
  const router = createMemoryRouter([{ path: '/workflows/mine/:workflowId', element: <Page /> }], {
    initialEntries: ['/workflows/mine/uwf_1']
  });
  render(<RouterProvider router={router} />);
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => jest.clearAllMocks());

it('saves only the triggers when only a trigger changed', async () => {
  api.fetchUserWorkflow.mockResolvedValue(detail({ canEdit: true, isOwner: true }));
  api.fetchUserWorkflowTriggers.mockResolvedValue({ items: [] });
  api.updateUserWorkflowTriggers.mockResolvedValue({
    items: [{ id: 'schedule', type: 'schedule', cron: '0 8 * * 1-5', timezone: 'UTC' }]
  });
  await renderEditor();

  expect(mockSection).toHaveBeenLastCalledWith(
    expect.objectContaining({ mode: 'personal', workflowId: 'uwf_1', minIntervalMinutes: 60 })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add a schedule' }));
  const save = await screen.findByRole('button', { name: 'Save Changes' });
  await act(async () => {
    fireEvent.click(save);
  });
  expect(api.updateUserWorkflowTriggers).toHaveBeenCalledWith('uwf_1', [
    { id: 'schedule', type: 'schedule', cron: '0 8 * * 1-5', timezone: 'UTC' }
  ]);
  expect(api.updateUserWorkflow).not.toHaveBeenCalled();
});

it('shows no triggers to someone it is shared with for editing', async () => {
  api.fetchUserWorkflow.mockResolvedValue(detail({ canEdit: true, isOwner: false }));
  await renderEditor();
  expect(api.fetchUserWorkflowTriggers).not.toHaveBeenCalled();
  expect(mockSection).not.toHaveBeenCalled();
});

it('remembers a new secret, so a remounted section knows the webhook has one', async () => {
  api.fetchUserWorkflow.mockResolvedValue(detail({ canEdit: true, isOwner: true }));
  api.fetchUserWorkflowTriggers.mockResolvedValue({
    items: [{ id: 'hook', type: 'webhook', hasSecret: false }]
  });
  api.newUserWorkflowTriggerSecret.mockResolvedValue({ secret: 's'.repeat(32) });
  await renderEditor();

  const { onNewSecret } = mockSection.mock.calls.at(-1)[0];
  await act(async () => {
    expect(await onNewSecret('hook')).toBe('s'.repeat(32));
  });
  expect(mockSection.mock.calls.at(-1)[0].triggers).toEqual([
    { id: 'hook', type: 'webhook', hasSecret: true }
  ]);
});
