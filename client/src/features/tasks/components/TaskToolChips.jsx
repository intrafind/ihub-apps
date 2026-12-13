// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import StatusDot from '../../../shared/components/StatusDot';
import IntegrationLogo from '../../integrations/picker/IntegrationLogo';
import { MANAGE_INTEGRATIONS_PATH } from '../../integrations/picker/IntegrationPicker';
import { effectSummary } from '../../integrations/picker/pickerState';
import { connectionProblemOf } from '../utils/taskTools';

const CHIP =
  'inline-flex max-w-full items-center gap-1.5 rounded-full border bg-white py-1 pl-1.5 pr-2.5 text-xs font-medium dark:bg-gray-800';

/**
 * The summary line of a task's tools: "Web search on · 3 of 9 integrations
 * on · 1 asks for approval". The web search part is left out when the app has
 * no web search (`webSearch === null`), the approval part when nothing that
 * is on asks for approval, and "of N" when `total` is not known.
 *
 * @param {{webSearch: boolean|null, on: number, total?: number|null, approval: number}} counts
 * @param {Function} t - i18next `t`
 * @returns {string}
 */
export function toolSummaryText({ webSearch, on, total = null, approval }, t) {
  const parts = [];
  if (webSearch === true) parts.push(t('scheduledTasks.tools.summary.webOn', 'Web search on'));
  if (webSearch === false) parts.push(t('scheduledTasks.tools.summary.webOff', 'Web search off'));
  if (typeof total === 'number') {
    if (total > 0) {
      parts.push(
        t('scheduledTasks.tools.summary.integrationsOf', '{{on}} of {{count}} integrations on', {
          on,
          count: total
        })
      );
    }
  } else {
    parts.push(
      t('scheduledTasks.tools.summary.integrations', '{{count}} integrations on', { count: on })
    );
  }
  if (approval > 0) {
    parts.push(
      t('scheduledTasks.tools.summary.approval', '{{count}} ask for approval', { count: approval })
    );
  }
  return parts.join(' · ');
}

/**
 * The link to Settings → Integrations, where the user connects an
 * integration (the page the chat picker's "Manage integrations…" opens). It
 * opens in a new tab, so a form that is being filled in stays as it is.
 *
 * @param {Object} props
 * @param {Object} props.row - The integration row (`name`, `connection`)
 * @param {string} [props.className]
 */
