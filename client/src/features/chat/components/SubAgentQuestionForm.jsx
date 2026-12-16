// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

const INPUT_CLASS =
  'w-full rounded-md border border-line-control bg-surface px-3 py-1.5 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring';

const PRIMARY_BUTTON_CLASS =
  'inline-flex items-center rounded-md bg-action px-3 py-1.5 text-sm font-medium text-white hover:bg-action-hover focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring focus-visible:ring-offset-2 disabled:opacity-50';

const SECONDARY_BUTTON_CLASS =
  'inline-flex items-center rounded-md border border-line-control px-3 py-1.5 text-sm font-medium text-fg hover:bg-surface-muted focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring focus-visible:ring-offset-2 disabled:opacity-50';

const HTML_INPUT_TYPES = { number: 'number', date: 'date' };

/**
 * The answer body for a filled-in question, or null when nothing is filled in.
 *
 * @param {string} inputType - the prompt's `inputType`
 * @param {string|string[]} value
 * @returns {{value: (string|number|string[])}|null}
 */
export function questionAnswer(inputType, value) {
  if (inputType === 'multi_select') {
    return Array.isArray(value) && value.length ? { value } : null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  if (inputType === 'number') {
    const number = Number(text);
    return Number.isFinite(number) ? { value: number } : null;
  }
  return { value: text };
}

/**
 * The question a sub-agent asks in its parent's chat, as a small form:
 * a text, number or date field, a choice of options, several options, or
 * Yes / No. Skip is offered when the question allows it.
 *
 * @param {Object} props
 * @param {Object} props.prompt - the interaction's prompt
 * @param {boolean} props.submitting
 * @param {(body: Object) => void} props.onAnswer - the answer body to send
 * @returns {JSX.Element}
 */
function SubAgentQuestionForm({ prompt, submitting, onAnswer }) {
  const { t } = useTranslation();
  const fieldId = useId();
  const problemId = useId();
  const announce = useAnnounce();
  const inputType = prompt?.inputType || 'text';
  const options = Array.isArray(prompt?.options) ? prompt.options : [];
  const [value, setValue] = useState(inputType === 'multi_select' ? [] : '');
  const [problem, setProblem] = useState(false);

  const skip = prompt?.allowSkip ? (
    <button
      type="button"
      disabled={submitting}
      onClick={() => onAnswer({ skipped: true })}
      className={SECONDARY_BUTTON_CLASS}
    >
      {t('chat.subAgent.skip', 'Skip')}
    </button>
  ) : null;

  if (inputType === 'confirm') {
    return (
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => onAnswer({ value: 'yes' })}
          className={PRIMARY_BUTTON_CLASS}
        >
          {t('chat.subAgent.yes', 'Yes')}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => onAnswer({ value: 'no' })}
          className={SECONDARY_BUTTON_CLASS}
        >
          {t('chat.subAgent.no', 'No')}
        </button>
        {skip}
      </div>
    );
  }

  const submit = event => {
    event.preventDefault();
    const body = questionAnswer(inputType, value);
    if (!body) {
      setProblem(true);
      announce(t('chat.subAgent.answerRequired', 'Enter an answer, or skip the question.'));
      return;
    }
    onAnswer(body);
  };

  let field;
  if (inputType === 'single_select' || inputType === 'multi_select') {
    const multiple = inputType === 'multi_select';
    field = (
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">{prompt?.message}</legend>
        {options.map(option => (
          <label key={option.value} className="flex items-center gap-2 text-sm text-fg">
            <input
              type={multiple ? 'checkbox' : 'radio'}
              name={fieldId}
              value={option.value}
              disabled={submitting}
              checked={multiple ? value.includes(option.value) : value === option.value}
              onChange={event => {
                setProblem(false);
                if (!multiple) setValue(option.value);
                else
                  setValue(prev =>
                    event.target.checked
                      ? [...prev, option.value]
                      : prev.filter(entry => entry !== option.value)
                  );
              }}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
    );
  } else {
    field = (
      <>
        <label htmlFor={fieldId} className="sr-only">
          {t('chat.subAgent.answer', 'Your answer')}
        </label>
        <input
          id={fieldId}
          type={HTML_INPUT_TYPES[inputType] || 'text'}
          value={value}
          disabled={submitting}
          placeholder={prompt?.placeholder || ''}
          aria-invalid={problem || undefined}
          aria-describedby={problem ? problemId : undefined}
          onChange={event => {
            setProblem(false);
            setValue(event.target.value);
          }}
          className={INPUT_CLASS}
        />
      </>
    );
  }

  return (
    <form className="mt-3 flex flex-col gap-2" onSubmit={submit} noValidate>
      {field}
      {problem && (
        <p id={problemId} className="text-xs text-danger">
          {t('chat.subAgent.answerRequired', 'Enter an answer, or skip the question.')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={submitting} className={PRIMARY_BUTTON_CLASS}>
          {t('chat.subAgent.send', 'Send answer')}
        </button>
        {skip}
      </div>
    </form>
  );
}

export default SubAgentQuestionForm;
