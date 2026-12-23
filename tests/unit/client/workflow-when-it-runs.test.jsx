// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "When it runs" in the workflow editors: schedules are picked from presets,
 * a webhook shows its address and gets a secret that is shown once, a paused
 * trigger says why, and someone who may not add triggers is told so.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`
}));

jest.mock('../../../client/src/api/endpoints/workflowTriggers', () => ({
  __esModule: true,
  fetchMailSources: jest.fn(() => new Promise(() => {}))
}));

const { fetchMailSources } = require('../../../client/src/api/endpoints/workflowTriggers');
const WhenItRunsSection =
  require('../../../client/src/features/workflows/editor/triggers/WhenItRunsSection').default;

/** The section with its triggers kept in state, as an editor keeps them. */
function Editor({ initial = [], onSeen = () => {}, ...props }) {
  const [triggers, setTriggers] = useState(initial);
  onSeen(triggers);
  return <WhenItRunsSection triggers={triggers} onChange={setTriggers} {...props} />;
}

describe('WhenItRunsSection', () => {
  it('adds a schedule, changes how often it runs, and removes it', () => {
    let seen = [];
    render(<Editor workflowId="report" onSeen={value => (seen = value)} />);
    expect(screen.getByRole('heading', { name: 'When it runs' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add a schedule' }));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id: 'schedule', type: 'schedule', cron: '0 8 * * 1-5' });

    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'weekly' } });
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '17:30' } });
    expect(seen[0].cron).toBe('30 17 * * 5');

    fireEvent.click(screen.getByRole('button', { name: 'Remove On a schedule' }));
    expect(seen).toEqual([]);
  });

  it('keeps "Custom" chosen, also while a pattern passes through a preset', () => {
    let seen = [];
    render(<Editor workflowId="report" onSeen={value => (seen = value)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a schedule' }));

    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'custom' } });
    expect(screen.getByLabelText('How often')).toHaveValue('custom');
    const pattern = screen.getByLabelText('Cron pattern');
    fireEvent.change(pattern, { target: { value: '0 6 * * 1' } });
    expect(screen.getByLabelText('How often')).toHaveValue('custom');
    fireEvent.change(screen.getByLabelText('Cron pattern'), { target: { value: '0 6 * * 1,3' } });
    expect(seen[0].cron).toBe('0 6 * * 1,3');

    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'daily' } });
    expect(screen.queryByLabelText('Cron pattern')).not.toBeInTheDocument();
    expect(seen[0].cron).toBe('0 8 * * *');
  });

  it('gives a new webhook a fresh id when a saved one was removed', () => {
    let seen = [];
    render(
      <Editor
        workflowId="report"
        initial={[{ id: 'webhook', type: 'webhook', hasSecret: true }]}
        savedIds={new Set(['webhook'])}
        onSeen={value => (seen = value)}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove When another system calls it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a webhook' }));
    expect(seen).toEqual([{ id: 'webhook-2', type: 'webhook' }]);
  });

  it('asks to save before a new webhook gets an address or a secret', () => {
    render(<Editor workflowId={null} onNewSecret={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a webhook' }));
    const card = screen.getByTestId('trigger-webhook');
    expect(within(card).getByText('The address appears once the workflow is saved.')).toBeVisible();
    expect(within(card).getByRole('button', { name: 'Create secret' })).toBeDisabled();
    expect(within(card).getByText('Save the workflow first.')).toBeVisible();
  });

  it('shows the address of a saved webhook and its new secret once', async () => {
    const onNewSecret = jest.fn().mockResolvedValue('s3cr3t-value-shown-once');
    render(
      <Editor
        initial={[{ id: 'crm', type: 'webhook', hasSecret: false }]}
        workflowId="report"
        savedIds={new Set(['crm'])}
        onNewSecret={onNewSecret}
      />
    );
    expect(screen.getByTestId('webhook-address-crm').value).toMatch(
      /\/api\/workflows\/report\/webhooks\/crm$/
    );
    expect(screen.getByTestId('webhook-secret-crm')).toHaveTextContent('No secret yet');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create secret' }));
    });
    expect(onNewSecret).toHaveBeenCalledWith('crm');
    const dialog = screen.getByRole('dialog', { name: 'The secret of this webhook' });
    expect(within(dialog).getByDisplayValue('s3cr3t-value-shown-once')).toBeInTheDocument();
    expect(screen.getByTestId('webhook-secret-crm')).toHaveTextContent('A secret is set');
  });

  it('says whom a trigger runs as, why it is paused and how its last run went', () => {
    render(
      <Editor
        initial={[{ id: 'nightly', type: 'schedule', cron: '0 2 * * *', timezone: 'UTC' }]}
        workflowId="report"
        states={{
          nightly: {
            owner: { id: 'u1', name: 'Dana' },
            paused: { reason: 'owner_no_access' },
            lastOutcome: 'paused',
            lastFiredAt: '2026-12-01T02:00:00.000Z'
          }
        }}
      />
    );
    const status = screen.getByTestId('trigger-status-nightly');
    expect(status).toHaveTextContent('Runs as Dana, with their rights.');
    expect(screen.getByTestId('trigger-paused-nightly')).toHaveTextContent(
      'may no longer run this workflow'
    );
    expect(status).toHaveTextContent('did not start, because the trigger is paused');
  });

  it('keeps the triggers but offers nothing new to someone who may not add any', () => {
    render(
      <Editor
        initial={[{ id: 'nightly', type: 'schedule', cron: '0 2 * * *' }]}
        workflowId="mine"
        mode="personal"
        notAllowed="You cannot let workflows run by themselves."
        minIntervalMinutes={60}
      />
    );
    expect(screen.getByText('You cannot let workflows run by themselves.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a schedule' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove On a schedule' })).toBeEnabled();
    expect(
      screen.getByText('A schedule may run at most once every 60 minutes.')
    ).toBeInTheDocument();
  });

  it('shows the triggers read-only without onChange', () => {
    render(
      <WhenItRunsSection
        triggers={[{ id: 'nightly', type: 'schedule', cron: '0 2 * * *' }]}
        onChange={null}
        workflowId="report"
      />
    );
    expect(screen.getByLabelText('How often')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a webhook' })).toBeNull();
  });

  describe('new mail', () => {
    const SOURCES = [
      { id: 'outlook', name: 'Outlook Mail', mailboxes: ['me', 'support@example.com'] }
    ];
    const show = async (props, connected = true) => {
      fetchMailSources.mockResolvedValueOnce({
        items: SOURCES.map(source => ({ ...source, connected }))
      });
      await act(async () => {
        render(
          <MemoryRouter>
            <Editor workflowId="triage" {...props} />
          </MemoryRouter>
        );
      });
    };

    it('is offered with the mailboxes the person can choose', async () => {
      let seen = [];
      await show({ onSeen: value => (seen = value) });
      fireEvent.click(screen.getByRole('button', { name: 'Start on new mail' }));
      expect(seen).toEqual([{ id: 'mail', type: 'mail', integration: 'outlook', mailbox: 'me' }]);
      expect(screen.queryByTestId('mail-connect-mail')).toBeNull();

      fireEvent.change(screen.getByLabelText('Mailbox'), { target: { value: '1' } });
      expect(seen[0].mailbox).toBe('support@example.com');
      expect(
        screen.getByRole('button', { name: 'Remove When a new mail arrives' })
      ).toBeInTheDocument();
    });

    it('asks to connect Outlook Mail first', async () => {
      await show({}, false);
      fireEvent.click(screen.getByRole('button', { name: 'Start on new mail' }));
      expect(screen.getByRole('link', { name: 'Connect Outlook Mail' })).toHaveAttribute(
        'href',
        '/settings/integrations'
      );
    });

    it('is not offered without a mailbox to choose', async () => {
      fetchMailSources.mockRejectedValueOnce(new Error('off'));
      await act(async () => {
        render(<Editor workflowId="triage" />);
      });
      expect(screen.queryByRole('button', { name: 'Start on new mail' })).toBeNull();
    });

    it('keeps a mailbox of another person and says why it cannot be read', async () => {
      await show({
        initial: [{ id: 'mail', type: 'mail', integration: 'outlook', mailbox: 'me' }],
        states: { mail: { owner: { id: 'ada', name: 'Ada' }, mailProblem: 'not_connected' } }
      });
      expect(screen.getByRole('option', { name: 'Own mailbox of Ada' }).selected).toBe(true);
      expect(screen.getByTestId('mail-problem-mail')).toHaveTextContent('connect Outlook Mail');
    });

    it('still shows a mailbox that is no longer offered', async () => {
      await show({
        initial: [{ id: 'mail', type: 'mail', integration: 'outlook', mailbox: 'old@example.com' }]
      });
      expect(screen.getByRole('option', { name: 'old@example.com' }).selected).toBe(true);
    });
  });
});
