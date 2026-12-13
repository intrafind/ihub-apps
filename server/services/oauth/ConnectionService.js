// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * OAuth connections — "who is connected to what".
 *
 * A **connection** is a grant: user U allowed client C scopes S on date D.
 * That, not the client record, is the unit an administrator and a user
 * actually need. A client record answers "what software exists"; it cannot
 * answer "who gave it access", and since CIMD clients have no record at all it
 * never will.
 *
 * Nothing new is stored. The data is already in two places and this service is
 * the read model over them (plus the client store, read only to name grants
 * that predate the display snapshots — see {@link clientNameLookup}):
 *
 *   - `contents/data/oauth-consent.json` — one entry per `clientId:userId`,
 *     carrying scopes, grant date and (since the connections work) display
 *     snapshots of the client and the user.
 *   - `contents/data/oauth-refresh-tokens.json` — the live credentials for the
 *     same pair.
 *
 * Revoking a connection therefore means both: delete the consent entry so the
 * next authorization asks again, and revoke the refresh tokens so the client
 * cannot keep minting access tokens in the meantime.
 *
 * @module services/oauth/ConnectionService
 */
import { limitFrom, pageOfList } from '../../utils/pagination.js';
import { listConsents, revokeConsent, revokeConsentsForUser } from '../../utils/consentStore.js';
import {
  listRefreshTokenUserIds,
  revokeRefreshTokensFor,
  revokeRefreshTokensForUser
} from '../../utils/refreshTokenStore.js';
import { loadOAuthClients } from '../../utils/oauthClientManager.js';
import { oauthClientsFile } from '../../utils/contentsPath.js';
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { userLogFields } from '../../telemetry/identity.js';

/**
 * A lookup of a stored client's display name, for consent entries written
 * before the display snapshots existed.
 *
 * Such an entry carries only the client id, which for a dynamically registered
 * client reads like `client_claude_code_ihub_1eef9d16`. The client's own record
 * usually still exists and has the name the user saw on the consent screen.
 * The store is read lazily — at most once per listing, and only when an entry
 * actually lacks its snapshot — so the common case joins nothing. A CIMD client
 * has no record, and a deleted one no longer does; both keep their client id.
 *
 * @returns {(clientId: string) => string} Name of the client, or '' if unknown
 */
function clientNameLookup() {
  let clients = null;
  return clientId => {
    if (!clients) {
      try {
        const platform = configCache.getPlatform() || {};
        clients = loadOAuthClients(oauthClientsFile(platform.oauth)).clients || {};
      } catch (error) {
        logger.warn('Could not read OAuth clients to name connections', {
          component: 'ConnectionService',
          error
        });
        clients = {};
      }
    }
    return clients[clientId]?.name || '';
  };
}

/**
 * Shape one consent entry as a connection for the API and the UI.
 *
 * @param {Object} entry - Consent store entry
 * @param {(clientId: string) => string} clientName - Fallback name lookup for
 *   entries without a display snapshot
 * @returns {Object} Connection record
 */
function toConnection(entry, clientName) {
  return {
    clientId: entry.clientId,
    userId: entry.userId,
    clientName: entry.clientName || clientName(entry.clientId) || entry.clientId,
    clientHost: entry.clientHost || '',
    clientKind: entry.clientKind || 'stored',
    userName: entry.userName || entry.userId,
    userEmail: entry.userEmail || '',
    scopes: Array.isArray(entry.scopes) ? entry.scopes : [],
    grantedAt: entry.grantedAt || null,
    expiresAt: entry.expiresAt || null,
    lastUsedAt: entry.lastUsedAt || null
  };
}

/**
 * Every connection belonging to one user.
 *
 * @param {string} userId - User subject identifier
 * @returns {Array<Object>} The user's connections, newest grant first
 */
export function listConnectionsForUser(userId) {
  if (!userId) return [];
  const clientName = clientNameLookup();
  return listConsents({ userId }).map(entry => toConnection(entry, clientName));
}

/**
 * Connections across all users, filtered and paged.
 *
 * Paging happens in memory: the consent store is a single JSON file holding
 * one entry per live grant, so it is already fully read to answer any query.
 *
 * @param {Object} [options]
 * @param {string} [options.clientId] - Only this client
 * @param {string} [options.userId] - Only this user
 * @param {string} [options.host] - Only clients seen on this hostname
 * @param {number} [options.limit=50] - Entries per page, at most 500
 * @param {string} [options.cursor] - The `nextCursor` of the previous page
 * @returns {{items: Array<Object>, nextCursor: string|null, total: number}}
 */
export function listConnections({ clientId, userId, host, limit, cursor } = {}) {
  const clientName = clientNameLookup();
  const all = listConsents({ clientId, userId, host }).map(entry =>
    toConnection(entry, clientName)
  );
  return {
    ...pageOfList(all, { limit: limitFrom(limit, { fallback: 50, max: 500 }), cursor }),
    total: all.length
  };
}

/**
 * How many connections each client has, keyed by client ID.
 *
 * @returns {Record<string, number>} Connection count per client
 */
export function countByClient() {
  const counts = {};
  for (const entry of listConsents()) {
    counts[entry.clientId] = (counts[entry.clientId] || 0) + 1;
  }
  return counts;
}

