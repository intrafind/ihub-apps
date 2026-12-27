// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ApprovalControls from '../../../client/src/features/tasks/components/ApprovalControls';
import { answerScheduledTaskApproval } from '../../../client/src/api';

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, fallback, values) => {
    const text = typeof lookup(key) === 'string' ? lookup(key) : fallback;
    if (typeof text !== 'string') return key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/api', () => ({
  answerScheduledTaskApproval: jest.fn(() => Promise.resolve({}))
}));

const runOf = approval => ({
  id: 'run-1',
  status: 'awaiting_approval',
  approval: { toolId: 'mailer', args: { to: 'team@example.com' }, ...approval }
});

describe('ApprovalControls', () => {
  beforeEach(() => answerScheduledTaskApproval.mockClear());

  it('offers "Always allow" for a tool the task may not use yet', async () => {
    render(<ApprovalControls taskId="t1" run={runOf({})} />);
    expect(screen.queryByTestId('approval-parked')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Always allow for this task'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })));
    expect(answerScheduledTaskApproval).toHaveBeenCalledWith('t1', 'run-1', {
      decision: 'approve',
      alwaysAllow: true
    });
  });

  it('explains a step held because the run read content from outside, and approves it once', async () => {
    render(<ApprovalControls taskId="t1" run={runOf({ parked: true })} />);
    expect(screen.getByTestId('approval-parked')).toHaveTextContent(
      'This run read content from outside'
    );
    expect(screen.getByText(/team@example\.com/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Always allow for this task')).not.toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Approve' })));
    expect(answerScheduledTaskApproval).toHaveBeenCalledWith('t1', 'run-1', {
      decision: 'approve',
      alwaysAllow: false
    });
  });
});
