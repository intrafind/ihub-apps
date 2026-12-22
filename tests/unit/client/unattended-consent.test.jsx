// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The consent card of an agent: off by default; giving it needs the typed
 * confirmation; once given it says who allowed it and when, and can be
 * withdrawn; a consent that no longer covers the agent says so.
 */

import '@testing-library/jest-dom';
import { render, screen, act, fireEvent } from '@testing-library/react';

const AGENT_ID = 'agt_' + 'd'.repeat(32);
const mockApi = {
  giveUnattendedConsent: jest.fn(),
  withdrawUnattendedConsent: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  giveUnattendedConsent: (...args) => mockApi.giveUnattendedConsent(...args),
  withdrawUnattendedConsent: (...args) => mockApi.withdrawUnattendedConsent(...args)
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  return { useTranslation: () => ({ t: enT, i18n: { language: 'en' } }) };
});

const { enT: t } = require('./helpers/i18nMock');
const UnattendedConsentCard =
  require('../../../client/src/features/agents/components/UnattendedConsentCard').default;

beforeEach(() => {
  mockApi.giveUnattendedConsent.mockReset();
  mockApi.withdrawUnattendedConsent.mockReset();
});

describe('UnattendedConsentCard', () => {
  it('is off by default and is given only after typing the word', async () => {
    const onChange = jest.fn();
    mockApi.giveUnattendedConsent.mockResolvedValue({
      givenBy: { id: 'u1', name: 'Olga Owner' },
      givenAt: '2026-12-21T08:00:00.000Z',
      current: true
    });
    render(
      <UnattendedConsentCard
        agentId={AGENT_ID}
        consent={null}
        updatedAt="2026-12-21T07:59:00.000Z"
        onChange={onChange}
      />
    );
    expect(screen.getByText(t('agents.consent.offText'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t('agents.consent.give') }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      button => button.textContent === t('agents.consent.confirm')
    );
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    fireEvent.change(dialog.querySelector('input'), {
      target: { value: t('agents.consent.token') }
    });
    expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
    await act(async () => fireEvent.click(confirm));
    expect(mockApi.giveUnattendedConsent).toHaveBeenCalledWith(AGENT_ID, {
      updatedAt: '2026-12-21T07:59:00.000Z'
    });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ current: true }));
  });

  it('once given, says who allowed it and can be withdrawn', async () => {
    const onChange = jest.fn();
    mockApi.withdrawUnattendedConsent.mockResolvedValue();
    render(
      <UnattendedConsentCard
        agentId={AGENT_ID}
        consent={{
          givenBy: { id: 'u1', name: 'Olga' },
          givenAt: '2026-12-21T08:00:00Z',
          current: true
        }}
        onChange={onChange}
      />
    );
    expect(screen.getByText(t('agents.consent.onText'))).toBeInTheDocument();
    expect(screen.getByText(/Olga/)).toBeInTheDocument();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: t('agents.consent.withdraw') }))
    );
    expect(mockApi.withdrawUnattendedConsent).toHaveBeenCalledWith(AGENT_ID);
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('says when a consent no longer covers the agent, offers to give it again or withdraw it', () => {
    render(
      <UnattendedConsentCard
        agentId={AGENT_ID}
        consent={{
          givenBy: { id: 'u1', name: 'Olga' },
          givenAt: '2026-12-21T08:00:00Z',
          current: false
        }}
      />
    );
    expect(screen.getByText(/no longer valid/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('agents.consent.give') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('agents.consent.withdraw') })).toBeInTheDocument();
  });

  it('is given only after a change to what it covers is saved', () => {
    render(<UnattendedConsentCard agentId={AGENT_ID} consent={null} scopeUnsaved />);
    expect(screen.getByText(t('agents.consent.saveFirst'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('agents.consent.give') })).toBeDisabled();
  });
});
