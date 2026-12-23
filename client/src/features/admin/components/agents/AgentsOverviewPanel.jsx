// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchAllAgents } from '../../../../api';
import Badge from '../../../../shared/components/Badge';
import { useCursorPager } from '../../../../shared/hooks/useCursorPager';
import { useFilterParams } from '../../hooks/useFilterState';
import { DataTable, FilterSelect, SearchInput } from '../data-table';
import { errorMessage } from '../../../tasks/utils/taskFormat';
import { adminAgentPath } from '../../../agents/utils/agentRoutes';
import AgentAttentionPanel from './AgentAttentionPanel';
import ModelOutagesPanel from './ModelOutagesPanel';
import { daysUntil, isOwnerless, kindLabel, ownerLabel, reachSummary } from './agentOverviewFormat';

const PAGE_SIZES = [25, 50, 100];
const DEFAULTS = { pageSize: '50' };
const KINDS = ['provided', 'shared', 'private'];
const FILTERS = ['noOwner', 'canChange', 'withoutAsking', 'outside', 'paused'];
/** The figures above the list; each narrows it to what it counts. */
const CARDS = ['noOwner', 'canChange', 'withoutAsking', 'paused'];

/**
 * Admin → Agents → Overview: every agent of the installation, with who is
 * responsible for it, what it can reach and its state. The server orders them:
 * agents without an owner first, then those that can change something.
 */
