// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import FileTypeTile, { fileTypeLabelOf } from './FileTypeTile';
import SnippetText from './SnippetText';
import { WARNING_TEXT_CLASS } from './toneClasses';
import { displayTitleOf, formatBytes, formatDate, shortPathOf } from '../format';

/** The text and edge of the "In project" badge, on `bg-success-subtle`. */
const IN_PROJECT_TEXT_CLASS =
  'text-green-800 ring-green-600/30 dark:text-green-200 dark:ring-green-400/30'; // palette-ok: no token has green-800/green-200 text (text-success is green-700/green-400) or this edge

/** The tint of a chosen row: primary-50 at 60 %, primary-950 at 40 % in dark mode. */
const SELECTED_ROW_CLASS = 'bg-indigo-50/60 dark:bg-indigo-950/40'; // palette-ok: no token has this tint (bg-primary-subtle is primary-50, primary-900 at 30 %)

/** The fill of a ticked box: primary-600, primary-500 in dark mode, where it sits on the dark row tint. */
const CHECKED_BOX_FILL_CLASS = 'bg-indigo-600 dark:bg-indigo-500'; // palette-ok: no fill token has primary-600/primary-500 (bg-primary is 600 in both modes)

/**
 * "In project": the one wording and look of a document that is already in
 * the destination, everywhere in the browser (row, preview, selection). Green
 * ok tone, a check icon and the word, so the state never rests on colour.
 *
 * @returns {JSX.Element}
 */
export function InProjectBadge() {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-success-subtle px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${IN_PROJECT_TEXT_CLASS}`}
    >
      <Icon name="check-circle" size="xs" aria-hidden="true" />
      {t('ifinderBrowser.results.inProject')}
    </span>
  );
}

/**
 * The metadata line of a hit: author · date · size.
 *
 * @param {import('../contract').IFinderHit} hit
 * @param {string} locale
 * @returns {string}
 */
export function metaLineOf(hit, locale) {
  return [hit.creators[0], formatDate(hit.modifiedAt, locale), formatBytes(hit.sizeBytes, locale)]
    .filter(Boolean)
    .join(' · ');
}

/**
 * One option of the result list (frontend.md 1.2, 1.8). The option is the
 * only interactive element of the row and is **named from its whole visible
 * content**: title, "In project", folder, passage, file type, metadata and,
 * when it cannot be chosen, why. There is no split into `aria-labelledby` and
 * `aria-describedby`: a name that differs from the visible text fails "label
 * in name" (WCAG 2.5.3), which S6c's axe scan would report. The file type is
 * said in visually hidden text, because the tile is a picture. The checkbox
 * is a picture of the state (`aria-selected` carries it); the eye is a mouse
 * shortcut to the preview without a role, whose keyboard path is Enter.
 *
 * A hit already in the project is checked and `aria-disabled`, with
 * "In project" as text. A hit the server marked `selectable: false` (its
 * document id can be neither restored nor added to a project) stays visible,
 * unchecked and `aria-disabled`, with a dimmed checkbox and "This document
 * cannot be added to a project." as text. A hit that does not fit any more is
 * `aria-disabled` with "The project takes no more documents". Each reason is
 * visible text inside the option, so it is part of the option's name and
 * screen readers say it with the row.
 *
 * Every text comes from the server's fields and is rendered as text. The
 * document id appears nowhere in the DOM.
 *
 * Memoised: ticking one row re-renders only that row (and the footer).
 *
 * @param {Object} props
 * @param {import('../contract').IFinderHit} props.hit
 * @param {number} props.index - 0-based position in the list.
 * @param {number} props.setSize - `aria-setsize`: the search's total, at most 1000.
 * @param {boolean} props.selected
 * @param {'inProject'|'notSelectable'|'noRoom'|null} props.disabledReason
 * @param {boolean} props.previewed - Shown in the preview pane (inset edge, not the checked look).
 * @param {boolean} props.tabbable - The roving Tab stop of the list.
 * @param {(index: number, node: HTMLElement|null) => void} props.registerOption - `useRovingListbox`.
 * @param {(index: number) => void} props.onOptionFocus - `useRovingListbox`.
 * @param {(index: number, event: MouseEvent) => void} props.onClick
 * @param {(index: number) => void} props.onPreview
 * @returns {JSX.Element}
 */
function IFinderResultRow({
  hit,
  index,
  setSize,
  selected,
  disabledReason,
  previewed,
  tabbable,
  registerOption,
  onOptionFocus,
  onClick,
  onPreview
}) {
  const { t, i18n } = useTranslation();
  const title = displayTitleOf(hit, t);
  const path = shortPathOf(hit.path);
  const meta = metaLineOf(hit, i18n.language);
  const checked = selected || disabledReason === 'inProject';

  return (
    // The option is the interactive element; its keys are handled by the listbox.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events
    <div
      role="option"
      aria-selected={checked}
      aria-disabled={disabledReason ? true : undefined}
      aria-posinset={index + 1}
      aria-setsize={setSize}
      ref={node => registerOption(index, node)}
      tabIndex={tabbable ? 0 : -1}
      onFocus={() => onOptionFocus(index)}
      onClick={event => onClick(index, event)}
      className={[
        'relative flex cursor-pointer gap-3 border-b border-line px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset pointer-coarse:min-h-11',
        checked ? SELECTED_ROW_CLASS : 'hover:bg-surface-muted dark:hover:bg-surface-muted/50',
        previewed ? 'shadow-[inset_3px_0_0_0] shadow-primary-fg' : '',
        disabledReason ? 'cursor-default' : ''
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
          checked
            ? `border-primary-fg text-on-primary ${CHECKED_BOX_FILL_CLASS}`
            : 'border-line-control bg-surface',
          disabledReason === 'inProject' ? 'opacity-70' : '',
          disabledReason === 'notSelectable' ? 'border-dashed opacity-50' : ''
        ].join(' ')}
      >
        {checked && <Icon name="check" size="xs" />}
      </span>
      <FileTypeTile fileType={hit.fileType} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium break-words text-fg">{title}</span>
          {disabledReason === 'inProject' && <InProjectBadge />}
        </div>
        {path.length > 0 && <p className="truncate text-xs text-fg-tertiary">{path.join(' › ')}</p>}
        <SnippetText snippets={hit.snippets} />
        <p className="text-xs text-fg-tertiary tabular-nums">
          <span className="sr-only">
            {fileTypeLabelOf(t, hit.fileType)}
            {meta ? ' · ' : ''}
          </span>
          {meta}
        </p>
        {disabledReason === 'notSelectable' && (
          <p className="text-xs font-medium text-fg-secondary">
            {t('ifinderBrowser.results.notSelectable')}
          </p>
        )}
        {disabledReason === 'noRoom' && (
          <p className={`text-xs font-medium ${WARNING_TEXT_CLASS}`}>
            {t('ifinderBrowser.results.noRoom')}
          </p>
        )}
      </div>
      {/* A mouse shortcut to the preview; the keyboard opens it with Enter on the option. */}
      <span
        aria-hidden="true"
        title={t('ifinderBrowser.results.preview')}
        onClick={event => {
          event.stopPropagation();
          onPreview(index);
        }}
        className="inline-flex items-center justify-center self-start rounded p-1 text-fg-muted hover:bg-subtle hover:text-fg-item pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      >
        <Icon name="eye" size="sm" />
      </span>
    </div>
  );
}

export default memo(IFinderResultRow);
