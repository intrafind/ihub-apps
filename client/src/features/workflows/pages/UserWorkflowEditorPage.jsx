// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  createUserWorkflow,
  draftUserWorkflow,
  draftUserWorkflowSteps,
  fetchUserWorkflow,
  fetchUserWorkflowTriggers,
  newUserWorkflowTriggerSecret,
  updateUserWorkflow,
  updateUserWorkflowTriggers
} from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AdminSaveBar from '../../admin/components/AdminSaveBar';
import UnsavedChangesDialog from '../../admin/components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../../admin/hooks/useUnsavedChanges';
import WorkflowOutline from '../components/WorkflowOutline';
import useStepCatalog from '../editor/steps/useStepCatalog';
import StepListEditor from '../editor/steps/StepListEditor';
import WorkflowConversation from '../editor/steps/WorkflowConversation';
import { applyWorkflowDraft } from '../editor/steps/simpleSteps';
import { normalizeStepWorkflow } from '../editor/steps/stepListModel';
import { userWorkflowErrorMessage, userWorkflowProblemsByStep } from '../utils/userWorkflowErrors';
import WhenItRunsSection from '../editor/triggers/WhenItRunsSection';
import { triggersToSave } from '../editor/triggers/triggerModel';
import { useUserWorkflowSettings } from '../hooks/useUserWorkflows';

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

/** A new personal workflow: a Start step and nothing else. */
function starter(t) {
  return {
    name: { en: t('workflows.personal.editor.newName', 'My workflow') },
    description: { en: '' },
    steps: [{ id: 'start', kind: 'start' }]
  };
}

/** The steps an answer added or changed, as the step list marks them; null for none. */
function marksOf(added, changed) {
  if (!added.length && !changed.length) return null;
  return Object.fromEntries([
    ...changed.map(id => [id, 'changed']),
    ...added.map(id => [id, 'added'])
  ]);
}

