// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { branchNotesOf } from './branchNotes';
import { SMALL_BUTTON_CLASS } from './stepFields';

/**
 * Under a step: when it runs, by the Branch steps above it. A step that runs
 * whichever way a Branch goes says so and offers to run for one way only.
 *
 * @param {Object} props
 * @param {Object[]} props.steps
 * @param {Object} props.step
 * @param {Object} [props.notes] - What `branchNotesReader` says about the step, when the caller
 *   has it already.
 * @param {(step: Object) => string} props.nameOf
 * @param {boolean} [props.quiet=false] - The list already shows which way the step is on: only a
 *   screen reader gets it in words.
 * @param {(branchId: string, arm: 'ifTrue'|'ifFalse') => void} props.onPick
 */
function BranchNote({ steps, step, notes, nameOf, onPick, quiet = false }) {
  const { t } = useTranslation();
  const { only, either, movable } = notes ?? branchNotesOf(steps, step);
  const branchName = id => nameOf(steps.find(entry => entry.id === id));
  return (
    <>
      {only.map(({ branch, arm }) => (
        <p
          key={branch}
          className={quiet ? 'sr-only' : 'text-xs text-fg-muted'}
          data-testid={`runs-only-${step.id}`}
        >
          {arm === 'ifTrue'
            ? t('workflows.stepEditor.branch.onlyYes', 'Only when “{{branch}}” is Yes', {
                branch: branchName(branch)
              })
            : t('workflows.stepEditor.branch.onlyNo', 'Only when “{{branch}}” is No', {
                branch: branchName(branch)
              })}
        </p>
      ))}
      {either && (
        <div className="mt-1 space-y-1" data-testid={`runs-either-${step.id}`}>
          <p className="text-xs text-fg-secondary">
            {t(
              'workflows.stepEditor.branch.either',
              'Runs whichever way “{{branch}}” goes, Yes or No.',
              { branch: branchName(either) }
            )}
          </p>
          {movable && (
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className={SMALL_BUTTON_CLASS}
                onClick={() => onPick(either, 'ifTrue')}
              >
                {t('workflows.stepEditor.branch.makeYes', 'Run only for Yes')}
              </button>
              <button
                type="button"
                className={SMALL_BUTTON_CLASS}
                onClick={() => onPick(either, 'ifFalse')}
              >
                {t('workflows.stepEditor.branch.makeNo', 'Run only for No')}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default BranchNote;
