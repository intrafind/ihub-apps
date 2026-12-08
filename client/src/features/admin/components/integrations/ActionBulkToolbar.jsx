// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { APPROVAL_MODES } from '../../../../../../shared/toolApproval.js';
import { CHECKBOX_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';
import { approvalModeLabel } from '../ToolApprovalFields';
import { ACTION_FILTERS, ADMIN_SIDE_EFFECTS, isActionMode } from './actionBulkEdit';

const SELECT_CLASS =
  'px-2 py-1 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-xs focus:outline-hidden focus:ring-2 focus:ring-indigo-500 disabled:opacity-50';

const CHIP_CLASS =
  'inline-flex min-h-6 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500';
const CHIP_ON =
  'border-indigo-600 bg-indigo-50 text-indigo-800 dark:border-indigo-400 dark:bg-indigo-900/40 dark:text-indigo-200';
const CHIP_OFF =
  'border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700';

/** Label of a filter chip. */
function filterLabel(t, filter) {
  switch (filter) {
    case 'all':
      return t('admin.integrations.bulk.filter.all', 'All');
    case 'read':
      return t('admin.integrations.bulk.filter.read', 'Reads');
    case 'write':
      return t('admin.integrations.bulk.filter.write', 'Changes');
    case 'destructive':
      return t('admin.integrations.bulk.filter.destructive', 'Deletes');
    default:
      return t('admin.integrations.bulk.filter.unknown', 'Not declared');
  }
}

/** Label of a side effect an admin sets. */
function sideEffectLabel(t, effect) {
  switch (effect) {
    case 'read':
      return t('admin.integrations.bulk.treatAs.read', 'Read: only reads');
    case 'write':
      return t('admin.integrations.bulk.treatAs.write', 'Change: writes data');
    default:
      return t('admin.integrations.bulk.treatAs.destructive', 'Delete: removes data');
  }
}

/**
 * A select that runs its action when an option is picked and goes back to its
 * placeholder, so the same choice can be applied to the next selection.
 */
function ApplySelect({ label, placeholder, options, onPick, disabled, testId }) {
  const id = useId();
  const ref = useRef(null);
  return (
    <span className="inline-flex items-center gap-1">
      <label htmlFor={id} className="text-xs font-medium text-gray-700 dark:text-gray-300">
        {label}
      </label>
      <select
        id={id}
        ref={ref}
        value=""
        disabled={disabled}
        data-testid={testId}
        className={SELECT_CLASS}
        onChange={e => {
          const value = e.target.value;
          if (!value) return;
          onPick(value);
          if (ref.current) ref.current.value = '';
        }}
      >
        <option value="">{placeholder}</option>
        {options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/**
 * The toolbar above an installation's actions: filter by what an action does,
 * select the shown ones, and set what the selected actions are and how they
 * ask. Nothing is saved here: the changes go into the page's drafts and the
 * save bar saves them.
 *
 * @param {Object} props
 * @param {string} props.filter - one of `ACTION_FILTERS`
 * @param {(filter: string) => void} props.onFilter
 * @param {Object<string,number>} props.counts - actions per filter
 * @param {number} props.shownCount - actions the filter shows
 * @param {number} props.selectedShownCount - of those, how many are selected
 * @param {number} props.selectedCount - every selected action
 * @param {(on: boolean) => void} props.onSelectShown - select or clear every shown action
 * @param {(value: string|null) => void} props.onTreatAs - the side effect, null: what the server says
 * @param {(mode: string|undefined) => void} props.onMode - the approval mode, undefined: the integration's
 * @param {() => void} props.onRecommended - set up the selected (or every) action as recommended
 * @param {() => void} props.onClear - clear the selection
 * @param {boolean} [props.disabled]
 * @returns {JSX.Element}
 */
export default function ActionBulkToolbar({
  filter,
  onFilter,
  counts,
  shownCount,
  selectedShownCount,
  selectedCount,
  onSelectShown,
  onTreatAs,
  onMode,
  onRecommended,
  onClear,
  disabled = false
}) {
  const { t } = useTranslation();
  const allShown = shownCount > 0 && selectedShownCount === shownCount;
  const someShown = selectedShownCount > 0 && !allShown;
  const treatAsOptions = [
    ...ADMIN_SIDE_EFFECTS.map(effect => ({ value: effect, label: sideEffectLabel(t, effect) })),
    {
      value: 'server',
      label: t('admin.integrations.bulk.treatAs.server', 'As the system says (remove mine)')
    }
  ];
  const modeOptions = [
    {
      value: 'inherit',
      label: t('admin.integrations.bulk.mode.inherit', 'As the integration')
    },
    ...APPROVAL_MODES.filter(isActionMode).map(mode => ({
      value: mode,
      label: approvalModeLabel(t, mode)
    }))
  ];

  return (
    <div className="mb-3 space-y-2" data-testid="actions-bulk-toolbar">
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t('admin.integrations.bulk.filterLabel', 'Show actions')}
      >
        {ACTION_FILTERS.map(name => (
          <button
            key={name}
            type="button"
            aria-pressed={filter === name}
            onClick={() => onFilter(name)}
            className={`${CHIP_CLASS} ${filter === name ? CHIP_ON : CHIP_OFF}`}
            data-testid={`actions-filter-${name}`}
          >
            {filterLabel(t, name)}
            <span className="text-gray-500 dark:text-gray-400">{counts?.[name] ?? 0}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-gray-50 px-2 py-1.5 dark:bg-gray-800/60">
        <label className="inline-flex items-center gap-2 text-xs font-medium text-gray-700 dark:text-gray-300">
          <input
            type="checkbox"
            className={CHECKBOX_CLASS}
            checked={allShown}
            ref={el => {
              if (el) el.indeterminate = someShown;
            }}
            disabled={disabled || shownCount === 0}
            onChange={e => onSelectShown(e.target.checked)}
            data-testid="actions-select-shown"
          />
          {t('admin.integrations.bulk.selectShown', 'Select all shown')}
        </label>
        <span className="text-xs text-gray-600 dark:text-gray-400">
          {t('admin.integrations.bulk.selected', '{{count}} selected', { count: selectedCount })}
        </span>
        <ApplySelect
          label={t('admin.integrations.bulk.treatAsLabel', 'Treat as')}
          placeholder={t('admin.integrations.bulk.choose', 'Choose…')}
          options={treatAsOptions}
          disabled={disabled || selectedCount === 0}
          onPick={value => onTreatAs(value === 'server' ? null : value)}
          testId="actions-bulk-treat-as"
        />
        <ApplySelect
          label={t('admin.integrations.bulk.modeLabel', 'Approval')}
          placeholder={t('admin.integrations.bulk.choose', 'Choose…')}
          options={modeOptions}
          disabled={disabled || selectedCount === 0}
          onPick={value => onMode(value === 'inherit' ? undefined : value)}
          testId="actions-bulk-mode"
        />
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          disabled={disabled || counts?.all === 0}
          onClick={onRecommended}
          data-testid="actions-bulk-recommended"
        >
          {selectedCount > 0
            ? t('admin.integrations.bulk.recommendedSelected', 'Apply recommended to selected')
            : t('admin.integrations.bulk.recommendedAll', 'Apply recommended to all')}
        </button>
        {selectedCount > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="text-xs font-medium text-indigo-700 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-300"
          >
            {t('admin.integrations.bulk.clear', 'Clear selection')}
          </button>
        )}
      </div>
      <p className="text-xs text-gray-600 dark:text-gray-400">
        {t(
          'admin.integrations.bulk.help',
          'Recommended: reads run without asking, changes ask (the user can allow them for the chat), deletes ask every time. A read counts only once you confirm it here or the definition declares it. Save to apply.'
        )}
      </p>
    </div>
  );
}
