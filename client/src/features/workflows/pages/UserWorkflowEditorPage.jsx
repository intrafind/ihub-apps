// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  createUserWorkflow,
  draftUserWorkflow,
  draftUserWorkflowSteps,
  fetchUserWorkflow,
  fetchUserWorkflowTriggers,
  newUserWorkflowTriggerSecret,
  testUserWorkflow,
  updateUserWorkflow,
  updateUserWorkflowTriggers
} from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AdminSaveBar from '../../admin/components/AdminSaveBar';
import UnsavedChangesDialog from '../../admin/components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../../admin/hooks/useUnsavedChanges';
import WorkflowOutline from '../components/WorkflowOutline';
import useStepCatalog from '../editor/steps/useStepCatalog';
import StepListEditor from '../editor/steps/StepListEditor';
import WorkflowConversation, { OpenConversationButton } from '../editor/steps/WorkflowConversation';
import useWorkflowConversation from '../editor/steps/useWorkflowConversation';
import { normalizeStepWorkflow } from '../editor/steps/stepListModel';
import { userWorkflowErrorMessage, userWorkflowProblemsByStep } from '../utils/userWorkflowErrors';
import WhenItRunsSection from '../editor/triggers/WhenItRunsSection';
import { triggersToSave, withMailInputs } from '../editor/triggers/triggerModel';
import { useUserWorkflowSettings } from '../hooks/useUserWorkflows';

// The run view and its result viewers load when somebody tests.
const WorkflowTestPanel = lazy(() => import('../components/WorkflowTestPanel'));

/** What a personal workflow sends: its name, description and steps, nothing an admin sets. */
const SAVED_KEYS = ['name', 'description', 'steps', 'results', 'config', 'delegation'];

/**
 * The body of a save: only the keys a personal workflow may hold.
 *
 * @param {Object} workflow - As the step list editor holds it.
 * @returns {Object}
 */
export function personalWorkflowBody(workflow) {
  const body = Object.fromEntries(
    SAVED_KEYS.filter(key => workflow?.[key] !== undefined).map(key => [key, workflow[key]])
  );
  // A description is optional, but each language it holds must say something.
  if (body.description && typeof body.description === 'object') {
    body.description = Object.fromEntries(
      Object.entries(body.description).filter(([, text]) => String(text ?? '').trim())
    );
  }
  return body;
}

/** What the steps are written in: the test panel reads the Start inputs by it. A save leaves it out. */
const SCHEMA_VERSION = 2;

/** A new personal workflow: a Start step and nothing else. */
function starter(t) {
  return {
    schemaVersion: SCHEMA_VERSION,
    name: { en: t('workflows.personal.editor.newName', 'My workflow') },
    description: { en: '' },
    steps: [{ id: 'start', kind: 'start' }]
  };
}

/** The line under the heading: how to build the workflow, or that it can only be run. */
function introOf(t, { showConversation, canEdit, isNew }) {
  if (showConversation && !isNew) {
    return t(
      'workflows.personal.editor.introChange',
      'Tell the assistant what should change, or change the steps yourself. Nothing is saved until you select Save Changes.'
    );
  }
  if (showConversation) {
    return t(
      'workflows.personal.editor.introConversation',
      'Tell the assistant what the workflow should do, or add the steps yourself. Nothing is saved until you create the workflow.'
    );
  }
  if (canEdit) {
    return t(
      'workflows.personal.editor.intro',
      'Add the steps in the order they should run, and write in your own words what each one should do. Each step sees the results of the steps above it.'
    );
  }
  return t(
    'workflows.personal.editor.readOnly',
    'You can run this workflow and look at its steps. Make a copy to change them.'
  );
}

/**
 * Build or change a personal workflow in the step list editor. Opened from
 * the list of agents and workflows (`/workflows/mine/:workflowId`, `new` for a new one).
 * Someone it is shared with for use sees the steps without saving.
 */
function UserWorkflowEditorPage() {
  const { workflowId } = useParams();
  // A new mount per workflow: after "Create", the page moves to the new id.
  return <PersonalWorkflowEditor key={workflowId} workflowId={workflowId} />;
}

