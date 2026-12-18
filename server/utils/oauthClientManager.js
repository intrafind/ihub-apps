// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcryptjs';
import { atomicWriteJSON } from './atomicWrite.js';
import { withFileLock } from './fileLock.js';
import { ServiceError } from './ServiceError.js';
import configStore from '../services/config/ConfigStore.js';
import configCache from '../configCache.js';
import { announceConfigChange } from '../configSync.js';
import logger from './logger.js';
import { systemActorFields, userLogFields } from '../telemetry/identity.js';
import { locateConfigFile } from './configFileLocation.js';
import { clientIdHost, isClientIdUrl } from './clientIdMetadata.js';
import { initialDcrApprovalState } from './dcrApproval.js';

/**
 * Where an OAuth clients file lives, as both a cache key and an absolute path.
 *
 * `oauth.clientsFile` is a path relative to the installation root and the
 * cache is keyed on the same file's path relative to `contents/`, which is
 * also how the configuration store addresses it: `contents/config/
 * oauth-clients.json` is the key `config/oauth-clients.json`.
 *
 * A `clientsFile` pointing outside `contents/` is supported and has no place
 * in the store, so `relPath` is null and the caller writes the absolute path
 * directly rather than relocating the file into `contents/`.
 *
 * @param {string} clientsFilePath - Path to oauth-clients.json as configured
 * @returns {{fullPath: string, cacheKey: string, relPath: string|null}}
 */
function locateClientsFile(clientsFilePath) {
  return locateConfigFile(clientsFilePath);
}

/**
 * Load OAuth clients from the OAuth clients file
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Object} OAuth clients configuration
 */
export function loadOAuthClients(clientsFilePath) {
  try {
    // Through `locateClientsFile`, for the same reason as `loadUsers`: the read
    // and the write have to agree on the cache key, and two copies of the rule
    // are a coin toss on whether they keep agreeing.
    const { fullPath, cacheKey } = locateClientsFile(clientsFilePath);

    // Try to get from cache first
    const cached = configCache.get(cacheKey);
    if (cached && cached.data && cached.data.clients !== undefined) {
      return cached.data;
    }

    // Fallback to file system if cache miss
    logger.warn('OAuth clients configuration not found in cache, attempting file system fallback', {
      component: 'OAuthClientManager',
      cacheKey
    });

    // Check if file exists
    if (!fs.existsSync(fullPath)) {
      logger.warn('OAuth clients file not found, creating empty structure', {
        component: 'OAuthClientManager',
        fullPath
      });
      const emptyConfig = {
        clients: {},
        metadata: { version: '1.0.0', lastUpdated: new Date().toISOString() }
      };

      // Cache the empty structure
      configCache.setCacheEntry(cacheKey, emptyConfig);
      return emptyConfig;
    }

    // Read from file system
    const fileData = fs.readFileSync(fullPath, 'utf8');
    const clientsConfig = JSON.parse(fileData);

    // Validate the loaded data
    if (!clientsConfig || typeof clientsConfig !== 'object') {
      throw new Error('Invalid OAuth clients configuration format');
    }

    // Ensure clients object exists
    if (!clientsConfig.clients || typeof clientsConfig.clients !== 'object') {
      clientsConfig.clients = {};
    }

    // Ensure metadata exists
    if (!clientsConfig.metadata) {
      clientsConfig.metadata = { version: '1.0.0', lastUpdated: new Date().toISOString() };
    }

    // Update cache with file data
    configCache.setCacheEntry(cacheKey, clientsConfig);

    return clientsConfig;
  } catch (error) {
    logger.error('Could not load OAuth clients configuration', {
      component: 'OAuthClientManager',
      error
    });

    // Return safe empty structure as last resort
    const safeConfig = {
      clients: {},
      metadata: { version: '1.0.0', lastUpdated: new Date().toISOString(), error: error.message }
    };

    logger.warn('Returning safe empty OAuth clients structure due to error', {
      component: 'OAuthClientManager'
    });
    return safeConfig;
  }
}

/** In-flight re-reads of a clients file, by cache key, so a burst shares one. */
const freshReads = new Map();

/**
 * Load OAuth clients straight from the store, bypassing (and refreshing) the
 * cached copy.
 *
 * Cluster workers each cache this file and hear about another worker's write
 * over the config sync bus, which takes a few milliseconds. A client
 * registered on one worker (DCR, the admin UI) is routinely used on another
 * within that window — an MCP client registers and immediately sends the user
 * to /authorize — and found missing there. Lookups that would fail on a miss
 * call this once before failing, and writes call it so they modify the latest
 * file rather than this worker's possibly stale copy.
 *
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Promise<Object>} OAuth clients configuration
 */
export async function loadOAuthClientsFresh(clientsFilePath) {
  const { fullPath, cacheKey, relPath } = locateClientsFile(clientsFilePath);
  let pending = freshReads.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      let data = null;
      if (relPath) {
        data = await configStore.readJson(relPath);
      } else if (fs.existsSync(fullPath)) {
        // A clients file outside contents/ has no place in the store (see
        // locateConfigFile); read it directly, as loadOAuthClients does.
        data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      }
      if (data && typeof data === 'object' && data.clients && typeof data.clients === 'object') {
        configCache.setCacheEntry(cacheKey, data);
      }
    })().finally(() => freshReads.delete(cacheKey));
    freshReads.set(cacheKey, pending);
  }
  try {
    await pending;
  } catch (error) {
    logger.warn('Could not re-read OAuth clients configuration; using cached copy', {
      component: 'OAuthClientManager',
      error: error?.message || String(error)
    });
  }
  return loadOAuthClients(clientsFilePath);
}

