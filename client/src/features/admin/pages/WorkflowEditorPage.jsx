// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, lazy, useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import useSurface from '../../../shared/hooks/useSurface';
import { workflowSaveErrorMessage } from '../../workflows/editor/workflowSaveError';
import useStepCatalog from '../../workflows/editor/steps/useStepCatalog';
import StepListEditor from '../../workflows/editor/steps/StepListEditor';
import WorkflowConversation, {
  OpenConversationButton
} from '../../workflows/editor/steps/WorkflowConversation';
import useWorkflowConversation from '../../workflows/editor/steps/useWorkflowConversation';
import { userWorkflowErrorMessage } from '../../workflows/utils/userWorkflowErrors';
import { draftAdminWorkflow, testAdminWorkflow } from '../../../api/endpoints/userWorkflows';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import FlowEditor from '../../workflows/editor/flow/FlowEditor';
import {
  createStepWorkflowStarter,
  normalizeStepWorkflow,
  stepIdOfPointer
} from '../../workflows/editor/steps/stepListModel';
import { isStepWorkflow } from '../../workflows/utils/workflowStart';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { APP_ID_PATTERN } from '../../../../../shared/validationPatterns.js';
import AdminSaveBar from '../components/AdminSaveBar';
import ConvertReport from '../../workflows/editor/ConvertReport';
import WhenItRunsSection from '../../workflows/editor/triggers/WhenItRunsSection';
import { triggersToSave, withMailInputs } from '../../workflows/editor/triggers/triggerModel';
import {
  fetchAdminWorkflowTriggers,
  newAdminWorkflowTriggerSecret
} from '../../../api/endpoints/workflowTriggers';

// The run view and its result viewers load when somebody tests.
const WorkflowTestPanel = lazy(() => import('../../workflows/components/WorkflowTestPanel'));

/**
 * What a failed save or test said about each step: the problem's `errors[]` whose
 * pointer names a step (`/steps/3/instructions`), by step id.
 *
 * @param {Error & {response?: {data?: object}}} err - As axios throws it, or wrapped (`originalError`).
 * @param {Object[]} steps - The steps as sent.
 * @returns {Object<string, string[]>}
 */
function problemsByStep(err, steps) {
  const byStep = {};
  const response = err?.originalError?.response || err?.response;
  for (const issue of response?.data?.errors || []) {
    const stepId = stepIdOfPointer(issue?.pointer, steps);
    if (!stepId || !issue.message) continue;
    byStep[stepId] ??= [];
    byStep[stepId].push(issue.message);
  }
  return byStep;
}

/**
 * The workflow as a save sends it: the triggers without what the server shows
 * beside them (`hasSecret`, `owner`).
 */
function forSave(workflow) {
  if (!Array.isArray(workflow?.triggers)) return workflow;
  return { ...workflow, triggers: triggersToSave(workflow.triggers) };
}

/** The ID dialog opens on its field. Outside the component, so it runs once per mount. */
const focusOnMount = node => node?.focus();

/** Same character class enforced by validateIdForPath() on the server. */
// Workflow IDs follow the app ID rule: lowercase only (workflowConfigSchema).
const VALID_ID_PATTERN = APP_ID_PATTERN;

/**
 * What the editor shows for a workflow of the removed engine: that it no longer
 * starts, and the way to a draft of steps. There is nothing to edit.
 *
 * @param {Object} props
 * @param {string} props.id - The workflow.
 */
function OldWorkflowNotice({ id }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <section
      className="mx-auto mt-8 max-w-2xl rounded-md border border-warning bg-warning-subtle p-4"
      aria-labelledby="old-workflow-heading"
      data-testid="old-workflow-notice"
    >
      <div className="flex items-start gap-3">
        <Icon name="exclamation-triangle" className="h-5 w-5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <h2 id="old-workflow-heading" className="text-base font-semibold text-fg">
            {t('workflows.editor.oldFormatTitle', 'This workflow can no longer be edited here')}
          </h2>
          <p className="mt-1 text-sm text-fg-secondary">
            {t(
              'workflows.editor.oldFormatBody',
              'It was built for the old workflow engine, which was removed, so it no longer starts. Convert it to get a draft of steps. This workflow stays as it is until you delete it.'
            )}
          </p>
          <Button
            className="mt-4"
            onClick={() => navigate(`/admin/workflows/new/edit?convert=${encodeURIComponent(id)}`)}
          >
            {t('admin.workflows.convert', 'Convert to steps')}
          </Button>
        </div>
      </div>
    </section>
  );
}

