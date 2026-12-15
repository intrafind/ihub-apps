// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { PortalContainerProvider } from './shared/contexts/PortalContainerContext';

/**
 * Renders the app into `container`, for `<ihub-app>` (IhubAppElement.js).
 *
 * @param {HTMLElement} container
 * @param {Object} [options]
 * @param {'browser'|'hash'} [options.router] - See App.
 * @param {HTMLElement} [options.portalContainer] - Where dialogs and menus
 *   render (PortalContainerContext); `document.body` when not given.
 * @returns {() => void} unmounts the app
 */
export function mountApp(container, { router, portalContainer } = {}) {
  const root = ReactDOM.createRoot(container);
  const app = <App router={router} />;
  root.render(
    <React.StrictMode>
      {portalContainer ? (
        <PortalContainerProvider container={portalContainer}>{app}</PortalContainerProvider>
      ) : (
        app
      )}
    </React.StrictMode>
  );
  return () => root.unmount();
}