/**
 * Look up one client, re-reading the store once if this worker's cached copy
 * does not have it (see {@link loadOAuthClientsFresh}).
 *
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} clientId - Client ID
 * @returns {Promise<{clientsConfig: Object, client: Object|null}>}
 */
export async function findClientByIdFresh(clientsFilePath, clientId) {
  let clientsConfig = loadOAuthClients(clientsFilePath);
  let client = findClientById(clientsConfig, clientId);
  if (!client && !clientsConfig?.metadata?.error) {
    clientsConfig = await loadOAuthClientsFresh(clientsFilePath);
    client = findClientById(clientsConfig, clientId);
  }
  return { clientsConfig, client };
}

/**
 * Change the clients file in one read-modify-write that writes from other
 * cluster workers cannot interleave with.
 *
 * A fresh read followed by a write still loses a change: two workers that
 * read the same file, each add a client and each write, keep only the second
 * client. The configuration store applies the change to the
 * body it reads and writes only if that body is still the stored one (see
 * `ConfigStore.updateJson`); a clients file outside `contents/` is changed
 * under a lock file instead.
 *
 * `change` edits the clients configuration in place. It runs again on the
 * newer body when another worker wrote first, so it must derive everything it
 * does from the body it is handed. It may return `false` to write nothing,
 * and any throw leaves the file untouched.
 *
 * @param {string} clientsFilePath - Path to oauth-clients.json as configured
 * @param {(clientsConfig: Object) => (boolean|void|Promise<boolean|void>)} change
 * @param {Object} [options]
 * @param {boolean} [options.announce=true] - Tell the other cluster workers to
 *   re-read the file. Pass false for writes that only record usage metadata, so
 *   a per-minute `lastUsed` touch does not make every worker reload the file.
 * @returns {Promise<boolean>} Whether the file was written
 */
export async function updateOAuthClients(clientsFilePath, change, { announce = true } = {}) {
  const { fullPath, cacheKey, relPath } = locateClientsFile(clientsFilePath);
  const apply = async current => {
    const clientsConfig = normalizeClientsConfig(current);
    if ((await change(clientsConfig)) === false) return undefined;
    clientsConfig.metadata.lastUpdated = new Date().toISOString();
    return clientsConfig;
  };

  const { data, written } = relPath
    ? await configStore.updateJson(relPath, apply)
    : await updateClientsFileOutsideContents(fullPath, apply);

  // Even when nothing was written, what was read is the newest copy there is.
  if (data && typeof data === 'object' && data.clients && typeof data.clients === 'object') {
    configCache.setCacheEntry(cacheKey, data);
  }
  if (written && announce) announceConfigChange(cacheKey);
  return written;
}

/**
 * The clients configuration with its `clients` and `metadata` objects in
 * place, as {@link loadOAuthClients} guarantees them. A missing file is an
 * empty one; a body of the wrong shape is refused rather than replaced.
 *
 * @param {any|null} data - The stored body
 * @returns {Object} The same object, completed
 */
function normalizeClientsConfig(data) {
  if (data !== null && (typeof data !== 'object' || Array.isArray(data))) {
    throw new Error('Invalid OAuth clients configuration format');
  }
  const clientsConfig = data || {};
  if (!clientsConfig.clients || typeof clientsConfig.clients !== 'object') {
    clientsConfig.clients = {};
  }
  if (!clientsConfig.metadata || typeof clientsConfig.metadata !== 'object') {
    clientsConfig.metadata = { version: '1.0.0' };
  }
  return clientsConfig;
}

/**
 * The read-modify-write of a clients file outside `contents/`, which has no
 * place in the store (see locateConfigFile), under a lock file every worker
 * honours. Only a missing file reads as empty: an unreadable or malformed one
 * throws, so a change never replaces clients that are still there.
 *
 * @param {string} fullPath - Absolute path of the clients file
 * @param {(current: any|null) => Promise<Object|undefined>} apply
 * @returns {Promise<{data: any|null, written: boolean}>}
 */
async function updateClientsFileOutsideContents(fullPath, apply) {
  await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
  return withFileLock(
    `${fullPath}.lock`,
    async () => {
      let current = null;
      if (fs.existsSync(fullPath)) current = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const next = await apply(current);
      if (next === undefined) return { data: current, written: false };
      await atomicWriteJSON(fullPath, next);
      return { data: next, written: true };
    },
    { component: 'OAuthClientManager' }
  );
}

/**
 * Generate a client ID from client name
 * @param {string} name - Client name
 * @returns {string} Client ID
 */
export function generateClientId(name) {
  // Sanitize name: lowercase, replace spaces and special chars with underscores
  const collapsed = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  // Remove leading/trailing underscores. Trimmed with indices rather than
  // `/^_+|_+$/`, which backtracks quadratically on a long run of underscores.
  let start = 0;
  let end = collapsed.length;
  while (start < end && collapsed[start] === '_') start++;
  while (end > start && collapsed[end - 1] === '_') end--;
  const sanitizedName = collapsed.slice(start, end);

  // Generate short UUID (first 8 characters)
  const shortUuid = uuidv4().split('-')[0];

  return `client_${sanitizedName}_${shortUuid}`;
}

