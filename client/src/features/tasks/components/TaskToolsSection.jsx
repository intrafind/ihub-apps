// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Badge from '../../../shared/components/Badge';
import Icon from '../../../shared/components/Icon';
import Switch from '../../../shared/components/Switch';
import IntegrationLogo from '../../integrations/picker/IntegrationLogo';
import {
  connectionDotOf,
  effectSummary,
  matchesQuery
} from '../../integrations/picker/pickerState';
import TaskToolChips, { ConnectionWarnings, ConnectLink, toolSummaryText } from './TaskToolChips';
import {
  connectionProblemOf,
  enabledToolsOfRow,
  isIntegrationOn,
  setIntegrationOn,
  setToolOn,
  summarizeSelection,
  toolsNoLongerOffered,
  toolsOfRow
} from '../utils/taskTools';

/** Above this many rows the list gets a filter box and an All / On / Off filter. */
export const FILTER_THRESHOLD = 8;

/** How long the filter waits for typing to pause before it says how many rows it shows. */
const FILTER_ANNOUNCE_DELAY_MS = 600;

/** The id of the web search row; never an integration id (those carry a prefix). */
const WEB_ROW_ID = '__websearch__';

const SECONDARY_BUTTON =
  'inline-flex shrink-0 items-center rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-600 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700';

const WRITING_EFFECTS = new Set(['write', 'destructive']);

/** An id that is safe to put into an IDREF list (no spaces). */
const idPart = value => String(value).replace(/\s+/g, '_');

/**
 * One row of the list: an integration (or web search) with its badges, its
 * effects, a disclosure for its actions and the switch.
 */
