// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { fetchUsageBreakdown } from '../../../api/usageReportsAdminApi';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent, DEFAULT_LANGUAGE } from '../../../utils/localizeContent';
import {
  assignedDefaultModelId,
  fetchMarketplaceInstallations,
  getAdminApiErrorMessage,
  makeAdminApiCall
} from '../../../api/adminApi';
import { fetchJsonSchema } from '../../../utils/schemaService';
import Icon from '../../../shared/components/Icon';
import DualModeEditor from '../../../shared/components/DualModeEditor';
import ModelFormEditor from '../components/ModelFormEditor';
import ChangeHistoryDrawer from '../components/ChangeHistoryDrawer';
import ItemAccessCard from '../components/access/ItemAccessCard';
import { useAdminResourceEditor } from '../hooks/useAdminResourceEditor';
import AdminEditPageShell from '../../../shared/components/AdminEditPageShell';
import AdminSaveBar from '../components/AdminSaveBar';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import MarketplaceModelReviewNotice from '../components/marketplace/MarketplaceModelReviewNotice';
import AdminLoadError from '../components/AdminLoadError';
import { UsageLimitBucketFields, normalizeLimitBucket } from '../components/UsageLimitsEditor';
import { withoutDroppedParts } from '../utils/modelPayload';
import useSaveAttempts from '../hooks/useSaveAttempts';
import { FIELD_KEYS } from '../utils/fieldErrors';
import { runModelTest } from '../utils/modelTestMessages';
import ModelTestResult from '../components/ModelTestResult';
import { useDeletedResourceRestore } from '../hooks/useDeletedResourceRestore';

/**
 * A number field that accepts 0. `''`/null/undefined mean "not set" and drop
 * out of the payload; anything unparseable is left out rather than sent as
 * NaN, which the Zod schema would reject with an unhelpful message.
 * @param {string|number|null|undefined} value
 * @returns {number|undefined}
 */
