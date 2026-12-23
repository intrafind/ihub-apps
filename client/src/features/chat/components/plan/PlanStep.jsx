// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Badge from '../../../../shared/components/Badge';
import Button from '../../../../shared/components/Button';
import Icon from '../../../../shared/components/Icon';
import { argumentLabel } from '../ApprovalArguments';
import { changeStep } from './planEdits';

/** What a step does, for the badge beside its title. An agent step has none: it is the norm. */
const KIND_TEXT = {
  ask: 'Question to you',
  action: 'Action',
  loop: 'For each item',
  branch: 'Decision'
};

/** Instructions longer than this are cut until the person opens them. */
const LONG_INSTRUCTIONS = 220;
/** Characters a field takes at most, as the server allows (`agents/planMode.js`). */
const LIMITS = { title: 120, instructions: 8000, question: 2000 };

/** The name a person knows a tool by. */
function toolTitle(t, id, tools) {
  if (id === 'web-search') return t('plan.approval.webSearch', 'Web search');
  return tools.find(tool => tool.id === id)?.title || id;
}

/** The offered tools a step may use; an entry without an action stands for all of that installation. */
function chosenTools(step, tools) {
  const named = step.tools || [];
  return tools
    .map(tool => tool.id)
    .filter(id => named.includes(id) || named.includes(id.split(':')[0]));
}

/** What a loop goes over, or what a branch decides on, in a sentence with the step titles. */
function flowText(t, step, rows) {
  const nameOf = id => {
    const row = rows.find(entry => entry.step.id === id);
    return row ? `${row.number.replace(/\.$/, '')} (${row.step.title})` : id;
  };
  const listOf = ids =>
    (ids || [])
      .map(id => rows.find(entry => entry.step.id === id)?.number.replace(/\.$/, '') || id)
      .join(', ');
  if (step.kind === 'loop') {
    return t('plan.approval.loopOver', 'Runs once for each item of step {{step}}.', {
      step: nameOf(step.over)
    });
  }
  let equals = step.when.equals;
  if (equals === true) equals = t('common.yes', 'Yes');
  if (equals === false) equals = t('common.no', 'No');
  const values = {
    step: nameOf(step.when.step),
    answer: String(equals),
    matching: listOf(step.ifTrue),
    otherwise: listOf(step.ifFalse)
  };
  return step.ifFalse?.length
    ? t(
        'plan.approval.branchElse',
        'If the answer to step {{step}} is “{{answer}}”: step {{matching}}. Otherwise: step {{otherwise}}.',
        values
      )
    : t(
        'plan.approval.branch',
        'If the answer to step {{step}} is “{{answer}}”: step {{matching}}.',
        values
      );
}

/** Why a step was not taken out: another one needs it, or the plan would end without a result. */
export function blockedText(t, neededBy) {
  return neededBy
    ? t(
        'plan.approval.neededBy',
        'Step {{number}} needs this step. Remove step {{number}} first.',
        { number: neededBy }
      )
    : t(
        'plan.approval.lastStep',
        'A plan ends with a step in which the agent writes the result, so this step stays.'
      );
}

