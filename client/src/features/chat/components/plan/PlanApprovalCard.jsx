// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../../shared/components/Button';
import Icon from '../../../../shared/components/Icon';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { useApprovalArrival } from '../../hooks/useApprovalArrival';
import { blockedText, PlanStepEditor, PlanStepView } from './PlanStep';
import { addStep, emptyFields, moveStep, planRows, removeStep, stepCount } from './planEdits';

/** The criteria a plan may have at most, as the server allows. */
const MAX_CRITERIA = 10;

const FIELD_CLASS =
  'w-full rounded-md border border-line-control bg-control px-2 py-1 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring aria-invalid:border-danger';

/** What the person decided, or why the card takes no answer any more. */
function decisionTextOf(t, approval) {
  switch (approval.decision) {
    case 'approved':
      return approval.argsEdited
        ? t('plan.approval.decided.approvedEdited', 'You approved the plan with your changes.')
        : t('plan.approval.decided.approved', 'You approved the plan.');
    case 'changes':
      return t(
        'plan.approval.decided.changes',
        'You asked for changes. The agent writes a new plan.'
      );
    case 'rejected':
      return t('plan.approval.decided.rejected', 'You cancelled the plan. Nothing of it ran.');
    default:
      return approval.status === 'expired'
        ? t('plan.approval.expired', 'Nobody approved this plan in time. Nothing of it ran.')
        : t('plan.approval.closed', 'This plan no longer waits for approval.');
  }
}

/** "What done means": the criteria the result is checked against, as text or as fields. */
function Criteria({ criteria, editing, empty, onChange }) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <div className="mt-4">
      <h4 id={headingId} className="text-xs font-semibold text-fg-muted-strong">
        {t('plan.approval.doneWhen', 'Done when')}
      </h4>
      <ul
        aria-labelledby={headingId}
        className={editing ? 'mt-1 space-y-2' : 'mt-1 list-disc pl-5'}
      >
        {criteria.map((text, index) =>
          editing ? (
            <li key={index} className="flex items-start gap-1">
              <textarea
                rows={2}
                value={text}
                maxLength={500}
                className={FIELD_CLASS}
                aria-label={t('plan.approval.criterion', 'Criterion {{number}}', {
                  number: index + 1
                })}
                aria-invalid={empty.has(`criteria.${index}`) || undefined}
                onChange={event =>
                  onChange(criteria.map((old, at) => (at === index ? event.target.value : old)))
                }
              />
              <Button
                variant="ghost"
                size="icon"
                disabled={criteria.length === 1}
                aria-label={t('plan.approval.removeCriterion', 'Remove criterion {{number}}', {
                  number: index + 1
                })}
                onClick={() => onChange(criteria.filter((_, at) => at !== index))}
              >
                <Icon name="trash" size="sm" aria-hidden="true" />
              </Button>
            </li>
          ) : (
            <li key={index} className="break-words">
              {text}
            </li>
          )
        )}
      </ul>
      {editing && criteria.length < MAX_CRITERIA && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1"
          onClick={() => onChange([...criteria, ''])}
        >
          <Icon name="plus" size="sm" aria-hidden="true" />
          {t('plan.approval.addCriterion', 'Add criterion')}
        </Button>
      )}
    </div>
  );
}

/** "Request changes": what the agent should change, in the person's words. */
function ChangeRequest({ disabled, onSend, onClose }) {
  const { t } = useTranslation();
  const fieldId = useId();
  const fieldRef = useRef(null);
  const [text, setText] = useState('');
  useEffect(() => fieldRef.current?.focus(), []);
  return (
    <form
      className="mt-4"
      data-testid="plan-change-request"
      onSubmit={event => {
        event.preventDefault();
        if (text.trim()) onSend(text);
      }}
    >
      <label htmlFor={fieldId} className="font-medium">
        {t('plan.approval.whatToChange', 'What should the agent change?')}
      </label>
      <textarea
        id={fieldId}
        ref={fieldRef}
        rows={3}
        value={text}
        onChange={event => setText(event.target.value)}
        className={`mt-1 ${FIELD_CLASS}`}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={disabled || !text.trim()}>
          {t('plan.approval.sendChanges', 'Send to the agent')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('plan.approval.back', 'Back')}
        </Button>
      </div>
    </form>
  );
}