/**
 * Generate a random client secret
 * @returns {Promise<string>} Client secret (plain text - only shown once)
 */
export async function generateClientSecret() {
  // Generate a secure random secret (32 bytes = 64 hex characters)
  const crypto = await import('node:crypto');
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Hash a client secret using bcrypt
 * @param {string} secret - Plain text secret
 * @returns {Promise<string>} Hashed secret
 */
export async function hashClientSecret(secret) {
  const saltRounds = 10;
  return bcrypt.hash(secret, saltRounds);
}

/**
 * Verify a client secret against a hash
 * @param {string} secret - Plain text secret
 * @param {string} hash - Hashed secret
 * @returns {Promise<boolean>} True if secret matches
 */
export async function verifyClientSecret(secret, hash) {
  return bcrypt.compare(secret, hash);
}

/**
 * Find OAuth client by client ID
 * @param {Object} clientsConfig - OAuth clients configuration
 * @param {string} clientId - Client ID
 * @returns {Object|null} Client object or null if not found
 */
export function findClientById(clientsConfig, clientId) {
  const clients = clientsConfig.clients || {};
  const client = clients[clientId];
  return client ? { ...client } : null;
}

/**
 * Create a new OAuth client
 * @param {Object} clientData - Client data
 * @param {string} clientData.name - Client name
 * @param {string} clientData.description - Client description
 * @param {Array<string>} clientData.scopes - Allowed scopes
 * @param {Array<string>} clientData.allowedApps - Allowed app IDs
 * @param {Array<string>} clientData.allowedModels - Allowed model IDs
 * @param {number} clientData.tokenExpirationMinutes - Token expiration in minutes
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} createdBy - User ID who created this client
 * @returns {Promise<Object>} Created client with plain text secret (only time it's shown)
 */
export async function createOAuthClient(clientData, clientsFilePath, createdBy) {
  // Generate client ID from name and secret
  const clientId = generateClientId(clientData.name);
  const clientSecret = await generateClientSecret();
  const hashedSecret = await hashClientSecret(clientSecret);

  const now = new Date().toISOString();

  const newClient = {
    id: clientId,
    clientId: clientId,
    name: clientData.name,
    description: clientData.description || '',
    clientSecret: hashedSecret,
    scopes: clientData.scopes || [],
    allowedApps: clientData.allowedApps || [],
    allowedModels: clientData.allowedModels || [],
    allowedPrompts: clientData.allowedPrompts || [],
    // allowedGroups: optional allowlist of internal iHub group IDs. When set
    //   (non-empty array) the user authenticating via this client must be a
    //   member of at least one of these groups; otherwise the authorize flow
    //   rejects the request with access_denied. Empty array (default) means
    //   any group is acceptable.
    allowedGroups: clientData.allowedGroups || [],
    tokenExpirationMinutes: clientData.tokenExpirationMinutes || 60,
    // A dynamically registered client that waits for an administrator is
    // stored inactive and `pending`; every request path already refuses an
    // inactive client, so nothing can connect through it until it is approved.
    active: clientData.active !== false,
    ...(clientData.approvalState ? { approvalState: clientData.approvalState } : {}),
    createdAt: now,
    createdBy: createdBy || 'system',
    lastUsed: null,
    lastRotated: now,
    metadata: clientData.metadata || {},
    // Authorization Code Flow fields
    // clientType: 'confidential' | 'public'
    //   confidential – can keep a client secret (server-side apps, daemons)
    //   public       – cannot keep a secret (SPAs, native apps); must use PKCE
    clientType: clientData.clientType || 'confidential',
    // grantTypes: which OAuth 2.0 grant types this client may use.
    //   Allowed values: 'client_credentials', 'authorization_code', 'refresh_token'
    grantTypes: clientData.grantTypes || ['client_credentials'],
    // redirectUris: explicit allowlist of redirect_uri values accepted during
    //   the authorization code flow. An empty array means the flow is disabled.
    redirectUris: clientData.redirectUris || [],
    // postLogoutRedirectUris: allowlist of URIs the server may redirect to
    //   after the user completes an RP-initiated logout.
    postLogoutRedirectUris: clientData.postLogoutRedirectUris || [],
    // consentRequired: when true the user sees a consent screen before the
    //   server issues an authorization code (overrides the platform default
    //   per client).
    consentRequired: clientData.consentRequired !== false,
    // trusted: when true the client is pre-approved and bypasses the consent
    //   screen even when consentRequired is true at the platform level.
    trusted: clientData.trusted || false,
    // personal / owner*: set for clients a user created for themselves from the
    //   integrations page. Tokens issued for a personal client authenticate as
    //   the owner instead of as a standalone service account, and the owner
    //   snapshot below is what jwtAuth/mcpAuth resolve the identity from on
    //   every request.
    personal: clientData.personal === true,
    ownerUserId: clientData.ownerUserId || null,
    ownerUsername: clientData.ownerUsername || null,
    ownerName: clientData.ownerName || null,
    ownerEmail: clientData.ownerEmail || null,
    ownerGroups: clientData.ownerGroups || [],
    ...(Array.isArray(clientData.ownerManualGroups) && {
      ownerManualGroups: clientData.ownerManualGroups
    })
  };
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    clientsConfig.clients[clientId] = newClient;
  });

  // Log client creation
  logger.info('[OAuth] Client created', {
    component: 'OAuthClientManager',
    clientId,
    name: clientData.name,
    // A person creating, changing or deleting a client is the request's user,
    // whom the logger names from the request context; only a system actor
    // (`dcr`, `user-deletion`) needs a field of its own.
    ...systemActorFields(createdBy)
  });

  // Return client with plain text secret (only time it's shown)
  return {
    ...newClient,
    clientSecret: clientSecret, // Plain text secret
    clientSecretHash: hashedSecret // Also include hash for verification
  };
}

