// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchAgentActivity } from '../../../../api';
import { adminAgentPath } from '../../../agents/utils/agentRoutes';
import { DataTable } from '../data-table';
import { failureCategoryLabel } from '../runs/adminRunFormat';
import ChartSlot from '../usage/ChartSlot';
import { Kpi } from '../usage/KpiCards';
import RangeControl from '../usage/RangeControl';
import { EmptyState, ErrorNote, Panel } from '../usage/UsageUi';
import useUsageQuery from '../usage/useUsageQuery';
import useUsageReportState from '../usage/useUsageReportState';
import { formatCompact, formatNumber, formatPercent } from '../usage/usageFormat';
import { changeText, limitText, reportedDone, setAside } from './agentActivityFormat';

const DEFAULTS = { range: '30d' };

/** The colours of the bars and of their swatches in the legend. */
const SERIES = {
  done: {
    className: 'fill-indigo-500', // palette-ok: chart series, as in the usage charts
    swatch: 'bg-indigo-500' // palette-ok: chart series, as in the usage charts
  },
  person: {
    className: 'fill-amber-500', // palette-ok: chart series, as in the usage charts
    swatch: 'bg-amber-500' // palette-ok: chart series, as in the usage charts
  },
  aside: {
    className: 'fill-gray-400', // palette-ok: chart series, neutral
    swatch: 'bg-gray-400' // palette-ok: chart series, neutral
  },
  failed: {
    className: 'fill-red-600', // palette-ok: chart series, as in the usage charts
    swatch: 'bg-red-600' // palette-ok: chart series, as in the usage charts
  }
};

