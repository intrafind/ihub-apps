// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { usePopoverPanel } from '../hooks/usePopoverPanel';
import { tokenPair, usageOfMessages } from './chatTokens';
import { CONTEXT_PART_KEYS } from './contextParts';
import useChatTokenUsage from './useChatTokenUsage';

// Four categories told apart by hue, the same in light and dark: no semantic token names them.
const PART_COLORS = {
  instructions: 'bg-violet-500', // palette-ok: chart category colour
  tools: 'bg-sky-500', // palette-ok: chart category colour
  conversation: 'bg-emerald-500', // palette-ok: chart category colour
  toolResults: 'bg-amber-500' // palette-ok: chart category colour
};

const RING_RADIUS = 7;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** How full the window is, as a ring; without a known window only its track. */
function UsageRing({ ratio }) {
  const filled = Math.min(1, Math.max(0, ratio || 0)) * RING_LENGTH;
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4 -rotate-90" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r={RING_RADIUS} strokeWidth="2.5" className="stroke-line-control" />
      {filled > 0 && (
        <circle
          cx="10"
          cy="10"
          r={RING_RADIUS}
          strokeWidth="2.5"
          stroke="currentColor"
          strokeDasharray={`${filled} ${RING_LENGTH}`}
        />
      )}
    </svg>
  );
}

/**
 * How much of the room for the conversation is taken: 1 once nothing is left
 * ("Still free" is 0). The part kept free for the answer is not counted as used.
 */
function filledRatio({ inputTokens, remaining }) {
  const used = Math.max(0, inputTokens || 0);
  const room = used + Math.max(0, remaining || 0);
  return room > 0 ? used / room : 0;
}

/** What fills the window (#4486). */
function ContextSection({ usage, breakdown, n, t }) {
  const total = Math.max(1, usage.contextWindow);
  const share = value => `${Math.min(100, Math.max(0, (value / total) * 100))}%`;
  const labels = {
    instructions: t('chat.contextPanel.instructions', 'Instructions'),
    tools: t('chat.contextPanel.tools', 'Tools'),
    conversation: t('chat.contextPanel.conversation', 'Conversation'),
    toolResults: t('chat.contextPanel.toolResults', 'Tool results')
  };
  const helps = {
    instructions: t('chat.contextPanel.instructionsHelp', 'The app’s instructions and skills'),
    tools: t('chat.contextPanel.toolsHelp', 'What the assistant’s tools are and how to call them'),
    conversation: t(
      'chat.contextPanel.conversationHelp',
      'Your messages, the answers and attached files'
    ),
    toolResults: t(
      'chat.contextPanel.toolResultsHelp',
      'What searches and tools returned in this answer'
    )
  };
  const parts = CONTEXT_PART_KEYS.filter(
    key => breakdown.detailed || key === 'instructions' || key === 'conversation'
  );

  return (
    <section>
      <h3 className="m-0 text-sm font-semibold text-fg-strong">
        {t('chat.contextPanel.title', 'What fills the context')}
      </h3>
      <p className="mb-2 tabular-nums text-fg-muted" data-testid="context-usage-figure">
        {t('chat.contextUsage', {
          used: n(usage.inputTokens),
          total: n(usage.contextWindow),
          defaultValue: '~{{used}} / {{total}} context tokens'
        })}
      </p>
      <div
        className="mb-3 flex h-2 w-full overflow-hidden rounded-full bg-track"
        aria-hidden="true"
      >
        {parts.map(key => (
          <span
            key={key}
            className={PART_COLORS[key]}
            style={{ width: share(breakdown.parts[key]) }}
          />
        ))}
        <span className="bg-subtle-strong" style={{ width: share(usage.maxOutputTokens) }} />
      </div>
      <ul className="space-y-1.5">
        {parts.map(key => (
          <li key={key} className="flex items-start gap-2">
            <span
              className={`mt-1 h-2 w-2 shrink-0 rounded-full ${PART_COLORS[key]}`}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{labels[key]}</span>
              <span className="block text-fg-muted">{helps[key]}</span>
            </span>
            <span className="shrink-0 tabular-nums">~{n(breakdown.parts[key])}</span>
          </li>
        ))}
        <li className="flex items-start gap-2">
          <span
            className="mt-1 h-2 w-2 shrink-0 rounded-full bg-subtle-strong"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 font-medium">
            {t('chat.contextPanel.reserved', 'Kept free for the answer')}
          </span>
          <span className="shrink-0 tabular-nums">{n(usage.maxOutputTokens)}</span>
        </li>
        <li className="flex items-start gap-2 border-t border-line-subtle pt-1.5">
          <span className="h-2 w-2 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 font-medium">
            {t('chat.contextPanel.free', 'Still free')}
          </span>
          <span className="shrink-0 tabular-nums">{n(usage.remaining)}</span>
        </li>
      </ul>
      <p className="mt-2 text-fg-muted">
        {breakdown.detailed
          ? t(
              'chat.contextPanel.note',
              'Estimates. Tool results count only for the answer that used them; the next message does not send them again.'
            )
          : t(
              'chat.contextPanel.noteSimple',
              'Estimates. After the next answer this also shows tools and tool results.'
            )}
      </p>
    </section>
  );
}