/**
 * Update an OAuth client
 * @param {string} clientId - Client ID
 * @param {Object} updates - Updates to apply
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} updatedBy - User ID who updated this client
 * @returns {Promise<Object>} Updated client (without secret)
 */
export async function updateOAuthClient(clientId, updates, clientsFilePath, updatedBy) {
  if (clientId === '__proto__' || clientId === 'constructor' || clientId === 'prototype') {
    throw new Error(`Invalid client ID: ${clientId}`);
  }
  // Apply updates (excluding clientId, clientSecret, id).
  // Authorization Code Flow fields (clientType, grantTypes, redirectUris,
  // postLogoutRedirectUris, consentRequired, trusted) are intentionally
  // included so the admin UI can manage them without rotating the secret.
  const allowedUpdates = [
    'name',
    'description',
    'scopes',
    'allowedApps',
    'allowedModels',
    'allowedPrompts',
    'allowedGroups',
    'tokenExpirationMinutes',
    'active',
    'metadata',
    'clientType',
    'grantTypes',
    'redirectUris',
    'postLogoutRedirectUris',
    'consentRequired',
    'trusted'
  ];

  let client;
  let approved = false;
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    // The store can run this again after a conflicting write; only the attempt
    // that is stored may report an approval.
    approved = false;
    client = ownClient(clientsConfig, clientId);
    if (!client) {
      throw new ServiceError('NOT_FOUND', `OAuth client not found: ${clientId}`);
    }

    const wasPending = client.metadata?.dcr === true && client.approvalState === 'pending';

    for (const key of allowedUpdates) {
      if (updates[key] !== undefined) {
        client[key] = updates[key];
      }
    }

    const now = new Date().toISOString();

    // Activating a dynamically registered client that waits for approval *is*
    // the approval: there is one switch, and an administrator who turns it on
    // has decided. Recorded so the list can say who approved it and when.
    if (wasPending && updates.active === true) {
      client.approvalState = 'approved';
      client.metadata = {
        ...client.metadata,
        approvedBy: updatedBy || 'system',
        approvedAt: now
      };
      approved = true;
    }

    client.updatedAt = now;
    client.updatedBy = updatedBy || 'system';
  });

  // Log client update
  logger.info('[OAuth] Client updated', {
    component: 'OAuthClientManager',
    clientId,
    changes: Object.keys(updates).join(','),
    ...(approved ? { approved: true } : {}),
    ...systemActorFields(updatedBy)
  });

  // Return without secret. `approved` tells the caller that this update was
  // the approval, so the audit entry can say so.
  const { clientSecret, ...clientWithoutSecret } = client;
  return approved ? { ...clientWithoutSecret, approved: true } : clientWithoutSecret;
}

/**
 * Rotate OAuth client secret
 * @param {string} clientId - Client ID
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} rotatedBy - User ID who rotated the secret
 * @returns {Promise<Object>} New client secret (plain text - only time it's shown)
 */
export async function rotateClientSecret(clientId, clientsFilePath, rotatedBy) {
  if (clientId === '__proto__' || clientId === 'constructor' || clientId === 'prototype') {
    throw new Error(`Invalid client ID: ${clientId}`);
  }
  if (!(await findClientByIdFresh(clientsFilePath, clientId)).client) {
    throw new ServiceError('NOT_FOUND', `OAuth client not found: ${clientId}`);
  }

  // Generate new secret
  const newSecret = await generateClientSecret();
  const hashedSecret = await hashClientSecret(newSecret);

  let rotatedAt;
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    const client = ownClient(clientsConfig, clientId);
    if (!client) {
      throw new ServiceError('NOT_FOUND', `OAuth client not found: ${clientId}`);
    }
    client.clientSecret = hashedSecret;
    client.lastRotated = new Date().toISOString();
    client.rotatedBy = rotatedBy || 'system';
    rotatedAt = client.lastRotated;
  });

  // Log secret rotation
  logger.info('OAuth secret rotated', {
    component: 'OAuthClientManager',
    clientId,
    ...systemActorFields(rotatedBy)
  });

  return {
    clientId: clientId,
    clientSecret: newSecret, // Plain text secret
    rotatedAt
  };
}

/**
 * Delete an OAuth client
 * @param {string} clientId - Client ID
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} deletedBy - User ID who deleted this client
 * @returns {Promise<void>}
 */
export async function deleteOAuthClient(clientId, clientsFilePath, deletedBy) {
  let clientName;
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    const client = ownClient(clientsConfig, clientId);
    if (!client) {
      throw new ServiceError('NOT_FOUND', `OAuth client not found: ${clientId}`);
    }
    clientName = client.name;
    delete clientsConfig.clients[clientId];
  });

  // Log client deletion
  logger.info('OAuth client deleted', {
    component: 'OAuthClientManager',
    clientId,
    name: clientName,
    ...systemActorFields(deletedBy)
  });
}

