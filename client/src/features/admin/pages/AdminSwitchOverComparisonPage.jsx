// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import {
  CALLOUT_CLASS,
  DANGER_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import ComparedQuestion from '../components/switch-over/ComparedQuestion';
import {
  JobProgress,
  SWITCH_OVER_PATH,
  StateBadge,
  SwitchOverGate,
  formatDate,
  isActive,
  switchOverError,
  switchOverHref,
  useLiveData
} from '../components/switch-over/switchOverUi';
import {
  cancelComparison,
  deleteComparison,
  fetchComparison,
  fetchSwitchOver,
  rateAnswers,
  revealComparison
} from '../../../api/switchOversAdminApi';

/** The counts of one judge, people or a model, about iHub's answers. */
function Tally({ label, verdicts, note }) {
  const { t } = useTranslation();
  return (
    <div>
      <h3 className="text-sm font-medium text-fg">{label}</h3>
      <dl className="mt-1 grid grid-cols-3 gap-2">
        {['better', 'same', 'worse'].map(verdict => (
          <div key={verdict} className="flex flex-col-reverse justify-end">
            <dt className="text-sm text-fg-muted">{t(`admin.switchOver.verdict.${verdict}`)}</dt>
            <dd className="text-2xl font-semibold text-fg-strong">{verdicts[verdict]}</dd>
          </div>
        ))}
      </dl>
      {note && <p className="mt-1 text-sm text-fg-muted">{note}</p>}
    </div>
  );
}

function Result({ comparison }) {
  const { t } = useTranslation();
  const { counts, people, judge } = comparison;
  const unrated = comparison.questions.filter(({ counted, rating }) => counted && !rating).length;
  return (
    <section
      aria-labelledby="switch-over-result"
      className="rounded-lg border border-line bg-surface p-4"
      data-testid="switch-over-result"
    >
      <h2
        id="switch-over-result"
        tabIndex={-1}
        className="text-lg font-semibold text-fg-strong focus:outline-hidden"
      >
        {t('admin.switchOver.compare.result')}
      </h2>
      <div className="mt-3 grid gap-6 sm:grid-cols-2">
        {people ? (
          <Tally
            label={t('admin.switchOver.compare.byPeople', { count: counts.rated })}
            verdicts={people}
            note={unrated > 0 && t('admin.switchOver.compare.unrated', { count: unrated })}
          />
        ) : (
          <p className="text-sm text-fg-muted">{t('admin.switchOver.compare.nobodyRated')}</p>
        )}
        {judge && <Tally label={t('admin.switchOver.compare.byModel')} verdicts={judge} />}
      </div>
      <p className="mt-3 text-sm text-fg-muted">{t('admin.switchOver.compare.resultHint')}</p>
    </section>
  );
}

