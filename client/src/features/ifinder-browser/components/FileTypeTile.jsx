// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useBrowserTranslation } from '../wording';

/**
 * The short label of each file type on its tile, as i18n keys (picked here,
 * so `ifinder-browser-i18n.test.jsx` checks them in English and German).
 * `fileType` is the server's closed set (contract `FILE_TYPES`); the client
 * maps it to a colour and a label and infers nothing from the file name.
 */
export const FILE_TYPE_KEYS = Object.freeze({
  pdf: 'ifinderBrowser.fileTypes.pdf',
  word: 'ifinderBrowser.fileTypes.word',
  excel: 'ifinderBrowser.fileTypes.excel',
  powerpoint: 'ifinderBrowser.fileTypes.powerpoint',
  email: 'ifinderBrowser.fileTypes.email',
  web: 'ifinderBrowser.fileTypes.web',
  image: 'ifinderBrowser.fileTypes.image',
  other: 'ifinderBrowser.fileTypes.other'
});

/**
 * The label of a file type (`PDF`, `DOC`, `Mail`, …); an unknown type reads
 * as `File`. For the tile, and as text a screen reader reads (the tile itself
 * is hidden from it).
 *
 * @param {(key: string) => string} t
 * @param {string} fileType
 * @returns {string}
 */
export function fileTypeLabelOf(t, fileType) {
  return t(FILE_TYPE_KEYS[Object.hasOwn(FILE_TYPE_KEYS, fileType) ? fileType : 'other']);
}

/**
 * Tile colours per file type, light and dark (frontend.md 1.13). Green and
 * orange text are one step darker than the others: `-700` on their `-100`
 * tile falls below 4.5:1.
 *
 * The hues are categorical (a file type, not a role), so no semantic token
 * fits them; they stay palette classes. The neutral tile of other types is
 * the subtle fill with its text token.
 */
const TILE_CLASSES = Object.freeze({
  pdf: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300', // palette-ok: categorical file-type colour; no semantic role fits
  word: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300', // palette-ok: categorical file-type colour; no semantic role fits
  excel: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300', // palette-ok: categorical file-type colour; no semantic role fits
  powerpoint: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300', // palette-ok: categorical file-type colour; no semantic role fits
  email: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300', // palette-ok: categorical file-type colour; no semantic role fits
  web: 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300', // palette-ok: categorical file-type colour; no semantic role fits
  image: 'bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300', // palette-ok: categorical file-type colour; no semantic role fits
  other: 'bg-subtle text-fg-secondary-strong'
});

/**
 * A small coloured tile with the file type (`PDF`, `DOC`, …). Decorative: the
 * row names the document by its title and says its type in text
 * ({@link fileTypeLabelOf}), so the tile is hidden from screen readers.
 *
 * The label is `text-xs` (12px, in `rem`, so it grows with the reader's font
 * size): no text of the client is smaller, even hidden from screen readers.
 * Both tiles keep their height (24 and 36 px) and grow sideways for a longer
 * label (German "DATEI"). The small tile is at least 32 px wide so the common
 * three-letter labels (PDF, DOC, XLS, …) give tiles of one width and the
 * titles next to them stay aligned.
 *
 * @param {Object} props
 * @param {string} props.fileType - One of the contract's `FILE_TYPES`; anything else reads as `other`.
 * @param {'sm'|'md'} [props.size='md']
 * @returns {JSX.Element}
 */
export default function FileTypeTile({ fileType, size = 'md' }) {
  const { t } = useBrowserTranslation();
  const type = Object.hasOwn(TILE_CLASSES, fileType) ? fileType : 'other';
  const box = size === 'sm' ? 'h-6 min-w-8 px-0.5' : 'h-9 min-w-9 px-0.5';
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded text-xs font-bold uppercase ${box} ${TILE_CLASSES[type]}`}
    >
      {fileTypeLabelOf(t, type)}
    </span>
  );
}
