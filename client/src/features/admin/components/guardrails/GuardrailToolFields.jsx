// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from '../formStyles';
import { toolPatternMatches, toolPatternProblem } from '../../../../../../shared/toolRules.js';

/** The patterns of a text area, one per line, without empty lines. */
export function patternsOf(lines) {
  return (lines || []).map(line => String(line).trim()).filter(Boolean);
}

/** A list of tool patterns, one per line, with what is wrong with them. */
function PatternsField({ label, help, value, onChange, placeholder }) {
  const id = useId();
  const problems = patternsOf(value)
    .map(pattern => toolPatternProblem(pattern))
    .filter(Boolean);
  return (
    <div>
      <label htmlFor={id} className={LABEL_CLASS}>
        {label}
      </label>
      <textarea
        id={id}
        rows={3}
        className={`${INPUT_CLASS} mt-1 font-mono`}
        value={(value || []).join('\n')}
        onChange={event => onChange(event.target.value.split('\n'))}
        placeholder={placeholder}
        spellCheck={false}
        aria-describedby={`${id}-help${problems.length ? ` ${id}-problem` : ''}`}
        aria-invalid={problems.length > 0 || undefined}
      />
      <p id={`${id}-help`} className={HELP_CLASS}>
        {help}
      </p>
      {problems.length > 0 && (
        <p id={`${id}-problem`} className="mt-1 text-xs text-danger">
          {problems[0]}
        </p>
      )}
    </div>
  );
}

/**
 * The tool part of a guardrail that checks tool calls (#4434): which tools
 * it checks, a tester for one tool id, and for a guardrail that masks
 * arguments the tools outside iHub that still get the real values.
 *
 * @param {Object} props
 * @param {Object} props.value - The guardrail being edited
 * @param {(changes: Object) => void} props.set
 */
export default function GuardrailToolFields({ value, set }) {
  const { t } = useTranslation();
  const testerId = useId();
  const [testId, setTestId] = useState('');
  const appliesTo = value.appliesTo || {};
  const tools = appliesTo.tools || [];
  const masksArguments = value.action === 'mask' && (value.stages || []).includes('toolArguments');

  const patternKey = patternsOf(tools).join('\n');
  const tested = useMemo(() => {
    const id = testId.trim();
    if (!id) return null;
    const patterns = patternKey ? patternKey.split('\n') : [];
    if (patterns.length === 0) return { all: true };
    return { pattern: patterns.find(pattern => toolPatternMatches(pattern, id)) || null };
  }, [testId, patternKey]);

  return (
    <div className="space-y-4" data-testid="guardrail-tool-fields">
      <PatternsField
        label={t('admin.guardrails.edit.tools', 'Tools')}
        help={t(
          'admin.guardrails.edit.toolsHelp',
          'Tool patterns, one per line, as in tool rules: mcp:crm:*, integration:*:send_*, tool:webSearch. Empty means every tool.'
        )}
        value={tools}
        onChange={next => set({ appliesTo: { ...appliesTo, tools: next } })}
        placeholder="mcp:crm:*"
      />
      <div>
        <label htmlFor={testerId} className={LABEL_CLASS}>
          {t('admin.guardrails.edit.toolsTester', 'Does it check this tool?')}
        </label>
        <input
          id={testerId}
          type="text"
          value={testId}
          onChange={event => setTestId(event.target.value)}
          placeholder="mcp:crm:send_mail"
          className={`${INPUT_CLASS} mt-1 font-mono`}
          aria-describedby={`${testerId}-help ${testerId}-result`}
          spellCheck={false}
        />
        <p id={`${testerId}-help`} className={HELP_CLASS}>
          {t(
            'admin.guardrails.edit.toolsTesterHelp',
            'Tool ids: mcp:<server>:<tool>, a2a:<agent>:<skill>, integration:<installation>:<action>, tool:<tool id>.'
          )}
        </p>
        <p
          id={`${testerId}-result`}
          className="mt-1 text-sm text-fg-emphasis"
          data-testid="guardrail-tools-tester-result"
        >
          {tested &&
            (tested.all
              ? t(
                  'admin.guardrails.edit.toolsTesterAll',
                  'Yes: no tools are listed, so it checks every tool.'
                )
              : tested.pattern
                ? t('admin.guardrails.edit.toolsTesterYes', 'Yes, by the pattern {{pattern}}.', {
                    pattern: tested.pattern
                  })
                : t('admin.guardrails.edit.toolsTesterNo', 'No: none of the patterns matches.'))}
        </p>
      </div>
      {masksArguments && (
        <PatternsField
          label={t(
            'admin.guardrails.edit.restoreFor',
            'Tools outside iHub that still get the real values'
          )}
          help={t(
            'admin.guardrails.edit.restoreForHelp',
            'Tools inside iHub always get the real values. Tools outside iHub get placeholders, unless a pattern here names them.'
          )}
          value={value.restoreFor || []}
          onChange={next => set({ restoreFor: next })}
          placeholder="mcp:crm:*"
        />
      )}
    </div>
  );
}
