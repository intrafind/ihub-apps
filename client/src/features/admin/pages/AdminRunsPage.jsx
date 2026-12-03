// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import { useCursorPager } from '../../../shared/hooks/useCursorPager';
import { usePlatformConfig } from '../../../shared/contexts/platformConfigContextValue';
import RunStateBadge from '../../../shared/components/RunStateBadge';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import { DataTable, FilterSelect, SearchInput } from '../components/data-table';
import { useFilterParams } from '../hooks/useFilterState';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { CHECKBOX_CLASS, SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import UnattendedPauseCard from '../components/runs/UnattendedPauseCard';
import RunDetailDrawer from '../components/runs/RunDetailDrawer';
import {
  RUN_LIST_KINDS,
  RUN_LIST_STATES,
  elapsedMs,
  formatElapsed,
  isStoppable,
  principalLabel,
  runBadgeState,
  runFilterStateLabel,
  runKindLabel
} from '../components/runs/adminRunFormat';
import { formatDateTime, formatRelative } from '../../tasks/utils/taskFormat';

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = Math.max(...PAGE_SIZE_OPTIONS);

/** The filters the page keeps in the query string, as the API names them. */
const FILTER_PARAMS = ['kind', 'state', 'user', 'needsAttention'];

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
  if (kind) params.set('kind', kind);
  const state = get('state');
  if (RUN_LIST_STATES.includes(state)) params.set('state', state);
  const user = get('user').trim();
  if (user && !/\s/.test(user)) params.set('user', user);
  if (get('needsAttention') === 'true') params.set('needsAttention', 'true');
  return params;
}

/**
 * Admin → Runs (`/admin/runs`): every run on the run service (scheduled runs, and chat answers
 * that continue on the server), with an audited stop, and the pause of unattended runs before an
 * upgrade. Reads only `GET /api/admin/runs` and its actions (`_cancel`, `_pause-unattended`,
 * `_resume`); the details of a run open in a drawer. Workflow runs of the old engine are not on
 * the run service and keep their own page, linked here as legacy.
 *
 * An admin can stop any run, but never write into one: the page has no message field.
 */
function AdminRunsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const { platformConfig } = usePlatformConfig();
  const showLegacyLink = platformConfig?.admin?.pages?.workflows !== false;
  const headingRef = useRef(null);

  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [pause, setPause] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams(filterQuery);
      params.set('limit', String(pageSize));
      if (cursor) params.set('cursor', cursor);
      const response = await makeAdminApiCall(`/admin/runs?${params.toString()}`);
      setItems(response.data.items || []);
      setNextCursor(response.data.nextCursor || null);
      setPause(response.data.unattendedPause ?? null);
      setNow(Date.now());
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [filterQuery, pageSize, cursor]);

  useEffect(() => {
    load();
  }, [load]);

  const selected = selectedId ? items.find(item => item.runId === selectedId) || null : null;

  const stopRun = useCallback(
    run => {
      setNotice(null);
      requestConfirm({
        title: t('admin.runs.stop.confirmTitle', 'Stop this run of {{user}}?', {
          user: principalLabel(t, run.principal)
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
        focusAfterSuccess: headingRef,
        action: async () => {
          const response = await makeAdminApiCall(
            `/admin/runs/${encodeURIComponent(run.runId)}/_cancel`,
            { method: 'POST' }
          );
          const children = response.data?.children?.length || 0;
          setNotice(
            children > 0
              ? t(
                  'admin.runs.stop.doneWithChildren',
                  'The run and {{count}} runs it started were stopped.',
                  {
                    count: children
                  }
                )
              : t('admin.runs.stop.done', 'The run was stopped.')
          );
          await load();
        }
      });
    },
    [requestConfirm, t, language, load]
  );

  const onPauseChanged = useCallback(
    next => {
      setPause(next);
      setNotice(
        next?.paused
          ? t('admin.runs.pause.done', 'Unattended runs are paused.')
          : t('admin.runs.resume.done', 'Unattended runs are resumed.')
      );
      load();
    },
    [load, t]
  );

  const kindOptions = [
    { value: '', label: t('admin.runs.filters.allKinds', 'All kinds') },
    ...RUN_LIST_KINDS.map(kind => ({ value: kind, label: runKindLabel(t, kind) }))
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
      render: run => <span title={run.principal?.id}>{principalLabel(t, run.principal)}</span>
    },
    {
      key: 'target',
      header: t('admin.runs.columns.target', 'Chat or task'),
      maxWidth: 'sm',
      render: run =>
        run.taskId ? (
          <div className="min-w-0">
            <span className="block">{runKindLabel(t, 'scheduled')}</span>
            <span className="block truncate font-mono text-xs text-gray-600 dark:text-gray-400">
              {run.taskId}
            </span>
          </div>
        ) : run.chatId ? (
          <div className="min-w-0">
            <span className="block">
              {run.appId
                ? t('admin.runs.target.chatInApp', 'Chat in {{app}}', { app: run.appId })
                : t('admin.runs.target.chat', 'Chat')}
            </span>
            <span className="block truncate font-mono text-xs text-gray-600 dark:text-gray-400">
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
      hideBelow: 'lg',
      render: run => runKindLabel(t, run.kind)
    },
    {
      key: 'state',
      header: t('admin.runs.columns.state', 'State'),
      render: run => <RunStateBadge state={runBadgeState(run, pause)} />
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
      onClick: stopRun
    }
  ];

  return (
    <div className="bg-gray-50 dark:bg-gray-950 min-h-screen">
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
              className="text-2xl font-semibold text-gray-900 dark:text-gray-100 focus:outline-hidden"
            >
              {t('admin.runs.title', 'Runs')}
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {t(
                'admin.runs.intro',
                'Every run on the server that waits to start, runs, waits for an answer or has ended: the runs of scheduled tasks, and chat answers that continue on the server. Only what describes a run is shown, never what was written.'
              )}
            </p>
            {showLegacyLink && (
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                {t(
                  'admin.runs.legacyIntro',
                  'Workflow runs of the old engine are not listed here.'
                )}{' '}
                <Link
                  to="/admin/workflows/executions"
                  className="font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200"
                >
                  {t('admin.runs.legacyLink', 'Workflow executions (legacy)')}
                </Link>
              </p>
            )}
          </div>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            onClick={load}
            disabled={loading}
          >
            {t('admin.runs.refresh', 'Refresh')}
          </button>
        </div>

        <UnattendedPauseCard pause={pause} onChanged={onPauseChanged} />

        <div role="status">
          {notice && (
            <p className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/20 dark:text-green-200">
              {notice}
            </p>
          )}
        </div>

        <div
          role="group"
          aria-label={t('admin.runs.filters.label', 'Filter runs')}
          className="mb-4 flex flex-wrap items-center gap-4 rounded-lg border border-gray-200 bg-white p-4 shadow-xs dark:border-gray-700 dark:bg-gray-800"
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
          <SearchInput
            value={get('user')}
            onChange={value => setMany({ user: value })}
            placeholder={t('admin.runs.filters.userPlaceholder', 'User ID')}
            ariaLabel={t('admin.runs.filters.user', 'Only runs of the user with this ID')}
          />
          <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              className={CHECKBOX_CLASS}
              checked={get('needsAttention') === 'true'}
              onChange={event => setMany({ needsAttention: event.target.checked ? 'true' : null })}
            />
            {t('admin.runs.filters.needsAttention', 'Only runs that need attention')}
          </label>
          {anyFilter && (
            <button
              type="button"
              onClick={() => setMany({ kind: null, state: null, user: null, needsAttention: null })}
              className="ml-auto text-sm font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200"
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
              t('admin.runs.paging.shown', '{{count}} runs on this page', { count: items.length }),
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

        <RunDetailDrawer
          run={selected}
          pause={pause}
          now={now}
          onClose={() => setSelectedId(null)}
          onStop={stopRun}
        />
        <ConfirmDialog {...dialogProps} zIndexClassName="z-[60]" />
      </div>
    </div>
  );
}

export default AdminRunsPage;
