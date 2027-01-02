// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DELEGATION_LEVELS } from '../../../../../../shared/delegationLevels.js';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import Icon from '../../../../shared/components/Icon';
import { kindKeyOf, stepKindLabel } from '../../steps/stepLabels';
import BranchNote from './BranchNote';
import { putInArm } from './branchNotes';
import DescribeStep from './DescribeStep';
import StepForm from './StepForm';
import {
  ADDABLE_KINDS,
  BODY_KINDS,
  addStep,
  duplicateStep,
  listOf,
  missingFieldsOf,
  moveStep,
  removeStep,
  updateStep
} from './stepListModel';
import { missingActionInputs } from './stepCatalog';
import { rowsOf } from './stepListLayout';
import { PartsLine, StepIcon } from './StepLook';
import { stepSummary } from './stepSummary';
import { valueChoicesFor } from './stepValues';
import { SMALL_BUTTON_CLASS, SelectField, TextField } from './stepFields';
import {
  SIMPLE_BODY_CHOICES,
  SIMPLE_CHOICES,
  addSimpleStep,
  applyDraftSteps,
  duplicateSimpleStep,
  isReportStep,
  simpleKindKey,
  unwireSimpleSteps,
  wireSimpleSteps
} from './simpleSteps';

/** One line on what a kind does, for the Add step menu. */
const KIND_HELP = Object.freeze({
  'agent-step': 'A model works on a task, with the tools you allow.',
  'find-documents': 'Searches a source and returns the documents it finds.',
  extract: 'Reads each document and takes out the same fields from each.',
  'for-each': 'Runs the steps inside it once for each item of a list.',
  check: 'Grades a result against criteria and can ask for a revision.',
  'ask-person': 'Pauses and asks the person running it a question.',
  branch: 'Runs one set of the steps below it or another, by a condition.',
  action: 'Calls an action of a connected system.',
  'write-result': 'Writes the result as a file, from a text with values in it.'
});

/** The simple steps in words, for the Add step menu of a personal workflow. */
const SIMPLE_NAMES = Object.freeze({
  start: 'Start',
  find: 'Find documents',
  forEach: 'For each',
  assistant: 'Agent step',
  report: 'Write a report'
});
const SIMPLE_HELP = Object.freeze({
  find: 'Searches for documents about what you describe.',
  forEach: 'Runs the steps inside it once for each item the step above found.',
  assistant: 'The assistant does what you write. It sees the results of the steps above.',
  report: 'The assistant writes a report from everything above. It is the result of the run.'
});

/** The text of a localized value in the reader's language. */
function localText(value, language) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value[language] ?? value.en ?? '';
  return '';
}

