// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import { LINK_BUTTON_CLASS } from './buttonClasses';
import { PRIMARY_TINT_CLASS } from './toneClasses';
import { middleTruncatedPath } from '../format';

/** The note that filters were left out on a profile switch: amber-900 on amber-50, amber-100 on amber-900 at 30 % in dark mode. */
const SWITCH_NOTE_CLASS = 'bg-amber-50 text-amber-900 dark:bg-amber-900/30 dark:text-amber-100'; // palette-ok: no token has these pairs (bg-warning-subtle is amber-900 at 20 % in dark mode)

/** A filter chip's text and edge, on {@link PRIMARY_TINT_CLASS} (or on the surface, as in the search review). */
export const CHIP_TEXT_CLASS =
  'text-indigo-900 ring-indigo-200 dark:text-indigo-100 dark:ring-indigo-800'; // palette-ok: no token has primary-900/primary-100 text or a primary-200/primary-800 edge

/** The hover fill of a chip's remove button. */
const CHIP_REMOVE_HOVER_CLASS = 'hover:bg-indigo-100 dark:hover:bg-indigo-900'; // palette-ok: no token has primary-100 with an opaque primary-900 dark step (bg-primary-subtle-strong is primary-900 at 50 %)

/**
 * The i18n keys of the date presets the browser knows (E2 `presets`). Picked,
 * not literal, so `ifinder-browser-i18n.test.jsx` checks them.
 */
export const DATE_PRESET_KEYS = Object.freeze({
  '7d': 'ifinderBrowser.facets.date.7d',
  '30d': 'ifinderBrowser.facets.date.30d',
  '12m': 'ifinderBrowser.facets.date.12m'
});

/**
 * The label of a date preset; an unknown one reads as its id.
 *
 * @param {(key: string) => string} t
 * @param {string} preset
 * @returns {string}
 */
export function datePresetLabel(t, preset) {
  return DATE_PRESET_KEYS[preset] ? t(DATE_PRESET_KEYS[preset]) : preset;
}

/**
 * The value text of a date range without a preset (a saved search stores the
 * range only): "since 2025-01-01", "until 2025-12-31", "2025-01-01 – 2025-12-31".
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{from?: string, to?: string}} range
 * @returns {string}
 */
export function rangeLabelOf(t, { from, to } = {}) {
  if (from && to) return t('ifinderBrowser.chips.between', { from, to });
  if (from) return t('ifinderBrowser.chips.since', { from });
  if (to) return t('ifinderBrowser.chips.until', { to });
  return '';
}

/**
 * The text of a folder chip's path: "In: A › B", or, for an excluded folder,
 * "Not in: A › B".
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{exclude?: boolean}} chip
 * @param {string} path - The path as shown (whole or cut in the middle).
 * @returns {string}
 */
function folderTextOf(t, chip, path) {
  return chip.exclude
    ? t('ifinderBrowser.chips.notInFolder', { path })
    : t('ifinderBrowser.chips.inFolder', { path });
}

/**
 * The value text of a chip: the preset's label, a range, a folder path
 * ("In: A › B", excluded "Not in: A › B"), a value, or an excluded value
 * ("not PDF").
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{label: string, preset?: string, range?: Object, node?: string[], exclude?: boolean}} chip
 * @returns {string}
 */
export function chipValueOf(t, chip) {
  if (chip.preset) return datePresetLabel(t, chip.preset);
  if (chip.range) return rangeLabelOf(t, chip.range);
  if (chip.node) return folderTextOf(t, chip, chip.label);
  if (chip.exclude) return t('ifinderBrowser.chips.excluded', { value: chip.label });
  return chip.label;
}

/**
 * The text of a chip: "Dateityp: PDF", "Geändert: Last 30 days",
 * "Geändert: since 2025-01-01".
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{facet: string, label: string, preset?: string, range?: Object, node?: string[],
 *   exclude?: boolean}} chip
 * @param {(facetId: string) => string} facetLabelOf
 * @returns {string}
 */
export function chipLabelOf(t, chip, facetLabelOf) {
  return t('ifinderBrowser.chips.label', {
    facet: facetLabelOf(chip.facet),
    value: chipValueOf(t, chip)
  });
}

