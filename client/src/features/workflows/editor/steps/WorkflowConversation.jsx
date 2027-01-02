// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { stepTitle } from '../../steps/stepLabels';
import { SMALL_BUTTON_CLASS } from './stepFields';

/** How many messages the conversation keeps: the server reads at most 20. */
const KEPT_MESSAGES = 20;

/** Why something the person asked for is not in the workflow, by the server's reason. */
const LEFT_OUT_REASONS = Object.freeze({
  kind: 'there is no such step',
  place: 'such a step cannot be there',
  search: 'no document search is set up',
  limit: 'too many steps at once',
  noWords: 'it was not clear what it should do',
  webSearch: 'web search is not available to you',
  action: 'this action is not available to you',
  skill: 'this skill is not available to you',
  input: 'the action has no such input',
  inputType: 'the input cannot be of this type',
  byHand: 'it was set by hand in more detail'
});

/**
 * Building a personal workflow in a conversation: the person says what the
 * workflow should do, the assistant builds or changes the steps beside it
 * and answers in a line, or asks a question back. The person may change the
 * steps by hand between messages; the next message starts from their
 * changes. Nothing is saved until the page's "Create workflow" or "Save".
 *
 * @param {Object} props
 * @param {(messages: Array<{role: string, text: string}>) =>
 *   Promise<{reply: string, added: number, changed: number, removed: number,
 *   leftOut: Array<{name: string, reason: string}>, unfinished: Object[]}>} props.onSend -
 *   Drafts from the conversation and applies the answer to the step list.
 * @param {(error: Error) => string} props.errorMessage - The message of a failed draft.
 * @param {() => void} [props.onClose] - Hides the conversation: "Start with an empty list" for a
 *   new workflow before its first message, else "Close the conversation". Its messages are gone.
 * @param {boolean} [props.editing=false] - The workflow exists: the texts ask what should change.
 * @param {(busy: boolean) => void} [props.onBusyChange] - Told when a message is sent and
 *   when its answer is in, so that the page can hold Create meanwhile.
 * @param {boolean} [props.disabled=false] - No message can be sent, for example while saving.
 * @param {() => void} [props.onUndo] - "Undo last change": puts the steps back as they were
 *   before the last answer; without it there is nothing to undo. The conversation announces it.
 * @param {{key: number, text: string}|null} [props.request] - A text to send for the person, such
 *   as a failed test.
 * @param {() => void} [props.onRequestTaken] - Told that the conversation took the request.
 */
