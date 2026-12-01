// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import NeedsAttentionCard from '../../../client/src/features/chat/components/NeedsAttentionCard';
import { fetchRun, leaveRunAsIs, runCallAgain } from '../../../client/src/api';

/**
 * The card of a run that stopped at a call whose outcome is unknown (#3777,
 * #3782). It draws what the server sent (`GET /api/runs/{runId}`,
 * `attention[]`) in English and German from the real locale files: the reason,
 * the action, its target and time, what the person can do, and the actions in
 * the server's order. "Leave as is" comes first and takes the focus; "Run
 * again…" asks in a confirmation that names the action and its target before
 * anything is sent. A viewer the server offers no action sees no button.
 */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => <span data-testid="icon" />
}));

jest.mock('../../../client/src/api', () => ({
  fetchRun: jest.fn(),
  runCallAgain: jest.fn(),
  leaveRunAsIs: jest.fn()
}));

const CARD = {
  kind: 'unknown_outcome',
  code: 'UNKNOWN_OUTCOME',
  callId: 'call_mail',
  toolId: 'mail__send',
  labelKey: 'needsAttention.reasons.UNKNOWN_OUTCOME',
  params: { action: 'Send mail' },
  text: 'The server stopped while "Send mail" was in progress. Whether it took effect is not known, so it was not repeated.',
  inFlight: {
    toolTitle: 'Send mail',
    target: 'Company Mail',
    at: '2026-12-01T10:42:00.000Z',
    args: { to: 'team@example.com' }
  },
  expectedAction: {
    labelKey: 'needsAttention.unknownOutcome.expected',
    params: { target: 'Company Mail' },
    text: 'Check in Company Mail whether it took effect. Run it again only if it did not.'
  },
  actions: [
    {
      id: 'leaveAsIs',
      labelKey: 'needsAttention.actions.leaveAsIs',
      text: 'Leave as is',
      style: 'secondary'
    },
    {
      id: 'runAgain',
      labelKey: 'needsAttention.actions.runAgain',
      text: 'Run again…',
      style: 'primary',
      confirm: true
    }
  ],
  resolution: null
};

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false },
    parseMissingKeyHandler: key => `MISSING:${key}`
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  fetchRun.mockResolvedValue({ runId: 'chat-1', state: 'needs_attention', attention: [CARD] });
});

afterEach(async () => {
  await mockI18n.changeLanguage('en');
});

describe('NeedsAttentionCard', () => {
  test.each([
    [
      'en',
      'The server stopped while "Send mail" was in progress',
      'Check in Company Mail whether it took effect',
      ['Leave as is', 'Run again…']
    ],
    [
      'de',
      'Der Server wurde angehalten, während „Send mail“ ausgeführt wurde',
      'Prüfen Sie in Company Mail, ob die Aktion wirksam wurde',
      ['So belassen', 'Erneut ausführen …']
    ]
  ])(
    'shows action, target, reason and what to do in %s',
    async (lang, reason, expected, labels) => {
      await mockI18n.changeLanguage(lang);
      render(<NeedsAttentionCard runId="chat-1" />);
      const card = await screen.findByTestId('needs-attention-card');
      expect(fetchRun).toHaveBeenCalledWith('chat-1');
      expect(within(card).getByTestId('needs-attention-reason')).toHaveTextContent(reason);
      expect(within(card).getByTestId('needs-attention-action')).toHaveTextContent('Send mail');
      expect(within(card).getByTestId('needs-attention-target')).toHaveTextContent('Company Mail');
      expect(within(card).getByTestId('needs-attention-expected')).toHaveTextContent(expected);
      expect(within(card).queryByText(/MISSING:/)).toBeNull();
      // The server's order: "Leave as is" first.
      expect(
        within(card)
          .getAllByRole('button')
          .map(button => button.textContent)
      ).toEqual(labels);
    }
  );

  test('the focus starts on "Leave as is"', async () => {
    render(<NeedsAttentionCard runId="chat-1" />);
    const leave = await screen.findByTestId('needs-attention-leaveAsIs');
    await waitFor(() => expect(leave).toHaveFocus());
  });

  test('"Run again…" asks first, naming the action and its target, and then starts it', async () => {
    runCallAgain.mockResolvedValue({ runId: 'chat-2', chatId: 'c1' });
    const onRunAgain = jest.fn();
    render(<NeedsAttentionCard runId="chat-1" onRunAgain={onRunAgain} />);
    fireEvent.click(await screen.findByTestId('needs-attention-runAgain'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Run "Send mail" again?');
    expect(dialog).toHaveTextContent('in Company Mail and may have taken effect already');
    expect(dialog).toHaveTextContent('If the action needs your approval, you are asked again.');
    expect(runCallAgain).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(runCallAgain).toHaveBeenCalledWith('chat-1', 'call_mail'));
    await waitFor(() => expect(onRunAgain).toHaveBeenCalledWith({ runId: 'chat-2', chatId: 'c1' }));
    expect(await screen.findByTestId('needs-attention-started')).toBeInTheDocument();
  });

  test('cancelling the confirmation sends nothing', async () => {
    render(<NeedsAttentionCard runId="chat-1" />);
    fireEvent.click(await screen.findByTestId('needs-attention-runAgain'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(runCallAgain).not.toHaveBeenCalled();
  });

  test('"Leave as is" is recorded, and the card then says so', async () => {
    leaveRunAsIs.mockResolvedValue(undefined);
    fetchRun.mockResolvedValueOnce({ attention: [CARD] }).mockResolvedValueOnce({
      attention: [
        {
          ...CARD,
          actions: [],
          resolution: { kind: 'left', at: '2026-12-01T11:00:00.000Z' }
        }
      ]
    });
    render(<NeedsAttentionCard runId="chat-1" />);
    fireEvent.click(await screen.findByTestId('needs-attention-leaveAsIs'));
    await waitFor(() => expect(leaveRunAsIs).toHaveBeenCalledWith('chat-1'));
    expect(await screen.findByTestId('needs-attention-resolution')).toHaveTextContent(
      'Nothing was repeated.'
    );
    expect(screen.queryByRole('button', { name: 'Leave as is' })).toBeNull();
  });

  test('a viewer the server offers no action sees the card without buttons', async () => {
    fetchRun.mockResolvedValue({ attention: [{ ...CARD, actions: [] }] });
    render(<NeedsAttentionCard runId="chat-1" />);
    const card = await screen.findByTestId('needs-attention-card');
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
  });

  test('a run that needs nothing shows nothing', async () => {
    fetchRun.mockResolvedValue({ state: 'failed' });
    const { container } = render(<NeedsAttentionCard runId="chat-1" />);
    await waitFor(() => expect(fetchRun).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
