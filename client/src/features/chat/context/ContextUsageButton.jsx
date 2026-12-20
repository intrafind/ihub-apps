// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CONTEXT_PART_KEYS } from './contextParts';

// Four categories told apart by hue, the same in light and dark: no semantic token names them.
const PART_COLORS = {
  instructions: 'bg-violet-500', // palette-ok: chart category colour
  tools: 'bg-sky-500', // palette-ok: chart category colour
  conversation: 'bg-emerald-500', // palette-ok: chart category colour
  toolResults: 'bg-amber-500' // palette-ok: chart category colour
};

/**
 * The context indicator of the chat input and, on click, what fills the
 * window (#4486): instructions, tools, the conversation and this turn's tool
 * results, the room kept for the answer and what is left.
 *
 * @param {Object} props
 * @param {{inputTokens: number, contextWindow: number, maxOutputTokens: number, remaining: number}} props.usage
 * @param {{parts: Object<string, number>, detailed: boolean}} props.breakdown
 * @param {string} [props.className] - colour of the indicator text
 */
export default function ContextUsageButton({ usage, breakdown, className = '' }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const n = value => Math.max(0, Math.round(value)).toLocaleString(i18n.language);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointer = event => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open]);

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
    <span ref={rootRef} className="relative inline-block">
      <button
        ref={buttonRef}
        type="button"
        className={`inline-flex min-h-6 items-center whitespace-nowrap rounded underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus ${className}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(value => !value)}
        data-testid="context-usage-button"
      >
        {t('chat.contextUsage', {
          used: n(usage.inputTokens),
          total: n(usage.contextWindow),
          defaultValue: '~{{used}} / {{total}} context tokens'
        })}
      </button>
      {open && (
        <div
          id={panelId}
          role="region"
          aria-label={t('chat.contextPanel.title', 'What fills the context')}
          className="absolute bottom-full right-0 z-30 mb-2 w-72 whitespace-normal max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface p-3 text-left text-xs text-fg-secondary shadow-lg"
          data-testid="context-usage-panel"
        >
          <p className="mb-2 text-sm font-semibold text-fg-strong">
            {t('chat.contextPanel.title', 'What fills the context')}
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
        </div>
      )}
    </span>
  );
}
