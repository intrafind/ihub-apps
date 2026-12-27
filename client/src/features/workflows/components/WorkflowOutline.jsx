// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { stepKindLabel, stepOptionsOf, stepTitle } from '../steps/stepLabels';

/**
 * The options that say how a step works rather than what it does: the start
 * dialog leaves them out unless technical details are on.
 */
const TECHNICAL_OPTIONS = new Set([
  'model',
  'tools',
  'skills',
  'outputSchema',
  'freshContext',
  'parallel',
  'retries',
  'collect'
]);

/** One step of the outline: its name, its kind and the options that say what it does. */
function OutlineStep({ step, number, stepsById, language, t, hideTechnical, children }) {
  const title = stepTitle(t, step, language);
  const kind = stepKindLabel(t, step.kind);
  const description = getLocalizedContent(step.description, language);
  const options = stepOptionsOf(t, step, stepsById, language).filter(
    entry => !hideTechnical || !TECHNICAL_OPTIONS.has(entry.key)
  );
  return (
    <li className="text-sm" data-testid={`outline-step-${step.id}`}>
      <div className="flex items-baseline gap-2 flex-wrap">
        {number !== null && (
          <span className="w-5 shrink-0 text-right text-fg-subtle tabular-nums">{number}.</span>
        )}
        <span className="font-medium text-fg">{title}</span>
        {title !== kind && (
          <span className="rounded-sm border border-line px-1.5 text-xs text-fg-muted">{kind}</span>
        )}
      </div>
      {(description || options.length > 0) && (
        <div className={number !== null ? 'ml-7' : ''}>
          {description && <p className="text-xs text-fg-muted-strong">{description}</p>}
          {options.length > 0 && (
            <dl className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-2 text-xs">
              {options.map(entry => (
                <div key={entry.key} className="contents">
                  <dt className="text-fg-muted">{entry.label}</dt>
                  <dd className="min-w-0 wrap-break-word text-fg-muted-strong">{entry.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
      {children}
    </li>
  );
}

/**
 * A read-only outline of a version 2 workflow: its steps in the order of the
 * definition, each with its kind and the options that say what it does; the
 * steps of a For each sit under it. Nothing in it can be changed.
 *
 * @param {Object} props
 * @param {Object} props.workflow - A version 2 workflow (`schemaVersion: 2`, `steps`).
 * @param {string} [props.headingId] - The id of the heading that names the list.
 * @param {boolean} [props.hideTechnical=false] - Leaves out the options of how a step
 *   works (model, tools, retries, …).
 */
function WorkflowOutline({ workflow, headingId, hideTechnical = false }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const steps = useMemo(() => (Array.isArray(workflow?.steps) ? workflow.steps : []), [workflow]);
  const stepsById = useMemo(() => new Map(steps.map(step => [step.id, step])), [steps]);
  if (steps.length === 0) return null;
  const topLevel = steps.filter(step => !step.parent);
  return (
    <ol
      className="space-y-2"
      aria-labelledby={headingId}
      aria-label={headingId ? undefined : t('workflows.outline.label', 'Steps of the workflow')}
      data-testid="workflow-outline"
    >
      {topLevel.map((step, index) => {
        const body = steps.filter(child => child.parent === step.id);
        return (
          <OutlineStep
            key={step.id}
            step={step}
            number={index + 1}
            stepsById={stepsById}
            language={language}
            t={t}
            hideTechnical={hideTechnical}
          >
            {body.length > 0 && (
              <ul
                className="ml-7 mt-1 space-y-1.5 border-l border-line pl-3"
                aria-label={t('workflows.outline.body', 'For every item')}
              >
                {body.map(child => (
                  <OutlineStep
                    key={child.id}
                    step={child}
                    number={null}
                    stepsById={stepsById}
                    language={language}
                    t={t}
                    hideTechnical={hideTechnical}
                  />
                ))}
              </ul>
            )}
          </OutlineStep>
        );
      })}
    </ol>
  );
}

export default WorkflowOutline;
