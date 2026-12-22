// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AdminLoadGate from '../components/AdminLoadGate';
import AdminSaveBar from '../components/AdminSaveBar';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import ModelsTabsHeader from '../components/ModelsTabsHeader';
import LinesTextarea from '../components/LinesTextarea';
import GroupMultiSelect from '../components/GroupMultiSelect';
import RoutingReviewersEditor, {
  reviewerEntryComplete
} from '../components/RoutingReviewersEditor';
import Switch from '../../../shared/components/Switch';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import { emptyRoute, routeIdFrom, setLocalized, toggleIn } from '../utils/modelRoutingForm';

const CARD = 'rounded-lg border border-border bg-surface p-5 shadow-xs';
const CARD_TITLE = 'text-base font-semibold text-fg';
const CARD_TEXT = 'mt-1 text-sm text-fg-muted';
const MODES = ['off', 'observe', 'route', 'enforce'];
const MANUAL_SELECTION = ['block', 'reroute', 'warn'];
const FAILOVER_MODES = ['off', 'ask', 'auto'];

/** One card of the page, named by its heading. */
function Card({ title, description, children, testId }) {
  return (
    <section className={CARD} data-testid={testId} aria-label={title}>
      <h2 className={CARD_TITLE}>{title}</h2>
      {description && <p className={CARD_TEXT}>{description}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

/** Checkboxes, one per model, for a list of model ids. */
function ModelChecklist({ models, value, onChange, legend, name }) {
  return (
    <fieldset>
      <legend className={LABEL_CLASS}>{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {models.map(model => (
          <label key={model.id} className="inline-flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              className={CHECKBOX_CLASS}
              name={name}
              checked={value.includes(model.id)}
              onChange={() => onChange(toggleIn(value, model.id))}
            />
            {model.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Admin → Models → Routing: how "Automatic" picks a model (#2900). The rollout,
 * which models each level can use, the kinds of request and the models meant
 * for them, the judge, what happens when a model is busy or down, and a box to
 * try a message. Levels, rules and minimum levels are edited as JSON.
 */
function AdminModelRoutingPage() {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const lang = (i18n.language || 'en').split('-')[0];
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState(null);
  const [etag, setEtag] = useState(null);
  const [models, setModels] = useState([]);
  const [groups, setGroups] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState(null);
  const [sample, setSample] = useState('');
  const [trial, setTrial] = useState(null);
  const [trialError, setTrialError] = useState(null);

  const applyView = useCallback(next => {
    setView(next);
    setDraft(structuredClone(next.config));
  }, []);

  const load = useAdminConfigLoad({
    sources: {
      routing: {
        load: async () => {
          const response = await makeAdminApiCall('/admin/model-routing');
          setEtag(response.headers?.etag || null);
          return response.data;
        },
        onLoad: applyView
      },
      models: {
        load: async () => (await makeAdminApiCall('/admin/models')).data,
        onLoad: data => setModels(Array.isArray(data?.items) ? data.items : []),
        required: false
      },
      // The groups to pick from; the group fields still take a typed name without it.
      groups: {
        load: async () => (await makeAdminApiCall('/admin/groups')).data,
        onLoad: data => setGroups(Object.values(data?.groups || {})),
        required: false
      }
    }
  });

  const chatModels = useMemo(
    () =>
      models
        .filter(model => (model.modelType || 'chat') === 'chat' && model.id !== 'auto')
        .map(model => ({ id: model.id, label: getLocalizedContent(model.name, lang) || model.id })),
    [models, lang]
  );
  const groupOptions = useMemo(
    () =>
      groups
        .filter(group => group?.id)
        .map(group => ({
          id: group.id,
          name: getLocalizedContent(group.name, lang) || group.id,
          description: getLocalizedContent(group.description, lang) || ''
        })),
    [groups, lang]
  );
  const nameOf = useCallback(
    id => chatModels.find(model => model.id === id)?.label || id,
    [chatModels]
  );

  const {
    isDirty: dirty,
    blocker,
    markSaved
  } = useUnsavedChanges(view && draft ? view.config : null, draft);

  const update = useCallback(change => {
    setDraft(current => {
      const next = structuredClone(current);
      change(next);
      return next;
    });
  }, []);

  const router = draft?.router || {};
  const routes = router.routes || [];
  const judge = router.judge || { enabled: false, modelId: null, timeoutMs: 800 };
  const failover = draft?.failover || { mode: 'ask', maxWaitSeconds: 20 };
  const candidates = router.candidates || ['*'];
  const allCandidates = candidates.includes('*');

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const response = await makeAdminApiCall('/admin/model-routing', {
        method: 'PUT',
        body: draft,
        headers: etag ? { 'If-Match': etag } : {}
      });
      setEtag(response.headers?.etag || null);
      markSaved();
      // The save replaced the stored file, so it exists and is valid now.
      applyView({ ...view, ...response.data, stored: true, valid: true });
      announce(t('admin.modelRouting.saved', 'Routing saved. It applies to the next message.'));
    } catch (error) {
      const message =
        error?.response?.data?.detail ||
        t('admin.modelRouting.saveFailed', 'The routing could not be saved.');
      setSaveError(message);
      announce(message);
    } finally {
      setSaving(false);
    }
  };

  const openJson = () => {
    setJsonText(JSON.stringify(draft, null, 2));
    setJsonError(null);
    setJsonOpen(true);
  };

  const applyJson = () => {
    try {
      const parsed = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object');
      setDraft(parsed);
      setJsonOpen(false);
    } catch {
      setJsonError(t('admin.modelRouting.json.invalid', 'This is not valid JSON.'));
    }
  };

  const tryIt = async () => {
    setTrialError(null);
    try {
      const response = await makeAdminApiCall('/admin/model-routing/_try', {
        method: 'POST',
        body: { text: sample, config: draft }
      });
      setTrial(response.data);
      announce(
        response.data?.modelId
          ? t('admin.modelRouting.try.result', {
              level: levelName(response.data.level),
              model: nameOf(response.data.modelId),
              defaultValue: 'Level {{level}}. Automatic picks {{model}}.'
            })
          : t('admin.modelRouting.try.done', 'The result is shown below.')
      );
    } catch (error) {
      setTrial(null);
      setTrialError(
        error?.response?.data?.detail ||
          t('admin.modelRouting.try.failed', 'The message could not be tried.')
      );
    }
  };

  const levelName = id =>
    getLocalizedContent(draft?.levels?.find(level => level.id === id)?.name, lang) || id;
  const statusText = status =>
    ({
      picked: t('admin.modelRouting.try.status.picked', 'Picked'),
      eligible: t('admin.modelRouting.try.status.eligible', 'Could take it'),
      not_cleared: t('admin.modelRouting.try.status.notCleared', 'Not approved for this level'),
      not_auto_selectable: t(
        'admin.modelRouting.try.status.notAutoSelectable',
        'Never picked automatically'
      ),
      not_a_candidate: t('admin.modelRouting.try.status.notCandidate', 'Not offered to Automatic'),
      disabled: t('admin.modelRouting.try.status.disabled', 'Turned off'),
      not_chat: t('admin.modelRouting.try.status.notChat', 'Not a chat model'),
      no_vision: t('admin.modelRouting.try.status.noVision', 'Cannot look at pictures')
    })[status] || status;
  const warningText = warning => {
    switch (warning.code) {
      case 'LEVEL_WITHOUT_MODEL':
        return t('admin.modelRouting.warnings.levelWithoutModel', {
          level: levelName(warning.level),
          defaultValue: 'No model is approved for {{level}}. Messages at this level are refused.'
        });
      case 'UNKNOWN_MODEL':
        return t('admin.modelRouting.warnings.unknownModel', {
          model: warning.modelId,
          where: warning.where,
          defaultValue: '{{where}} names the model {{model}}, which does not exist.'
        });
      case 'JUDGE_NOT_CLEARED':
        return t('admin.modelRouting.warnings.judgeNotCleared', {
          model: warning.modelId,
          level: levelName(warning.level),
          defaultValue:
            'The judge {{model}} is not approved for {{level}}, so it is never asked. Pick a model approved for the highest level.'
        });
      case 'EXAMPLE_MATCHES_OTHER_ROUTE':
        return t('admin.modelRouting.warnings.exampleMatchesOther', {
          route: warning.routeId,
          other: warning.matchedRouteId,
          number: warning.example + 1,
          defaultValue:
            'Example {{number}} of {{route}} matches a pattern of {{other}}, so it would go there.'
        });
      default:
        return warning.code;
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <ModelsTabsHeader />
      {load.status !== 'ready' || !draft ? (
        <AdminLoadGate load={load} resourceLabel={t('admin.modelRouting.title', 'Routing')}>
          {() => null}
        </AdminLoadGate>
      ) : (
        <div className="space-y-6" data-testid="model-routing-page">
          {view.valid === false && (
            <p className="rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm text-fg">
              {t(
                'admin.modelRouting.invalidFile',
                'The stored routing file has errors. The page shows the routing in force; saving replaces the file.'
              )}
            </p>
          )}

          {(view.warnings || []).length > 0 && (
            <section
              className="rounded-md border border-warning/40 bg-warning-subtle p-4"
              data-testid="model-routing-warnings"
            >
              <h2 className="text-sm font-semibold text-fg">
                {t('admin.modelRouting.warnings.title', 'Check these')}
              </h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-fg">
                {view.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${index}`}>{warningText(warning)}</li>
                ))}
              </ul>
            </section>
          )}

          <Card
            title={t('admin.modelRouting.rollout.title', 'Rollout')}
            description={t(
              'admin.modelRouting.rollout.description',
              'Observe counts how sensitive messages are and changes nothing. Route offers "Automatic" in the model picker. Enforce also checks a model picked by hand.'
            )}
            testId="model-routing-rollout"
          >
            <div className="max-w-xs">
              <label className={LABEL_CLASS} htmlFor="routing-mode">
                {t('admin.modelRouting.rollout.mode', 'Mode')}
              </label>
              <select
                id="routing-mode"
                className={INPUT_CLASS}
                value={draft.mode}
                onChange={event => update(next => (next.mode = event.target.value))}
              >
                {MODES.map(mode => (
                  <option key={mode} value={mode}>
                    {t(`admin.modelRouting.modes.${mode}`, mode)}
                  </option>
                ))}
              </select>
            </div>
            {Object.keys(draft.appModes || {}).length > 0 && (
              <p className={HELP_CLASS}>
                {t('admin.modelRouting.rollout.appModes', {
                  apps: Object.entries(draft.appModes)
                    .map(
                      ([appId, mode]) => `${appId}: ${t(`admin.modelRouting.modes.${mode}`, mode)}`
                    )
                    .join(', '),
                  defaultValue: 'Apps with their own mode: {{apps}}'
                })}
              </p>
            )}
          </Card>

          <Card
            title={t('admin.modelRouting.coverage.title', 'Approved models per level')}
            description={t(
              'admin.modelRouting.coverage.description',
              'The models Automatic may pick at each level, as last saved. A model is approved for a level on its own page.'
            )}
            testId="model-routing-coverage"
          >
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left text-fg-muted">
                    <th className="py-1 pr-4 font-medium">
                      {t('admin.modelRouting.coverage.level', 'Level')}
                    </th>
                    <th className="py-1 pr-4 font-medium">
                      {t('admin.modelRouting.coverage.models', 'Models')}
                    </th>
                    <th className="py-1 pr-4 font-medium">
                      {t('admin.modelRouting.coverage.tools', 'Tools')}
                    </th>
                    <th className="py-1 font-medium">
                      {t('admin.modelRouting.coverage.images', 'Pictures')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(view.coverage || []).map(row => (
                    <tr key={row.level} className="border-t border-border align-top">
                      <td className="py-2 pr-4 font-medium text-fg">{levelName(row.level)}</td>
                      <td className="py-2 pr-4 text-fg">
                        {row.models.length > 0 ? (
                          row.models.map(nameOf).join(', ')
                        ) : (
                          <span className="text-warning">
                            {t('admin.modelRouting.coverage.none', 'None: refused')}
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-fg">
                        {row.tools ? t('common.yes', 'Yes') : t('common.no', 'No')}
                      </td>
                      <td className="py-2 text-fg">
                        {row.images ? t('common.yes', 'Yes') : t('common.no', 'No')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card
            title={t('admin.modelRouting.routes.title', 'Kinds of request')}
            description={t(
              'admin.modelRouting.routes.description',
              'Automatic prefers the models of the first kind a message matches. Patterns are checked first; the judge decides when none matches. Everything else uses the default models.'
            )}
            testId="model-routing-routes"
          >
            {chatModels.length > 0 && (
              <div>
                <Switch
                  checked={allCandidates}
                  onChange={checked =>
                    update(next => {
                      next.router = {
                        ...(next.router || {}),
                        candidates: checked ? ['*'] : chatModels.map(model => model.id)
                      };
                    })
                  }
                  label={t('admin.modelRouting.routes.allModels', 'Automatic may pick any model')}
                  description={t(
                    'admin.modelRouting.routes.allModelsHint',
                    'Turn off to choose the models Automatic may pick.'
                  )}
                />
                {!allCandidates && (
                  <div className="mt-3">
                    <ModelChecklist
                      models={chatModels}
                      value={candidates}
                      name="routing-candidates"
                      legend={t(
                        'admin.modelRouting.routes.candidates',
                        'Models Automatic may pick'
                      )}
                      onChange={value =>
                        update(
                          next => (next.router = { ...(next.router || {}), candidates: value })
                        )
                      }
                    />
                  </div>
                )}
              </div>
            )}

            {routes.map((route, index) => (
              <div
                key={route.id}
                className="rounded-md border border-border p-4"
                data-testid={`model-routing-route-${route.id}`}
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className={LABEL_CLASS} htmlFor={`route-name-${index}`}>
                      {t('admin.modelRouting.routes.name', 'Name')}
                    </label>
                    <input
                      id={`route-name-${index}`}
                      className={INPUT_CLASS}
                      value={getLocalizedContent(route.name, lang) || ''}
                      onChange={event =>
                        update(next => {
                          next.router.routes[index].name = setLocalized(
                            route.name,
                            lang,
                            event.target.value
                          );
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS} htmlFor={`route-description-${index}`}>
                      {t('admin.modelRouting.routes.descriptionLabel', 'What belongs here')}
                    </label>
                    <input
                      id={`route-description-${index}`}
                      className={INPUT_CLASS}
                      value={getLocalizedContent(route.description, lang) || ''}
                      onChange={event =>
                        update(next => {
                          next.router.routes[index].description = setLocalized(
                            route.description,
                            lang,
                            event.target.value
                          );
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS} htmlFor={`route-patterns-${index}`}>
                      {t('admin.modelRouting.routes.patterns', 'Patterns, one per line')}
                    </label>
                    <LinesTextarea
                      id={`route-patterns-${index}`}
                      rows={3}
                      className={MONO_INPUT_CLASS}
                      lines={route.patterns}
                      onLines={lines =>
                        update(next => {
                          next.router.routes[index].patterns = lines;
                        })
                      }
                    />
                    <p className={HELP_CLASS}>
                      {t(
                        'admin.modelRouting.routes.patternsHint',
                        'Regular expressions, not case-sensitive. Example: \\bsql\\b'
                      )}
                    </p>
                  </div>
                  <div>
                    <label className={LABEL_CLASS} htmlFor={`route-examples-${index}`}>
                      {t('admin.modelRouting.routes.examples', 'Example messages, one per line')}
                    </label>
                    <LinesTextarea
                      id={`route-examples-${index}`}
                      rows={3}
                      className={INPUT_CLASS}
                      lines={route.examples}
                      onLines={lines =>
                        update(next => {
                          next.router.routes[index].examples = lines;
                        })
                      }
                    />
                    <p className={HELP_CLASS}>
                      {t('admin.modelRouting.routes.examplesHint', 'They help the judge decide.')}
                    </p>
                  </div>
                </div>
                <div className="mt-4">
                  <ModelChecklist
                    models={chatModels}
                    value={route.models || []}
                    name={`route-models-${index}`}
                    legend={t(
                      'admin.modelRouting.routes.models',
                      'Preferred models, in this order'
                    )}
                    onChange={value =>
                      update(next => {
                        next.router.routes[index].models = value;
                      })
                    }
                  />
                </div>
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    className={SECONDARY_BUTTON_CLASS}
                    onClick={() => update(next => next.router.routes.splice(index, 1))}
                  >
                    {t('admin.modelRouting.routes.remove', 'Remove')}
                  </button>
                </div>
              </div>
            ))}

            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              onClick={() =>
                update(next => {
                  const existing = (next.router?.routes || []).map(route => route.id);
                  next.router = {
                    ...(next.router || {}),
                    routes: [
                      ...(next.router?.routes || []),
                      emptyRoute(
                        routeIdFrom(t('admin.modelRouting.routes.newName', 'New kind'), existing),
                        lang,
                        t('admin.modelRouting.routes.newName', 'New kind')
                      )
                    ]
                  };
                })
              }
            >
              {t('admin.modelRouting.routes.add', 'Add a kind of request')}
            </button>

            <ModelChecklist
              models={chatModels}
              value={router.defaultRoute?.models || []}
              name="routing-default-models"
              legend={t(
                'admin.modelRouting.routes.defaultModels',
                'Default models, for everything else'
              )}
              onChange={value =>
                update(next => {
                  next.router = { ...(next.router || {}), defaultRoute: { models: value } };
                })
              }
            />
          </Card>

          <Card
            title={t('admin.modelRouting.judge.title', 'Judge')}
            description={t(
              'admin.modelRouting.judge.description',
              'A small model reads the message when no pattern matches and names its kind. It must be approved for the highest level, because it reads every message.'
            )}
            testId="model-routing-judge"
          >
            <Switch
              checked={judge.enabled === true}
              onChange={checked =>
                update(next => {
                  next.router = {
                    ...(next.router || {}),
                    judge: { ...judge, enabled: checked }
                  };
                })
              }
              label={t('admin.modelRouting.judge.enabled', 'Ask the judge')}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLASS} htmlFor="judge-model">
                  {t('admin.modelRouting.judge.model', 'Judge model')}
                </label>
                <select
                  id="judge-model"
                  className={INPUT_CLASS}
                  value={judge.modelId || ''}
                  onChange={event =>
                    update(next => {
                      next.router = {
                        ...(next.router || {}),
                        judge: { ...judge, modelId: event.target.value || null }
                      };
                    })
                  }
                >
                  <option value="">{t('admin.modelRouting.judge.none', 'None')}</option>
                  {chatModels.map(model => (
                    <option key={model.id} value={model.id}>
                      {model.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL_CLASS} htmlFor="judge-timeout">
                  {t('admin.modelRouting.judge.timeout', 'Wait at most (milliseconds)')}
                </label>
                <input
                  id="judge-timeout"
                  type="number"
                  min={100}
                  className={INPUT_CLASS}
                  value={judge.timeoutMs ?? 800}
                  onChange={event =>
                    update(next => {
                      next.router = {
                        ...(next.router || {}),
                        judge: { ...judge, timeoutMs: Number(event.target.value) || 800 }
                      };
                    })
                  }
                />
              </div>
            </div>
          </Card>

          <Card
            title={t('admin.modelRouting.manual.title', 'Models picked by hand')}
            description={t(
              'admin.modelRouting.manual.description',
              'In Enforce mode, a model picked by hand must be approved for the chat. Say what happens when it is not.'
            )}
            testId="model-routing-manual"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLASS} htmlFor="routing-manual-selection">
                  {t('admin.modelRouting.manual.selection', 'When the model is not approved')}
                </label>
                <select
                  id="routing-manual-selection"
                  className={INPUT_CLASS}
                  value={draft.manualSelection || 'block'}
                  onChange={event => update(next => (next.manualSelection = event.target.value))}
                >
                  {MANUAL_SELECTION.map(choice => (
                    <option key={choice} value={choice}>
                      {t(`admin.modelRouting.manual.choices.${choice}`, choice)}
                    </option>
                  ))}
                </select>
              </div>
              {draft.manualSelection === 'warn' && (
                <div>
                  <label className={LABEL_CLASS} htmlFor="routing-warn-up-to">
                    {t('admin.modelRouting.manual.warnUpTo', 'Ask up to this level, block above')}
                  </label>
                  <select
                    id="routing-warn-up-to"
                    className={INPUT_CLASS}
                    value={draft.warnUpToLevel || draft.levels?.[1]?.id || ''}
                    onChange={event => update(next => (next.warnUpToLevel = event.target.value))}
                  >
                    {(draft.levels || []).map(level => (
                      <option key={level.id} value={level.id}>
                        {levelName(level.id)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div>
              <GroupMultiSelect
                id="routing-override-groups"
                label={t('admin.modelRouting.manual.overrideGroups', 'Groups that may send anyway')}
                value={draft.override?.groups || []}
                onChange={overrideGroups =>
                  update(next => {
                    next.override = { ...(next.override || {}), groups: overrideGroups };
                  })
                }
                availableGroups={groupOptions}
                commitOnBlur
              />
              <p className={HELP_CLASS}>
                {t(
                  'admin.modelRouting.manual.overrideHelp',
                  'Experts in these groups may send to a model that is not approved. Each time is stored with the message and in the audit log.'
                )}
              </p>
            </div>
            <Switch
              checked={draft.override?.reasonRequired !== false}
              onChange={checked =>
                update(next => {
                  next.override = { ...(next.override || {}), reasonRequired: checked };
                })
              }
              label={t('admin.modelRouting.manual.reasonRequired', 'Ask experts for a reason')}
            />
            <Switch
              checked={draft.review?.enabled !== false}
              onChange={checked =>
                update(next => {
                  next.review = { ...(next.review || {}), enabled: checked };
                })
              }
              label={t('admin.modelRouting.manual.reviewEnabled', 'People may ask for approval')}
            />
            <p className={HELP_CLASS}>
              {t(
                'admin.modelRouting.manual.reviewHelp',
                'A blocked person can share the chat and ask for the model to be approved for that chat. Administrators and the reviewer groups below decide. You find the requests under Approval requests.'
              )}
            </p>
            {draft.review?.enabled !== false && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={LABEL_CLASS} htmlFor="routing-review-approval-days">
                    {t('admin.modelRouting.manual.approvalDays', 'An approval lasts (days)')}
                  </label>
                  <input
                    id="routing-review-approval-days"
                    type="number"
                    min={1}
                    max={90}
                    className={INPUT_CLASS}
                    value={draft.review?.approvalDays ?? 7}
                    onChange={event =>
                      update(next => {
                        next.review = {
                          ...(next.review || {}),
                          approvalDays: Number(event.target.value) || 1
                        };
                      })
                    }
                  />
                </div>
                <div>
                  <label className={LABEL_CLASS} htmlFor="routing-review-retention-days">
                    {t(
                      'admin.modelRouting.manual.retentionDays',
                      'Keep the shared chat after the decision (days)'
                    )}
                  </label>
                  <input
                    id="routing-review-retention-days"
                    type="number"
                    min={1}
                    max={365}
                    className={INPUT_CLASS}
                    value={draft.review?.retentionDays ?? 30}
                    onChange={event =>
                      update(next => {
                        next.review = {
                          ...(next.review || {}),
                          retentionDays: Number(event.target.value) || 1
                        };
                      })
                    }
                  />
                </div>
              </div>
            )}
            {draft.review?.enabled !== false && (
              <RoutingReviewersEditor
                reviewers={draft.review?.reviewers || []}
                levels={draft.levels || []}
                levelName={levelName}
                availableGroups={groupOptions}
                onChange={reviewers =>
                  update(next => {
                    next.review = { ...(next.review || {}), reviewers };
                  })
                }
              />
            )}
          </Card>

          <Card
            title={t('admin.modelRouting.failover.title', 'When a model is busy or down')}
            description={t(
              'admin.modelRouting.failover.description',
              'Another model approved for at least the same level can answer. An internal model never fails over to an external one.'
            )}
            testId="model-routing-failover"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLASS} htmlFor="failover-mode">
                  {t('admin.modelRouting.failover.mode', 'For a model the user picked')}
                </label>
                <select
                  id="failover-mode"
                  className={INPUT_CLASS}
                  value={failover.mode || 'ask'}
                  onChange={event =>
                    update(next => (next.failover = { ...failover, mode: event.target.value }))
                  }
                >
                  {FAILOVER_MODES.map(mode => (
                    <option key={mode} value={mode}>
                      {t(`admin.modelRouting.failover.modes.${mode}`, mode)}
                    </option>
                  ))}
                </select>
                <p className={HELP_CLASS}>
                  {t(
                    'admin.modelRouting.failover.modeHint',
                    'Automatic always switches on its own. Off turns failover off for Automatic too.'
                  )}
                </p>
              </div>
              <div>
                <label className={LABEL_CLASS} htmlFor="failover-wait">
                  {t(
                    'admin.modelRouting.failover.maxWait',
                    'Wait at most (seconds) before switching'
                  )}
                </label>
                <input
                  id="failover-wait"
                  type="number"
                  min={0}
                  className={INPUT_CLASS}
                  value={failover.maxWaitSeconds ?? 20}
                  onChange={event =>
                    update(
                      next =>
                        (next.failover = {
                          ...failover,
                          maxWaitSeconds: Math.max(0, Number(event.target.value) || 0)
                        })
                    )
                  }
                />
              </div>
            </div>
          </Card>

          <Card
            title={t('admin.modelRouting.try.title', 'Try a message')}
            description={t(
              'admin.modelRouting.try.description',
              'See what Automatic would do with your changes, before you save them. No model is asked and nothing is kept.'
            )}
            testId="model-routing-try"
          >
            <label className={LABEL_CLASS} htmlFor="routing-sample">
              {t('admin.modelRouting.try.label', 'Message')}
            </label>
            <textarea
              id="routing-sample"
              rows={3}
              className={INPUT_CLASS}
              value={sample}
              onChange={event => setSample(event.target.value)}
            />
            <div>
              <button
                type="button"
                className={PRIMARY_BUTTON_CLASS}
                disabled={!sample.trim()}
                onClick={tryIt}
              >
                {t('admin.modelRouting.try.run', 'Try it')}
              </button>
            </div>
            {trialError && <p className="text-sm text-danger">{trialError}</p>}
            {trial && (
              <div className="space-y-3 text-sm text-fg" data-testid="model-routing-trial">
                <p>
                  {trial.modelId
                    ? t('admin.modelRouting.try.result', {
                        level: levelName(trial.level),
                        model: nameOf(trial.modelId),
                        defaultValue: 'Level {{level}}. Automatic picks {{model}}.'
                      })
                    : t('admin.modelRouting.try.refused', {
                        level: levelName(trial.level),
                        defaultValue: 'Level {{level}}. No approved model can take it: refused.'
                      })}
                  {trial.route?.id &&
                    ` ${t('admin.modelRouting.try.route', {
                      route:
                        getLocalizedContent(
                          routes.find(route => route.id === trial.route.id)?.name,
                          lang
                        ) || trial.route.id,
                      defaultValue: 'Kind of request: {{route}}.'
                    })}`}
                </p>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {trial.models.map(model => (
                    <li key={model.id} className="flex justify-between gap-4 px-3 py-2">
                      <span>{nameOf(model.id)}</span>
                      <span
                        className={model.status === 'picked' ? 'font-semibold' : 'text-fg-muted'}
                      >
                        {statusText(model.status)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          <Card
            title={t('admin.modelRouting.json.title', 'Edit as JSON')}
            description={t(
              'admin.modelRouting.json.description',
              'Levels, the rules that set them, the allowlist and minimum levels for apps and groups are edited here.'
            )}
            testId="model-routing-json"
          >
            {jsonOpen ? (
              <>
                <label className="sr-only" htmlFor="routing-json">
                  {t('admin.modelRouting.json.title', 'Edit as JSON')}
                </label>
                <textarea
                  id="routing-json"
                  rows={18}
                  className={MONO_INPUT_CLASS}
                  value={jsonText}
                  onChange={event => setJsonText(event.target.value)}
                />
                {jsonError && <p className="text-sm text-danger">{jsonError}</p>}
                <div className="flex gap-2">
                  <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={applyJson}>
                    {t('admin.modelRouting.json.apply', 'Use this')}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON_CLASS}
                    onClick={() => setJsonOpen(false)}
                  >
                    {t('common.cancel', 'Cancel')}
                  </button>
                </div>
              </>
            ) : (
              <div>
                <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={openJson}>
                  {t('admin.modelRouting.json.open', 'Open the JSON')}
                </button>
              </div>
            )}
          </Card>

          {saveError && <p className="text-sm text-danger">{saveError}</p>}
          <UnsavedChangesDialog blocker={blocker} />
          <AdminSaveBar
            dirty={dirty}
            saving={saving}
            onSave={save}
            saveDisabled={!(draft.review?.reviewers || []).every(reviewerEntryComplete)}
            onDiscard={() => setDraft(structuredClone(view.config))}
          />
        </div>
      )}
    </div>
  );
}

export default AdminModelRoutingPage;
