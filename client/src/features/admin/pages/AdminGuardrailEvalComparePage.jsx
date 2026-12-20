// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import { CALLOUT_CLASS, INPUT_CLASS, LABEL_CLASS } from '../components/formStyles';
import { fetchEvalRun, fetchEvalSets } from '../../../api/guardrailEvalAdminApi';
import { fetchGuardrails } from '../../../api/guardrailsAdminApi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';
import { detectorLabel, kindLabel, percent, setName } from '../components/guardrails/evalUi';
import {
  COMPARED,
  changeOf,
  comparability,
  defaultPair,
  kindRows,
  sharedTotals
} from '../components/guardrails/evalCompare';

/** The error of a link without two runs; its text is chosen when shown. */
const MISSING = Symbol('missing');

/** One number of one side: a ratio as a percentage, a count as it is. */
function ValueText({ row, measure }) {
  const { t } = useTranslation();
  if (!row) return <span className="text-fg-muted">–</span>;
  if (row.covered === false) {
    return (
      <span className="text-fg-muted">
        <span aria-hidden="true">–</span>
        <span className="sr-only">
          {t('admin.guardrails.evaluation.table.notCovered', 'Not covered')}
        </span>
      </span>
    );
  }
  return measure.ratio ? percent(row[measure.key], t) : String(row[measure.key] ?? 0);
}

/** The change of one number, as an arrow and words: never colour alone. */
function ChangeCell({ before, after, measure }) {
  const { t } = useTranslation();
  if (before && after && before.covered === false && after.covered !== false) {
    return (
      <span>
        <span aria-hidden="true">
          {t('admin.guardrails.evaluation.compare.nowCoveredShort', 'New')}
        </span>
        <span className="sr-only">
          {t('admin.guardrails.evaluation.compare.nowCovered', 'Now covered')}
        </span>
      </span>
    );
  }
  if (before && after && before.covered !== false && after.covered === false) {
    return (
      <span>
        <span aria-hidden="true">
          {t('admin.guardrails.evaluation.compare.noLongerCoveredShort', 'Dropped')}
        </span>
        <span className="sr-only">
          {t('admin.guardrails.evaluation.compare.noLongerCovered', 'No longer covered')}
        </span>
      </span>
    );
  }
  const comparable = before && after && before.covered !== false && after.covered !== false;
  const change = comparable ? changeOf(before[measure.key], after[measure.key], measure) : null;
  if (!change) return <span className="text-fg-muted">–</span>;
  if (change.direction === 'same') {
    return (
      <span className="text-fg-muted">{t('admin.guardrails.evaluation.compare.same', 'Same')}</span>
    );
  }
  const amount = measure.ratio
    ? t('admin.guardrails.evaluation.compare.points', '{{sign}}{{value}} pts', {
        sign: change.delta > 0 ? '+' : '−',
        value: Math.abs(change.delta)
      })
    : `${change.delta > 0 ? '+' : '−'}${Math.abs(change.delta)}`;
  const better = change.direction === 'better';
  return (
    <span
      className={`inline-flex items-center gap-1 ${better ? 'text-success-strong' : 'text-danger-strong'}`}
    >
      <Icon
        name="arrow-up"
        size="sm"
        className={change.delta > 0 ? '' : 'rotate-180'}
        aria-hidden="true"
      />
      <span className="tabular-nums">{amount}</span>
      <span>
        {better
          ? t('admin.guardrails.evaluation.compare.better', 'better')
          : t('admin.guardrails.evaluation.compare.worse', 'worse')}
      </span>
    </span>
  );
}

