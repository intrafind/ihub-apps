// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// App (through mountApp) before App.css, so App.css comes later in the cascade.
import { mountApp } from './mountApp';
import './App.css';
import { bootstrapApp } from './bootstrap';
import { defineIhubAppElement } from './IhubAppElement';
import { startHostThemeBridge } from './features/embed/hostThemeBridge';
import { fetchPlatformConfig } from './api';

// iHub inside a host such as iFinder (`hostTheme=1` in the frame URL): take the host's colours.
// Does nothing on a page that is not such an embed.
void startHostThemeBridge({
  loadSettings: async () => (await fetchPlatformConfig())?.hostTheme
});

bootstrapApp().then(() => {
  // Renders the app into the <ihub-app> of index.html (and any added later).
  defineIhubAppElement({ load: async () => mountApp });
});