export default function AgentsOverviewPanel() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const { get, setMany } = useFilterParams(DEFAULTS);
  const [data, setData] = useState({ items: [], nextCursor: null, counts: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const seqRef = useRef(0);

  const q = get('q');
  const kind = KINDS.includes(get('kind')) ? get('kind') : '';
  const filter = FILTERS.includes(get('filter')) ? get('filter') : '';
  const pageSize = PAGE_SIZES.find(size => String(size) === get('pageSize')) || 50;
  const anyFilter = Boolean(q || kind || filter);
  const { cursor, page, hasPrevious, goNext, goPrevious } = useCursorPager(
    [q, kind, filter, pageSize].join('|')
  );

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const answer = await fetchAllAgents({
        lang: language,
        limit: pageSize,
        ...(kind ? { scope: kind } : {}),
        ...(filter ? { filter } : {}),
        ...(q.trim() ? { q: q.trim() } : {}),
        ...(cursor ? { cursor } : {})
      });
      if (seq !== seqRef.current) return;
      setData({
        items: answer?.items || [],
        nextCursor: answer?.nextCursor || null,
        counts: answer?.counts || null
      });
    } catch (err) {
      if (seq === seqRef.current) setError(errorMessage(err, t('admin.agents.loadError')));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [language, pageSize, kind, filter, q, cursor, t]);

  useEffect(() => {
    void load();
    // An answer that comes back after the page went away is not shown.
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  const { counts } = data;
  const columns = [
    {
      key: 'name',
      header: t('admin.agents.overview.columns.agent'),
      render: agent => (
        <div className="min-w-0">
          <Link
            to={adminAgentPath(agent.id)}
            className="font-medium text-link underline hover:text-link-hover"
          >
            {agent.name}
          </Link>
          <span className="block text-xs text-fg-secondary">{kindLabel(t, agent)}</span>
        </div>
      )
    },
    {
      key: 'owner',
      header: t('admin.agents.overview.columns.owner'),
      render: agent => ownerLabel(t, agent) || '–'
    },
    {
      key: 'state',
      header: t('admin.agents.overview.columns.state'),
      render: agent => (
        <span className="flex flex-wrap gap-1">
          {isOwnerless(agent) && (
            <Badge tone="danger">{t(`admin.agents.overview.owner.${agent.owner.state}`)}</Badge>
          )}
          {agent.paused && <Badge tone="warning">{t('admin.agents.paused')}</Badge>}
          {agent.paused?.deletesAt && (
            <span className="w-full text-xs text-fg-secondary">
              {t('admin.agents.overview.deletedIn', { count: daysUntil(agent.paused.deletesAt) })}
            </span>
          )}
          {!agent.paused && !isOwnerless(agent) && (
            <Badge tone="success">{t('admin.agents.overview.active')}</Badge>
          )}
        </span>
      )
    },
    {
      key: 'reach',
      header: t('admin.agents.overview.columns.reach'),
      hideBelow: 'md',
      render: agent => (
        <div className="min-w-0">
          <span className="block">
            {agent.reach.systems.map(system => system.name).join(', ') ||
              t('admin.agents.overview.noSystems')}
          </span>
          <span className="block text-xs text-fg-secondary">{reachSummary(t, agent)}</span>
          {agent.reach.withoutAsking && (
            <span className="block text-xs text-fg-secondary">
              {t('admin.agents.overview.withoutAsking')}
            </span>
          )}
        </div>
      )
    },
    {
      key: 'model',
      header: t('admin.agents.overview.columns.model'),
      hideBelow: 'lg',
      render: agent => agent.model?.name || t('admin.agents.overview.defaultModel')
    }
  ];

  return (
    <div data-testid="agents-overview">
      <AgentAttentionPanel />
      <ModelOutagesPanel />
      <h2 className="mb-3 text-lg font-semibold text-fg">
        {t('admin.agents.attention.allAgents')}
      </h2>
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {CARDS.map(id => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => setMany({ filter: filter === id ? null : id })}
            data-testid={`agents-card-${id}`}
            className={`rounded-lg border bg-surface p-4 text-left hover:border-line-control focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
              filter === id ? 'border-primary' : 'border-line'
            }`}
          >
            <span className="block text-2xl font-semibold tabular-nums text-fg">
              {counts ? counts[id].toLocaleString(language) : '–'}
            </span>
            <span className="block text-sm font-medium text-fg">
              {t(`admin.agents.overview.cards.${id}`)}
            </span>
            <span className="block text-xs text-fg-secondary">
              {id === 'withoutAsking'
                ? counts &&
                  t('admin.agents.overview.cards.withoutAskingHint', {
                    count: counts.withoutAskingOutside
                  })
                : t(`admin.agents.overview.cards.${id}Hint`)}
            </span>
          </button>
        ))}
      </div>

      <div
        role="group"
        aria-label={t('admin.agents.overview.filters.label')}
        className="mb-4 flex flex-wrap items-end gap-4 rounded-lg border border-line bg-surface p-4"
      >
        <SearchInput
          ariaLabel={t('admin.agents.overview.filters.search')}
          value={q}
          onChange={value => setMany({ q: value })}
          placeholder={t('admin.agents.overview.filters.search')}
        />
        <FilterSelect
          label={t('admin.agents.overview.filters.kind')}
          value={kind}
          onChange={value => setMany({ kind: value })}
          options={[
            { value: '', label: t('admin.agents.overview.filters.allKinds') },
            ...KINDS.map(value => ({ value, label: t(`admin.agents.overview.kinds.${value}`) }))
          ]}
        />
        <FilterSelect
          label={t('admin.agents.overview.filters.show')}
          value={filter}
          onChange={value => setMany({ filter: value })}
          options={[
            { value: '', label: t('admin.agents.overview.filters.all') },
            ...FILTERS.map(value => ({
              value,
              label: t(`admin.agents.overview.filters.${value}`)
            }))
          ]}
        />
        {anyFilter && (
          <button
            type="button"
            onClick={() => setMany({ q: null, kind: null, filter: null })}
            className="py-2 text-sm font-medium text-link underline hover:text-link-hover"
          >
            {t('admin.agentChanges.filters.clear')}
          </button>
        )}
      </div>

      <DataTable
        columns={columns}
        data={data.items}
        getRowId={agent => agent.id}
        loading={loading && data.items.length === 0}
        error={error}
        onRetry={load}
        errorTitle={t('admin.agents.loadError')}
        pagination={{
          mode: 'server',
          total: counts?.matching ?? data.items.length,
          page,
          pageSize,
          onPageSizeChange: size => setMany({ pageSize: String(size) }),
          pageSizeOptions: PAGE_SIZES,
          cursorPaging: {
            hasPrevious,
            hasNext: Boolean(data.nextCursor),
            onPrevious: goPrevious,
            onNext: () => goNext(data.nextCursor)
          }
        }}
        labels={{
          showing: () =>
            t('admin.agents.overview.shown', {
              count: counts?.matching ?? data.items.length,
              shown: data.items.length
            }),
          rowsPerPage: t('admin.runs.paging.rowsPerPage', 'Rows per page'),
          previous: t('admin.runs.paging.previous', 'Previous page'),
          next: t('admin.runs.paging.next', 'Next page'),
          page: number => t('admin.runs.paging.page', 'Page {{page}}', { page: number })
        }}
        empty={{
          icon: 'user',
          title: t(
            anyFilter ? 'admin.agents.overview.emptyFiltered' : 'admin.agents.overview.empty'
          )
        }}
      />
      <p className="mt-3 text-sm text-fg-secondary">{t('admin.agents.overview.privacy')}</p>
    </div>
  );
}
