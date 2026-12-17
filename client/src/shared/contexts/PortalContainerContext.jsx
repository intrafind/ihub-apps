// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use } from 'react';

/**
 * Where dialogs, drawers and menus render their portals: `document.body` on
 * iHub's own pages, the `<ihub-app>` element in a host page (mountApp.jsx).
 * The package's CSS only matches inside that element
 * (vite-plugins/postcss-scope-to-element.js), so a portal on the host's
 * `<body>` would be unstyled. The overlays use `position: fixed`, so they still
 * cover the whole viewport from inside the element.
 */
const PortalContainerContext = createContext(null);

/**
 * @param {Object} props
 * @param {HTMLElement} props.container
 * @param {React.ReactNode} props.children
 */
export function PortalContainerProvider({ container, children }) {
  return <PortalContainerContext value={container}>{children}</PortalContainerContext>;
}

/**
 * @returns {HTMLElement} the element portals render into
 * @example
 * const portalContainer = usePortalContainer();
 * return createPortal(<Dialog />, portalContainer);
 */
export function usePortalContainer() {
  return use(PortalContainerContext) ?? (typeof document === 'undefined' ? null : document.body);
}
