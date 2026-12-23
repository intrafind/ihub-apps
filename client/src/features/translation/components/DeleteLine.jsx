// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/** When a translation is deleted by itself, and a way to delete it now. */
function DeleteLine({ record, onDelete, children }) {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(
    new Date(record.expiresAt)
  );
  return (
    <p className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
      <span>{t('documentTranslation.delete.on', { date })}</span>
      <LinkButton onClick={onDelete}>{t('documentTranslation.delete.now')}</LinkButton>
      {children}
    </p>
  );
}

/** A small action that reads as part of a line. */
export function LinkButton({ children, ...rest }) {
  return (
    <button
      type="button"
      className="min-h-6 rounded-sm text-link underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
      {...rest}
    >
      {children}
    </button>
  );
}

export default DeleteLine;
