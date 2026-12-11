// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Feeds the `ihub.ui.theme` gauge: which look the UI shows (`intrafind` or
 * `classic`) and where its theme comes from. With it an operator sees how many
 * installs run the IntraFind look and how many keep their own colours, which
 * tells whether a change of the look reaches customers unaltered.
 *
 * Read from the config cache on every observation, so an admin save shows up
 * at the next export without a restart. No colour value or CSS leaves here:
 * only the two closed labels (see `uiThemeLabels` in metrics.js).
 *
 * @module telemetry/uiThemeObserver
 */

import configCache from '../configCache.js';
import { isFeatureEnabled } from '../featureRegistry.js';
import { LOOK_FEATURE_ID, resolveLook } from '../../shared/looks.js';
import { STOCK_THEME_VALUES, isCustomisedThemeValue } from '../../shared/theme/themeDefaults.js';
import { hasImportedTheme } from '../../shared/theme/importedTheme.js';
import { isSyncedTheme } from '../../shared/theme/ifinderThemeSync.js';
import { registerUiThemeObserver } from './metrics.js';

/**
 * Whether an admin changed the theme: a colour that is not the stock value, or
 * own CSS variables in light or dark mode.
 *
 * @param {Object} theme - `ui.json` `theme`
 * @returns {boolean}
 */
function hasCustomTheme(theme) {
  const dark = theme.darkMode && typeof theme.darkMode === 'object' ? theme.darkMode : {};
  const customColour = mode => values =>
    Object.keys(STOCK_THEME_VALUES[mode]).some(key =>
      isCustomisedThemeValue(mode, key, values?.[key])
    );
  const hasVariables = variables =>
    variables && typeof variables === 'object' && Object.keys(variables).length > 0;
  return (
    customColour('light')(theme) ||
    customColour('dark')(dark) ||
    hasVariables(theme.cssVariables) ||
    hasVariables(dark.cssVariables)
  );
}

/**
 * The look and theme source of a UI configuration.
 *
 * `imported` means an iFinder theme imported under Theme & styles
 * (`theme.imported` with at least one token); `synced` means those tokens
 * came from the iFinder theme sync (`theme.imported.source: 'ifinder-sync'`,
 * #4233). `host` is never reported here: the server cannot see a host page's
 * theme.
 *
 * @param {Object|null|undefined} uiConfig - `ui.json`
 * @param {Object} [features] - `features.json` with environment overrides
 * @returns {{look: 'intrafind'|'classic', source: 'default'|'custom'|'imported'|'synced'}}
 * @example
 * uiThemeState({ theme: { look: 'classic' } }, { intrafindLook: true });
 * // { look: 'classic', source: 'default' }
 */
export function uiThemeState(uiConfig, features = {}) {
  const theme = uiConfig?.theme && typeof uiConfig.theme === 'object' ? uiConfig.theme : {};
  const look = resolveLook(isFeatureEnabled(LOOK_FEATURE_ID, features), theme);
  let source = 'default';
  if (hasImportedTheme(theme)) source = isSyncedTheme(theme) ? 'synced' : 'imported';
  else if (hasCustomTheme(theme)) source = 'custom';
  return { look, source };
}

/**
 * Registers the gauge source. Called once when telemetry starts.
 * @returns {void}
 */
export function startUiThemeObserver() {
  registerUiThemeObserver(() =>
    uiThemeState(configCache.getUI?.()?.data, configCache.getFeatures?.() || {})
  );
}
