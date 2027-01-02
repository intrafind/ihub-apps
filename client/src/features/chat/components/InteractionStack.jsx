// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { answerInteraction, fetchRunInteractions } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ApprovalCard from './ApprovalCard';
import SubAgentQuestionForm from './SubAgentQuestionForm';

/** The marker the chip finds the newest stack by. */
export const INTERACTION_STACK_TESTID = 'subagent-interaction-stack';

/**
 * Whether an answer error says the card was answered already (another tab,
 * a double click): the answer stands, the card is done.
 *
 * @param {Error & {status?: number, code?: string}} error
 * @returns {boolean}
 */
export function isAlreadyAnswered(error) {
  return error?.code === 'NOT_PENDING' || error?.status === 409;
}

/** The body sent for an approval decision. */
export function approvalAnswer(decision) {
  return decision === 'approve'
    ? { decision: 'approve' }
    : { decision: 'reject', reason: 'Rejected in the chat' };
}

/**
 * Whether the card is still waiting, as the server has it now.
 *
 * @param {string} runId
 * @param {string} interactionId
 * @returns {Promise<boolean>}
 */
async function stillPending(runId, interactionId) {
  try {
    const body = await fetchRunInteractions(runId);
    const items = Array.isArray(body?.items) ? body.items : [];
    return items.some(item => item.id === interactionId && item.status === 'pending');
  } catch {
    return false;
  }
}

/**
 * The whole minutes a card has left, rounded up; 0 once its time is over,
 * null when the server set no end.
 *
 * @param {string|null} expiresAt - ISO time the server set
 * @param {number} now - epoch milliseconds
 * @returns {number|null}
 */
export function minutesLeft(expiresAt, now) {
  const end = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - now) / 60000));
}

/** When this page first showed a card, by interaction id: the start of its own countdown. */
const firstShown = new Map();

/**
 * The end of a card's time on this device's clock. The server's two times give
 * how long the wait is; the countdown runs from the moment this page first
 * showed the card, so a device clock that is wrong never ends a card early.
 * After a reload the countdown starts again and shows too much; the server
 * decides when the time is over.
 *
 * @param {Object} card - `{ interactionId, createdAt, expiresAt }`
 * @param {number} now - epoch milliseconds
 * @returns {string|null} ISO time, or null without a deadline
 */
export function localDeadline(card, now) {
  const end = card?.expiresAt ? Date.parse(card.expiresAt) : NaN;
  const start = card?.createdAt ? Date.parse(card.createdAt) : NaN;
  if (!Number.isFinite(end)) return null;
  if (!Number.isFinite(start) || end <= start) return card.expiresAt;
  if (!firstShown.has(card.interactionId)) {
    if (firstShown.size >= 200) firstShown.delete(firstShown.keys().next().value);
    firstShown.set(card.interactionId, now);
  }
  return new Date(firstShown.get(card.interactionId) + (end - start)).toISOString();
}

