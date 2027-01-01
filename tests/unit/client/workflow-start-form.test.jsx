// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The form of a workflow in a new chat, and the choice of it in the app editor.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

const mockStart = jest.fn();
jest.mock('../../../client/src/features/workflows/hooks/useWorkflowStartForm', () => ({
  __esModule: true,
  useWorkflowStartForm: () => ({ submitting: false, start: mockStart })
}));
// A file picker that opens inside the form has buttons without a type.
jest.mock('../../../client/src/features/workflows/components/StartWorkflowModal', () => ({
  __esModule: true,
  WorkflowStartFields: () => <button>Close picker</button>
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => jest.fn()
}));
jest.mock('../../../client/src/features/workflows/hooks/useWorkflowList', () => ({
  __esModule: true,
  default: () => ({
    workflows: [{ id: 'review', name: { en: 'Review' }, chatIntegration: { enabled: true } }]
  })
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const value = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => value };
});

const WorkflowStartForm =
  require('../../../client/src/features/workflows/components/WorkflowStartForm').default;
const StartFormWorkflowField =
  require('../../../client/src/features/admin/components/app-form/StartFormWorkflowField').default;

it('starts with its own button only, not with the buttons of a file picker', async () => {
  render(
    <WorkflowStartForm workflow={{ id: 'review', name: { en: 'Review' } }} onSubmit={jest.fn()} />
  );
  await act(async () => fireEvent.click(screen.getByText('Close picker')));
  expect(mockStart).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start' })));
  expect(mockStart).toHaveBeenCalledTimes(1);
});

it('shows a chosen workflow the app no longer lists, so that it can be cleared', () => {
  const onChange = jest.fn();
  render(<StartFormWorkflowField workflowIds={[]} value="review" onChange={onChange} />);
  const select = screen.getByRole('combobox');
  expect(select).toHaveDisplayValue('Workflow: Review (not attached to this app)');
  fireEvent.change(select, { target: { value: '' } });
  expect(onChange).toHaveBeenCalledWith(undefined);
});
