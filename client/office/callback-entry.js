// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/* global Office */
// First import: in Bundled mode it defines `Office` before the code below runs.
import './officeJsBundled.js';

// The sign-in dialog lands here after the identity provider redirects back;
// hand the URL with the authorization code to the task pane that opened it.
Office.onReady(() => {
  try {
    Office.context.ui.messageParent(window.location.href);
  } catch {
    document.getElementById('status').textContent =
      'Could not return to the add-in. Close this window and try again.';
  }
});
