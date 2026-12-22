// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import TaskWebhookPanel from '../../../client/src/features/tasks/components/TaskWebhookPanel';
import {
  createScheduledTaskWebhook,
  deleteScheduledTaskWebhook,
  rotateScheduledTaskWebhookSecret
} from '../../../client/src/api';

/**
 * The webhook of a task that runs as an agent with its own identity: an admin
 * adds it and sees the secret once; the address is shown with a copy button;
 * replacing the secret and removing the webhook ask first; a viewer who may
 * not add one sees nothing, and an owner who is no admin may still remove it.
 */

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const t = (key, fallback) => {
    const found = lookup(key);
    return typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => () => {}
}));

jest.mock('../../../client/src/shared/components/ConfirmDialog', () => ({
  __esModule: true,
  default: ({ isOpen, title, confirmLabel, onConfirm, onDeny }) =>
    isOpen ? (
      <div role="alertdialog" aria-label={title}>
        <button type="button" onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button type="button" onClick={onDeny}>
          Cancel
        </button>
      </div>
    ) : null
}));

jest.mock('../../../client/src/shared/components/SecretRevealDialog', () => ({
  __esModule: true,
  default: ({ isOpen, secret, onDone }) =>
    isOpen ? (
      <div role="dialog" aria-label="secret">
        <output>{secret}</output>
        <button type="button" onClick={onDone}>
          Done
        </button>
      </div>
    ) : null
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: path => `/api/${path}`
}));

jest.mock('../../../client/src/api', () => ({
  createScheduledTaskWebhook: jest.fn(),
  deleteScheduledTaskWebhook: jest.fn(),
  rotateScheduledTaskWebhookSecret: jest.fn()
}));

const TASK_ID = 'st-00000000-0000-0000-0000-000000000001';
const WEBHOOK = {
  id: 'wh-00000000-0000-0000-0000-000000000002',
  createdAt: '2026-12-21T10:00:00Z'
};

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('TaskWebhookPanel', () => {
  it('shows nothing to a viewer who may not add one, when the task has none', () => {
    const { container } = render(
      <TaskWebhookPanel task={{ id: TASK_ID, webhookAllowed: false }} onChanged={() => {}} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('adds a webhook and shows the secret once', async () => {
    createScheduledTaskWebhook.mockResolvedValue({ webhook: WEBHOOK, secret: 's3cr3t-value' });
    const onChanged = jest.fn();
    render(<TaskWebhookPanel task={{ id: TASK_ID, webhookAllowed: true }} onChanged={onChanged} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add webhook' }));
    });
    expect(createScheduledTaskWebhook).toHaveBeenCalledWith(TASK_ID);
    expect(onChanged).toHaveBeenCalledWith(WEBHOOK);
    expect(screen.getByRole('dialog', { name: 'secret' })).toHaveTextContent('s3cr3t-value');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('s3cr3t-value')).not.toBeInTheDocument();
  });

  it('shows the address, and replaces the secret only after a question', async () => {
    rotateScheduledTaskWebhookSecret.mockResolvedValue({ webhook: WEBHOOK, secret: 'new-one' });
    render(
      <TaskWebhookPanel
        task={{ id: TASK_ID, webhookAllowed: true, webhook: WEBHOOK }}
        onChanged={() => {}}
      />
    );
    const address = screen.getByLabelText('Address');
    expect(address.value).toMatch(new RegExp(`/api/schedules/${TASK_ID}/webhooks/${WEBHOOK.id}$`));
    fireEvent.click(screen.getByRole('button', { name: 'Replace secret' }));
    expect(rotateScheduledTaskWebhookSecret).not.toHaveBeenCalled();
    const question = screen.getByRole('alertdialog', {
      name: 'Replace the secret of this webhook?'
    });
    await act(async () => {
      fireEvent.click(question.querySelector('button'));
    });
    expect(rotateScheduledTaskWebhookSecret).toHaveBeenCalledWith(TASK_ID, WEBHOOK.id);
    expect(screen.getByRole('dialog', { name: 'secret' })).toHaveTextContent('new-one');
  });

  it('lets an owner who is no admin remove it, but not replace its secret', async () => {
    deleteScheduledTaskWebhook.mockResolvedValue(undefined);
    const onChanged = jest.fn();
    render(
      <TaskWebhookPanel
        task={{ id: TASK_ID, webhookAllowed: false, webhook: WEBHOOK }}
        onChanged={onChanged}
      />
    );
    expect(screen.queryByRole('button', { name: 'Replace secret' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove webhook' }));
    const question = screen.getByRole('alertdialog', { name: 'Remove the webhook of this task?' });
    await act(async () => {
      fireEvent.click(question.querySelector('button'));
    });
    expect(deleteScheduledTaskWebhook).toHaveBeenCalledWith(TASK_ID, WEBHOOK.id);
    expect(onChanged).toHaveBeenCalledWith(null);
  });

  it('closes a question once the task shows another webhook', () => {
    const task = { id: TASK_ID, webhookAllowed: true, webhook: WEBHOOK };
    const { rerender } = render(<TaskWebhookPanel task={task} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove webhook' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const replacement = { ...WEBHOOK, id: 'wh-00000000-0000-0000-0000-000000000003' };
    rerender(<TaskWebhookPanel task={{ ...task, webhook: replacement }} onChanged={() => {}} />);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(deleteScheduledTaskWebhook).not.toHaveBeenCalled();
  });
});