/**
 * The CIMD clients that have actually been connected to, one row per host.
 *
 * A CIMD client is not stored anywhere, so the admin client list would show
 * nothing at all for the clients most users are connected through. Deriving
 * the rows from the connections is what puts them back on the page — as
 * read-only entries, because there is nothing to edit.
 *
 * @returns {Array<{clientId: string, host: string, name: string, connectionCount: number,
 *   lastUsedAt: string|null, firstGrantedAt: string|null}>} One entry per distinct CIMD client
 */
export function listSeenCimdClients() {
  const byClient = new Map();

  for (const entry of listConsents()) {
    if (entry.clientKind !== 'cimd') continue;

    const existing = byClient.get(entry.clientId);
    if (existing) {
      existing.connectionCount += 1;
      if (entry.lastUsedAt && (!existing.lastUsedAt || entry.lastUsedAt > existing.lastUsedAt)) {
        existing.lastUsedAt = entry.lastUsedAt;
      }
      // The earliest grant is the closest thing to "first seen" for a client
      // discovered before discovery records existed, which is what the
      // grandfathering migration stamps.
      if (
        entry.grantedAt &&
        (!existing.firstGrantedAt || entry.grantedAt < existing.firstGrantedAt)
      ) {
        existing.firstGrantedAt = entry.grantedAt;
      }
      continue;
    }

    byClient.set(entry.clientId, {
      clientId: entry.clientId,
      host: entry.clientHost || '',
      name: entry.clientName || entry.clientId,
      connectionCount: 1,
      lastUsedAt: entry.lastUsedAt || null,
      firstGrantedAt: entry.grantedAt || null
    });
  }

  return [...byClient.values()].sort((a, b) => b.connectionCount - a.connectionCount);
}

/**
 * Disconnect one client from one user.
 *
 * Both halves matter. Deleting the consent alone only restores the consent
 * screen on the *next* authorization, while the client's refresh token would
 * go on minting access tokens for up to `refreshTokenExpirationDays`. Access
 * tokens already issued are stateless and cannot be recalled — they expire
 * within the client's `tokenExpirationMinutes`, which is what the UI tells the
 * user.
 *
 * @param {string} clientId - OAuth client identifier
 * @param {string} userId - User subject identifier
 * @returns {Promise<{revoked: boolean, refreshTokensRevoked: number}>}
 */
export async function revokeConnection(clientId, userId) {
  const consentRevoked = await revokeConsent(clientId, userId);
  const refreshTokensRevoked = await revokeRefreshTokensFor(clientId, userId);

  logger.info('[OAuth] Connection revoked', {
    component: 'ConnectionService',
    clientId,
    ...userLogFields(userId, 'account'),
    consentRevoked,
    refreshTokensRevoked
  });

  // A connection whose consent had already lapsed but whose refresh token was
  // still live is still a connection that was revoked.
  return { revoked: consentRevoked || refreshTokensRevoked > 0, refreshTokensRevoked };
}

/**
 * Disconnect every user from one client, in one action.
 *
 * The user list is the union of two stores, not just the consent one: a grant
 * whose consent entry has lapsed can still have a live refresh token behind
 * it, and leaving that token alive is exactly the failure this exists to
 * prevent. Each pair then goes through {@link revokeConnection}, so there
 * stays one definition of what revoking means.
 *
 * Access tokens already issued are stateless and cannot be recalled — they
 * expire within the client's `tokenExpirationMinutes`. Blocking the client is
 * what closes that window, because `active` is re-evaluated on every request.
 *
 * @param {string} clientId - OAuth client identifier
 * @returns {Promise<{connectionsRevoked: number, refreshTokensRevoked: number}>}
 */
export async function revokeConnectionsForClient(clientId) {
  if (!clientId) return { connectionsRevoked: 0, refreshTokensRevoked: 0 };

  const userIds = new Set(listConsents({ clientId }).map(entry => entry.userId));
  for (const userId of await listRefreshTokenUserIds(clientId)) userIds.add(userId);

  let connectionsRevoked = 0;
  let refreshTokensRevoked = 0;

  for (const userId of userIds) {
    const result = await revokeConnection(clientId, userId);
    if (result.revoked) connectionsRevoked += 1;
    refreshTokensRevoked += result.refreshTokensRevoked;
  }

  logger.info('[OAuth] All connections revoked for client', {
    component: 'ConnectionService',
    clientId,
    connectionsRevoked,
    refreshTokensRevoked
  });

  return { connectionsRevoked, refreshTokensRevoked };
}

/**
 * Disconnect one user from every client, in one action: what deleting the user
 * needs. Both halves, as for {@link revokeConnection} — the consents, so a later
 * account cannot inherit them, and the refresh tokens, so no client keeps
 * minting access tokens for a user who no longer exists.
 *
 * @param {string} userId - User subject identifier
 * @returns {Promise<{consentsRevoked: number, refreshTokensRevoked: number}>}
 */
export async function revokeConnectionsForUser(userId) {
  if (!userId) return { consentsRevoked: 0, refreshTokensRevoked: 0 };

  const consentsRevoked = await revokeConsentsForUser(userId);
  const refreshTokensRevoked = await revokeRefreshTokensForUser(userId);

  logger.info('[OAuth] All connections revoked for user', {
    component: 'ConnectionService',
    ...userLogFields(userId, 'account'),
    consentsRevoked,
    refreshTokensRevoked
  });

  return { consentsRevoked, refreshTokensRevoked };
}
