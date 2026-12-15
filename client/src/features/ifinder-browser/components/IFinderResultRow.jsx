// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Fragment, memo } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import FileTypeTile, { fileTypeLabelOf } from './FileTypeTile';
import SnippetText from './SnippetText';
import { WARNING_TEXT_CLASS } from './toneClasses';
import { PATH_SEPARATOR, displayTitleOf, formatBytes, formatDate, shortPathOf } from '../format';

/** The text and edge of the "In project" badge, on `bg-success-subtle`. */
const IN_PROJECT_TEXT_CLASS =
  'text-green-800 ring-green-600/30 dark:text-green-200 dark:ring-green-400/30'; // palette-ok: no token has green-800/green-200 text (text-success is green-700/green-400) or this edge

/** The tint of a chosen row: primary-50 at 60 %, primary-950 at 40 % in dark mode. */
const SELECTED_ROW_CLASS = 'bg-indigo-50/60 dark:bg-indigo-950/40'; // palette-ok: no token has this tint (bg-primary-subtle is primary-50, primary-900 at 30 %)

/** The edge of a chosen card: primary-300, primary-700 in dark mode. */
const SELECTED_EDGE_CLASS = 'border-indigo-300 dark:border-indigo-700'; // palette-ok: no border token has a primary step

/** The edge of a card under the mouse that is not chosen: gray-300, gray-600 in dark mode. */
const HOVER_EDGE_CLASS = 'hover:border-gray-300 dark:hover:border-gray-600'; // palette-ok: no border token is one step stronger than border-line

/** The fill of a ticked box: primary-600, primary-500 in dark mode, where it sits on the dark row tint. */
const CHECKED_BOX_FILL_CLASS = 'bg-indigo-600 dark:bg-indigo-500'; // palette-ok: no fill token has primary-600/primary-500 (bg-primary is 600 in both modes)

/**
 * The shell of a result card, shared with the skeleton cards of the list: a
 * raised card on the list's sunken background.
 */
export const RESULT_CARD_CLASS = 'rounded-card border border-line bg-surface shadow-xs';

/** The look of the ticked box of a document that is already in the project: neutral, not the user's pick. */
const IN_PROJECT_BOX_CLASS = 'border-line-control bg-subtle-strong text-fg-secondary';

/**
 * The state a card shows: the user's own pick, a document already in the
 * project, or neither. A pick wins: a document in the project cannot be
 * picked.
 *
 * @param {boolean} selected
 * @param {'inProject'|'notSelectable'|'noRoom'|null} disabledReason
 * @returns {'selected'|'in-project'|undefined} The card's `data-state`.
 */
function cardStateOf(selected, disabledReason) {
  if (selected) return 'selected';
  if (disabledReason === 'inProject') return 'in-project';
  return undefined;
}

/** The look of the card's box per {@link cardStateOf}; a plain empty box otherwise. */
const BOX_CLASS_BY_STATE = {
  selected: `border-primary-fg text-on-primary ${CHECKED_BOX_FILL_CLASS}`,
  'in-project': IN_PROJECT_BOX_CLASS
};
const EMPTY_BOX_CLASS = 'border-line-control bg-surface';

/**
 * "In project": the one wording and look of a document that is already in
 * the destination, everywhere in the browser (row, preview, selection). Green
 * ok tone, a check icon and the word, so the state never rests on colour.
 *
 * @returns {JSX.Element}
 */
