// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The form of the investigation settings on Admin → Features: from what is stored to what the
 * fields show, and back to the merge patch of what changed.
 *
 * @module features/admin/utils/investigationSettings
 */

import {
  INVESTIGATION_SETTING_RANGES,
  investigationSettings
} from '../../../../../shared/investigationSettings.js';

/** The ID of a setting's field. */
export const investigationFieldId = key => `investigation-settings-${key}`;

/**
 * @param {Object} platform - platform.json as the admin API returns it
 * @returns {Object} The settings in force, the numbers as text. A stored number the server does not
 *   accept shows as it is stored, not as the default in force: the server checks the whole section,
 *   so it has to be corrected before anything else can be saved.
 */
export function investigationForm(platform) {
  const settings = investigationSettings(platform);
  // As JSON, so that the text "180" stays different from the number 180.
  const numbers = Object.keys(INVESTIGATION_SETTING_RANGES).map(key => {
    const { [key]: value = settings[key] } = platform?.investigations || {};
    return [key, JSON.stringify(value)];
  });
  return {
    ...settings,
    ...Object.fromEntries(numbers),
    conflictModelId: settings.conflictModelId || ''
  };
}

/** Whether the server accepts what was typed for a number. */
export function isValidInvestigationNumber(key, text) {
  const { min, max } = INVESTIGATION_SETTING_RANGES[key];
  return /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max;
}

/** The settings that differ from the stored ones. */
export const changedInvestigationKeys = (form, saved) =>
  Object.keys(form).filter(key => form[key] !== saved[key]);

/**
 * The merge patch for some of the settings. `null` removes the second model.
 *
 * @param {Object} form
 * @param {string[]} keys
 * @returns {Object}
 */
export function investigationPatch(form, keys) {
  const valueOf = key => {
    if (key in INVESTIGATION_SETTING_RANGES) return Number(form[key]);
    return key === 'conflictModelId' ? form[key] || null : form[key];
  };
  return Object.fromEntries(keys.map(key => [key, valueOf(key)]));
}
