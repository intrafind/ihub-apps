// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import DynamicLanguageEditor from '../../../shared/components/DynamicLanguageEditor';
import Switch from '../../../shared/components/Switch';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import ContentAccessSection from '../components/ContentAccessSection';
import WorkflowChatIntegrationSection from '../components/WorkflowChatIntegrationSection';
import {
  createAdminWorkflow,
  deleteAdminWorkflow,
  fetchAdminApps,
  fetchAdminWorkflow,
  getAdminApiErrorMessage,
  updateAdminWorkflow
} from '../../../api/adminApi';
import { workflowSaveErrorMessage } from '../../workflows/editor/workflowSaveError';
import { createStepWorkflowStarter } from '../../workflows/editor/steps/stepListModel';
import { isStepWorkflow } from '../../workflows/utils/workflowStart';
import { appsUsingWorkflow, withCleanToolDescription } from '../../workflows/utils/chatIntegration';
import AdminLoadError from '../components/AdminLoadError';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import AdminSaveBar from '../components/AdminSaveBar';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { deleteConfirmText } from '../utils/confirmText';
import { getLocalizedContent } from '../../../utils/localizeContent';
/**
 * Admin page for editing or creating a single workflow definition.
 * Provides metadata editing, group-based permissions, and a full JSON editor.
 *
 * URL patterns:
 * - /admin/workflows/new  : Create a new workflow
 * - /admin/workflows/:id  : Edit an existing workflow
 *
 * Follows the same patterns as AdminPromptEditPage.jsx.
 */
