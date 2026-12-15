// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Settings → Password: a local user changes their own password. The form shows
 * only when the server says the user may (`user.canChangePassword`), checks the
 * repeated password before sending, and shows the server's refusal by its code.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    let text = lookup(key) ?? (typeof fallback === 'string' ? fallback : options?.defaultValue);
    for (const [name, value] of Object.entries(options || {})) {
      text = text?.replaceAll(`{{${name}}}`, String(value));
    }
    return text ?? key;
  };
  return { useTranslation: () => ({ t }) };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const mockChange = jest.fn();
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  changeOwnPassword: (...args) => mockChange(...args)
}));

const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));

const mockAuth = { user: { id: 'ada', canChangePassword: true } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => mockAuth
}));

import PasswordPage from '../../../client/src/features/settings/pages/PasswordPage';

function fill(current, next, repeat) {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('Repeat new password'), { target: { value: repeat } });
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
}

beforeEach(() => {
  mockChange.mockReset();
  mockAnnounce.mockReset();
  mockAuth.user = { id: 'ada', canChangePassword: true };
});

test('sends the passwords and confirms the change', async () => {
  mockChange.mockResolvedValue(undefined);
  render(<PasswordPage />);
  fill('old-password', 'new-password', 'new-password');

  expect(await screen.findByTestId('password-change-done')).toBeInTheDocument();
  expect(mockAnnounce).toHaveBeenCalledWith(
    'Your password was changed. You were signed out on all other devices.'
  );
  expect(mockChange).toHaveBeenCalledWith({
    currentPassword: 'old-password',
    newPassword: 'new-password'
  });
  expect(screen.getByLabelText('New password')).toHaveValue('');
});

test('does not send when the repeated password differs', () => {
  render(<PasswordPage />);
  fill('old-password', 'new-password', 'other-password');
  expect(screen.getByTestId('password-change-error')).toHaveTextContent(
    'The two new passwords are not the same.'
  );
  expect(mockAnnounce).toHaveBeenCalledWith('The two new passwords are not the same.');
  expect(mockChange).not.toHaveBeenCalled();
});

test('marks the field an error is about, and clears the error when it is edited', () => {
  render(<PasswordPage />);
  fill('old-password', 'new-password', 'other-password');
  const repeat = screen.getByLabelText('Repeat new password');
  expect(repeat).toHaveAttribute('aria-invalid', 'true');
  expect(repeat).toHaveAccessibleDescription('The two new passwords are not the same.');
  expect(screen.getByLabelText('New password')).not.toHaveAttribute('aria-invalid');

  fireEvent.change(repeat, { target: { value: 'new-password' } });
  expect(screen.queryByTestId('password-change-error')).not.toBeInTheDocument();
  expect(repeat).not.toHaveAttribute('aria-invalid');
});

test('shows a wrong current password by its code', async () => {
  mockChange.mockRejectedValue({
    response: { status: 400, data: { code: 'CURRENT_PASSWORD_INVALID', detail: 'x' } }
  });
  render(<PasswordPage />);
  fill('wrong', 'new-password', 'new-password');
  await waitFor(() =>
    expect(screen.getByTestId('password-change-error')).toHaveTextContent(
      'The current password is not correct.'
    )
  );
  expect(screen.getByLabelText('Current password')).toHaveAttribute('aria-invalid', 'true');
});

test('offers no form when the user may not change their password', () => {
  mockAuth.user = { id: 'ada', canChangePassword: false };
  render(<PasswordPage />);
  expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
  expect(screen.getByTestId('password-change-unavailable')).toBeInTheDocument();
});