/** The arguments of an action; the text ones as fields while editing. */
function ActionArguments({ step, rows, editing, fieldClass, onChange }) {
  const { t } = useTranslation();
  const baseId = useId();
  const entries = Object.entries(step.with || {});
  if (entries.length === 0) return null;
  const textOf = value => {
    if (value === true) return t('common.yes', 'Yes');
    if (value === false) return t('common.no', 'No');
    if (value && typeof value === 'object') {
      return value.from === 'item'
        ? t('plan.approval.fromItem', 'The current item')
        : t('plan.approval.fromStep', 'The result of step {{step}}', {
            step:
              rows.find(row => row.step.id === value.from)?.number.replace(/\.$/, '') || value.from
          });
    }
    return String(value);
  };
  return (
    <dl className="mt-1 space-y-1">
      {entries.map(([name, value]) => (
        <div key={name} className="grid gap-x-3 sm:grid-cols-[9rem_1fr]">
          <dt className="text-xs text-fg-muted sm:pt-0.5">
            {editing && typeof value === 'string' ? (
              <label htmlFor={`${baseId}-${name}`}>{argumentLabel(name)}</label>
            ) : (
              argumentLabel(name)
            )}
          </dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words">
            {editing && typeof value === 'string' ? (
              <textarea
                id={`${baseId}-${name}`}
                rows={value.length > 80 || value.includes('\n') ? 3 : 1}
                maxLength={4000}
                value={value}
                className={fieldClass}
                onChange={event => onChange({ with: { ...step.with, [name]: event.target.value } })}
              />
            ) : (
              textOf(value)
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * One step of a plan, to read.
 *
 * @param {Object} props
 * @param {{step: Object}} props.row - From `planRows`.
 * @param {Object[]} props.rows - Every row, to name other steps.
 * @param {{id: string, title: string}[]} props.tools - The tools of the agent.
 */
export function PlanStepView({ row, rows, tools }) {
  const { t } = useTranslation();
  const [whole, setWhole] = useState(false);
  const { step } = row;
  const text = step.kind === 'ask' ? step.question : step.instructions || '';
  const long = text.length > LONG_INSTRUCTIONS;
  const used = step.kind === 'action' ? [step.tool] : step.tools || [];
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="break-words font-medium">{step.title}</span>
        {KIND_TEXT[step.kind] && (
          <Badge tone="neutral" shape="rounded">
            {t(`plan.approval.kind.${step.kind}`, KIND_TEXT[step.kind])}
          </Badge>
        )}
      </div>
      {text && (
        <p
          className={`mt-0.5 whitespace-pre-wrap break-words text-fg-muted-strong ${
            long && !whole ? 'line-clamp-3' : ''
          }`}
        >
          {text}
        </p>
      )}
      {long && (
        <button
          type="button"
          aria-expanded={whole}
          onClick={() => setWhole(value => !value)}
          className="text-xs font-medium text-link underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
        >
          {whole
            ? t('plan.approval.showLess', 'Show less')
            : t('plan.approval.showAll', 'Show all')}
        </button>
      )}
      {step.kind === 'ask' && step.options?.length > 0 && (
        <p className="mt-0.5 text-xs text-fg-muted">
          {t('plan.approval.options', 'Options: {{options}}', { options: step.options.join(', ') })}
        </p>
      )}
      {(step.kind === 'loop' || step.kind === 'branch') && (
        <p className="mt-0.5 text-fg-muted-strong">{flowText(t, step, rows)}</p>
      )}
      {used.length > 0 && (
        <p className="mt-0.5 text-xs text-fg-muted">
          {t('plan.approval.uses', 'Uses: {{tools}}', {
            tools: used.map(id => toolTitle(t, id, tools)).join(', ')
          })}
        </p>
      )}
      {step.kind === 'action' && <ActionArguments step={step} rows={rows} />}
    </>
  );
}

/**
 * One step of a plan, to change: its title, what it does, the tools it may
 * use, its place, and whether it stays.
 *
 * @param {Object} props
 * @param {{step: Object, number: string}} props.row
 * @param {Object[]} props.rows
 * @param {Object} props.plan - The plan as changed so far.
 * @param {{id: string, title: string}[]} props.tools
 * @param {Set<string>} props.empty - The fields left empty (`emptyFields`).
 * @param {string} props.fieldClass
 * @param {boolean} props.canMoveUp
 * @param {boolean} props.canMoveDown
 * @param {{neededBy: string|null}|null} props.blocked - Why it was not removed.
 * @param {(plan: Object) => void} props.onChange
 * @param {(id: string, by: -1|1) => void} props.onMove
 * @param {(id: string) => void} props.onRemove
 */
export function PlanStepEditor({
  row,
  rows,
  plan,
  tools,
  empty,
  fieldClass,
  canMoveUp,
  canMoveDown,
  blocked,
  onChange,
  onMove,
  onRemove
}) {
  const { t } = useTranslation();
  const baseId = useId();
  const { step } = row;
  const number = row.number.replace(/\.$/, '');
  const patch = fields => onChange(changeStep(plan, step.id, fields));
  const body = { agent: 'instructions', ask: 'question' }[step.kind];
  const chosen = chosenTools(step, tools);
  const toggleTool = id =>
    patch({
      tools: chosen.includes(id) ? chosen.filter(other => other !== id) : [...chosen, id]
    });
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1">
        <input
          type="text"
          data-control="title"
          value={step.title}
          maxLength={LIMITS.title}
          placeholder={t('plan.approval.titlePlaceholder', 'What this step does')}
          aria-label={t('plan.approval.stepTitle', 'Title of step {{number}}', { number })}
          aria-invalid={empty.has(`${step.id}.title`) || undefined}
          className={`${fieldClass} min-w-40 flex-1 font-medium`}
          onChange={event => patch({ title: event.target.value })}
        />
        <div className="flex">
          <Button
            variant="ghost"
            size="icon"
            data-control="up"
            disabled={!canMoveUp}
            aria-label={t('plan.approval.moveUp', 'Move step {{number}} up', { number })}
            onClick={() => onMove(step.id, -1)}
          >
            <Icon name="chevron-up" size="sm" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            data-control="down"
            disabled={!canMoveDown}
            aria-label={t('plan.approval.moveDown', 'Move step {{number}} down', { number })}
            onClick={() => onMove(step.id, 1)}
          >
            <Icon name="chevron-down" size="sm" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            data-control="remove"
            aria-label={t('plan.approval.removeStep', 'Remove step {{number}}', { number })}
            onClick={() => onRemove(step.id)}
          >
            <Icon name="trash" size="sm" aria-hidden="true" />
          </Button>
        </div>
      </div>
      {blocked && (
        <p className="mt-1 text-danger" data-testid="plan-step-blocked">
          {blockedText(t, blocked.neededBy)}
        </p>
      )}
      {body && (
        <textarea
          rows={3}
          value={step[body]}
          maxLength={LIMITS[body]}
          placeholder={
            body === 'instructions'
              ? t('plan.approval.instructionsPlaceholder', 'Tell the agent what to do in this step')
              : undefined
          }
          aria-label={
            body === 'instructions'
              ? t('plan.approval.stepInstructions', 'Instructions of step {{number}}', { number })
              : t('plan.approval.stepQuestion', 'Question of step {{number}}', { number })
          }
          aria-invalid={empty.has(`${step.id}.${body}`) || undefined}
          className={`mt-2 ${fieldClass}`}
          onChange={event => patch({ [body]: event.target.value })}
        />
      )}
      {(step.kind === 'loop' || step.kind === 'branch') && (
        <p className="mt-1 text-fg-muted-strong">{flowText(t, step, rows)}</p>
      )}
      {step.kind === 'action' && (
        <>
          <p className="mt-1 text-xs text-fg-muted">
            {t('plan.approval.uses', 'Uses: {{tools}}', { tools: toolTitle(t, step.tool, tools) })}
          </p>
          <ActionArguments
            step={step}
            rows={rows}
            editing
            fieldClass={fieldClass}
            onChange={patch}
          />
        </>
      )}
      {step.kind === 'agent' && tools.length > 0 && (
        <fieldset className="mt-2">
          <legend className="text-xs text-fg-muted">
            {t('plan.approval.toolsOfStep', 'Tools this step may use')}
          </legend>
          <div className="mt-1 flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
            {tools.map((tool, index) => (
              <label
                key={tool.id}
                htmlFor={`${baseId}-${index}`}
                className="flex items-center gap-2"
              >
                <input
                  id={`${baseId}-${index}`}
                  type="checkbox"
                  checked={chosen.includes(tool.id)}
                  onChange={() => toggleTool(tool.id)}
                />
                <span className="break-words">{toolTitle(t, tool.id, tools)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}