function AdminWorkflowEditPage() {
  const { t, i18n } = useTranslation();
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();
  const { id } = useParams();
  const navigate = useNavigate();
  const isNewWorkflow = !id;

  const [loading, setLoading] = useState(!isNewWorkflow);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [jsonError, setJsonError] = useState(null);

  // Workflow JSON as a string for the textarea editor
  const [jsonText, setJsonText] = useState('');

  // Parsed workflow data for the metadata form fields
  const [workflowData, setWorkflowData] = useState(null);
  const [initialData, setInitialData] = useState(null);

  // All app configs, to tell which apps list this workflow. Null while
  // loading or when the list could not be read — the section then simply
  // does not warn about assignments.
  const [apps, setApps] = useState(null);

  const { blocker, markSaved, isDirty } = useUnsavedChanges(initialData, workflowData);

  useEffect(() => {
    let cancelled = false;
    fetchAdminApps()
      .then(data => {
        if (!cancelled) setApps(Array.isArray(data) ? data : []);
      })
      .catch(err => console.warn('Could not load apps for the chat integration check:', err));
    return () => {
      cancelled = true;
    };
  }, []);

  const assignedApps = useMemo(
    () => (apps ? appsUsingWorkflow(apps, workflowData?.id) : null),
    [apps, workflowData?.id]
  );

  /**
   * Returns the template used for new workflows: a workflow of the new steps
   * with its Start step, so it saves right away and opens in the step list.
   * Old node types can no longer be added.
   * @returns {Object} Default workflow configuration
   */
  const getDefaultWorkflow = () => createStepWorkflowStarter();

  useEffect(() => {
    if (!isNewWorkflow) {
      void loadWorkflow();
    } else {
      const defaultWf = getDefaultWorkflow();
      setWorkflowData(defaultWf);
      setInitialData(defaultWf);
      setJsonText(JSON.stringify(defaultWf, null, 2));
    }
  }, [id, isNewWorkflow]); // eslint-disable-line @eslint-react/exhaustive-deps

  /**
   * Loads an existing workflow definition by ID from the API.
   */
  const loadWorkflow = async () => {
    try {
      setLoading(true);
      setError(null);

      const workflow = await fetchAdminWorkflow(id);

      if (!workflow) {
        throw new Error('Workflow not found');
      }

      setWorkflowData(workflow);
      setInitialData(workflow);
      setJsonText(JSON.stringify(workflow, null, 2));
    } catch (err) {
      console.error('Error loading workflow:', err);
      setError(getAdminApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  /**
   * Handles changes to the JSON textarea.
   * Validates JSON on each change and updates the parsed data if valid.
   * @param {string} text - The raw JSON text from the textarea
   */
  const handleJsonChange = text => {
    setJsonText(text);
    setJsonError(null);

    try {
      const parsed = JSON.parse(text);
      setWorkflowData(parsed);
      setJsonError(null);
    } catch (err) {
      setJsonError(err.message);
    }
  };

  /**
   * Handles changes to metadata form fields.
   * Updates both the parsed data object and the JSON text representation.
   * @param {string} field - Dot-notation field path (e.g., 'name.en')
   * @param {*} value - The new field value
   */
  const handleMetadataChange = (field, value) => {
    const updated = { ...workflowData };

    // Support nested field paths like 'name.en'
    const parts = field.split('.');
    const isUnsafeKey = key => key === '__proto__' || key === 'constructor' || key === 'prototype';

    let target = updated;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i];
      // Prevent prototype pollution via unsafe path segments
      if (isUnsafeKey(segment)) {
        return;
      }
      // Copy each level on the way down: the nested objects are shared with the saved
      // baseline, and writing into them would change the baseline with the edit, so the
      // page would not see anything to save.
      target[segment] =
        Object.hasOwn(target, segment) && target[segment] != null ? { ...target[segment] } : {};
      target = target[segment];
    }

    const lastKey = parts.at(-1);
    if (isUnsafeKey(lastKey)) {
      return;
    }
    target[lastKey] = value;

    setWorkflowData(updated);
    setJsonText(JSON.stringify(updated, null, 2));
    setJsonError(null);
  };

  /**
   * Handles changes from DynamicLanguageEditor for localized fields.
   * @param {string} field - Top-level field name (e.g., 'name', 'description')
   * @param {Object} value - The localized object { en: '...', de: '...' }
   */
  const handleLocalizedChange = (field, value) => {
    const updated = { ...workflowData, [field]: value };
    setWorkflowData(updated);
    setJsonText(JSON.stringify(updated, null, 2));
    setJsonError(null);
  };

  /**
   * Merges a patch into `chatIntegration`. Built immutably (unlike
   * handleMetadataChange, which writes into the nested object it shares with
   * the previous state) so the unsaved-changes check sees the edit. A key
   * patched to `undefined` is removed, so the default output format leaves no
   * `outputFormat` behind.
   *
   * Refused while the JSON editor holds invalid JSON: `workflowData` is then
   * the last valid parse, and rewriting the JSON from it would throw away
   * everything typed since. The section is disabled meanwhile.
   * @param {Object} patch - Fields to set on chatIntegration
   */
  const handleChatIntegrationChange = patch => {
    if (jsonError) return;
    const chatIntegration = { ...workflowData.chatIntegration, ...patch };
    Object.keys(patch).forEach(key => {
      if (patch[key] === undefined) delete chatIntegration[key];
    });
    const updated = { ...workflowData, chatIntegration };
    setWorkflowData(updated);
    setJsonText(JSON.stringify(updated, null, 2));
    setJsonError(null);
  };

  /**
   * Saves the workflow to the server.
   * Creates a new workflow or updates an existing one.
   */
  const handleSave = async () => {
    try {
      setSaving(true);
      setError(null);

      // Ensure JSON is valid
      if (jsonError) {
        throw new Error(t('admin.workflows.invalidJson', 'Please fix JSON errors before saving'));
      }

      // Parse the latest JSON text
      let dataToSave;
      try {
        dataToSave = JSON.parse(jsonText);
      } catch (err) {
        throw new Error(`Invalid JSON: ${err.message}`);
      }
      // A language added under "Description for the model" but left empty
      // would be rejected by the schema; drop it instead.
      dataToSave = withCleanToolDescription(dataToSave);

      // Validate required fields
      if (!dataToSave.id) {
        throw new Error(t('admin.workflows.idRequired', 'Workflow ID is required'));
      }
      if (!dataToSave.name) {
        throw new Error(t('admin.workflows.nameRequired', 'Workflow name is required'));
      }

      if (isNewWorkflow) {
        await createAdminWorkflow(dataToSave);
      } else {
        await updateAdminWorkflow(id, dataToSave);
      }

      markSaved();
      navigate('/admin/workflows');
    } catch (err) {
      console.error('Error saving workflow:', err);
      setError(workflowSaveErrorMessage(err) || 'Failed to save workflow');
    } finally {
      setSaving(false);
    }
  };

  /**
   * Drops the unsaved edits: the form fields and the JSON editor go back to the
   * saved workflow, and the error of a refused save is cleared.
   */
  const handleDiscard = () => {
    setWorkflowData(initialData);
    setJsonText(JSON.stringify(initialData, null, 2));
    setJsonError(null);
    setError(null);
  };

  /**
   * Asks for a named confirmation, deletes the workflow and returns to the
   * list. A failure stays in the dialog.
   */
  const handleDelete = () => {
    requestConfirm({
      ...deleteConfirmText({
        typeKey: 'workflow',
        typeFallback: 'workflow',
        name: getLocalizedContent(workflowData?.name, i18n.language) || id,
        t
      }),
      action: async () => {
        await deleteAdminWorkflow(id);
        // The workflow is gone: its unsaved edits must not block leaving the page.
        markSaved();
        navigate('/admin/workflows');
      }
    });
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  return (
    <div>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <AdminBreadcrumb
          crumbs={[
            { label: t('documentTitle.admin', 'Admin'), href: '/admin' },
            { label: t('admin.nav.workflows', 'Workflows'), href: '/admin/workflows' },
            {
              label: isNewWorkflow
                ? t('admin.breadcrumbs.newWorkflow', 'New Workflow')
                : (workflowData?.name?.en ?? id)
            }
          ]}
        />
        {/* Header */}
        <div className="md:flex md:items-center md:justify-between mb-6">
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {isNewWorkflow
                ? t('admin.workflows.createNew', 'Create New Workflow')
                : t('admin.workflows.editWorkflow', 'Edit Workflow')}
            </h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              {isNewWorkflow
                ? t('admin.workflows.createDescription', 'Create a new agentic workflow definition')
                : t(
                    'admin.workflows.editDescription',
                    'Edit workflow configuration and permissions'
                  )}
            </p>
          </div>
          <div className="mt-4 flex space-x-3 md:mt-0 md:ml-4">
            {!isNewWorkflow && (
              <button
                onClick={handleDelete}
                disabled={saving}
                className="inline-flex items-center px-4 py-2 border border-red-300 dark:border-red-700 rounded-md shadow-xs text-sm font-medium text-red-700 dark:text-red-400 bg-white dark:bg-gray-800 hover:bg-red-50 dark:hover:bg-red-900/20 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-red-500 disabled:opacity-50"
              >
                <Icon name="trash" className="h-4 w-4 mr-2" />
                {t('common.delete', 'Delete')}
              </button>
            )}
            {!isNewWorkflow && (
              <button
                onClick={() =>
                  navigate(
                    isStepWorkflow(workflowData)
                      ? `/admin/workflows/${id}/edit`
                      : `/admin/workflows/new/edit?convert=${encodeURIComponent(id)}`
                  )
                }
                className="inline-flex items-center px-4 py-2 border border-indigo-300 dark:border-indigo-700 rounded-md shadow-xs text-sm font-medium text-indigo-700 dark:text-indigo-400 bg-white dark:bg-gray-800 hover:bg-indigo-50 dark:hover:bg-indigo-900/20 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
              >
                <Icon name="edit" className="h-4 w-4 mr-2" />
                {isStepWorkflow(workflowData)
                  ? t('admin.workflows.openStepEditor', 'Edit the steps')
                  : t('admin.workflows.convert', 'Convert to steps')}
              </button>
            )}
            <button
              onClick={() => navigate('/admin/workflows')}
              className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-xs text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
            >
              <Icon name="arrow-left" className="h-4 w-4 mr-2" />
              {t('common.back', 'Back')}
            </button>
          </div>
        </div>

        {/* Error display */}
        {error && (
          <AdminLoadError
            title={t('common.error', 'Error')}
            message={error}
            framed={false}
            className="mb-6"
            action={null}
          />
        )}

        {workflowData && (
          <>
            {/* Workflow Metadata Section */}
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-6 mb-6 border border-gray-200 dark:border-gray-700">
              <h2 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-4">
                {t('admin.workflows.metadata', 'Workflow Metadata')}
              </h2>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                {/* ID Field */}
                <div>
                  <label
                    htmlFor="workflow-id"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('admin.workflows.field.id', 'Workflow ID')}
                  </label>
                  <input
                    type="text"
                    id="workflow-id"
                    value={workflowData.id || ''}
                    onChange={e => handleMetadataChange('id', e.target.value)}
                    disabled={!isNewWorkflow}
                    className="mt-1 block w-full border border-admin-control-border dark:border-admin-control-border-dark rounded-md shadow-xs py-2 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm disabled:bg-gray-100 dark:disabled:bg-gray-600 disabled:cursor-not-allowed"
                    placeholder="my-workflow"
                  />
                  {!isNewWorkflow && (
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      {t(
                        'admin.workflows.idReadOnly',
                        'Workflow ID cannot be changed after creation'
                      )}
                    </p>
                  )}
                </div>

                {/* Version Field */}
                <div>
                  <label
                    htmlFor="workflow-version"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('admin.workflows.field.version', 'Version')}
                  </label>
                  <input
                    type="text"
                    id="workflow-version"
                    value={workflowData.version || ''}
                    onChange={e => handleMetadataChange('version', e.target.value)}
                    className="mt-1 block w-full border border-admin-control-border dark:border-admin-control-border-dark rounded-md shadow-xs py-2 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                    placeholder="1.0.0"
                  />
                </div>

                {/* Name (localized) */}
                <div className="sm:col-span-2">
                  <DynamicLanguageEditor
                    label={
                      <span>
                        {t('admin.workflows.field.name', 'Name')}
                        <span className="text-red-500 ml-1">*</span>
                      </span>
                    }
                    value={workflowData.name || {}}
                    onChange={value => handleLocalizedChange('name', value)}
                    required={true}
                  />
                </div>

                {/* Description (localized) */}
                <div className="sm:col-span-2">
                  <DynamicLanguageEditor
                    label={t('admin.workflows.field.description', 'Description')}
                    value={workflowData.description || {}}
                    onChange={value => handleLocalizedChange('description', value)}
                    type="textarea"
                  />
                </div>

                {/* Max Execution Time */}
                <div className="sm:col-span-2">
                  <label
                    htmlFor="maxExecutionTime"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('admin.workflows.maxExecutionTime', 'Longest time a run may take (seconds)')}
                  </label>
                  <input
                    type="number"
                    id="maxExecutionTime"
                    min={1}
                    max={3600}
                    value={
                      workflowData.config?.maxExecutionTime
                        ? Math.round(workflowData.config.maxExecutionTime / 1000)
                        : ''
                    }
                    placeholder={t('admin.workflows.maxExecutionTimeNone', 'No limit')}
                    aria-describedby="maxExecutionTimeHelp"
                    onChange={e => {
                      const seconds = Number.parseInt(e.target.value, 10);
                      handleMetadataChange(
                        'config.maxExecutionTime',
                        seconds > 0 ? Math.min(seconds * 1000, 3600000) : undefined
                      );
                    }}
                    className="mt-1 block w-full rounded-md border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-xs focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm"
                  />
                  <p
                    id="maxExecutionTimeHelp"
                    className="mt-1 text-xs text-gray-500 dark:text-gray-400"
                  >
                    {t(
                      'admin.workflows.maxExecutionTimeHelp',
                      'A run that works longer than this is stopped. The time it waits for a person does not count. Leave it empty for no limit. A chat waits 5 minutes when it is empty. At most 3600 s (1 h).'
                    )}
                  </p>
                </div>

                {/* Enabled Toggle */}
                <div className="sm:col-span-2">
                  <div className="flex items-center">
                    {/* Named by the state text beside it, so the name matches what is shown. */}
                    <Switch
                      checked={workflowData.enabled !== false}
                      onChange={enabled => handleMetadataChange('enabled', enabled)}
                      aria-labelledby="workflow-enabled-label"
                    />
                    <span
                      id="workflow-enabled-label"
                      className="ml-3 text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {workflowData.enabled !== false
                        ? t('admin.workflows.enabled', 'Enabled')
                        : t('admin.workflows.disabled', 'Disabled')}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <WorkflowChatIntegrationSection
              workflow={workflowData}
              onChange={handleChatIntegrationChange}
              assignedApps={assignedApps}
              disabled={Boolean(jsonError)}
            />

            {/* JSON Editor Section */}
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-6 mb-6 border border-gray-200 dark:border-gray-700">
              <h2 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-2">
                {t('admin.workflows.jsonEditor', 'Workflow as JSON')}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                {t(
                  'admin.workflows.jsonEditorHelp',
                  'Edit the complete workflow configuration as JSON. Changes here will override the metadata fields above.'
                )}
              </p>

              {jsonError && (
                <div className="mb-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md p-3">
                  <div className="flex">
                    <Icon name="exclamation-triangle" className="h-4 w-4 text-yellow-400 mt-0.5" />
                    <div className="ml-2">
                      <p className="text-sm text-yellow-800 dark:text-yellow-300">
                        {t('admin.workflows.jsonValidationError', 'JSON Validation Error:')}{' '}
                        {jsonError}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              <textarea
                value={jsonText}
                onChange={e => handleJsonChange(e.target.value)}
                rows={25}
                className={`w-full px-3 py-2 border rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 font-mono text-sm bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 ${
                  jsonError
                    ? 'border-yellow-300 dark:border-yellow-700'
                    : 'border-admin-control-border dark:border-admin-control-border-dark'
                }`}
                style={{ fontFamily: 'monospace', tabSize: 2 }}
                spellCheck={false}
              />
            </div>

            {/* Group access — which groups may run this workflow (groups.json) */}
            {!isNewWorkflow && (
              <ContentAccessSection resourceType="workflows" resourceId={id} className="mb-6" />
            )}
          </>
        )}
      </div>

      {/*
        Text the JSON editor cannot parse yet is a change too, although the form data
        keeps its last valid state: the bar shows, and Save names the JSON error.
      */}
      <AdminSaveBar
        dirty={isDirty || Boolean(jsonError)}
        saving={saving}
        saveLabel={isNewWorkflow ? t('admin.ui.saveBar.create', 'Create') : undefined}
        onSave={() => void handleSave()}
        onDiscard={handleDiscard}
      />

      <UnsavedChangesDialog blocker={blocker} />
      <ConfirmDialog {...confirmDialogProps} />
    </div>
  );
}

export default AdminWorkflowEditPage;
