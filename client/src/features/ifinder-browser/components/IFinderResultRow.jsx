// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import FileTypeTile, { fileTypeLabelOf } from './FileTypeTile';
import SnippetText from './SnippetText';
import { displayTitleOf, formatBytes, formatDate, shortPathOf } from '../format';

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
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-800 ring-1 ring-green-600/30 ring-inset dark:bg-green-900/30 dark:text-green-200 dark:ring-green-400/30">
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
        'relative flex cursor-pointer gap-3 border-b border-gray-200 px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-inset pointer-coarse:min-h-11 dark:border-gray-700',
        checked
          ? 'bg-indigo-50/60 dark:bg-indigo-950/40'
          : 'hover:bg-gray-50 dark:hover:bg-gray-700/50',
        previewed ? 'shadow-[inset_3px_0_0_0] shadow-indigo-600 dark:shadow-indigo-400' : '',
        disabledReason ? 'cursor-default' : ''
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
          checked
            ? 'border-indigo-600 bg-indigo-600 text-white dark:border-indigo-400 dark:bg-indigo-500'
            : 'border-gray-500 bg-white dark:border-gray-400 dark:bg-gray-800',
          disabledReason === 'inProject' ? 'opacity-70' : '',
          disabledReason === 'notSelectable' ? 'border-dashed opacity-50' : ''
        ].join(' ')}
      >
        {checked && <Icon name="check" size="xs" />}
      </span>
      <FileTypeTile fileType={hit.fileType} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium break-words text-gray-900 dark:text-gray-100">{title}</span>
          {disabledReason === 'inProject' && <InProjectBadge />}
        </div>
        {path.length > 0 && (
          <p className="truncate text-xs text-gray-600 dark:text-gray-400">{path.join(' › ')}</p>
        )}
        <SnippetText snippets={hit.snippets} />
        <p className="text-xs text-gray-600 tabular-nums dark:text-gray-400">
          <span className="sr-only">
            {fileTypeLabelOf(t, hit.fileType)}
            {meta ? ' · ' : ''}
          </span>
          {meta}
        </p>
        {disabledReason === 'notSelectable' && (
          <p className="text-xs font-medium text-gray-700 dark:text-gray-300">
            {t('ifinderBrowser.results.notSelectable')}
          </p>
        )}
        {disabledReason === 'noRoom' && (
          <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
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
        className="inline-flex items-center justify-center self-start rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800 pointer-coarse:min-h-11 pointer-coarse:min-w-11 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
      >
        <Icon name="eye" size="sm" />
      </span>
    </div>
  );
}

export default memo(IFinderResultRow);