/** Rows with a bar: what, how much of it, and its share of the longest. */
function Bars({ rows, empty }) {
  if (rows.length === 0) return <p className="text-sm text-fg-secondary">{empty}</p>;
  const max = Math.max(1, ...rows.map(row => row.value));
  return (
    <ul className="space-y-3">
      {rows.map(row => (
        <li key={row.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 text-fg">{row.label}</span>
            <span className="shrink-0 tabular-nums text-fg-secondary">{row.text}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-admin-hover-strong dark:bg-admin-hover-strong-dark">
            <div
              className={`h-full rounded-full ${SERIES.done.swatch}`}
              style={{ width: `${(row.value / max) * 100}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Admin → Agents → Activity: runs by how they ended, why runs failed, and the
 * tokens by model and by agent. Private agents are one row without a name.
 */
export default function AgentsActivityPanel() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const state = useUsageReportState(DEFAULTS);
  const live = state.range === 'today' || state.range === '24h';
  const load = useCallback(params => fetchAgentActivity({ ...params, lang }), [lang]);
  const { data, error, loading } = useUsageQuery(load, state.rangeParams, {
    autoRefresh: live && state.auto
  });

  const stacks = [
    {
      key: 'done',
      label: t('admin.agents.activity.ends.done'),
      value: point => reportedDone(point.ends),
      ...SERIES.done
    },
    {
      key: 'person',
      label: t('admin.agents.activity.ends.person'),
      value: point => point.ends.person,
      ...SERIES.person
    },
    {
      key: 'aside',
      label: t('admin.agents.activity.ends.aside'),
      value: point => setAside(point.ends),
      ...SERIES.aside
    },
    {
      key: 'failed',
      label: t('admin.agents.activity.ends.failed'),
      value: point => point.ends.failed,
      ...SERIES.failed
    }
  ];

  const columns = [
    {
      key: 'agent',
      header: t('admin.agents.overview.columns.agent'),
      render: ({ agent }) =>
        agent.id ? (
          <Link
            to={adminAgentPath(agent.id)}
            className="font-medium text-link underline hover:text-link-hover"
          >
            {agent.name}
          </Link>
        ) : (
          <span className="text-fg-secondary">{t('admin.agents.activity.unnamed')}</span>
        )
    },
    {
      key: 'models',
      header: t('admin.agents.overview.columns.model'),
      hideBelow: 'md',
      render: row => row.models.map(model => model.name).join(', ') || '–'
    },
    {
      key: 'tokens',
      header: t('admin.agents.activity.columns.tokens'),
      render: row => (
        <span className="tabular-nums" title={formatNumber(row.tokens, lang)}>
          {formatCompact(row.tokens, lang)}
        </span>
      )
    },
    {
      key: 'perRun',
      header: t('admin.agents.activity.columns.perRun'),
      hideBelow: 'sm',
      render: row => (
        <span className="tabular-nums">
          {row.tokensPerRun === null ? '–' : formatCompact(row.tokensPerRun, lang)}
        </span>
      )
    },
    {
      key: 'change',
      header: t('admin.agents.activity.columns.change'),
      render: row => (
        <span className="tabular-nums">
          {changeText(t, row.tokens, row.previousTokens, lang) || '–'}
        </span>
      )
    },
    {
      key: 'limit',
      header: t('admin.agents.activity.columns.limit'),
      hideBelow: 'lg',
      render: row => limitText(t, row.limit, lang) || '–'
    }
  ];

  const runs = data?.runs;
  const empty = data && runs.total === 0 && data.tokens.total === 0;

  return (
    <div className="mt-6 space-y-6" data-testid="agents-activity">
      <RangeControl state={state} />
      <ErrorNote error={error} />
      {data && !data.tracking && (
        <p className="rounded-lg border border-line bg-surface p-4 text-sm text-fg">
          {t('admin.agents.activity.trackingOff')}
        </p>
      )}
      {!data && !error && <p className="text-sm text-fg-muted">{t('admin.agents.loading')}</p>}
      {empty && (
        <Panel loading={loading}>
          <EmptyState title={t('admin.agents.activity.empty.title')}>
            {t('admin.agents.activity.empty.text')}
          </EmptyState>
        </Panel>
      )}
      {data && !empty && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Kpi
              testId="activity-runs"
              label={t('admin.agents.activity.runs')}
              value={formatNumber(runs.total, lang)}
              current={runs.total}
              previous={runs.previous}
              neutral
            />
            {[
              ['done', reportedDone(runs.ends), 'doneHint'],
              ['person', runs.ends.person, 'share'],
              ['failed', runs.ends.failed, 'share']
            ].map(([end, count, hint]) => (
              <Kpi
                key={end}
                testId={`activity-${end}`}
                label={t(`admin.agents.activity.tiles.${end}`)}
                value={formatNumber(count, lang)}
                hint={t(`admin.agents.activity.${hint}`, {
                  percent: formatPercent(runs.total ? count / runs.total : null, lang, 0)
                })}
                compare={false}
              />
            ))}
            <Kpi
              testId="activity-tokens"
              label={t('admin.agents.activity.columns.tokens')}
              value={formatCompact(data.tokens.total, lang)}
              title={formatNumber(data.tokens.total, lang)}
              current={data.tokens.total}
              previous={data.tokens.previous}
              neutral
            />
          </div>

          <Panel
            title={t(
              data.granularity === 'hour'
                ? 'admin.agents.activity.perHour'
                : 'admin.agents.activity.perDay'
            )}
            subtitle={t('admin.agents.activity.reportedNote')}
            loading={loading}
            testId="activity-over-time"
          >
            <ChartSlot
              title={t(
                data.granularity === 'hour'
                  ? 'admin.agents.activity.perHour'
                  : 'admin.agents.activity.perDay'
              )}
              points={data.series}
              granularity={data.granularity}
              stacks={stacks}
            />
            <p className="mt-4 border-t border-line pt-3 text-sm text-fg" data-testid="signals">
              <span className="font-medium">{t('admin.agents.activity.signals.label')}</span>{' '}
              {[
                t('admin.agents.activity.signals.rejected', {
                  count: data.signals.rejectedApprovals
                }),
                t('admin.agents.activity.signals.stopped', { count: data.signals.stoppedRuns }),
                t('admin.agents.activity.signals.bad', {
                  count: data.signals.badRatings,
                  total: formatNumber(data.signals.ratings, lang)
                })
              ].join(' · ')}
            </p>
          </Panel>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Panel
              title={t('admin.agents.activity.causes')}
              loading={loading}
              testId="activity-causes"
            >
              <Bars
                empty={t('admin.agents.activity.noFailures')}
                rows={data.causes.map(({ category, count }) => ({
                  key: category,
                  label: failureCategoryLabel(t, category),
                  value: count,
                  text: t('admin.agents.activity.runCount', { count })
                }))}
              />
            </Panel>
            <Panel
              title={t('admin.agents.activity.byModel')}
              loading={loading}
              testId="activity-models"
            >
              <Bars
                empty={t('admin.usage.reports.empty.models')}
                rows={data.models.map(model => ({
                  key: model.id,
                  label: model.name,
                  value: model.tokens,
                  text: formatCompact(model.tokens, lang)
                }))}
              />
            </Panel>
          </div>

          <section data-testid="activity-agents">
            <h2 className="text-lg font-semibold text-fg">{t('admin.agents.activity.byAgent')}</h2>
            <p className="mb-3 mt-1 text-sm text-fg-secondary">
              {t('admin.agents.activity.byAgentNote')}{' '}
              <Link
                to={`/admin/usage?${new URLSearchParams({ tab: 'breakdown', dim: 'agent', ...state.rangeParams })}`}
                className="font-medium text-link underline hover:text-link-hover"
              >
                {t('admin.agents.activity.reports')}
              </Link>
            </p>
            <DataTable
              columns={columns}
              data={data.agents}
              getRowId={row => row.agent.id || row.agent.kind}
              pagination={false}
            />
          </section>
        </>
      )}
    </div>
  );
}