function Comparison() {
  const { switchOverId, comparisonId } = useParams();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const read = useCallback(
    () => fetchComparison(switchOverId, comparisonId),
    [switchOverId, comparisonId]
  );
  const { data: comparison, error, reload, replace } = useLiveData(read, isActive);
  const [productName, setProductName] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [dialog, setDialog] = useState(null);
  const headingsRef = useRef(new Map());
  const [focusNext, setFocusNext] = useState(null);

  useEffect(() => {
    fetchSwitchOver(switchOverId)
      .then(run => setProductName(run.productName))
      .catch(() => {});
  }, [switchOverId]);

  const active = isActive(comparison);
  const wasActiveRef = useRef(false);
  useEffect(() => {
    if (wasActiveRef.current && comparison && !active) {
      announce(t('admin.switchOver.compare.ended'));
    }
    wasActiveRef.current = active;
  }, [active, comparison, announce, t]);

  // Rated: go on with the next question, or with the result once there is one.
  useEffect(() => {
    if (focusNext === null) return;
    const target =
      focusNext === 'result'
        ? document.getElementById('switch-over-result')
        : headingsRef.current.get(focusNext);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    setFocusNext(null);
  }, [focusNext]);

  if (!comparison) {
    return error ? (
      <AdminLoadError
        title={t('admin.switchOver.compare.loadError')}
        message={switchOverError(error, t, i18n.language)}
        onRetry={reload}
      />
    ) : (
      <AdminPageSkeleton rows={4} />
    );
  }

  const { counts, questions } = comparison;
  // Not every blind question can be rated: an answer may be incomplete.
  const unrated = questions.filter(({ blind, counted }) => blind && counted);
  // While it runs, answers that are still to come may have to be rated blind too.
  const isOpen = comparison.revealed || (!active && !questions.some(({ blind }) => blind));
  const ratable = questions.filter(({ counted }) => counted).length;

  const act = async work => {
    setBusy(true);
    setActionError(null);
    try {
      await work();
      return true;
    } catch (failure) {
      const text = switchOverError(failure, t, i18n.language);
      setActionError(text);
      announce(text);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const rate = (n, better) =>
    act(async () => {
      const next = await rateAnswers(switchOverId, comparisonId, { question: n, better });
      replace(next);
      const left = next.questions.filter(({ blind, counted }) => blind && counted);
      announce(t('admin.switchOver.compare.ratedLeft', { count: left.length }));
      const following = left.find(question => question.n > n) || left[0];
      if (following) setFocusNext(following.n);
      else if (!isActive(next)) setFocusNext('result');
    });

  const confirm = () =>
    act(async () => {
      if (dialog === 'delete') {
        await deleteComparison(switchOverId, comparisonId);
        navigate(switchOverHref(switchOverId));
        return;
      }
      replace(await revealComparison(switchOverId, comparisonId));
      setDialog(null);
      setFocusNext('result');
    });

  return (
    <div
      className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-switch-over-comparison"
    >
      <header>
        <AdminBreadcrumb
          crumbs={[
            { label: t('admin.switchOver.title'), href: SWITCH_OVER_PATH },
            {
              label: productName || t('admin.switchOver.run.crumb'),
              href: switchOverHref(switchOverId)
            },
            { label: t('admin.switchOver.start.crumb') }
          ]}
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-fg-strong wrap-anywhere">
              {t('admin.switchOver.compare.title', {
                name: comparison.assistantName || t('admin.switchOver.noName')
              })}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              {formatDate(comparison.createdAt, i18n.language)}
              <StateBadge state={comparison.state} />
              <Link
                to={`/admin/apps/${encodeURIComponent(comparison.appId)}`}
                className="text-link underline-offset-2 hover:underline"
              >
                {t('admin.switchOver.assistants.openApp')}
              </Link>
            </p>
          </div>
          {active ? (
            <button
              type="button"
              className={`${SECONDARY_BUTTON_CLASS} shrink-0`}
              disabled={busy || comparison.cancelRequested}
              onClick={() =>
                act(async () => replace(await cancelComparison(switchOverId, comparisonId)))
              }
            >
              {t('admin.switchOver.compare.stop')}
            </button>
          ) : (
            <button
              type="button"
              className={`${DANGER_BUTTON_CLASS} shrink-0`}
              onClick={() => setDialog('delete')}
            >
              {t('common.delete')}
            </button>
          )}
        </div>
      </header>

      {active && (
        <JobProgress
          job={comparison}
          label={t('admin.switchOver.compare.progress')}
          text={t('admin.switchOver.compare.progressText', comparison.progress)}
        />
      )}
      {(actionError || error) && !dialog && (
        <div className={CALLOUT_CLASS.danger}>
          {actionError || switchOverError(error, t, i18n.language)}
        </div>
      )}
      {['failed', 'interrupted', 'cancelled'].includes(comparison.state) && (
        <div className={CALLOUT_CLASS.warning}>
          {t(`admin.switchOver.compare.stopped.${comparison.state}`)}
        </div>
      )}
      {counts.failed > 0 && (
        <div className={CALLOUT_CLASS.warning}>
          {t('admin.switchOver.compare.failedCount', { count: counts.failed })}
        </div>
      )}

      {counts.incomplete > 0 && (
        <div className={CALLOUT_CLASS.info}>
          {t('admin.switchOver.compare.incompleteCount', { count: counts.incomplete })}
        </div>
      )}

      {isOpen && ratable > 0 && <Result comparison={comparison} />}
      {!isOpen && (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-fg-strong">
              {t('admin.switchOver.compare.rated', { rated: counts.rated, total: ratable })}
            </p>
            <p className="text-sm text-fg-muted">{t('admin.switchOver.compare.howTo')}</p>
          </div>
          {!active && (
            <button
              type="button"
              className={`${counts.rated > 0 ? PRIMARY_BUTTON_CLASS : SECONDARY_BUTTON_CLASS} shrink-0`}
              onClick={() => setDialog('reveal')}
            >
              {t('admin.switchOver.compare.reveal')}
            </button>
          )}
        </div>
      )}

      <ol className="space-y-4">
        {questions.map(question => (
          <ComparedQuestion
            key={question.n}
            question={question}
            total={questions.length}
            isOpen={isOpen}
            ended={!active}
            judged={Boolean(comparison.judgeModelId)}
            productName={productName}
            busy={busy}
            onRate={better => rate(question.n, better)}
            headingRef={element => {
              headingsRef.current.set(question.n, element);
            }}
          />
        ))}
      </ol>

      <ConfirmDialog
        isOpen={Boolean(dialog)}
        title={t(`admin.switchOver.compare.${dialog || 'reveal'}Title`)}
        message={t(`admin.switchOver.compare.${dialog || 'reveal'}Message`, {
          count: unrated.length
        })}
        irreversible={dialog === 'delete'}
        danger={dialog === 'delete'}
        confirmLabel={
          dialog === 'delete' ? t('common.delete') : t('admin.switchOver.compare.reveal')
        }
        busy={busy}
        error={actionError}
        onConfirm={confirm}
        onDeny={() => {
          setDialog(null);
          setActionError(null);
        }}
      />
    </div>
  );
}

/** One comparison (`/admin/switch-over/:switchOverId/comparisons/:comparisonId`). */
export default function AdminSwitchOverComparisonPage() {
  return (
    <SwitchOverGate>
      <Comparison />
    </SwitchOverGate>
  );
}
