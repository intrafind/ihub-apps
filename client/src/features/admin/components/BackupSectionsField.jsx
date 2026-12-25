// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { GOVERNANCE_GROUP_ID } from '../../../../../shared/governance.js';
import { CHECKBOX_CLASS } from './formStyles';

/** What a backup can hold, in the order of the server (`backupSections.js`). */
export const BACKUP_SECTIONS = ['configuration', 'users', 'keys', 'logs', 'content'];

/** Chosen when the page opens: everything but what other people wrote. */
export const DEFAULT_BACKUP_SECTIONS = ['configuration', 'users', 'keys', 'logs'];

/**
 * The choice of what goes into a backup.
 *
 * @param {Object} props
 * @param {string[]} props.value - The chosen sections
 * @param {(next: string[]) => void} props.onChange
 * @param {boolean} props.mayIncludeContent - Whether this person may export what other
 *   people wrote (a member of the Governance group)
 * @param {boolean} [props.disabled]
 */
function BackupSectionsField({ value, onChange, mayIncludeContent, disabled = false }) {
  const { t } = useTranslation();
  const id = useId();

  const toggle = section =>
    onChange(
      BACKUP_SECTIONS.filter(name =>
        name === section ? !value.includes(name) : value.includes(name)
      )
    );

  return (
    <fieldset className="mb-4" data-testid="backup-sections">
      <legend className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark">
        {t('admin.backup.sections.title')}
      </legend>
      <ul className="mt-2 divide-y divide-admin-divider dark:divide-admin-divider-dark border border-line rounded-md">
        {BACKUP_SECTIONS.map(section => {
          const locked = section === 'content' && !mayIncludeContent;
          return (
            <li key={section} className="flex items-start gap-3 px-3 py-3">
              <input
                id={`${id}-${section}`}
                type="checkbox"
                checked={value.includes(section) && !locked}
                disabled={disabled || locked}
                onChange={() => toggle(section)}
                aria-describedby={`${id}-${section}-hint`}
                className={`${CHECKBOX_CLASS} mt-0.5 shrink-0`}
              />
              <div className="min-w-0">
                <label
                  htmlFor={`${id}-${section}`}
                  className="block text-sm font-medium text-admin-fg dark:text-admin-fg-dark"
                >
                  {t(`admin.backup.sections.${section}.label`)}
                </label>
                <div
                  id={`${id}-${section}-hint`}
                  className="mt-0.5 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark"
                >
                  <p>{t(`admin.backup.sections.${section}.hint`)}</p>
                  {locked && (
                    <p className="mt-1">
                      {t('admin.backup.sections.content.locked')}{' '}
                      <Link
                        to={`/admin/groups/${GOVERNANCE_GROUP_ID}`}
                        className="underline font-medium text-admin-fg dark:text-admin-fg-dark"
                      >
                        {t('admin.backup.sections.content.openGroup')}
                      </Link>
                    </p>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
        {t('admin.backup.sections.restoreNote')}
      </p>
    </fieldset>
  );
}

export default BackupSectionsField;
