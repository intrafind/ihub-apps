// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { fieldErrorAttributes, fieldErrorId } from '../utils/fieldErrors';
import { INPUT_CLASS } from './formStyles';
import RequiredMark from './RequiredMark';

/**
 * The form of the Governance group: what its members may do, its name and its description.
 * Its right goes to single people only, so it has no permissions to tick, no external groups
 * and no parents; the people are added below the form.
 *
 * @param {Object} props
 * @param {Object} props.group
 * @param {Object<string, string>} props.errors
 * @param {(field: string, value: string) => void} props.onChange
 */
function GovernanceGroupForm({ group, errors, onChange }) {
  const { t } = useTranslation();
  return (
    <div className="bg-surface-raised shadow-sm px-4 py-5 sm:rounded-lg sm:p-6 space-y-6">
      <div
        className="bg-warning-subtle border border-warning/40 rounded-md p-4 flex"
        data-testid="governance-group-notice"
      >
        <Icon name="exclamation-triangle" size="md" className="text-warning mt-0.5 mr-3 shrink-0" />
        <div className="text-sm text-admin-fg dark:text-admin-fg-dark">
          <h3 className="font-medium">{t('admin.groups.governance.title')}</h3>
          <ul className="mt-1 list-disc pl-4 space-y-1">
            <li>{t('admin.groups.governance.people')}</li>
            <li>{t('admin.groups.governance.admins')}</li>
            <li>{t('admin.groups.governance.audit')}</li>
          </ul>
        </div>
      </div>

      <div>
        <label
          htmlFor="group-name"
          className="block text-sm font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
        >
          {t('admin.groups.groupName', 'Group Name')}
          <RequiredMark />
        </label>
        <input
          type="text"
          id="group-name"
          name="name"
          required
          {...fieldErrorAttributes('name', errors.name)}
          value={group.name || ''}
          onChange={e => onChange('name', e.target.value)}
          className={`${INPUT_CLASS} mt-1 block`}
        />
        {errors.name && (
          <p id={fieldErrorId('name')} className="mt-1 text-sm text-danger">
            {errors.name}
          </p>
        )}
      </div>

      <div>
        <label
          htmlFor="group-description"
          className="block text-sm font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
        >
          {t('admin.groups.description', 'Description')}
        </label>
        <textarea
          id="group-description"
          value={group.description || ''}
          onChange={e => onChange('description', e.target.value)}
          rows={3}
          className={`${INPUT_CLASS} mt-1 block`}
        />
      </div>
    </div>
  );
}

export default GovernanceGroupForm;