/** The editor of one personal workflow, or of a new one (`workflowId` `new`). */
function PersonalWorkflowEditor({ workflowId }) {
  const isNew = workflowId === 'new';
  const navigate = useNavigate();
  const announce = useAnnounce();
  const { t, i18n } = useTranslation();
  const [record, setRecord] = useState(() => (isNew ? { permissions: { canEdit: true } } : null));
  const [loaded, setLoaded] = useState(() => (isNew ? normalizeStepWorkflow(starter(t)) : null));
  const [draft, setDraft] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [problems, setProblems] = useState({});
  const [editorKey, setEditorKey] = useState(0);
  // The conversation beside the steps is open until the person closes it.
  const [conversing, setConversing] = useState(true);
  // When it runs by itself: the triggers as saved (with their state), and as
  // the editor holds them; null until loaded, and for anyone but the owner.
  const [savedTriggers, setSavedTriggers] = useState(null);
  const [triggersDraft, setTriggersDraft] = useState(null);
  const { settings } = useUserWorkflowSettings();
  const loadedCatalog = useStepCatalog({ tools: 'personal' });
  const modelChoice = settings?.capabilities?.modelChoice;
  const places = settings?.documentPlaces;
  const stepCatalog = useMemo(
    () => ({ ...loadedCatalog, modelChoice, places, personal: true }),
    [loadedCatalog, modelChoice, places]
  );
  const isOwner = record?.permissions?.isOwner === true;

  useEffect(() => {
    if (isNew) return undefined;
    let active = true;
    fetchUserWorkflow(workflowId)
      .then(detail => {
        if (!active) return;
        setRecord(detail);
        setLoaded(
          normalizeStepWorkflow({
            schemaVersion: SCHEMA_VERSION,
            ...personalWorkflowBody(detail.workflow)
          })
        );
      })
      .catch(err => active && setLoadError(userWorkflowErrorMessage(err, t)));
    return () => {
      active = false;
    };
  }, [workflowId, isNew, t]);

  // Only the owner sets when a workflow runs by itself: a run acts as them.
  useEffect(() => {
    if (isNew || !isOwner) return undefined;
    let active = true;
    fetchUserWorkflowTriggers(workflowId)
      .then(response => active && setSavedTriggers(response?.items ?? []))
      .catch(() => active && setSavedTriggers(null));
    return () => {
      active = false;
    };
  }, [workflowId, isNew, isOwner]);

  const edited = draft ?? loaded;
  const draftFromConversation = useCallback(
    request => draftUserWorkflow({ ...request, workflowId: isNew ? null : workflowId }),
    [isNew, workflowId]
  );
  const conversation = useWorkflowConversation({
    workflow: edited,
    onChange: setDraft,
    draft: draftFromConversation,
    language: i18n.language,
    keepLanguages: !isNew,
    tools: loadedCatalog.tools
  });
  const { changeByHand, drafting, reset: resetConversation, usedChat, chatSaved } = conversation;
  const { ask } = conversation;
  const builtBy = usedChat ? 'chat' : 'list';
  // A failed test goes to the conversation, which opens for it.
  const fixInConversation = useCallback(
    text => {
      setConversing(true);
      ask(text);
    },
    [ask]
  );
  const editedTriggers = triggersDraft ?? savedTriggers;
  const triggerStates = useMemo(
    () => Object.fromEntries((savedTriggers || []).map(item => [item.id, item])),
    [savedTriggers]
  );
  const savedTriggerIds = useMemo(
    () => new Set((savedTriggers || []).map(item => item.id)),
    [savedTriggers]
  );
  // The unsaved-changes guard covers the steps and the triggers alike.
  const loadedState = useMemo(
    () => (loaded ? { workflow: loaded, triggers: triggersToSave(savedTriggers || []) } : null),
    [loaded, savedTriggers]
  );
  const editedState = useMemo(
    () => (edited ? { workflow: edited, triggers: triggersToSave(editedTriggers || []) } : null),
    [edited, editedTriggers]
  );
  const triggersChanged =
    savedTriggers !== null &&
    JSON.stringify(triggersToSave(savedTriggers)) !==
      JSON.stringify(triggersToSave(editedTriggers || []));
  const { blocker, markSaved, isDirty } = useUnsavedChanges(loadedState, editedState);
  const canEdit = record?.permissions?.canEdit === true;
  const showConversation = canEdit && conversing;
  // The test of the steps as they stand, beside them.
  const [testing, setTesting] = useState(false);
  const closeTest = useCallback(() => setTesting(false), []);
  const startTest = useCallback(
    request =>
      testUserWorkflow({
        ...request,
        workflow: personalWorkflowBody(request.workflow),
        workflowId: isNew ? null : workflowId
      }),
    [isNew, workflowId]
  );
  const showTestProblems = useCallback(
    error => setProblems(error ? userWorkflowProblemsByStep(error, edited?.steps || []) : {}),
    [edited]
  );
  const title = useMemo(
    () =>
      getLocalizedContent(edited?.name, i18n.language) ||
      t('workflows.personal.editor.title', 'Workflow'),
    [edited, i18n.language, t]
  );

  const handleSave = useCallback(async () => {
    if (!edited || drafting) return;
    const body = personalWorkflowBody(edited);
    setSaving(true);
    setSaveError(null);
    setProblems({});
    try {
      if (isNew) {
        const created = await createUserWorkflow(body, builtBy);
        chatSaved();
        markSaved();
        announce(t('workflows.personal.editor.created', 'Workflow created'));
        navigate(`/workflows/mine/${encodeURIComponent(created.id)}`, { replace: true });
        return;
      }
      if (draft) {
        const saved = await updateUserWorkflow(workflowId, body, record?.revision, builtBy);
        chatSaved();
        setRecord(saved);
        setLoaded(edited);
        setDraft(null);
      }
      if (triggersChanged) {
        const response = await updateUserWorkflowTriggers(
          workflowId,
          triggersToSave(editedTriggers)
        );
        setSavedTriggers(response?.items ?? []);
        setTriggersDraft(null);
      }
      markSaved();
      announce(t('workflows.personal.editor.saved', 'Workflow saved'));
    } catch (err) {
      setSaveError(userWorkflowErrorMessage(err, t));
      setProblems(userWorkflowProblemsByStep(err, body.steps));
    } finally {
      setSaving(false);
    }
  }, [
    edited,
    drafting,
    draft,
    editedTriggers,
    triggersChanged,
    isNew,
    workflowId,
    record,
    builtBy,
    chatSaved,
    markSaved,
    announce,
    navigate,
    t
  ]);

  const handleTriggersChange = useCallback(
    triggers => {
      const next = withMailInputs(edited, editedTriggers, triggers);
      if (next !== edited) changeByHand(next);
      setTriggersDraft(triggers);
    },
    [edited, editedTriggers, changeByHand]
  );

  const handleNewSecret = useCallback(
    async triggerId => {
      const response = await newUserWorkflowTriggerSecret(workflowId, triggerId);
      // The saved trigger has a secret now; Discard remounts the section from these.
      setSavedTriggers(list =>
        (list || []).map(item => (item.id === triggerId ? { ...item, hasSecret: true } : item))
      );
      return response.secret;
    },
    [workflowId]
  );

  const handleDiscard = useCallback(() => {
    resetConversation();
    setDraft(null);
    setTriggersDraft(null);
    setProblems({});
    setSaveError(null);
    setEditorKey(key => key + 1);
  }, [resetConversation]);

  if (loadError) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <p className="text-danger">{loadError}</p>
        <Link to="/workflows" className="mt-4 inline-block text-link">
          {t('workflows.personal.editor.back', 'Back to my workflows')}
        </Link>
      </div>
    );
  }

  if (!edited) {
    return (
      <div className="flex justify-center py-12">
        <LoadingSpinner message={t('workflows.editor.loadingWorkflow', 'Loading workflow...')} />
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto bg-bg">
          <div className={`mx-auto p-4 pb-24 ${showConversation ? 'max-w-6xl' : 'max-w-4xl'}`}>
            <Link to="/workflows" className="text-sm text-fg-secondary hover:text-fg">
              &larr; {t('workflows.personal.editor.back', 'Back to my workflows')}
            </Link>
            <div className="mt-2 mb-1 flex items-center justify-between gap-3">
              <h1 className="min-w-0 text-2xl font-semibold text-fg">
                {isNew ? t('workflows.personal.editor.newHeading', 'New workflow') : title}
              </h1>
              {canEdit && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0"
                  aria-pressed={testing}
                  onClick={() => setTesting(open => !open)}
                  data-testid="workflow-test-button"
                >
                  <Icon name="beaker" className="h-4 w-4" aria-hidden="true" />
                  {t('workflows.test.button', 'Test')}
                </Button>
              )}
            </div>
            <p className="mb-4 text-sm text-fg-muted">
              {introOf(t, { showConversation, canEdit, isNew })}
            </p>
            {canEdit && !conversing && (
              <OpenConversationButton className="mb-4" onClick={() => setConversing(true)} />
            )}
            {canEdit ? (
              <div
                className={
                  showConversation
                    ? 'grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start'
                    : undefined
                }
              >
                {showConversation && (
                  <div className="lg:sticky lg:top-0">
                    <WorkflowConversation
                      key={editorKey}
                      editing={!isNew}
                      onSend={conversation.send}
                      errorMessage={error => userWorkflowErrorMessage(error, t)}
                      onUndo={conversation.canUndo ? conversation.undo : null}
                      onBusyChange={conversation.setDrafting}
                      disabled={saving}
                      onClose={() => setConversing(false)}
                      request={conversation.request}
                      onRequestTaken={conversation.requestTaken}
                    />
                  </div>
                )}
                <StepListEditor
                  key={editorKey}
                  workflow={edited}
                  onChange={changeByHand}
                  problems={problems}
                  simple
                  catalog={stepCatalog}
                  marks={conversation.marks}
                  // The conversation describes the steps; below the list only without it.
                  onDescribe={
                    showConversation
                      ? null
                      : text =>
                          draftUserWorkflowSteps({
                            text,
                            workflow: edited,
                            workflowId: isNew ? null : workflowId,
                            language: i18n.language
                          })
                  }
                  describeError={error => userWorkflowErrorMessage(error, t)}
                />
              </div>
            ) : (
              // Someone who may only run it sees the steps, with nothing to change.
              <section
                aria-labelledby="user-workflow-steps-heading"
                className="rounded-lg border border-line bg-surface p-4"
                data-testid="user-workflow-outline"
              >
                <h2 id="user-workflow-steps-heading" className="mb-2 text-sm font-semibold text-fg">
                  {t('workflows.personal.editor.stepsHeading', 'Steps')}
                </h2>
                <WorkflowOutline workflow={edited} headingId="user-workflow-steps-heading" />
              </section>
            )}
            {isOwner && editedTriggers && (
              <div className="mt-8 border-t border-line pt-6">
                <WhenItRunsSection
                  key={editorKey}
                  triggers={editedTriggers}
                  onChange={handleTriggersChange}
                  workflowId={workflowId}
                  mode="personal"
                  states={triggerStates}
                  savedIds={savedTriggerIds}
                  onNewSecret={handleNewSecret}
                  minIntervalMinutes={settings?.triggers?.minIntervalMinutes || 0}
                  notAllowed={
                    settings && settings.canSetTriggers === false
                      ? t(
                          'workflows.triggers.notAllowed',
                          'You cannot let workflows run by themselves. Ask your administrator if you need it.'
                        )
                      : null
                  }
                />
              </div>
            )}
          </div>
        </div>
        {canEdit && testing && (
          <Suspense fallback={null}>
            <WorkflowTestPanel
              workflow={edited}
              workflowId={isNew ? null : workflowId}
              onTest={startTest}
              errorMessage={error => userWorkflowErrorMessage(error, t)}
              onProblems={showTestProblems}
              disabled={drafting}
              onFix={fixInConversation}
              onClose={closeTest}
            />
          </Suspense>
        )}
      </div>
      {canEdit && (
        <AdminSaveBar
          dirty={isDirty || isNew}
          saving={saving}
          saveLabel={isNew ? t('workflows.personal.editor.create', 'Create workflow') : undefined}
          saveDisabled={drafting}
          message={saveError || undefined}
          onSave={handleSave}
          onDiscard={handleDiscard}
        />
      )}
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}

export default UserWorkflowEditorPage;
