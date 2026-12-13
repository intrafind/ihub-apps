// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Loads Office.js from this build when the admin chose the Bundled source.
 *
 * In every other mode the add-in HTML carries a classic `<script src=".../office.js">`
 * and `window.Office` exists before any module runs. In Bundled mode the server
 * replaces that tag with `window.__ihubOfficeJsBundled = true` (see
 * `server/utils/officeJsSource.js`), and this module imports the Outlook build
 * of `@microsoft/office-js` 2 instead. Vite puts it in its own chunk, so the
 * other modes never download it.
 *
 * Every add-in entry imports this module first. Its top-level `await` holds
 * back the modules imported after it, so `Office` is defined before any of
 * them runs, exactly as with the script tag.
 */
if (window.__ihubOfficeJsBundled && !window.Office) {
  // Office.js removes the history API; the HTML pages restore it after the
  // script tag, which in this mode has not loaded anything yet.
  const { replaceState, pushState } = window.history;
  try {
    const { Office } = await import('@microsoft/office-js/outlook');
    // The 2.x modules export `Office` instead of defining the global the
    // add-in code and the inline page scripts use.
    window.Office = Office;
  } catch (error) {
    console.error('[office] Bundled Office.js failed to load', error);
    window.__showOfficeError?.(
      'Office.js failed to load',
      'The Office JavaScript library bundled with iHub Apps could not be loaded. Reload the add-in or ask your administrator to check the Office.js source in the iHub Apps admin settings.',
      error instanceof Error ? error.stack || error.message : String(error)
    );
  } finally {
    window.history.replaceState = replaceState;
    window.history.pushState = pushState;
  }
}
