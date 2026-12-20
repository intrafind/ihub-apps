// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadError from '../components/AdminLoadError';
import AdminPageSkeleton from '../components/AdminPageSkeleton';
import {
  CALLOUT_CLASS,
  CHECKBOX_CLASS,
  DANGER_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
  RADIO_CLASS
} from '../components/formStyles';
import {
  deleteEvalRun,
  fetchEvalDetectors,
  fetchEvalRuns,
  fetchEvalSets,
  startEvalRun
} from '../../../api/guardrailEvalAdminApi';
import { getAdminApiErrorMessage } from '../../../api/adminApi';
import {
  RunStateBadge,
  isActiveRun,
  kindLabel,
  percent,
  setName
} from '../components/guardrails/evalUi';
import { guardrailName } from '../components/guardrails/guardrailUi';

const BUILTIN_KEY = 'builtin';

/** A radio button or a checkbox with a title and a hint under it. */
function Choice({ type, name, checked, onChange, title, hint }) {
  return (
    <label className="grid grid-cols-[auto_1fr] items-start gap-x-2 text-sm">
      <input
        type={type}
        name={name}
        className={`${type === 'radio' ? RADIO_CLASS : CHECKBOX_CLASS} mt-0.5`}
        checked={checked}
        onChange={onChange}
      />
      <span className="font-medium text-fg">{title}</span>
      <span className="col-start-2 text-xs text-fg-muted">{hint}</span>
    </label>
  );
}

/**
 * Admin → Guardrails → Evaluation (`/admin/guardrails/evaluation`, #4433):
 * measure guardrails and the built-in patterns on sample texts before they
 * warn or block real messages. Pick a set, pick what to measure, start; the
 * result page shows precision and recall per kind and the texts behind each
 * number.
 */
export default function AdminGuardrailEvaluationPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const [params] = useSearchParams();
  const [sets, setSets] = useState(null);
  const [detectors, setDetectors] = useState([]);
  const [runs, setRuns] = useState([]);
  const [runsError, setRunsError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [setId, setSetId] = useState(null);
  const [chosen, setChosen] = useState(() => {
    const guardrail = params.get('guardrail');
    return new Set(guardrail ? [`guardrail:${guardrail}`] : []);
  });
  const [starting, setStarting] = useState(false);

  // A refresh by hand can overlap a poll: only the newest request may set the
  // list or its error. Each settled request counts up `polls`, which
  // schedules the next poll, so polls themselves never overlap.
  const runsRequestRef = useRef(0);
  const [polls, setPolls] = useState(0);
  const loadRuns = useCallback(async () => {
    const request = ++runsRequestRef.current;
    try {
      const { items } = await fetchEvalRuns();
      if (request !== runsRequestRef.current) return;
      setRuns(items);
      setRunsError(null);
    } catch (error) {
      if (request !== runsRequestRef.current) return;
      // The list of runs is a help; starting a run works without it.
      setRunsError(getAdminApiErrorMessage(error));
    } finally {
      if (request === runsRequestRef.current) setPolls(count => count + 1);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [setList, detectorList] = await Promise.all([fetchEvalSets(), fetchEvalDetectors()]);
      setSets(setList);
      setDetectors(detectorList);
      setSetId(current => {
        if (current) return current;
        const own = setList.find(set => set.language === i18n.language?.slice(0, 2));
        return (own || setList[0])?.id ?? null;
      });
      setChosen(current => {
        // Keep only what the page can measure: a guardrail with no pattern
        // detector (such as one asked for in the address) has no checkbox.
        const measurable = new Set([
          ...(detectorList.some(item => item.type === 'builtin') ? [BUILTIN_KEY] : []),
          ...detectorList
            .filter(item => item.kind === 'guardrail')
            .map(item => `guardrail:${item.guardrailId}`),
          ...detectorList
            .filter(item => item.type === 'entities')
            .map(item => `entities:${item.model}`)
        ]);
        const kept = new Set([...current].filter(key => measurable.has(key)));
        if (kept.size > 0) return kept.size === current.size ? current : kept;
        const first = detectorList.find(item => item.kind === 'guardrail');
        return new Set([first ? `guardrail:${first.guardrailId}` : BUILTIN_KEY]);
      });
      setLoadError(null);
    } catch (error) {
      setLoadError(getAdminApiErrorMessage(error));
    }
    void loadRuns();
  }, [i18n.language, loadRuns]);

  useEffect(() => {
    void load();
  }, [load]);

  // Refresh the list while a run is going, 2 seconds after the last answer.
  useEffect(() => {
    if (!runs.some(isActiveRun)) return undefined;
    const timer = setTimeout(loadRuns, 2000);
    return () => clearTimeout(timer);
  }, [runs, polls, loadRuns]);

  const guardrailItems = detectors.filter(item => item.kind === 'guardrail');
  const builtin = detectors.find(item => item.type === 'builtin');
  const entityModels = detectors.filter(item => item.type === 'entities');
  const setsById = useMemo(() => new Map((sets || []).map(set => [set.id, set])), [sets]);

  const toggle = key =>
    setChosen(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const start = async () => {
    const request = {
      setId,
      detectors: [...chosen].map(key => {
        if (key === BUILTIN_KEY) {
          return { kind: 'detector', type: 'builtin', patterns: builtin?.patterns || [] };
        }
        if (key.startsWith('entities:')) {
          return { kind: 'detector', type: 'entities', model: key.slice('entities:'.length) };
        }
        return { kind: 'guardrail', guardrailId: key.slice('guardrail:'.length) };
      })
    };
    setStarting(true);
    try {
      const run = await startEvalRun(request);
      announce(t('admin.guardrails.evaluation.started', 'Evaluation started.'));
      navigate(`/admin/guardrails/evaluation/runs/${encodeURIComponent(run.id)}`);
    } catch (error) {
      const text = getAdminApiErrorMessage(error);
      setNotice({ type: 'error', text });
      announce(text);
      setStarting(false);
    }
  };

  const remove = async run => {
    try {
      await deleteEvalRun(run.id);
      setNotice({
        type: 'success',
        text: t('admin.guardrails.evaluation.deleted', 'Run deleted.')
      });
      announce(t('admin.guardrails.evaluation.deleted', 'Run deleted.'));
    } catch (error) {
      const text = getAdminApiErrorMessage(error);
      setNotice({ type: 'error', text });
      announce(text);
    }
    await loadRuns();
  };

  const nameOfDetector = detector => {
    if (detector.snapshot?.type === 'guardrail') {
      const item = guardrailItems.find(g => g.guardrailId === detector.snapshot.guardrailId);
      return item
        ? guardrailName({ id: item.guardrailId, name: item.name }, i18n.language)
        : detector.snapshot.guardrailId;
    }
    if (detector.snapshot?.type === 'entities') {
      return detector.snapshot.name || detector.snapshot.model;
    }
    return t('admin.guardrails.evaluation.builtinShort', 'Built-in patterns');
  };

  return (
    <div
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8"
      data-testid="admin-guardrail-evaluation"
    >
      <nav aria-label={t('admin.docs.breadcrumb', 'Breadcrumb')} className="mb-2 text-sm">
        <Link to="/admin/guardrails" className="text-fg-muted hover:underline">
          {t('admin.nav.guardrails', 'Guardrails')}
        </Link>
      </nav>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg-strong">
          {t('admin.guardrails.evaluation.title', 'Evaluation')}
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-fg-muted">
          {t(
            'admin.guardrails.evaluation.subtitle',
            'Measure a guardrail on sample texts before it warns or blocks: how much it finds (recall) and how often it is right (precision). The sample texts are made up; nothing of a real chat is used.'
          )}
        </p>
      </div>

      {notice && (
        <div
          className={`${notice.type === 'error' ? CALLOUT_CLASS.danger : CALLOUT_CLASS.success} mb-6`}
        >
          {notice.text}
        </div>
      )}

      {loadError ? (
        <AdminLoadError
          framed={false}
          title={t('admin.guardrails.evaluation.loadError', 'The evaluation could not be loaded')}
          message={loadError}
          action={{ label: t('common.retry', 'Retry'), onClick: load }}
        />
      ) : sets === null ? (
        <AdminPageSkeleton rows={3} hasHeader={false} />
      ) : (
        <div className="space-y-8">
          <section
            className="rounded-lg border border-line bg-surface p-4 sm:p-6"
            aria-labelledby="eval-new-run"
          >
            <h2 id="eval-new-run" className="text-lg font-semibold text-fg-strong">
              {t('admin.guardrails.evaluation.newRun', 'New evaluation')}
            </h2>
            <div className="mt-4 grid gap-6 md:grid-cols-2">
              <fieldset>
                <legend className="text-sm font-medium text-fg-strong">
                  {t('admin.guardrails.evaluation.pickSet', 'Sample texts')}
                </legend>
                <div className="mt-2 space-y-2">
                  {sets.map(set => (
                    <Choice
                      key={set.id}
                      type="radio"
                      name="eval-set"
                      checked={setId === set.id}
                      onChange={() => setSetId(set.id)}
                      title={setName(set, i18n.language)}
                      hint={t('admin.guardrails.evaluation.setFacts', {
                        count: set.entries,
                        defaultValue: '{{count}} texts'
                      })}
                    />
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend className="text-sm font-medium text-fg-strong">
                  {t('admin.guardrails.evaluation.pickDetectors', 'What to measure')}
                </legend>
                <div className="mt-2 space-y-2">
                  {guardrailItems.map(item => {
                    const key = `guardrail:${item.guardrailId}`;
                    return (
                      <Choice
                        key={key}
                        type="checkbox"
                        checked={chosen.has(key)}
                        onChange={() => toggle(key)}
                        title={guardrailName(
                          { id: item.guardrailId, name: item.name },
                          i18n.language
                        )}
                        hint={item.kinds.map(kind => kindLabel(kind, t)).join(', ')}
                      />
                    );
                  })}
                  {entityModels.map(item => {
                    const key = `entities:${item.model}`;
                    return (
                      <Choice
                        key={key}
                        type="checkbox"
                        checked={chosen.has(key)}
                        onChange={() => toggle(key)}
                        title={t(
                          item.service
                            ? 'admin.guardrails.evaluation.entityService'
                            : 'admin.guardrails.evaluation.entityModel',
                          item.service ? 'NER service "{{name}}"' : 'Entity model "{{name}}"',
                          { name: item.name }
                        )}
                        hint={[
                          item.kinds.map(kind => kindLabel(kind, t)).join(', '),
                          item.licence?.model
                            ? t('admin.guardrails.evaluation.licence', 'Licence: {{licence}}', {
                                licence: item.licence.model
                              })
                            : null
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      />
                    );
                  })}
                  {builtin && (
                    <Choice
                      type="checkbox"
                      checked={chosen.has(BUILTIN_KEY)}
                      onChange={() => toggle(BUILTIN_KEY)}
                      title={t('admin.guardrails.evaluation.allBuiltin', 'All built-in patterns')}
                      hint={t(
                        'admin.guardrails.evaluation.allBuiltinHint',
                        'For comparison: every pattern iHub ships, without your own words or patterns.'
                      )}
                    />
                  )}
                </div>
                <p className="mt-2 text-xs text-fg-muted">
                  {t(
                    'admin.guardrails.evaluation.secretsHint',
                    'Keys and passwords of this installation are never measured: the sample texts cannot hold them.'
                  )}
                </p>
              </fieldset>
            </div>
            <div className="mt-6">
              <button
                type="button"
                className={PRIMARY_BUTTON_CLASS}
                disabled={!setId || chosen.size === 0 || starting}
                onClick={start}
              >
                <Icon name="play" size="sm" />
                {t('admin.guardrails.evaluation.start', 'Start evaluation')}
              </button>
            </div>
          </section>

          <section aria-labelledby="eval-runs">
            <h2 id="eval-runs" className="text-lg font-semibold text-fg-strong">
              {t('admin.guardrails.evaluation.runs', 'Evaluations')}
            </h2>
            {runsError && (
              <div className={`${CALLOUT_CLASS.danger} mt-2 flex flex-wrap items-center gap-3`}>
                <span>
                  {t(
                    'admin.guardrails.evaluation.runsError',
                    'The evaluations could not be loaded: {{error}}',
                    { error: runsError }
                  )}
                </span>
                <button type="button" className="underline hover:no-underline" onClick={loadRuns}>
                  {t('admin.guardrails.evaluation.retry', 'Try again')}
                </button>
              </div>
            )}
            {runsError ? null : runs.length === 0 ? (
              <p className="mt-2 text-sm text-fg-muted">
                {t('admin.guardrails.evaluation.noRuns', 'Nothing evaluated yet.')}
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-line rounded-lg border border-line bg-surface">
                {runs.map(run => (
                  <li
                    key={run.id}
                    className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between"
                    data-testid="eval-run-row"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/admin/guardrails/evaluation/runs/${encodeURIComponent(run.id)}`}
                          className="font-medium text-fg-strong hover:underline"
                        >
                          {run.detectors.map(nameOfDetector).join(', ')}
                        </Link>
                        <RunStateBadge state={run.state} />
                      </div>
                      <p className="mt-1 text-xs text-fg-muted">
                        {setName(setsById.get(run.setId), i18n.language) || run.setId}
                        {' · '}
                        {new Date(run.createdAt).toLocaleString(i18n.language)}
                        {run.detectors[0]?.overall &&
                          ` · ${t(
                            'admin.guardrails.evaluation.badge.numbers',
                            'Precision {{precision}}, recall {{recall}}',
                            {
                              precision: percent(run.detectors[0].overall.precision, t),
                              recall: percent(run.detectors[0].overall.recall, t)
                            }
                          )}`}
                      </p>
                    </div>
                    {!isActiveRun(run) && (
                      <button
                        type="button"
                        className={DANGER_BUTTON_CLASS}
                        onClick={() => remove(run)}
                        aria-label={t('admin.guardrails.evaluation.deleteRun', 'Delete this run')}
                      >
                        <Icon name="trash" size="sm" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="eval-sets">
            <h2 id="eval-sets" className="text-lg font-semibold text-fg-strong">
              {t('admin.guardrails.evaluation.sets', 'Sample texts')}
            </h2>
            <ul className="mt-3 grid gap-3 md:grid-cols-2">
              {sets.map(set => (
                <li
                  key={set.id}
                  className="rounded-lg border border-line bg-surface p-4"
                  data-testid="eval-set"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg-strong">
                      {setName(set, i18n.language)}
                    </span>
                    {set.shipped && (
                      <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-fg-muted">
                        {t('admin.guardrails.evaluation.shipped', 'Shipped')}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-fg-muted">
                    {t('admin.guardrails.evaluation.setFacts', {
                      count: set.entries,
                      defaultValue: '{{count}} texts'
                    })}
                  </p>
                  <p className="mt-2 text-xs text-fg-muted">
                    {Object.entries(set.kinds || {})
                      .map(([kind, count]) => `${kindLabel(kind, t)}: ${count}`)
                      .join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-fg-muted">
              <Link to="/admin/docs/guardrails-evaluation.md" className="underline">
                {t('admin.guardrails.evaluation.howToRead', 'How to read the numbers')}
              </Link>
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
