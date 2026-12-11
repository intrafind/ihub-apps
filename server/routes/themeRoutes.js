// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Theme CSS Route
 *
 * GET /api/theme.css turns the `theme` section of `ui.json` into CSS custom
 * properties that the client token layer (`client/src/styles/tokens.css`)
 * reads. Docs: docs/ui.md (theme) and docs/design-tokens.md.
 *
 * The CSS itself is built by `generateThemeCSS()` in shared/theme/themeCss.js
 * (also used by the Style Editor's preview): only values an admin changed and
 * that are valid colours, the derived primary ramp, and `cssVariables`. The
 * derived shares are sized for the resolved look (`resolveLook`).
 *
 * Specificity layers, so the order of the stylesheets no longer matters:
 *
 *   (0,1,0) token defaults in tokens.css        `:root`, `[data-theme='dark']`
 *   (0,1,1) admin theme from ui.json (here)      `html:root`, `html[data-theme="dark"]`
 *   (0,2,0) host theme bridge (reserved)         `:root[data-host-theme]`
 *   (0,3,1) theme.cssVariables escape hatch      `html:root:root:not([data-theme="dark"])`,
 *                                                `html:root:root[data-theme="dark"]`
 *
 * An imported iFinder theme (`theme.imported.tokens`, #4222) joins the admin
 * layer (`shared/theme/importedTheme.js`): tokens with a `theme.*` colour of
 * their own count as that colour unless the admin changed it (so an imported
 * primary feeds the ramp and dark mode like a customised `primaryColor`), the
 * font and radius apply in every mode, and the other tokens in light mode only
 * (`IMPORTED_LIGHT_SELECTOR`, also (0,1,1)). Order, weakest first: look →
 * imported tokens → `theme.*` colours an admin changed → `cssVariables`.
 *
 * The custom CSS (`customStyles.css`) is not part of this stylesheet: the
 * client injects it as the last <style> in <head> on every surface.
 */

import crypto from 'node:crypto';
import configCache from '../configCache.js';
import { buildServerPath } from '../utils/basePath.js';
import logger from '../utils/logger.js';
import { isFeatureEnabled } from '../featureRegistry.js';
import { LOOK_FEATURE_ID, resolveLook } from '../../shared/looks.js';
import { STOCK_THEME_VALUES } from '../../shared/theme/themeDefaults.js';
import {
  CSS_VARIABLE_SELECTORS,
  IMPORTED_LIGHT_SELECTOR,
  THEME_SELECTORS,
  generateThemeCSS,
  getDefaultThemeCSS
} from '../../shared/theme/themeCss.js';

export {
  STOCK_THEME_VALUES,
  CSS_VARIABLE_SELECTORS,
  IMPORTED_LIGHT_SELECTOR,
  THEME_SELECTORS,
  generateThemeCSS,
  getDefaultThemeCSS
};

/**
 * Generate the ETag from the served CSS, so it changes exactly when the
 * response does (a stock value edit that changes nothing keeps it).
 * @param {string} css - The generated CSS
 * @returns {string} ETag value
 */
function generateETag(css) {
  const content = String(css);
  const hash = crypto.createHash('sha256').update(content).digest('hex').substring(0, 16);
  return `"theme-${hash}"`;
}

/**
 * Register theme routes
 * @param {Express} app - Express application instance
 */
export default function registerThemeRoutes(app) {
  /**
   * GET /api/theme.css
   * Returns dynamically generated CSS based on theme configuration
   */
  app.get(buildServerPath('/api/theme.css'), (req, res) => {
    try {
      // Get UI configuration
      const uiConfig = configCache.getUI();
      const theme = uiConfig?.data?.theme || {};

      // Only the variables: the custom CSS (`customStyles.css`) reaches the
      // page through one channel, a <style> the client appends last in <head>
      // (client/src/shared/theme/useThemeStyles.js), where its own @import
      // rules work and it wins over the app CSS.
      // An imported iFinder theme applies only while the IntraFind look switch
      // is on, like the import UI that shows and removes it. The CSS is sized
      // for the look the page shows, as index.html and /api/configs/ui resolve
      // it (shared/looks.js); the ETag below follows the CSS.
      const lookSwitchOn = isFeatureEnabled(LOOK_FEATURE_ID, configCache.getFeatures?.() || {});
      const look = resolveLook(lookSwitchOn, theme);
      const fullCSS = generateThemeCSS(theme, { look, importEnabled: lookSwitchOn });

      // Generate ETag for caching
      const etag = generateETag(fullCSS);

      // Check If-None-Match header
      const ifNoneMatch = req.get('If-None-Match');
      if (ifNoneMatch === etag) {
        return res.status(304).end();
      }

      // Set response headers
      res.set({
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache, must-revalidate',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff'
      });

      res.send(fullCSS);
    } catch (error) {
      logger.error('Error generating theme CSS', { component: 'Theme', error });

      // Return default CSS on error
      res.set({
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.send(getDefaultThemeCSS());
    }
  });
}
