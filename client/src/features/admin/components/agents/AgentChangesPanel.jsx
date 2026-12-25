// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { exportAgentChanges, fetchAgentChanges } from '../../../../api';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import Badge from '../../../../shared/components/Badge';
import { useCursorPager } from '../../../../shared/hooks/useCursorPager';
import { DataTable, FilterSelect } from '../data-table';
import { useFilterParams } from '../../hooks/useFilterState';
import { SECONDARY_BUTTON_CLASS } from '../formStyles';
import { errorMessage, formatDateTime } from '../../../tasks/utils/taskFormat';

const PAGE_SIZES = [25, 50, 100, 200];

/** What came of a call, with the tone of its badge. */
const RESULT_TONES = {
  succeeded: 'success',
  failed: 'danger',
  held: 'warning',
  refused: 'neutral',
  unknown: 'warning'
};

const DEFAULTS = { pageSize: '50' };
const FILTERS = ['from', 'to', 'integration', 'result'];
const DATE_CLASS =
  'rounded-md border border-line-control bg-control px-3 py-2 text-sm text-fg focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/**
 * What one agent changed in connected systems: the filters, the entries and
 * the CSV export. The filters live in the address, so a view can be shared.
 *
 * @param {Object} props
 * @param {string} props.agentId
 * @param {(agent: {id: string, name: string|null, deleted: boolean}) => void} [props.onAgent]
 *   Told which agent the record belongs to, a deleted one included.
 */