/**
 * List all OAuth clients (without secrets)
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Array<Object>} Array of clients without secrets
 */
export function listOAuthClients(clientsFilePath) {
  const clientsConfig = loadOAuthClients(clientsFilePath);
  const clients = clientsConfig.clients || {};

  return Object.values(clients).map(client => {
    const { clientSecret: _clientSecret, ...clientWithoutSecret } = client;
    return clientWithoutSecret;
  });
}

/**
 * List the personal OAuth clients owned by a user (without secrets)
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} ownerUserId - Owner user ID
 * @returns {Array<Object>} Array of the user's personal clients, newest first
 */
export function listPersonalClientsByOwner(clientsFilePath, ownerUserId) {
  if (!ownerUserId) return [];

  const clientsConfig = loadOAuthClients(clientsFilePath);
  const clients = clientsConfig.clients || {};

  return Object.values(clients)
    .filter(client => client.personal === true && client.ownerUserId === ownerUserId)
    .map(client => {
      const { clientSecret: _clientSecret, ...clientWithoutSecret } = client;
      return clientWithoutSecret;
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/**
 * Delete every personal OAuth client (API key) a user owns.
 *
 * A personal key authenticates from its client record alone, so the record is
 * the whole key: removing it ends every token ever issued for it. Deleting a
 * user has to do this, or their keys keep working with nobody left to answer
 * for them.
 *
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} ownerUserId - Owner user ID
 * @param {string} deletedBy - Who is deleting them (for the log)
 * @returns {Promise<string[]>} Client IDs that were removed
 */
export async function deletePersonalClientsByOwner(clientsFilePath, ownerUserId, deletedBy) {
  if (!ownerUserId) return [];

  const removed = [];
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    for (const [clientId, client] of Object.entries(clientsConfig.clients)) {
      if (client?.personal === true && client.ownerUserId === ownerUserId) {
        delete clientsConfig.clients[clientId];
        removed.push(clientId);
      }
    }
    return removed.length > 0;
  });

  if (removed.length > 0) {
    logger.info('Personal OAuth clients deleted with their owner', {
      component: 'OAuthClientManager',
      ...userLogFields(ownerUserId, 'owner'),
      clientIds: removed,
      ...systemActorFields(deletedBy)
    });
  }
  return removed;
}

/**
 * Refresh the owner identity snapshot stored on a personal OAuth client.
 *
 * jwtAuth resolves the acting user from this snapshot on every request, so
 * refreshing it (on key rotation, for instance) is what propagates a group
 * change to keys that were issued earlier.
 *
 * @param {string} clientId - Client ID
 * @param {Object} owner - Current owner details
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Promise<Object|null>} Updated client without secret, or null if not found
 */
export async function updatePersonalClientOwner(clientId, owner, clientsFilePath) {
  let updated = null;
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    updated = null;
    const client = ownClient(clientsConfig, clientId);
    if (!client || client.personal !== true || client.ownerUserId !== owner?.id) {
      return false;
    }

    client.ownerUsername = owner.username || client.ownerUsername || null;
    client.ownerName = owner.name || client.ownerName || null;
    client.ownerEmail = owner.email || client.ownerEmail || null;
    client.ownerGroups = Array.isArray(owner.groups) ? owner.groups : client.ownerGroups || [];
    if (Array.isArray(owner.groups)) {
      // The manual part goes with the groups it belongs to: an owner without
      // one leaves a copy that is no longer brought up to date.
      if (Array.isArray(owner.manualGroups)) client.ownerManualGroups = owner.manualGroups;
      else delete client.ownerManualGroups;
    }
    client.updatedAt = new Date().toISOString();
    updated = client;
  });
  if (!updated) return null;

  const { clientSecret: _clientSecret, ...clientWithoutSecret } = updated;
  return clientWithoutSecret;
}

/**
 * Update last used timestamp for a client
 * @param {string} clientId - Client ID
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 */
export async function updateClientLastUsed(clientId, clientsFilePath) {
  try {
    const isDue = config => {
      const client = Object.hasOwn(config.clients || {}, clientId)
        ? config.clients[clientId]
        : undefined;
      // Only update if it's been more than 1 minute since last update (reduce writes)
      return client && (!client.lastUsed || Date.now() - new Date(client.lastUsed) > 60000)
        ? client
        : null;
    };

    // Decide on the cached copy, so a request that writes nothing reads
    // nothing; read the store only when a write is due.
    if (!isDue(loadOAuthClients(clientsFilePath))) return;
    await updateOAuthClients(
      clientsFilePath,
      clientsConfig => {
        const client = isDue(clientsConfig);
        if (!client) return false;
        client.lastUsed = new Date().toISOString();
      },
      { announce: false }
    );
  } catch (error) {
    logger.error('OAuth failed to update last used for client', {
      component: 'OAuthClientManager',
      clientId,
      error
    });
    // Don't throw - this is a non-critical operation
  }
}

/**
 * Validate client credentials
 * @param {string} clientId - Client ID
 * @param {string} clientSecret - Client secret (plain text)
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Promise<Object|null>} Client object if valid, null otherwise
 */
