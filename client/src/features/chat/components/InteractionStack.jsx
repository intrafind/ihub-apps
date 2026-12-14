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
 * One question or approval of a sub-agent: who asks (the sub-agent's task,
 * the app, that it acts with the user's rights), what it asks, and the
 * controls to answer. Everything shown about the sub-agent comes from the
 * fields the server set. The answer goes to the card's own endpoint; the
 * parent's answer and the other sub-agents go on waiting for theirs.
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

  // A question is said, not focused: it never takes the focus from the composer.
  useEffect(() => {
    if (card.kind !== 'question' || announcedRef.current === card.interactionId) return;
    announcedRef.current = card.interactionId;
    announce(
      t('chat.subAgent.asks', 'A sub-agent asks: {{question}}', { question: card.prompt?.message })
    );
  }, [announce, card.interactionId, card.kind, card.prompt?.message, t]);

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
  const outcomeText = state.sent ? sentText : state.error;
  useEffect(() => {
    if (outcomeText) announce(outcomeText);
  }, [announce, outcomeText]);

  return (
    <section
      aria-labelledby={titleId}
      data-testid="subagent-interaction-card"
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
        <dt className="font-medium">{t('chat.subAgent.depthLabel', 'Level')}</dt>
        <dd>
          {t('chat.subAgent.depth', 'Sub-agent of this answer (level {{depth}})', {
            depth: subAgent.depth
          })}
        </dd>
      </dl>

      {card.kind === 'approval' && card.approval ? (
        <ApprovalCard
          approval={card.approval}
          allowChatGrant={false}
          writtenBy="subAgent"
          disabled={state.submitting || Boolean(state.sent)}
          onDecide={
            state.sent ? null : ({ decision }) => void send(approvalAnswer(decision), decision)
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
          {!state.sent && (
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
      {state.error && (
        <p className="mt-2 text-sm text-danger" data-testid="subagent-interaction-error">
          {state.error}
        </p>
      )}
    </section>
  );
}

/**
 * The questions and approvals of the sub-agents of an answer, all at once,
 * in the order they arrived ("1 of 3"). Each is answered on its own; there is
 * no "approve all".
 *
 * @param {Object} props
 * @param {Object[]} props.cards - `message.subAgentInteractions`
 * @returns {JSX.Element|null}
 */
function InteractionStack({ cards }) {
  const { t } = useTranslation();
  const list = Array.isArray(cards) ? cards.filter(card => card?.interactionId) : [];
  if (list.length === 0) return null;
  return (
    <section
      aria-label={t('chat.subAgent.stackLabel', 'Waiting for you: sub-agents')}
      data-testid={INTERACTION_STACK_TESTID}
      tabIndex={-1}
      className="mt-2 flex w-full max-w-2xl flex-col gap-2 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
    >
      {list.map((card, index) => (
        <SubAgentCard
          key={card.interactionId}
          card={card}
          position={index + 1}
          total={list.length}
        />
      ))}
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
  const list = Array.isArray(cards) ? cards : [];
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