/** The line under the heading: how to build the workflow, or that it can only be run. */
function introOf(t, { showConversation, canEdit }) {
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
 * the "My workflows" tab (`/workflows/mine/:workflowId`, `new` for a new one).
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
  // A new workflow starts with a conversation beside the steps, unless the person skips it.
  const [conversing, setConversing] = useState(isNew);
  // The steps the conversation added or changed, marked until the next change by hand.
  const [marks, setMarks] = useState(null);
  // The workflow before the conversation's last change, for Undo; null when there is none.
  const [beforeAnswer, setBeforeAnswer] = useState(null);
  // A conversation message waits for its answer: Create waits too, so it saves what the person sees.
  const [drafting, setDrafting] = useState(false);
  // When it runs by itself: the triggers as saved (with their state), and as
  // the editor holds them; null until loaded, and for anyone but the owner.
  const [savedTriggers, setSavedTriggers] = useState(null);
  const [triggersDraft, setTriggersDraft] = useState(null);
  const { settings } = useUserWorkflowSettings();
  const models = useStepCatalog();
  const modelChoice = settings?.capabilities?.modelChoice;
  const stepCatalog = useMemo(() => ({ ...models, modelChoice }), [models, modelChoice]);
  const isOwner = record?.permissions?.isOwner === true;

  useEffect(() => {
    if (isNew) return undefined;
    let active = true;
    fetchUserWorkflow(workflowId)
      .then(detail => {
        if (!active) return;
        setRecord(detail);
        setLoaded(normalizeStepWorkflow(personalWorkflowBody(detail.workflow)));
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
  // The workflow as it is now, for an answer that comes after the person changed it.
  const editedRef = useRef(edited);
  useEffect(() => {
    editedRef.current = edited;
  }, [edited]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Counts Discards: an answer that comes after one changes nothing.
  const generationRef = useRef(0);
  // The steps the pending answer was asked about. A step removed by hand meanwhile leaves the
  // list, so a new step that gets its id is one the answer never saw.
  const sentStepsRef = useRef(null);

  const handleConversation = useCallback(
    async messages => {
      const generation = generationRef.current;
      const sent = editedRef.current;
      sentStepsRef.current = sent.steps || [];
      let answer;
      try {
        answer = await draftUserWorkflow({
          messages,
          workflow: sent,
          workflowId: isNew ? null : workflowId,
          language: i18n.language
        });
      } catch (error) {
        if (generation === generationRef.current) sentStepsRef.current = null;
        throw error;
      }
      if (!mountedRef.current || generation !== generationRef.current) {
        return { reply: answer.reply };
      }
      const sentSteps = sentStepsRef.current || [];
      sentStepsRef.current = null;
      const { workflow, added, changed, removed } = applyWorkflowDraft(
        editedRef.current,
        answer,
        i18n.language,
        sentSteps
      );
      if (workflow !== editedRef.current) setBeforeAnswer(editedRef.current);
      setDraft(workflow);
      setMarks(marksOf(added, changed));
      return { reply: answer.reply, added: added.length, changed: changed.length, removed };
    },
    [isNew, workflowId, i18n.language]
  );
  const handleStepsChange = useCallback(next => {
    // A change by hand ends what Undo could take back.
    setBeforeAnswer(null);
    setMarks(null);
    if (sentStepsRef.current) {
      const present = new Set((next?.steps || []).map(step => step.id));
      sentStepsRef.current = sentStepsRef.current.filter(step => present.has(step.id));
    }
    setDraft(next);
  }, []);
  const handleUndo = useCallback(() => {
    if (!beforeAnswer) return;
    setDraft(beforeAnswer);
    setBeforeAnswer(null);
    setMarks(null);
    announce(t('workflows.conversation.undone', 'The last change is undone.'));
  }, [beforeAnswer, announce, t]);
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
  const showConversation = canEdit && isNew && conversing;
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
        const created = await createUserWorkflow(body);
        markSaved();
        announce(t('workflows.personal.editor.created', 'Workflow created'));
        navigate(`/workflows/mine/${encodeURIComponent(created.id)}`, { replace: true });
        return;
      }
      if (draft) {
        const saved = await updateUserWorkflow(workflowId, body, record?.revision);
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
    markSaved,
    announce,
    navigate,
    t
  ]);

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
    generationRef.current += 1;
    sentStepsRef.current = null;
    setDraft(null);
    setTriggersDraft(null);
    setProblems({});
    setSaveError(null);
    setMarks(null);
    setBeforeAnswer(null);
    setDrafting(false);
    setEditorKey(key => key + 1);
  }, []);

  if (loadError) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <p className="text-danger">{loadError}</p>
        <Link to="/workflows/mine" className="mt-4 inline-block text-link">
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
      <div className="flex-1 min-h-0 overflow-y-auto bg-bg">
        <div className={`mx-auto p-4 pb-24 ${showConversation ? 'max-w-6xl' : 'max-w-4xl'}`}>
          <Link to="/workflows/mine" className="text-sm text-fg-secondary hover:text-fg">
            &larr; {t('workflows.personal.editor.back', 'Back to my workflows')}
          </Link>
          <h1 className="mt-2 mb-1 text-2xl font-semibold text-fg">
            {isNew ? t('workflows.personal.editor.newHeading', 'New workflow') : title}
          </h1>
          <p className="mb-4 text-sm text-fg-muted">{introOf(t, { showConversation, canEdit })}</p>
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
                    onSend={handleConversation}
                    errorMessage={error => userWorkflowErrorMessage(error, t)}
                    onUndo={beforeAnswer ? handleUndo : null}
                    onBusyChange={setDrafting}
                    disabled={saving}
                    onSkip={() => {
                      setConversing(false);
                      announce(
                        t(
                          'workflows.conversation.skipped',
                          'The conversation is closed. Add the steps with Add step.'
                        )
                      );
                    }}
                  />
                </div>
              )}
              <StepListEditor
                key={editorKey}
                workflow={edited}
                onChange={handleStepsChange}
                problems={problems}
                simple
                catalog={stepCatalog}
                marks={marks}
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
                onChange={setTriggersDraft}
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