export async function validateClientCredentials(clientId, clientSecret, clientsFilePath) {
  const cached = ownClient(loadOAuthClients(clientsFilePath), clientId);
  const result = await checkClientCredentials(cached, clientId, clientSecret, clientsFilePath);
  if (result) return result;

  // This worker's copy may predate a registration or secret rotation made on
  // another worker moments ago. Re-read once, and check again only if the
  // record actually changed — a wrong secret costs one bcrypt, not two.
  const fresh = ownClient(await loadOAuthClientsFresh(clientsFilePath), clientId);
  if (
    !fresh ||
    (cached && fresh.clientSecret === cached.clientSecret && fresh.active === cached.active)
  ) {
    return null;
  }
  return checkClientCredentials(fresh, clientId, clientSecret, clientsFilePath);
}

function ownClient(clientsConfig, clientId) {
  const clients = clientsConfig?.clients || {};
  return Object.hasOwn(clients, clientId) ? clients[clientId] : undefined;
}

async function checkClientCredentials(client, clientId, clientSecret, clientsFilePath) {
  if (!client) {
    logger.info('OAuth client not found', { component: 'OAuthClientManager', clientId });
    return null;
  }

  if (!client.active) {
    logger.info('OAuth client suspended', { component: 'OAuthClientManager', clientId });
    return null;
  }

  // A record with no stored secret cannot authenticate with one. CIMD policy
  // records are exactly that — their client authenticates with `none` — and
  // bcrypt throws rather than returning false when handed a null hash, so the
  // refusal has to be explicit.
  if (typeof client.clientSecret !== 'string' || client.clientSecret.length === 0) {
    logger.info('OAuth client has no secret to authenticate with', {
      component: 'OAuthClientManager',
      clientId
    });
    return null;
  }

  // Verify secret
  const isValid = await verifyClientSecret(clientSecret, client.clientSecret);

  if (!isValid) {
    logger.info('OAuth invalid credentials', { component: 'OAuthClientManager', clientId });
    return null;
  }

  logger.info('OAuth client authenticated', {
    component: 'OAuthClientManager',
    clientId,
    name: client.name
  });

  // Update last used timestamp (async, non-blocking)
  updateClientLastUsed(clientId, clientsFilePath).catch(err => {
    logger.error('OAuth failed to update last used', {
      component: 'OAuthClientManager',
      error: err
    });
  });

  // Return client without secret

  const { clientSecret: _, ...clientWithoutSecret } = client;
  return clientWithoutSecret;
}

/**
 * Find a dynamically registered client by its metadata fingerprint.
 *
 * Only public (`token_endpoint_auth_method: "none"`) registrations are ever
 * de-duplicated, so the caller filters on that before asking; confidential
 * registrations mint a secret and must stay distinct records.
 *
 * Every record matches, whatever its state. A client waiting for approval must
 * not gain a second waiting row each time it retries, and a client an
 * administrator suspended must stay suspended: registering the same software
 * again hands back the suspended id, not a fresh, active one.
 *
 * Installations from before this rule can hold several records with one
 * fingerprint (a suspended one and the active one that replaced it). The
 * active one wins, then a waiting one, so nobody connected through the
 * replacement is cut off by an upgrade.
 *
 * @param {Object} clientsConfig - OAuth clients configuration
 * @param {string} fingerprint - Fingerprint from `computeClientFingerprint`
 * @returns {Object|null} Matching client, or null when none exists
 */
export function findDcrClientByFingerprint(clientsConfig, fingerprint) {
  if (!fingerprint) return null;
  const matches = Object.values(clientsConfig.clients || {}).filter(
    client => client?.metadata?.dcr === true && client?.metadata?.fingerprint === fingerprint
  );
  const best =
    matches.find(client => client.active === true) ||
    matches.find(client => client.approvalState === 'pending') ||
    matches[0];
  return best ? { ...best } : null;
}

/**
 * Record that an existing dynamic registration was handed out again.
 *
 * Bookkeeping only — written without a cluster announce for the same reason
 * `updateClientLastUsed` is: every worker re-reading the whole client file on
 * a counter bump would be pure overhead.
 *
 * @param {string} clientId - Client ID that was returned to the registrant
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Promise<void>}
 */
export async function recordDcrReRegistration(clientId, clientsFilePath) {
  try {
    await updateOAuthClients(
      clientsFilePath,
      clientsConfig => {
        const client = ownClient(clientsConfig, clientId);
        if (!client) return false;

        client.metadata = client.metadata || {};
        client.metadata.registrationCount = (client.metadata.registrationCount || 1) + 1;
        client.metadata.lastRegisteredAt = new Date().toISOString();
      },
      { announce: false }
    );
  } catch (error) {
    logger.error('OAuth failed to record repeat dynamic registration', {
      component: 'OAuthClientManager',
      clientId,
      error
    });
    // Non-critical: the registration response is already correct without it.
  }
}

/**
 * Approve a waiting dynamic client when the registration policy no longer asks
 * for approval (the mode is `auto`, or all its redirect hosts are listed).
 *
 * The decision is made on the stored record inside the write, not on a copy
 * read earlier: a client an administrator approved and then suspended in the
 * meantime is no longer pending and stays suspended, and changed redirect URIs
 * are checked as stored.
 *
 * @param {string} clientId - Client ID of the repeat registration
 * @param {Object} dcrConfig - `platform.oauth.dcr`
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Promise<boolean>} True when this call approved the client
 */
