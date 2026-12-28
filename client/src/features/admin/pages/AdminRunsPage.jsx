// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import { useCursorPager } from '../../../shared/hooks/useCursorPager';
import { usePlatformConfig } from '../../../shared/contexts/platformConfigContextValue';
import { FeatureFlags } from '../../../../../shared/featureFlags.js';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import RunStateBadge from '../../../shared/components/RunStateBadge';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import { DataTable, FilterSelect, SearchInput } from '../components/data-table';
import { useFilterParams } from '../hooks/useFilterState';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { CHECKBOX_CLASS, SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import UnattendedPauseCard from '../components/runs/UnattendedPauseCard';
import RunDetailDrawer from '../components/runs/RunDetailDrawer';
import WaitingAnswers from '../components/runs/WaitingAnswers';
import Tabs from '../../../shared/components/Tabs';
import {
  RUN_LIST_KINDS,
  RUN_LIST_STATES,
  elapsedMs,
  formatElapsed,
  isStoppable,
  principalLabel,
  runAgentLabel,
  runBadgeState,
  runFilterStateLabel,
  runKindLabel,
  runsAsLabel
} from '../components/runs/adminRunFormat';
import { formatDateTime, formatRelative } from '../../tasks/utils/taskFormat';
import { isAgentId } from '../../../../../shared/agentDefinition.js';
import { getLocalizedContent } from '../../../utils/localizeContent';

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = Math.max(...PAGE_SIZE_OPTIONS);

/** The most waiting questions the second tab lists. */
const WAITING_LIMIT = 200;

/** Error codes of a stop that mean the list on screen is out of date. */
const STALE_RUN_CODES = new Set(['RUN_NOT_ACTIVE', 'NOT_FOUND']);

/** The filters the page keeps in the query string, as the API names them. */
const FILTER_PARAMS = [
  'kind',
  'state',
  'user',
  'workflow',
  'agentId',
  'needsAttention',
  'failedOrStuck',
  'withSubAgents'
];

/** A name the list can be filtered by: no spaces. */
const isFilterName = value => Boolean(value) && !/\s/.test(value);

/**
 * The query of the list call for the filters in the URL: the same names, so a shared link and
 * the table never disagree. A value the API would refuse is left out rather than sent.
 *
 * @param {(name: string) => string} get - Reads a parameter of the page's URL
 * @returns {URLSearchParams}
 */
export function runListQuery(get) {
  const params = new URLSearchParams();
  const kind = get('kind');
  if (RUN_LIST_KINDS.includes(kind)) params.set('kind', kind);
  const state = get('state');
  if (RUN_LIST_STATES.includes(state)) params.set('state', state);
  const user = get('user').trim();
  if (isFilterName(user)) params.set('user', user);
  const workflow = get('workflow').trim();
  if (isFilterName(workflow)) params.set('workflow', workflow);
  const agentId = get('agentId');
  if (isAgentId(agentId)) params.set('agentId', agentId);
  if (get('needsAttention') === 'true') params.set('needsAttention', 'true');
  if (get('failedOrStuck') === 'true') params.set('failedOrStuck', 'true');
  if (get('withSubAgents') === 'true') params.set('withSubAgents', 'true');
  return params;
}

/**
 * Admin → Runs (`/admin/runs`): every run on the run service (scheduled runs, and chat answers
 * that continue on the server) and every workflow run, with an audited stop, and the pause of
 * unattended runs before an upgrade. Reads only `GET /api/admin/runs` and its actions (`_cancel`, `_pause-unattended`,
 * `_resume`) and, for the tab **Waiting for an answer** (`?view=waiting`),
 * `GET /api/admin/pending-interactions`; the details of a run open in a drawer. Workflow runs of the old engine are not on
 * the run service and keep their own page, linked here as legacy.
 *
 * An admin can stop any run, but never write into one: the page has no message field.
 */
function AdminRunsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const { platformConfig } = usePlatformConfig();
  // The same rule as the Workflows item of the admin sidebar: the executions page answers only
  // while its admin page and the workflows feature are on.
  const showLegacyLink =
    platformConfig?.admin?.pages?.workflows !== false &&
    new FeatureFlags(platformConfig).isEnabled('workflows', false);
  const agentsOn = new FeatureFlags(platformConfig).isEnabled('agents', false);
  const subAgentsOn = new FeatureFlags(platformConfig).isEnabled('subAgents', false);
  const headingRef = useRef(null);
  // The element inside the details drawer that gets focus after a stop started there.
  const drawerFocusRef = useRef(null);
  // The number of the latest list call: an older answer that arrives later is dropped.
  const loadSeqRef = useRef(0);
  const announce = useAnnounce();

  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  // The agents the filter offers: the provided ones and those of the runs seen so far.
  const [knownAgents, setKnownAgents] = useState({});
  const [pause, setPause] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [waiting, setWaiting] = useState({ items: [], more: false, loading: true, error: null });
  const waitingSeqRef = useRef(0);
  const [now, setNow] = useState(() => Date.now());
  const { requestConfirm, dialogProps } = useConfirmAction();

  const defaults = useMemo(() => ({ pageSize: String(DEFAULT_PAGE_SIZE) }), []);
  const { get, setMany } = useFilterParams(defaults);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number.parseInt(get('pageSize'), 10) || DEFAULT_PAGE_SIZE)
  );
  const filterQuery = runListQuery(get).toString();
  const anyFilter = FILTER_PARAMS.some(name => get(name) !== '');

  // A new filter or page size starts again at the first page.
  const { cursor, page, hasPrevious, goNext, goPrevious } = useCursorPager(
    `${filterQuery}|${pageSize}`
  );

  const view = get('view') === 'waiting' ? 'waiting' : 'runs';

  // Read with the page: the tab shows how many wait before it is opened.
  const loadWaiting = useCallback(async () => {
    waitingSeqRef.current += 1;
    const seq = waitingSeqRef.current;
    const show = next => {
      if (waitingSeqRef.current === seq) setWaiting(prev => ({ ...prev, loading: false, ...next }));
    };
    setWaiting(prev => ({ ...prev, loading: true }));
    try {
      const response = await makeAdminApiCall(`/admin/pending-interactions?limit=${WAITING_LIMIT}`);
      show({
        items: response.data.items || [],
        more: Boolean(response.data.nextCursor),
        error: null
      });
      setNow(Date.now());
    } catch (err) {
      show({ error: getAdminApiErrorMessage(err) });
    }
  }, []);

  useEffect(() => {
    void loadWaiting();
  }, [loadWaiting]);

  // Only the answer of the latest call is shown: with a filter typed letter by letter, a page
  // turned or a stop, an earlier call can come back last and would show another query's rows.
  const load = useCallback(async () => {
    loadSeqRef.current += 1;
    const seq = loadSeqRef.current;
    const isLatest = () => loadSeqRef.current === seq;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams(filterQuery);
      params.set('limit', String(pageSize));
      if (cursor) params.set('cursor', cursor);
      const response = await makeAdminApiCall(`/admin/runs?${params.toString()}`);
      if (!isLatest()) return;
      const rows = response.data.items || [];
      setItems(rows);
      setKnownAgents(known => {
        const next = { ...known };
        for (const run of rows) if (run.agentId) next[run.agentId] = runAgentLabel(t, run);
        return next;
      });
      setNextCursor(response.data.nextCursor || null);
      setPause(response.data.unattendedPause ?? null);
      setNow(Date.now());
    } catch (err) {
      if (isLatest()) setError(getAdminApiErrorMessage(err));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [filterQuery, pageSize, cursor, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Best effort: without this list the filter offers the agents of the runs on screen.
  useEffect(() => {
    if (!agentsOn) return undefined;
    let current = true;
    makeAdminApiCall('/admin/agents')
      .then(response => {
        if (!current) return;
        const provided = Object.fromEntries(
          (response.data?.items || []).map(agent => [agent.id, agent.name])
        );
        setKnownAgents(known => ({ ...provided, ...known }));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agentsOn]);

  // A list call still running when the page goes away is not shown.
  useEffect(
    () => () => {
      loadSeqRef.current += 1;
      waitingSeqRef.current += 1;
    },
    []
  );

  const showNotice = useCallback(
    text => {
      setNotice(text);
      // Said once through the page's one live region; the line under the card shows it.
      announce(text);
    },
    [announce]
  );

  const selected = selectedId ? items.find(item => item.runId === selectedId) || null : null;

  /**
   * Asks to stop `run`, and stops it on confirm.
   *
   * @param {Object} run - A row of the list
   * @param {{ current: (HTMLElement|null) }} [focusTarget] - Gets focus after the stop: the page
   *   heading for a stop from the table, an element of the drawer for a stop from the drawer,
   *   which stays open
   */
  const stopRun = useCallback(
    (run, focusTarget = headingRef) => {
      setNotice(null);
      requestConfirm({
        title: t('admin.runs.stop.confirmTitle', 'Stop this run of {{user}}?', {
          user: runsAsLabel(t, run)
        }),
        message: t(
          'admin.runs.stop.confirmMessage',
          '{{kind}}, started {{started}}. It stops at its next step, together with the runs it started. Nothing it did so far is undone.',
          {
            kind: runKindLabel(t, run.kind),
            started: formatDateTime(run.createdAt, language)
          }
        ),
        consequences: [
          t(
            'admin.runs.stop.confirmAudit',
            'The stop is recorded in the audit log with your name, the run and the user it runs as.'
          )
        ],
        confirmLabel: t('admin.runs.stop.confirm', 'Stop run'),
        danger: true,
        // The Stop button goes away with the run's new state.
        focusAfterSuccess: focusTarget,
        action: async () => {
          let response;
          try {
            response = await makeAdminApiCall(
              `/admin/runs/${encodeURIComponent(run.runId)}/_cancel`,
              { method: 'POST' }
            );
          } catch (err) {
            // The run ended or is gone meanwhile: the list shows it as it is now, and the
            // dialog still shows the server's answer.
            if (STALE_RUN_CODES.has(err?.response?.data?.code)) {
              await Promise.all([load(), loadWaiting()]);
            }
            throw err;
          }
          const children = response.data?.children?.length || 0;
          showNotice(
            children > 0
              ? t('admin.runs.stop.doneWithChildren', {
                  count: children,
                  defaultValue_one: 'The run and {{count}} run it started were stopped.',
                  defaultValue_other: 'The run and {{count}} runs it started were stopped.'
                })
              : t('admin.runs.stop.done', 'The run was stopped.')
          );
          await Promise.all([load(), loadWaiting()]);
        }
      });
    },
    [requestConfirm, t, language, load, loadWaiting, showNotice]
  );

  // From the drawer, focus stays inside it (it stays open, without its Stop button); if the
  // run left the list meanwhile and the drawer closed, it goes to the page heading.
  const drawerFocusTarget = useMemo(
    () => ({
      get current() {
        return drawerFocusRef.current || headingRef.current;
      }
    }),
    []
  );
  const stopRunFromDrawer = useCallback(
    run => stopRun(run, drawerFocusTarget),
    [stopRun, drawerFocusTarget]
  );

  const onPauseChanged = useCallback(
    next => {
      setPause(next);
      showNotice(
        next?.paused
          ? t('admin.runs.pause.done', 'Unattended runs are paused.')
          : t('admin.runs.resume.done', 'Unattended runs are resumed.')
      );
      return load();
    },
    [load, t, showNotice]
  );

  const kindOptions = [
    { value: '', label: t('admin.runs.filters.allKinds', 'All kinds') },
    ...RUN_LIST_KINDS.map(kind => ({ value: kind, label: runKindLabel(t, kind) }))
  ];
  const agentId = isAgentId(get('agentId')) ? get('agentId') : '';
  const agentOptions = [
    { value: '', label: t('admin.runs.filters.allAgents', 'All agents') },
    ...Object.entries(
      agentId && !knownAgents[agentId] ? { ...knownAgents, [agentId]: agentId } : knownAgents
    )
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, language))
  ];
  const stateOptions = [
    { value: '', label: t('admin.runs.filters.allStates', 'All states') },
    ...RUN_LIST_STATES.map(state => ({ value: state, label: runFilterStateLabel(t, state) }))
  ];

  const columns = [
    {
      key: 'user',
      header: t('admin.runs.columns.user', 'User'),
      sortable: true,
      sortAccessor: run => run.principal?.id ?? '',
      maxWidth: 'sm',
      truncate: true,
      render: run => (
        <span title={run.principal?.id}>
          {run.actsAs === 'agent'
            ? // The next column names it.
              t('admin.runs.agent.theAgent', 'The agent itself')
            : principalLabel(t, run.principal)}
        </span>
      )
    },
    {
      key: 'agent',
      header: t('admin.runs.columns.agent', 'Agent'),
      sortable: true,
      sortAccessor: run => runAgentLabel(t, run),
      maxWidth: 'sm',
      truncate: true,
      hideBelow: 'lg',
      render: run => {
        const label = runAgentLabel(t, run);
        return label ? <span title={label}>{label}</span> : '—';
      }
    },
    {
      key: 'target',
      header: t('admin.runs.columns.target', 'Chat, task or workflow'),
      maxWidth: 'sm',
      render: run =>
        run.kind === 'workflow' ? (
          <div className="min-w-0">
            <span className="block truncate">
              {getLocalizedContent(run.workflowName, language) || runKindLabel(t, 'workflow')}
            </span>
            <span className="block truncate font-mono text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {run.workflowId}
            </span>
          </div>
        ) : run.taskId ? (
          <div className="min-w-0">
            <span className="block">{runKindLabel(t, 'scheduled')}</span>
            <span className="block truncate font-mono text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {run.taskId}
            </span>
          </div>
        ) : run.chatId ? (
          <div className="min-w-0">
            <span className="block">
              {run.agentId
                ? t('admin.runs.target.chatWithAgent', 'Chat with an agent')
                : run.appId
                  ? t('admin.runs.target.chatInApp', 'Chat in {{app}}', { app: run.appId })
                  : t('admin.runs.target.chat', 'Chat')}
            </span>
            <span className="block truncate font-mono text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {run.chatId}
            </span>
          </div>
        ) : (
          '—'
        )
    },
    {
      key: 'kind',
      header: t('admin.runs.columns.kind', 'Kind'),
      // The column before it says the kind too, and the filter picks it.
      hideBelow: '2xl',
      render: run => runKindLabel(t, run.kind)
    },
    {
      key: 'state',
      header: t('admin.runs.columns.state', 'State'),
      render: run => (
        <div>
          <RunStateBadge state={runBadgeState(run, pause)} />
          {run.subAgentCount > 0 && (
            <span
              data-testid="run-sub-agent-count"
              className="mt-1 block whitespace-nowrap text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark"
            >
              {t('admin.runs.subAgents.count', {
                count: run.subAgentCount,
                defaultValue_one: '{{count}} sub-agent',
                defaultValue_other: '{{count}} sub-agents'
              })}
            </span>
          )}
        </div>
      )
    },
    {
      key: 'createdAt',
      header: t('admin.runs.columns.started', 'Started'),
      sortable: true,
      hideBelow: 'md',
      render: run => (
        <time dateTime={run.createdAt || undefined} className="whitespace-nowrap">
          {formatDateTime(run.createdAt, language) || '—'}
        </time>
      )
    },
    {
      key: 'elapsed',
      header: t('admin.runs.columns.elapsed', 'Elapsed'),
      sortable: true,
      sortAccessor: run => elapsedMs(run, now),
      hideBelow: 'md',
      render: run => (
        <span className="whitespace-nowrap">{formatElapsed(elapsedMs(run, now)) || '—'}</span>
      )
    },
    {
      key: 'lastActivityAt',
      header: t('admin.runs.columns.lastActivity', 'Last activity'),
      sortable: true,
      render: run => (
        <time
          dateTime={run.lastActivityAt || undefined}
          title={formatDateTime(run.lastActivityAt, language)}
          className="whitespace-nowrap"
        >
          {formatRelative(run.lastActivityAt, language, now) || '—'}
        </time>
      )
    }
  ];

  const actions = [
    {
      id: 'details',
      label: t('admin.runs.details.open', 'Show details'),
      icon: 'eye',
      priority: 'primary',
      onClick: run => setSelectedId(run.runId)
    },
    {
      id: 'stop',
      label: t('admin.runs.stop.action', 'Stop run…'),
      icon: 'stop-circle',
      destructive: true,
      hidden: run => !isStoppable(run),
      onClick: run => stopRun(run)
    }
  ];

  return (
    <div
      className={
        'bg-gray-50 dark:bg-gray-950 min-h-screen' /* palette-ok: admin page background gray-50/950 as AdminLayout; bg-sunken is gray-900 in dark and no admin role matches */
      }
    >
      <div className="max-w-7xl mx-auto py-8 px-4">
        <AdminBreadcrumb
          crumbs={[
            { label: t('admin.nav.overview', 'Overview'), href: '/admin' },
            { label: t('admin.nav.runs', 'Runs') }
          ]}
        />
        <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="text-2xl font-semibold text-admin-fg dark:text-admin-fg-dark focus:outline-hidden"
            >
              {t('admin.runs.title', 'Runs')}
            </h1>
            <p className="mt-1 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {t(
                'admin.runs.intro',
                'Every run on the server that waits to start, runs, waits for an answer or has ended: workflow runs, the runs of scheduled tasks, and chat answers that continue on the server. Only what describes a run is shown, never what was written.'
              )}
            </p>
            {showLegacyLink && (
              <p className="mt-1 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                {t(
                  'admin.runs.legacyIntro',
                  'Workflow runs of the old engine are not listed here.'
                )}{' '}
                <Link
                  to="/admin/workflows/executions"
                  className={
                    'font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
                  }
                >
                  {t('admin.runs.legacyLink', 'Workflow executions (legacy)')}
                </Link>
              </p>
            )}
          </div>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={() => {
              void load();
              void loadWaiting();
            }}
            disabled={loading || waiting.loading}
          >
            {t('admin.runs.refresh', 'Refresh')}
          </button>
        </div>

        <Tabs
          ariaLabel={t('admin.runs.tabs.label', 'Runs and open questions')}
          activeId={view}
          onChange={id => {
            setNotice(null);
            setMany({ view: id === 'waiting' ? id : null });
          }}
          tabs={[
            { id: 'runs', label: t('admin.runs.tabs.runs', 'All runs') },
            {
              id: 'waiting',
              label: t('admin.runs.tabs.waiting', 'Waiting for an answer'),
              count: waiting.items.length
            }
          ]}
        />

        {notice && (
          <p
            data-testid="runs-notice"
            className={
              'mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/20 dark:text-green-200' /* palette-ok: success notice green-50/900-20 with green-200/800 border and green-800/200 text; bg-success-subtle is green-900 at 30 % and text-success green-700/400 */
            }
          >
            {notice}
          </p>
        )}

        {view === 'waiting' ? (
          <WaitingAnswers
            items={waiting.items}
            hasMore={waiting.more}
            loading={waiting.loading}
            error={waiting.error}
            now={now}
            onReload={loadWaiting}
            onStop={row =>
              stopRun({
                runId: row.runId,
                kind: 'workflow',
                createdAt: row.runStartedAt,
                principal: row.principal
              })
            }
            onAnswered={() => {
              showNotice(t('admin.runs.waiting.answered', 'The answer was sent. The run goes on.'));
              void load();
              void loadWaiting();
            }}
          />
        ) : (
          <div role="tabpanel" id="tabpanel-runs" aria-labelledby="tab-runs">
            <UnattendedPauseCard pause={pause} onChanged={onPauseChanged} />

            <div
              role="group"
              aria-label={t('admin.runs.filters.label', 'Filter runs')}
              className={
                'mb-4 flex flex-wrap items-center gap-4 rounded-lg border border-gray-200 bg-white p-4 shadow-xs dark:border-gray-700 dark:bg-gray-800' /* palette-ok: fixed admin card surface and border (white/gray-800, gray-200/700); no admin role for them */
              }
            >
              <FilterSelect
                label={t('admin.runs.filters.kind', 'Kind')}
                value={get('kind')}
                onChange={value => setMany({ kind: value })}
                options={kindOptions}
              />
              <FilterSelect
                label={t('admin.runs.filters.state', 'State')}
                value={get('state')}
                onChange={value => setMany({ state: value })}
                options={stateOptions}
              />
              {(agentsOn || agentOptions.length > 1) && (
                <FilterSelect
                  label={t('admin.runs.filters.agent', 'Agent')}
                  value={agentId}
                  onChange={value => setMany({ agentId: value })}
                  options={agentOptions}
                />
              )}
              <SearchInput
                value={get('user')}
                onChange={value => setMany({ user: value })}
                placeholder={t('admin.runs.filters.userPlaceholder', 'User ID')}
                ariaLabel={t('admin.runs.filters.user', 'Only runs of the user with this ID')}
              />
              <label className="inline-flex items-center gap-2 text-sm text-admin-fg-body dark:text-admin-fg-body-dark">
                <input
                  type="checkbox"
                  className={CHECKBOX_CLASS}
                  checked={get('needsAttention') === 'true'}
                  onChange={event =>
                    setMany({ needsAttention: event.target.checked ? 'true' : null })
                  }
                />
                {t('admin.runs.filters.needsAttention', 'Only runs that need attention')}
              </label>
              <label className="inline-flex items-center gap-2 text-sm text-admin-fg-body dark:text-admin-fg-body-dark">
                <input
                  type="checkbox"
                  className={CHECKBOX_CLASS}
                  checked={get('failedOrStuck') === 'true'}
                  onChange={event =>
                    setMany({ failedOrStuck: event.target.checked ? 'true' : null })
                  }
                  data-testid="runs-filter-failed-or-stuck"
                />
                {t('admin.runs.filters.failedOrStuck', 'Only runs that failed or are stuck')}
              </label>
              {(subAgentsOn || get('withSubAgents') === 'true') && (
                <label className="inline-flex items-center gap-2 text-sm text-admin-fg-body dark:text-admin-fg-body-dark">
                  <input
                    type="checkbox"
                    className={CHECKBOX_CLASS}
                    checked={get('withSubAgents') === 'true'}
                    onChange={event =>
                      setMany({ withSubAgents: event.target.checked ? 'true' : null })
                    }
                    data-testid="runs-filter-with-sub-agents"
                  />
                  {t('admin.runs.filters.withSubAgents', 'Only runs that started sub-agents')}
                </label>
              )}
              {get('workflow') && (
                <span
                  data-testid="runs-filter-workflow"
                  className="text-sm text-admin-fg-body dark:text-admin-fg-body-dark"
                >
                  {t('admin.runs.filters.workflow', 'Only runs of the workflow {{id}}', {
                    id: get('workflow')
                  })}
                </span>
              )}
              {anyFilter && (
                <button
                  type="button"
                  onClick={() =>
                    setMany({
                      kind: null,
                      state: null,
                      user: null,
                      workflow: null,
                      agentId: null,
                      needsAttention: null,
                      failedOrStuck: null,
                      withSubAgents: null
                    })
                  }
                  className={
                    'ml-auto text-sm font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
                  }
                >
                  {t('admin.runs.filters.clear', 'Clear filters')}
                </button>
              )}
            </div>

            <DataTable
              columns={columns}
              data={items}
              getRowId={run => run.runId}
              defaultSort={{ column: 'createdAt', direction: 'desc' }}
              actions={actions}
              loading={loading && items.length === 0}
              error={error}
              onRetry={load}
              errorTitle={t('admin.runs.loadError', 'The runs could not be loaded')}
              pagination={{
                mode: 'server',
                total: items.length,
                page,
                pageSize,
                cursorPaging: {
                  hasPrevious,
                  hasNext: Boolean(nextCursor),
                  onPrevious: goPrevious,
                  onNext: () => goNext(nextCursor)
                },
                onPageSizeChange: size => setMany({ pageSize: String(size) }),
                pageSizeOptions: PAGE_SIZE_OPTIONS
              }}
              labels={{
                showing: () =>
                  t('admin.runs.paging.shown', '{{count}} runs on this page', {
                    count: items.length
                  }),
                rowsPerPage: t('admin.runs.paging.rowsPerPage', 'Rows per page'),
                previous: t('admin.runs.paging.previous', 'Previous page'),
                next: t('admin.runs.paging.next', 'Next page'),
                page: number => t('admin.runs.paging.page', 'Page {{page}}', { page: number })
              }}
              empty={{
                icon: 'inbox',
                title: anyFilter
                  ? t('admin.runs.emptyFiltered', 'No run on this page matches the filters.')
                  : t('admin.runs.empty', 'No runs right now.'),
                description: nextCursor
                  ? t(
                      'admin.runs.emptyMore',
                      'More runs follow: the server looks at a limited number of runs per page. Use Next page.'
                    )
                  : undefined
              }}
            />
          </div>
        )}

        <RunDetailDrawer
          run={selected}
          pause={pause}
          now={now}
          onClose={() => setSelectedId(null)}
          onStop={stopRunFromDrawer}
          focusAfterStopRef={drawerFocusRef}
        />
        <ConfirmDialog {...dialogProps} zIndexClassName="z-[60]" />
      </div>
    </div>
  );
}

export default AdminRunsPage;