/** Which run, on which set, when, and which of its detectors is compared. */
function RunCard({ label, run, set, detectorKey, onDetector, labelOf, language }) {
  const { t } = useTranslation();
  const id = `eval-compare-${label}`;
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
        {label === 'left'
          ? t('admin.guardrails.evaluation.compare.before', 'Before')
          : t('admin.guardrails.evaluation.compare.after', 'After')}
      </p>
      <p className="mt-1 text-sm text-fg">
        <Link
          to={`/admin/guardrails/evaluation/runs/${encodeURIComponent(run.id)}`}
          className="font-medium text-fg-strong hover:underline"
        >
          {new Date(run.createdAt).toLocaleString(language)}
        </Link>
        {' · '}
        {setName(set, language) || run.setId}
      </p>
      {run.detectors.length > 1 ? (
        <div className="mt-3">
          <label htmlFor={id} className={LABEL_CLASS}>
            {t('admin.guardrails.evaluation.compare.detector', 'What was measured')}
          </label>
          <select
            id={id}
            value={detectorKey || ''}
            onChange={event => onDetector(event.target.value)}
            className={INPUT_CLASS}
          >
            {run.detectors.map(detector => (
              <option key={detector.key} value={detector.key}>
                {labelOf(detector)}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="mt-2 text-sm text-fg-muted">{labelOf(run.detectors[0])}</p>
      )}
    </div>
  );
}

/**
 * Two evaluation runs side by side (`/admin/guardrails/evaluation/compare?left=…&right=…`,
 * #4433): per kind precision, recall, missed and invented of each, and what
 * changed. Says so when the runs measured different or changed sample texts.
 */
export default function AdminGuardrailEvalComparePage() {
  const { t, i18n } = useTranslation();
  const [params] = useSearchParams();
  const leftId = params.get('left');
  const rightId = params.get('right');
  const [runs, setRuns] = useState(null);
  const [sets, setSets] = useState([]);
  const [guardrails, setGuardrails] = useState([]);
  const [error, setError] = useState(null);
  const [pair, setPair] = useState({ left: null, right: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // A newer pair wins over a slower answer for the pair before it.
    let current = true;
    setRuns(null);
    setError(null);
    if (!leftId || !rightId) {
      setError(MISSING);
      return undefined;
    }
    Promise.all([fetchEvalRun(leftId), fetchEvalRun(rightId)])
      .then(([left, right]) => {
        if (!current) return;
        setRuns({ left, right });
        setPair(defaultPair(left, right));
      })
      .catch(failure => {
        if (current) setError(getAdminApiErrorMessage(failure));
      });
    return () => {
      current = false;
    };
  }, [leftId, rightId, attempt]);

  useEffect(() => {
    fetchEvalSets()
      .then(setSets)
      .catch(() => setSets([]));
    fetchGuardrails()
      .then(({ items }) => setGuardrails(items))
      .catch(() => setGuardrails([]));
  }, []);

  const labelOf = detector => detectorLabel(detector, { guardrails, language: i18n.language, t });
  const leftDetector = runs?.left.detectors.find(detector => detector.key === pair.left) || null;
  const rightDetector = runs?.right.detectors.find(detector => detector.key === pair.right) || null;
  const allRows = useMemo(
    () => kindRows(leftDetector, rightDetector),
    [leftDetector, rightDetector]
  );
  // Kinds neither side can find say nothing per number: one line names them.
  const uncovered = row =>
    (row.left?.covered === false || !row.left) && (row.right?.covered === false || !row.right);
  const rows = allRows.filter(row => !uncovered(row));
  const neither = allRows.filter(uncovered);
  const totals = sharedTotals(rows);
  const notComparable = comparability(runs?.left, runs?.right);
  const notDone = runs && [runs.left, runs.right].some(run => run.state !== 'done');
  const setOf = run => sets.find(candidate => candidate.id === run.setId);

  const measureLabel = key => t(`admin.guardrails.evaluation.compare.measure.${key}`, key);

  const cells = (before, after) =>
    COMPARED.map(measure => [
      <td key={`${measure.key}-l`} className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
        <ValueText row={before} measure={measure} />
      </td>,
      <td key={`${measure.key}-r`} className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
        <ValueText row={after} measure={measure} />
      </td>,
      <td
        key={`${measure.key}-c`}
        className="whitespace-nowrap border-r border-line px-2 py-2 text-right"
      >
        <ChangeCell before={before} after={after} measure={measure} />
      </td>
    ]);

  return (
    <div
      className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-guardrail-eval-compare"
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
      <h1 className="text-2xl font-bold text-fg-strong">
        {t('admin.guardrails.evaluation.compare.title', 'Compare two evaluations')}
      </h1>

      {error ? (
        <div className="mt-6">
          <AdminLoadError
            framed={false}
            title={t(
              'admin.guardrails.evaluation.compare.loadError',
              'The evaluations could not be loaded'
            )}
            message={
              error === MISSING
                ? t(
                    'admin.guardrails.evaluation.compare.missing',
                    'Choose two evaluations to compare.'
                  )
                : error
            }
            action={
              leftId && rightId
                ? {
                    label: t('common.retry', 'Retry'),
                    onClick: () => setAttempt(count => count + 1)
                  }
                : undefined
            }
          />
        </div>
      ) : !runs ? (
        <AdminPageSkeleton rows={3} hasHeader={false} />
      ) : (
        <div className="mt-6 space-y-6">
          <div className="grid gap-4 md:grid-cols-2">
            <RunCard
              label="left"
              run={runs.left}
              set={setOf(runs.left)}
              detectorKey={pair.left}
              onDetector={key => setPair(current => ({ ...current, left: key }))}
              labelOf={labelOf}
              language={i18n.language}
            />
            <RunCard
              label="right"
              run={runs.right}
              set={setOf(runs.right)}
              detectorKey={pair.right}
              onDetector={key => setPair(current => ({ ...current, right: key }))}
              labelOf={labelOf}
              language={i18n.language}
            />
          </div>

          {notComparable && (
            <div className={CALLOUT_CLASS.warning} data-testid="eval-compare-warning">
              {notComparable === 'otherSet'
                ? t(
                    'admin.guardrails.evaluation.compare.otherSet',
                    'The two evaluations used different sample texts. Their numbers say how each did on its own texts, not which is better.'
                  )
                : t(
                    'admin.guardrails.evaluation.compare.setChanged',
                    'The sample texts changed between the two evaluations. A change in the numbers can come from the texts, not only from what was measured.'
                  )}
            </div>
          )}

          {notDone ? (
            <div className={CALLOUT_CLASS.info}>
              {t(
                'admin.guardrails.evaluation.compare.notDone',
                'Only finished evaluations can be compared. Open the evaluation that is not finished to see why.'
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="min-w-full text-sm" data-testid="eval-compare-table">
                <caption className="sr-only">
                  {t(
                    'admin.guardrails.evaluation.compare.caption',
                    'Per kind: each number before, after, and how it changed'
                  )}
                </caption>
                <colgroup span={1} />
                {COMPARED.map(measure => (
                  <colgroup key={measure.key} span={3} />
                ))}
                <thead>
                  <tr className="text-xs uppercase tracking-wide text-fg-muted">
                    <th scope="col" rowSpan={2} className="px-4 py-2 text-left font-medium">
                      {t('admin.guardrails.evaluation.table.kind', 'Kind')}
                    </th>
                    {COMPARED.map(measure => (
                      <th
                        key={measure.key}
                        scope="colgroup"
                        colSpan={3}
                        className="border-r border-line px-3 py-2 text-center font-medium"
                      >
                        {measureLabel(measure.key)}
                      </th>
                    ))}
                  </tr>
                  <tr className="text-xs text-fg-muted">
                    {COMPARED.map(measure => [
                      <th key={`${measure.key}-l`} scope="col" className="px-2 py-1 text-right">
                        {t('admin.guardrails.evaluation.compare.before', 'Before')}
                      </th>,
                      <th key={`${measure.key}-r`} scope="col" className="px-2 py-1 text-right">
                        {t('admin.guardrails.evaluation.compare.after', 'After')}
                      </th>,
                      <th
                        key={`${measure.key}-c`}
                        scope="col"
                        className="border-r border-line px-2 py-1 text-right"
                      >
                        {t('admin.guardrails.evaluation.compare.change', 'Change')}
                      </th>
                    ])}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map(row => (
                    <tr key={row.kind}>
                      <th scope="row" className="px-4 py-2 text-left font-normal text-fg">
                        {kindLabel(row.kind, t)}
                      </th>
                      {cells(row.left, row.right)}
                    </tr>
                  ))}
                </tbody>
                {totals && (
                  <tfoot>
                    <tr className="border-t border-line font-medium">
                      <th scope="row" className="px-4 py-2 text-left">
                        {t('admin.guardrails.evaluation.compare.bothCover', 'Kinds both cover')}
                      </th>
                      {cells(totals.left, totals.right)}
                    </tr>
                  </tfoot>
                )}
              </table>
              {neither.length > 0 && (
                <p className="border-t border-line px-4 py-3 text-sm text-fg-muted">
                  {t(
                    'admin.guardrails.evaluation.compare.neither',
                    'Not covered by either: {{kinds}}',
                    { kinds: neither.map(row => kindLabel(row.kind, t)).join(', ') }
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
