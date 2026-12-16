// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { apiClient } from '../../../api/client';
import { fetchModels } from '../../../api/endpoints/models';
import UnifiedUploader from '../../upload/components/UnifiedUploader';
import ProjectInputField from './ProjectInputField';
import { PROJECT_INPUT_TYPE } from '../utils/projectNodeConfig';
import { useTechnicalDetailsToggle } from '../hooks/useTechnicalDetailsToggle';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import useFocusTrap from '../../../shared/hooks/useFocusTrap';
import WorkflowOutline from './WorkflowOutline';
import {
  missingFieldsOf,
  offersModelChoice,
  startDataOf,
  startFieldsOf,
  startValuesOf,
  stepCountOf
} from '../utils/workflowStart';

/** The files of a file field's value: one file or a list. */
const filesOf = value => (Array.isArray(value) ? value : value ? [value] : []);

/**
 * A file or image field: a button that opens the file dialog, and the files
 * chosen, each with a button that removes it. The uploader reads the files;
 * it shows nothing of its own.
 */
function FileField({ variable, value, onChange, disabled }) {
  const { t } = useTranslation();
  const openDialogRef = useRef(null);
  const files = filesOf(value);
  const multiple = variable.multiple || false;
  const remove = index => {
    const rest = files.filter((_file, i) => i !== index);
    onChange(variable.name, multiple ? (rest.length ? rest : undefined) : undefined);
  };
  return (
    <UnifiedUploader
      onFileSelect={fileData => onChange(variable.name, fileData)}
      disabled={disabled}
      fileData={value}
      openDialogRef={openDialogRef}
      config={{
        imageUpload: {
          enabled: variable.type === 'image',
          resizeImages: true,
          maxResizeDimension: 1024,
          supportedFormats: ['image/jpeg', 'image/png', 'image/webp'],
          maxFileSizeMB: variable.maxSizeMB || 10
        },
        fileUpload: {
          enabled: variable.type === 'file',
          maxFileSizeMB: variable.maxSizeMB || 5,
          supportedFormats: variable.accept || [
            'application/pdf',
            'text/plain',
            'text/markdown',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-outlook'
          ]
        },
        allowMultiple: multiple
      }}
    >
      <div className="flex flex-col gap-2">
        <button
          type="button"
          id={`workflow-input-${variable.name}`}
          onClick={() => openDialogRef.current?.()}
          disabled={disabled}
          className="self-start inline-flex items-center gap-2 px-3 py-2 text-sm font-medium border border-button-secondary-border rounded-lg bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg focus:outline-hidden focus:ring-2 focus:ring-focus"
        >
          <Icon name="paper-clip" className="w-4 h-4" aria-hidden="true" />
          {multiple
            ? t('workflows.startModal.chooseFiles', 'Choose files')
            : t('workflows.startModal.chooseFile', 'Choose a file')}
        </button>
        {files.length > 0 && (
          <ul className="flex flex-col gap-1">
            {files.map((file, index) => (
              <li
                key={file.fileName}
                className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm bg-surface-inset border border-line rounded-md"
              >
                <span className="truncate text-fg-secondary-strong">{file.fileName}</span>
                <button
                  type="button"
                  onClick={() => remove(index)}
                  disabled={disabled}
                  aria-label={t('workflows.startModal.removeFile', 'Remove {{name}}', {
                    name: file.fileName
                  })}
                  className="text-fg-muted hover:text-danger rounded-sm focus:outline-hidden focus:ring-2 focus:ring-focus"
                >
                  <Icon name="x" className="w-4 h-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </UnifiedUploader>
  );
}

/**
 * Renders a form field based on variable type
 */
function FormField({ variable, value, onChange, disabled, language, error, fieldRef }) {
  const label = getLocalizedContent(variable.label, language) || variable.name;
  const description = getLocalizedContent(variable.description, language);
  const placeholder = getLocalizedContent(variable.placeholder, language) || '';

  const baseInputClasses = `w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:text-white ${
    error ? 'border-red-400 dark:border-red-500' : 'border-gray-300 dark:border-gray-600'
  }`;

  const errorId = error ? `field-error-${variable.name}` : undefined;
  // The id that ties the label to its control, for every control that is a form element
  const inputId = `workflow-input-${variable.name}`;
  const labelled = variable.type !== PROJECT_INPUT_TYPE;

  return (
    <div className="mb-4" ref={fieldRef}>
      <label
        htmlFor={labelled ? inputId : undefined}
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
      >
        {label}
        {variable.required && (
          <span className="text-red-500 ml-1" aria-hidden="true">
            *
          </span>
        )}
      </label>

      {variable.type === 'file' || variable.type === 'image' ? (
        <FileField variable={variable} value={value} onChange={onChange} disabled={disabled} />
      ) : variable.type === PROJECT_INPUT_TYPE ? (
        <ProjectInputField
          name={variable.name}
          label={label}
          value={value}
          onChange={projectId => onChange(variable.name, projectId)}
          disabled={disabled}
          className={baseInputClasses}
          placeholder={placeholder}
        />
      ) : variable.type === 'select' && variable.options ? (
        <select
          value={value || ''}
          id={inputId}
          aria-describedby={errorId}
          onChange={e => onChange(variable.name, e.target.value)}
          disabled={disabled}
          className={baseInputClasses}
        >
          <option value="">{placeholder || 'Select...'}</option>
          {variable.options.map(opt => (
            <option key={opt.value} value={opt.value}>
              {getLocalizedContent(opt.label, language) || opt.value}
            </option>
          ))}
        </select>
      ) : variable.type === 'textarea' ? (
        <textarea
          value={value || ''}
          id={inputId}
          aria-describedby={errorId}
          onChange={e => onChange(variable.name, e.target.value)}
          disabled={disabled}
          placeholder={placeholder}
          rows={variable.rows || 3}
          className={baseInputClasses}
        />
      ) : variable.type === 'number' ? (
        <input
          type="number"
          value={value || ''}
          id={inputId}
          aria-describedby={errorId}
          onChange={e => onChange(variable.name, e.target.value ? Number(e.target.value) : '')}
          disabled={disabled}
          placeholder={placeholder}
          min={variable.min}
          max={variable.max}
          step={variable.step}
          className={baseInputClasses}
        />
      ) : variable.type === 'date' ? (
        <input
          type="date"
          value={value || ''}
          id={inputId}
          aria-describedby={errorId}
          onChange={e => onChange(variable.name, e.target.value)}
          disabled={disabled}
          className={baseInputClasses}
        />
      ) : variable.type === 'boolean' ? (
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={value || false}
            id={inputId}
            aria-describedby={errorId}
            onChange={e => onChange(variable.name, e.target.checked)}
            disabled={disabled}
            className="w-4 h-4 text-indigo-600 border-gray-300 rounded-sm focus:ring-indigo-500"
          />
          <span className="text-sm text-gray-600 dark:text-gray-400">{description}</span>
        </label>
      ) : (
        // Default to text input
        <input
          type="text"
          value={value || ''}
          id={inputId}
          aria-describedby={errorId}
          onChange={e => onChange(variable.name, e.target.value)}
          disabled={disabled}
          placeholder={placeholder}
          className={baseInputClasses}
        />
      )}

      {description && variable.type !== 'boolean' && (
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{description}</p>
      )}

      {error && (
        <p
          id={errorId}
          role="alert"
          className="mt-1 text-xs text-red-600 dark:text-red-400 flex items-center gap-1"
        >
          <Icon name="exclamation-triangle" className="w-3 h-3" aria-hidden="true" />
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Modal for configuring and starting a workflow execution.
 *
 * @param {Object} props - Component props
 * @param {Object} props.workflow - Workflow definition to start
 * @param {boolean} props.isOpen - Whether modal is open
 * @param {Function} props.onClose - Callback to close modal
 * @param {Function} props.onStarted - Callback when workflow is started (receives execution data)
 * @param {(initialData: Object) => Promise<{data: Object}>} [props.startRequest] - Starts the
 *   run; without it the admin workflow route `/workflows/{id}/execute` is called. A personal
 *   workflow starts through `/user-workflows/{id}/executions`.
 */
function StartWorkflowModal({ workflow, isOpen, onClose, onStarted, startRequest }) {
  const { t, i18n } = useTranslation();
  const acknowledgement = useAiAcknowledgement();
  const currentLanguage = i18n.language;

  const [initialData, setInitialData] = useState({});
  const [selectedModel, setSelectedModel] = useState('');
  const [availableModels, setAvailableModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [showAdvanced, setShowAdvanced] = useState(false);
  const fieldElementsRef = useRef({});
  const dialogRef = useRef(null);
  const [showTechnical] = useTechnicalDetailsToggle();

  // Focus moves into the dialog, stays there, and goes back to the Start button on close
  useFocusTrap(dialogRef, { isActive: Boolean(isOpen && workflow), returnFocusOnDeactivate: true });

  // A checkbox starts as the run would take it, the default of its input: the
  // values are seeded each time the dialog opens for a workflow
  const openFor = isOpen ? workflow : null;
  const [seededFor, setSeededFor] = useState(null);
  if (openFor !== seededFor) {
    setSeededFor(openFor);
    if (openFor) setInitialData(startValuesOf(openFor));
  }

  // The fields of the start node (legacy) or of the Start step (version 2)
  const inputVariables = useMemo(() => startFieldsOf(workflow), [workflow]);

  // Only a legacy workflow with prompt nodes reads a chosen model
  const hasAgentNodes = useMemo(() => offersModelChoice(workflow), [workflow]);

  // Get allowed models from workflow config or use all available
  const allowedModels = useMemo(() => {
    if (!workflow?.allowedModels || workflow.allowedModels.length === 0) {
      return availableModels;
    }
    return availableModels.filter(m => workflow.allowedModels.includes(m.id));
  }, [workflow?.allowedModels, availableModels]);

  // Fetch available models when modal opens
  useEffect(() => {
    if (isOpen && hasAgentNodes && availableModels.length === 0) {
      setLoadingModels(true);
      fetchModels()
        .then(models => {
          // Filter to only enabled models
          const enabledModels = (models || []).filter(m => m.enabled !== false);
          setAvailableModels(enabledModels);

          // Set default model if workflow has a preferred model
          if (workflow?.preferredModel) {
            setSelectedModel(workflow.preferredModel);
          } else {
            // Or use the first default model
            const defaultModel = enabledModels.find(m => m.default);
            if (defaultModel) {
              setSelectedModel(defaultModel.id);
            }
          }
        })
        .catch(err => {
          console.error('Failed to fetch models:', err);
        })
        .finally(() => {
          setLoadingModels(false);
        });
    }
  }, [isOpen, hasAgentNodes, availableModels.length, workflow?.preferredModel]);

  // Check if any required fields are missing
  // judged on the data as it is sent: a blank text or blank lines count as missing
  const missingRequired = useMemo(
    () => missingFieldsOf(inputVariables, startDataOf(workflow, initialData)),
    [inputVariables, workflow, initialData]
  );

  if (!isOpen || !workflow) return null;

  const name = getLocalizedContent(workflow.name, currentLanguage) || workflow.id;
  const description = getLocalizedContent(workflow.description, currentLanguage) || '';

  const handleFieldChange = (fieldName, value) => {
    setInitialData(prev => ({
      ...prev,
      [fieldName]: value
    }));
    setError(null);
    if (fieldErrors[fieldName]) {
      setFieldErrors(prev => {
        const next = { ...prev };
        delete next[fieldName];
        return next;
      });
    }
  };

  const handleStart = async () => {
    // Validate required fields with inline per-field errors
    if (missingRequired.length > 0) {
      const requiredMessage = t('workflows.startModal.fieldRequired', 'This field is required');
      const errors = {};
      missingRequired.forEach(v => {
        errors[v.name] = requiredMessage;
      });
      setFieldErrors(errors);
      setError(null);

      // Scroll the first invalid field into view and focus it
      const first = missingRequired[0];
      const node = fieldElementsRef.current[first.name];
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = node.querySelector('input, select, textarea');
        input?.focus();
      }
      return;
    }

    setSubmitting(true);
    setError(null);
    setFieldErrors({});

    try {
      // Include model selection in initial data if selected
      const values = startDataOf(workflow, initialData);
      const dataToSend = selectedModel ? { ...values, _modelOverride: selectedModel } : values;

      const start = () =>
        startRequest
          ? startRequest(dataToSend)
          : apiClient.post(`/workflows/${workflow.id}/execute`, {
              initialData: dataToSend,
              options: {
                checkpointOnNode: true
              }
            });
      // The AI-use notice has to be confirmed before an LLM run starts (#3326).
      const response = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(start)
        : await start();
      if (!response) return;

      onStarted(response.data);
    } catch (err) {
      console.error('Failed to start workflow:', err);
      setError(
        err.response?.data?.detail ||
          err.message ||
          t('workflows.startError', 'Failed to start workflow')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    if (!submitting) {
      setInitialData({});
      setSelectedModel('');
      setError(null);
      setFieldErrors({});
      setShowAdvanced(false);
      onClose();
    }
  };

  const stepCount = stepCountOf(workflow);

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      {/* Backdrop */}
      <div
        aria-hidden="true"
        className="fixed inset-0 bg-black/50 transition-opacity"
        onClick={handleClose}
      />

      {/* Modal */}
      <div className="flex min-h-full items-center justify-center p-4">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="start-workflow-title"
          className="relative bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-lg w-full max-h-[90vh] overflow-hidden flex flex-col"
        >
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-indigo-100 dark:bg-indigo-900 rounded-full flex items-center justify-center">
                <Icon name="play" className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div>
                <h2
                  id="start-workflow-title"
                  className="text-lg font-semibold text-gray-900 dark:text-white"
                >
                  {t('workflows.startModal.title', 'Start Workflow')}
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">{name}</p>
              </div>
            </div>
            <button
              onClick={handleClose}
              disabled={submitting}
              className="text-gray-500 hover:text-gray-500 dark:hover:text-gray-300 transition-colors focus:outline-hidden focus:ring-2 focus:ring-indigo-500 rounded-sm"
              aria-label={t('common.close', 'Close')}
            >
              <Icon name="x" className="w-6 h-6" aria-hidden="true" />
            </button>
          </div>

          {/* Body - scrollable */}
          <div className="p-4 overflow-y-auto flex-1">
            {/* About this workflow */}
            <div className="mb-4 p-3 bg-gray-50 dark:bg-gray-900/30 border border-gray-200 dark:border-gray-700 rounded-lg">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-1">
                {t('workflows.startModal.aboutTitle', 'About this workflow')}
              </h3>
              {description ? (
                <p className="text-sm text-gray-700 dark:text-gray-200">{description}</p>
              ) : (
                <p className="text-sm text-gray-500 italic">
                  {t('workflows.noDescription', 'No description provided.')}
                </p>
              )}
              <div className="mt-2 text-xs text-gray-500 dark:text-gray-400 flex items-center gap-3 flex-wrap">
                <span className="inline-flex items-center gap-1">
                  <Icon name="cube" className="w-3.5 h-3.5" aria-hidden="true" />
                  {stepCount === 1
                    ? t('workflows.startModal.aboutSteps_one', '{{count}} step', {
                        count: stepCount
                      })
                    : t('workflows.startModal.aboutSteps', '{{count}} steps', {
                        count: stepCount
                      })}
                </span>
                {workflow.version && <span>v{workflow.version}</span>}
              </div>
              {/* A version 2 workflow shows what it will do before it runs. */}
              {workflow.schemaVersion === 2 && Array.isArray(workflow.steps) && (
                <details className="mt-2" data-testid="start-dialog-outline">
                  <summary className="cursor-pointer text-xs font-medium text-link">
                    {t('workflows.outline.show', 'Show the steps')}
                  </summary>
                  <div className="mt-2">
                    <WorkflowOutline workflow={workflow} />
                  </div>
                </details>
              )}
            </div>

            {/* Model selector - show only if workflow has agent nodes */}
            {hasAgentNodes && (
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  <Icon name="cpu-chip" className="w-4 h-4 inline mr-1" />
                  {t('workflows.startModal.model', 'Model')}
                </label>
                {loadingModels ? (
                  <div className="flex items-center gap-2 text-sm text-gray-500">
                    <LoadingSpinner size="sm" />
                    {t('workflows.startModal.loadingModels', 'Loading models...')}
                  </div>
                ) : (
                  <select
                    value={selectedModel}
                    onChange={e => setSelectedModel(e.target.value)}
                    disabled={submitting}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                  >
                    <option value="">
                      {t('workflows.startModal.defaultModel', 'Use workflow default')}
                    </option>
                    {allowedModels.map(model => (
                      <option key={model.id} value={model.id}>
                        {getLocalizedContent(model.name, currentLanguage) || model.id}
                        {model.default ? ` (${t('common.default', 'Default')})` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {t(
                    'workflows.startModal.modelHelp',
                    'Select which AI model to use for this workflow'
                  )}
                </p>
              </div>
            )}

            {/* Dynamic form fields */}
            {inputVariables.length > 0 ? (
              <div className="mb-4">
                <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                  {t('workflows.startModal.inputFields', 'Input')}
                </h3>
                {inputVariables.map(variable => (
                  <FormField
                    key={variable.name}
                    variable={variable}
                    value={initialData[variable.name]}
                    onChange={handleFieldChange}
                    disabled={submitting}
                    language={currentLanguage}
                    error={fieldErrors[variable.name]}
                    fieldRef={node => {
                      fieldElementsRef.current[variable.name] = node;
                    }}
                  />
                ))}
              </div>
            ) : (
              // No input variables - show simple message input or just info
              <div className="mb-4">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  {t('workflows.startModal.message', 'Message (optional)')}
                </label>
                {/* Sent as `input`, the name a chat message has too, so a step
                    reads it as {{input}} however the run was started (AX-B12). */}
                <textarea
                  value={initialData.input || ''}
                  onChange={e => handleFieldChange('input', e.target.value)}
                  disabled={submitting}
                  rows={3}
                  placeholder={t(
                    'workflows.startModal.messagePlaceholder',
                    'Enter your message or leave empty to start with defaults...'
                  )}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                />
              </div>
            )}

            {/* Advanced: Raw JSON (only when technical details are on) */}
            {showTechnical && (
              <div className="mb-4">
                <button
                  type="button"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  <Icon
                    name={showAdvanced ? 'chevron-down' : 'chevron-right'}
                    className="w-4 h-4"
                    aria-hidden="true"
                  />
                  {t('workflows.startModal.advanced', 'Advanced: Raw JSON')}
                </button>

                {showAdvanced && (
                  <div className="mt-2">
                    <textarea
                      value={JSON.stringify(initialData, null, 2)}
                      onChange={e => {
                        try {
                          setInitialData(JSON.parse(e.target.value));
                          setError(null);
                        } catch {
                          // Allow typing even if JSON is invalid temporarily
                        }
                      }}
                      disabled={submitting}
                      rows={6}
                      placeholder='{"key": "value"}'
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white font-mono text-sm"
                    />
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      {t(
                        'workflows.startModal.advancedHelp',
                        'Edit raw JSON data directly. Changes here override form fields.'
                      )}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Error message (validation-level / general) */}
            {error && (
              <div
                role="alert"
                className="p-3 bg-red-100 border border-red-300 rounded-lg text-red-700 text-sm mb-4"
              >
                {error}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-3 p-4 border-t border-gray-200 dark:border-gray-700">
            <button
              onClick={handleClose}
              disabled={submitting}
              className="px-4 py-2 text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg font-medium transition-colors"
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              onClick={handleStart}
              disabled={submitting}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium transition-colors flex items-center gap-2"
            >
              {submitting ? (
                <>
                  <LoadingSpinner size="sm" />
                  {t('workflows.startModal.starting', 'Starting...')}
                </>
              ) : (
                <>
                  <Icon name="play" className="w-4 h-4" />
                  {t('workflows.startModal.start', 'Start Workflow')}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default StartWorkflowModal;