const toOptionalInt = value => {
  if (value === '' || value === null || value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** Like `toOptionalInt`, for the decimal sampling fields (0 is a real temperature). */
const toOptionalFloat = value => {
  if (value === '' || value === null || value === undefined) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * The `sampling` block to save. Only a chat model has one. The form keeps what
 * was typed, so it becomes numbers here; a field left empty is left out, and
 * with none set there is no block at all (the schema is strict and an empty
 * one would override nothing).
 * @param {Object} data - the form data
 * @returns {Object|undefined}
 */
const samplingPayload = data => {
  if ((data.modelType || 'chat') !== 'chat') return undefined;
  const sampling = Object.fromEntries(
    Object.entries({
      temperature: toOptionalFloat(data.sampling?.temperature),
      topP: toOptionalFloat(data.sampling?.topP),
      topK: toOptionalInt(data.sampling?.topK)
    }).filter(([, value]) => value !== undefined)
  );
  return Object.keys(sampling).length > 0 ? sampling : undefined;
};

const API_KEY_PLACEHOLDER = '••••••••';

const DEFAULT_MODEL_DATA = {
  id: '',
  modelId: '',
  name: { [DEFAULT_LANGUAGE]: '' },
  description: { [DEFAULT_LANGUAGE]: '' },
  url: '',
  provider: '',
  contextWindow: '',
  maxOutputTokens: '',
  supportsTools: 'none',
  supportsImageGeneration: false,
  enabled: true,
  default: false,
  apiKey: '',
  apiKeySet: false
};

function AdminModelEditPage() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const navigate = useNavigate();
  const { modelId } = useParams();
  const location = useLocation();
  const isNewModel = modelId === 'new';

  const [historyOpen, setHistoryOpen] = useState(false);
  // The page error above the form. Save sits at the bottom of a long form, so a
  // refused save moves there; otherwise the admin sees nothing happen.
  const pageErrorRef = useRef(null);
  const [pageErrorFocusKey, setPageErrorFocusKey] = useState(0);
  // The last test of the saved model (`{ modelId, result }`), and whether one is running.
  const [lastTest, setLastTest] = useState(null);
  const [testing, setTesting] = useState(false);
  // The model id the marketplace lookup found installed, so a stale answer for
  // a previous model id never shows on another one.
  const [marketplaceModelId, setMarketplaceModelId] = useState(null);
  const fromMarketplace = !isNewModel && marketplaceModelId === modelId;
  const [saving, setSaving] = useState(false);
  const [apps, setApps] = useState([]);
  const [usage, setUsage] = useState(null);
  const [jsonSchema, setJsonSchema] = useState(null);
  // What the form reports (`{ isValid, errors }`) and in which mode the editor is: a save
  // from the form waits until the form is valid; the JSON mode keeps the server's check.
  const [formValidation, setFormValidation] = useState({ isValid: true, errors: [] });
  const [editorMode, setEditorMode] = useState('form');
  // Save attempts that the form refused; from the first one on every error shows.
  // Counted per resource: another resource or a blank "new" form opens without errors.
  const [saveAttempts, countSaveAttempt] = useSaveAttempts(modelId);
  // IDs of the existing models, so a new model hears "taken" before it is saved, and the ID
  // the server refused as taken (409) after a save.
  const [existingIds, setExistingIds] = useState([]);
  const [refusedId, setRefusedId] = useState(null);
  const takenIds = useMemo(
    () => (refusedId ? [...existingIds, refusedId] : existingIds),
    [existingIds, refusedId]
  );

  const makeDefault = useCallback(() => {
    if (location.state?.templateModel) {
      const tpl = location.state.templateModel;
      return {
        ...DEFAULT_MODEL_DATA,
        ...tpl,
        // A clone from the list proposes `<id>-copy` (or the next free one).
        id: location.state.cloneId ?? '',
        enabled: tpl.enabled !== undefined ? tpl.enabled : true,
        default: false
      };
    }
    return DEFAULT_MODEL_DATA;
  }, [location.state]);

  const loadResource = useCallback(async id => {
    const response = await makeAdminApiCall(`/admin/models/${id}`);
    const model = response.data;
    console.log('Model loaded:', model);
    console.log('Model name structure:', model.name);
    console.log('Model description structure:', model.description);

    // Ensure name and description are proper localized objects
    const ensureLocalizedObject = value => {
      if (!value) return { [DEFAULT_LANGUAGE]: '' };
      if (typeof value === 'string') return { [DEFAULT_LANGUAGE]: value };
      if (typeof value === 'object') return value;
      return { [DEFAULT_LANGUAGE]: '' };
    };

    const formDataObj = {
      ...model, // Preserve all fields from the loaded model
      id: model.id || '',
      modelId: model.modelId || '',
      name: ensureLocalizedObject(model.name),
      description: ensureLocalizedObject(model.description),
      url: model.url || '',
      provider: model.provider || '',
      contextWindow: model.contextWindow || '',
      maxOutputTokens: model.maxOutputTokens || '',
      supportsTools: model.supportsTools || 'none',
      enabled: model.enabled !== undefined ? model.enabled : true,
      default: model.default || false
    };

    // Only include optional number fields if they exist
    if (model.concurrency !== undefined) {
      formDataObj.concurrency = model.concurrency;
    }
    if (model.requestDelayMs !== undefined) {
      formDataObj.requestDelayMs = model.requestDelayMs;
    }
    if (model.connectTimeoutMs !== undefined) {
      formDataObj.connectTimeoutMs = model.connectTimeoutMs;
    }
    if (model.streamIdleTimeoutMs !== undefined) {
      formDataObj.streamIdleTimeoutMs = model.streamIdleTimeoutMs;
    }

    // Handle API key display - show placeholder if key is set
    if (model.apiKeySet) {
      formDataObj.apiKeySet = true;
      formDataObj.apiKey = model.apiKeyMasked || API_KEY_PLACEHOLDER;
    } else {
      formDataObj.apiKeySet = false;
      formDataObj.apiKey = '';
    }

    // A server with a key of its own shows the placeholder, like the model.
    if (model.endpoints) {
      formDataObj.endpoints = model.endpoints.map(endpoint =>
        endpoint.apiKeySet ? { ...endpoint, apiKey: API_KEY_PLACEHOLDER } : endpoint
      );
    }

    console.log('Form data set with name:', ensureLocalizedObject(model.name));
    console.log('Form data set with description:', ensureLocalizedObject(model.description));
    return formDataObj;
  }, []);

  const saveResource = async (data, id) => {
    // Prepare the data to send
    const dataToSend = {
      ...data,
      contextWindow: data.contextWindow ? Number.parseInt(data.contextWindow) : undefined,
      maxOutputTokens: data.maxOutputTokens ? Number.parseInt(data.maxOutputTokens) : undefined,
      maxFileTokens: toOptionalInt(data.maxFileTokens),
      concurrency: data.concurrency ? Number.parseInt(data.concurrency) : undefined,
      requestDelayMs: data.requestDelayMs ? Number.parseInt(data.requestDelayMs) : undefined,
      // `0` is a meaningful value on both ceilings — it disables them — so
      // these are emptiness-checked rather than truthiness-checked.
      connectTimeoutMs: toOptionalInt(data.connectTimeoutMs),
      streamIdleTimeoutMs: toOptionalInt(data.streamIdleTimeoutMs)
    };

    // Handle API key:
    // - If it's the masked placeholder and a key was previously set, keep it (backend will preserve)
    // - If it's empty and a key was set, remove it (user wants to clear it)
    // - If it's a new value, send it (user is setting/updating the key)
    if (dataToSend.apiKey === API_KEY_PLACEHOLDER || dataToSend.apiKey === '') {
      if (data.apiKeySet && dataToSend.apiKey === API_KEY_PLACEHOLDER) {
        // Keep the placeholder so backend knows to preserve the existing key
        dataToSend.apiKey = API_KEY_PLACEHOLDER;
      } else if (dataToSend.apiKey === '') {
        // Empty string - remove the field to avoid confusion
        delete dataToSend.apiKey;
      }
    }

    // Remove helper fields that shouldn't be sent to backend
    delete dataToSend.apiKeySet;
    delete dataToSend.apiKeyMasked;
    // Only a chat model can be the default; the checkbox is hidden for the
    // other types, so a flag left over from before the type changed goes.
    if ((dataToSend.modelType || 'chat') !== 'chat') dataToSend.default = false;
    // Left out of the payload when empty (the loop below drops undefined).
    dataToSend.sampling = samplingPayload(data);
    // The reasoning budget is typed as text; it is saved as a whole number or
    // not at all.
    if (dataToSend.thinking) {
      const { budgetTokens, ...thinking } = dataToSend.thinking;
      const budget = toOptionalInt(budgetTokens);
      dataToSend.thinking = budget > 0 ? { ...thinking, budgetTokens: budget } : thinking;
    }
    // Per-user token budget. An empty object tells the server to clear a
    // previously saved budget; a new model simply leaves it out.
    dataToSend.usageLimits =
      normalizeLimitBucket(data.usageLimits) || (id === 'new' ? undefined : {});
    // A `tts` block on a model that is no longer text-to-speech, voices without
    // an ID and hint languages without text are dropped; the form validates the
    // same result (withoutDroppedParts), so they never block a save.
    const cleaned = withoutDroppedParts(dataToSend);
    delete dataToSend.tts;
    delete dataToSend.hint;
    delete dataToSend.entities;
    delete dataToSend.entityFiles;
    if (cleaned.tts) dataToSend.tts = cleaned.tts;
    if (cleaned.entities) dataToSend.entities = cleaned.entities;
    if (cleaned.modelId !== undefined) dataToSend.modelId = cleaned.modelId;
    dataToSend.hint = cleaned.hint;
    // Undefined for a model with one URL (the loop below drops it).
    dataToSend.endpoints = cleaned.endpoints;
    if (cleaned.endpoints) delete dataToSend.url;

    // Remove empty and undefined fields (but preserve API key placeholder)
    Object.keys(dataToSend).forEach(key => {
      if (key === 'apiKey' && dataToSend[key] === API_KEY_PLACEHOLDER) {
        // Keep the placeholder - it signals backend to preserve encrypted key
        return;
      }
      if (dataToSend[key] === '' || dataToSend[key] === undefined) {
        delete dataToSend[key];
      }
    });

    const url = id === 'new' ? '/admin/models' : `/admin/models/${id}`;
    const method = id === 'new' ? 'POST' : 'PUT';

    // The response carries `Default-Model-Assigned` when the save made the
    // server pick a default model on its own; the page reads it after the save.
    return makeAdminApiCall(url, {
      method,
      headers: {
        'Content-Type': 'application/json'
      },
      body: dataToSend
    });
  };

  const {
    data: loadedData,
    setData: setFormData,
    loading,
    error,
    setError,
    loadError,
    retryLoad,
    save,
    reload,
    initialData,
    isDirty,
    blocker
  } = useAdminResourceEditor({ resourceId: modelId, loadResource, makeDefault, saveResource });
  // A failed load leaves `data` null; the shell then shows the load error instead
  // of the form. The blank form only keeps the header expressions from crashing.
  const formData = loadedData ?? DEFAULT_MODEL_DATA;
  // An entity model reads texts for guardrails: no usage, no apps, no access.
  const isEntityModel = formData?.modelType === 'entities';
  // A deleted model's page offers to restore it from its change history.
  const { restorable } = useDeletedResourceRestore({
    resource: 'model',
    resourceId: modelId,
    notFound: !isNewModel && loadError?.status === 404
  });

  // A test result belongs to the model it ran on.
  const testResult = lastTest?.modelId === modelId ? lastTest.result : null;

  /** Tests the model as it is stored (unsaved edits are not part of the test). */
  const handleTest = async () => {
    setTesting(true);
    const result = await runModelTest(modelId, t, makeAdminApiCall);
    setLastTest({ modelId, result });
    setTesting(false);
  };

  useEffect(() => {
    const loadJsonSchema = async () => {
      try {
        const schema = await fetchJsonSchema('model');
        setJsonSchema(schema);
      } catch (err) {
        console.error('Failed to load model JSON schema:', err);
        // Continue without schema - validation will be server-side only
      }
    };

    loadAppsUsingModel();
    loadUsageData();
    void loadJsonSchema();
  }, [modelId, isNewModel]); // eslint-disable-line @eslint-react/exhaustive-deps

  // A new model's ID must not be taken; the list is checked while the admin types.
  useEffect(() => {
    if (!isNewModel) return undefined;
    let cancelled = false;
    makeAdminApiCall('/admin/models')
      .then(response => {
        const items = response?.data?.items;
        if (!cancelled && Array.isArray(items)) setExistingIds(items.map(model => model.id));
      })
      .catch(() => {
        // Without the list the server still refuses a taken ID on save.
      });
    return () => {
      cancelled = true;
    };
  }, [isNewModel]);

  // Models installed from the marketplace ask to be reviewed before they are
  // tested or enabled. Without the marketplace (feature off) there is nothing to show.
  useEffect(() => {
    if (isNewModel) return undefined;
    let cancelled = false;
    fetchMarketplaceInstallations()
      .then(installations => {
        if (!cancelled) setMarketplaceModelId(installations?.[`model:${modelId}`] ? modelId : null);
      })
      .catch(() => {
        if (!cancelled) setMarketplaceModelId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [modelId, isNewModel]);

  const loadAppsUsingModel = useCallback(async () => {
    try {
      const response = await makeAdminApiCall('/admin/apps');
      const allApps = response.data?.items ?? [];
      const appsUsingModel = allApps.filter(app => app.preferredModel === modelId);
      setApps(appsUsingModel);
    } catch (err) {
      console.error('Error loading apps:', err);
    }
  }, [modelId]);

  const loadUsageData = useCallback(async () => {
    try {
      // Usage of this model over the last 30 days
      const breakdown = await fetchUsageBreakdown({ range: '30d', dimension: 'model' });
      const row = (breakdown?.rows || []).find(r => r.key === modelId);
      setUsage(row ? { requests: row.requests, tokens: row.totalTokens } : null);
    } catch (err) {
      console.error('Error loading usage data:', err);
    }
  }, [modelId]);

  const handleDataChange = newData => {
    setFormData(newData);
  };

  // After a refused save: focus the page error and bring it into view.
  useEffect(() => {
    if (!pageErrorFocusKey) return;
    const target = pageErrorRef.current;
    if (!target) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    target.focus?.({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [pageErrorFocusKey]);

  /**
   * The form saves only when it is valid: otherwise every error shows, with the summary on
   * top. Checks the form leaves to the browser (`required` of provider-specific fields) come
   * next, with the browser's own message.
   */
  const handleFormSubmit = async e => {
    e.preventDefault();
    if (editorMode === 'form' && !formValidation.isValid) {
      countSaveAttempt();
      return;
    }
    if (typeof e.currentTarget?.reportValidity === 'function' && !e.currentTarget.reportValidity())
      return;
    await handleSave();
  };

  const formRef = useRef(null);
  const [templateDiscarded, setTemplateDiscarded] = useState(false);
  const handleDiscard = () => {
    setFormData(initialData);
    setError(null);
    // Discarding the draft of a template or clone puts it back and ends the "can be created
    // at once": the bar is for edits again.
    setTemplateDiscarded(true);
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setError(null);

      const response = await save();
      // The list says which model became the default when the server picked one (AI-B13).
      const assigned = assignedDefaultModelId(response);
      if (assigned) navigate('/admin/models', { state: { defaultAssigned: assigned } });
      else navigate('/admin/models');
    } catch (err) {
      // A taken ID belongs to the ID field: the form says it there and in its summary.
      // The JSON mode shows no form, so there the page says it.
      if (isNewModel && err?.response?.status === 409) {
        setRefusedId(formData.id);
        countSaveAttempt();
        if (editorMode === 'form') return;
        setError(t(FIELD_KEYS.idTaken));
        setPageErrorFocusKey(key => key + 1);
        return;
      }
      // Shown on the page (an alert above the form); the edits stay. Not re-thrown: the
      // submit handler is the last one to see it, and a re-throw ends as an unhandled
      // rejection in the console.
      setError(getAdminApiErrorMessage(err));
      setPageErrorFocusKey(key => key + 1);
    } finally {
      setSaving(false);
    }
  };

  const historyDrawer = (
    <ChangeHistoryDrawer
      isOpen={historyOpen}
      onClose={() => setHistoryOpen(false)}
      resource="model"
      resourceId={modelId}
      onRestored={
        loadError
          ? () => {
              setHistoryOpen(false);
              retryLoad();
            }
          : undefined
      }
    />
  );

  const page = (
    <AdminEditPageShell
      loading={loading}
      loadingFallback={
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
            <p className="mt-4 text-gray-600 dark:text-gray-400">{t('app.loading')}</p>
          </div>
        </div>
      }
      outerClassName="min-h-screen bg-gray-50 dark:bg-gray-900"
      breadcrumbs={[
        { label: t('documentTitle.admin', 'Admin'), href: '/admin' },
        { label: t('admin.nav.models', 'Models'), href: '/admin/models' },
        {
          label: isNewModel
            ? t('admin.breadcrumbs.newModel', 'New Model')
            : (formData?.name?.en ?? modelId)
        }
      ]}
      extra={historyDrawer}
      blocker={blocker}
      loadError={loadError}
      onRetry={retryLoad}
      resourceLabel={t('admin.models.edit.resource', 'model "{{id}}"', { id: modelId })}
      notFoundAction={
        restorable
          ? {
              label: t('admin.restoreDeleted.action', 'Restore from History'),
              onClick: () => setHistoryOpen(true)
            }
          : {
              label: t('admin.models.edit.backToModels'),
              onClick: () => navigate('/admin/models')
            }
      }
    >
      {/* Header */}
      <div className="mb-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {isNewModel ? t('admin.models.edit.titleNew') : t('admin.models.edit.title')}
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {isNewModel
                ? t('admin.models.edit.subtitleNew')
                : t('admin.models.edit.subtitle', {
                    name: getLocalizedContent(formData.name, currentLanguage)
                  })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!isNewModel && (
              <button
                type="button"
                onClick={() => {
                  const dataStr = JSON.stringify(formData, null, 2);
                  const dataUri =
                    'data:application/json;charset=utf-8,' + encodeURIComponent(dataStr);
                  const exportFileDefaultName = `model-${formData.id}.json`;
                  const linkElement = document.createElement('a');
                  linkElement.setAttribute('href', dataUri);
                  linkElement.setAttribute('download', exportFileDefaultName);
                  linkElement.click();
                }}
                className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
              >
                <Icon name="download" className="h-4 w-4 mr-2" />
                {t('common.download')}
              </button>
            )}
            {!isNewModel && (
              <button
                type="button"
                onClick={handleTest}
                disabled={testing}
                title={
                  isDirty
                    ? t(
                        'admin.models.edit.testSavedHint',
                        'Tests the saved model. Save first to test your changes.'
                      )
                    : undefined
                }
                className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
              >
                <Icon name="play" className="h-4 w-4 mr-2" />
                {testing
                  ? t('admin.models.edit.testing', 'Testing…')
                  : t('admin.models.test', 'Test')}
              </button>
            )}
            {modelId !== 'new' && (
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="inline-flex items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 sm:w-auto"
              >
                {t('admin.models.edit.history', 'History')}
              </button>
            )}
            <button
              onClick={() => navigate('/admin/models')}
              className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
            >
              <Icon name="arrow-left" className="h-4 w-4 mr-2" />
              {t('admin.models.edit.backToModels')}
            </button>
          </div>
        </div>
      </div>

      {/* Error display */}
      {error && (
        <div
          ref={pageErrorRef}
          tabIndex={-1}
          data-testid="model-page-error"
          className="rounded-md focus:outline-hidden focus-visible:ring-2 focus-visible:ring-admin-accent dark:focus-visible:ring-admin-accent-fg-dark"
        >
          <AdminLoadError
            title={t('common.error')}
            message={error}
            framed={false}
            className="mb-6"
            action={null}
          />
        </div>
      )}

      {testResult && (
        <div className="mb-6 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
          {isDirty && (
            <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
              {t(
                'admin.models.edit.testSavedHint',
                'Tests the saved model. Save first to test your changes.'
              )}
            </p>
          )}
          <ModelTestResult result={testResult} onDismiss={() => setLastTest(null)} />
        </div>
      )}

      {fromMarketplace && <MarketplaceModelReviewNotice className="mb-6" />}

      {/* noValidate: the form's own messages come first (see handleFormSubmit). */}
      <form ref={formRef} onSubmit={handleFormSubmit} noValidate className="space-y-8">
        <ImplicitSubmit disabled={saving} />
        <div className="space-y-8">
          {/* Main Form Editor */}
          <DualModeEditor
            value={formData}
            savedValue={initialData}
            onChange={handleDataChange}
            formComponent={ModelFormEditor}
            onValidationChange={setFormValidation}
            onModeChange={setEditorMode}
            formProps={{
              isNewModel,
              showAllErrors: saveAttempts > 0,
              summaryFocusKey: saveAttempts,
              takenIds,
              apps,
              usage,
              jsonSchema,
              isDirty,
              onSynced: reload,
              // The EU AI Act page links here with ?sync=1 for a model the provider marks.
              autoOpenSync: new URLSearchParams(location.search).get('sync') === '1'
            }}
            jsonSchema={jsonSchema}
            title={isNewModel ? t('admin.models.edit.titleNew') : t('admin.models.edit.title')}
          />

          {/* Usage limits (per user): nobody chats with an entity model. */}
          {!isEntityModel && (
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg">
              <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700">
                <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">
                  {t('admin.usageLimits.modelTitle', 'Usage limits (per user)')}
                </h3>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                  {t(
                    'admin.usageLimits.modelIntro',
                    'The most a single user may use of this model in each window. Groups and users can only set lower limits. Resets follow the schedule under Usage → Limits & quotas.'
                  )}
                </p>
              </div>
              <div className="px-6 py-4">
                <UsageLimitBucketFields
                  idPrefix="model-usage-limits"
                  value={formData.usageLimits}
                  allowUnlimited={false}
                  onChange={bucket =>
                    setFormData(prev => {
                      const next = { ...prev };
                      const clean = normalizeLimitBucket(bucket);
                      if (clean) next.usageLimits = clean;
                      else delete next.usageLimits;
                      return next;
                    })
                  }
                />
                <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                  {t(
                    'admin.usageLimits.modelEmptyHint',
                    'Empty means unlimited. 0 blocks the model for everyone.'
                  )}
                </p>
              </div>
            </div>
          )}

          {/* Usage Stats and Apps List - integrated as sections */}
          {!isNewModel && !isEntityModel && (
            <div className="space-y-8">
              {/* Who can use this model: groups, wildcards, restrict, access check */}
              <ItemAccessCard
                type="models"
                id={modelId}
                itemName={getLocalizedContent(formData.name, currentLanguage) || modelId}
              />

              {/* Usage Stats */}
              <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700">
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">
                    {t('admin.models.edit.usageStats')}
                  </h3>
                </div>
                <div className="px-6 py-4">
                  {usage ? (
                    <div className="grid grid-cols-2 gap-4">
                      <div className="text-center">
                        <div className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
                          {usage.requests?.toLocaleString() || 0}
                        </div>
                        <div className="text-sm text-gray-500 dark:text-gray-400">
                          {t('admin.models.details.requests30d', 'Requests (30 days)')}
                        </div>
                      </div>
                      <div className="text-center">
                        <div className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
                          {usage.tokens?.toLocaleString() || 0}
                        </div>
                        <div className="text-sm text-gray-500 dark:text-gray-400">
                          {t('admin.models.details.tokens30d', 'Tokens (30 days)')}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-4">
                      {t('admin.models.edit.noUsageData')}
                    </p>
                  )}
                </div>
              </div>

              {/* Apps Using Model */}
              <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg">
                <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700">
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">
                    {t('admin.models.edit.appsUsingModel')}
                  </h3>
                </div>
                <div className="px-6 py-4">
                  {apps.length > 0 ? (
                    <div className="space-y-3">
                      {apps.map(app => (
                        <div
                          key={app.id}
                          className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700 rounded-lg"
                        >
                          <div className="flex items-center space-x-3">
                            <div
                              className="w-8 h-8 rounded-md flex items-center justify-center text-white text-xs font-bold"
                              style={{ backgroundColor: app.color || '#6B7280' }}
                            >
                              <Icon name={app.icon || 'chat-bubbles'} className="w-4 h-4" />
                            </div>
                            <div>
                              <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                                {getLocalizedContent(app.name, currentLanguage)}
                              </span>
                              <div className="text-xs text-gray-500 dark:text-gray-400">
                                {app.id}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                              app.enabled
                                ? 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300'
                                : 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-300'
                            }`}
                          >
                            {app.enabled
                              ? t('admin.models.status.enabled')
                              : t('admin.models.status.disabled')}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-4">
                      {t('admin.models.edit.noApps')}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </form>

      <AdminSaveBar
        // A model made from a template or a clone is complete as it opens.
        dirty={
          isDirty || (isNewModel && Boolean(location.state?.templateModel) && !templateDiscarded)
        }
        saving={saving}
        saveLabel={isNewModel ? t('admin.ui.saveBar.create', 'Create') : undefined}
        onSave={() => formRef.current?.requestSubmit()}
        onDiscard={handleDiscard}
      />
    </AdminEditPageShell>
  );

  // The shell leaves out `extra` while the model did not load; the page of a deleted
  // model still needs the drawer, to restore the model from its history.
  if (!loadError) return page;
  return (
    <>
      {page}
      {historyDrawer}
    </>
  );
}

export default AdminModelEditPage;
