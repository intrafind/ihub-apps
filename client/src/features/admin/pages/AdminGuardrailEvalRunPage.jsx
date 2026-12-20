// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import Drawer from '../../../shared/components/Drawer';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import { CALLOUT_CLASS, SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import {
  cancelEvalRun,
  fetchEvalRun,
  fetchEvalRunItems,
  fetchEvalSets
} from '../../../api/guardrailEvalAdminApi';
import { fetchGuardrails } from '../../../api/guardrailsAdminApi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';
import EvalResultTable from '../components/guardrails/EvalResultTable';
import EvalTextView from '../components/guardrails/EvalTextView';
import EvalThresholdTable from '../components/guardrails/EvalThresholdTable';
import {
  RunStateBadge,
  detectorLabel,
  isActiveRun,
  kindLabel,
  setName
} from '../components/guardrails/evalUi';

/** The texts behind one number of a run, a page at a time. */
function EvalItemsDrawer({ runId, filter, onClose, title }) {
  const { t } = useTranslation();
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // Bumped for each new selection: an answer for an earlier one is dropped.
  const generationRef = useRef(0);

  const loadPage = useCallback(
    async next => {
      if (!next) {
        generationRef.current += 1;
        setItems([]);
        setCursor(null);
      }
      const generation = generationRef.current;
      setLoading(true);
      try {
        const page = await fetchEvalRunItems(runId, { ...filter, cursor: next || undefined });
        if (generation !== generationRef.current) return;
        setItems(current => (next ? [...current, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setError(null);
      } catch (failure) {
        if (generation === generationRef.current) setError(getAdminApiErrorMessage(failure));
      } finally {
        if (generation === generationRef.current) setLoading(false);
      }
    },
    [runId, filter]
  );

  useEffect(() => {
    if (!filter) return;
    // The first page replaces what an earlier filter showed.
    void loadPage(null);
  }, [filter, loadPage]);

  return (
    <Drawer
      isOpen={Boolean(filter)}
      onClose={onClose}
      title={title}
      description={t(
        'admin.guardrails.evaluation.drawer.hint',
        'Underlined: what the sample says should be found. Outlined: what was found.'
      )}
      size="lg"
      bodyClassName="px-5 py-4"
      data-testid="eval-items-drawer"
    >
      {error && <div className={CALLOUT_CLASS.danger}>{error}</div>}
      <ol className="space-y-3">
        {items.map(item => (
          <li key={`${item.detector}-${item.entryId}`}>
            <p className="mb-1 font-mono text-xs text-fg-muted">{item.entryId}</p>
            <EvalTextView item={item} />
          </li>
        ))}
      </ol>
      {!loading && items.length === 0 && !error && (
        <p className="text-sm text-fg-muted">
          {t('admin.guardrails.evaluation.drawer.empty', 'No texts.')}
        </p>
      )}
      {cursor && (
        <button
          type="button"
          className={`${SECONDARY_BUTTON_CLASS} mt-4`}
          disabled={loading}
          onClick={() => loadPage(cursor)}
        >
          {t('admin.guardrails.evaluation.drawer.more', 'Show more texts')}
        </button>
      )}
    </Drawer>
  );
}

/**
 * The result of one evaluation run (`/admin/guardrails/evaluation/runs/:runId`,
 * #4433): progress while it runs, then per detector and kind what was found
 * right, missed and invented, and the texts behind each number.
 */
export default function AdminGuardrailEvalRunPage() {
  const { runId } = useParams();
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [run, setRun] = useState(null);
  const [sets, setSets] = useState([]);
  const [guardrails, setGuardrails] = useState([]);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState(null);
  const [cancelling, setCancelling] = useState(false);

  // One poll at a time, and only the newest answer counts: a slow `running`
  // must not replace a `done` or a cancel that arrived after it.
  const requestRef = useRef(0);
  const inFlightRef = useRef(false);
  const load = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const request = ++requestRef.current;
    try {
      const next = await fetchEvalRun(runId);
      if (request !== requestRef.current) return;
      setRun(next);
      setError(null);
    } catch (failure) {
      if (request === requestRef.current) setError(getAdminApiErrorMessage(failure));
    } finally {
      inFlightRef.current = false;
    }
  }, [runId]);

  useEffect(() => {
    void load();
    fetchEvalSets()
      .then(setSets)
      .catch(() => setSets([]));
    fetchGuardrails()
      .then(({ items }) => setGuardrails(items))
      .catch(() => setGuardrails([]));
  }, [load]);

  const active = isActiveRun(run);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [active, load]);

  // Say it when a run ends while the page is open.
  const announcedRef = useRef(null);
  useEffect(() => {
    if (run && !isActiveRun(run) && announcedRef.current !== run.id) {
      announcedRef.current = run.id;
      if (run.state === 'done') {
        announce(t('admin.guardrails.evaluation.finished', 'Evaluation finished.'));
      }
    }
  }, [run, announce, t]);

  const cancel = async () => {
    setCancelling(true);
    try {
      const cancelled = await cancelEvalRun(runId);
      // Newer than any poll still under way.
      requestRef.current += 1;
      // A poll may already have seen the run end: never bring it back to running.
      setRun(current => (current && !isActiveRun(current) ? current : cancelled));
    } catch (failure) {
      setError(getAdminApiErrorMessage(failure));
    } finally {
      setCancelling(false);
    }
  };

  const set = sets.find(candidate => candidate.id === run?.setId);
  const labelOf = detector => detectorLabel(detector, { guardrails, language: i18n.language, t });
  const drawerTitle = filter
    ? [
        t(`admin.guardrails.evaluation.outcome.${filter.outcome}`, filter.outcome),
        filter.kind ? kindLabel(filter.kind, t) : null
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <div
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-guardrail-eval-run"
    >
      <nav
        aria-label={t('admin.docs.breadcrumb', 'Breadcrumb')}
        className="mb-2 flex gap-2 text-sm"
      >
        <Link to="/admin/guardrails" className="text-fg-muted hover:underline">
          {t('admin.nav.guardrails', 'Guardrails')}
        </Link>
        <span aria-hidden="true" className="text-fg-muted">
          /
        </span>
        <Link to="/admin/guardrails/evaluation" className="text-fg-muted hover:underline">
          {t('admin.guardrails.evaluation.title', 'Evaluation')}
        </Link>
      </nav>

      {error && !run ? (
        <AdminLoadError
          framed={false}
          title={t('admin.guardrails.evaluation.runLoadError', 'The run could not be loaded')}
          message={error}
          action={{ label: t('common.retry', 'Retry'), onClick: load }}
        />
      ) : !run ? (
        <AdminPageSkeleton rows={3} hasHeader={false} />
      ) : (
        <>
          <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold text-fg-strong">
                  {t('admin.guardrails.evaluation.resultTitle', 'Evaluation result')}
                </h1>
                <RunStateBadge state={run.state} />
              </div>
              <p className="mt-1 text-sm text-fg-muted">
                {t('admin.guardrails.evaluation.resultOn', 'On "{{set}}", started {{when}}', {
                  set: setName(set, i18n.language) || run.setId,
                  when: new Date(run.createdAt).toLocaleString(i18n.language)
                })}
              </p>
            </div>
            {run.state === 'done' && (
              <Link
                to={`/admin/guardrails/evaluation?compare=${encodeURIComponent(run.id)}`}
                className={SECONDARY_BUTTON_CLASS}
              >
                <Icon name="arrows-right-left" size="sm" />
                {t(
                  'admin.guardrails.evaluation.compare.withOther',
                  'Compare with another evaluation'
                )}
              </Link>
            )}
            {active && (
              <button
                type="button"
                className={SECONDARY_BUTTON_CLASS}
                disabled={cancelling || run.cancelRequested}
                onClick={cancel}
              >
                <Icon name="x-circle" size="sm" />
                {t('admin.guardrails.evaluation.cancel', 'Cancel')}
              </button>
            )}
          </div>

          {error && <div className={`${CALLOUT_CLASS.danger} mb-4`}>{error}</div>}

          {active && (
            <div className="mb-6">
              <progress
                className="h-2 w-full"
                max={run.progress?.total || 1}
                value={run.progress?.done || 0}
                aria-label={t('admin.guardrails.evaluation.progress', 'Progress')}
              />
              <p className="mt-1 text-xs text-fg-muted">
                {t('admin.guardrails.evaluation.progressText', '{{done}} of {{total}} checked', {
                  done: run.progress?.done || 0,
                  total: run.progress?.total || 0
                })}
              </p>
            </div>
          )}

          {['failed', 'interrupted', 'cancelled'].includes(run.state) && (
            <div className={`${CALLOUT_CLASS.warning} mb-6`}>
              {t(
                `admin.guardrails.evaluation.ended.${run.state}`,
                'This run ended before it was done. Start it again.'
              )}
            </div>
          )}

          {run.state === 'done' && (
            <div className="space-y-6">
              <p className="max-w-3xl text-sm text-fg-muted">
                {t(
                  'admin.guardrails.evaluation.readHint',
                  'Right: found as expected. Missed: in the sample but not found; such text would leave unchecked. Invented: found where the sample has nothing; a person would be warned for nothing. Click a number to see the texts.'
                )}
              </p>
              {run.detectors.map(detector => (
                <div key={detector.key} className="space-y-3">
                  <EvalResultTable
                    detector={detector}
                    title={labelOf(detector)}
                    onOpen={setFilter}
                  />
                  <EvalThresholdTable
                    rows={detector.thresholds}
                    title={labelOf(detector)}
                    minScore={detector.snapshot?.minScore}
                  />
                </div>
              ))}
            </div>
          )}

          <EvalItemsDrawer
            runId={run.id}
            filter={filter}
            title={drawerTitle}
            onClose={() => setFilter(null)}
          />
        </>
      )}
    </div>
  );
}