/** The minutes a waiting card has left, counted down while it is shown. */
function useMinutesLeft(card, active) {
  const [now, setNow] = useState(() => Date.now());
  const [deadline] = useState(() => localDeadline(card, Date.now()));
  useEffect(() => {
    if (!active || !deadline) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [active, deadline]);
  return active ? minutesLeft(deadline, now) : null;
}

/**
 * One question or approval of a sub-agent: who asks (the sub-agent's task,
 * the app, that it acts with the user's rights), what it asks, and the
 * controls to answer. Everything shown about the sub-agent comes from the
 * fields the server set. The answer goes to the card's own endpoint; the
 * parent's answer and the other sub-agents go on waiting for theirs. A
 * waiting card says how long the sub-agent waits; one whose time ran out
 * stays, without controls, and says that the sub-agent went on without an
 * answer.
 *
 * @param {Object} props
 * @param {Object} props.card - from `runToMessage.buildSubAgentInteraction`
 * @param {number} props.position - 1-based place in the stack
 * @param {number} props.total - cards in the stack
 * @returns {JSX.Element}
 */
export function SubAgentCard({ card, position, total }) {
  const { t } = useTranslation();
  const titleId = useId();
  const announce = useAnnounce();
  const [state, setState] = useState({ submitting: false, sent: null, error: null });
  const announcedRef = useRef(null);
  const { subAgent } = card;
  const expired = card.status === 'expired';
  const left = useMinutesLeft(card, !expired && !state.sent);
  // The server's word decides; the clock only stops the controls a moment earlier.
  const timeOver = expired || (left === 0 && !state.sent);

  // A question is said, not focused: it never takes the focus from the composer.
  useEffect(() => {
    if (expired) return;
    if (card.kind !== 'question' || announcedRef.current === card.interactionId) return;
    announcedRef.current = card.interactionId;
    announce(
      t('chat.subAgent.asks', 'A sub-agent asks: {{question}}', { question: card.prompt?.message })
    );
  }, [announce, card.interactionId, card.kind, card.prompt?.message, expired, t]);

  const send = async (body, sent) => {
    setState({ submitting: true, sent: null, error: null });
    try {
      await answerInteraction(card.runId, card.interactionId, body, { channel: 'chat' });
      setState({ submitting: false, sent, error: null });
    } catch (error) {
      // Answered already, in another tab or by a double click: that answer stands.
      if (isAlreadyAnswered(error) && !(await stillPending(card.runId, card.interactionId))) {
        setState({ submitting: false, sent: 'answered', error: null });
        return;
      }
      setState({
        submitting: false,
        sent: null,
        error: error?.message || t('chat.subAgent.failed', 'The answer could not be sent.')
      });
    }
  };

  const sentText = {
    approve: t('chat.subAgent.sent.approved', 'You approved the call. The sub-agent goes on.'),
    reject: t(
      'chat.subAgent.sent.rejected',
      'You rejected the call. The sub-agent goes on without it.'
    ),
    answer: t('chat.subAgent.sent.answered', 'Answer sent. The sub-agent goes on.'),
    answered: t('chat.subAgent.sent.already', 'This was answered already.')
  }[state.sent];

  // What happened to the answer is said through the page's live region.
  const expiredText =
    card.kind === 'approval'
      ? t(
          'chat.subAgent.expiredApproval',
          'Not answered in time. The sub-agent went on without this call.'
        )
      : t(
          'chat.subAgent.expiredQuestion',
          'Not answered in time. The sub-agent went on without your answer.'
        );
  const outcomeText = state.sent ? sentText : timeOver ? expiredText : state.error;
  useEffect(() => {
    if (outcomeText) announce(outcomeText);
  }, [announce, outcomeText]);

  return (
    <section
      aria-labelledby={titleId}
      data-testid="subagent-interaction-card"
      data-state={timeOver ? 'expired' : 'waiting'}
      className="rounded-lg border border-line bg-surface p-3 text-sm text-fg"
    >
      <h3 id={titleId} className="flex flex-wrap items-center gap-2 font-semibold">
        <Icon name="user-group" size="sm" className="text-fg-secondary" />
        {total > 1 && (
          <span className="text-fg-muted">
            {t('chat.subAgent.position', '{{position}} of {{total}}', { position, total })}
          </span>
        )}
        <span>
          {card.kind === 'approval'
            ? t('chat.subAgent.approvalTitle', 'A sub-agent asks for approval')
            : t('chat.subAgent.questionTitle', 'A sub-agent asks a question')}
        </span>
      </h3>
      <dl
        className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-fg-secondary"
        data-testid="subagent-identity"
      >
        <dt className="font-medium">{t('chat.subAgent.task', 'Task')}</dt>
        <dd className="min-w-0 break-words">{subAgent.title}</dd>
        {subAgent.appName && (
          <>
            <dt className="font-medium">{t('chat.subAgent.app', 'App')}</dt>
            <dd className="min-w-0 break-words">{subAgent.appName}</dd>
          </>
        )}
        <dt className="font-medium">{t('chat.subAgent.actsAsLabel', 'Acts as')}</dt>
        <dd>{t('chat.subAgent.actsAsUser', 'You, with your rights')}</dd>
        {subAgent.readsOnly && (
          <>
            <dt className="font-medium">{t('chat.subAgent.mayLabel', 'May')}</dt>
            <dd data-testid="subagent-reads-only">
              {t('chat.subAgent.readsOnly', 'Read only. It changes nothing.')}
            </dd>
          </>
        )}
        {subAgent.mayChange && (
          <>
            <dt className="font-medium">{t('chat.subAgent.mayLabel', 'May')}</dt>
            <dd data-testid="subagent-may-change">
              {t(
                'chat.subAgent.mayChange',
                'Use the tools of this chat, also the ones that change something.'
              )}
            </dd>
          </>
        )}
        {subAgent.readOutside && (
          <>
            <dt className="font-medium">{t('chat.subAgent.hasReadLabel', 'Has read')}</dt>
            <dd data-testid="subagent-read-outside">
              {t(
                'chat.subAgent.readOutside',
                'Content from outside, such as web pages. Check what it asks for.'
              )}
            </dd>
          </>
        )}
      </dl>

      {!timeOver && left !== null && (
        <p className="mt-2 text-xs text-fg-secondary" data-testid="subagent-time-left">
          {t(
            'chat.subAgent.timeLeft',
            'The sub-agent waits {{count}} more minutes, then goes on without you.',
            { count: left }
          )}
        </p>
      )}

      {card.kind === 'approval' && card.approval ? (
        <ApprovalCard
          approval={card.approval}
          allowChatGrant={false}
          writtenBy="subAgent"
          disabled={state.submitting || Boolean(state.sent) || timeOver}
          onDecide={
            state.sent || timeOver
              ? null
              : ({ decision }) => void send(approvalAnswer(decision), decision)
          }
        />
      ) : (
        <>
          <div className="mt-3" data-testid="subagent-question">
            <p className="text-xs font-semibold text-fg-muted">
              {t('chat.subAgent.writtenByQuestion', 'Written by the sub-agent')}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-fg">{card.prompt?.message}</p>
          </div>
          {!state.sent && !timeOver && (
            <SubAgentQuestionForm
              prompt={card.prompt}
              submitting={state.submitting}
              onAnswer={body => void send(body, 'answer')}
            />
          )}
        </>
      )}

      {state.sent && (
        <p className="mt-3 font-medium" data-testid="subagent-interaction-sent">
          {sentText}
        </p>
      )}
      {timeOver && !state.sent && (
        <p className="mt-3 font-medium" data-testid="subagent-interaction-expired">
          {expiredText}
        </p>
      )}
      {state.error && !timeOver && (
        <p className="mt-2 text-sm text-danger" data-testid="subagent-interaction-error">
          {state.error}
        </p>
      )}
    </section>
  );
}

/**
 * The questions and approvals of the sub-agents of an answer, one at a time
 * in the order they arrived ("1 of 3"), with Previous and Next. The cards
 * that are not shown stay mounted, so a half-typed answer is kept. Each is
 * answered on its own; there is no "approve all".
 *
 * @param {Object} props
 * @param {Object[]} props.cards - `message.subAgentInteractions`
 * @returns {JSX.Element|null}
 */
function InteractionStack({ cards }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const list = Array.isArray(cards) ? cards.filter(card => card?.interactionId) : [];
  const [currentId, setCurrentId] = useState(null);
  if (list.length === 0) return null;
  // The card last looked at while it is there; otherwise the first that still waits.
  const found = list.findIndex(card => card.interactionId === currentId);
  const firstWaiting = list.findIndex(card => card.status !== 'expired');
  const index = found >= 0 ? found : Math.max(0, firstWaiting);
  const positionText = at =>
    t('chat.subAgent.position', '{{position}} of {{total}}', {
      position: at + 1,
      total: list.length
    });
  const go = step => {
    const next = list[index + step];
    if (!next) return;
    setCurrentId(next.interactionId);
    // Said through the page's one live region, when the person moves.
    announce(positionText(index + step));
  };
  const pagerButton =
    'rounded px-2 py-1 font-medium text-fg hover:bg-surface-muted focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring disabled:opacity-40';
  return (
    <section
      aria-label={
        list.some(card => card.status !== 'expired')
          ? t('chat.subAgent.stackLabel', 'Waiting for you: sub-agents')
          : t('chat.subAgent.stackLabelDone', 'Questions of the sub-agents')
      }
      data-testid={INTERACTION_STACK_TESTID}
      tabIndex={-1}
      className="mt-2 flex w-full max-w-2xl flex-col gap-2 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
    >
      {list.map((card, at) => (
        <div key={card.interactionId} hidden={at !== index}>
          <SubAgentCard card={card} position={at + 1} total={list.length} />
        </div>
      ))}
      {list.length > 1 && (
        <nav
          aria-label={t('chat.subAgent.pagerLabel', 'Requests of the sub-agents')}
          data-testid="subagent-interaction-pager"
          className="flex items-center justify-between gap-2 text-xs text-fg-secondary"
        >
          <button
            type="button"
            className={pagerButton}
            disabled={index === 0}
            onClick={() => go(-1)}
          >
            {t('chat.subAgent.previous', 'Previous')}
          </button>
          <span>{positionText(index)}</span>
          <button
            type="button"
            className={pagerButton}
            disabled={index === list.length - 1}
            onClick={() => go(1)}
          >
            {t('chat.subAgent.next', 'Next')}
          </button>
        </nav>
      )}
    </section>
  );
}

/**
 * The chip beside the composer while sub-agents wait for the person: how many
 * wait, and Show, which brings the cards into view.
 *
 * @param {Object} props
 * @param {Object[]} props.cards - the newest answer's `subAgentInteractions`
 * @returns {JSX.Element|null}
 */
export function SubAgentWaitingChip({ cards }) {
  const { t } = useTranslation();
  // Only what still waits is counted; a card whose time ran out stays in the answer.
  const list = (Array.isArray(cards) ? cards : []).filter(card => card?.status !== 'expired');
  if (list.length === 0) return null;
  const approvals = list.filter(card => card.kind === 'approval').length;
  let text;
  if (approvals === list.length) {
    text = t('chat.subAgent.waitingApprovals', '{{count}} approvals waiting', {
      count: list.length
    });
  } else if (approvals === 0) {
    text = t('chat.subAgent.waitingQuestions', '{{count}} questions waiting', {
      count: list.length
    });
  } else {
    text = t('chat.subAgent.waitingMixed', '{{count}} requests waiting', { count: list.length });
  }
  const show = () => {
    // The chat renders a phone and a desktop message list at once and hides
    // one of them: take the last stack that is laid out.
    const stacks = document.querySelectorAll(`[data-testid="${INTERACTION_STACK_TESTID}"]`);
    const stack = [...stacks].filter(element => element.getClientRects().length > 0).at(-1);
    if (!stack) return;
    stack.scrollIntoView?.({ block: 'nearest' });
    stack.focus?.();
  };
  return (
    <div
      className="mx-2 mt-2 flex items-center gap-2 rounded-md bg-surface-muted px-2 py-1 text-xs text-fg"
      data-testid="subagent-waiting-chip"
    >
      <Icon name="user-group" size="xs" className="text-fg-secondary" />
      <span className="min-w-0 flex-1">{text}</span>
      <button
        type="button"
        onClick={show}
        className="rounded px-2 py-0.5 font-medium text-fg hover:bg-surface focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
      >
        {t('chat.subAgent.show', 'Show')}
      </button>
    </div>
  );
}

export default InteractionStack;
