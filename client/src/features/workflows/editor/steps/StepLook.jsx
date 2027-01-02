// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import Icon from '../../../../shared/components/Icon';

/** The icon of each kind of step. */
const KIND_ICONS = Object.freeze({
  start: 'play',
  'agent-step': 'sparkles',
  'find-documents': 'search',
  extract: 'table-cells',
  'for-each': 'arrow-path',
  check: 'check-circle',
  'ask-person': 'user',
  branch: 'arrows-right-left',
  action: 'link',
  'write-result': 'document-text'
});

/**
 * The picture of a step's kind. The kind is named in words beside it, so a
 * screen reader skips the picture.
 *
 * @param {Object} props
 * @param {string} props.kind
 * @param {boolean} [props.report] - A Write a report step of a personal workflow.
 */
export function StepIcon({ kind, report = false }) {
  return (
    <span
      aria-hidden="true"
      data-testid={`step-icon-${report ? 'report' : kind}`}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-subtle text-fg-secondary"
    >
      <Icon name={report ? 'document-text' : KIND_ICONS[kind] || 'cog'} className="h-4 w-4" />
    </span>
  );
}

/**
 * A line with the names of values as small chips (`stepSummary`, `textParts`).
 *
 * @param {Object} props
 * @param {Array<string|{value: string}>} props.parts
 */
export function PartsLine({ parts }) {
  return parts.map((part, index) =>
    typeof part === 'string' ? (
      // The parts have no identity of their own, only their place.
      <span key={index}>{part}</span>
    ) : (
      <span key={index} className="rounded-sm bg-chip px-1 text-chip-fg">
        {part.value}
      </span>
    )
  );
}