/** The tokens the chat has used so far, a row per part, input and output apart, and its tool calls. */
function ChatTotalSection({ total, loading, n, t }) {
  const row = (key, label, tokens, className = '') => (
    <tr key={key} className={className} data-testid={`chat-tokens-${key}`}>
      <th scope="row" className="py-0.5 pe-2 text-start font-medium break-words">
        {label}
      </th>
      <td className="py-0.5 ps-2 text-end align-top tabular-nums">{n(tokens.inputTokens)}</td>
      <td className="py-0.5 ps-2 text-end align-top tabular-nums">{n(tokens.outputTokens)}</td>
    </tr>
  );
  return (
    <section data-testid="chat-tokens">
      <h3 className="mb-1 text-sm font-semibold text-fg-strong">
        {t('chat.tokens.title', 'Used in this chat')}
      </h3>
      {loading && (
        <p className="text-fg-muted" aria-busy="true">
          {t('common.loading', 'Loading...')}
        </p>
      )}
      {!loading && !tokenPair(total) && (
        <p className="text-fg-muted">{t('chat.tokens.none', 'No tokens used yet.')}</p>
      )}
      {!loading && tokenPair(total) && (
        <>
          <table className="w-full">
            <thead>
              <tr className="text-fg-muted">
                <td />
                <th scope="col" className="ps-2 text-end font-normal">
                  {t('chat.tokens.input', 'Input')}
                </th>
                <th scope="col" className="ps-2 text-end font-normal">
                  {t('chat.tokens.output', 'Output')}
                </th>
              </tr>
            </thead>
            <tbody>
              {row('answers', t('chat.tokens.answers', 'Answers and tools'), total.answers)}
              {total.subAgents.count > 0 &&
                row(
                  'subagents',
                  t('chat.tokens.subAgents', {
                    count: total.subAgents.count,
                    defaultValue: '{{count}} sub-agents'
                  }),
                  total.subAgents
                )}
              {tokenPair(total.helpers) &&
                row(
                  'helpers',
                  t('chat.tokens.helpers', 'Titles, summaries, checks'),
                  total.helpers
                )}
              {row('total', t('chat.tokens.total', 'Total'), total, 'border-t border-line-subtle')}
              {total.toolCalls > 0 && (
                <tr data-testid="chat-tool-calls">
                  <th scope="row" className="pt-2 pe-2 text-start font-medium">
                    {t('chat.tokens.toolCalls', 'Tool calls')}
                  </th>
                  <td colSpan={2} className="pt-2 ps-2 text-end tabular-nums">
                    {n(total.toolCalls)}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="mt-2 text-fg-muted">
            {t(
              'chat.tokens.note',
              'Every message sends the conversation again, so the total grows faster than the context.'
            )}
          </p>
        </>
      )}
    </section>
  );
}

/**
 * The context indicator below the chat input, a ring that fills with the window,
 * and, on click, what fills the window (#4486) and the tokens the whole chat
 * has used, its sub-agents apart. The ring is there without a known context
 * window too: the panel then shows only the chat's tokens.
 *
 * @param {Object} props
 * @param {{inputTokens: number, contextWindow: number, maxOutputTokens: number, remaining: number, usedRatio: number}|null} props.usage
 * @param {{parts: Object<string, number>, detailed: boolean}|null} props.breakdown
 * @param {string|null} [props.chatId]
 * @param {Object[]} [props.messages]
 * @param {boolean} [props.processing] - an answer is being written
 * @param {'up'|'down'} [props.direction] - where the panel prefers to open
 * @param {string} [props.className] - colour of the filled part
 */
export default function ContextUsageButton({
  usage,
  breakdown,
  chatId = null,
  messages = [],
  processing = false,
  direction = 'up',
  className = ''
}) {
  const { t, i18n } = useTranslation();
  const { open, setOpen, side, panelStyle, panelId, rootRef, buttonRef, panelRef } =
    usePopoverPanel(direction === 'down' ? 'bottom' : 'top');
  const started = messages.some(message => message?.role === 'user');
  const { usage: stored, loading } = useChatTokenUsage({
    chatId,
    enabled: open && started,
    revision: processing
  });
  const n = value => Math.max(0, Math.round(value)).toLocaleString(i18n.language);
  const ratio = usage ? filledRatio(usage) : null;
  const percent = ratio === null ? null : Math.round(ratio * 100);
  const label =
    percent === null
      ? t('chat.tokens.button', 'Token usage')
      : t('chat.tokens.buttonPercent', {
          percent: n(percent),
          defaultValue: 'Token usage: context {{percent}}% full'
        });

  return (
    <div ref={rootRef} className="relative flex shrink-0">
      <button
        ref={buttonRef}
        type="button"
        className={`inline-flex items-center rounded-control p-1 transition-colors hover:bg-subtle focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${className}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen(value => !value)}
        data-testid="context-usage-button"
      >
        <UsageRing ratio={ratio} />
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="region"
          aria-label={t('chat.tokens.button', 'Token usage')}
          style={panelStyle}
          className={`absolute ${side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'} end-0 z-30 w-80 max-w-[calc(100vw-2rem)] max-h-[80vh] overflow-y-auto whitespace-normal rounded-lg border border-line bg-surface p-3 text-start text-xs text-fg-secondary shadow-lg [&>*+*]:mt-3 [&>*+*]:border-t [&>*+*]:border-line-subtle [&>*+*]:pt-3`}
          data-testid="context-usage-panel"
        >
          {usage && breakdown && <ContextSection usage={usage} breakdown={breakdown} n={n} t={t} />}
          <ChatTotalSection
            total={stored || usageOfMessages(messages)}
            loading={loading}
            n={n}
            t={t}
          />
        </div>
      )}
    </div>
  );
}
