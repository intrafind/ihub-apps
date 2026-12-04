// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The button looks of the iFinder browser, in one place so every button of a
 * kind looks and behaves the same in light and dark mode (frontend.md 1.13).
 * Each string carries the colours, the disabled look and the 44 px touch
 * target (`pointer-coarse:min-h-11`); the caller adds padding and layout.
 *
 * The primary button keeps `bg-indigo-600` in dark mode too: white text on
 * `indigo-500` falls below 4.5:1, on `indigo-600` it does not.
 *
 * @module features/ifinder-browser/components/buttonClasses
 */

/** A filled button: Search, Try again, Restore, Review and add, Select in the preview. */
export const PRIMARY_BUTTON_CLASS =
  'rounded-md bg-indigo-600 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:outline-none disabled:opacity-60 pointer-coarse:min-h-11 dark:hover:bg-indigo-700 dark:focus-visible:ring-offset-gray-800';

/** An outlined button: Filters (n), Load more, Select all shown, Show document, Upload files instead. */
export const SECONDARY_BUTTON_CLASS =
  'rounded-md border border-gray-500 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-60 pointer-coarse:min-h-11 dark:border-gray-400 dark:text-gray-100 dark:hover:bg-gray-700';

/** A text button that reads like a link: View, Clear, Undo, Show more, Reset, Cancel. */
export const LINK_BUTTON_CLASS =
  'rounded text-sm font-medium text-indigo-700 hover:underline disabled:opacity-60 pointer-coarse:min-h-11 dark:text-indigo-300';
