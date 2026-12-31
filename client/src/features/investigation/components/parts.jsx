// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { shortName } from '../logic';
import Spoken from './Spoken';

export const FOCUS_RING =
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-bg';

export const FIELD_CLASS =
  'rounded-control border border-line-control bg-control px-2.5 py-1.5 text-sm text-fg placeholder-fg-placeholder ' +
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60';

/** The place a sentence comes from, as a small button that opens the page. */
export function SourceMarker({ source, docById, onClick, active = false, tabIndex }) {
  const { t } = useTranslation();
  const doc = docById.get(source.docId);
  const title = doc?.title || source.docId;
  // A file without pages is named without one.
  const page =
    doc?.pagesKnown === false
      ? null
      : t('investigation.pageShort', { page: source.page, defaultValue: 'p. {{page}}' });
  const place = name => [name, page].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      onClick={onClick}
      title={place(title)}
      aria-label={
        page
          ? t('investigation.openSource', {
              title,
              page: source.page,
              defaultValue: 'Open source: {{title}}, page {{page}}'
            })
          : t('investigation.openSourceOnly', { title, defaultValue: 'Open source: {{title}}' })
      }
      className={`inline-flex min-h-6 max-w-full items-center rounded-control px-1.5 text-left text-xs ${FOCUS_RING} ${
        active
          ? 'bg-highlight text-fg'
          : 'bg-subtle text-fg-secondary-strong hover:bg-subtle-strong'
      }`}
    >
      {place(shortName(title))}
    </button>
  );
}

/** A row of markers, one per cited passage. */
export function SourceMarkers({ sources = [], docById, focus, focusKey, showSources, tabIndex }) {
  return (
    <span className="inline-flex max-w-full flex-wrap gap-1 align-middle">
      {sources.map((source, i) => (
        <SourceMarker
          key={i}
          source={source}
          docById={docById}
          tabIndex={tabIndex}
          active={focus?.key === focusKey && focus.index === i}
          onClick={() => showSources(focusKey, sources, i)}
        />
      ))}
    </span>
  );
}

/** Says that a field is full: the browser drops the rest of a pasted text without a word. */
export function LengthNote({ text = '', max }) {
  const { t, i18n } = useTranslation();
  return (
    <Spoken className="mt-1 text-sm text-warning empty:hidden">
      {text.length >= max &&
        t('investigation.report.tooLong', {
          max: max.toLocaleString(i18n.language),
          defaultValue: 'This is the longest text that can be saved: {{max}} characters.'
        })}
    </Spoken>
  );
}

export function EmptyText({ children }) {
  return <p className="px-4 py-10 text-center text-sm text-fg-tertiary">{children}</p>;
}
