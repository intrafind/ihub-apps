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
 * @property {boolean} [exclude] - Terms facet: none of `values`; folder facet: nothing in
 *   `node` or below it. Set for a whole group by the exclude toggle of its header
 *   ({@link setGroupExclude}, plan S13, decision 2.4-16); a saved search keeps it.
 * @property {{from?: string, to?: string}} [range] - Date facet.
 * @property {string} [preset] - Date facet: the preset id the range was made from (`30d`).
 *   A saved search stores the range only, so an edited one has none.
 * @property {string[]} [node] - Folder facet: the path, levels as a list (S8 builds them; a
 *   saved search may hold one already).
 */

import { PATH_SEPARATOR } from './format';
import { FILTER_VALUES_MAX } from './config';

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
 * @param {{exclude?: boolean}} [options] - `exclude`: the value of an excluding filter (a
 *   saved search's; the facet panel only ticks including values).
 * @returns {BrowserFilter[]} A new list; the given one is not changed.
 */
export function toggleTermFilter(filters, facet, value, label = value, { exclude = false } = {}) {
  const index = filters.findIndex(
    filter => filter.facet === facet && filter.values && Boolean(filter.exclude) === exclude
  );
  if (index < 0) {
    const added = { facet, values: [value], labels: { [value]: label } };
    return [...filters, exclude ? { ...added, exclude: true } : added];
  }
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
 * The terms filter a facet group of the panel shows: the group's including
 * filter, else its excluding one, else `null`. One group either keeps or
 * leaves out its ticked values (plan decision 2.4-16); only a saved search
 * stored through the API can hold both for one facet, and the panel then
 * shows the including one (the excluding one is still a chip).
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @returns {BrowserFilter|null}
 */
export function termGroupFilterOf(filters, facet) {
  const terms = (filters ?? []).filter(filter => filter.facet === facet && filter.values);
  return terms.find(filter => !filter.exclude) ?? terms[0] ?? null;
}

/**
 * The mode a group is in before anything is ticked in it, by facet id: `true`
 * when the next tick (or chosen folder) is left out. The exclude toggle of a
 * group's header sets it (plan S13, decision 2.4-16); the search hook keeps it.
 *
 * @typedef {Object<string, boolean>} GroupModes
 */

/**
 * The folder filter of a tree facet, or `null`.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @returns {BrowserFilter|null}
 */
function folderFilterOf(filters, facet) {
  return (
    (filters ?? []).find(filter => filter.facet === facet && Array.isArray(filter.node)) ?? null
  );
}

/**
 * Whether a group (a terms or a folder facet) leaves out what is ticked in
 * it: the group's terms filter says so ({@link termGroupFilterOf}), else its
 * folder filter, else, while nothing is ticked, the mode its header toggle
 * set ({@link GroupModes}). This is the pressed state of the toggle.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {GroupModes} [modes]
 * @returns {boolean}
 *
 * @example
 * groupExcludesOf([], 'application.keyword', { 'application.keyword': true }); // true
 * groupExcludesOf([{ facet: 'application.keyword', values: ['PDF'] }], 'application.keyword',
 *   { 'application.keyword': true }); // false: the filter says include
 */
export function groupExcludesOf(filters, facet, modes = {}) {
  const terms = termGroupFilterOf(filters, facet);
  if (terms) return terms.exclude === true;
  const folder = folderFilterOf(filters, facet);
  if (folder) return folder.exclude === true;
  return modes?.[facet] === true;
}

/**
 * Whether anything is ticked in a group: a value of a terms facet or the
 * folder of a tree facet.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @returns {boolean}
 */
export function hasGroupFilter(filters, facet) {
  return (filters ?? []).some(
    filter => filter.facet === facet && (Boolean(filter.values) || Array.isArray(filter.node))
  );
}

/**
 * Tick or untick one value of a facet group, in the group's mode
 * ({@link groupExcludesOf}): a value ticked in an excluding group is left out
 * too, and so is the first value ticked in a group whose header toggle was
 * pressed before anything was ticked. Unticking the group's last value
 * removes its filter; the group's mode is then the caller's `modes`.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {string} value
 * @param {string} [label]
 * @param {GroupModes} [modes]
 * @returns {BrowserFilter[]} A new list; the given one is not changed.
 *
 * @example
 * toggleGroupValue([{ facet: 'application.keyword', values: ['PDF'], exclude: true }],
 *   'application.keyword', 'DOCX');
 * // [{ facet: 'application.keyword', values: ['PDF', 'DOCX'], labels: { DOCX: 'DOCX' }, exclude: true }]
 * toggleGroupValue([], 'application.keyword', 'PDF', 'PDF', { 'application.keyword': true });
 * // [{ facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' }, exclude: true }]
 */
export function toggleGroupValue(filters, facet, value, label = value, modes = {}) {
  return toggleTermFilter(filters, facet, value, label, {
    exclude: groupExcludesOf(filters, facet, modes)
  });
}

/**
 * The distinct values of every terms filter of a facet: what the group's one
 * filter would hold once its including and excluding filters are merged
 * ({@link setTermGroupExclude}).
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @returns {string[]}
 */
function groupValuesOf(filters, facet) {
  const terms = (filters ?? []).filter(filter => filter.facet === facet && filter.values);
  return [...new Set(terms.flatMap(filter => filter.values))];
}

/**
 * Whether a facet group's terms filters fit one filter: together they hold no
 * more than `max` distinct values (the server refuses more in one filter).
 * Only a facet with both an including and an excluding filter (a saved search
 * stored through the API) can fail this; one filter alone never holds more.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {number} [max=FILTER_VALUES_MAX]
 * @returns {boolean}
 *
 * @example
 * termGroupMergeFits([{ facet: 'a', values: ['x'] }, { facet: 'a', values: ['y'], exclude: true }], 'a', 1);
 * // false
 */
export function termGroupMergeFits(filters, facet, max = FILTER_VALUES_MAX) {
  return groupValuesOf(filters, facet).length <= max;
}

/**
 * The exclude toggle of a terms group's header (plan S13): the group's
 * terms filter keeps its ticked values and now includes or leaves them out.
 * The filter keeps its place in the list. Should the facet hold both an
 * including and an excluding filter (a saved search stored through the API),
 * they become one filter with the values of both, unless that one filter
 * would hold more than {@link FILTER_VALUES_MAX} values: then the list is
 * returned as it is ({@link termGroupMergeFits} tells the caller beforehand).
 * A facet without ticked values is left as it is.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {boolean} exclude
 * @returns {BrowserFilter[]} A new list; the given one is not changed (and is returned
 *   itself when nothing changes).
 *
 * @example
 * setTermGroupExclude([{ facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } }],
 *   'application.keyword', true);
 * // [{ facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' }, exclude: true }]
 */
export function setTermGroupExclude(filters, facet, exclude) {
  const isGroupTerms = filter => filter.facet === facet && Boolean(filter.values);
  const index = filters.findIndex(isGroupTerms);
  if (index < 0 || !termGroupMergeFits(filters, facet)) return filters;
  const terms = filters.filter(isGroupTerms);
  const values = groupValuesOf(filters, facet);
  const labels = Object.assign({}, ...terms.map(filter => filter.labels ?? {}));
  const merged = { facet, values, labels, ...(exclude ? { exclude: true } : {}) };
  return filters.flatMap((filter, position) => {
    if (position === index) return [merged];
    return isGroupTerms(filter) ? [] : [filter];
  });
}

/**
 * The exclude toggle of a group's header (plan S13, decision 2.4-16): the
 * group's terms filter ({@link setTermGroupExclude}, with its merge and its
 * limit) or its folder filter keeps what is ticked and now includes or leaves
 * it out. A group with nothing ticked is left as it is: its mode is the
 * caller's ({@link GroupModes}).
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet
 * @param {boolean} exclude
 * @returns {BrowserFilter[]} A new list; the given one is not changed (and is returned
 *   itself when nothing changes).
 *
 * @example
 * setGroupExclude([{ facet: 'navigationTree', node: ['SharePoint'] }], 'navigationTree', true);
 * // [{ facet: 'navigationTree', node: ['SharePoint'], exclude: true }]
 */
export function setGroupExclude(filters, facet, exclude) {
  const next = setTermGroupExclude(filters, facet, exclude);
  const folder = folderFilterOf(next, facet);
  if (!folder || (folder.exclude === true) === exclude) return next;
  return next.map(filter =>
    filter === folder
      ? { facet, node: [...folder.node], ...(exclude ? { exclude: true } : {}) }
      : filter
  );
}

/**
 * The facets of the filters that are fields added through "+ Add filter"
 * (plan S14): facets that are none of the profile's and that E8 lists, in the
 * order of the filters, each once. "Edit search" re-creates the added groups
 * of a saved search from them.
 *
 * @param {BrowserFilter[]} filters
 * @param {string[]} profileFacetIds - E2 `facets[].id`.
 * @param {Array<{id: string}>} addable - E8 `items`.
 * @returns {string[]}
 *
 * @example
 * addedFacetIdsOf([{ facet: 'creators.keyword', values: ['Doe'] }], ['application.keyword'],
 *   [{ id: 'creators.keyword', label: 'Author', kind: 'terms' }]);
 * // ['creators.keyword']
 */
export function addedFacetIdsOf(filters, profileFacetIds, addable) {
  const offered = new Set((addable ?? []).map(field => field.id));
  const own = new Set(profileFacetIds ?? []);
  const ids = (filters ?? [])
    .map(filter => filter.facet)
    .filter(facet => offered.has(facet) && !own.has(facet));
  return [...new Set(ids)];
}

/**
 * The added groups once the groups that hold a filter are all among them
 * (plan S14): `ids` as they are, then each id of `active` they lack. Beyond
 * `max` groups, groups without a filter go, the most recently added first,
 * so a group that holds a filter is never left out: a filter the screen does
 * not show would still be sent. Restoring filters (Cancel, "Switch back",
 * "Edit search") calls this.
 *
 * @param {string[]} ids - The added groups now, in the order they were added.
 * @param {string[]} active - The added fields that hold a filter ({@link addedFacetIdsOf}).
 * @param {number} max - At most this many groups (`ADDED_FILTERS_MAX`); more only when more
 *   than `max` hold a filter.
 * @returns {string[]} The groups to show, each once.
 *
 * @example
 * reconcileAddedIds(['a', 'b', 'c', 'd', 'e'], ['x'], 5);
 * // ['a', 'b', 'c', 'd', 'x']: the empty group added last made room for the filtered one
 */
export function reconcileAddedIds(ids, active, max) {
  const held = new Set(active);
  const next = [...new Set([...ids, ...active])];
  let excess = next.length - max;
  for (let index = next.length - 1; index >= 0 && excess > 0; index -= 1) {
    if (!held.has(next[index])) {
      next.splice(index, 1);
      excess -= 1;
    }
  }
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
 * Choose the folder of a tree facet, or none. A folder facet holds at most one
 * folder: the new one replaces the old. The path stays a list of levels (plan
 * 4.2); the browser never joins it into one string for the server.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} facet - The tree facet's id.
 * @param {string[]|null} node - The folder path, outermost level first; `null` or `[]` for none.
 * @param {{exclude?: boolean}} [options] - `exclude`: the folder is left out (the group's mode,
 *   {@link groupExcludesOf}).
 * @returns {BrowserFilter[]} A new list; the given one is not changed.
 *
 * @example
 * setTreeFilter([], 'navigationTree', ['SharePoint', 'Einkauf']);
 * // [{ facet: 'navigationTree', node: ['SharePoint', 'Einkauf'] }]
 * setTreeFilter([], 'navigationTree', ['SharePoint'], { exclude: true });
 * // [{ facet: 'navigationTree', node: ['SharePoint'], exclude: true }]
 */
export function setTreeFilter(filters, facet, node, { exclude = false } = {}) {
  const rest = filters.filter(filter => !(filter.facet === facet && filter.node));
  if (!Array.isArray(node) || node.length === 0) return rest;
  return [...rest, { facet, node: [...node], ...(exclude ? { exclude: true } : {}) }];
}

/**
 * The folder chosen in a tree facet, or `null`.
 *
 * @param {BrowserFilter[]} filters
 * @param {string|null} [facet] - The tree facet's id; any folder filter when left out.
 * @returns {string[]|null}
 */
export function folderNodeOf(filters, facet = null) {
  const found = (filters ?? []).find(
    filter => Array.isArray(filter.node) && (facet === null || filter.facet === facet)
  );
  return found ? found.node : null;
}

/**
 * Whether the folder chosen in a tree facet is excluded: the results lie
 * outside it ("37 documents outside Hosting"), not in it.
 *
 * @param {BrowserFilter[]} filters
 * @param {string|null} [facet] - The tree facet's id; any folder filter when left out.
 * @returns {boolean}
 */
export function folderExcludedOf(filters, facet = null) {
  const found = (filters ?? []).find(
    filter => Array.isArray(filter.node) && (facet === null || filter.facet === facet)
  );
  return found?.exclude === true;
}

/**
 * Remove one chip: a single value of a terms facet (an excluded one from its
 * excluding filter), or a whole date range or folder.
 *
 * @param {BrowserFilter[]} filters
 * @param {{facet: string, value?: string, exclude?: boolean}} chip
 * @returns {BrowserFilter[]}
 */
export function removeChip(filters, { facet, value, exclude = false }) {
  if (value === undefined) return filters.filter(filter => filter.facet !== facet);
  return toggleTermFilter(filters, facet, value, value, { exclude });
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
 * The chips of the active filters, one per terms value, one per date range
 * and one per folder, in the order the filters were set. An excluded value or
 * folder carries `exclude: true` ("not PDF", "Not in: A › B").
 *
 * @param {BrowserFilter[]} filters
 * @returns {Array<{facet: string, value?: string, label: string, preset?: string,
 *   range?: {from?: string, to?: string}, node?: string[], exclude?: boolean}>}
 */
export function chipsOf(filters) {
  return filters.flatMap(filter => {
    if (filter.values) {
      return filter.values.map(value => ({
        facet: filter.facet,
        value,
        label: filter.labels?.[value] ?? value,
        ...(filter.exclude ? { exclude: true } : {})
      }));
    }
    if (filter.node) {
      return [
        {
          facet: filter.facet,
          node: [...filter.node],
          label: filter.node.join(PATH_SEPARATOR),
          ...(filter.exclude ? { exclude: true } : {})
        }
      ];
    }
    return [
      {
        facet: filter.facet,
        preset: filter.preset,
        range: { ...filter.range },
        label: filter.preset ?? ''
      }
    ];
  });
}

/**
 * The browser's filters of a stored saved search (`ref.filters`, the wire
 * shape): each value labelled by itself, a range without a preset, a folder
 * path as it is. Anything that is not a filter is left out; the server
 * judges the rest when the browser searches with it.
 *
 * @param {unknown} filters - `ref.filters` of an `ifinder-query` item.
 * @returns {BrowserFilter[]}
 *
 * @example
 * browserFiltersOf([{ facet: 'application.keyword', values: ['PDF'] }]);
 * // [{ facet: 'application.keyword', values: ['PDF'], labels: { PDF: 'PDF' } }]
 */
export function browserFiltersOf(filters) {
  if (!Array.isArray(filters)) return [];
  return filters.flatMap(filter => {
    if (!filter || typeof filter.facet !== 'string') return [];
    if (Array.isArray(filter.values)) {
      const values = filter.values.filter(value => typeof value === 'string');
      if (values.length === 0) return [];
      return [
        {
          facet: filter.facet,
          values,
          labels: Object.fromEntries(values.map(value => [value, value])),
          ...(filter.exclude === true ? { exclude: true } : {})
        }
      ];
    }
    if (Array.isArray(filter.node)) {
      return [
        {
          facet: filter.facet,
          node: [...filter.node],
          ...(filter.exclude === true ? { exclude: true } : {})
        }
      ];
    }
    if (filter.range && typeof filter.range === 'object') {
      const range = {};
      if (typeof filter.range.from === 'string') range.from = filter.range.from;
      if (typeof filter.range.to === 'string') range.to = filter.range.to;
      return [{ facet: filter.facet, range }];
    }
    return [];
  });
}

/**
 * The `filters` of an E3 / E4 body (or of a saved search's `ref`):
 * `{ facet, values }` or `{ facet, node }` (each with `exclude: true` when set),
 * or `{ facet, range }`, nothing else.
 *
 * @param {BrowserFilter[]} filters
 * @param {string} [exceptFacet] - Leave this facet out (E4 counts a facet
 *   without its own filter: OR within a facet).
 * @returns {import('./contract').IFinderFilter[]}
 */
export function toWireFilters(filters, exceptFacet) {
  return filters
    .filter(filter => filter.facet !== exceptFacet)
    .map(filter => {
      if (filter.values) {
        return {
          facet: filter.facet,
          values: [...filter.values],
          ...(filter.exclude ? { exclude: true } : {})
        };
      }
      if (filter.node) {
        return {
          facet: filter.facet,
          node: [...filter.node],
          ...(filter.exclude ? { exclude: true } : {})
        };
      }
      return { facet: filter.facet, range: { ...filter.range } };
    });
}