/**
 * The plan of an agent that waits for the person's approval, in the chat. No
 * workflow runs yet. The person can approve it, change it in place (steps,
 * instructions, tools, order, criteria) and approve that, send it back with
 * what to change, or cancel it. The server checks a changed plan before it
 * runs (`agents/planApproval.js`); when it refuses one, the card opens again
 * with the person's changes still in it.
 *
 * A decided plan folds to one line; its steps stay one click away.
 *
 * @param {Object} props
 * @param {Object} props.approval - `message.toolApproval` with `plan` (runToMessage.buildToolApproval)
 * @param {(answer: {interactionId: string, decision: 'approve'|'reject'|'changes', args?: Object,
 *   feedback?: string}) => void} [props.onDecide] - Without it the card is read-only.
 * @param {boolean} [props.disabled]
 * @returns {JSX.Element}
 */
function PlanApprovalCard({ approval, onDecide = null, disabled = false }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const introId = useId();
  const stepsId = useId();
  const emptyId = useId();
  const stepsRef = useRef(null);
  // The plan as the person changes it; null while they only read it.
  const [draft, setDraft] = useState(null);
  const [requesting, setRequesting] = useState(false);
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState(null);
  // Where the focus goes once the steps changed: the step and the control on it.
  const [focusOn, setFocusOn] = useState(null);

  const pending = !approval.decision && approval.status === 'pending';
  const canAnswer = pending && Boolean(onDecide);
  const regionRef = useApprovalArrival({
    interactionId: approval.interactionId,
    pending,
    canAnswer,
    text: t('plan.approval.waiting', 'The agent wrote a plan. It waits for your approval.')
  });

  // The buttons the person used are gone once they decided: say what happened.
  const announce = useAnnounce();
  const [wasPending, setWasPending] = useState(pending);
  const decided = wasPending && approval.decision ? decisionTextOf(t, approval) : null;
  useEffect(() => {
    if (decided) announce(decided);
  }, [decided, announce]);
  if (pending && !wasPending) setWasPending(true);

  useEffect(() => {
    if (!focusOn || !stepsRef.current) return;
    const row = stepsRef.current.querySelector(`[data-step-id="${CSS.escape(focusOn.id)}"]`);
    const target =
      row?.querySelector(`[data-control="${focusOn.control}"]:not(:disabled)`) ||
      row?.querySelector('[data-control="title"]') ||
      stepsRef.current;
    target.focus();
  }, [focusOn]);

  const editing = canAnswer && draft !== null;
  const plan = editing ? draft : approval.args;
  const rows = planRows(plan);
  const changed = editing && JSON.stringify(draft) !== JSON.stringify(approval.args);
  const empty = editing ? emptyFields(draft) : new Set();
  const { maxSteps, estimate, coversLaterChanges, tools = [] } = approval.plan;
  const answer = rest => onDecide({ interactionId: approval.interactionId, ...rest });

  const move = (id, by) => {
    const next = moveStep(draft, id, by);
    if (!next) return;
    setBlocked(null);
    setDraft(next);
    setFocusOn({ id, control: by < 0 ? 'up' : 'down' });
  };
  const remove = id => {
    const result = removeStep(draft, id);
    if (!result.plan) {
      setBlocked({ id, neededBy: result.neededBy || null });
      announce(blockedText(t, result.neededBy));
      return;
    }
    const at = rows.findIndex(row => row.step.id === id);
    const left = planRows(result.plan);
    setBlocked(null);
    setDraft(result.plan);
    setFocusOn({ id: left[Math.min(at, left.length - 1)].step.id, control: 'remove' });
  };
  const add = () => {
    const { plan: next, id } = addStep(draft);
    setBlocked(null);
    setDraft(next);
    setFocusOn({ id, control: 'title' });
  };

  const showPlan = pending || open;
  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={pending ? introId : undefined}
      data-testid="plan-approval-card"
      className={`mt-2 w-full max-w-full rounded-lg sm:w-2xl border bg-surface p-4 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring ${
        pending ? 'border-warning/50' : 'border-line'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="flex items-center gap-2 font-semibold">
          <Icon
            name="shield-check"
            size="sm"
            className={pending ? 'text-warning' : 'text-fg-muted'}
            aria-hidden="true"
          />
          {pending ? t('plan.approval.title', 'Approve the plan') : t('plan.title', 'Plan')}
        </h3>
        {!pending && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={stepsId}
            onClick={() => setOpen(value => !value)}
          >
            {open
              ? t('plan.approval.hideSteps', 'Hide steps')
              : t('plan.approval.showSteps', 'Show steps')}
          </Button>
        )}
      </div>

      {pending ? (
        <p id={introId} className="mt-1 text-fg-muted-strong">
          {editing
            ? t(
                'plan.approval.introEditing',
                'Change the plan, then approve it. The agent works with your version.'
              )
            : t(
                'plan.approval.intro',
                'The agent wants to work like this. Nothing runs before you approve it.'
              )}
        </p>
      ) : (
        <p className="mt-2 font-medium" data-testid="plan-approval-decision">
          {decisionTextOf(t, approval)}
        </p>
      )}

      <div id={stepsId} hidden={!showPlan}>
        {showPlan && (
          <>
            <ol
              ref={stepsRef}
              tabIndex={-1}
              aria-label={t('plan.approval.steps', 'Steps')}
              data-testid="plan-approval-steps"
              className="mt-3 divide-y divide-line rounded-md border border-line focus:outline-hidden"
            >
              {rows.map(row => {
                const shared = { row, plan, rows, tools };
                return (
                  <li
                    key={row.step.id}
                    data-step-id={row.step.id}
                    className={`flex gap-2 p-3 ${row.loop ? 'pl-8' : ''}`}
                  >
                    <span className="shrink-0 pt-0.5 tabular-nums text-fg-muted">{row.number}</span>
                    <div className="min-w-0 flex-1">
                      {editing ? (
                        <PlanStepEditor
                          {...shared}
                          empty={empty}
                          fieldClass={FIELD_CLASS}
                          canMoveUp={Boolean(moveStep(draft, row.step.id, -1))}
                          canMoveDown={Boolean(moveStep(draft, row.step.id, 1))}
                          blocked={blocked?.id === row.step.id ? blocked : null}
                          onChange={setDraft}
                          onMove={move}
                          onRemove={remove}
                        />
                      ) : (
                        <PlanStepView {...shared} />
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            {editing && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-1"
                data-testid="plan-add-step"
                disabled={Number.isInteger(maxSteps) && stepCount(draft) >= maxSteps}
                onClick={add}
              >
                <Icon name="plus" size="sm" aria-hidden="true" />
                {t('plan.approval.addStep', 'Add step')}
              </Button>
            )}
            <Criteria
              criteria={plan.doneCriteria || []}
              editing={editing}
              empty={empty}
              onChange={doneCriteria => setDraft({ ...draft, doneCriteria })}
            />
          </>
        )}
      </div>

      {pending && !changed && estimate && (
        <p className="mt-3 text-xs text-fg-muted">
          {t(
            'plan.approval.estimate',
            'Estimate: about {{calls}} model calls and {{tokens}} tokens.',
            {
              calls: estimate.modelCalls.toLocaleString(i18n.language),
              tokens: estimate.tokens.toLocaleString(i18n.language)
            }
          )}{' '}
          {estimate.loops && t('plan.approval.estimateLoops', 'A loop is counted with five items.')}
        </p>
      )}
      {pending && (
        <p className="mt-1 text-xs text-fg-muted">
          {coversLaterChanges
            ? t(
                'plan.approval.coversChanges',
                'Your approval also covers changes the agent makes to the plan while it works.'
              )
            : t(
                'plan.approval.asksAgain',
                'If the agent changes the plan while it works, it asks you again.'
              )}
        </p>
      )}

      {canAnswer && requesting && (
        <ChangeRequest
          disabled={disabled}
          onSend={feedback => answer({ decision: 'changes', feedback })}
          onClose={() => setRequesting(false)}
        />
      )}
      {canAnswer && !requesting && (
        <>
          {empty.size > 0 && (
            <p id={emptyId} className="mt-3 text-danger">
              {t('plan.approval.emptyFields', 'Fill in the empty fields before you approve.')}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              disabled={disabled || empty.size > 0}
              aria-describedby={empty.size > 0 ? emptyId : undefined}
              data-testid="plan-approve"
              onClick={() => answer({ decision: 'approve', ...(changed ? { args: draft } : {}) })}
            >
              {changed
                ? t('plan.approval.approveEdited', 'Approve with my changes')
                : t('plan.approval.approve', 'Approve')}
            </Button>
            {editing ? (
              <Button
                variant="secondary"
                data-testid="plan-discard"
                onClick={() => {
                  setDraft(null);
                  setBlocked(null);
                }}
              >
                {changed
                  ? t('plan.approval.discard', 'Discard my changes')
                  : t('plan.approval.stopEditing', 'Stop editing')}
              </Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  disabled={disabled}
                  data-testid="plan-edit"
                  onClick={() => setDraft(approval.args)}
                >
                  <Icon name="pencil" size="sm" aria-hidden="true" />
                  {t('plan.approval.edit', 'Edit plan')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={disabled}
                  data-testid="plan-request-changes"
                  onClick={() => setRequesting(true)}
                >
                  {t('plan.approval.requestChanges', 'Request changes')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={disabled}
                  data-testid="plan-cancel"
                  onClick={() => answer({ decision: 'reject' })}
                >
                  {t('plan.approval.cancel', 'Cancel plan')}
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export default PlanApprovalCard;
