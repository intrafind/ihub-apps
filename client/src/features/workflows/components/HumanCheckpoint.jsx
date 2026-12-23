// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Button from '../../../shared/components/Button';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { useTechnicalDetailsToggle } from '../hooks/useTechnicalDetailsToggle';
import { markdownToHtml, isMarkdown } from '../../../utils/markdownUtils';
import { isQuestionCheckpoint } from '../../../shared/run/interactionToCheckpoint';

/**
 * Render any data value as a readable UI block.
 *
 * The aim is "looks like a report or form", NOT "looks like JSON". So we:
 *  - expand everything by default (users need to read it to decide)
 *  - render strings as prose (markdown-aware)
 *  - render booleans as Yes/No chips, numbers as plain text
 *  - render arrays of strings as bulleted lists
 *  - render arrays of objects as a stack of subtle cards
 *  - render objects as a label-above / value-below definition list with no
 *    nested borders unless there is genuine nesting
 *
 * No chevron toggles, no "{N fields}" stubs, no fenced JSON.
 */
function humanizeKey(key) {
  // "data_researchPlan" → "Research plan", "currentFocus" → "Current focus".
  // We strip the engine's "data_" path prefix produced when showData was
  // a dotted state path like "$.data.researchPlan".
  const stripped = String(key).replace(/^data_/i, '');
  const spaced = stripped
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return '';
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function PrimitiveValue({ value }) {
  const { t } = useTranslation();
  if (value === null || value === undefined || value === '') {
    return (
      <span className="text-gray-500 dark:text-gray-400 italic text-sm">
        {t('workflows.checkpoint.displayDataEmptyValue', '(empty)')}
      </span>
    );
  }
  if (typeof value === 'boolean') {
    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
          value
            ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
            : 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
        }`}
      >
        {value ? t('common.yes', 'Yes') : t('common.no', 'No')}
      </span>
    );
  }
  if (typeof value === 'number') {
    return (
      <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
        {value.toLocaleString()}
      </span>
    );
  }
  return null;
}

function StringValue({ value }) {
  if (isMarkdown(value)) {
    const safeHtml = DOMPurify.sanitize(markdownToHtml(value));
    return (
      <div
        className="prose prose-sm dark:prose-invert max-w-none prose-p:my-1 prose-headings:mt-2"
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
    );
  }
  return (
    <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap wrap-break-word">
      {value}
    </p>
  );
}

function DisplayValue({ value, depth = 0 }) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    value === ''
  ) {
    return <PrimitiveValue value={value} />;
  }

  if (typeof value === 'string') {
    return <StringValue value={value} />;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return <PrimitiveValue value="" />;
    const isPrimitiveList = value.every(
      v => v === null || ['string', 'number', 'boolean'].includes(typeof v)
    );
    if (isPrimitiveList) {
      return (
        <ul className="list-disc list-outside ml-5 space-y-1 text-sm text-gray-800 dark:text-gray-200">
          {value.map((item, idx) => (
            <li key={idx} className="wrap-break-word">
              {typeof item === 'string' ? item : <PrimitiveValue value={item} />}
            </li>
          ))}
        </ul>
      );
    }
    // Array of structured objects → stack of cards so each item is a
    // discrete unit (think: research topics, plan steps).
    return (
      <div className="space-y-3">
        {value.map((item, idx) => (
          <div
            key={idx}
            className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md p-3"
          >
            <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2">
              #{idx + 1}
            </div>
            <DisplayValue value={item} depth={depth + 1} />
          </div>
        ))}
      </div>
    );
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return <PrimitiveValue value="" />;
    return (
      <dl className="space-y-3">
        {entries.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">
              {humanizeKey(k)}
            </dt>
            <dd className="text-gray-800 dark:text-gray-200 wrap-break-word">
              <DisplayValue value={v} depth={depth + 1} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  return <span className="text-sm">{String(value)}</span>;
}

/**
 * Renders the `displayData` object as a key/value list. When the technical
 * details toggle is on, also shows the raw JSON for full inspection.
 */
function DisplayData({ displayData, showTechnical }) {
  const { t } = useTranslation();
  const [showRaw, setShowRaw] = useState(false);
  const entries = Object.entries(displayData);
  if (entries.length === 0) return null;

  return (
    <div className="mb-4">
      <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
        {t('workflows.checkpoint.relevantData', 'Relevant Data')}
      </h4>
      <div className="bg-white/90 dark:bg-gray-800/60 rounded-lg p-4 space-y-5 max-h-128 overflow-y-auto border border-yellow-200 dark:border-yellow-800/40">
        {entries.map(([key, value]) => (
          <section key={key}>
            <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-2">
              {humanizeKey(key)}
            </h5>
            <DisplayValue value={value} />
          </section>
        ))}
      </div>

      {showTechnical && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowRaw(prev => !prev)}
            className="text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 inline-flex items-center gap-1"
          >
            <Icon
              name={showRaw ? 'chevron-up' : 'chevron-down'}
              className="w-3 h-3"
              aria-hidden="true"
            />
            {showRaw
              ? t('workflows.checkpoint.hideRawJson', 'Hide raw data')
              : t('workflows.checkpoint.showRawJson', 'Show raw data')}
          </button>
          {showRaw && (
            <pre className="mt-2 text-xs bg-gray-100 dark:bg-gray-900 rounded-sm p-2 overflow-auto max-h-64 text-gray-800 dark:text-gray-200">
              {JSON.stringify(displayData, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** How long a one-click answer waits for Undo before it is sent, in milliseconds. */
export const ANSWER_HOLD_MS = 5000;

/** How long after a question appears its buttons ignore clicks, in milliseconds. */
export const NEW_QUESTION_GUARD_MS = 400;

/**
 * Whether a question is answered by one click on a choice: a single choice
 * with options, no own answer, no form. A choice marked `confirm` (or a legacy
 * `danger` option) is confirmed first even then.
 *
 * @param {Object} checkpoint
 * @returns {boolean}
 */
export function answersInOneClick(checkpoint) {
  if (!checkpoint || !isQuestionCheckpoint(checkpoint)) return false;
  if (checkpoint.inputSchema && checkpoint.inputSchema.properties) return false;
  const hasOptions = Array.isArray(checkpoint.options) && checkpoint.options.length > 0;
  const inputType = checkpoint.inputType || (hasOptions ? 'single_select' : 'text');
  return inputType === 'single_select' && hasOptions && !checkpoint.allowOther;
}

/**
 * The question of a run that waits for its person: "Your answer is needed".
 *
 * A single choice answers in one click: the answer waits
 * {@link ANSWER_HOLD_MS} with Undo, and is sent at once when the person leaves
 * the page or the card goes away. A choice the author marked `confirm` asks
 * first. For {@link NEW_QUESTION_GUARD_MS} after the card appears, clicks are
 * ignored, so a double click on the last question does not answer the next.
 * Mount it with `key={checkpoint.id}` so a new question starts fresh.
 *
 * @param {Object} props - Component props
 * @param {Object} props.checkpoint - Checkpoint data from workflow
 * @param {Function} props.onRespond - Callback when user responds
 * @param {Object} [props.displayData] - Data to display to the user
 * @param {boolean} [props.takeFocus=false] - Moves focus to the card's heading when it appears:
 *   on page load and after the person's own answer, never while they work elsewhere.
 */
function HumanCheckpoint({ checkpoint, onRespond, displayData, takeFocus = false }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const headingRef = useRef(null);
  const readyAtRef = useRef(0);
  const [held, setHeld] = useState(null);
  const heldRef = useRef(null);
  const [selectedOption, setSelectedOption] = useState(null);
  const [formData, setFormData] = useState({});
  // A question asked by the workflow / agent (`ask_user`, or a legacy `input`
  // node): the widget follows `inputType` — text, number, date, confirm,
  // single / multi select (with an optional "other" entry) — and the answer
  // may be skipped when the prompt allows it. Approvals / reviews keep the
  // option buttons below.
  const isQuestion =
    isQuestionCheckpoint(checkpoint) &&
    !(checkpoint.inputSchema && checkpoint.inputSchema.properties);
  const hasOptions = Array.isArray(checkpoint.options) && checkpoint.options.length > 0;
  const inputType = checkpoint.inputType || (hasOptions ? 'single_select' : 'text');
  const isMulti = inputType === 'multi_select';
  // A text to approve: the person changes it if they want, then approves or rejects.
  const isReview = isQuestion && inputType === 'review';
  const [draft, setDraft] = useState(checkpoint.draft ?? '');
  const [answer, setAnswer] = useState(isMulti ? [] : '');
  const [otherText, setOtherText] = useState('');
  const questionValue = () => {
    const other = otherText.trim();
    if (isMulti) {
      const values = Array.isArray(answer) ? [...answer] : [];
      if (checkpoint.allowOther && other) values.push(other);
      return values;
    }
    if (checkpoint.allowOther && other) return other;
    return typeof answer === 'string' ? answer.trim() : answer;
  };
  const questionAnswered = () => {
    const v = questionValue();
    return Array.isArray(v) ? v.length > 0 : v !== '' && v !== null && v !== undefined;
  };
  const canSubmit = isQuestion ? questionAnswered() : !!selectedOption;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [pendingConfirm, setPendingConfirm] = useState(null);
  const [showTechnical] = useTechnicalDetailsToggle();
  const oneClick = answersInOneClick(checkpoint);

  useEffect(() => {
    readyAtRef.current = Date.now() + NEW_QUESTION_GUARD_MS;
  }, []);
  // On the run page the decision comes a render after the card appeared, so the
  // focus follows `takeFocus` when it turns true, not only when the card mounts.
  useEffect(() => {
    if (takeFocus) headingRef.current?.focus();
  }, [takeFocus]);

  const submitResponse = async (optionValue, { skipped = false, data = formData } = {}) => {
    setSubmitting(true);
    setError(null);

    try {
      await onRespond({
        checkpointId: checkpoint.id,
        response: optionValue,
        data: Object.keys(data).length > 0 ? data : undefined,
        ...(skipped ? { skipped: true } : {})
      });
    } catch (err) {
      console.error('Failed to submit checkpoint response:', err);
      setError(err.message || t('workflows.checkpoint.submitError', 'Failed to submit response'));
    } finally {
      setSubmitting(false);
      setPendingConfirm(null);
    }
  };

  // The focus follows the swap of the choices and the held answer: to Undo while an
  // answer is held, and back to the choice the person had picked after Undo.
  const undoRef = useRef(null);
  const choiceRefs = useRef(new Map());
  const refocusChoiceRef = useRef(null);
  useEffect(() => {
    if (held) {
      undoRef.current?.focus();
    } else if (refocusChoiceRef.current !== null) {
      choiceRefs.current.get(refocusChoiceRef.current)?.focus();
      refocusChoiceRef.current = null;
    }
  }, [held]);

  // A held answer is sent when its time is up, when the person leaves the page,
  // and when the card goes away (the person went elsewhere in the app).
  useEffect(() => {
    heldRef.current = held;
    if (!held) return undefined;
    const timer = setTimeout(() => {
      heldRef.current = null;
      setHeld(null);
      void submitResponse(held.value);
    }, ANSWER_HOLD_MS);
    return () => clearTimeout(timer);
    // submitResponse is rebuilt every render; the held answer decides.
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [held]);
  const sendHeldNowRef = useRef(null);
  sendHeldNowRef.current = () => {
    const pending = heldRef.current;
    if (!pending) return;
    heldRef.current = null;
    void submitResponse(pending.value);
  };
  useEffect(() => {
    const flush = () => sendHeldNowRef.current?.();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  const chooseInOneClick = option => {
    if (submitting || held || Date.now() < readyAtRef.current) return;
    if (option.confirm || option.style === 'danger') {
      setPendingConfirm(option);
      return;
    }
    const label = option.label || option.value;
    setHeld({ value: option.value, label });
    announce(
      t('workflows.checkpoint.holding', 'Sending “{{answer}}” in 5 seconds. Undo to change it.', {
        answer: label
      })
    );
  };

  const undoHeld = () => {
    refocusChoiceRef.current = held?.value ?? null;
    heldRef.current = null;
    setHeld(null);
    announce(t('workflows.checkpoint.undone', 'Not sent. Choose again.'));
  };

  const handleSubmit = () => {
    if (isQuestion) {
      if (!questionAnswered()) return;
      void submitResponse(questionValue());
      return;
    }
    if (!selectedOption) return;
    const option = checkpoint.options?.find(o => o.value === selectedOption);
    if (option?.style === 'danger') {
      setPendingConfirm(option);
      return;
    }
    void submitResponse(selectedOption);
  };

  const getButtonClasses = (option, isSelected) => {
    const base =
      'flex-1 px-4 py-3 rounded-lg font-medium transition-all border-2 text-center focus:outline-hidden focus:ring-2 focus:ring-offset-2';

    if (isSelected) {
      switch (option.style) {
        case 'primary':
          return `${base} bg-indigo-600 text-white border-indigo-600 focus:ring-indigo-500`;
        case 'danger':
          return `${base} bg-red-600 text-white border-red-600 focus:ring-red-500`;
        default:
          return `${base} bg-gray-600 text-white border-gray-600 focus:ring-gray-500`;
      }
    }

    switch (option.style) {
      case 'primary':
        return `${base} bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-300 border-indigo-300 dark:border-indigo-700 hover:border-indigo-600 focus:ring-indigo-500`;
      case 'danger':
        return `${base} bg-white dark:bg-gray-800 text-red-600 dark:text-red-300 border-red-300 dark:border-red-700 hover:border-red-600 focus:ring-red-500`;
      default:
        return `${base} bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 border-gray-300 dark:border-gray-600 hover:border-gray-500 focus:ring-gray-400`;
    }
  };

  return (
    <section
      className="rounded-xl border border-line bg-primary-subtle p-5"
      aria-labelledby={`checkpoint-heading-${checkpoint.id}`}
      data-testid="checkpoint-card"
    >
      <div className="flex items-center gap-3 mb-4">
        <div
          className="w-10 h-10 bg-surface rounded-full flex items-center justify-center shrink-0 text-primary-fg"
          aria-hidden="true"
        >
          <Icon name="user" className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h3
            id={`checkpoint-heading-${checkpoint.id}`}
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold text-fg-strong focus:outline-hidden"
          >
            {t('workflows.checkpoint.needed', 'Your answer is needed')}
          </h3>
          {checkpoint.nodeName && (
            <p className="text-sm text-fg-secondary">{checkpoint.nodeName}</p>
          )}
          {Array.isArray(checkpoint.approverGroups) && checkpoint.approverGroups.length > 0 && (
            <p className="text-sm text-fg-secondary" data-testid="checkpoint-approvers">
              {t('workflows.checkpoint.approvers', 'Answered by members of: {{groups}}', {
                groups: checkpoint.approverGroups.join(', ')
              })}
            </p>
          )}
        </div>
      </div>

      <div className="bg-surface rounded-lg p-4 mb-4">
        <p className="text-fg whitespace-pre-line">{checkpoint.message}</p>
      </div>

      {displayData && Object.keys(displayData).length > 0 && (
        <DisplayData displayData={displayData} showTechnical={showTechnical} />
      )}

      {!isQuestion && checkpoint.options && checkpoint.options.length > 0 && (
        <div className="mb-4">
          <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            {t('workflows.checkpoint.selectOption', 'Select an option')}
          </h4>
          <div className="flex flex-wrap gap-3">
            {checkpoint.options.map(option => (
              <button
                key={option.value}
                type="button"
                onClick={() => setSelectedOption(option.value)}
                disabled={submitting}
                aria-pressed={selectedOption === option.value}
                className={getButtonClasses(option, selectedOption === option.value)}
              >
                {option.label}
                {option.description && (
                  <span className="block text-xs opacity-75 mt-1">{option.description}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {isReview && (
        <div className="mb-4" data-testid="checkpoint-review">
          <label
            htmlFor={`checkpoint-draft-${checkpoint.id}`}
            className="mb-2 block text-sm font-medium text-fg-secondary"
          >
            {t('workflows.checkpoint.draft', 'Text to approve')}
          </label>
          <textarea
            id={`checkpoint-draft-${checkpoint.id}`}
            rows={10}
            value={draft}
            onChange={event => setDraft(event.target.value)}
            disabled={submitting}
            aria-describedby={`checkpoint-draft-hint-${checkpoint.id}`}
            className="w-full rounded-lg border border-line-control bg-control px-3 py-2 text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
          />
          <p id={`checkpoint-draft-hint-${checkpoint.id}`} className="mt-1 text-xs text-fg-muted">
            {t(
              'workflows.checkpoint.draftHint',
              'You can change the text. The workflow goes on with what you approve.'
            )}
          </p>
          <div className="mt-3 flex flex-wrap justify-end gap-3">
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => submitResponse('reject')}
            >
              {t('workflows.checkpoint.reject', 'Reject')}
            </Button>
            <Button
              disabled={submitting || !draft.trim()}
              onClick={() => submitResponse('approve', { data: { text: draft } })}
            >
              {t('workflows.checkpoint.approve', 'Approve')}
            </Button>
          </div>
        </div>
      )}

      {isQuestion && !isReview && (
        <div className="mb-4">
          {!oneClick && (
            <label
              htmlFor={`checkpoint-answer-${checkpoint.id}`}
              className="block text-sm font-medium text-fg-secondary mb-2"
            >
              {t('workflows.checkpoint.yourAnswer', 'Your answer')}
            </label>
          )}
          {oneClick && held && (
            <div
              className="flex flex-wrap items-center gap-3 rounded-lg bg-surface px-4 py-3"
              data-testid="checkpoint-held"
            >
              <span className="text-sm text-fg">
                {t('workflows.checkpoint.sending', 'Sending “{{answer}}”…', {
                  answer: held.label
                })}
              </span>
              <Button ref={undoRef} variant="secondary" size="sm" onClick={undoHeld}>
                {t('workflows.checkpoint.undo', 'Undo')}
              </Button>
            </div>
          )}
          {oneClick && !held && (
            <div className="flex flex-wrap gap-3" role="group">
              {checkpoint.options.map(option => (
                <Button
                  key={option.value}
                  ref={element => {
                    if (element) choiceRefs.current.set(option.value, element);
                    else choiceRefs.current.delete(option.value);
                  }}
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => chooseInOneClick(option)}
                  data-testid="checkpoint-choice"
                >
                  {option.label || option.value}
                </Button>
              ))}
            </div>
          )}
          {!oneClick && (inputType === 'single_select' || isMulti || inputType === 'confirm') && (
            <div className="flex flex-wrap gap-3 mb-3" role="group">
              {(hasOptions
                ? checkpoint.options
                : [
                    { value: 'yes', label: t('common.yes', 'Yes') },
                    { value: 'no', label: t('common.no', 'No') }
                  ]
              ).map(option => {
                const selected = isMulti
                  ? Array.isArray(answer) && answer.includes(option.value)
                  : answer === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    disabled={submitting}
                    aria-pressed={selected}
                    onClick={() =>
                      setAnswer(prev =>
                        isMulti
                          ? prev.includes(option.value)
                            ? prev.filter(v => v !== option.value)
                            : [...prev, option.value]
                          : option.value
                      )
                    }
                    className={getButtonClasses(option, selected)}
                  >
                    {option.label || option.value}
                    {option.description && (
                      <span className="block text-xs opacity-75 mt-1">{option.description}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {(inputType === 'single_select' || isMulti) && checkpoint.allowOther && (
            <input
              id={`checkpoint-answer-${checkpoint.id}`}
              type="text"
              value={otherText}
              onChange={e => setOtherText(e.target.value)}
              disabled={submitting}
              placeholder={t('workflows.checkpoint.otherAnswer', 'Other (type your own answer)')}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
          )}
          {inputType === 'number' && (
            <input
              id={`checkpoint-answer-${checkpoint.id}`}
              type="number"
              value={answer}
              onChange={e => setAnswer(e.target.value)}
              disabled={submitting}
              placeholder={checkpoint.placeholder || ''}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
          )}
          {inputType === 'date' && (
            <input
              id={`checkpoint-answer-${checkpoint.id}`}
              type="date"
              value={answer}
              onChange={e => setAnswer(e.target.value)}
              disabled={submitting}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
          )}
          {!['single_select', 'multi_select', 'confirm', 'number', 'date'].includes(inputType) && (
            <textarea
              id={`checkpoint-answer-${checkpoint.id}`}
              rows={3}
              value={answer}
              onChange={e => setAnswer(e.target.value)}
              disabled={submitting}
              placeholder={
                checkpoint.placeholder ||
                t('workflows.checkpoint.answerPlaceholder', 'Type your answer')
              }
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
            />
          )}
          {checkpoint.validation?.message && (
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {checkpoint.validation.message}
            </p>
          )}
        </div>
      )}

      {checkpoint.inputSchema && checkpoint.inputSchema.properties && (
        <div className="mb-4">
          <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            {t('workflows.checkpoint.additionalInfo', 'Additional Information')}
          </h4>
          <div className="space-y-3">
            {Object.entries(checkpoint.inputSchema.properties).map(([key, prop]) => (
              <div key={key}>
                <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">
                  {prop.title || key}
                  {checkpoint.inputSchema.required?.includes(key) && (
                    <span className="text-red-500 ml-1" aria-hidden="true">
                      *
                    </span>
                  )}
                </label>
                {prop.type === 'string' && prop.enum ? (
                  <select
                    value={formData[key] || ''}
                    onChange={e => setFormData(prev => ({ ...prev, [key]: e.target.value }))}
                    disabled={submitting}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                  >
                    <option value="">Select...</option>
                    {prop.enum.map(val => (
                      <option key={val} value={val}>
                        {val}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={prop.type === 'number' ? 'number' : 'text'}
                    value={formData[key] || ''}
                    onChange={e => setFormData(prev => ({ ...prev, [key]: e.target.value }))}
                    disabled={submitting}
                    placeholder={prop.description}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:bg-gray-700 dark:border-gray-600 dark:text-white"
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="my-4 p-3 bg-danger-subtle rounded-lg text-danger-strong text-sm"
        >
          {error}
        </div>
      )}

      {!oneClick && !isReview && (
        <div className="flex justify-end">
          <Button onClick={handleSubmit} disabled={!canSubmit} loading={submitting}>
            {!submitting && <Icon name="check" className="w-4 h-4" aria-hidden="true" />}
            {submitting
              ? t('workflows.checkpoint.submitting', 'Submitting...')
              : t('workflows.checkpoint.submit', 'Submit Response')}
          </Button>
        </div>
      )}
      {oneClick && submitting && (
        <p className="mt-3 flex items-center gap-2 text-sm text-fg-secondary">
          <LoadingSpinner size="sm" />
          {t('workflows.checkpoint.submitting', 'Submitting...')}
        </p>
      )}

      {isQuestion && checkpoint.allowSkip && !held && (
        <div className="mt-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => submitResponse(null, { skipped: true })}
            disabled={submitting}
          >
            {t('workflows.checkpoint.skip', 'Skip this question')}
          </Button>
          <span className="ml-2 text-xs text-fg-muted">
            {t('workflows.checkpoint.skipHint', 'The run goes on without an answer.')}
          </span>
        </div>
      )}

      {checkpoint.expiresAt && (
        <p className="mt-3 text-sm text-fg-muted">
          <Icon name="clock" className="w-4 h-4 inline mr-1" aria-hidden="true" />
          {t('workflows.checkpoint.expiresAt', 'Expires')}:{' '}
          {new Date(checkpoint.expiresAt).toLocaleString()}
        </p>
      )}

      <ConfirmDialog
        isOpen={!!pendingConfirm}
        title={t('workflows.confirmDestructiveCheckpoint.title', 'Confirm action')}
        message={t(
          'workflows.confirmDestructiveCheckpoint.message',
          "This action can't be undone. Continue?"
        )}
        confirmLabel={pendingConfirm?.label}
        denyLabel={t('common.cancel', 'Cancel')}
        danger
        onConfirm={() => submitResponse(pendingConfirm.value)}
        onDeny={() => setPendingConfirm(null)}
      />
    </section>
  );
}

export default HumanCheckpoint;