/**
 * Admin page for editing a workflow of steps, as a list or as a flow. A
 * workflow of the removed engine opens with {@link OldWorkflowNotice}. Saves
 * through the workflow API.
 *
 * Route: /admin/workflows/:id/edit
 */
function WorkflowEditorPage() {
  // The editor is full screen, outside AdminLayout, so it marks the admin surface itself.
  useSurface('admin');
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const [searchParams] = useSearchParams();
  // A new workflow made from a legacy one: /admin/workflows/new/edit?convert=<id>.
  const convertFrom = id === 'new' ? searchParams.get('convert') : null;
  // What the conversion said about each legacy node; null when nothing was converted.
  const [convertReport, setConvertReport] = useState(null);
  const [workflow, setWorkflow] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null); // { kind: 'success'|'error', message }
  // The models and tools the step forms offer.
  const stepCatalog = useStepCatalog({ tools: 'admin' });
  // The groups an Ask a person step may name as who answers; [] while they load or failed.
  const [approverGroups, setApproverGroups] = useState([]);
  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => apiClient.get('/admin/groups'))
      .then(response => {
        if (!active) return;
        const groups = response?.data?.groups || {};
        setApproverGroups(
          Object.entries(groups)
            .filter(([groupId]) => groupId !== 'anonymous')
            .map(([groupId, group]) => ({ id: groupId, name: group?.name || groupId }))
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  // Pending save waiting for an ID: { updated } while the ID dialog is open
  const [idDialog, setIdDialog] = useState(null);
  const [idValue, setIdValue] = useState('');

  const isNew = id === 'new';
  const isSteps = isStepWorkflow(workflow);
  // The step list as the editor holds it right now; null until the first change.
  const [stepsDraft, setStepsDraft] = useState(null);
  // How a version 2 workflow is shown: as a list or as a flow. The view never
  // changes the workflow.
  const [stepView, setStepView] = useState('list');
  // What the last save said about each step: step id → messages.
  const [stepProblems, setStepProblems] = useState({});
  // What the server knows of each saved trigger: trigger id → its row
  // (owner, pause, last outcome).
  const [triggerStates, setTriggerStates] = useState({});

  // Unsaved-changes guard (AX-B6): compare the steps the editor would save with
  // those it was opened from. They are compared in the order the list editor
  // keeps them, so opening a hand-written file does not count as a change.
  // While loading, and for a workflow of the removed engine, nothing is dirty.
  const loadedShape = useMemo(
    () => (isSteps ? normalizeStepWorkflow(workflow) : null),
    [workflow, isSteps]
  );
  // After a save the baseline is exactly what was sent.
  const [savedShapeAfterSave, setSavedShapeAfterSave] = useState(null);
  const savedShape = savedShapeAfterSave ?? loadedShape;
  const editedShape = isSteps ? (stepsDraft ?? savedShape) : savedShape;
  const { blocker, markSaved, isDirty } = useUnsavedChanges(savedShape, editedShape);
  // The editors keep what is open and selected themselves. Discard mounts new
  // ones (a new key) from the saved workflow.
  const [editorKey, setEditorKey] = useState(0);
  // Why the last save failed, shown next to the bar as well as in the toast.
  const [saveError, setSaveError] = useState(null);

  /** Loads whom each trigger runs as, its pause and its last outcome. */
  const loadTriggerStates = useCallback(async workflowId => {
    if (!workflowId) return;
    try {
      const response = await fetchAdminWorkflowTriggers({ workflow: workflowId });
      const items = Array.isArray(response?.items) ? response.items : [];
      setTriggerStates(
        Object.fromEntries(items.filter(item => !item.personal).map(item => [item.triggerId, item]))
      );
    } catch {
      // The section still shows the triggers; only their state is missing.
      setTriggerStates({});
    }
  }, []);

  // Ids of the triggers that are saved: only those can get a secret.
  const savedTriggerIds = useMemo(
    () => new Set((workflow?.triggers || []).map(trigger => trigger.id)),
    [workflow]
  );

  // The conversation beside the list changes the steps like a change by hand
  // does: unsaved. It keeps the connections an admin set.
  const [conversing, setConversing] = useState(false);
  const conversation = useWorkflowConversation({
    workflow: editedShape,
    onChange: setStepsDraft,
    draft: draftAdminWorkflow,
    language: i18n.language,
    keepHandWiring: true,
    keepLanguages: !isNew,
    tools: stepCatalog.tools
  });
  const { changeByHand, drafting, reset: resetConversation, usedChat, chatSaved } = conversation;
  const { ask } = conversation;
  // A failed test goes to the conversation, which opens for it beside the list.
  const fixInConversation = useCallback(
    text => {
      setStepView('list');
      setConversing(true);
      ask(text);
    },
    [ask]
  );
  // How the workflow was built, for the usage numbers of the server.
  const builtBy = isNew && convertFrom ? 'converted' : usedChat ? 'chat' : 'list';
  // The test of the steps as they stand, beside them.
  const [testing, setTesting] = useState(false);
  const closeTest = useCallback(() => setTesting(false), []);
  const showTestProblems = useCallback(
    err => setStepProblems(err ? problemsByStep(err, editedShape?.steps || []) : {}),
    [editedShape]
  );
  // The flow view has no list to put it beside, but keeps it for the way back.
  const showConversation = conversing && stepView === 'list';

  const handleTriggersChange = useCallback(
    triggers =>
      changeByHand({
        ...withMailInputs(editedShape, editedShape?.triggers, triggers),
        triggers
      }),
    [editedShape, changeByHand]
  );

  const handleNewSecret = useCallback(
    async triggerId => {
      const response = await newAdminWorkflowTriggerSecret(id, triggerId);
      return response.secret;
    },
    [id]
  );

  const showToast = useCallback((kind, message) => {
    setToast({ kind, message });
    setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => {
    const loadWorkflow = async () => {
      setStepsDraft(null);
      setStepProblems({});
      setSavedShapeAfterSave(null);
      setTriggerStates({});
      setConvertReport(null);
      if (isNew && convertFrom) {
        // The converted draft is an unsaved change of an empty workflow: the
        // bar offers Create, and leaving asks first. Nothing is saved yet.
        try {
          const response = await apiClient.post(
            `/workflows/${encodeURIComponent(convertFrom)}/_convert`,
            { language: String(i18n.language || 'en').split('-')[0] }
          );
          setWorkflow(createStepWorkflowStarter());
          setStepsDraft(normalizeStepWorkflow(response.data.workflow));
          setConvertReport(response.data.report || []);
        } catch (err) {
          setError(
            err.response?.data?.detail ||
              err.message ||
              t('admin.workflows.convertFailed', 'The workflow could not be converted')
          );
        } finally {
          setLoading(false);
        }
        return;
      }
      if (isNew) {
        // A new workflow is built from the new steps: Start only, valid the
        // moment it saves.
        setWorkflow(createStepWorkflowStarter());
        setLoading(false);
        return;
      }

      try {
        const response = await apiClient.get(`/workflows/${id}`);
        setWorkflow(response.data);
        if (isStepWorkflow(response.data)) void loadTriggerStates(id);
      } catch (err) {
        setError(err.message || t('workflows.editor.loadFailed', 'Failed to load workflow'));
      } finally {
        setLoading(false);
      }
    };

    void loadWorkflow();
  }, [id, isNew, convertFrom, i18n.language, t, loadTriggerStates]);

  /**
   * Persists a workflow object (POST for new, PUT for existing).
   *
   * @returns {Promise<string|null>} The saved workflow's id, or null if the
   * save failed — callers that chain further requests need to know.
   */
  const persistWorkflow = useCallback(
    async updated => {
      setSaving(true);
      setSaveError(null);
      setStepProblems({});
      try {
        if (isNew) {
          await apiClient.post('/workflows', forSave(updated), { params: { builtBy } });
          // Saved: moving to the new workflow's own URL loses nothing.
          markSaved();
          navigate(`/admin/workflows/${updated.id}/edit`, { replace: true });
        } else {
          await apiClient.put(`/workflows/${id}`, forSave(updated), { params: { builtBy } });
          // A trigger that changed now runs as the admin who saved it.
          void loadTriggerStates(id);
        }
        setWorkflow(updated);
        setSavedShapeAfterSave(updated);
        chatSaved();
        showToast('success', t('workflows.editor.saveSuccess', 'Workflow saved'));
        return updated.id || id;
      } catch (err) {
        const failure = t('workflows.editor.saveFailed', 'Save failed: {{message}}', {
          message: workflowSaveErrorMessage(err)
        });
        setSaveError(failure);
        showToast('error', failure);
        setStepProblems(problemsByStep(err, updated.steps));
        return null;
      } finally {
        setSaving(false);
      }
    },
    [isNew, id, navigate, t, showToast, markSaved, loadTriggerStates, builtBy, chatSaved]
  );

  /**
   * @returns {Promise<string|null>} The saved id, or null when nothing was
   * saved — either the ID dialog opened or the request failed.
   */
  const handleSave = useCallback(
    async updated => {
      // A converted draft proposes `<id>-steps`; the admin confirms it or
      // picks another, since that id may be taken by an earlier conversion.
      if (isNew && (!updated.id || convertReport)) {
        // Collect the ID via an in-app dialog (validated against the same
        // pattern as validateIdForPath() on the server).
        setIdValue(updated.id || '');
        setIdDialog({ updated });
        return null;
      }
      return await persistWorkflow(updated);
    },
    [isNew, persistWorkflow, convertReport]
  );

  /** The bar's Save: saves the steps as the editor last reported them. */
  const handleBarSave = useCallback(() => {
    if (drafting || !isSteps) return;
    void handleSave(editedShape);
  }, [drafting, isSteps, editedShape, handleSave]);

  /** The bar's Discard: back to the saved workflow. */
  const handleDiscard = useCallback(() => {
    resetConversation();
    setStepsDraft(null);
    setStepProblems({});
    setSaveError(null);
    setIdDialog(null);
    // A discarded conversion leaves the empty workflow, without its report.
    setConvertReport(null);
    setEditorKey(key => key + 1);
  }, [resetConversation]);

  /** Confirms the new-workflow ID dialog and saves. */
  const handleIdConfirm = useCallback(async () => {
    const newId = idValue.trim();
    if (!newId || !VALID_ID_PATTERN.test(newId) || newId.includes('..')) {
      showToast(
        'error',
        t(
          'workflows.editor.promptIdHint',
          'Use only lowercase letters, numbers, dots, underscores, and hyphens.'
        )
      );
      return;
    }
    const updated = { ...idDialog.updated, id: newId };
    setIdDialog(null);
    await persistWorkflow(updated);
  }, [idValue, idDialog, persistWorkflow, showToast, t]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-gray-500">
          {t('workflows.editor.loadingWorkflow', 'Loading workflow...')}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-red-500">{error}</div>
      </div>
    );
  }

  let stepListWidth = showConversation ? 'max-w-6xl' : 'max-w-4xl';
  if (stepView === 'flow') stepListWidth = 'max-w-7xl';

  return (
    <div className="h-full min-h-0 flex flex-col">
      <div className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 py-2 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(-1)}
            className="text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
          >
            &larr; {t('workflows.editor.back', 'Back')}
          </button>
          <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            {isNew
              ? t('workflows.editor.newWorkflowHeading', 'New Workflow')
              : (typeof workflow?.name === 'object' ? workflow.name.en : workflow?.name) ||
                t('workflows.editor.title', 'Workflow Editor')}
          </h1>
          {/* No Publish button and no draft/published pill: publishing wrote a
              snapshot nothing reads, and draft and published workflows run
              the same (AX-B11). A stored `status` is saved back unchanged. */}
        </div>
        <div className="flex items-center gap-4">
          {saving && (
            <span className="text-sm text-gray-500">
              {t('workflows.editor.saving', 'Saving...')}
            </span>
          )}
          {/* The editor has no fields for chatIntegration. A new workflow has no
              page of its own yet: /admin/workflows/new is a separate, empty form. */}
          {!isNew && (
            <Link
              to={`/admin/workflows/${id}`}
              title={t(
                'workflows.editor.chatIntegrationLinkHint',
                'Availability in chat, the result shown there and its format are set on the workflow page.'
              )}
              className="text-sm text-indigo-600 hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              {t('workflows.editor.chatIntegrationLink', 'Chat integration')}
            </Link>
          )}
          {isSteps && (
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={testing}
              onClick={() => setTesting(open => !open)}
              data-testid="workflow-test-button"
            >
              <Icon name="beaker" className="h-4 w-4" aria-hidden="true" />
              {t('workflows.test.button', 'Test')}
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 relative min-h-0 overflow-y-auto bg-bg">
          {isSteps ? (
            <div className={`mx-auto p-4 pb-24 ${stepListWidth}`}>
              <fieldset
                className="mb-4 inline-flex rounded-control border border-line-control bg-control p-0.5"
                data-testid="step-view-switch"
              >
                <legend className="sr-only">
                  {t('workflows.flowEditor.viewSwitch', 'Show the steps as')}
                </legend>
                {[
                  ['list', t('workflows.flowEditor.viewList', 'List')],
                  ['flow', t('workflows.flowEditor.viewFlow', 'Flow')]
                ].map(([view, label]) => (
                  <button
                    key={view}
                    type="button"
                    aria-pressed={stepView === view}
                    // An answer on its way changes the list: the view stays until it is in.
                    disabled={drafting}
                    onClick={() => setStepView(view)}
                    className={`rounded-control px-3 py-1 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50 ${
                      stepView === view
                        ? 'bg-surface font-medium text-fg shadow-sm'
                        : 'text-fg-secondary hover:text-fg'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
              {!conversing && stepView === 'list' && (
                <OpenConversationButton className="ml-3" onClick={() => setConversing(true)} />
              )}
              {convertReport && <ConvertReport source={convertFrom} report={convertReport} />}
              {stepView === 'flow' ? (
                <FlowEditor
                  key={editorKey}
                  workflow={editedShape}
                  onChange={changeByHand}
                  problems={stepProblems}
                  approverGroups={approverGroups}
                  catalog={stepCatalog}
                />
              ) : null}
              <div
                className={
                  showConversation
                    ? 'grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start'
                    : undefined
                }
              >
                {conversing && (
                  <div className="lg:sticky lg:top-0" hidden={!showConversation}>
                    <WorkflowConversation
                      key={editorKey}
                      editing={!isNew}
                      onSend={conversation.send}
                      errorMessage={err => userWorkflowErrorMessage(err, t)}
                      onUndo={conversation.canUndo ? conversation.undo : null}
                      onBusyChange={conversation.setDrafting}
                      disabled={saving}
                      onClose={() => setConversing(false)}
                      request={conversation.request}
                      onRequestTaken={conversation.requestTaken}
                    />
                  </div>
                )}
                {stepView === 'list' && (
                  <StepListEditor
                    key={editorKey}
                    workflow={editedShape}
                    onChange={changeByHand}
                    problems={stepProblems}
                    approverGroups={approverGroups}
                    catalog={stepCatalog}
                    marks={conversation.marks}
                  />
                )}
              </div>
              <div className="mt-8 border-t border-line pt-6">
                <WhenItRunsSection
                  triggers={editedShape?.triggers || []}
                  onChange={handleTriggersChange}
                  workflowId={isNew ? null : id}
                  mode="admin"
                  states={triggerStates}
                  savedIds={savedTriggerIds}
                  onNewSecret={isNew ? undefined : handleNewSecret}
                />
              </div>
            </div>
          ) : (
            <OldWorkflowNotice id={id} />
          )}
          {toast && (
            <div
              role="status"
              className={`absolute bottom-4 right-4 px-4 py-2 rounded shadow-lg text-sm ${
                toast.kind === 'success' ? 'bg-green-700 text-white' : 'bg-red-600 text-white'
              }`}
            >
              {toast.message}
            </div>
          )}

          {idDialog && (
            <div
              className="absolute inset-0 bg-black/40 flex items-center justify-center z-50"
              role="dialog"
              aria-modal="true"
              aria-labelledby="workflow-id-dialog-title"
            >
              <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl p-5 w-96 max-w-[90vw]">
                <h2
                  id="workflow-id-dialog-title"
                  className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2"
                >
                  {t('workflows.editor.promptId', 'Enter workflow ID:')}
                </h2>
                <input
                  type="text"
                  value={idValue}
                  onChange={e => setIdValue(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') handleIdConfirm();
                    if (e.key === 'Escape') setIdDialog(null);
                  }}
                  ref={focusOnMount}
                  placeholder="my-workflow"
                  className="w-full text-sm border border-admin-control-border dark:border-admin-control-border-dark rounded-sm px-2 py-1.5 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                />
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  {t(
                    'workflows.editor.promptIdHint',
                    'Use only lowercase letters, numbers, dots, underscores, and hyphens.'
                  )}
                </p>
                <div className="flex justify-end gap-2 mt-4">
                  <button
                    onClick={() => setIdDialog(null)}
                    className="text-sm px-3 py-1.5 rounded-sm border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                  >
                    {t('common.cancel', 'Cancel')}
                  </button>
                  <button
                    onClick={handleIdConfirm}
                    className="text-sm px-3 py-1.5 rounded-sm bg-action text-white hover:bg-action-hover"
                  >
                    {t('workflows.editor.save', 'Save')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        {isSteps && testing && (
          <Suspense fallback={null}>
            <WorkflowTestPanel
              workflow={editedShape}
              workflowId={isNew ? null : id}
              onTest={testAdminWorkflow}
              errorMessage={err => userWorkflowErrorMessage(err, t)}
              onProblems={showTestProblems}
              onFix={fixInConversation}
              disabled={drafting}
              onClose={closeTest}
            />
          </Suspense>
        )}
      </div>
      <AdminSaveBar
        dirty={isDirty}
        saving={saving}
        saveDisabled={drafting}
        saveLabel={isNew ? t('admin.ui.saveBar.create', 'Create') : undefined}
        message={saveError || undefined}
        onSave={handleBarSave}
        onDiscard={handleDiscard}
      />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

export default WorkflowEditorPage;