export default function AgentChangesPanel({ agentId, onAgent }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const language = i18n.language;
  const { get, setMany } = useFilterParams(DEFAULTS);
  const [data, setData] = useState({ items: [], nextCursor: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState(null);
  // The systems the filter offers: those of the entries seen so far.
  const [systems, setSystems] = useState({});
  const seqRef = useRef(0);

  const result = Object.hasOwn(RESULT_TONES, get('result')) ? get('result') : '';
  const integration = get('integration');
  const from = get('from');
  const to = get('to');
  const pageSize = PAGE_SIZES.find(size => String(size) === get('pageSize')) || 50;
  const anyFilter = FILTERS.some(name => get(name) !== '');
  const { cursor, page, hasPrevious, goNext, goPrevious } = useCursorPager(
    [agentId, from, to, integration, result, pageSize].join('|')
  );

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const answer = await fetchAgentChanges(agentId, {
        ...filterParams({ from, to, integration, result }),
        limit: pageSize,
        ...(cursor ? { cursor } : {})
      });
      if (seq !== seqRef.current) return;
      const items = answer?.items || [];
      setData({ items, nextCursor: answer?.nextCursor || null });
      setSystems(known => {
        const next = { ...known };
        for (const entry of items) {
          if (entry.integration) next[entry.integration.id] = entry.integration.name;
        }
        return next;
      });
      if (answer?.agent) onAgent?.(answer.agent);
    } catch (err) {
      if (seq === seqRef.current) setError(errorMessage(err, t('admin.agentChanges.loadError')));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [agentId, from, to, integration, result, pageSize, cursor, onAgent, t]);

  useEffect(() => {
    void load();
    // A call still running when the page goes away is not shown.
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  function say(text) {
    setExportNote(text);
    announce(text);
  }

  async function exportCsv() {
    setExporting(true);
    setExportNote(null);
    try {
      const { blob, truncated } = await exportAgentChanges(
        agentId,
        filterParams({ from, to, integration, result })
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `agent-changes-${agentId}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (truncated) say(t('admin.agentChanges.exportTruncated'));
    } catch {
      say(t('admin.agentChanges.exportFailed'));
    } finally {
      setExporting(false);
    }
  }

  const columns = [
    {
      key: 'ts',
      header: t('admin.agentChanges.columns.when'),
      render: entry => (
        <time dateTime={entry.ts} className="whitespace-nowrap">
          {formatDateTime(entry.ts, language)}
        </time>
      )
    },
    {
      key: 'action',
      header: t('admin.agentChanges.columns.action'),
      render: entry => (
        <div className="min-w-0">
          <span className="block text-fg">{entry.tool.name}</span>
          <span className="block text-xs text-fg-secondary">
            {[
              entry.integration?.name || t('admin.agentChanges.ihub'),
              ['destructive', 'unknown'].includes(entry.sideEffect)
                ? t(`admin.agentChanges.effect.${entry.sideEffect}`)
                : null
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      )
    },
    {
      key: 'result',
      header: t('admin.agentChanges.columns.result'),
      render: entry => (
        <Badge tone={RESULT_TONES[entry.result] || 'neutral'}>
          {t(`admin.agentChanges.results.${entry.result}`)}
        </Badge>
      )
    },
    {
      key: 'allowedBy',
      header: t('admin.agentChanges.columns.allowedBy'),
      hideBelow: 'md',
      render: entry =>
        t(
          `admin.agentChanges.allowed.${entry.allowedBy || (entry.result === 'held' ? 'notYet' : 'none')}`
        )
    },
    {
      key: 'actsAs',
      header: t('admin.agentChanges.columns.for'),
      hideBelow: 'md',
      render: entry =>
        entry.actsAs.kind === 'agent'
          ? t('admin.agentChanges.agentItself')
          : entry.actsAs.name || t('admin.agentChanges.deletedPerson')
    },
    {
      key: 'run',
      header: t('admin.agentChanges.columns.run'),
      hideBelow: 'lg',
      maxWidth: 'sm',
      render: entry => (
        <div className="min-w-0">
          <span className="block">{t(`admin.agentChanges.origins.${entry.origin}`, '')}</span>
          <span
            className="block truncate font-mono text-xs text-fg-secondary"
            title={entry.runId || undefined}
          >
            {entry.runId}
          </span>
        </div>
      )
    }
  ];

  const systemNames =
    integration && !systems[integration] ? { ...systems, [integration]: integration } : systems;

  return (
    <div data-testid="agent-changes">
      <div
        role="group"
        aria-label={t('admin.agentChanges.filters.label')}
        className="mb-4 flex flex-wrap items-end gap-4 rounded-lg border border-line bg-surface p-4"
      >
        {[
          ['from', from],
          ['to', to]
        ].map(([name, value]) => (
          <label key={name} className="flex items-center gap-2 text-sm text-fg-secondary">
            {t(`admin.agentChanges.filters.${name}`)}
            <input
              type="date"
              className={DATE_CLASS}
              value={value}
              onChange={event => setMany({ [name]: event.target.value })}
            />
          </label>
        ))}
        <FilterSelect
          label={t('admin.agentChanges.filters.integration')}
          value={integration}
          onChange={value => setMany({ integration: value })}
          options={[
            { value: '', label: t('admin.agentChanges.filters.allIntegrations') },
            ...Object.entries(systemNames)
              .map(([value, label]) => ({ value, label }))
              .sort((a, b) => a.label.localeCompare(b.label, language))
          ]}
        />
        <FilterSelect
          label={t('admin.agentChanges.filters.result')}
          value={result}
          onChange={value => setMany({ result: value })}
          options={[
            { value: '', label: t('admin.agentChanges.filters.allResults') },
            ...Object.keys(RESULT_TONES).map(value => ({
              value,
              label: t(`admin.agentChanges.results.${value}`)
            }))
          ]}
        />
        {anyFilter && (
          <button
            type="button"
            onClick={() => setMany(Object.fromEntries(FILTERS.map(name => [name, null])))}
            className="py-2 text-sm font-medium text-link underline hover:text-link-hover"
          >
            {t('admin.agentChanges.filters.clear')}
          </button>
        )}
        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={exporting || (data.items.length === 0 && page === 1)}
          className={`${SECONDARY_BUTTON_CLASS} sm:ml-auto`}
        >
          {exporting ? t('admin.agentChanges.exporting') : t('admin.agentChanges.export')}
        </button>
        {exportNote && <p className="w-full text-sm text-fg">{exportNote}</p>}
      </div>

      <DataTable
        columns={columns}
        data={data.items}
        getRowId={entry => entry.id}
        loading={loading && data.items.length === 0}
        error={error}
        onRetry={load}
        errorTitle={t('admin.agentChanges.loadError')}
        pagination={{
          mode: 'server',
          total: data.items.length,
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
          showing: () => t('admin.agentChanges.shown', { count: data.items.length }),
          rowsPerPage: t('admin.runs.paging.rowsPerPage', 'Rows per page'),
          previous: t('admin.runs.paging.previous', 'Previous page'),
          next: t('admin.runs.paging.next', 'Next page'),
          page: number => t('admin.runs.paging.page', 'Page {{page}}', { page: number })
        }}
        empty={{
          icon: 'inbox',
          title: anyFilter ? t('admin.agentChanges.emptyFiltered') : t('admin.agentChanges.empty'),
          description: anyFilter ? undefined : t('admin.agentChanges.emptyText')
        }}
      />
    </div>
  );
}

/** The filters that are set, as the API names them: the days as times, in the reader's zone. */
function filterParams({ from, to, ...filters }) {
  return Object.fromEntries(
    Object.entries({
      ...filters,
      from: timeOfDay(from, '00:00:00.000'),
      to: timeOfDay(to, '23:59:59.999')
    }).filter(([, value]) => value)
  );
}

/** A time of a local day (`YYYY-MM-DD`) as an ISO time; empty for no or a wrong day. */
function timeOfDay(day, time) {
  const at = day ? new Date(`${day}T${time}`) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : '';
}
