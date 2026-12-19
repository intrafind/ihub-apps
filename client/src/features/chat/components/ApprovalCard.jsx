// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Badge from '../../../shared/components/Badge';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { useAnnounceLabel, withAnnounceLabel } from '../announceLabel';
import { isShown, mayTakeFocus } from '../../../shared/utils/focusPolicy';
import { editableArgKind } from '../../../../../shared/toolApproval.js';
import ApprovalArguments, {
  ApprovalArgumentsJson,
  argsFromDraft,
  draftOf
} from './ApprovalArguments';

/** English fallbacks of the side effect and data flow badges. */
const SIDE_EFFECT_TEXT = {
  read: 'Reads',
  write: 'Writes',
  destructive: 'Deletes or overwrites',
  unknown: 'Effect unknown'
};
const DATA_FLOW_TEXT = { internal: 'Internal', external: 'External' };

/** Badge tone per side effect (the shared Badge's suggested mapping). */
const SIDE_EFFECT_TONE = {
  read: 'info',
  write: 'warning',
  destructive: 'danger',
  unknown: 'neutral'
};

/**
 * The arguments of a call as indented JSON text. Rendered as a text child, so
 * React escapes it: a model-written argument can never become markup.
 *
 * @param {unknown} args
 * @returns {string}
 */
