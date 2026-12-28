// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/**
 * What a run, a step or a chat used: its tokens and its tool calls, as one
 * short text ("1,234 tokens · 2 tool calls"). Pointing at it splits the tokens
 * into input and output. Nothing where nothing was used.
 *
 * @param {Object} props
 * @param {{inputTokens?: number, outputTokens?: number, toolCalls?: number}|null} [props.usage]
 * @param {string} [props.className]
 * @param {string} [props.testId]
 */
function UsageText({ usage, className = '', testId = 'usage-text' }) {
  const { t, i18n } = useTranslation();
  const input = usage?.inputTokens || 0;
  const output = usage?.outputTokens || 0;
  const toolCalls = usage?.toolCalls || 0;
  const n = value => value.toLocaleString(i18n?.language);
  const parts = [
    input + output > 0 &&
      t('runUsage.tokens', { tokens: n(input + output), defaultValue: '{{tokens}} tokens' }),
    toolCalls > 0 &&
      t('runUsage.toolCalls', {
        count: toolCalls,
        number: n(toolCalls),
        defaultValue: '{{number}} tool calls'
      })
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <span
      className={`tabular-nums ${className}`}
      data-testid={testId}
      title={
        input + output > 0
          ? t('runUsage.split', {
              input: n(input),
              output: n(output),
              defaultValue: 'Tokens: {{input}} input, {{output}} output'
            })
          : undefined
      }
    >
      {parts.join(' · ')}
    </span>
  );
}

export default UsageText;