function ToolRow({
  row,
  isWeb,
  on,
  actions,
  enabledActionIds,
  open,
  idBase,
  onToggle,
  onToggleOpen,
  onToggleAction
}) {
  const { t } = useTranslation();
  const nameId = `${idBase}-name`;
  const badgesId = `${idBase}-badges`;
  const metaId = `${idBase}-meta`;
  const hintId = `${idBase}-hint`;
  const panelId = `${idBase}-actions`;

  const problem = isWeb ? null : connectionProblemOf(row);
  const unavailable = !isWeb && !problem && connectionDotOf(row) === 'error';
  const approval = !isWeb && row.requiresApproval === true;
  const meta = isWeb
    ? t('scheduledTasks.tools.webSearchMeta', 'Searches the web and reads the pages it finds')
    : effectSummary(row.effects, t);

  const total = actions.length;
  const enabledCount = enabledActionIds.length;
  const actionsLabel =
    on && enabledCount < total
      ? t('scheduledTasks.tools.actionsSome', '{{on}} of {{count}} actions', {
          on: enabledCount,
          count: total
        })
      : t('scheduledTasks.tools.actions', '{{count}} actions', { count: total });

  let hint = null;
  if (on && problem) {
    hint =
      problem === 'reconnect'
        ? t(
            'scheduledTasks.tools.hint.reconnect',
            'The connection has to be renewed. Runs stop before they use it.'
          )
        : t(
            'scheduledTasks.tools.hint.notConnected',
            'Not connected for you. Runs stop before they use it.'
          );
  } else if (on && approval) {
    hint = t('scheduledTasks.tools.hint.approval', 'Runs pause and ask you before they write.');
  }

  const hasBadges = approval || Boolean(problem) || unavailable;
  const describedBy =
    [hasBadges ? badgesId : null, meta ? metaId : null, hint ? hintId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <li className="border-t border-gray-200 first:border-t-0 dark:border-gray-700">
      <div className="flex items-center gap-3 px-3 py-2">
        <span className="flex shrink-0 text-indigo-600 dark:text-indigo-400">
          <IntegrationLogo row={isWeb ? { kind: 'websearch' } : row} />
        </span>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span id={nameId} className="text-sm font-semibold text-gray-900 dark:text-gray-100">
              {row.name}
            </span>
            {hasBadges && (
              <span id={badgesId} className="inline-flex flex-wrap items-center gap-1.5">
                {approval && (
                  <Badge
                    tone="neutral"
                    variant="outline"
                    size="sm"
                    icon={<Icon name="hand-raised" size="xs" />}
                  >
                    {t('scheduledTasks.needsApproval', 'Asks for approval')}
                  </Badge>
                )}
                {problem && (
                  <Badge
                    tone="warning"
                    size="sm"
                    icon={<Icon name="exclamation-triangle" size="xs" />}
                  >
                    {problem === 'reconnect'
                      ? t('integrationPicker.status.reconnect', 'Reconnect needed')
                      : t('integrationPicker.status.notConnected', 'Not connected')}
                  </Badge>
                )}
                {unavailable && (
                  <Badge tone="danger" size="sm">
                    {t('integrationPicker.status.unavailable', 'Unavailable')}
                  </Badge>
                )}
              </span>
            )}
          </div>
          {(meta || total > 0) && (
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-gray-600 dark:text-gray-400">
              {meta && <span id={metaId}>{meta}</span>}
              {meta && total > 0 && <span aria-hidden="true">·</span>}
              {total > 0 && (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  aria-label={t('scheduledTasks.tools.actionsButton', '{{name}}: {{actions}}', {
                    name: row.name,
                    actions: actionsLabel
                  })}
                  onClick={onToggleOpen}
                  className="inline-flex min-h-6 items-center gap-0.5 rounded px-0.5 py-1 font-medium text-indigo-700 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-600 dark:text-indigo-300"
                >
                  {actionsLabel}
                  <Icon
                    name="chevronDown"
                    size="sm"
                    aria-hidden="true"
                    className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
                  />
                </button>
              )}
            </div>
          )}
          {hint && (
            <p
              className={`text-sm ${
                problem ? 'text-amber-800 dark:text-amber-300' : 'text-gray-600 dark:text-gray-400'
              }`}
            >
              <span id={hintId}>{hint}</span>
              {problem && (
                <>
                  {' '}
                  <ConnectLink row={row} />
                </>
              )}
            </p>
          )}
        </div>
        <Switch
          checked={on}
          onChange={onToggle}
          size="md"
          aria-labelledby={nameId}
          aria-describedby={describedBy}
        />
      </div>
      {total > 0 && (
        <fieldset
          id={panelId}
          hidden={!open}
          className="mx-3 mb-3 ml-12 space-y-1 rounded-lg bg-gray-50 px-3 py-2.5 dark:bg-gray-900/40"
        >
          <legend className="float-left mb-1 w-full text-xs text-gray-600 dark:text-gray-400">
            {t('scheduledTasks.tools.actionsLegend', 'Actions this task may use')}
          </legend>
          {actions.map(tool => {
            const checkboxId = `${idBase}-tool-${idPart(tool.id)}`;
            return (
              <div key={tool.id} className="clear-left flex min-h-7 items-center gap-2">
                <input
                  id={checkboxId}
                  type="checkbox"
                  className="h-4 w-4 rounded border-gray-400 text-indigo-600 focus:ring-indigo-500 dark:border-gray-500"
                  checked={on && enabledActionIds.includes(tool.id)}
                  onChange={event => onToggleAction(tool.id, event.target.checked)}
                />
                <label htmlFor={checkboxId} className="text-sm text-gray-800 dark:text-gray-200">
                  {tool.name}
                  {WRITING_EFFECTS.has(tool.effect) && (
                    <span className="ml-1 text-xs text-gray-600 dark:text-gray-400">
                      {t('scheduledTasks.tools.writes', '(writes)')}
                    </span>
                  )}
                </label>
              </div>
            );
          })}
        </fieldset>
      )}
    </li>
  );
}

/**
 * "Tools and integrations" of the task form: one row per integration (web
 * search first), each with a switch and its actions behind a disclosure. A
 * run can use only what is on here. The task always saves an explicit
 * selection; "Reset to my defaults" brings back what a new task starts with.
 *
 * The section can start collapsed to a chip summary with a "Change" button
 * (a task opened from a chat, or a saved task); expanding it moves the focus
 * to the first switch.
 *
 * @param {Object} props
 * @param {import('../utils/taskTools').TaskToolOptions} props.options - The app's tool options
 * @param {import('../utils/taskTools').TaskToolSelection} props.selection - What is on
 * @param {(next: import('../utils/taskTools').TaskToolSelection) => void} props.onChange
 * @param {boolean} [props.legacy=false] - The task followed the app's defaults until now.
 * @param {boolean} [props.startCollapsed=false] - Start with the chip summary.
 * @param {string} [props.error] - A validation message for the tools.
 * @param {string} [props.className] - Classes of the section card.
 * @param {string} [props.description] - Replaces the text under the title (an
 *   administrator sets the tools up for other users).
 * @returns {JSX.Element|null}
 *
 * @example
 * <TaskToolsSection options={options} selection={selection} onChange={setSelection} />
 */
