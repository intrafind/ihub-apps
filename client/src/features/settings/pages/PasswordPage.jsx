// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { changeOwnPassword } from '../../../api';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';

/** Matches MIN_PASSWORD_LENGTH in server/middleware/localAuth.js; the server checks again. */
const MIN_PASSWORD_LENGTH = 6;

const INPUT_CLASS =
  'block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-xs focus:border-indigo-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100';

/** Which field a server error code is about, so the field can say it is invalid. */
const FIELD_OF_CODE = {
  CURRENT_PASSWORD_INVALID: 'current',
  PASSWORD_TOO_SHORT: 'new',
  PASSWORD_TOO_LONG: 'new',
  PASSWORD_UNCHANGED: 'new'
};

function PasswordField({ id, label, value, onChange, autoComplete, describedBy, invalid }) {
  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
      >
        {label}
      </label>
      <input
        id={id}
        type="password"
        required
        value={value}
        onChange={e => onChange(e.target.value)}
        autoComplete={autoComplete}
        aria-describedby={describedBy || undefined}
        aria-invalid={invalid || undefined}
        className={INPUT_CLASS}
      />
    </div>
  );
}

/**
 * Settings → Password: a user who signed in with a local account changes their
 * own password, when the admin allows it (Admin → Authentication → Local
 * Authentication). The change signs the user out everywhere else.
 *
 * The outcome is shown under the form and said to screen readers through the
 * page's one live region (`useAnnounce`). An error about one field marks that
 * field invalid and is part of its description; editing a field clears it.
 */
export default function PasswordPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const announce = useAnnounce();
  const fieldId = useId();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  // { text, field }: field is 'current', 'new', 'confirm' or null (the whole form).
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  const allowed = user?.canChangePassword === true;

  const fail = (text, field = null) => {
    setError({ text, field });
    announce(text);
  };

  const edit = setValue => value => {
    setValue(value);
    setError(null);
  };

  const errorId = `${fieldId}-error`;
  const fieldError = field => error !== null && error.field === field;
  const describe = (field, ...ids) =>
    [...ids, fieldError(field) ? errorId : null].filter(Boolean).join(' ');

  const handleSubmit = async event => {
    event.preventDefault();
    setDone(false);
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      fail(
        t(
          'apiErrors.PASSWORD_TOO_SHORT',
          'The new password must have at least {{minLength}} characters.',
          { minLength: MIN_PASSWORD_LENGTH }
        ),
        'new'
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      fail(t('passwordChange.mismatch', 'The two new passwords are not the same.'), 'confirm');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await changeOwnPassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setDone(true);
      announce(
        t(
          'passwordChange.done',
          'Your password was changed. You were signed out on all other devices.'
        )
      );
    } catch (err) {
      fail(
        apiErrorMessage(err, t, t('passwordChange.failed', 'Could not change your password.')),
        FIELD_OF_CODE[err?.response?.data?.code] ?? null
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
        {t('passwordChange.title', 'Change password')}
      </h1>
      <p className="mt-1 mb-6 text-sm text-gray-600 dark:text-gray-400">
        {t(
          'passwordChange.subtitle',
          'Choose a new password for your account. You stay signed in here and are signed out on all other devices.'
        )}
      </p>

      {!allowed ? (
        <div
          className="rounded-lg border border-gray-200 bg-white p-5 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300"
          data-testid="password-change-unavailable"
        >
          {t(
            'passwordChange.unavailable',
            'You cannot change your password here. Ask your administrator.'
          )}
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-lg border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800"
          data-testid="password-change-form"
          noValidate
        >
          <PasswordField
            id={`${fieldId}-current`}
            label={t('passwordChange.current', 'Current password')}
            value={currentPassword}
            onChange={edit(setCurrentPassword)}
            autoComplete="current-password"
            describedBy={describe('current')}
            invalid={fieldError('current')}
          />
          <PasswordField
            id={`${fieldId}-new`}
            label={t('passwordChange.new', 'New password')}
            value={newPassword}
            onChange={edit(setNewPassword)}
            autoComplete="new-password"
            describedBy={describe('new', `${fieldId}-hint`)}
            invalid={fieldError('new')}
          />
          <p id={`${fieldId}-hint`} className="-mt-2 text-xs text-gray-500 dark:text-gray-400">
            {t('passwordChange.hint', 'At least {{minLength}} characters.', {
              minLength: MIN_PASSWORD_LENGTH
            })}
          </p>
          <PasswordField
            id={`${fieldId}-confirm`}
            label={t('passwordChange.confirm', 'Repeat new password')}
            value={confirmPassword}
            onChange={edit(setConfirmPassword)}
            autoComplete="new-password"
            describedBy={describe('confirm')}
            invalid={fieldError('confirm')}
          />

          {error && (
            <div
              id={errorId}
              className="flex items-start gap-2 rounded-md bg-red-50 p-3 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300"
              data-testid="password-change-error"
            >
              <Icon name="exclamation-circle" size="sm" className="mt-0.5 flex-none" />
              <span>{error.text}</span>
            </div>
          )}
          {done && (
            <div
              className="flex items-start gap-2 rounded-md bg-green-50 p-3 text-sm text-green-700 dark:bg-green-900/30 dark:text-green-300"
              data-testid="password-change-done"
            >
              <Icon name="check-circle" size="sm" className="mt-0.5 flex-none" />
              <span>
                {t(
                  'passwordChange.done',
                  'Your password was changed. You were signed out on all other devices.'
                )}
              </span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving || !currentPassword || !newPassword || !confirmPassword}
              className="inline-flex items-center rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving
                ? t('passwordChange.saving', 'Changing…')
                : t('passwordChange.submit', 'Change password')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
