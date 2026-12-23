// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchGuardrailEvents, fetchGuardrailSummary } from '../../../../api/usageReportsAdminApi';
import { fetchGuardrails } from '../../../../api/guardrailsAdminApi';
import ChartSlot from './ChartSlot';
import { Kpi } from './KpiCards';
import useUsageQuery, { AUTO_REFRESH_MS } from './useUsageQuery';
import { CARD, EmptyState, ErrorNote, Panel, SmallButton } from './UsageUi';
import { downloadText, formatDateTime, formatNumber, formatRelative, toCsv } from './usageFormat';
import { ActionBadge, guardrailName } from '../guardrails/guardrailUi';
import { rangeAround } from './useUsageReportState';

const PAGE_SIZE = 50;
const ACTIONS = ['block', 'warn', 'mask', 'observe', 'pass'];
const TH = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-fg-muted';
const TD = 'px-3 py-2 text-sm tabular-nums text-fg whitespace-nowrap';
const SELECT =
  'mt-1 block w-full rounded-md border border-line-control bg-surface px-2 py-1 text-sm text-fg';

/** "1 IBAN, 2 e-mail addresses" — what an event found, by kind, never the text. */
function kindsText(kinds, t) {
  return Object.entries(kinds || {})
    .map(([kind, count]) => `${count} × ${t(`guardrails.kinds.${kind}`, kind)}`)
    .join(', ');
}

/** What an event did: the action, or what happened instead. */
function EventOutcome({ event }) {
  const { t } = useTranslation();
  if (event.type === 'hit') return <ActionBadge action={event.action} />;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <ActionBadge action={event.action} />
      <span className="text-xs text-fg-muted">
        {t(`admin.usage.safety.type.${event.type}`, event.type)}
      </span>
    </span>
  );
}

