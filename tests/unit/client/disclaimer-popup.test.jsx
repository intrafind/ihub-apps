// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';

let mockAuth = null;
const mockFetch = jest.fn();
const mockAcknowledge = jest.fn();

jest.mock('react-i18next', () =>
  require('./helpers/i18nMock').resolvingRefs({
    useTranslation: () => ({
      t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
      i18n: { language: 'en' }
    })
  })
);
jest.mock('../../../client/src/api', () => ({
  fetchMyDisclaimerAcknowledgement: (...args) => mockFetch(...args),
  acknowledgeDisclaimerOnServer: (...args) => mockAcknowledge(...args)
}));
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  useOptionalAuth: () => mockAuth
}));

import DisclaimerPopup from '../../../client/src/shared/components/DisclaimerPopup';

const disclaimer = { version: '1.0', text: { en: 'Be careful.' } };
const signedIn = { isLoading: false, isAuthenticated: true, user: { id: 'alice' } };
const state = acknowledged => ({ enabled: true, version: '1.0', stored: true, acknowledged });

/** The disclaimer popup asks a signed-in user once per account, not once per browser. */
describe('DisclaimerPopup', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockFetch.mockReset();
    mockAcknowledge.mockReset().mockResolvedValue({});
    mockAuth = signedIn;
  });

  it('is not shown in a new browser when the account accepted it', async () => {
    mockFetch.mockResolvedValue(state(true));
    const closed = jest.fn();
    window.addEventListener('ihub-disclaimer-closed', closed);
    render(<DisclaimerPopup disclaimer={disclaimer} currentLanguage="en" />);
    await waitFor(() => expect(closed).toHaveBeenCalled());
    window.removeEventListener('ihub-disclaimer-closed', closed);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks an account that did not accept it, and stores the acceptance with it', async () => {
    mockFetch.mockResolvedValue(state(false));
    render(<DisclaimerPopup disclaimer={disclaimer} currentLanguage="de-DE" />);
    await userEvent.click(await screen.findByRole('button', { name: 'I Understand' }));
    expect(mockAcknowledge).toHaveBeenCalledWith({ version: '1.0', language: 'de' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not ask again in this browser when storing the acceptance failed', async () => {
    mockFetch.mockResolvedValue(state(false));
    mockAcknowledge.mockRejectedValueOnce(new Error('503'));
    const { unmount } = render(<DisclaimerPopup disclaimer={disclaimer} currentLanguage="en" />);
    await userEvent.click(await screen.findByRole('button', { name: 'I Understand' }));
    await waitFor(() =>
      expect(window.localStorage.getItem('ihub-disclaimer-pending')).toBe('alice:1.0')
    );
    unmount();

    const closed = jest.fn();
    window.addEventListener('ihub-disclaimer-closed', closed);
    render(<DisclaimerPopup disclaimer={disclaimer} currentLanguage="en" />);
    await waitFor(() => expect(closed).toHaveBeenCalled());
    window.removeEventListener('ihub-disclaimer-closed', closed);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mockAcknowledge).toHaveBeenLastCalledWith({ version: '1.0' });
  });

  it('waits for the sign-in to resolve before it decides', () => {
    mockAuth = { isLoading: true };
    render(<DisclaimerPopup disclaimer={disclaimer} currentLanguage="en" />);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks an anonymous visitor by this browser only', async () => {
    mockAuth = { isLoading: false, isAuthenticated: false, user: { id: 'anonymous' } };
    render(<DisclaimerPopup disclaimer={disclaimer} currentLanguage="en" />);
    await userEvent.click(await screen.findByRole('button', { name: 'I Understand' }));
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockAcknowledge).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('ihub-disclaimer-acknowledged')).toBe('1.0');
  });
});