export default function TaskToolsSection({
  options,
  selection,
  onChange,
  legacy = false,
  startCollapsed = false,
  error,
  className = '',
  description
}) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const listRef = useRef(null);
  const focusFirstSwitchRef = useRef(false);

  const [collapsed, setCollapsed] = useState(startCollapsed);
  const [openPanels, setOpenPanels] = useState(() => new Set());
  // The actions a row had when it was switched off, restored when it is
  // switched on again.
  const [remembered, setRemembered] = useState({});
  const [query, setQuery] = useState('');
  // `ids`: the rows the On / Off filter matched when it was picked. A row
  // switched while it is active stays visible until the filter changes.
  const [filter, setFilter] = useState({ mode: 'all', ids: null });
  // `{ text, undo }`: what Reset did, and the selection Undo brings back.
  const [resetStatus, setResetStatus] = useState(null);

  const { items, integrations, webSearch, defaults, alwaysIncluded } = options;

  const rows = useMemo(
    () => [
      ...(webSearch.available
        ? [
            {
              id: WEB_ROW_ID,
              kind: 'websearch',
              name: t('scheduledTasks.tools.webSearch', 'Web search')
            }
          ]
        : []),
      ...integrations
    ],
    [webSearch.available, integrations, t]
  );

  const isOn = row =>
    row.id === WEB_ROW_ID
      ? selection.websearchEnabled === true
      : isIntegrationOn(row, items, selection.enabledTools);

  const showFilter = rows.length > FILTER_THRESHOLD;
  const visibleRows = showFilter
    ? rows.filter(row => matchesQuery(row, query) && (!filter.ids || filter.ids.has(row.id)))
    : rows;

  // "N shown" for a screen reader, once the filter text or the filter has
  // changed and the typing has paused.
  const shownTextRef = useRef('');
  shownTextRef.current = t('scheduledTasks.tools.filter.shown', '{{count}} shown', {
    count: visibleRows.length
  });
  const announceRef = useRef(announce);
  announceRef.current = announce;
  const lastFilterRef = useRef({ query, filter });
  useEffect(() => {
    if (lastFilterRef.current.query === query && lastFilterRef.current.filter === filter) {
      return undefined;
    }
    lastFilterRef.current = { query, filter };
    const timer = setTimeout(
      () => announceRef.current(shownTextRef.current),
      FILTER_ANNOUNCE_DELAY_MS
    );
    return () => clearTimeout(timer);
  }, [query, filter]);

  useEffect(() => {
    if (collapsed || !focusFirstSwitchRef.current) return;
    focusFirstSwitchRef.current = false;
    listRef.current?.querySelector('button[role="switch"]')?.focus();
  }, [collapsed]);

  // Saved tools the app no longer offers: removed when the task is saved, so
  // the section says so even when the app offers nothing to switch.
  const missing = toolsNoLongerOffered(selection.enabledTools, options);
  // The tools without a switch this task has: one copied from a chat that
  // left an integration's tool out does not have it.
  const included = alwaysIncluded.filter(entry => selection.enabledTools?.includes(entry.id));
  if (rows.length === 0 && included.length === 0 && missing.length === 0) return null;

  const summary = summarizeSelection(options, selection);
  const summaryText = toolSummaryText(
    {
      webSearch: summary.webSearch,
      on: summary.onRows.length,
      total: summary.total,
      approval: summary.approval
    },
    t
  );

  const change = next => {
    setResetStatus(null);
    onChange(next);
  };

  const toggleRow = (row, on) => {
    if (row.id === WEB_ROW_ID) {
      change({ ...selection, websearchEnabled: on });
      return;
    }
    const restore = remembered[row.id] || [];
    setRemembered(prev => ({
      ...prev,
      [row.id]: on ? [] : enabledToolsOfRow(row, items, selection.enabledTools)
    }));
    change({
      ...selection,
      enabledTools: setIntegrationOn(selection.enabledTools, row, items, on, restore)
    });
  };

  const toggleAction = (row, toolId, on) => {
    // Unticking the last action leaves the row off; ticking one of a row that
    // is off switches the row on with that action only.
    setRemembered(prev => ({ ...prev, [row.id]: [] }));
    change({ ...selection, enabledTools: setToolOn(selection.enabledTools, toolId, on) });
  };

  const togglePanel = rowId =>
    setOpenPanels(prev => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });

  const reset = () => {
    const next = {
      enabledTools: [...defaults.enabledTools],
      websearchEnabled: defaults.websearchEnabled
    };
    const counts = summarizeSelection(options, next);
    const details = [
      t('scheduledTasks.tools.reset.integrationsOn', '{{count}} integrations on', {
        count: counts.onRows.length
      }),
      ...(webSearch.available
        ? [
            next.websearchEnabled
              ? t('scheduledTasks.tools.reset.webOn', 'web search on')
              : t('scheduledTasks.tools.reset.webOff', 'web search off')
          ]
        : [])
    ].join(', ');
    const text =
      defaults.source === 'user'
        ? t(
            'scheduledTasks.tools.reset.statusUser',
            'Reset to your defaults for this app: {{details}}.',
            {
              details
            }
          )
        : t('scheduledTasks.tools.reset.statusApp', "Reset to the app's defaults: {{details}}.", {
            details
          });
    const undo = selection;
    setRemembered({});
    setOpenPanels(new Set());
    onChange(next);
    setResetStatus({ text, undo });
    announce(text);
  };

  const undoReset = () => {
    if (!resetStatus?.undo) return;
    const text = t('scheduledTasks.tools.reset.undone', 'Your choice is back.');
    onChange(resetStatus.undo);
    setResetStatus({ text, undo: null });
    announce(text);
  };

  const expand = () => {
    focusFirstSwitchRef.current = true;
    setCollapsed(false);
  };

  const onCount = rows.filter(isOn).length;
  const pickFilter = mode =>
    setFilter({
      mode,
      ids:
        mode === 'all'
          ? null
          : new Set(rows.filter(row => isOn(row) === (mode === 'on')).map(row => row.id))
    });
  const filterOptions = [
    {
      mode: 'all',
      label: t('scheduledTasks.tools.filter.all', 'All {{count}}', { count: rows.length })
    },
    { mode: 'on', label: t('scheduledTasks.tools.filter.on', 'On {{count}}', { count: onCount }) },
    {
      mode: 'off',
      label: t('scheduledTasks.tools.filter.off', 'Off {{count}}', { count: rows.length - onCount })
    }
  ];

  return (
    <section className={className} aria-labelledby={titleId}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-80 space-y-1">
          <h2 id={titleId} className="text-base font-semibold text-gray-900 dark:text-gray-100">
            {t('scheduledTasks.fields.tools', 'Tools and integrations')}
          </h2>
          {!collapsed && (
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {description ||
                t(
                  'scheduledTasks.tools.description',
                  'A run can use only what is on here. It starts with your defaults for this app; you can switch on anything the app offers.'
                )}
            </p>
          )}
          {rows.length > 0 && (
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">{summaryText}</p>
          )}
        </div>
        {rows.length > 0 &&
          (collapsed ? (
            <button
              type="button"
              className={SECONDARY_BUTTON}
              aria-label={t('scheduledTasks.tools.changeLabel', 'Change tools and integrations')}
              aria-expanded={false}
              onClick={expand}
            >
              {t('scheduledTasks.tools.change', 'Change')}
            </button>
          ) : (
            <button type="button" className={SECONDARY_BUTTON} onClick={reset}>
              {defaults.source === 'user'
                ? t('scheduledTasks.tools.reset.toMine', 'Reset to my defaults')
                : t('scheduledTasks.tools.reset.toApp', 'Reset to app defaults')}
            </button>
          ))}
      </div>

      {legacy && (
        <div className="flex gap-2 rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-700 dark:bg-gray-800 dark:text-gray-300">
          <Icon
            name="information-circle"
            size="sm"
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-gray-600 dark:text-gray-400"
          />
          <span>
            {t(
              'scheduledTasks.tools.legacyNote',
              "This task used the app's defaults. When you save, it keeps what is on below and no longer follows later changes to the app."
            )}
          </span>
        </div>
      )}

      {!collapsed && resetStatus && (
        <div className="flex items-center gap-3 rounded-lg bg-indigo-50 px-3 py-2 text-sm text-indigo-900 dark:bg-indigo-900/30 dark:text-indigo-200">
          <p className="flex-1">{resetStatus.text}</p>
          {resetStatus.undo && (
            <button
              type="button"
              onClick={undoReset}
              className="rounded px-1.5 py-1 text-sm font-semibold text-indigo-700 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-600 dark:text-indigo-300"
            >
              {t('common.undo', 'Undo')}
            </button>
          )}
        </div>
      )}

      {collapsed ? (
        <>
          <TaskToolChips
            webSearch={summary.webSearch === true}
            rows={summary.onRows}
            missing={missing.map(id => ({ id }))}
          />
          <ConnectionWarnings rows={summary.onRows} />
        </>
      ) : (
        <>
          {showFilter && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="relative min-w-60 flex-1">
                <span className="sr-only">
                  {t('scheduledTasks.tools.filter.label', 'Filter integrations')}
                </span>
                <Icon
                  name="search"
                  size="sm"
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500"
                />
                <input
                  type="search"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder={t('scheduledTasks.tools.filter.placeholder', 'Filter integrations…')}
                  className="block w-full rounded-lg border border-gray-300 bg-white py-2 pl-8 pr-3 text-sm text-gray-900 placeholder-gray-500 focus:border-indigo-500 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:placeholder-gray-400"
                />
              </label>
              <div
                role="group"
                aria-label={t('scheduledTasks.tools.filter.show', 'Show')}
                className="flex gap-0.5 rounded-lg bg-gray-100 p-0.5 dark:bg-gray-900/60"
              >
                {filterOptions.map(option => {
                  const pressed = filter.mode === option.mode;
                  return (
                    <button
                      key={option.mode}
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => pickFilter(option.mode)}
                      className={`min-h-8 rounded-md px-3 text-sm font-medium focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                        pressed
                          ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-gray-100'
                          : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {rows.length > 0 &&
            (visibleRows.length > 0 ? (
              <ul
                ref={listRef}
                className="overflow-hidden rounded-lg border border-gray-200 dark:border-gray-700"
              >
                {visibleRows.map(row => {
                  const isWeb = row.id === WEB_ROW_ID;
                  const actions = isWeb ? [] : toolsOfRow(row, items);
                  return (
                    <ToolRow
                      key={row.id}
                      row={row}
                      isWeb={isWeb}
                      on={isOn(row)}
                      actions={actions}
                      enabledActionIds={
                        isWeb ? [] : enabledToolsOfRow(row, items, selection.enabledTools)
                      }
                      open={openPanels.has(row.id)}
                      idBase={`${baseId}-${idPart(row.id)}`}
                      onToggle={on => toggleRow(row, on)}
                      onToggleOpen={() => togglePanel(row.id)}
                      onToggleAction={(toolId, on) => toggleAction(row, toolId, on)}
                    />
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-lg border border-gray-200 px-3 py-4 text-center text-sm text-gray-600 dark:border-gray-700 dark:text-gray-400">
                {t('integrationPicker.noMatch', 'No integrations match.')}
              </p>
            ))}
        </>
      )}

      {missing.length > 0 && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t(
            'scheduledTasks.tools.noLongerOfferedNote',
            '{{count}} saved tools are no longer offered by the app. They are removed when you save.',
            { count: missing.length }
          )}
        </p>
      )}

      {included.length > 0 && (
        <p className="flex items-start gap-2 text-sm text-gray-600 dark:text-gray-400">
          <Icon
            name="information-circle"
            size="sm"
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-gray-500 dark:text-gray-400"
          />
          <span>
            {t(
              'scheduledTasks.tools.alwaysIncluded',
              'Always part of the app, so not switchable here: {{names}}',
              { names: included.map(entry => entry.name).join(', ') }
            )}
          </span>
        </p>
      )}

      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </section>
  );
}
