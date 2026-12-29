// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a planned connection of a switch-over leads. The address comes from
 * the export, so an admin sees it before a stored credential is sent there.
 *
 * @module services/switchOver/connections
 */

/** The address iHub calls: the runner takes the first server of the document by itself. */
export function connectionUrl({ mcp, openapi }) {
  const server = openapi?.document?.servers?.[0]?.url;
  return mcp?.url || openapi?.baseUrl || (typeof server === 'string' ? server : null);
}

/** Its host with the port, as a browser would call it; `null` when the address is none. */
export function connectionHost(integration) {
  try {
    return new URL(connectionUrl(integration)).host || null;
  } catch {
    return null;
  }
}
