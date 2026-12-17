// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { SMALL_BUTTON_CLASS } from './stepFields';

/**
 * "Describe the next step" (#3774, #3780): a person writes what should
 * happen next, a model drafts the simple steps, and the editor adds them
 * unsaved. Below the step list of a personal workflow.
 *
 * @param {Object} props
 * @param {(text: string) => Promise<{added: number, note: string}>} props.onDescribe - Drafts and
 *   adds the steps; resolves with how many were added and the model's note.
 * @param {(error: Error) => string} props.errorMessage - The message of a failed draft.
 */
function DescribeStep({ onDescribe, errorMessage }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);

  const submit = async event => {
    event.preventDefault();
    const said = text.trim();
    if (!said || busy) return;
    setBusy(true);
    setOutcome(null);
    try {
      const { added, note } = await onDescribe(said);
      const message = t('workflows.describeStep.added', {
        count: added,
        defaultValue: added === 1 ? 'Added 1 step.' : 'Added {{count}} steps.'
      });
      setOutcome({ kind: 'ok', message, note });
      announce(note ? `${message} ${note}` : message);
      setText('');
    } catch (error) {
      const message = errorMessage(error);
      setOutcome({ kind: 'error', message });
      announce(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="mt-4 rounded-control border border-dashed border-line p-3"
      data-testid="describe-step"
    >
      <label htmlFor={`${id}-text`} className="block text-sm font-medium text-fg">
        {t('workflows.describeStep.label', 'Describe the next step')}
      </label>
      <p id={`${id}-hint`} className="text-xs text-fg-muted">
        {t(
          'workflows.describeStep.hint',
          'Write what should happen next, for example "Summarise each document in three bullets". The steps are added below; check them before you save.'
        )}
      </p>
      <textarea
        id={`${id}-text`}
        rows={2}
        value={text}
        maxLength={2000}
        aria-describedby={`${id}-hint`}
        onChange={event => setText(event.target.value)}
        className="mt-2 w-full rounded-control border border-line bg-surface px-2 py-1.5 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className={SMALL_BUTTON_CLASS}
          disabled={busy || !text.trim()}
          aria-busy={busy || undefined}
        >
          {busy
            ? t('workflows.describeStep.working', 'Adding steps…')
            : t('workflows.describeStep.submit', 'Add these steps')}
        </button>
        {outcome && (
          <p
            className={`text-sm ${outcome.kind === 'error' ? 'text-danger' : 'text-fg-muted'}`}
            data-testid="describe-step-outcome"
          >
            {outcome.message}
            {outcome.note ? ` ${outcome.note}` : ''}
          </p>
        )}
      </div>
    </form>
  );
}

export default DescribeStep;
