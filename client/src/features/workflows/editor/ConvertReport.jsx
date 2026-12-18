// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/** Outcomes that leave work for the admin, shown first and open. */
const NEEDS_WORK = new Set(['partial', 'not-converted']);

const OUTCOME_CLASS = {
  converted: 'bg-success-subtle text-success',
  merged: 'bg-control text-fg-secondary',
  dropped: 'bg-control text-fg-secondary',
  partial: 'bg-warning-subtle text-warning',
  'not-converted': 'bg-danger-subtle text-danger'
};

/**
 * One note of the report, in the page's language: the server sends its code,
 * its values and the English text as the fallback.
 */
function NoteText({ note }) {
  const { t } = useTranslation();
  if (typeof note === 'string') return note;
  return t(`admin.workflows.convertNotes.${note.code}`, note.text, {
    ...(note.values || {}),
    interpolation: { escapeValue: false }
  });
}

function ReportRow({ entry }) {
  const { t } = useTranslation();
  const outcomeLabel = t(`admin.workflows.convertReport.outcome.${entry.outcome}`, entry.outcome);
  return (
    <li className="py-2" data-testid="convert-report-row">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm text-fg">{entry.nodeId}</span>
        <span className="text-xs text-fg-secondary">{entry.type}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            OUTCOME_CLASS[entry.outcome] || OUTCOME_CLASS.dropped
          }`}
        >
          {outcomeLabel}
        </span>
        {entry.step && (
          <span className="text-xs text-fg-secondary">
            {t('admin.workflows.convertReport.becameStep', 'Step: {{step}}', {
              step: entry.step
            })}
          </span>
        )}
      </div>
      {entry.notes?.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-fg-secondary">
          {entry.notes.map(note => (
            <li
              key={typeof note === 'string' ? note : `${note.code}:${JSON.stringify(note.values)}`}
            >
              <NoteText note={note} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * What a conversion of a legacy workflow did: for each node, what it became
 * and what is left to do. The nodes that need the admin come first; the rest
 * fold away.
 *
 * @param {Object} props
 * @param {string} props.source - The legacy workflow's id.
 * @param {Array<{nodeId: string, type: string, step: string|null, outcome: string,
 *   notes: Array<{code: string, values: Object, text: string}>}>} props.report
 */
export default function ConvertReport({ source, report }) {
  const { t } = useTranslation();
  const entries = Array.isArray(report) ? report : [];
  const open = entries.filter(entry => NEEDS_WORK.has(entry.outcome));
  const done = entries.filter(entry => !NEEDS_WORK.has(entry.outcome));
  return (
    <section
      aria-labelledby="convert-report-heading"
      className="mb-6 rounded-card border border-line bg-surface p-4"
      data-testid="convert-report"
    >
      <h2 id="convert-report-heading" className="text-base font-semibold text-fg">
        {t('admin.workflows.convertReport.title', 'Converted from “{{source}}”', {
          source,
          interpolation: { escapeValue: false }
        })}
      </h2>
      <p className="mt-1 text-sm text-fg-secondary">
        {open.length
          ? t(
              'admin.workflows.convertReport.summaryOpen',
              '{{done}} of {{total}} parts carried over. {{open}} need you: check them below, then create the workflow. The old workflow stays as it is.',
              { done: done.length, total: entries.length, open: open.length }
            )
          : t(
              'admin.workflows.convertReport.summaryDone',
              'All {{total}} parts carried over. Check the steps, then create the workflow. The old workflow stays as it is.',
              { total: entries.length }
            )}
      </p>
      {open.length > 0 && (
        <ul className="mt-3 divide-y divide-line" data-testid="convert-report-open">
          {open.map(entry => (
            <ReportRow key={entry.nodeId} entry={entry} />
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-fg-secondary hover:text-fg">
            {t('admin.workflows.convertReport.showDone', 'Carried over ({{count}})', {
              count: done.length
            })}
          </summary>
          <ul className="mt-2 divide-y divide-line">
            {done.map(entry => (
              <ReportRow key={entry.nodeId} entry={entry} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
