// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installUnsavedChangesPopGate } from './features/admin/hooks/useUnsavedChanges';
import './App.css';
// Import the i18n instance before rendering the app
import { i18nService } from './i18n/i18n';
import { exposeCacheForDebugging } from './utils/cache';
import { purgeLegacyChatCopies } from './features/chat/utils/chatMessagesStorage';
import { applySavedTheme } from './utils/embedBootstrap';
import { startHostThemeBridge } from './features/embed/hostThemeBridge';
import { fetchPlatformConfig } from './api';

// Open every route in the saved light/dark theme before the first render (the inline script in
// index.html has usually done this already; this also covers embed mode, which it skips).
applySavedTheme();

// iHub inside a host such as iFinder (`hostTheme=1` in the frame URL): take the host's colours.
// Does nothing on a page that is not such an embed.
void startHostThemeBridge({
  loadSettings: async () => (await fetchPlatformConfig())?.hostTheme
});

// Dev builds put the API cache on `window.appCache` for devtools inspection.
if (import.meta.env.DEV) {
  exposeCacheForDebugging();
}

// Chats are stored server-side; a tab open across the upgrade may still hold
// the transcripts an earlier version kept in sessionStorage.
purgeLegacyChatCopies();

// The translations come from the API rather than the bundle, so hold the first
// render until they arrive (bounded by a timeout) to avoid a flash of untranslated text.
i18nService.whenReady().then(() => {
  // Before the router mounts: see installUnsavedChangesPopGate.
  installUnsavedChangesPopGate();
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
