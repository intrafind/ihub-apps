// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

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

/** Tile colours per file type, light and dark (frontend.md 1.13). */
const TILE_CLASSES = Object.freeze({
  pdf: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  word: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  excel: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  powerpoint: 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
  email: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
  web: 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300',
  image: 'bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300',
  other: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200'
});

/**
 * A small coloured tile with the file type (`PDF`, `DOC`, …). Decorative: the
 * row names the document by its title, so the tile is hidden from screen
 * readers.
 *
 * @param {Object} props
 * @param {string} props.fileType - One of the contract's `FILE_TYPES`; anything else reads as `other`.
 * @param {'sm'|'md'} [props.size='md']
 * @returns {JSX.Element}
 */
export default function FileTypeTile({ fileType, size = 'md' }) {
  const { t } = useTranslation();
  const type = TILE_CLASSES[fileType] ? fileType : 'other';
  const box = size === 'sm' ? 'h-6 w-6 text-[8px]' : 'h-9 w-9 text-[10px]';
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded font-bold uppercase ${box} ${TILE_CLASSES[type]}`}
    >
      {t(FILE_TYPE_KEYS[type])}
    </span>
  );
}
