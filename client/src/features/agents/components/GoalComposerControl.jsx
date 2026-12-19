// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { MAX_GOAL_DONE_WHEN_CHARS } from '../../../../../shared/goalRuns.js';

/**
 * "Work until done" in the composer of an agent chat (feature `goalRuns`).
 * Off, a toggle chip. On, the chip says that the message is the goal, and a
 * field takes when it is done. The server checks the goal after each turn and
 * decides whether the agent goes on; nothing about it is decided here.
 *
 * @param {Object} props
 * @param {boolean} props.active - The next message is sent as a goal.
 * @param {(active: boolean) => void} props.onActiveChange
 * @param {string} props.doneWhen
 * @param {(text: string) => void} props.onDoneWhenChange
 * @param {boolean} [props.disabled]
 * @returns {JSX.Element}
 */
export default function GoalComposerControl({
  active,
  onActiveChange,
  doneWhen,
  onDoneWhenChange,
  disabled = false
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const hintId = useId();
  return (
    <div className="mx-2 mt-2 flex min-w-0 flex-col gap-1" data-testid="goal-composer">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={active}
          disabled={disabled}
          onClick={() => onActiveChange(!active)}
          data-testid="goal-toggle"
          className={`inline-flex min-h-7 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 ${
            active
              ? 'bg-primary-subtle text-fg ring-1 ring-primary'
              : 'text-fg-secondary hover:bg-control-hover'
          }`}
        >
          <Icon name="flag" size="xs" aria-hidden="true" />
          {t('agents.goal.toggle', 'Work until done')}
        </button>
        {active && (
          <span id={hintId} className="min-w-0 text-xs text-fg-secondary">
            {t(
              'agents.goal.hint',
              'Your message is the goal. The agent keeps working, and a check after each turn decides whether it is done.'
            )}
          </span>
        )}
      </div>
      {active && (
        <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
          <label htmlFor={fieldId} className="flex-none text-xs font-medium text-fg">
            {t('agents.goal.doneWhen', 'Done when')}
          </label>
          <input
            id={fieldId}
            type="text"
            value={doneWhen}
            maxLength={MAX_GOAL_DONE_WHEN_CHARS}
            onChange={event => onDoneWhenChange(event.target.value)}
            aria-describedby={hintId}
            data-testid="goal-done-when"
            placeholder={t(
              'agents.goal.doneWhenPlaceholder',
              'Optional, for example: the report lists every supplier with a source'
            )}
            className="min-w-0 flex-1 rounded border border-line-control bg-white px-2 py-1 text-xs text-fg dark:bg-gray-900 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
          />
        </div>
      )}
    </div>
  );
}
