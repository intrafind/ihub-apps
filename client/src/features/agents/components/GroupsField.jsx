// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiPickerField } from '../../../shared/components/PickerFields';

/**
 * A field that holds user groups, picked from a searchable list.
 *
 * @param {Object} props - `label`, `hint`, `selectedIds`, `onChange`, `error` and `testId` as in
 *   {@link MultiPickerField}, and:
 * @param {Array<{id: string, name: string}>} props.groups
 */
export default function GroupsField({ groups, ...props }) {
  const { t } = useTranslation();
  const options = useMemo(
    () => groups.map(group => ({ id: group.id, label: group.name || group.id })),
    [groups]
  );
  return (
    <MultiPickerField
      {...props}
      options={options}
      icon="user-group"
      addLabel={t('admin.agentEditor.addGroup')}
      texts={{ search: t('admin.agentEditor.searchGroups') }}
    />
  );
}
