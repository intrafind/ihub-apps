// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { INPUT_CLASS, LABEL_CLASS } from './formStyles';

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