export async function approvePendingDcrClientByPolicy(clientId, dcrConfig, clientsFilePath) {
  let approved = false;
  await updateOAuthClients(clientsFilePath, clientsConfig => {
    approved = false;
    const client = ownClient(clientsConfig, clientId);
    if (!client || client.metadata?.dcr !== true || client.approvalState !== 'pending') {
      return false;
    }
    if (initialDcrApprovalState(client.redirectUris || [], dcrConfig) !== 'auto') return false;

    const now = new Date().toISOString();
    client.active = true;
    client.approvalState = 'approved';
    client.metadata = { ...client.metadata, approvedBy: 'dcr', approvedAt: now };
    client.updatedAt = now;
    client.updatedBy = 'dcr';
    approved = true;
  });

  if (approved) {
    logger.info('[OAuth] Client updated', {
      component: 'OAuthClientManager',
      clientId,
      changes: 'active',
      approved: true,
      ...systemActorFields('dcr')
    });
  }
  return approved;
}

/**
 * Stamp the first user who consented to a dynamically registered client.
 *
 * Registration is unauthenticated, so a DCR record carries no owner. The
 * earliest moment the server knows a person is the first consent, and that
 * attribution is display-only: it is what turns an indistinguishable "Claude"
 * row in the admin list into one an administrator can place. A second user of
 * the same registration does not overwrite it.
 *
 * @param {string} clientId - Client ID that was just consented to
 * @param {Object} user - Decoded JWT payload of the consenting user
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @returns {Promise<void>}
 */
export async function stampDcrFirstUser(clientId, user, clientsFilePath) {
  try {
    await updateOAuthClients(
      clientsFilePath,
      clientsConfig => {
        const client = ownClient(clientsConfig, clientId);
        if (!client || client.metadata?.dcr !== true || client.metadata?.firstUserId) return false;

        client.metadata.firstUserId = user?.sub || '';
        client.metadata.firstUserName = user?.name || user?.username || user?.sub || '';
        client.metadata.firstConsentAt = new Date().toISOString();
      },
      { announce: false }
    );
  } catch (error) {
    logger.error('OAuth failed to stamp first consenting user', {
      component: 'OAuthClientManager',
      clientId,
      error
    });
    // Non-critical: attribution is cosmetic, the authorization already happened.
  }
}

/**
 * Delete dynamically registered clients that have not been used recently.
 *
 * Only `metadata.dcr` records are considered, and only those whose `lastUsed`
 * is older than `unusedForDays` or was never set. Deleting a client
 * invalidates its users' consent memory and refresh tokens (they reconnect),
 * which is why this is an explicit administrator action rather than a
 * migration or a background job.
 *
 * @param {number} unusedForDays - Age threshold in days
 * @param {string} clientsFilePath - Path to oauth-clients.json file
 * @param {string} deletedBy - User ID performing the clean-up
 * @returns {Promise<{deleted: number, clientIds: Array<string>}>} What was removed
 */
export async function deleteUnusedDynamicClients(unusedForDays, clientsFilePath, deletedBy) {
  const cutoff = Date.now() - unusedForDays * 24 * 60 * 60 * 1000;
  let clientIds = [];

  await updateOAuthClients(clientsFilePath, clientsConfig => {
    clientIds = [];
    for (const [clientId, client] of Object.entries(clientsConfig.clients)) {
      if (client?.metadata?.dcr !== true) continue;

      const lastUsed = client.lastUsed ? new Date(client.lastUsed).getTime() : null;
      // A record that was never used is judged by when it was registered, so a
      // connection someone started minutes ago is not swept away mid-flow.
      const reference = lastUsed ?? (client.createdAt ? new Date(client.createdAt).getTime() : 0);
      if (Number.isFinite(reference) && reference < cutoff) {
        clientIds.push(clientId);
      }
    }
    if (clientIds.length === 0) return false;

    for (const clientId of clientIds) {
      delete clientsConfig.clients[clientId];
    }
  });

  if (clientIds.length > 0) {
    logger.info('OAuth unused dynamic clients removed', {
      component: 'OAuthClientManager',
      count: clientIds.length,
      unusedForDays,
      ...systemActorFields(deletedBy)
    });
  }

  return { deleted: clientIds.length, clientIds };
}

/**
 * Policy fields an administrator may set on a CIMD client record.
 *
 * Deliberately short. Identity — `name`, `redirectUris`, `grantTypes`,
 * `clientType`, `token_endpoint_auth_method` — never comes from the record,
 * only from the document the client publishes, which is the property that
 * keeps "nothing stored" true for CIMD identity. `trusted`, `consentRequired`
 * and `clientSecret` are absent for a stronger reason: they are locked by
 * definition, so a CIMD client always goes through sign-in and consent and
 * never holds a shared secret, and no write path may change that.
 */
export const CIMD_POLICY_FIELDS = Object.freeze([
  'active',
  'allowedGroups',
  'allowedApps',
  'allowedModels',
  'allowedPrompts',
  'scopes',
  'tokenExpirationMinutes',
  'approvalState'
]);

