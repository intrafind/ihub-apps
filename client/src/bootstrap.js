// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { installUnsavedChangesPopGate } from './features/admin/hooks/useUnsavedChanges';
// Import the i18n instance before rendering the app
import { i18nService } from './i18n/i18n';
import { exposeCacheForDebugging } from './utils/cache';
import { purgeLegacyChatCopies } from './features/chat/utils/chatMessagesStorage';
import { applySavedTheme } from './utils/embedBootstrap';

/**
 * What the app needs before its first render, wherever it runs: on iHub's own
 * page (index.jsx) and as `<ihub-app api-base>` in a host page
 * (embed/embedApp.jsx). Call it once per page.
 *
 * @returns {Promise<void>} resolves when the app can render
 */
export function bootstrapApp() {
  // Open every route in the saved light/dark theme before the first render (the inline script in
  // index.html has usually done this already; this also covers embed mode, which it skips).
  applySavedTheme();

  // Dev builds put the API cache on `window.appCache` for devtools inspection.
  if (import.meta.env.DEV) {
    exposeCacheForDebugging();
  }

  // Chats are stored server-side; a tab open across the upgrade may still hold
  // the transcripts an earlier version kept in sessionStorage.
  purgeLegacyChatCopies();

  // The translations come from the API rather than the bundle, so hold the first
  // render until they arrive (bounded by a timeout) to avoid a flash of untranslated text.
  return i18nService.whenReady().then(() => {
    // Before the router mounts: see installUnsavedChangesPopGate.
    installUnsavedChangesPopGate();
  });
}
