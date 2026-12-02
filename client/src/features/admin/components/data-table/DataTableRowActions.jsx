// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import DataTableKebabMenu from './DataTableKebabMenu';

/**
 * Split an action list into "inline" (rendered as icon buttons) and "overflow"
 * (rendered as kebab-menu items). Rules:
 *
 * - Hidden actions (`hidden(row)` returns truthy) are dropped.
 * - An action with `placement: 'overflow'` always goes into the kebab, also when
 *   it is destructive: a rare action that is named, not just an icon.
 * - If the count of the other visible actions is below `kebabThreshold`
 *   (default 4), those are all inline.
 * - Otherwise: every action with `priority: 'primary'` stays inline, every
 *   `destructive` action stays inline, everything else goes into the kebab.
 * - If no action is marked `primary` at all, the first non-destructive action
 *   is promoted to keep at least one obvious action inline.
 */
export function splitActions(actions, row, kebabThreshold = 4) {
  const shown = (actions || []).filter(a => !(a.hidden && a.hidden(row)));
  const forced = shown.filter(a => a.placement === 'overflow');
  const visible = shown.filter(a => a.placement !== 'overflow');
  if (visible.length < kebabThreshold) return { inline: visible, overflow: forced };

  const hasPrimary = visible.some(a => a.priority === 'primary');
  let promoted = null;
  if (!hasPrimary) {
    promoted = visible.find(a => !a.destructive) || null;
  }

  const inline = [];
  const overflow = [];
  visible.forEach(a => {
    if (a.priority === 'primary' || a.destructive || a === promoted) inline.push(a);
    else overflow.push(a);
  });
  return { inline, overflow: [...overflow, ...forced] };
}

function ActionButton({ action, row }) {
  const disabled = action.disabled ? action.disabled(row) : false;
  const busy = action.busy ? action.busy(row) : false;
  const colorClass = action.destructive
    ? 'text-red-600 hover:text-red-800 hover:bg-red-50 dark:text-red-400 dark:hover:text-red-300 dark:hover:bg-red-900/30'
    : 'text-gray-500 hover:text-indigo-600 hover:bg-indigo-50 dark:text-gray-400 dark:hover:text-indigo-300 dark:hover:bg-indigo-900/30';

  const className = [
    'p-1.5 rounded-md transition-colors focus:outline-hidden focus:ring-2 focus:ring-indigo-500',
    colorClass,
    action.className || '',
    'disabled:opacity-50 disabled:cursor-not-allowed'
  ].join(' ');

  const content = busy ? (
    <Icon name="refresh" size="sm" className="animate-spin" />
  ) : (
    <Icon name={action.icon || 'pencil'} size="sm" />
  );

  // `title` may depend on the row, e.g. to explain why an action is disabled.
  const title =
    (typeof action.title === 'function' ? action.title(row) : action.title) || action.label;

  // A link can't be disabled, so a disabled link action renders as a button.
  if (action.href && !disabled) {
    return (
      <a
        href={action.href(row)}
        target={action.target}
        rel={action.target === '_blank' ? 'noopener noreferrer' : undefined}
        title={title}
        aria-label={action.label}
        className={className}
        onClick={e => {
          if (action.onClick) {
            e.preventDefault();
            action.onClick(row);
          }
        }}
      >
        {content}
      </a>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={() => action.onClick && action.onClick(row)}
      title={title}
      aria-label={action.label}
      className={className}
    >
      {content}
    </button>
  );
}

function DataTableRowActions({ actions, row, kebabThreshold = 3, density = 'normal' }) {
  const { t } = useTranslation();
  const { inline, overflow } = splitActions(actions, row, kebabThreshold);
  const padY = density === 'compact' ? 'py-1.5' : 'py-3';

  return (
    <td
      className={[
        'sticky right-0 z-10 px-3',
        padY,
        'whitespace-nowrap text-right',
        'bg-white dark:bg-gray-900',
        'group-hover:bg-gray-50 dark:group-hover:bg-gray-800',
        'shadow-[inset_1px_0_0_rgba(0,0,0,0.12)] dark:shadow-[inset_1px_0_0_rgba(255,255,255,0.14)]'
      ].join(' ')}
      onClick={e => e.stopPropagation()}
    >
      <div className="flex items-center justify-end gap-1">
        {inline.map(action => (
          <ActionButton key={action.id} action={action} row={row} />
        ))}
        {overflow.length > 0 && (
          <DataTableKebabMenu
            items={overflow}
            row={row}
            label={t('common.moreActions', 'More actions')}
          />
        )}
      </div>
    </td>
  );
}

export default DataTableRowActions;