export function ConnectLink({ row, className = '' }) {
  const { t } = useTranslation();
  const reconnect = connectionProblemOf(row) === 'reconnect';
  return (
    <Link
      to={MANAGE_INTEGRATIONS_PATH}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-block whitespace-nowrap py-0.5 font-semibold text-indigo-700 hover:underline dark:text-indigo-300 ${className}`}
    >
      {reconnect
        ? t('scheduledTasks.tools.reconnect', 'Reconnect {{name}}', { name: row.name })
        : t('scheduledTasks.tools.connect', 'Connect {{name}}', { name: row.name })}
      <span aria-hidden="true"> →</span>
      <span className="sr-only">
        {' '}
        {t('scheduledTasks.tools.opensInNewTab', '(opens in a new tab)')}
      </span>
    </Link>
  );
}

/**
 * Amber panels for integrations that are on but cannot be used until the
 * owner connects them: a run stops before it uses one.
 *
 * @param {Object} props
 * @param {Object[]} props.rows - Integration rows that are on
 * @param {'form'|'proposal'} [props.variant='form'] - The form asks to connect
 *   now; a chat card says what would happen.
 */
export function ConnectionWarnings({ rows, variant = 'form' }) {
  const { t } = useTranslation();
  const problems = (Array.isArray(rows) ? rows : []).filter(row => connectionProblemOf(row));
  if (problems.length === 0) return null;
  return (
    <div className="space-y-2">
      {problems.map(row => {
        const reconnect = connectionProblemOf(row) === 'reconnect';
        let text;
        if (variant === 'proposal') {
          text = reconnect
            ? t(
                'scheduledTasks.tools.warning.proposalReconnect',
                '{{name}} needs to be reconnected for you, so runs would stop before they use it.',
                { name: row.name }
              )
            : t(
                'scheduledTasks.tools.warning.proposalNotConnected',
                '{{name}} is not connected for you, so runs would stop before they use it.',
                { name: row.name }
              );
        } else {
          text = reconnect
            ? t(
                'scheduledTasks.tools.warning.formReconnect',
                '{{name}} needs to be reconnected for you. Reconnect it now, or runs stop before they use it.',
                { name: row.name }
              )
            : t(
                'scheduledTasks.tools.warning.formNotConnected',
                '{{name}} is not connected for you. Connect it now, or runs stop before they use it.',
                { name: row.name }
              );
        }
        return (
          <div
            key={row.id}
            className="flex flex-wrap items-start gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200"
          >
            <Icon
              name="exclamation-triangle"
              size="sm"
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
            />
            <span className="min-w-0 flex-1">{text}</span>
            <ConnectLink row={row} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * One chip of a task's tools: logo, name, and — in gray text — whether it
 * asks for approval; a status dot and "not connected" when the owner has to
 * connect it first.
 */
function ToolChip({ row, showEffects }) {
  const { t } = useTranslation();
  const problem = connectionProblemOf(row);
  const effects = showEffects ? effectSummary(row.effects, t) : '';
  return (
    <li className={`${CHIP} border-gray-200 text-gray-900 dark:border-gray-600 dark:text-gray-100`}>
      <IntegrationLogo row={row} size="sm" />
      <span className="min-w-0 truncate">{row.name}</span>
      {effects && <span className="font-normal text-gray-600 dark:text-gray-400">· {effects}</span>}
      {row.requiresApproval && (
        <span className="font-normal text-gray-600 dark:text-gray-400">
          · {t('scheduledTasks.tools.chip.asksForApproval', 'asks for approval')}
        </span>
      )}
      {problem && (
        <StatusDot
          status="warn"
          size="sm"
          showLabel
          labelClassName="font-normal text-amber-800 dark:text-amber-300"
          label={
            problem === 'reconnect'
              ? t('scheduledTasks.tools.chip.reconnect', 'reconnect needed')
              : t('scheduledTasks.tools.chip.notConnected', 'not connected')
          }
        />
      )}
    </li>
  );
}

/**
 * The chips of what a task may use: web search first (when on), then one
 * chip per integration that is on, then what the task still lists but the app
 * no longer offers (struck through). Used by the collapsed tools section of
 * the task form, the task page and the chat's confirmation cards.
 *
 * @param {Object} props
 * @param {boolean} [props.webSearch=false] - Show the web search chip.
 * @param {Object[]} [props.rows=[]] - Integration rows (`id`, `name`, `icon`,
 *   `effects`, `requiresApproval`, `connection`).
 * @param {Array<{id: string, name?: string}>} [props.missing=[]] - Saved in
 *   the task, no longer offered by the app.
 * @param {boolean} [props.showEffects=false] - Add "read · write" to each chip.
 * @param {string} [props.className]
 * @returns {JSX.Element|null}
 */
export default function TaskToolChips({
  webSearch = false,
  rows = [],
  missing = [],
  showEffects = false,
  className = ''
}) {
  const { t } = useTranslation();
  if (!webSearch && rows.length === 0 && missing.length === 0) return null;
  return (
    <ul className={`flex flex-wrap gap-2 ${className}`}>
      {webSearch && (
        <li
          className={`${CHIP} border-gray-200 text-gray-900 dark:border-gray-600 dark:text-gray-100`}
        >
          <IntegrationLogo row={{ kind: 'websearch' }} size="sm" />
          <span>{t('scheduledTasks.tools.webSearch', 'Web search')}</span>
        </li>
      )}
      {rows.map(row => (
        <ToolChip key={row.id} row={row} showEffects={showEffects} />
      ))}
      {missing.map(item => (
        <li
          key={item.id}
          className={`${CHIP} border-dashed border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-400`}
        >
          <span className="min-w-0 truncate line-through">{item.name || item.id}</span>
          <span className="font-normal">
            {t('scheduledTasks.tools.noLongerOffered', '(no longer offered)')}
          </span>
        </li>
      ))}
    </ul>
  );
}