export function formatApprovalArgs(args) {
  if (args === undefined || args === null) return '{}';
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

/**
 * ApprovalCard — a tool call that waits for the user's decision (#2945).
 *
 * Shows, in this order: the tool and its integration, what the call does
 * (read / write / destructive / unknown) and where its data goes (internal /
 * external), the exact arguments it will run with, and — labelled as written
 * by the assistant — any text the model wrote before the call. Nothing is
 * sent until the user chooses Approve, Approve and allow for this chat, or
 * Reject.
 *
 * The arguments are listed one per row with a readable name; the exact JSON
 * is one click away. Where the surface lets the person change them
 * (`editable`), **Edit** turns text, numbers, switches and lists of text into
 * fields, and Approve then runs the call with the edited values (the answer's
 * `args`; the server checks them against the shown ones).
 *
 * Keyboard: when the card appears it takes focus (it is a region named by its
 * title), so a keyboard or screen-reader user lands on the decision; Tab moves
 * through the decision buttons first, then Edit and the JSON toggle. It does
 * not when the person is typing
 * (`mayTakeFocus`, shared/utils/focusPolicy.js): the focus stays in the
 * composer, so an Enter meant for the message never approves, and the card's
 * arrival is said through the page's live region instead ("Approval needed:
 * <tool>"; also on a surface that cannot answer). The card is the one speaker
 * for a waiting approval: the run announcer leaves the call to it
 * (`deriveAnnouncements`), so a screen reader hears the event once. The region
 * is described by its intro, so the focus says what the card asks.
 *
 * @param {Object} props
 * @param {Object} props.approval - `message.toolApproval` (see runToMessage.buildToolApproval)
 * @param {(answer: {interactionId: string, decision: 'approve'|'reject', grant?: 'chat'}) => void} [props.onDecide]
 *   Called with the decision; without it the card is read-only (a surface that cannot answer).
 * @param {boolean} [props.disabled] - Buttons disabled (a turn is still running)
 * @param {boolean} [props.allowChatGrant=true] - Offer "Approve & allow for this chat"
 *   (not for an MCP App view's own call, which has no chat-wide grant). The server can
 *   withhold it too: an approval whose `grants` is an empty list (the event's
 *   `displayData.grants: []`, sent for a personal app someone else owns) has no such button.
 * @param {'assistant'|'subAgent'} [props.writtenBy='assistant'] - Who wrote the text shown
 *   beside the call: the label of that box says so.
 * @param {boolean} [props.editable=false] - Offer **Edit**: the person may change the
 *   arguments before approving (a chat turn; not a view's own call or a sub-agent).
 * @returns {JSX.Element}
 */
function ApprovalCard({
  approval,
  onDecide = null,
  disabled = false,
  allowChatGrant = true,
  writtenBy = 'assistant',
  editable = false
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const argsId = useId();
  const introId = useId();
  const regionRef = useRef(null);
  const announce = useAnnounce();
  const announceLabel = useAnnounceLabel();
  const decided = approval?.decision || null;
  const pending = !decided && approval?.status === 'pending';
  // Edit mode: name → draft of each argument the person may change; null when not editing.
  const [draft, setDraft] = useState(null);
  const edited = useMemo(
    () => (draft ? argsFromDraft(approval?.args || {}, draft) : null),
    [draft, approval?.args]
  );
  const hasEditable = useMemo(
    () => Object.values(approval?.args || {}).some(value => editableArgKind(value) !== null),
    [approval?.args]
  );

  // Focus only when the card first asks: a re-render must not steal focus back.
  // While the person types it does not take it at all, and says it is there.
  const focusedForRef = useRef(null);
  const interactionId = approval?.interactionId || null;
  const canAnswer = pending && Boolean(onDecide);
  const toolLabel = approval?.toolName || approval?.toolId || '';
  useEffect(() => {
    if (!pending || !regionRef.current || focusedForRef.current === interactionId) return;
    // A copy the page does not show (the chat list for the other screen width) stays quiet.
    if (!isShown(regionRef.current)) return;
    focusedForRef.current = interactionId;
    if (canAnswer && mayTakeFocus()) {
      regionRef.current.focus({ preventScroll: false });
    } else {
      announce(
        withAnnounceLabel(
          announceLabel,
          t('chat.toolApproval.waiting', 'Approval needed: {{tool}}', {
            tool: toolLabel
          })
        )
      );
    }
  }, [pending, canAnswer, interactionId, announce, announceLabel, t, toolLabel]);

  if (!approval) return null;

  const sideEffect = approval.sideEffect || 'unknown';
  const dataFlow = approval.dataFlow === 'external' ? 'external' : 'internal';
  const toolName = approval.toolName || approval.toolId;
  const integrationName = approval.integration?.name || null;
  // The server decides whether this chat can hold a grant; without the field it can.
  const chatGrantOffered =
    allowChatGrant && !(Array.isArray(approval.grants) && approval.grants.length === 0);
  const editInvalid = Boolean(edited?.invalid.length);
  const decide = (decision, grant) =>
    onDecide?.({
      interactionId: approval.interactionId,
      decision,
      ...(grant ? { grant } : {}),
      ...(decision === 'approve' && edited?.changed && !editInvalid ? { args: edited.args } : {})
    });
  const startEditing = () =>
    setDraft(
      Object.fromEntries(
        Object.entries(approval.args || {})
          .filter(([, value]) => editableArgKind(value) !== null)
          .map(([name, value]) => [name, draftOf(value)])
      )
    );
  const canEdit = editable && pending && Boolean(onDecide) && hasEditable;

  const decidedText = {
    approved: t('chat.toolApproval.decided.approved', 'You approved this call.'),
    approvedForChat: t(
      'chat.toolApproval.decided.approvedForChat',
      'You approved this call and allowed this tool for the rest of the chat.'
    ),
    rejected: t('chat.toolApproval.decided.rejected', 'You rejected this call. It was not run.')
  }[decided];

  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={introId}
      data-testid="tool-approval-card"
      className="mt-2 w-full max-w-2xl rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-gray-800 p-4 text-sm text-gray-900 dark:text-gray-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={titleId} className="flex items-center gap-2 font-semibold">
          <Icon name="shield-check" size="sm" className="text-amber-700 dark:text-amber-300" />
          <span>
            {integrationName
              ? t('chat.toolApproval.titleWithIntegration', '{{integration}} · {{tool}}', {
                  integration: integrationName,
                  tool: toolName
                })
              : toolName}
          </span>
        </h3>
        <div className="flex flex-wrap gap-1">
          <Badge tone={SIDE_EFFECT_TONE[sideEffect] || 'neutral'} shape="rounded">
            {t(
              `chat.toolApproval.sideEffect.${sideEffect}`,
              SIDE_EFFECT_TEXT[sideEffect] || sideEffect
            )}
          </Badge>
          <Badge tone={dataFlow === 'external' ? 'highlight' : 'neutral'} shape="rounded">
            {t(`chat.toolApproval.dataFlow.${dataFlow}`, DATA_FLOW_TEXT[dataFlow])}
          </Badge>
        </div>
      </div>

      <p id={introId} className="mt-2 text-gray-700 dark:text-gray-300">
        {pending
          ? draft
            ? t(
                'chat.toolApproval.introEditing',
                'Change the values below, then approve. The tool runs with your values. Nothing is sent until you choose.'
              )
            : t(
                'chat.toolApproval.intro',
                'The assistant wants to run this tool with the arguments below. Nothing is sent until you choose.'
              )
          : t('chat.toolApproval.introDecided', 'The assistant asked to run this tool.')}
      </p>

      <div className="mt-3">
        <h4
          id={argsId}
          className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-400"
        >
          {t('chat.toolApproval.arguments', 'Arguments')}
        </h4>
      </div>
      <ApprovalArguments
        args={approval.args}
        draft={pending ? draft : null}
        invalid={edited?.invalid || []}
        onChange={(name, value) => setDraft(prev => ({ ...(prev || {}), [name]: value }))}
        labelledBy={argsId}
      />
      {approval.argsEdited && (
        <p className="mt-1 text-xs text-fg-muted" data-testid="tool-approval-edited">
          {t('chat.toolApproval.ranWithEdits', 'You changed these arguments before approving.')}
        </p>
      )}

      {approval.justification && (
        <div className="mt-3" data-testid="tool-approval-justification">
          <p className="text-xs font-semibold text-gray-600 dark:text-gray-400">
            {writtenBy === 'subAgent'
              ? t('chat.subAgent.writtenBy', 'Written by the sub-agent (not a verified reason)')
              : t(
                  'chat.toolApproval.justification',
                  'Written by the assistant (not a verified reason)'
                )}
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words italic text-gray-700 dark:text-gray-300">
            {approval.justification}
          </p>
        </div>
      )}

      {decided ? (
        <p className="mt-3 font-medium" role="status" data-testid="tool-approval-decision">
          {decidedText}
        </p>
      ) : pending && onDecide ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={disabled || editInvalid}
            onClick={() => decide('approve')}
            className="inline-flex items-center rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring focus-visible:ring-offset-2 disabled:opacity-50 dark:focus-visible:ring-offset-gray-800"
          >
            {edited?.changed
              ? t('chat.toolApproval.approveEdited', 'Approve with my changes')
              : t('chat.toolApproval.approve', 'Approve')}
          </button>
          {chatGrantOffered && (
            <button
              type="button"
              disabled={disabled || editInvalid}
              onClick={() => decide('approve', 'chat')}
              className="inline-flex items-center rounded-md border border-blue-700 dark:border-blue-400 px-3 py-1.5 text-sm font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-gray-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring focus-visible:ring-offset-2 disabled:opacity-50 dark:focus-visible:ring-offset-gray-800"
            >
              {t('chat.toolApproval.approveForChat', 'Approve & allow for this chat')}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => decide('reject')}
            className="inline-flex items-center rounded-md border border-red-700 dark:border-red-400 px-3 py-1.5 text-sm font-medium text-red-800 dark:text-red-300 hover:bg-red-50 dark:hover:bg-gray-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 disabled:opacity-50 dark:focus-visible:ring-offset-gray-800"
          >
            {t('chat.toolApproval.reject', 'Reject')}
          </button>
          {canEdit && (
            <button
              type="button"
              disabled={disabled}
              data-testid="tool-approval-edit"
              aria-pressed={Boolean(draft)}
              onClick={() => (draft ? setDraft(null) : startEditing())}
              className="self-center px-1 text-sm font-medium text-link underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring disabled:opacity-50"
            >
              {draft
                ? t('chat.toolApproval.discardEdits', 'Discard changes')
                : t('chat.toolApproval.edit', 'Edit')}
            </button>
          )}
        </div>
      ) : (
        !pending && (
          <p className="mt-3 text-gray-700 dark:text-gray-300" role="status">
            {approval.status === 'expired'
              ? t('chat.toolApproval.expired', 'This approval expired. The call was not run.')
              : t('chat.toolApproval.closed', 'This approval is closed.')}
          </p>
        )
      )}
      <ApprovalArgumentsJson args={approval.args} />
    </section>
  );
}

export default ApprovalCard;