function Table({ headers, rows, empty, testId }) {
  if (!rows.length) return <EmptyState icon="shield-check" title={empty} />;
  return (
    <div className="-mx-4 overflow-x-auto" data-testid={testId}>
      <table className="min-w-full divide-y divide-line">
        <thead>
          <tr>
            {headers.map(header => (
              <th key={header} className={TH}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {rows.map(row => (
            <tr key={row.key}>
              {row.cells.map((cell, index) => (
                <td
                  key={headers[index]}
                  className={index === 0 ? `${TD} font-medium text-fg-strong` : TD}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The events of the range, newest first, filtered by guardrail, action and request. */
function EventList({ state, nameOf, guardrailIds, autoRefresh }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const seqRef = useRef(0);
  // The query the shown rows belong to: a new query hides them at once.
  const shownKeyRef = useRef(null);
  const filters = state.safety;
  const key = JSON.stringify({ ...state.rangeParams, ...filters });

  const load = useCallback(
    async next => {
      const mine = ++seqRef.current;
      setLoading(true);
      // A first page starts the query over: no "Load more" with the cursor of
      // the previous query while it loads.
      if (!next) setCursor(null);
      // Rows of another range or filter are not shown while the new ones load.
      if (!next && shownKeyRef.current !== key) {
        // Also stops a live refresh of the old query that is still running.
        shownKeyRef.current = null;
        setItems([]);
        setLoaded(false);
      }
      try {
        const page = await fetchGuardrailEvents({
          ...JSON.parse(key),
          limit: PAGE_SIZE,
          ...(next ? { cursor: next } : {})
        });
        if (mine !== seqRef.current) return;
        setItems(prev => (next ? [...prev, ...page.items] : page.items));
        shownKeyRef.current = key;
        setCursor(page.nextCursor);
        setError(null);
        setLoaded(true);
      } catch (err) {
        if (mine !== seqRef.current) return;
        setError(err);
        // The rows of another query must not stay under the new filters.
        if (!next) {
          setItems([]);
          setLoaded(false);
          shownKeyRef.current = null;
        }
      } finally {
        if (mine === seqRef.current) setLoading(false);
      }
    },
    [key]
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  // A live refresh adds the events that came in on top and keeps what is
  // shown, the pages loaded with "Load more" and its cursor. It runs on its
  // own timer, so a failed summary does not stop it.
  const refresh = useCallback(async () => {
    if (shownKeyRef.current !== key) return;
    try {
      const page = await fetchGuardrailEvents({ ...JSON.parse(key), limit: PAGE_SIZE });
      if (shownKeyRef.current !== key) return;
      setItems(prev => {
        const shown = new Set(prev.map(event => event.id));
        const added = page.items.filter(event => !shown.has(event.id));
        return added.length ? [...added, ...prev] : prev;
      });
    } catch {
      // The next tick tries again; the rows shown stay.
    }
  }, [key]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void refresh();
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [autoRefresh, refresh]);

  const anyFilter = Object.values(filters).some(Boolean);

  return (
    <Panel
      testId="safety-events"
      title={t('admin.usage.safety.events.title', 'Events')}
      subtitle={t(
        'admin.usage.safety.events.subtitle',
        'Each time a guardrail found something, failed, or was overruled. Matched text is never stored.'
      )}
      loading={loading}
      actions={
        anyFilter && (
          <SmallButton
            onClick={() => state.update({ f_guardrail: null, f_action: null, f_request: null })}
          >
            {t('admin.usage.reports.calls.clearFilters', 'Clear filters')}
          </SmallButton>
        )
      }
    >
      <ErrorNote error={error} />
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="text-xs text-fg-muted">
          {t('admin.usage.safety.col.guardrail', 'Guardrail')}
          <select
            className={SELECT}
            value={filters.guardrail}
            onChange={event => state.update({ f_guardrail: event.target.value || null })}
          >
            <option value="">{t('admin.usage.reports.calls.any', 'Any')}</option>
            {guardrailIds.map(id => (
              <option key={id} value={id}>
                {nameOf(id)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-fg-muted">
          {t('admin.usage.safety.col.action', 'Action')}
          <select
            className={SELECT}
            value={filters.action}
            onChange={event => state.update({ f_action: event.target.value || null })}
          >
            <option value="">{t('admin.usage.reports.calls.any', 'Any')}</option>
            {ACTIONS.map(action => (
              <option key={action} value={action}>
                {t(`admin.guardrails.action.${action}`, action)}
              </option>
            ))}
          </select>
        </label>
        {filters.requestId && (
          <div className="text-xs text-fg-muted">
            {t('admin.usage.reports.calls.requestId', 'Request id')}
            <p className="mt-2 truncate font-mono text-sm text-fg" title={filters.requestId}>
              {filters.requestId}
            </p>
          </div>
        )}
      </div>
      {items.length === 0 ? (
        loaded ? (
          <EmptyState
            icon="shield-check"
            title={t('admin.usage.safety.events.empty', 'No events match')}
          >
            {anyFilter
              ? t('admin.usage.reports.calls.emptyFiltered', 'Try fewer filters or a longer range.')
              : t(
                  'admin.usage.safety.events.emptyHint',
                  'Events appear here when a guardrail finds something in a message or an answer.'
                )}
          </EmptyState>
        ) : (
          <div className="h-32" />
        )
      ) : (
        <>
          <div className="-mx-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead>
                <tr>
                  <th className={TH}>{t('admin.usage.reports.calls.time', 'Time')}</th>
                  <th className={TH}>{t('admin.usage.safety.col.guardrail', 'Guardrail')}</th>
                  <th className={TH}>{t('admin.usage.safety.col.found', 'Found')}</th>
                  <th className={TH}>{t('admin.usage.safety.col.stage', 'Where')}</th>
                  <th className={TH}>{t('admin.usage.safety.col.action', 'Action')}</th>
                  <th className={TH}>{t('admin.usage.reports.dim.user', 'User')}</th>
                  <th className={TH}>{t('admin.usage.reports.dim.app', 'App')}</th>
                  <th className={TH}>{t('admin.usage.safety.col.request', 'Request')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {items.map(event => (
                  <tr key={event.id}>
                    <td className={TD} title={formatDateTime(event.ts, lang)}>
                      {formatRelative(event.ts, lang)}
                    </td>
                    <td className={`${TD} max-w-[12rem] truncate`}>{nameOf(event.guardrailId)}</td>
                    <td className={`${TD} max-w-[16rem] truncate`}>
                      {kindsText(event.kinds, t) || '—'}
                    </td>
                    <td className={TD}>
                      {t(`admin.guardrails.stage.${event.stage}`, event.stage)}
                      {event.source === 'browser' && (
                        <span className="ml-1 text-xs text-fg-muted">
                          {t('admin.usage.safety.inBrowser', '(browser)')}
                        </span>
                      )}
                      {event.tool && (
                        <span
                          className="block max-w-[14rem] truncate font-mono text-xs text-fg-muted"
                          title={event.tool}
                          data-testid="safety-event-tool"
                        >
                          {event.tool}
                        </span>
                      )}
                    </td>
                    <td className={TD}>
                      <EventOutcome event={event} />
                    </td>
                    <td className={`${TD} max-w-[10rem] truncate`} title={event.userId || ''}>
                      {event.userId || '—'}
                    </td>
                    <td className={`${TD} max-w-[10rem] truncate`}>{event.app || '—'}</td>
                    <td className={TD}>
                      {event.requestId ? (
                        <button
                          type="button"
                          className="text-link hover:underline"
                          onClick={() =>
                            state.update({
                              tab: 'requests',
                              f_request: event.requestId,
                              f_guardrail: null,
                              f_action: null,
                              // Other Requests filters could hide the call.
                              f_user: null,
                              f_app: null,
                              f_model: null,
                              f_surface: null,
                              f_outcome: null,
                              f_origin: null,
                              // The call can be recorded on the day after the input check.
                              ...(rangeAround(event.ts) || {})
                            })
                          }
                        >
                          {t('admin.usage.safety.openRequest', 'Open request')}
                        </button>
                      ) : (
                        <span className="text-xs text-fg-muted">
                          {event.stage === 'input' && event.action === 'block'
                            ? t('admin.usage.safety.refusedBefore', 'Refused before the model call')
                            : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cursor && (
            <div className="mt-4 flex justify-center">
              <SmallButton onClick={() => load(cursor)} disabled={loading}>
                {t('admin.usage.reports.calls.loadMore', 'Load more')}
              </SmallButton>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

/**
 * Usage Reports → Safety: what the content guardrails did in the range. KPIs
 * against the previous period, events over time by action, the guardrails
 * that fired and where, and the events themselves. Counts and kinds only:
 * no event holds the text that matched.
 */
export default function SafetyPanel({ state }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const live = state.range === 'today' || state.range === '24h';
  const { data, error, loading } = useUsageQuery(fetchGuardrailSummary, state.rangeParams, {
    autoRefresh: live && state.auto
  });
  const [guardrails, setGuardrails] = useState([]);

  useEffect(() => {
    fetchGuardrails()
      .then(({ items }) => setGuardrails(items))
      .catch(() => setGuardrails([]));
  }, []);

  const names = useMemo(
    () => new Map(guardrails.map(guardrail => [guardrail.id, guardrailName(guardrail, lang)])),
    [guardrails, lang]
  );
  const nameOf = useCallback(id => names.get(id) || id, [names]);
  const guardrailIds = useMemo(
    () =>
      [
        ...new Set([
          ...guardrails.map(guardrail => guardrail.id),
          ...(data?.byGuardrail || []).map(row => row.key)
        ])
      ].sort((a, b) => nameOf(a).localeCompare(nameOf(b))),
    [guardrails, data, nameOf]
  );

  const totals = data?.totals || {};
  const previous = data?.previous || {};
  const kpis = [
    ['events', t('admin.usage.safety.kpi.events', 'Events')],
    ['blocked', t('admin.usage.safety.kpi.blocked', 'Blocked')],
    ['warned', t('admin.usage.safety.kpi.warned', 'Warned')],
    ['masked', t('admin.usage.safety.kpi.masked', 'Masked')],
    ['observed', t('admin.usage.safety.kpi.observed', 'Recorded only')],
    ['overridden', t('admin.usage.safety.kpi.overridden', 'Sent anyway')],
    ['errors', t('admin.usage.safety.kpi.errors', 'Errors and timeouts')],
    ['people', t('admin.usage.safety.kpi.people', 'People')]
  ];

  const browser = data?.browser || null;
  const browserKpis = [
    ['wouldWarn', t('admin.usage.safety.browser.wouldWarn', 'Would have warned (test mode)')],
    ['masked', t('admin.usage.safety.browser.masked', 'Chose Send masked')],
    ['edited', t('admin.usage.safety.browser.edited', 'Chose Edit message after a warning')],
    ['people', t('admin.usage.safety.kpi.people', 'People')]
  ];

  // Whether the entity model of the browser check ran (#4437).
  const browserModel = browser?.model || {};
  const browserModelReports = Object.values(browserModel).reduce((sum, count) => sum + count, 0);

  const guardrailHeaders = [
    t('admin.usage.safety.col.guardrail', 'Guardrail'),
    t('admin.usage.safety.kpi.events', 'Events'),
    t('admin.usage.safety.kpi.blocked', 'Blocked'),
    t('admin.usage.safety.kpi.warned', 'Warned'),
    t('admin.usage.safety.kpi.masked', 'Masked'),
    t('admin.usage.safety.kpi.observed', 'Recorded only'),
    t('admin.usage.safety.kpi.overridden', 'Sent anyway'),
    t('admin.usage.safety.kpi.errors', 'Errors and timeouts'),
    t('admin.usage.safety.kpi.people', 'People')
  ];
  const guardrailRows = (data?.byGuardrail || []).map(row => ({
    key: row.key,
    values: [
      nameOf(row.key),
      row.events,
      row.blocked,
      row.warned,
      row.masked ?? 0,
      row.observed,
      row.overridden,
      row.errors,
      row.people
    ]
  }));

  const modelCheckHeaders = [
    t('admin.usage.safety.col.guardrail', 'Guardrail'),
    t('admin.usage.safety.modelChecks.checked', 'Checked'),
    t('admin.usage.safety.modelChecks.flagged', 'Flagged'),
    t('admin.usage.safety.modelChecks.rate', 'Flag rate'),
    t('admin.usage.safety.modelChecks.categories', 'Categories'),
    t('admin.usage.safety.kpi.errors', 'Errors and timeouts'),
    t('admin.usage.safety.modelChecks.p50', 'Median time'),
    t('admin.usage.safety.modelChecks.p95', '95 % within')
  ];
  const milliseconds = ms =>
    Number.isFinite(ms)
      ? t('admin.usage.safety.modelChecks.ms', '{{ms}} ms', {
          ms: formatNumber(Math.round(ms), lang)
        })
      : '–';
  const modelCheckRows = (data?.modelChecks || []).map(row => ({
    key: row.guardrailId,
    cells: [
      <button
        key="name"
        type="button"
        className="text-left text-link hover:underline"
        onClick={() => state.update({ f_guardrail: row.guardrailId })}
        title={t('admin.usage.safety.showEvents', 'Show the events of this guardrail')}
      >
        {nameOf(row.guardrailId)}
      </button>,
      formatNumber(row.checked, lang),
      formatNumber(row.flagged, lang),
      row.checked - row.failed > 0
        ? `${formatNumber(Math.round((row.flagged / (row.checked - row.failed)) * 1000) / 10, lang)} %`
        : '–',
      <span key="categories" className="whitespace-normal">
        {Object.entries(row.categories)
          .sort((a, b) => b[1] - a[1])
          .map(([category, count]) => `${category} ${formatNumber(count, lang)}`)
          .join(', ') || '–'}
      </span>,
      formatNumber(row.failed, lang),
      milliseconds(row.p50Ms),
      milliseconds(row.p95Ms)
    ]
  }));

  const where = [
    ['byApp', t('admin.usage.reports.dim.app', 'App')],
    ['byModel', t('admin.usage.reports.dim.model', 'Model')],
    ['bySurface', t('admin.usage.reports.dim.surface', 'Surface')],
    ['byKind', t('admin.usage.safety.col.found', 'Found')]
  ];
  const whereLabel = (dimension, key) =>
    dimension === 'bySurface'
      ? t(`admin.usage.reports.surface.${key}`, key)
      : dimension === 'byKind'
        ? t(`guardrails.kinds.${key}`, key)
        : key;

  return (
    <div className="space-y-6" data-testid="usage-safety">
      <ErrorNote error={error} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-7">
        {kpis.map(([key, label]) => (
          <Kpi
            key={key}
            testId={`safety-kpi-${key}`}
            label={label}
            value={formatNumber(totals[key] || 0, lang)}
            current={data ? totals[key] || 0 : null}
            previous={data ? previous[key] || 0 : null}
            lowerIsBetter
          />
        ))}
      </div>

      <Panel
        title={t('admin.usage.safety.overTime', 'Events over time')}
        subtitle={t(
          'admin.usage.safety.overTimeHelp',
          '"Recorded only" counts what guardrails in observe mode found: what they would have acted on.'
        )}
        loading={loading}
      >
        {data &&
        data.series.some(
          point => point.block + point.warn + (point.mask ?? 0) + point.observe + point.error > 0
        ) ? (
          <ChartSlot
            title={t('admin.usage.safety.overTime', 'Events over time')}
            points={data.series}
            granularity={data.granularity}
            stacks={[
              {
                key: 'block',
                label: t('admin.guardrails.action.block', 'Block'),
                className: 'fill-danger',
                swatch: 'bg-danger'
              },
              {
                key: 'warn',
                label: t('admin.guardrails.action.warn', 'Warn'),
                className: 'fill-warning',
                swatch: 'bg-warning'
              },
              {
                key: 'mask',
                label: t('admin.guardrails.action.mask', 'Mask'),
                className: 'fill-success',
                swatch: 'bg-success'
              },
              {
                key: 'observe',
                label: t('admin.guardrails.action.observe', 'Observe'),
                className: 'fill-info',
                swatch: 'bg-info'
              },
              {
                key: 'error',
                label: t('admin.usage.safety.kpi.errors', 'Errors and timeouts'),
                className: 'fill-fg-muted',
                swatch: 'bg-fg-muted'
              }
            ]}
          />
        ) : data ? (
          <EmptyState
            icon="shield-check"
            title={t('admin.usage.safety.empty', 'No guardrail fired in this range')}
          >
            <Link to="/admin/guardrails" className="text-link underline hover:no-underline">
              {t('admin.usage.safety.manage', 'Manage guardrails')}
            </Link>
          </EmptyState>
        ) : (
          <div className="h-60" />
        )}
      </Panel>

      <Panel
        title={t('admin.usage.safety.topGuardrails', 'Guardrails')}
        loading={loading}
        actions={
          guardrailRows.length > 0 && (
            <SmallButton
              icon="download"
              onClick={() =>
                downloadText(
                  toCsv(
                    guardrailHeaders,
                    guardrailRows.map(row => row.values)
                  ),
                  `guardrails-${state.range}.csv`
                )
              }
            >
              CSV
            </SmallButton>
          )
        }
      >
        <Table
          testId="safety-guardrails"
          empty={t('admin.usage.safety.empty', 'No guardrail fired in this range')}
          headers={guardrailHeaders}
          rows={guardrailRows.map(row => ({
            key: row.key,
            cells: [
              <button
                key="name"
                type="button"
                className="text-left text-link hover:underline"
                onClick={() => state.update({ f_guardrail: row.key })}
                title={t('admin.usage.safety.showEvents', 'Show the events of this guardrail')}
              >
                {row.values[0]}
              </button>,
              ...row.values.slice(1).map(value => formatNumber(value, lang))
            ]
          }))}
        />
      </Panel>

      {browser && browser.wouldWarn + browser.masked + browser.edited + browserModelReports > 0 && (
        <Panel
          title={t('admin.usage.safety.browser.title', 'Browser check')}
          subtitle={t(
            'admin.usage.safety.browser.help',
            'What the check in the browser found while people typed, before anything was sent. In test mode it warns nobody and only counts.'
          )}
          loading={loading}
        >
          <div
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
            data-testid="safety-browser"
          >
            {browserKpis.map(([key, label]) => (
              <Kpi
                key={key}
                testId={`safety-browser-${key}`}
                label={label}
                value={formatNumber(browser[key] || 0, lang)}
                compare={false}
              />
            ))}
          </div>
          {browserModelReports > 0 && (
            <p className="mt-4 text-sm text-fg-muted" data-testid="safety-browser-model">
              {t(
                'admin.usage.safety.browser.model',
                'Entity model in the browser: loaded {{loaded}} times, failed {{failed}} times, skipped {{skipped}} times. {{late}} messages were sent before it had read them.',
                {
                  loaded: formatNumber(browserModel.loaded || 0, lang),
                  failed: formatNumber(browserModel.failed || 0, lang),
                  skipped: formatNumber(browserModel.skipped || 0, lang),
                  late: formatNumber(browserModel.late || 0, lang)
                }
              )}
            </p>
          )}
        </Panel>
      )}

      {modelCheckRows.length > 0 && (
        <Panel
          title={t('admin.usage.safety.modelChecks.title', 'Model checks')}
          subtitle={t(
            'admin.usage.safety.modelChecks.help',
            'What the guardrails that ask a model found: how many texts they checked, how many they flagged, which categories, and how long a check took. Never the text.'
          )}
          loading={loading}
        >
          <Table
            testId="safety-model-checks"
            empty={t('admin.usage.safety.empty', 'No guardrail fired in this range')}
            headers={modelCheckHeaders}
            rows={modelCheckRows}
          />
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {where.map(([dimension, label]) => (
          <Panel
            key={dimension}
            title={t(`admin.usage.safety.where.${dimension}`, label)}
            loading={loading}
          >
            <Table
              empty={t('admin.usage.safety.empty', 'No guardrail fired in this range')}
              headers={[
                label,
                t('admin.usage.safety.kpi.events', 'Events'),
                t('admin.usage.safety.kpi.blocked', 'Blocked'),
                t('admin.usage.safety.kpi.people', 'People')
              ]}
              rows={(data?.[dimension] || []).map(row => ({
                key: row.key,
                cells: [
                  whereLabel(dimension, row.key),
                  formatNumber(row.events, lang),
                  formatNumber(row.blocked, lang),
                  formatNumber(row.people, lang)
                ]
              }))}
            />
          </Panel>
        ))}
      </div>

      <EventList
        state={state}
        nameOf={nameOf}
        guardrailIds={guardrailIds}
        autoRefresh={live && state.auto}
      />
      <p className={`${CARD} px-4 py-3 text-xs text-fg-muted`}>
        {t(
          'admin.usage.safety.privacy',
          'Users are shown as the tracking mode records them. Guardrail events are kept as long as the usage events.'
        )}
      </p>
    </div>
  );
}