/** The buttons of a row: a picture each, named for screen readers and on hover. */
function RowButton({ icon, label, buttonRef, ...props }) {
  return (
    <button
      type="button"
      ref={buttonRef}
      aria-label={label}
      title={label}
      className="rounded-control p-1.5 text-fg-secondary hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40"
      {...props}
    >
      <Icon name={icon} className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** How far a row stands in, by the number of Branches around it. */
const INDENTS = Object.freeze(['', 'ml-4 sm:ml-8', 'ml-8 sm:ml-16', 'ml-10 sm:ml-24']);
const indentOf = depth => INDENTS[Math.min(depth, INDENTS.length - 1)];

/** Which way of a Branch a row is on. */
function ArmBadge({ arm }) {
  const { t } = useTranslation();
  return (
    <span
      aria-hidden="true"
      className="shrink-0 rounded-full border border-line-control px-2 text-xs font-medium text-fg-secondary"
    >
      {arm === 'ifTrue'
        ? t('workflows.stepEditor.comparedTypes.yes', 'Yes')
        : t('workflows.stepEditor.comparedTypes.no', 'No')}
    </span>
  );
}

/** The Add step button and its list of kinds; `compact` is a plus between two steps. */
export function AddStepMenu({
  kinds = [],
  onAdd,
  label,
  id,
  choices = null,
  more = null,
  compact = false,
  spokenLabel = label
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const firstRef = useRef(null);
  const moreRef = useRef(null);
  const toggleRef = useRef(null);
  useEffect(() => {
    if (open) firstRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (showMore) moreRef.current?.focus();
  }, [showMore]);
  // Each entry: what it is called, a line on what it does, and what picking it adds.
  const entries =
    choices ??
    kinds.map(kind => ({
      key: kind,
      icon: { kind },
      label: stepKindLabel(t, kind),
      help: t(`workflows.stepEditor.kindHelp.${kindKeyOf(kind)}`, KIND_HELP[kind]),
      pick: () => onAdd(kind)
    }));
  const extra = showMore && more ? more : [];
  return (
    <div className={compact ? 'py-0.5' : 'mt-2'}>
      <button
        type="button"
        ref={toggleRef}
        className={
          compact
            ? 'flex h-6 w-6 items-center justify-center rounded-full text-fg-secondary hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus'
            : SMALL_BUTTON_CLASS
        }
        aria-label={compact || spokenLabel !== label ? spokenLabel : undefined}
        title={compact ? label : undefined}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setShowMore(false);
          setOpen(value => !value);
        }}
      >
        {compact ? <Icon name="plus" className="h-5 w-5" aria-hidden="true" /> : label}
      </button>
      {open && (
        <ul id={id} className="mb-2 mt-2 grid gap-1 sm:grid-cols-2">
          {[...entries, ...extra].map((entry, index) => (
            <li key={entry.key}>
              <button
                type="button"
                ref={index === 0 ? firstRef : index === entries.length ? moreRef : undefined}
                onKeyDown={event => {
                  if (event.key !== 'Escape') return;
                  // The list goes away with the focused button: back to Add step.
                  setOpen(false);
                  toggleRef.current?.focus();
                }}
                onClick={() => {
                  setOpen(false);
                  entry.pick();
                }}
                className="flex h-full w-full items-start gap-2 rounded-control border border-line bg-surface px-2 py-1.5 text-left hover:bg-subtle focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
              >
                {entry.icon && <StepIcon {...entry.icon} />}
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-fg">{entry.label}</span>
                  <span className="block text-xs text-fg-muted">{entry.help}</span>
                </span>
              </button>
            </li>
          ))}
          {more && !showMore && (
            <li>
              <button
                type="button"
                onKeyDown={event => {
                  if (event.key === 'Escape') setOpen(false);
                }}
                onClick={() => setShowMore(true)}
                className="w-full rounded-control border border-dashed border-line px-2 py-1.5 text-left text-sm text-fg-muted hover:bg-subtle focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
              >
                {t('workflows.simpleSteps.moreKinds', 'More kinds of steps')}
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** No step marked as added from a description. */
const EMPTY_SET = new Set();

/**
 * The step list editor of a version 2 workflow (#3774): the steps as a
 * numbered list, read top to bottom like a to-do list, with Add step, Move
 * up/down, Duplicate and Remove; a step opens its form in place; the body of
 * a For each is an indented list with the same buttons. The list order is the
 * run order (`stepListModel.chainAfter`).
 *
 * The editor holds no workflow of its own: the page passes the workflow and
 * gets every change back, and loads and saves it where it belongs (the admin
 * workflow API here; a user's own workflows later).
 *
 * @param {Object} props
 * @param {Object} props.workflow - Normalised by `normalizeStepWorkflow`.
 * @param {(workflow: Object) => void} props.onChange
 * @param {Object<string, string[]>} [props.problems] - Step id → what the last save said about it.
 * @param {boolean} [props.simple=false] - The steps of a personal workflow: each in words, and
 *   the editor writes their references (`simpleSteps.js`).
 * @param {Array<{id: string, name?: string}>|null} [props.approverGroups] - The groups an Ask a
 *   person step may name as who answers (an admin workflow); null leaves that field out.
 * @param {Object} [props.catalog] - The models and tools the forms offer (`useStepCatalog`).
 * @param {(text: string) => Promise<{steps: Object[], note: string}>} [props.onDescribe] - Drafts
 *   simple steps from words (simple view only); without it there is no "Describe the next step".
 * @param {(error: Error) => string} [props.describeError] - The message of a failed draft.
 * @param {Object<string, 'added'|'changed'>} [props.marks] - Steps the page marks as added or
 *   changed in its conversation (`WorkflowConversation`), until the page clears them.
 */
function StepListEditor({
  workflow,
  onChange: onWorkflowChange,
  problems = {},
  simple = false,
  approverGroups = null,
  catalog = undefined,
  onDescribe = null,
  describeError = error => error?.message || '',
  marks = null
}) {
  // A change by hand ends the marks of the steps a description added.
  const onChange = next => {
    setDrafted(EMPTY_SET);
    onWorkflowChange(simple ? wireSimpleSteps(next) : next);
  };
  // In the simple view the references are the editor's own: a move or a removal
  // works on the workflow without them, and the change wires it again.
  const base = simple ? unwireSimpleSteps(workflow) : workflow;
  const places = catalog?.places ?? null;
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [openIds, setOpenIds] = useState(() => new Set());
  const announce = useAnnounce();
  const [refusal, setRefusal] = useState(null);
  // The control to focus after the list re-rendered: `${action}-${id}`.
  const focusKeyRef = useRef(null);
  const setFocusKey = key => {
    focusKeyRef.current = key;
  };
  const controlsRef = useRef(new Map());
  const steps = useMemo(() => workflow.steps || [], [workflow.steps]);
  // The steps a description added, marked until the next change by hand.
  const [drafted, setDrafted] = useState(() => EMPTY_SET);
  // A description that answers after Discard or leaving the page changes nothing.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // The workflow as it is now, for a description that answers after the person changed it.
  const workflowRef = useRef(workflow);
  useEffect(() => {
    workflowRef.current = workflow;
  }, [workflow]);

  const describe = async text => {
    const draft = await onDescribe(text);
    if (!mountedRef.current) return { added: 0, note: '' };
    const { workflow: next, ids } = applyDraftSteps(
      workflowRef.current,
      draft.steps,
      null,
      language
    );
    onWorkflowChange(next);
    setDrafted(new Set(ids));
    if (ids[0]) setFocusKey(`edit-${ids[0]}`);
    return { added: ids.length, note: draft.note || '' };
  };
  /** What kind of step it is, in the words of the view. */
  const kindLabelOf = step => {
    const key = simple ? simpleKindKey(workflow, step) : null;
    return key
      ? t(`workflows.simpleSteps.kinds.${key}`, SIMPLE_NAMES[key])
      : stepKindLabel(t, step.kind);
  };
  const nameOf = step => localText(step.title, language) || kindLabelOf(step) || step.id;

  useEffect(() => {
    if (!focusKeyRef.current) return;
    controlsRef.current.get(focusKeyRef.current)?.focus();
    focusKeyRef.current = null;
  }, [workflow, openIds]);

  const register = key => element => {
    if (element) controlsRef.current.set(key, element);
    else controlsRef.current.delete(key);
  };

  /** Applies a model change, or shows why it was refused. */
  const apply = (result, message, focus) => {
    if (result.error) {
      // The model names steps by id: show their titles.
      const params = Object.fromEntries(
        Object.entries(result.error.params || {}).map(([name, value]) => {
          const named = steps.find(step => step.id === value);
          return [name, named ? nameOf(named) : value];
        })
      );
      const text = t(
        `workflows.stepEditor.refusals.${result.error.key}`,
        result.error.fallback,
        params
      );
      setRefusal(text);
      announce(text);
      return false;
    }
    setRefusal(null);
    onChange(result.workflow);
    if (message) announce(message);
    if (focus) setFocusKey(focus);
    return true;
  };

  const toggle = id =>
    setOpenIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const add = (kind, parent, choice = null, place = {}) => {
    const result = choice
      ? addSimpleStep(workflow, choice, parent, places, place)
      : addStep(workflow, kind, parent, place);
    if (
      apply(
        result,
        t('workflows.stepEditor.announce.added', 'Added “{{step}}”', {
          step: choice
            ? t(`workflows.simpleSteps.kinds.${choice.key}`, SIMPLE_NAMES[choice.key])
            : stepKindLabel(t, kind)
        }),
        result.id ? `edit-${result.id}` : null
      )
    ) {
      setOpenIds(current => new Set(current).add(result.id));
    }
  };

  const move = (step, direction) => {
    const list = listOf(steps, step.parent ?? null);
    const index = list.indexOf(step) + direction;
    const position = index + 1;
    const result = moveStep(base, step.id, direction);
    const moved = t(
      'workflows.stepEditor.announce.moved',
      'Moved “{{step}}” to position {{position}}',
      { step: nameOf(step), position }
    );
    const byId = id => nameOf(steps.find(entry => entry.id === id) || { id });
    const removed = result.removed
      ? t(
          'workflows.stepEditor.announce.connectionRemoved',
          'This removed the connection “{{from}}” → “{{to}}” drawn in the flow view.',
          { from: byId(result.removed.from), to: byId(result.removed.to) }
        )
      : null;
    // Keep the focus on the button pressed; when the step reached the end of
    // its list that button is disabled, so the focus goes to the other one.
    const firstMovable = list[0]?.kind === 'start' ? 1 : 0;
    const atEnd = direction < 0 ? index <= firstMovable : index >= list.length - 1;
    const pressed = direction < 0 ? 'up' : 'down';
    const other = direction < 0 ? 'down' : 'up';
    const applied = apply(
      result,
      removed ? `${moved}. ${removed}` : moved,
      `${atEnd ? other : pressed}-${step.id}`
    );
    if (applied && removed) setRefusal(removed);
  };

  /** The simple Add step menu: the simple steps first, the other kinds behind "More". */
  const simpleMenu = (parent, choices, kinds, place) => {
    // A search nobody set up is not offered.
    const canFind = !places || places.ifinder || places.project;
    const simpleChoices = choices.filter(choice => canFind || choice.key !== 'find');
    const shown = new Set(simpleChoices.map(choice => choice.kind));
    return {
      choices: simpleChoices.map(choice => ({
        key: choice.key,
        icon: { kind: choice.kind, report: choice.report },
        label: t(`workflows.simpleSteps.kinds.${choice.key}`, SIMPLE_NAMES[choice.key]),
        help: t(`workflows.simpleSteps.help.${choice.key}`, SIMPLE_HELP[choice.key]),
        pick: () => add(choice.kind, parent, choice, place)
      })),
      more: kinds
        .filter(kind => !shown.has(kind) && (canFind || kind !== 'find-documents'))
        .map(kind => ({
          key: kind,
          icon: { kind },
          label: stepKindLabel(t, kind),
          help: t(`workflows.stepEditor.kindHelp.${kindKeyOf(kind)}`, KIND_HELP[kind]),
          pick: () => add(kind, parent, null, place)
        }))
    };
  };

  /** What a screen reader hears when a step moved into an arm. */
  const armMessage = (step, branchId, arm) => {
    const params = {
      step: nameOf(step),
      branch: nameOf(steps.find(entry => entry.id === branchId))
    };
    return arm === 'ifTrue'
      ? t(
          'workflows.stepEditor.announce.onlyYes',
          '“{{step}}” now runs only when “{{branch}}” is Yes',
          params
        )
      : t(
          'workflows.stepEditor.announce.onlyNo',
          '“{{step}}” now runs only when “{{branch}}” is No',
          params
        );
  };

  const stepsById = new Map(steps.map(step => [step.id, step]));

  /** What stands under a step: a plus, or a way of a Branch that runs nothing. */
  const renderBelow = (step, { type, depth, before, arm }, parent) => {
    const empty = type === 'empty';
    const params = {
      step: nameOf(step),
      branch: arm ? nameOf(stepsById.get(arm.branch)) : ''
    };
    // Two Branches show the same short words: a screen reader also hears which one.
    let spokenLabel;
    let label = t('workflows.stepEditor.addBelow', 'Add a step below “{{step}}”', params);
    if (arm?.arm === 'ifTrue') {
      label = empty
        ? t('workflows.stepEditor.addYes', 'Add a step for Yes')
        : t(
            'workflows.stepEditor.addBelowYes',
            'Add a step below “{{step}}”, when “{{branch}}” is Yes',
            params
          );
    } else if (arm) {
      label = empty
        ? t('workflows.stepEditor.addNo', 'Add a step for No')
        : t(
            'workflows.stepEditor.addBelowNo',
            'Add a step below “{{step}}”, when “{{branch}}” is No',
            params
          );
    }
    if (empty) {
      spokenLabel =
        arm.arm === 'ifTrue'
          ? t('workflows.stepEditor.addYesOf', 'Add a step for Yes of “{{branch}}”', params)
          : t('workflows.stepEditor.addNoOf', 'Add a step for No of “{{branch}}”', params);
    }
    const key = `${step.id}-${type}-${depth}-${arm?.arm || 'all'}`;
    const place = { before, arm };
    const kinds = parent ? BODY_KINDS : ADDABLE_KINDS;
    const choices = parent ? SIMPLE_BODY_CHOICES : SIMPLE_CHOICES;
    const menu = (
      <AddStepMenu
        id={`add-at-${key}`}
        kinds={kinds}
        {...(simple ? simpleMenu(parent, choices, kinds, place) : {})}
        compact={!empty}
        label={label}
        spokenLabel={spokenLabel}
        onAdd={kind => add(kind, parent, null, place)}
      />
    );
    if (!empty) {
      return (
        <div key={key} className={`${indentOf(depth)} pl-3`} data-testid={`add-${key}`}>
          {menu}
        </div>
      );
    }
    return (
      <div
        key={key}
        className={`${indentOf(depth)} mt-1 rounded-control border border-dashed border-line px-3 pb-2`}
        data-testid={`empty-${arm.branch}-${arm.arm}`}
      >
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <ArmBadge arm={arm.arm} />
          {arm.arm === 'ifTrue'
            ? t('workflows.stepEditor.emptyYes', 'Nothing runs only for Yes.')
            : t('workflows.stepEditor.emptyNo', 'Nothing runs only for No.')}
        </p>
        {menu}
      </div>
    );
  };

  const renderRow = ({ step, notes, path, apart, below }, number, list) => {
    const open = openIds.has(step.id);
    const index = list.indexOf(step);
    const first = index === 0 || list[index - 1]?.kind === 'start';
    const last = index === list.length - 1;
    const missing = [
      ...missingFieldsOf(step).map(field => t(`workflows.stepEditor.fieldNames.${field}`, field)),
      ...missingActionInputs(step, catalog?.tools)
    ];
    const own = problems[step.id] || [];
    const formId = `step-form-${step.id}`;
    const isStart = step.kind === 'start';
    const summary = stepSummary(t, step, { workflow, stepsById, language, catalog });
    const box = (
      <div
        data-testid={`step-row-${step.id}`}
        className={`${indentOf(path.length)} rounded-control border border-line bg-surface`}
      >
        {/* The title opens the step from anywhere on its row. */}
        <div className="relative flex flex-wrap items-start gap-2 p-2">
          <span
            aria-hidden="true"
            className="min-w-6 shrink-0 pt-1.5 text-right text-sm tabular-nums text-fg-muted"
          >
            {number}.
          </span>
          <StepIcon kind={step.kind} report={simple && isReportStep(workflow, step)} />
          <div className="min-w-0 flex-1 basis-40">
            <div className="flex flex-wrap items-center gap-x-2">
              {path.length > 0 && <ArmBadge arm={path.at(-1).arm} />}
              <h3 className="text-sm font-medium text-fg">
                <button
                  type="button"
                  ref={register(`edit-${step.id}`)}
                  aria-expanded={open}
                  aria-controls={formId}
                  onClick={() => toggle(step.id)}
                  className="text-left after:absolute after:inset-0 after:content-[''] hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <span className="sr-only">
                    {t('workflows.stepEditor.stepNumber', 'Step {{number}}:', { number })}{' '}
                  </span>
                  {nameOf(step)}
                </button>
              </h3>
              {nameOf(step) !== kindLabelOf(step) && (
                <p className="text-xs text-fg-muted">{kindLabelOf(step)}</p>
              )}
            </div>
            {summary.length > 0 && (
              <p
                className="line-clamp-2 break-words text-xs text-fg-secondary sm:line-clamp-1"
                data-testid={`step-summary-${step.id}`}
              >
                <PartsLine parts={summary} />
              </p>
            )}
            {drafted.has(step.id) && (
              <p className="text-xs font-medium text-primary-fg" data-testid="drafted-step">
                {t('workflows.describeStep.newBadge', 'Added from your description')}
              </p>
            )}
            {!drafted.has(step.id) && marks?.[step.id] && (
              <p
                className="text-xs font-medium text-primary-fg"
                data-testid="conversation-step"
                data-mark={marks[step.id]}
              >
                {marks[step.id] === 'added'
                  ? t('workflows.conversation.addedBadge', 'Added in the conversation')
                  : t('workflows.conversation.changedBadge', 'Changed in the conversation')}
              </p>
            )}
            {missing.length > 0 && (
              <p className="text-xs text-warning">
                {t('workflows.stepEditor.needs', 'Still needs: {{fields}}', {
                  fields: missing.join(', ')
                })}
              </p>
            )}
            {!isStart && (
              // Above the row's own button.
              <div className="relative z-10 w-fit">
                <BranchNote
                  notes={notes}
                  quiet={!apart}
                  steps={steps}
                  step={step}
                  nameOf={nameOf}
                  onPick={(branch, arm) =>
                    apply(
                      { workflow: putInArm(workflow, step.id, branch, arm) },
                      armMessage(step, branch, arm),
                      `edit-${step.id}`
                    )
                  }
                />
              </div>
            )}
            {own.map(message => (
              <p key={message} className="text-xs text-danger">
                {message}
              </p>
            ))}
          </div>
          {!isStart && (
            <fieldset
              className="relative z-10 m-0 flex min-w-0 border-0 p-0"
              aria-label={t('workflows.stepEditor.actionsFor', 'Actions for “{{step}}”', {
                step: nameOf(step)
              })}
            >
              <RowButton
                icon="chevron-up"
                label={t('workflows.stepEditor.moveUp', 'Move up')}
                buttonRef={register(`up-${step.id}`)}
                disabled={first}
                onClick={() => move(step, -1)}
              />
              <RowButton
                icon="chevron-down"
                label={t('workflows.stepEditor.moveDown', 'Move down')}
                buttonRef={register(`down-${step.id}`)}
                disabled={last}
                onClick={() => move(step, 1)}
              />
              <RowButton
                icon="document-duplicate"
                label={t('workflows.stepEditor.duplicate', 'Duplicate')}
                onClick={() => {
                  const result = simple
                    ? duplicateSimpleStep(base, step.id)
                    : duplicateStep(base, step.id);
                  apply(
                    result,
                    t('workflows.stepEditor.announce.duplicated', 'Copied “{{step}}”', {
                      step: nameOf(step)
                    }),
                    result.id ? `edit-${result.id}` : null
                  );
                }}
              />
              <RowButton
                icon="trash"
                label={t('workflows.stepEditor.remove', 'Remove')}
                onClick={() => {
                  const target = list[index - 1] || list[index + 1];
                  // The only step of a For each: the focus goes to the For each.
                  let focusKey = null;
                  if (target) focusKey = `edit-${target.id}`;
                  else if (step.parent) focusKey = `edit-${step.parent}`;
                  apply(
                    removeStep(base, step.id),
                    t('workflows.stepEditor.announce.removed', 'Removed “{{step}}”', {
                      step: nameOf(step)
                    }),
                    focusKey
                  );
                }}
              />
            </fieldset>
          )}
        </div>
        {open && (
          <div id={formId} className="border-t border-line p-3">
            <StepForm
              step={step}
              workflow={workflow}
              choices={valueChoicesFor(workflow, step.id)}
              onChange={next => onChange(updateStep(workflow, step.id, next))}
              simple={simple}
              report={simple && isReportStep(workflow, step)}
              approverGroups={approverGroups}
              catalog={catalog}
            />
          </div>
        )}
        {step.kind === 'for-each' && (
          <div className="border-t border-line py-2 pl-3 pr-2 sm:pl-8">
            <p className="text-xs font-medium text-fg-secondary">
              {t('workflows.stepEditor.forEachBody', 'For each item, run:')}
            </p>
            {renderList(step.id, `${number}.`)}
            <AddStepMenu
              id={`add-in-${step.id}`}
              kinds={BODY_KINDS}
              {...(simple ? simpleMenu(step.id, SIMPLE_BODY_CHOICES, BODY_KINDS) : {})}
              label={t('workflows.stepEditor.addInside', 'Add a step inside “{{step}}”', {
                step: nameOf(step)
              })}
              onAdd={kind => add(kind, step.id)}
            />
          </div>
        )}
      </div>
    );
    return (
      <li key={step.id} className={below.length ? undefined : 'pb-2'}>
        {box}
        {below.map(entry => renderBelow(step, entry, step.parent ?? null))}
      </li>
    );
  };

  function renderList(parent, prefix = '') {
    const list = listOf(steps, parent);
    if (!list.length) {
      return (
        <p className="mt-1 text-xs text-fg-muted">
          {t('workflows.stepEditor.emptyBody', 'No steps inside yet.')}
        </p>
      );
    }
    return (
      <ol className="mt-1" data-testid={parent ? `step-body-${parent}` : 'step-list'}>
        {rowsOf(steps, parent).map((row, index) => renderRow(row, `${prefix}${index + 1}`, list))}
      </ol>
    );
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="workflow-settings-heading" className="space-y-3">
        <h2 id="workflow-settings-heading" className="text-base font-semibold text-fg">
          {t('workflows.stepEditor.settings', 'Workflow')}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={t('workflows.stepEditor.fields.workflowName', 'Name')}
            value={localText(workflow.name, language)}
            onChange={text =>
              onChange({
                ...workflow,
                name:
                  workflow.name && typeof workflow.name === 'object'
                    ? { ...workflow.name, [language in workflow.name ? language : 'en']: text }
                    : text
              })
            }
            required
          />
          {!simple && (
            <SelectField
              label={t('workflows.stepEditor.fields.delegation', 'Sub-agents')}
              hint={t(
                'workflows.stepEditor.hints.delegation',
                'How much the Agent steps may hand to sub-agents.'
              )}
              value={workflow.delegation || 'normal'}
              options={DELEGATION_LEVELS.map(level => [
                level,
                t(`workflows.stepEditor.delegation.${level}`, level)
              ])}
              onChange={level => onChange({ ...workflow, delegation: level })}
            />
          )}
          <div className="sm:col-span-2">
            <TextField
              label={t('workflows.stepEditor.fields.workflowDescription', 'Description')}
              rows={2}
              value={localText(workflow.description, language)}
              onChange={text =>
                onChange({
                  ...workflow,
                  description:
                    workflow.description && typeof workflow.description === 'object'
                      ? {
                          ...workflow.description,
                          [language in workflow.description ? language : 'en']: text
                        }
                      : text
                })
              }
            />
          </div>
        </div>
      </section>

      <section aria-labelledby="workflow-steps-heading">
        <h2 id="workflow-steps-heading" className="text-base font-semibold text-fg">
          {t('workflows.stepEditor.steps', 'Steps')}
        </h2>
        <p className="text-sm text-fg-muted">
          {t(
            'workflows.stepEditor.intro',
            'The steps run from top to bottom. Open a step to change it. The plus adds a step in between.'
          )}
        </p>
        {refusal && (
          <p
            data-testid="step-list-refusal"
            className="mt-2 rounded-control bg-warning-subtle px-2 py-1 text-sm text-warning"
          >
            {refusal}
          </p>
        )}
        {renderList(null)}
        {steps.some(step => step.kind !== 'start') &&
          Object.keys(workflow.results || {}).length === 0 && (
            <p
              data-testid="step-list-no-result"
              className="mt-2 rounded-control bg-warning-subtle px-2 py-1 text-sm text-warning"
            >
              {t(
                'workflows.stepEditor.noResult',
                'This workflow gives no result yet. Add a “{{step}}” step at the end, so a run has something to show and keep.',
                {
                  step: simple
                    ? t('workflows.simpleSteps.kinds.report', SIMPLE_NAMES.report)
                    : stepKindLabel(t, 'write-result')
                }
              )}
            </p>
          )}
        <AddStepMenu
          id="add-step-top"
          kinds={ADDABLE_KINDS}
          {...(simple ? simpleMenu(null, SIMPLE_CHOICES, ADDABLE_KINDS) : {})}
          label={t('workflows.stepEditor.addStep', 'Add step')}
          onAdd={kind => add(kind, null)}
        />
        {simple && onDescribe && (
          <DescribeStep onDescribe={describe} errorMessage={describeError} />
        )}
      </section>
    </div>
  );
}

export default StepListEditor;
