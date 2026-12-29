// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import { CALLOUT_CLASS, SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import AssistantDrawer from '../components/switch-over/AssistantDrawer';
import AssistantList, { isImported } from '../components/switch-over/AssistantList';
import ImportPanel from '../components/switch-over/ImportPanel';
import ReportLines from '../components/switch-over/ReportLines';
import {
  OUTCOMES,
  StateBadge,
  SWITCH_OVER_PATH,
  SwitchOverGate,
  assistantName,
  comparisonHref,
  formatDate,
  isActive,
  switchOverError,
  useLiveData
} from '../components/switch-over/switchOverUi';
import {
  downloadSwitchOverReport,
  fetchComparisons,
  fetchSwitchOver,
  fetchSwitchOverReport
} from '../../../api/switchOversAdminApi';

const importRuns = run => isActive(run.lastImport);

const NUMBER_CLASSES = {
  lost: 'text-danger-strong',
  manual: 'text-warning'
};

/** The whole export in five numbers. */
function Totals({ totals }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t('admin.switchOver.totals.label')}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {OUTCOMES.map(outcome => (
          <div
            key={outcome}
            className="flex flex-col-reverse justify-end rounded-lg border border-line bg-surface px-4 py-3"
          >
            <dt className="text-sm text-fg-muted">{t(`admin.switchOver.outcome.${outcome}`)}</dt>
            <dd
              className={`text-2xl font-semibold ${
                (totals.byOutcome[outcome] > 0 && NUMBER_CLASSES[outcome]) || 'text-fg-strong'
              }`}
            >
              {totals.byOutcome[outcome]}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-sm text-fg-muted">
        {t('admin.switchOver.totals.accounted', { count: totals.accounted })}
      </p>
    </section>
  );
}

function Step({ id, title, hint, children }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="text-lg font-semibold text-fg-strong">
        {title}
      </h2>
      {hint && <p className="mt-0.5 text-sm text-fg-muted">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** The comparisons so far; one is started from the assistant it is about. */
function Comparisons({ run }) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState({ items: [], nextCursor: null });
  const [error, setError] = useState(null);
  const load = useCallback(
    async cursor => {
      try {
        const next = await fetchComparisons(run.id, cursor);
        setPage(current => ({
          items: cursor ? [...current.items, ...next.items] : next.items,
          nextCursor: next.nextCursor
        }));
        setError(null);
      } catch (failure) {
        setError(failure);
      }
    },
    [run.id]
  );
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      {error && (
        <div className={CALLOUT_CLASS.danger}>{switchOverError(error, t, i18n.language)}</div>
      )}
      {!error && page.items.length === 0 && (
        <p className="text-sm text-fg-muted">{t('admin.switchOver.comparisons.empty')}</p>
      )}
      {page.items.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {page.items.map(comparison => (
            <li
              key={comparison.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
            >
              <Link
                to={comparisonHref(run.id, comparison.id)}
                className="font-medium text-link underline-offset-2 hover:underline"
              >
                {t('admin.switchOver.comparisons.name', {
                  name: comparison.assistantName || t('admin.switchOver.noName'),
                  date: formatDate(comparison.createdAt, i18n.language)
                })}
              </Link>
              {comparison.state !== 'done' && <StateBadge state={comparison.state} />}
              <span className="text-sm text-fg-muted">
                {comparison.people
                  ? t('admin.switchOver.comparisons.result', comparison.people)
                  : t('admin.switchOver.comparisons.rated', {
                      rated: comparison.counts.rated,
                      total: comparison.counts.questions
                    })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {page.nextCursor && (
        <button
          type="button"
          className={`${SECONDARY_BUTTON_CLASS} mt-3`}
          onClick={() => load(page.nextCursor)}
        >
          {t('admin.switchOver.list.more')}
        </button>
      )}
    </>
  );
}

/** One switch-over, top to bottom in the order of the work: choose, read the losses, import, compare. */
function SwitchOver() {
  const { switchOverId } = useParams();
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const read = useCallback(() => fetchSwitchOver(switchOverId), [switchOverId]);
  const { data: run, error, reload, replace } = useLiveData(read, importRuns);
  const [report, setReport] = useState(null);
  const [reportError, setReportError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [picked, setPicked] = useState(null);
  const [shown, setShown] = useState(null);

  // An import rewrites the report: read it again once one has ended.
  const running = run ? isActive(run.lastImport) : null;
  const loadReport = useCallback(async () => {
    try {
      setReport(await fetchSwitchOverReport(switchOverId, i18n.language));
      setReportError(null);
    } catch (failure) {
      setReportError(failure);
    }
  }, [switchOverId, i18n.language]);
  useEffect(() => {
    if (running === false) void loadReport();
  }, [running, loadReport]);

  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (wasRunningRef.current && running === false) {
      announce(t('admin.switchOver.import.ended'));
      setPicked(new Set());
    }
    wasRunningRef.current = Boolean(running);
  }, [running, announce, t]);

  // Everything is chosen until someone chooses, but not what was imported before: its app was
  // deleted, and importing it again makes its project and connections a second time.
  const chosen = useMemo(() => {
    const open = (run?.assistants || []).filter(assistant => !isImported(assistant));
    return open.filter(({ key, imported }) => (picked ? picked.has(key) : !imported));
  }, [run, picked]);
  const chosenKeys = useMemo(() => new Set(chosen.map(({ key }) => key)), [chosen]);
  const lines = useMemo(
    () =>
      (report?.items || []).filter(
        ({ assistantKey }) =>
          chosenKeys.size === 0 || assistantKey === null || chosenKeys.has(assistantKey)
      ),
    [report, chosenKeys]
  );

  if (!run) {
    return error ? (
      <AdminLoadError
        title={t('admin.switchOver.run.loadError')}
        message={switchOverError(error, t, i18n.language)}
        onRetry={reload}
      />
    ) : (
      <AdminPageSkeleton rows={4} />
    );
  }

  const download = async () => {
    setNotice(null);
    try {
      await downloadSwitchOverReport(run.id, i18n.language);
    } catch {
      setNotice(t('admin.switchOver.run.downloadError'));
    }
  };
  const imported = run.assistants.some(isImported);

  return (
    <div
      className="mx-auto max-w-6xl space-y-8 px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-switch-over"
    >
      <header>
        <AdminBreadcrumb
          crumbs={[
            { label: t('admin.switchOver.title'), href: SWITCH_OVER_PATH },
            { label: run.productName }
          ]}
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-fg-strong">
              {t('admin.switchOver.run.title', { product: run.productName })}
            </h1>
            <p className="mt-1 text-sm text-fg-muted wrap-anywhere">
              {t('admin.switchOver.run.uploaded', {
                date: formatDate(run.createdAt, i18n.language),
                files: run.uploads.map(({ name }) => name).join(', ')
              })}
            </p>
          </div>
          <button type="button" className={`${SECONDARY_BUTTON_CLASS} shrink-0`} onClick={download}>
            <Icon name="download" size="sm" />
            {t('admin.switchOver.run.download')}
          </button>
        </div>
        {notice && <div className={`${CALLOUT_CLASS.danger} mt-3`}>{notice}</div>}
        {error && (
          <div className={`${CALLOUT_CLASS.danger} mt-3`}>
            {switchOverError(error, t, i18n.language)}
          </div>
        )}
      </header>

      <Totals totals={run.totals} />

      <Step
        id="switch-over-assistants"
        title={t('admin.switchOver.assistants.title', { count: run.assistants.length })}
        hint={t('admin.switchOver.assistants.hint')}
      >
        <AssistantList
          run={run}
          chosen={chosenKeys}
          onChoose={setPicked}
          onOpen={setShown}
          disabled={Boolean(running)}
        />
      </Step>

      <Step
        id="switch-over-report"
        title={t('admin.switchOver.report.title')}
        hint={
          chosen.length > 0
            ? t('admin.switchOver.report.scopeChosen', {
                names: chosen
                  .slice(0, 3)
                  .map(assistant => assistantName(assistant, t))
                  .join(', '),
                more:
                  chosen.length > 3
                    ? t('admin.switchOver.report.andMore', { count: chosen.length - 3 })
                    : ''
              })
            : t('admin.switchOver.report.scopeAll')
        }
      >
        {reportError && (
          <AdminLoadError
            framed={false}
            title={t('admin.switchOver.report.loadError')}
            message={switchOverError(reportError, t, i18n.language)}
            onRetry={loadReport}
          />
        )}
        {!report && !reportError && <AdminPageSkeleton rows={3} hasHeader={false} />}
        {report && (
          <ReportLines lines={lines} language={report.language} exportLanguage={run.language} />
        )}
      </Step>

      {/* Never offered before the losses above it could be read. */}
      {report && (
        <Step id="switch-over-import" title={t('admin.switchOver.import.title')}>
          <ImportPanel
            run={run}
            chosen={chosen}
            lines={lines}
            job={run.lastImport}
            onJob={job => {
              replace({ ...run, lastImport: job });
            }}
          />
        </Step>
      )}

      {imported && (
        <Step
          id="switch-over-comparisons"
          title={t('admin.switchOver.comparisons.title')}
          hint={t('admin.switchOver.comparisons.hint')}
        >
          <Comparisons run={run} />
        </Step>
      )}

      <AssistantDrawer
        run={run}
        assistant={shown}
        lines={report?.items || []}
        reportLanguage={report?.language}
        onClose={() => setShown(null)}
      />
    </div>
  );
}

/** Admin → Switch-over → one export (`/admin/switch-over/:switchOverId`). */
export default function AdminSwitchOverPage() {
  return (
    <SwitchOverGate>
      <SwitchOver />
    </SwitchOverGate>
  );
}
