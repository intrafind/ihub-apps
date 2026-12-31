// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Badge from '../../../shared/components/Badge';
import Switch from '../../../shared/components/Switch';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import AdminSaveBar from '../components/AdminSaveBar';
import AppDraftModelSetting from '../components/AppDraftModelSetting';
import InvestigationSettings from '../components/InvestigationSettings';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import {
  changedInvestigationKeys,
  investigationFieldId,
  investigationForm,
  investigationPatch,
  isValidInvestigationNumber
} from '../utils/investigationSettings';
import { INVESTIGATION_SETTING_RANGES } from '../../../../../shared/investigationSettings.js';

/** The feature whose row carries the draft model setting. */
const APP_GENERATOR_FEATURE = 'appGenerator';
/** The feature whose row carries the settings of the investigation workspace. */
const INVESTIGATIONS_FEATURE = 'investigations';

/**
 * The settings shown in the rows of their features, as stored: the draft model
 * (`platform.appGenerator.modelId`) and those of the investigation workspace
 * (`platform.investigations`), with the models they can name. Rejects when
 * either cannot be loaded: the load hook then leaves the settings hidden, so a
 * save can never write over a value the page never read.
 *
 * @returns {Promise<{ modelId: string, investigations: object, models: object[] }>}
 */
async function loadFeatureSettings() {
  const [platform, models] = await Promise.all([
    makeAdminApiCall('/admin/configs/platform', { method: 'GET' }),
    makeAdminApiCall('/admin/models', { method: 'GET' })
  ]);
  const modelId = platform?.data?.appGenerator?.modelId;
  return {
    modelId: typeof modelId === 'string' ? modelId : '',
    investigations: investigationForm(platform?.data),
    models: Array.isArray(models?.data?.items) ? models.data.items : []
  };
}

function AdminFeaturesPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { refreshConfig } = usePlatformConfig();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  // The last save failed. Its outcome on the server can be unknown (a lost response), so the
  // bar stays until a save succeeds or the changes are discarded, even if the toggles were
  // put back: Save then sends the values the page shows.
  const [saveFailed, setSaveFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // The write of the draft model failed: the server may hold the new model although the page
  // still counts the old one as saved. The next save sends the model again, also when the
  // select was put back to what was loaded.
  const draftModelUncertainRef = useRef(false);
  const [features, setFeatures] = useState([]);
  const [categories, setCategories] = useState({});
  const [dirtyFlags, setDirtyFlags] = useState({});
  // The features as last loaded or saved; null until they loaded.
  const [savedFeatures, setSavedFeatures] = useState(null);
  // The draft model (`platform.appGenerator.modelId`): null until it loaded,
  // and while it cannot be loaded.
  const [draftModel, setDraftModel] = useState(null);
  const [savedDraftModelId, setSavedDraftModelId] = useState(null);
  // The settings of the investigation workspace, as typed and as stored: null like the draft model.
  const [investigations, setInvestigations] = useState(null);
  const [savedInvestigations, setSavedInvestigations] = useState(null);
  // The settings a failed write named: the next save sends them again, like the draft model.
  const uncertainInvestigationKeysRef = useRef([]);
  // Optional: the features save without them; only the settings in the rows
  // wait for this and stay hidden when it cannot be loaded.
  const settingsLoad = useAdminConfigLoad({
    sources: {
      settings: {
        load: loadFeatureSettings,
        required: false,
        onLoad: ({ investigations: loaded, ...setting }) => {
          setDraftModel(setting);
          setSavedDraftModelId(setting.modelId);
          setInvestigations(loaded);
          setSavedInvestigations(loaded);
        }
      }
    }
  });
  // The settings of the investigation workspace show only while it is on. Hidden ones count as
  // unchanged: nobody is asked to correct or save a field that is not there.
  const investigationsShown =
    !!investigations && features.some(f => f.id === INVESTIGATIONS_FEATURE && f.enabled);
  const { blocker, isDirty } = useUnsavedChanges(
    savedFeatures
      ? {
          features: savedFeatures,
          draftModelId: savedDraftModelId,
          investigations: savedInvestigations
        }
      : null,
    {
      features,
      draftModelId: draftModel ? draftModel.modelId : null,
      investigations: investigationsShown ? investigations : savedInvestigations
    }
  );

  const loadFeatures = async () => {
    try {
      setLoading(true);
      const response = await makeAdminApiCall('/admin/features', { method: 'GET' });
      setFeatures(response.data.items || []);
      setSavedFeatures(response.data.items || []);
      setCategories(response.data.categories || {});
      setDirtyFlags({});
    } catch (error) {
      console.error('Error loading features:', error);
      setLoadFailed(true);
      setMessage(t('admin.features.loadError', 'Failed to load features'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFeatures();
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, []);

  const handleToggle = (featureId, currentEnabled) => {
    const newEnabled = !currentEnabled;
    setFeatures(prev => prev.map(f => (f.id === featureId ? { ...f, enabled: newEnabled } : f)));
    setDirtyFlags(prev => ({ ...prev, [featureId]: newEnabled }));
  };

  const draftModelChanged =
    settingsLoad.sourceStatus.settings === 'ready' &&
    !!draftModel &&
    draftModel.modelId !== savedDraftModelId;

  const changedKeys = investigationsShown
    ? changedInvestigationKeys(investigations, savedInvestigations)
    : [];
  // The server checks the whole section, so a number stored out of range must be corrected too,
  // but only once a setting changed: it does not stop an admin from saving a feature switch.
  const invalidKey =
    changedKeys.length > 0
      ? Object.keys(INVESTIGATION_SETTING_RANGES).find(
          key => !isValidInvestigationNumber(key, investigations[key])
        )
      : undefined;

  const handleSave = async () => {
    if (invalidKey) {
      document.getElementById(investigationFieldId(invalidKey))?.focus();
      return;
    }
    const writeDraftModel = (draftModelChanged || draftModelUncertainRef.current) && !!draftModel;
    const investigationKeys = investigationsShown
      ? [...new Set([...changedKeys, ...uncertainInvestigationKeysRef.current])]
      : [];
    const writeSettings = writeDraftModel || investigationKeys.length > 0;
    if (Object.keys(dirtyFlags).length === 0 && !writeSettings) return;

    // Whether a write went through: then the shared configuration is re-read even
    // when the other write fails, and only the failed change stays unsaved.
    let wrote = false;
    let writingSettings = false;
    try {
      setSaving(true);
      setSaveFailed(false);
      setMessage('');

      if (Object.keys(dirtyFlags).length > 0) {
        const response = await makeAdminApiCall('/admin/features', {
          method: 'PUT',
          body: dirtyFlags
        });
        wrote = true;
        setDirtyFlags({});
        // The server's list, not ours: an environment variable can win over a save.
        const saved = Array.isArray(response?.data?.items) ? response.data.items : features;
        setFeatures(saved);
        setSavedFeatures(saved);
      }

      if (writeSettings) {
        writingSettings = true;
        // A scoped merge patch of the changed fields: other sections of
        // platform.json are not touched. `null` removes a field, which
        // means the automatic choice or the model of the run.
        await makeAdminApiCall('/admin/configs/platform', {
          method: 'PATCH',
          body: {
            ...(writeDraftModel ? { appGenerator: { modelId: draftModel.modelId || null } } : {}),
            ...(investigationKeys.length > 0
              ? { investigations: investigationPatch(investigations, investigationKeys) }
              : {})
          }
        });
        wrote = true;
        if (writeDraftModel) {
          draftModelUncertainRef.current = false;
          setSavedDraftModelId(draftModel.modelId);
        }
        if (investigationKeys.length > 0) {
          uncertainInvestigationKeysRef.current = [];
          setSavedInvestigations(investigations);
        }
      }

      setMessage(t('admin.features.saved', 'Features updated successfully'));

      // Clear success message after a few seconds
      setTimeout(() => setMessage(''), 3000);
    } catch (error) {
      console.error('Error saving features:', error);
      if (writingSettings) {
        if (writeDraftModel) draftModelUncertainRef.current = true;
        uncertainInvestigationKeysRef.current = investigationKeys;
      }
      setSaveFailed(true);
      const failed = t('admin.features.saveError', 'Failed to save features');
      // A refusal says what is wrong with the values; the admin can correct that.
      const detail = error?.response?.status === 400 ? error.response.data?.detail : null;
      setMessage(detail ? `${failed}: ${detail}` : failed);
    } finally {
      if (wrote) refreshConfig();
      setSaving(false);
    }
  };

  // Group features by category and sort by category order
  const groupedFeatures = Object.entries(categories)
    .sort(([, a], [, b]) => (a.order || 0) - (b.order || 0))
    .map(([categoryId, category]) => ({
      id: categoryId,
      name: getLocalizedContent(category.name, lang) || categoryId,
      features: features.filter(f => f.category === categoryId)
    }))
    .filter(group => group.features.length > 0);

  // Back to what was loaded or last saved: the toggles, the draft model and the message.
  const handleDiscard = () => {
    setFeatures(savedFeatures || []);
    setDirtyFlags({});
    setDraftModel(prev => (prev ? { ...prev, modelId: savedDraftModelId } : prev));
    draftModelUncertainRef.current = false;
    setInvestigations(savedInvestigations);
    uncertainInvestigationKeysRef.current = [];
    setSaveFailed(false);
    setMessage('');
  };

  const barMessage = () => {
    if (invalidKey) return t('admin.features.investigations.invalid');
    return saveFailed ? message : undefined;
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <div className="bg-white dark:bg-gray-800 shadow-xs border-b border-gray-200 dark:border-gray-700">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">
            {t('admin.features.title', 'Features')}
          </h1>
          <p className="text-gray-600 dark:text-gray-400 mt-2">
            {t('admin.features.description', 'Enable or disable platform features')}
          </p>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
            <span className="ml-3 text-gray-600 dark:text-gray-400">
              {t('common.loading', 'Loading...')}
            </span>
          </div>
        ) : (
          <div className="space-y-8">
            {message && (
              <p
                role={saveFailed || loadFailed ? 'alert' : 'status'}
                className={`text-sm ${saveFailed || loadFailed ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}
              >
                {message}
              </p>
            )}
            {groupedFeatures.map(group => (
              <div key={group.id}>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4">
                  {group.name}
                </h2>
                <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xs border border-gray-200 dark:border-gray-700 divide-y divide-gray-200 dark:divide-gray-700">
                  {group.features.map(feature => (
                    <div key={feature.id} className="px-6 py-4">
                      <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0 pr-4">
                          <div className="flex items-center gap-2">
                            <span
                              id={`feature-name-${feature.id}`}
                              className="text-sm font-medium text-gray-900 dark:text-gray-100"
                            >
                              {getLocalizedContent(feature.name, lang)}
                            </span>
                            {feature.preview && (
                              <Badge tone="info" shape="rounded">
                                {t('admin.features.preview', 'Preview')}
                              </Badge>
                            )}
                            {feature.envForced && (
                              <Badge tone="neutral" shape="rounded">
                                {t('admin.features.envForced', 'Set by the server')}
                              </Badge>
                            )}
                          </div>
                          <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                            {getLocalizedContent(feature.description, lang)}
                          </p>
                        </div>
                        <Switch
                          checked={feature.enabled}
                          onChange={() => handleToggle(feature.id, feature.enabled)}
                          aria-labelledby={`feature-name-${feature.id}`}
                          disabled={feature.envForced === true}
                        />
                      </div>
                      {feature.id === APP_GENERATOR_FEATURE && draftModel && (
                        <AppDraftModelSetting
                          value={draftModel.modelId}
                          models={draftModel.models}
                          disabled={!feature.enabled}
                          onChange={modelId => setDraftModel(prev => ({ ...prev, modelId }))}
                        />
                      )}
                      {feature.id === INVESTIGATIONS_FEATURE && investigationsShown && (
                        <InvestigationSettings
                          value={investigations}
                          models={draftModel?.models || []}
                          onChange={change => setInvestigations(prev => ({ ...prev, ...change }))}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* Nothing to save while loading or when the features could not be loaded. */}
      <AdminSaveBar
        dirty={savedFeatures !== null && (isDirty || saveFailed)}
        saving={saving}
        onSave={() => void handleSave()}
        onDiscard={handleDiscard}
        message={barMessage()}
      />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

export default AdminFeaturesPage;
