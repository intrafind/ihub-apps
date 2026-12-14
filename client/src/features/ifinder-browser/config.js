// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tunables of the iFinder browser (frontend.md 1.1). Each is a code constant,
 * not a setting: the plan allows one new admin setting for the whole feature
 * (D-9), and none of these is it.
 *
 * @module features/ifinder-browser/config
 */

/** Hits per page; the server caps `limit` at 50 (plan 4.5). */
export const PAGE_SIZE = 20;

/** "Load more" stops here: `offset + limit ≤ 1000` (plan decision 11). */
export const MAX_RESULTS = 1000;

/** Quiet time after a filter or sort change before the search runs; Enter runs at once. */
export const SEARCH_DEBOUNCE_MS = 300;

/** Quiet time after typing in a facet's value filter before E4 is asked. */
export const FACET_PREFIX_DEBOUNCE_MS = 200;

/** After this long a running search shows "Searching…" over the old hits. */
export const BUSY_TEXT_AFTER_MS = 400;

/** After this long a running search says iFinder is slow and offers Cancel. */
export const SLOW_AFTER_MS = 5000;

/** Most documents one selection holds: the batch cap of E5 (plan 4.5). */
export const SELECTION_CAP = 200;

/** A stored selection older than this is not offered again (plan decision 10). */
export const SELECTION_MAX_AGE_MS = 8 * 60 * 60 * 1000;

/** Largest serialized selection written to `sessionStorage`; a larger one is not stored. */
export const SELECTION_MAX_BYTES = 64 * 1024;

/** At most one `sessionStorage` write per this interval while the selection changes. */
export const SELECTION_WRITE_THROTTLE_MS = 500;

/** Prefix of the selection keys: `<prefix><userId>.<destinationKey>` (plan decision 10). */
export const SELECTION_KEY_PREFIX = 'ihub.ifinderBrowser.selection.v1.';

/** Rows a PageUp / PageDown moves when the list cannot measure its rows (jsdom, hidden). */
export const DEFAULT_PAGE_STEP = 10;

/** Facet values shown in the panel before "Show more". */
export const FACET_VALUES_SHOWN = 5;

/**
 * Most values one terms filter may hold: the server refuses more
 * (`IFINDER_MAX_FILTER_VALUES` in `server/validators/ifinderBrowserSchema.js`).
 * The exclude toggle of a group header does not merge a group's filters beyond it.
 */
export const FILTER_VALUES_MAX = 50;

/**
 * Most fields "+ Add filter" adds to one search (plan S14): the server refuses
 * a request with filters on more (`IFINDER_MAX_ADDED_FIELDS`, 400
 * `VALIDATION_FAILED` with `TOO_MANY_ADDED_FIELDS`).
 */
export const ADDED_FILTERS_MAX = 5;

/**
 * The presets of a date group added through "+ Add filter". E8 names no
 * presets, so an added date field offers the ones the server gives a date
 * facet of the standard set (`DATE_PRESETS` in `profileConfig.js`).
 */
export const ADDED_DATE_PRESETS = Object.freeze(['7d', '30d', '12m']);

/** Folder levels of a hit shown in the row and kept in memory for the selection. */
export const PATH_LEVELS_SHOWN = 3;

/**
 * Folder levels a chosen folder shows in full ("In: A › B › C"); a longer path
 * is cut in the middle ("In: A › … › D"), with the full path in the chip's
 * accessible name and tooltip.
 */
export const FOLDER_LEVELS_SHOWN = 3;

/**
 * Ctrl/Cmd+Enter (and its visible twin "Add now") adds up to this many
 * selected documents without the review step, when the review would show no
 * warning (frontend.md 1.8, plan S6c).
 */
export const FAST_PATH_MAX = 3;

/**
 * How the review offers "Keep this search" (product owner, O2, 2026-12-02):
 * `'link'` (release 1) shows the documents as the one card and a text button
 * below it; `'cards'` would show two equal radio cards (mockup s5, not built).
 * Either is offered only when the destination keeps searches (its `modes`
 * include `'search'`); "Keep this search instead" opens `SearchReview` (S7).
 */
export const REVIEW_SEARCH_CHOICE = 'link';
