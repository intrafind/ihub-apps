// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser's active filters and how they become the `filters` of an E3
 * request (plan 4.2). Pure functions; the search hook holds the list.
 *
 * A filter in the browser carries what the screen needs besides the wire
 * shape: the labels of the chosen values (for chips), the date preset (for
 * the radio and the chip). {@link toWireFilters} strips those, because the
 * server's schema is strict and would refuse an unknown member. Filters are
 * always structured; the browser never builds a query string (C15).
 *
 * @module features/ifinder-browser/filters
 */

/**
 * @typedef {Object} BrowserFilter
 * @property {string} facet - The facet id (E2 `facets[].id`).
 * @property {string[]} [values] - Terms facet: OR within the facet.
 * @property {Object<string, string>} [labels] - Terms facet: the label of each value.
 * @property {{from?: string, to?: string}} [range] - Date facet.
 * @property {string} [preset] - Date facet: the preset id the range was made from (`30d`).
 */

/** A preset id: a number and a unit, days, months or years (`7d`, `30d`, `12m`, `1y`). */
const PRESET = /^(\d{1,3})([dmy])$/;

/** `YYYY-MM-DD` of a local date. */
function isoDay(date) {
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Whether the browser can turn a date preset id into a range.
 *
 * @param {string} preset
 * @returns {boolean}
 */
export function isKnownDatePreset(preset) {
  return typeof preset === 'string' && PRESET.test(preset);
}

/**
 * The range of a date preset, open at the end: `30d` on 2026-12-03 is
 * `{ from: '2026-11-03' }`. Months and years end on the last day of a shorter
 * month: `1m` on 2026-03-31 is `{ from: '2026-02-28' }`.
 *
 * @param {string} preset - E2 `presets[]` entry.
 * @param {Date} [now]
 * @returns {{from: string}|null} `null` for a preset the browser does not know.
 */
export function datePresetRange(preset, now = new Date()) {
  const match = PRESET.exec(preset ?? '');
  if (!match) return null;
  const amount = Number.parseInt(match[1], 10);
  if (match[2] === 'd') {
    return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - amount)) };
  }
  const months = match[2] === 'm' ? amount : amount * 12;
  // Day 0 of the month after the target month is the target month's last day:
  // 31 March minus 1 month is 28 (or 29) February, not 3 March.
  const lastDay = new Date(now.getFullYear(), now.getMonth() - months + 1, 0).getDate();
  const day = Math.min(now.getDate(), lastDay);
  return { from: isoDay(new Date(now.getFullYear(), now.getMonth() - months, day)) };
}

/**
 * Tick or untick one value of a terms facet.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {string} value
 * @param {string} [label]
 * @returns {BrowserFilter[]} A new list; the given one is not changed.
 */
export function toggleTermFilter(filters, facet, value, label = value) {
  const index = filters.findIndex(filter => filter.facet === facet && filter.values);
  if (index < 0) return [...filters, { facet, values: [value], labels: { [value]: label } }];
  const current = filters[index];
  const has = current.values.includes(value);
  const values = has ? current.values.filter(entry => entry !== value) : [...current.values, value];
  const labels = { ...current.labels, [value]: label };
  if (has) delete labels[value];
  const next = [...filters];
  if (values.length === 0) next.splice(index, 1);
  else next[index] = { ...current, values, labels };
  return next;
}

/**
 * Set or remove the range of a date facet from a preset.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {string|null} preset - `null` for "Any time".
 * @param {Date} [now]
 * @returns {BrowserFilter[]}
 */
export function setDateFilter(filters, facet, preset, now) {
  const rest = filters.filter(filter => !(filter.facet === facet && filter.range));
  const range = preset ? datePresetRange(preset, now) : null;
  return range ? [...rest, { facet, range, preset }] : rest;
}

/**
 * Remove one chip: a single value of a terms facet, or a whole date range.
 *
 * @param {BrowserFilter[]} filters
 * @param {{facet: string, value?: string}} chip
 * @returns {BrowserFilter[]}
 */
export function removeChip(filters, { facet, value }) {
  if (value === undefined) return filters.filter(filter => filter.facet !== facet);
  return toggleTermFilter(filters, facet, value);
}

/**
 * The shape of a filter: `values` (terms), `range` (date) or `node` (folder).
 *
 * @param {BrowserFilter} filter
 * @returns {'values'|'range'|'node'|null}
 */
function shapeOf(filter) {
  if (filter.values) return 'values';
  if (filter.range) return 'range';
  if (filter.node) return 'node';
  return null;
}

/**
 * Remove every filter on the facet of `target` that has its shape: a terms
 * filter takes all its values with it, a date filter its range. The remedy of
 * `FACET_KIND_MISMATCH` (plan 4.4): a filter whose shape no longer fits its
 * facet, say a saved search's values on a facet the profile now treats as a
 * date, is taken out; filters of another facet or shape stay.
 *
 * @param {BrowserFilter[]} filters
 * @param {BrowserFilter} target - The filter the server named, as it was sent.
 * @returns {BrowserFilter[]} A new list; the given one is not changed.
 *
 * @example
 * removeFilterLike(
 *   [{ facet: 'modificationDate', values: ['2024'] }, { facet: 'author', values: ['Ada'] }],
 *   { facet: 'modificationDate', values: ['2024'] }
 * ); // [{ facet: 'author', values: ['Ada'] }]
 */
export function removeFilterLike(filters, target) {
  const shape = shapeOf(target);
  return filters.filter(filter => !(filter.facet === target.facet && shapeOf(filter) === shape));
}

/**
 * The chips of the active filters, one per terms value and one per date
 * range, in the order the filters were set.
 *
 * @param {BrowserFilter[]} filters
 * @returns {Array<{facet: string, value?: string, label: string, preset?: string}>}
 */
export function chipsOf(filters) {
  return filters.flatMap(filter =>
    filter.values
      ? filter.values.map(value => ({
          facet: filter.facet,
          value,
          label: filter.labels?.[value] ?? value
        }))
      : [{ facet: filter.facet, preset: filter.preset, label: filter.preset ?? '' }]
  );
}

/**
 * The `filters` of an E3 / E4 body: `{ facet, values }` or `{ facet, range }`,
 * nothing else.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} [exceptFacet] - Leave this facet out (E4 counts a facet
 *   without its own filter: OR within a facet).
 * @returns {import('./contract').IFinderFilter[]}
 */
export function toWireFilters(filters, exceptFacet) {
  return filters
    .filter(filter => filter.facet !== exceptFacet)
    .map(filter =>
      filter.values
        ? { facet: filter.facet, values: [...filter.values] }
        : { facet: filter.facet, range: { ...filter.range } }
    );
}