export function InProjectBadge() {
  const { t } = useBrowserTranslation();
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
 * The folder of a hit as one line: a folder icon and the levels joined by
 * " › ", the last level (the folder the document is in) set stronger. The
 * line is cut with an ellipsis when it is too long; the separators are text,
 * so the option's name says the path as it is shown.
 *
 * @param {Object} props
 * @param {string[]} props.levels - Outermost first, already shortened ({@link shortPathOf}).
 * @returns {JSX.Element|null}
 */
export function FolderPath({ levels }) {
  if (levels.length === 0) return null;
  const last = levels.length - 1;
  return (
    <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs leading-tight text-fg-tertiary">
      <Icon name="folder" size="xs" aria-hidden="true" className="shrink-0" />
      <span className="truncate" data-testid="ifinder-result-path">
        {levels.map((level, index) => (
          // Levels may repeat ("2025 › 2025"); their position is their identity.
          // eslint-disable-next-line @eslint-react/no-array-index-key
          <Fragment key={index}>
            {index > 0 && PATH_SEPARATOR}
            {index === last ? (
              <span className="font-medium text-fg-secondary">{level}</span>
            ) : (
              level
            )}
          </Fragment>
        ))}
      </span>
    </p>
  );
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
 * Look (UI brief 16): a card on the list's sunken background, the whole card
 * being the option and its hit area. Title first (semibold, two lines at
 * most), then the folder ({@link FolderPath}), the passage behind a left
 * rule, the metadata and a reason line. A chosen card is tinted with a
 * primary edge (`data-state="selected"`); a document already in the project
 * is *not* tinted, so the user's own picks stand out, and its ticked box is
 * neutral grey (`data-state="in-project"`).
 *
 * **Browse only** (`selectable: false`, editing a saved search): no
 * checkbox, no `aria-selected`, no `aria-disabled` and no reason line; a
 * document already in the project keeps its "In project" badge, as
 * information. The card is not tinted, and a click only focuses it (the eye
 * and Enter open the preview).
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
 * @param {'sm'|'md'} [props.tileSize='md'] - The file type tile: `sm` on a phone (below 640 px).
 * @param {boolean} [props.selectable=true] - `false`: browse only, see above.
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
  onPreview,
  tileSize = 'md',
  selectable = true
}) {
  const { t, i18n } = useBrowserTranslation();
  const title = displayTitleOf(hit, t);
  const path = shortPathOf(hit.path);
  const meta = metaLineOf(hit, i18n.language);
  const checked = selected || disabledReason === 'inProject';
  const cardState = selectable ? cardStateOf(selected, disabledReason) : undefined;
  /** Why the card cannot be chosen; none while nothing is chosen at all (browse only). */
  const reason = selectable ? disabledReason : null;

  return (
    // The option is the interactive element; its keys are handled by the listbox.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events
    <div
      role="option"
      aria-selected={selectable ? checked : undefined}
      aria-disabled={reason ? true : undefined}
      aria-posinset={index + 1}
      aria-setsize={setSize}
      ref={node => registerOption(index, node)}
      tabIndex={tabbable ? 0 : -1}
      onFocus={() => onOptionFocus(index)}
      onClick={event => onClick(index, event)}
      data-state={cardState}
      className={[
        'relative grid shrink-0 items-start gap-x-3 rounded-card border p-3 shadow-xs outline-none transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset motion-reduce:transition-none pointer-coarse:min-h-11',
        selectable
          ? 'cursor-pointer grid-cols-[auto_auto_minmax(0,1fr)_auto]'
          : 'cursor-default grid-cols-[auto_minmax(0,1fr)_auto]',
        // Only the user's own picks are tinted; a document in the project is not (screen 05).
        cardState === 'selected'
          ? `${SELECTED_ROW_CLASS} ${SELECTED_EDGE_CLASS}`
          : `bg-surface border-line ${HOVER_EDGE_CLASS}`,
        previewed ? 'inset-shadow-[3px_0_0_0] inset-shadow-primary-fg' : '',
        reason ? 'cursor-default' : ''
      ].join(' ')}
    >
      {selectable && (
        <span
          aria-hidden="true"
          data-testid="ifinder-result-checkbox"
          className={[
            'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border',
            BOX_CLASS_BY_STATE[cardState] ?? EMPTY_BOX_CLASS,
            reason === 'notSelectable' ? 'border-dashed opacity-50' : ''
          ].join(' ')}
        >
          {checked && <Icon name="check" size="xs" />}
        </span>
      )}
      <FileTypeTile fileType={hit.fileType} size={tileSize} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
          <span className="line-clamp-2 min-w-0 text-sm leading-snug font-semibold break-words text-fg-strong sm:text-base">
            {title}
          </span>
          {disabledReason === 'inProject' && <InProjectBadge />}
        </div>
        <FolderPath levels={path} />
        {Array.isArray(hit.snippets) && hit.snippets.length > 0 && (
          <div className="mt-1.5 border-l-2 border-line pl-2.5">
            <SnippetText snippets={hit.snippets} />
          </div>
        )}
        <p className="mt-1.5 text-xs leading-tight text-fg-muted tabular-nums">
          <span className="sr-only">
            {fileTypeLabelOf(t, hit.fileType)}
            {meta ? ' · ' : ''}
          </span>
          {meta}
        </p>
        {reason === 'notSelectable' && (
          <p className="mt-1.5 text-xs font-medium text-fg-secondary">
            {t('ifinderBrowser.results.notSelectable')}
          </p>
        )}
        {reason === 'noRoom' && (
          <p className={`mt-1.5 text-xs font-medium ${WARNING_TEXT_CLASS}`}>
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