/**
 * Bookkeeping keys the policy record carries under `metadata`.
 *
 * `displayName` is a snapshot for the admin list — the same trick the consent
 * store plays with `clientName` — and is never consulted for identity. A
 * client that was refused before it ever connected has no consent entry to
 * take a name from, so without it a pending row would read as a bare URL.
 */
const CIMD_METADATA_FIELDS = Object.freeze([
  'displayName',
  'firstSeenAt',
  'firstUserId',
  'firstUserName',
  'approvedBy',
  'approvedAt',
  'blockedBy',
  'blockedAt'
]);

/**
 * Create or update the **policy** record for a client identified by a metadata
 * document.
 *
 * `createOAuthClient` cannot be reused: it mints a UUID-ish client id and a
 * bcrypt secret, and a CIMD client has neither — its id is the document URL
 * and it authenticates with `none`. What is written here is only the set of
 * administrator decisions, keyed by the exact URL.
 *
 * @param {string} clientId - CIMD client identifier (the document URL)
 * @param {Object} patch - Policy fields (see {@link CIMD_POLICY_FIELDS}) and an
 *   optional `metadata` object of bookkeeping keys
 * @param {string} clientsFilePath - Path to oauth-clients.json
 * @param {string} savedBy - User ID making the change
 * @param {Object} [options]
 * @param {boolean} [options.announce=true] - Announce a cluster-wide cache
 *   invalidation. Blocking must; a discovery stamp on the authorize path need
 *   not, and pays a file reload on every worker if it does.
 * @returns {Promise<Object>} The stored record
 */
export async function upsertCimdClientPolicy(
  clientId,
  patch = {},
  clientsFilePath,
  savedBy,
  { announce = true } = {}
) {
  if (!isClientIdUrl(clientId)) {
    throw new Error('A CIMD policy record requires an https client_id URL');
  }

  // An unreadable store throws out of the update rather than reading as
  // empty, so a policy write can never replace the clients it could not read.
  let stored;
  await updateOAuthClients(
    clientsFilePath,
    clientsConfig => {
      const clients = clientsConfig.clients;
      const existing = Object.hasOwn(clients, clientId) ? clients[clientId] : undefined;
      const now = new Date().toISOString();

      if (existing && existing.metadata?.cimd !== true) {
        // A stored client that happens to be keyed by a URL is not a CIMD record
        // and must not be reshaped into one by this path.
        throw new Error(`Client ${clientId} is not a client-metadata-document client`);
      }

      const record = existing || {
        id: clientId,
        clientId,
        description: `Client metadata document at ${clientIdHost(clientId)}`,
        // No secret, ever: CIMD clients authenticate with `none`.
        clientSecret: null,
        active: true,
        approvalState: 'auto',
        createdAt: now,
        createdBy: savedBy || 'system',
        lastUsed: null,
        lastRotated: null,
        metadata: { cimd: true, host: clientIdHost(clientId) },
        clientType: 'public',
        // Locked. Written once here so the record is a complete client object for
        // anything that reads the store directly, and refused by every update.
        consentRequired: true,
        trusted: false,
        personal: false
      };

      for (const field of CIMD_POLICY_FIELDS) {
        if (patch[field] !== undefined) record[field] = patch[field];
      }

      record.metadata = { ...record.metadata, cimd: true, host: clientIdHost(clientId) };
      for (const field of CIMD_METADATA_FIELDS) {
        if (patch.metadata?.[field] !== undefined) record.metadata[field] = patch.metadata[field];
      }

      // Locked on every write, not merely on creation: the point of the lock is
      // that no path can turn a self-declared client into a trusted one.
      record.consentRequired = true;
      record.trusted = false;
      record.clientSecret = null;

      record.updatedAt = now;
      record.updatedBy = savedBy || 'system';
      clients[clientId] = record;
      stored = record;
    },
    { announce }
  );

  logger.info('[OAuth CIMD] Client policy saved', {
    component: 'OAuthClientManager',
    clientId,
    ...systemActorFields(savedBy || 'system'),
    fields: Object.keys(patch).join(',')
  });

  return { ...stored };
}

/**
 * The stored policy record for a CIMD client, or null when there is none.
 *
 * Null is the normal state for a client nobody has decided anything about
 * yet — under `approvalMode: 'approval'` that is exactly the case the gate
 * refuses.
 *
 * @param {string} clientId - CIMD client identifier
 * @param {string} clientsFilePath - Path to oauth-clients.json
 * @returns {Object|null} The record, or null
 */
export function findCimdClientPolicy(clientId, clientsFilePath) {
  if (!isClientIdUrl(clientId)) return null;
  try {
    const clientsConfig = loadOAuthClients(clientsFilePath);
    if (clientsConfig?.metadata?.error) return null;
    const record = (clientsConfig.clients || {})[clientId];
    return record && record.metadata?.cimd === true ? { ...record } : null;
  } catch {
    // The resolver treats "no record" and "store unreadable" alike: neither is
    // an approval, and neither is a block.
    return null;
  }
}

/**
 * Every stored CIMD policy record.
 *
 * @param {string} clientsFilePath - Path to oauth-clients.json
 * @returns {Array<Object>} Records, in store order
 */
export function listCimdClientPolicies(clientsFilePath) {
  const clientsConfig = loadOAuthClients(clientsFilePath);
  return Object.values(clientsConfig.clients || {}).filter(
    client => client?.metadata?.cimd === true
  );
}
