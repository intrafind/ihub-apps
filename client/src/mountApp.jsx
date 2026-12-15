// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

/**
 * Renders the app into `container`, for `<ihub-app>` (IhubAppElement.js).
 *
 * @param {HTMLElement} container
 * @param {Object} [options]
 * @param {'browser'|'hash'} [options.router] - See App.
 * @returns {() => void} unmounts the app
 */
export function mountApp(container, { router } = {}) {
  const root = ReactDOM.createRoot(container);
  root.render(
    <React.StrictMode>
      <App router={router} />
    </React.StrictMode>
  );
  return () => root.unmount();
}
