// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { kindLabel } from './evalUi';

/**
 * One text of an evaluation run with what was expected and what was found
 * (#4433). Expected passages are underlined, found passages are outlined, and
 * the list under the text names each one with its outcome in words, so
 * nothing depends on colour.
 *
 * @param {Object} props
 * @param {Object} props.item - From `fetchEvalRunItems`: `text`, `expected`, `found`, `right`,
 *   `missed`, `invented`, `wrongKind`
 */
export default function EvalTextView({ item }) {
  const { t } = useTranslation();
  const { text = '', expected = [], found = [] } = item || {};

  // Cut the text where any span starts or ends, and mark each piece.
  const cuts = new Set([0, text.length]);
  for (const span of [...expected, ...found]) {
    cuts.add(Math.max(0, Math.min(text.length, span.start)));
    cuts.add(Math.max(0, Math.min(text.length, span.end)));
  }
  const points = [...cuts].sort((a, b) => a - b);
  const pieces = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    const inside = span => span.start <= start && span.end >= end;
    pieces.push({
      start,
      text: text.slice(start, end),
      expected: expected.some(inside),
      found: found.some(inside)
    });
  }

  const quote = span => `"${text.slice(span.start, span.end)}"`;
  const rows = [
    ...(item?.right || []).map(pair => ({
      outcome: 'right',
      span: pair.expected,
      label: t('admin.guardrails.evaluation.outcome.right', 'Right')
    })),
    ...(item?.missed || []).map(span => ({
      outcome: 'missed',
      span,
      label: t('admin.guardrails.evaluation.outcome.missed', 'Missed')
    })),
    ...(item?.invented || []).map(span => ({
      outcome: 'invented',
      span,
      label: t('admin.guardrails.evaluation.outcome.invented', 'Invented')
    }))
  ].sort((a, b) => a.span.start - b.span.start);
  const wrongKind = new Set((item?.wrongKind || []).map(pair => pair.expected.start));

  return (
    <figure className="rounded-md border border-line bg-surface p-3" data-testid="eval-text">
      <p className="whitespace-pre-wrap break-words text-sm leading-7 text-fg">
        {pieces.map(piece => {
          if (!piece.expected && !piece.found) return <span key={piece.start}>{piece.text}</span>;
          const classes = [
            piece.expected ? 'underline decoration-2 decoration-dashed underline-offset-4' : '',
            piece.found ? 'rounded-sm outline outline-2 outline-offset-1 outline-info' : ''
          ].join(' ');
          return (
            <mark key={piece.start} className={`bg-transparent text-fg ${classes}`}>
              {piece.text}
            </mark>
          );
        })}
      </p>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <span>
          <span className="underline decoration-2 decoration-dashed underline-offset-4">
            {t('admin.guardrails.evaluation.legend.sample', 'Text')}
          </span>{' '}
          {t('admin.guardrails.evaluation.legend.expected', 'expected')}
        </span>
        <span>
          <span className="rounded-sm outline outline-2 outline-offset-1 outline-info mr-1">
            {t('admin.guardrails.evaluation.legend.sample', 'Text')}
          </span>{' '}
          {t('admin.guardrails.evaluation.legend.found', 'found')}
        </span>
      </figcaption>
      {rows.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {rows.map(row => (
            <li
              key={`${row.outcome}-${row.span.kind}-${row.span.start}-${row.span.end}`}
              className="flex gap-2"
            >
              <span className="w-20 shrink-0 font-medium text-fg-strong">{row.label}</span>
              <span className="text-fg-muted">{kindLabel(row.span.kind, t)}</span>
              <span className="min-w-0 break-words font-mono text-xs leading-5">
                {quote(row.span)}
              </span>
              {row.outcome === 'missed' && wrongKind.has(row.span.start) && (
                <span className="text-xs text-warning">
                  {t('admin.guardrails.evaluation.outcome.wrongKindNote', 'found as another kind')}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {item?.error && (
        <p className="mt-2 text-xs text-danger">
          {t(
            'admin.guardrails.evaluation.itemError',
            'The detector failed on this text; it counts as nothing found.'
          )}
        </p>
      )}
    </figure>
  );
}