/**
 * What a chip shows. A folder chip shows its path cut in the middle, without
 * the facet ("In: SharePoint › … › Hosting", mockup s3); its full text
 * ({@link chipLabelOf}: facet and whole path) is its accessible name and its
 * tooltip. Every other chip shows its full text.
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{label: string, node?: string[], exclude?: boolean}} chip
 * @param {string} label - The chip's full text.
 * @returns {string}
 */
export function chipShortTextOf(t, chip, label) {
  if (!chip.node) return label;
  return folderTextOf(t, chip, middleTruncatedPath(chip.node));
}

/**
 * The active filters as chips, "Clear all", and the note after a profile
 * switch removed filters, with "Switch back" (frontend.md 1.2, 1.9).
 *
 * Focus after removing a chip goes to the next chip, else "Clear all", else
 * the query field (`onFocusQuery`). Facet and value labels are the server's
 * and render as text. A folder chip shows its path cut in the middle
 * ({@link chipShortTextOf}); the full path is in its accessible name.
 *
 * @param {Object} props
 * @param {Array<{facet: string, value?: string, label: string, preset?: string}>} props.chips
 * @param {(facetId: string) => string} props.facetLabelOf
 * @param {(chip: Object) => void} props.onRemove
 * @param {() => void} props.onClearAll
 * @param {{count: number, profileName: string}|null} props.switchNote
 * @param {() => void} props.onSwitchBack
 * @param {() => void} props.onFocusQuery
 * @returns {JSX.Element|null}
 */
export default function IFinderFilterChips({
  chips,
  facetLabelOf,
  onRemove,
  onClearAll,
  switchNote,
  onSwitchBack,
  onFocusQuery
}) {
  const { t } = useBrowserTranslation();
  const listRef = useRef(null);
  const clearRef = useRef(null);

  if (chips.length === 0 && !switchNote) return null;

  const remove = index => {
    onRemove(chips[index]);
    // After the render without it: the chip now at `index` is the next one.
    requestAnimationFrame(() => {
      const buttons = listRef.current?.querySelectorAll('button[data-chip]') ?? [];
      const next = buttons[Math.min(index, buttons.length - 1)];
      if (next) next.focus();
      else if (clearRef.current) clearRef.current.focus();
      else onFocusQuery();
    });
  };

  return (
    <div className="space-y-2 px-3 pb-2">
      {switchNote && (
        <p
          className={`flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm ${SWITCH_NOTE_CLASS}`}
        >
          <Icon name="information-circle" size="sm" aria-hidden="true" />
          <span>
            {t('ifinderBrowser.facets.removedOnSwitch', {
              count: switchNote.count,
              profile: switchNote.profileName
            })}
          </span>
          <button type="button" onClick={onSwitchBack} className={`underline ${LINK_BUTTON_CLASS}`}>
            {t('ifinderBrowser.facets.switchBack')}
          </button>
        </p>
      )}
      {chips.length > 0 && (
        <ul ref={listRef} className="flex flex-wrap items-center gap-2">
          {chips.map((chip, index) => {
            const label = chipLabelOf(t, chip, facetLabelOf);
            const shown = chipShortTextOf(t, chip, label);
            return (
              <li
                key={`${chip.facet}\u0000${chip.value ?? chip.preset ?? chip.label}`}
                className="max-w-full min-w-0"
              >
                <span
                  title={shown === label ? undefined : label}
                  className={`inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pr-1 pl-3 text-sm ring-1 ${PRIMARY_TINT_CLASS} ${CHIP_TEXT_CLASS}`}
                >
                  {shown === label ? (
                    label
                  ) : (
                    <>
                      <span aria-hidden="true" className="min-w-0 truncate">
                        {shown}
                      </span>
                      <span className="sr-only">{label}</span>
                    </>
                  )}
                  <button
                    type="button"
                    data-chip
                    onClick={() => remove(index)}
                    aria-label={t('ifinderBrowser.chips.remove', { label })}
                    className={`rounded-full p-0.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${CHIP_REMOVE_HOVER_CLASS}`}
                  >
                    <Icon name="x-mark" size="xs" aria-hidden="true" />
                  </button>
                </span>
              </li>
            );
          })}
          <li>
            <button
              ref={clearRef}
              type="button"
              onClick={() => {
                onClearAll();
                onFocusQuery();
              }}
              className={LINK_BUTTON_CLASS}
            >
              {t('ifinderBrowser.chips.clearAll')}
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}