function WorkflowConversation({
  onSend,
  errorMessage,
  onClose = null,
  editing = false,
  onUndo = null,
  onBusyChange = null,
  disabled = false,
  request = null,
  onRequestTaken = null
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const logRef = useRef(null);
  // An answer that comes after the conversation is gone (Discard, leaving) says nothing.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // A key for each message of the log.
  const nextKeyRef = useRef(0);
  const keyed = message => {
    nextKeyRef.current += 1;
    return { ...message, key: nextKeyRef.current };
  };

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messages, busy]);

  /** What changed in the list, in one sentence, or ''. */
  const summaryOf = ({ added = 0, changed = 0, removed = 0 }) =>
    [
      added
        ? t('workflows.conversation.added', {
            count: added,
            defaultValue: added === 1 ? '1 step added.' : '{{count}} steps added.'
          })
        : '',
      changed
        ? t('workflows.conversation.changed', {
            count: changed,
            defaultValue: changed === 1 ? '1 step changed.' : '{{count}} steps changed.'
          })
        : '',
      removed
        ? t('workflows.conversation.removed', {
            count: removed,
            defaultValue: removed === 1 ? '1 step removed.' : '{{count}} steps removed.'
          })
        : ''
    ]
      .filter(Boolean)
      .join(' ');

  /** What the person has to know besides the answer: what is not in the workflow, and not finished. */
  const notesOf = ({ leftOut = [], unfinished = [] }) =>
    [
      leftOut.length
        ? t('workflows.conversation.leftOut', 'Left out: {{things}}.', {
            things: leftOut
              .map(({ name, reason }) =>
                t('workflows.conversation.leftOutThing', '“{{name}}” ({{reason}})', {
                  name,
                  reason: t(
                    `workflows.conversation.leftOutReasons.${reason}`,
                    LEFT_OUT_REASONS[reason] || reason
                  )
                })
              )
              .join(', ')
          })
        : '',
      unfinished.length
        ? t('workflows.conversation.unfinished', 'Still to fill in by you: {{steps}}.', {
            steps: unfinished
              .map(step =>
                t('workflows.test.stepName', '“{{name}}”', {
                  name: stepTitle(t, step, i18n.language)
                })
              )
              .join(', ')
          })
        : ''
    ].filter(Boolean);

  const submit = async said => {
    if (!said || busy || disabled) return;
    const mine = keyed({ role: 'user', text: said });
    const asked = [...messages, mine].slice(-KEPT_MESSAGES);
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    setMessages(asked);
    try {
      const answer = await onSend(asked.map(({ role, text: words }) => ({ role, text: words })));
      if (!mountedRef.current) return;
      const summary = summaryOf(answer);
      const reply = answer.reply || summary || t('workflows.conversation.noChange', 'No change.');
      const notes = notesOf(answer);
      setMessages([...asked, keyed({ role: 'assistant', text: reply, summary, notes })]);
      announce([reply, summary, ...notes].filter(Boolean).join(' '));
    } catch (error_) {
      if (!mountedRef.current) return;
      // The message was not answered: back into the box, to send again, unless
      // the person has started to write the next one.
      const message = errorMessage(error_);
      setMessages(current => current.filter(entry => entry !== mine));
      setText(current => current || said);
      setError(message);
      announce(message);
    } finally {
      // A conversation that is gone (Discard starts a new one) no longer speaks for the page:
      // the page cleared its busy state then, and a newer request may be pending now.
      if (mountedRef.current) {
        onBusyChange?.(false);
        setBusy(false);
      }
    }
  };

  const send = event => {
    event.preventDefault();
    const said = text.trim();
    if (!said || busy || disabled) return;
    setText('');
    void submit(said);
  };

  // A text another part of the page wants sent: once, and only when a message can be sent, so
  // it waits for an answer on its way and for a save.
  const takenRef = useRef(null);
  const takeRequest = useEffectEvent(() => {
    takenRef.current = request.key;
    onRequestTaken?.();
    void submit(request.text);
  });
  useEffect(() => {
    if (request && !busy && !disabled && takenRef.current !== request.key) takeRequest();
  }, [request, busy, disabled]);

  const undo = () => {
    onUndo();
    announce(t('workflows.conversation.undone', 'The last change is undone.'));
  };

  // Before the first message of a new workflow, closing means building it by hand.
  const skips = !editing && messages.length === 0;
  const close = () => {
    onClose();
    announce(
      skips
        ? t(
            'workflows.conversation.skipped',
            'The conversation is closed. Add the steps with Add step.'
          )
        : t('workflows.conversation.closed', 'The conversation is closed.')
    );
  };

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="flex flex-col rounded-lg border border-line bg-surface p-4"
      data-testid="workflow-conversation"
    >
      <h2 id={`${id}-heading`} className="text-base font-semibold text-fg">
        {editing
          ? t('workflows.conversation.headingChange', 'Change it in a conversation')
          : t('workflows.conversation.heading', 'Build it in a conversation')}
      </h2>
      <p className="text-sm text-fg-muted">
        {editing
          ? t(
              'workflows.conversation.introChange',
              'Say what should be different. The assistant adds, changes or removes steps, and you can change them by hand at any time.'
            )
          : t(
              'workflows.conversation.intro',
              'Say what the workflow should do. The assistant builds the steps, and you can change them by hand at any time.'
            )}
      </p>
      {messages.length > 0 && (
        <ol
          ref={logRef}
          aria-label={t('workflows.conversation.log', 'Conversation')}
          className="mt-3 max-h-96 space-y-2 overflow-y-auto"
          data-testid="workflow-conversation-log"
        >
          {messages.map(message => (
            <li
              key={message.key}
              className={`rounded-control px-3 py-2 text-sm ${
                message.role === 'user'
                  ? 'ml-6 bg-subtle text-fg'
                  : 'mr-6 bg-primary-subtle text-fg'
              }`}
              data-role={message.role}
            >
              <span className="sr-only">
                {message.role === 'user'
                  ? t('workflows.conversation.you', 'You:')
                  : t('workflows.conversation.assistant', 'Assistant:')}{' '}
              </span>
              <span className="whitespace-pre-wrap">{message.text}</span>
              {message.summary && message.summary !== message.text && (
                <span className="mt-1 block text-xs text-fg-muted">{message.summary}</span>
              )}
              {message.notes?.map(note => (
                <span
                  key={note}
                  className="mt-1 block text-xs font-medium text-warning wrap-anywhere"
                  data-testid="workflow-conversation-note"
                >
                  {note}
                </span>
              ))}
            </li>
          ))}
          {busy && (
            <li className="mr-6 rounded-control bg-primary-subtle px-3 py-2 text-sm text-fg-muted">
              {t('workflows.conversation.working', 'Building the steps…')}
            </li>
          )}
        </ol>
      )}
      <form onSubmit={send} className="mt-3">
        <label htmlFor={`${id}-text`} className="block text-sm font-medium text-fg">
          {editing || messages.length
            ? t('workflows.conversation.followUp', 'What should change?')
            : t('workflows.conversation.question', 'What should the workflow do?')}
        </label>
        <p id={`${id}-hint`} className="text-xs text-fg-muted">
          {editing
            ? t(
                'workflows.conversation.hintChange',
                'For example: "Also list the contract end dates" or "Remove the summary". Enter sends, Shift+Enter starts a new line.'
              )
            : t(
                'workflows.conversation.hint',
                'For example: "Find all documents about our supplier contracts, summarise each one and write me a report of the risks." Enter sends, Shift+Enter starts a new line.'
              )}
        </p>
        <textarea
          id={`${id}-text`}
          rows={3}
          value={text}
          maxLength={2000}
          aria-describedby={`${id}-hint`}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              send(event);
            }
          }}
          className="mt-2 w-full rounded-control border border-line bg-surface px-2 py-1.5 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        />
        {error && (
          <p className="mt-1 text-sm text-danger" data-testid="workflow-conversation-error">
            {error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className={SMALL_BUTTON_CLASS}
            disabled={busy || disabled || !text.trim()}
            aria-busy={busy || undefined}
          >
            {busy
              ? t('workflows.conversation.sending', 'Building…')
              : t('workflows.conversation.send', 'Send')}
          </button>
          {onUndo && !busy && (
            <button
              type="button"
              className={SMALL_BUTTON_CLASS}
              onClick={undo}
              data-testid="workflow-conversation-undo"
            >
              {t('workflows.conversation.undo', 'Undo last change')}
            </button>
          )}
          {onClose && !busy && (
            <button
              type="button"
              onClick={close}
              data-testid="workflow-conversation-close"
              className="text-sm text-link hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
            >
              {skips
                ? t('workflows.conversation.skip', 'Start with an empty list')
                : t('workflows.conversation.close', 'Close the conversation')}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

/** Opens the conversation of a workflow again, or for the first time in the admin editor. */
export function OpenConversationButton({ onClick, className = '' }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${SMALL_BUTTON_CLASS} ${className}`}
      data-testid="open-workflow-conversation"
    >
      {t('workflows.conversation.open', 'Build or change it in a conversation')}
    </button>
  );
}

export default WorkflowConversation;
