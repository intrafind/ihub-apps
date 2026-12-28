// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import Icon from '../../../shared/components/Icon';
import SearchPicker, { flatSections } from '../../../shared/components/SearchPicker';
import { INPUT_CLASS, LABEL_CLASS, SECONDARY_BUTTON_CLASS } from './formStyles';

/**
 * One of all users.
 *
 * @param {Object} props
 * @param {{id: string}|null} props.value
 * @param {(person: {id: string, label: string}) => void} props.onChange
 * @returns {JSX.Element}
 */
export function PersonPicker({ value, onChange }) {
  const { t, i18n } = useTranslation();
  const [people, setPeople] = useState([]);

  // Members and everybody else: together, all users.
  useEffect(() => {
    let current = true;
    Promise.all(
      ['members', 'candidates'].map(list => makeAdminApiCall(`/admin/governance/${list}`))
    )
      .then(answers => {
        if (current) setPeople(answers.flatMap(({ data }) => data?.items || []));
      })
      .catch(() => {
        // The picker then says that there is nobody to choose.
      });
    return () => {
      current = false;
    };
  }, []);

  const options = useMemo(
    () =>
      people
        .map(({ id, name, username, email }) => ({
          id,
          label: name || username || id,
          detail: [username, email].filter(Boolean).join(' · ')
        }))
        .sort((a, b) => a.label.localeCompare(b.label, i18n.language)),
    [people, i18n.language]
  );
  const sectionsOf = useMemo(() => flatSections(options), [options]);

  return (
    <SearchPicker
      sectionsOf={sectionsOf}
      selectedIds={value ? [value.id] : []}
      onPick={id => onChange(options.find(option => option.id === id))}
      label={t('admin.governance.export.person')}
      texts={{ search: t('admin.groups.members.searchPlaceholder') }}
      icon="user"
      panelClassName="left-0 w-80 max-w-full"
      renderTrigger={({ triggerProps }) => (
        <button type="button" {...triggerProps} className={SECONDARY_BUTTON_CLASS}>
          <Icon name="user" size="sm" />
          {value ? value.label : t('admin.governance.export.person')}
          <Icon name="chevron-down" size="sm" />
        </button>
      )}
    />
  );
}

/**
 * The first and the last day of a period, both optional (`''`).
 *
 * @param {Object} props
 * @param {{from: string, to: string}} props.value
 * @param {(period: {from: string, to: string}) => void} props.onChange
 * @returns {JSX.Element}
 */
export function PeriodFields({ value, onChange }) {
  const { t } = useTranslation();
  const baseId = useId();
  return (
    <div className="grid gap-4 sm:grid-cols-2 sm:max-w-md">
      {['from', 'to'].map(name => (
        <div key={name}>
          <label htmlFor={`${baseId}-${name}`} className={LABEL_CLASS}>
            {t(`admin.governance.export.${name}`)}
          </label>
          <input
            id={`${baseId}-${name}`}
            type="date"
            value={value[name]}
            onChange={event => onChange({ ...value, [name]: event.target.value })}
            className={INPUT_CLASS}
          />
        </div>
      ))}
    </div>
  );
}

/** Whether the last day comes before the first. */
export const isPeriodWrong = ({ from, to }) => Boolean(from && to && from > to);

/** A period in words, or null when there is none. */
export function periodOf({ from, to }, t, language) {
  // The server means days in UTC: no time zone may move them.
  const day = value =>
    new Date(`${value}T00:00:00Z`).toLocaleDateString(language, { timeZone: 'UTC' });
  if (from && to)
    return t('admin.governance.export.period.range', { from: day(from), to: day(to) });
  if (from) return t('admin.governance.export.period.since', { from: day(from) });
  if (to) return t('admin.governance.export.period.until', { to: day(to) });
  return null;
}
