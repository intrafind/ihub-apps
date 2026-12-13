// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { LOG_COMPONENTS } from '../utils/logComponents';
import { makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from '../components/AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { deepEqual, useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { SaveSectionsBar, SaveSectionsProvider, useSaveSection } from '../components/SaveSections';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useSavedBaseline } from '../hooks/useSavedBaseline';

// The platform.json value ('off' | 'mask' | 'drop') for the <select>; an
// unset value reads as 'off'.
function normalizeAnonymizeIp(value) {
  return value === 'mask' || value === 'drop' ? value : 'off';
}

function LoggingSettings() {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  // Why the last save of each block failed, shown in the save bar.
  const [errors, setErrors] = useState({});
  const [loggingConfig, setLoggingConfig] = useState({
    level: 'info',
    format: 'json',
    file: {
      enabled: false,
      path: 'logs/app.log',
      maxSize: 10485760,
      maxFiles: 5
    },
    components: {
      enabled: false,
      filter: []
    },
    metadata: {
      includeTimestamp: true,
      includeComponent: true,
      includeLevel: true
    }
  });
  const [authDebugConfig, setAuthDebugConfig] = useState({
    enabled: false,
    maskTokens: true,
    redactPasswords: true,
    includeRawData: false,
    providers: {
      oidc: { enabled: true },
      local: { enabled: true },
      proxy: { enabled: true },
      ldap: { enabled: true },
      ntlm: { enabled: true }
    }
  });
  const [privacyConfig, setPrivacyConfig] = useState({
    loggingAnonymizeIp: 'off',
    auditAnonymizeIp: 'off'
  });

  const availableLevels = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];

  // No form and no Save until all three settings loaded. Each save sends
  // what was loaded; after a failed load the defaults above would be saved
  // instead (e.g. audit IP anonymization switched off, OB-B2).
  const load = useAdminConfigLoad({
    sources: {
      logging: {
        load: async () =>
          (await makeAdminApiCall('/admin/logging/config', { method: 'GET' })).data || {},
        onLoad: loadedConfig => {
          // Set config with proper defaults for fields that might not be in response
          setLoggingConfig({
            level: loadedConfig.level || 'info',
            format: loadedConfig.format || 'json',
            anonymizeIp: loadedConfig.anonymizeIp ?? 'off',
            file: loadedConfig.file || {
              enabled: false,
              path: 'logs/app.log',
              maxSize: 10485760,
              maxFiles: 5
            },
            components: loadedConfig.components || {
              enabled: false,
              filter: []
            },
            metadata: loadedConfig.metadata || {
              includeTimestamp: true,
              includeComponent: true,
              includeLevel: true
            }
          });
          setPrivacyConfig(prev => ({
            ...prev,
            loggingAnonymizeIp: normalizeAnonymizeIp(loadedConfig.anonymizeIp)
          }));
        }
      },
      // Auth debug settings live under the canonical `auth.debug` key (what the
      // server reads); merge over defaults so fields an older config omits keep
      // sensible values.
      platform: {
        load: async () =>
          (await makeAdminApiCall('/admin/configs/platform', { method: 'GET' })).data || {},
        onLoad: platform => {
          if (platform.auth?.debug) {
            setAuthDebugConfig(prev => ({ ...prev, ...platform.auth.debug }));
          }
        }
      },
      // Audit-log settings (anonymizeIp lives under `audit.*`). The server
      // normalises it to a string mode so the <select> stays simple.
      audit: {
        load: async () =>
          (await makeAdminApiCall('/admin/audit-log/settings', { method: 'GET' })).data || {},
        onLoad: audit =>
          setPrivacyConfig(prev => ({
            ...prev,
            auditAnonymizeIp: normalizeAnonymizeIp(audit.anonymizeIp)
          }))
      }
    }
  });
  const ready = load.status === 'ready';

  // Unsaved-changes guard over the three independently saved blocks. The
  // baseline is captured after a successful load and updated per block on save.
  const editedValues = useMemo(
    () => ({ logging: loggingConfig, authDebug: authDebugConfig, privacy: privacyConfig }),
    [loggingConfig, authDebugConfig, privacyConfig]
  );
  const { baseline, captureBaseline, setBaseline } = useSavedBaseline(editedValues);
  const { blocker } = useUnsavedChanges(baseline, editedValues);
  // All three blocks are in state once the load is ready (each onLoad runs in
  // the render that flips the status), so that state is the baseline.
  useEffect(() => {
    if (ready) captureBaseline();
  }, [ready, captureBaseline]);

  const setError = (block, text) => setErrors(prev => ({ ...prev, [block]: text }));

  // The three blocks are saved by the bar, one after another; a handler resolves `false`
  // when its block was not saved, so the bar stops and stays.
  const handleSaveLoggingConfig = async () => {
    if (!ready) return false;
    try {
      setSaving(true);
      setMessage('');
      setError('logging', null);

      await makeAdminApiCall('/admin/logging/config', {
        method: 'PUT',
        body: loggingConfig
      });
      setBaseline(prev => (prev ? { ...prev, logging: loggingConfig } : prev));

      setMessage({
        type: 'success',
        text: t('admin.logging.saveSuccess', 'Logging configuration saved successfully')
      });
      return true;
    } catch (error) {
      const text =
        error.message || t('admin.logging.saveError', 'Failed to save logging configuration');
      setMessage({ type: 'error', text });
      setError('logging', text);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAuthDebugConfig = async () => {
    if (!ready) return false;
    try {
      setSaving(true);
      setMessage('');
      setError('authDebug', null);

      // A scoped PATCH of `auth.debug` only (the server reads it there), never
      // a full-config POST: the logging and privacy saves on this page write
      // platform.json too, and a guarded POST would report them as a conflict.
      // The rest of `auth` keeps its stored value.
      await makeAdminApiCall('/admin/configs/platform', {
        method: 'PATCH',
        body: { auth: { debug: authDebugConfig } }
      });
      setBaseline(prev => (prev ? { ...prev, authDebug: authDebugConfig } : prev));

      setMessage({
        type: 'success',
        text: t(
          'admin.logging.authDebugSaveSuccess',
          'Authentication debug configuration saved successfully'
        )
      });
      return true;
    } catch (error) {
      const text =
        error.message ||
        t('admin.logging.authDebugSaveError', 'Failed to save authentication debug configuration');
      setMessage({ type: 'error', text });
      setError('authDebug', text);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSavePrivacyConfig = async () => {
    if (!ready) return false;
    try {
      setSaving(true);
      setMessage('');
      setError('privacy', null);

      // logging.anonymizeIp rides the existing logging-config PUT (shallow
      // merge of the body into platform.json's logging block). audit.* goes
      // through its dedicated settings endpoint to avoid coupling the two
      // blocks server-side.
      await makeAdminApiCall('/admin/logging/config', {
        method: 'PUT',
        // Only the field this card owns: unsaved edits in the logging card
        // above stay unsaved (the server merges this into the stored block).
        body: { anonymizeIp: privacyConfig.loggingAnonymizeIp }
      });
      await makeAdminApiCall('/admin/audit-log/settings', {
        method: 'PUT',
        body: { anonymizeIp: privacyConfig.auditAnonymizeIp }
      });

      // Reflect the saved values in `loggingConfig` so a later save of the logging block
      // doesn't drop them again.
      setLoggingConfig(prev => ({ ...prev, anonymizeIp: privacyConfig.loggingAnonymizeIp }));
      // Only `anonymizeIp` of the logging block was stored: other unsaved edits of that block
      // stay unsaved (they must keep the bar and be saved by the logging block's own save).
      setBaseline(prev =>
        prev
          ? {
              ...prev,
              logging: { ...prev.logging, anonymizeIp: privacyConfig.loggingAnonymizeIp },
              privacy: privacyConfig
            }
          : prev
      );

      setMessage({
        type: 'success',
        text: t('admin.logging.privacySaveSuccess', 'Privacy settings saved successfully')
      });
      return true;
    } catch (error) {
      const text =
        error.message || t('admin.logging.privacySaveError', 'Failed to save privacy settings');
      setMessage({ type: 'error', text });
      setError('privacy', text);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Each block is dirty on its own; the bar saves the dirty ones in this order (logging first:
  // the privacy block updates `anonymizeIp` of the logging block).
  const blockDirty = key => baseline != null && !deepEqual(baseline[key], editedValues[key]);
  const discardBlock = (key, restore) => {
    restore(baseline[key]);
    setMessage('');
    setError(key, null);
  };
  useSaveSection('logging', {
    dirty: ready && blockDirty('logging'),
    saving,
    error: errors.logging,
    save: handleSaveLoggingConfig,
    discard: () => discardBlock('logging', setLoggingConfig)
  });
  useSaveSection('authDebug', {
    dirty: ready && blockDirty('authDebug'),
    saving,
    error: errors.authDebug,
    save: handleSaveAuthDebugConfig,
    discard: () => discardBlock('authDebug', setAuthDebugConfig)
  });
  useSaveSection('privacy', {
    dirty: ready && blockDirty('privacy'),
    saving,
    error: errors.privacy,
    save: handleSavePrivacyConfig,
    discard: () => discardBlock('privacy', setPrivacyConfig)
  });

  const handleLevelChange = newLevel => {
    setLoggingConfig(prev => ({ ...prev, level: newLevel }));
  };

  const handleFormatChange = newFormat => {
    setLoggingConfig(prev => ({ ...prev, format: newFormat }));
  };

  const handleComponentToggle = component => {
    setLoggingConfig(prev => {
      const currentFilter = prev.components?.filter || [];
      const newFilter = currentFilter.includes(component)
        ? currentFilter.filter(c => c !== component)
        : [...currentFilter, component];
      return {
        ...prev,
        components: {
          ...prev.components,
          filter: newFilter
        }
      };
    });
  };

  const handleSelectAllComponents = () => {
    setLoggingConfig(prev => ({
      ...prev,
      components: {
        ...prev.components,
        filter: LOG_COMPONENTS.map(c => c.id)
      }
    }));
  };

  const handleDeselectAllComponents = () => {
    setLoggingConfig(prev => ({
      ...prev,
      components: {
        ...prev.components,
        filter: []
      }
    }));
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
          <div className="flex items-start mb-2">
            <Icon
              name="AdjustmentsHorizontalIcon"
              className="w-8 h-8 mr-3 text-blue-500 shrink-0"
            />
            <div>
              <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                {t('admin.logging.title', 'Logging Configuration')}
              </h1>
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                {t(
                  'admin.logging.description',
                  'Configure logging levels, components, metadata, and debug settings'
                )}
              </p>
            </div>
          </div>
        </div>

        {/* Status Message */}
        {message && (
          <div
            className={`p-4 rounded-lg ${
              message.type === 'success'
                ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300'
                : 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300'
            }`}
          >
            <div className="flex items-start">
              <Icon
                name={message.type === 'success' ? 'CheckCircleIcon' : 'ExclamationCircleIcon'}
                className="w-5 h-5 mr-2 shrink-0"
              />
              <p className="text-sm">{message.text}</p>
            </div>
          </div>
        )}

        {!ready ? (
          <AdminLoadGate
            load={load}
            resourceLabel={t('admin.logging.resource', 'logging settings')}
          />
        ) : (
          <>
            {/* Log Level Configuration */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4 flex items-center">
                <Icon name="AdjustmentsVerticalIcon" className="w-5 h-5 mr-2 text-blue-500" />
                {t('admin.logging.levelSection', 'Log Level')}
              </h2>

              {/* Current Level Display */}
              <div className="mb-6 p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('admin.logging.currentLevel', 'Current Level')}:
                </p>
                <p className="text-lg font-bold text-blue-600 dark:text-blue-400">
                  {loggingConfig.level}
                </p>
              </div>

              {/* Level Selector */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                {availableLevels.map(level => (
                  <button
                    key={level}
                    onClick={() => handleLevelChange(level)}
                    disabled={loggingConfig.level === level}
                    className={`
                    p-3 rounded-lg border-2 text-left transition-all
                    ${
                      loggingConfig.level === level
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                        : 'border-gray-200 dark:border-gray-600 hover:border-blue-300 dark:hover:border-blue-500'
                    }
                    disabled:cursor-not-allowed cursor-pointer
                  `}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-gray-900 dark:text-gray-100 capitalize">
                        {level}
                      </span>
                      {loggingConfig.level === level && (
                        <Icon name="CheckCircleIcon" className="w-5 h-5 text-blue-500" />
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Log Format Configuration */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4 flex items-center">
                <Icon name="DocumentTextIcon" className="w-5 h-5 mr-2 text-blue-500" />
                {t('admin.logging.formatSection', 'Log Format')}
              </h2>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {['json', 'text'].map(format => (
                  <button
                    key={format}
                    onClick={() => handleFormatChange(format)}
                    disabled={loggingConfig.format === format}
                    className={`
                    p-4 rounded-lg border-2 text-left transition-all
                    ${
                      loggingConfig.format === format
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                        : 'border-gray-200 dark:border-gray-600 hover:border-blue-300 dark:hover:border-blue-500'
                    }
                    disabled:cursor-not-allowed cursor-pointer
                  `}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-gray-900 dark:text-gray-100 capitalize">
                        {format}
                      </span>
                      {loggingConfig.format === format && (
                        <Icon name="CheckCircleIcon" className="w-5 h-5 text-blue-500" />
                      )}
                    </div>
                    <p className="text-xs text-gray-600 dark:text-gray-400">
                      {format === 'json'
                        ? t('admin.logging.jsonDescription', 'Structured JSON logging')
                        : t('admin.logging.textDescription', 'Human-readable text format')}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* Component Filtering */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4 flex items-center">
                <Icon name="FunnelIcon" className="w-5 h-5 mr-2 text-blue-500" />
                {t('admin.logging.componentSection', 'Component Filtering')}
              </h2>

              <div className="mb-4">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={loggingConfig.components?.enabled || false}
                    onChange={e =>
                      setLoggingConfig(prev => ({
                        ...prev,
                        components: { ...prev.components, enabled: e.target.checked }
                      }))
                    }
                    className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                  />
                  <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                    {t('admin.logging.enableComponentFilter', 'Enable component filtering')}
                  </span>
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 ml-6">
                  {t(
                    'admin.logging.componentFilterHelp',
                    'When enabled, only logs from the selected components are written. Errors are always written, whichever component logs them.'
                  )}
                </p>
              </div>

              {loggingConfig.components?.enabled && (
                <div className="mb-4 flex gap-2">
                  <button
                    onClick={handleSelectAllComponents}
                    className="px-3 py-1.5 text-sm bg-action hover:bg-action-hover text-white rounded-md transition-colors"
                  >
                    {t('admin.logging.selectAll', 'Select All')}
                  </button>
                  <button
                    onClick={handleDeselectAllComponents}
                    className="px-3 py-1.5 text-sm bg-gray-600 hover:bg-gray-700 text-white rounded-md transition-colors"
                  >
                    {t('admin.logging.deselectAll', 'Deselect All')}
                  </button>
                </div>
              )}

              {loggingConfig.components?.enabled && (
                <div className="space-y-3">
                  {LOG_COMPONENTS.map(component => (
                    <label
                      key={component.id}
                      aria-label={component.name}
                      className="flex items-start p-3 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={loggingConfig.components?.filter?.includes(component.id) || false}
                        onChange={() => handleComponentToggle(component.id)}
                        aria-describedby={`logging-component-${component.id}-description`}
                        className="mt-1 rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                      />
                      <div className="ml-3 flex-1">
                        <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                          {component.nameKey
                            ? t(component.nameKey, component.name)
                            : component.name}
                        </div>
                        <div
                          id={`logging-component-${component.id}-description`}
                          className="text-xs text-gray-600 dark:text-gray-400 mt-1"
                        >
                          {component.descriptionKey
                            ? t(component.descriptionKey, component.description)
                            : component.description}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* PII & Privacy */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-2 flex items-center">
                <Icon name="ShieldCheckIcon" className="w-5 h-5 mr-2 text-blue-500" />
                {t('admin.logging.privacySection', 'PII & Privacy')}
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                {t(
                  'admin.logging.privacyDescription',
                  "Anonymize client IP addresses before they're persisted to logs or the audit log."
                )}
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="logging-anonymize-ip"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t('admin.logging.loggingAnonymizeIp', 'Anonymize IP in structured logs')}
                  </label>
                  <select
                    id="logging-anonymize-ip"
                    value={privacyConfig.loggingAnonymizeIp}
                    onChange={e =>
                      setPrivacyConfig(prev => ({ ...prev, loggingAnonymizeIp: e.target.value }))
                    }
                    className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                  >
                    <option value="off">
                      {t('admin.logging.anonymizeIpOff', 'Off — store IP verbatim')}
                    </option>
                    <option value="mask">
                      {t('admin.logging.anonymizeIpMask', 'Mask — /24 (IPv4) or /48 (IPv6)')}
                    </option>
                    <option value="drop">
                      {t('admin.logging.anonymizeIpDrop', 'Drop — omit the field entirely')}
                    </option>
                  </select>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {t(
                      'admin.logging.loggingAnonymizeIpHelp',
                      'Applies to the IP merged into every log line from the per-request context.'
                    )}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="audit-anonymize-ip"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t('admin.logging.auditAnonymizeIp', 'Anonymize IP in audit log')}
                  </label>
                  <select
                    id="audit-anonymize-ip"
                    value={privacyConfig.auditAnonymizeIp}
                    onChange={e =>
                      setPrivacyConfig(prev => ({ ...prev, auditAnonymizeIp: e.target.value }))
                    }
                    className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                  >
                    <option value="off">
                      {t('admin.logging.anonymizeIpOff', 'Off — store IP verbatim')}
                    </option>
                    <option value="mask">
                      {t('admin.logging.anonymizeIpMask', 'Mask — /24 (IPv4) or /48 (IPv6)')}
                    </option>
                    <option value="drop">
                      {t('admin.logging.anonymizeIpDrop', 'Drop — omit the field entirely')}
                    </option>
                  </select>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {t(
                      'admin.logging.auditAnonymizeIpHelp',
                      'Applies to the `ip` field on each audit entry.'
                    )}
                  </p>
                </div>
              </div>
            </div>

            {/* File Logging */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4 flex items-center">
                <Icon name="DocumentIcon" className="w-5 h-5 mr-2 text-blue-500" />
                {t('admin.logging.fileSection', 'File Logging')}
              </h2>

              <div className="space-y-4">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={loggingConfig.file?.enabled || false}
                    onChange={e =>
                      setLoggingConfig(prev => ({
                        ...prev,
                        file: { ...prev.file, enabled: e.target.checked }
                      }))
                    }
                    className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                  />
                  <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                    {t('admin.logging.enableFileLogging', 'Enable file logging')}
                  </span>
                </label>

                {loggingConfig.file?.enabled && (
                  <div className="ml-6 space-y-3">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        {t('admin.logging.filePath', 'Log File Path')}
                      </label>
                      <input
                        type="text"
                        value={loggingConfig.file?.path || ''}
                        onChange={e =>
                          setLoggingConfig(prev => ({
                            ...prev,
                            file: { ...prev.file, path: e.target.value }
                          }))
                        }
                        className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                      />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          {t('admin.logging.maxSize', 'Max Size (bytes)')}
                        </label>
                        <input
                          type="number"
                          value={loggingConfig.file?.maxSize || 10485760}
                          onChange={e =>
                            setLoggingConfig(prev => ({
                              ...prev,
                              file: { ...prev.file, maxSize: Number.parseInt(e.target.value) }
                            }))
                          }
                          className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                        />
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                          {t('admin.logging.maxFiles', 'Max Files')}
                        </label>
                        <input
                          type="number"
                          value={loggingConfig.file?.maxFiles || 5}
                          onChange={e =>
                            setLoggingConfig(prev => ({
                              ...prev,
                              file: { ...prev.file, maxFiles: Number.parseInt(e.target.value) }
                            }))
                          }
                          className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Authentication Debug Logging */}
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-2 flex items-center">
                <Icon name="ShieldCheckIcon" className="w-5 h-5 mr-2 text-blue-500" />
                {t('admin.logging.authDebugSection', 'Authentication Debug Logging')}
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                {t(
                  'admin.logging.authDebugDescription',
                  'The single place to trace authentication flows — OIDC redirects, token exchange, group mapping, NTLM handshakes. Traces are written at the "info" level, so they appear at the default log level without any further changes and take effect immediately (no restart needed).'
                )}
              </p>

              <div className="space-y-4">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    checked={authDebugConfig.enabled || false}
                    onChange={e =>
                      setAuthDebugConfig(prev => ({ ...prev, enabled: e.target.checked }))
                    }
                    className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                  />
                  <span className="ml-2 text-sm font-medium text-gray-700 dark:text-gray-300">
                    {t('admin.logging.enableAuthDebug', 'Enable authentication debug logging')}
                  </span>
                </label>

                {authDebugConfig.enabled && (
                  <div className="ml-6 space-y-3 border-l-2 border-blue-200 dark:border-blue-800 pl-4">
                    <label className="flex items-center">
                      <input
                        type="checkbox"
                        checked={authDebugConfig.maskTokens !== false}
                        onChange={e =>
                          setAuthDebugConfig(prev => ({ ...prev, maskTokens: e.target.checked }))
                        }
                        className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                      />
                      <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                        {t('admin.logging.maskTokens', 'Mask tokens in logs')}
                      </span>
                    </label>

                    <label className="flex items-center">
                      <input
                        type="checkbox"
                        checked={authDebugConfig.redactPasswords !== false}
                        onChange={e =>
                          setAuthDebugConfig(prev => ({
                            ...prev,
                            redactPasswords: e.target.checked
                          }))
                        }
                        className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                      />
                      <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                        {t('admin.logging.redactPasswords', 'Redact passwords in logs')}
                      </span>
                    </label>

                    <div>
                      <label className="flex items-center">
                        <input
                          type="checkbox"
                          checked={authDebugConfig.includeRawData || false}
                          onChange={e =>
                            setAuthDebugConfig(prev => ({
                              ...prev,
                              includeRawData: e.target.checked
                            }))
                          }
                          className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                        />
                        <span className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                          {t('admin.logging.includeRawData', 'Include raw authentication data')}
                        </span>
                      </label>
                      <p className="text-xs text-amber-700 dark:text-amber-400 mt-1 ml-6">
                        {t(
                          'admin.logging.includeRawDataWarning',
                          'Security risk: logs the full user-info payload and access tokens. Leave off unless actively debugging; disable again afterwards.'
                        )}
                      </p>
                    </div>

                    {/* Provider-specific debug settings */}
                    <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                        {t('admin.logging.authProviders', 'Debug by Provider')}
                      </p>
                      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                        {Object.keys(authDebugConfig.providers || {}).map(provider => (
                          <label key={provider} className="flex items-center">
                            <input
                              type="checkbox"
                              checked={authDebugConfig.providers?.[provider]?.enabled !== false}
                              onChange={e =>
                                setAuthDebugConfig(prev => ({
                                  ...prev,
                                  providers: {
                                    ...prev.providers,
                                    [provider]: { enabled: e.target.checked }
                                  }
                                }))
                              }
                              className="rounded-sm border-gray-300 text-blue-600 focus:ring-action-ring"
                            />
                            <span className="ml-2 text-sm text-gray-700 dark:text-gray-300 capitalize">
                              {provider}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Info Box */}
            <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800 p-4">
              <div className="flex items-start">
                <Icon
                  name="InformationCircleIcon"
                  className="w-5 h-5 mr-2 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                />
                <div className="text-sm text-blue-800 dark:text-blue-300">
                  <p className="font-medium mb-1">{t('common.note', 'Note')}:</p>
                  <ul className="list-disc list-inside space-y-1 text-xs">
                    <li>
                      {t(
                        'admin.logging.note1',
                        'Changes take effect immediately across all server processes'
                      )}
                    </li>
                    <li>
                      {t(
                        'admin.logging.note2',
                        'Log level changes are persisted to platform.json configuration'
                      )}
                    </li>
                    <li>
                      {t(
                        'admin.logging.note3',
                        'Lower levels (error, warn) show fewer messages, higher levels (debug, silly) show more'
                      )}
                    </li>
                    <li>
                      {t(
                        'admin.logging.note4',
                        'Use "info" level for production, "debug" for development'
                      )}
                    </li>
                    <li>
                      {t(
                        'admin.logging.note5',
                        'Authentication debug logging applies immediately (no restart) and its traces are emitted at the "info" level, so they show at the default log level'
                      )}
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
      <SaveSectionsBar disabled={!ready} />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

/** One bar saves the three blocks of this page (see SaveSections). */
function AdminLoggingPage() {
  return (
    <SaveSectionsProvider>
      <LoggingSettings />
    </SaveSectionsProvider>
  );
}

export default AdminLoggingPage;
