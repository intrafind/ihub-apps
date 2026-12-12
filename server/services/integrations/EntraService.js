// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createHash } from 'node:crypto';
import { httpFetch } from '../../utils/httpConfig.js';
import { getEntraConfig, isEntraConfigured } from './entraConfig.js';
import logger from '../../utils/logger.js';
import { userLogFields } from '../../telemetry/identity.js';

/**
 * What a cached token was acquired with. The secret goes in as a hash so a
 * token acquired with one secret is never handed out for another (the
 * installation test runs with the secret the admin entered), and so the key
 * never holds the secret itself. Never logged or exposed.
 */
function tokenCacheKey(cfg) {
  const secretHash = createHash('sha256').update(cfg.clientSecret).digest('hex');
  return `${cfg.tenantId}|${cfg.clientId}|${secretHash}`;
}

/**
 * A Graph endpoint as a log line may carry it: the user segment of
 * `/users/<id or UPN>/…` replaced by `{user}` and the query string dropped,
 * since a UPN is a person's login and a `$filter` such as
 * `startswith(displayName,'<name>')` carries the name searched for. Group and
 * team ids are directory object ids, not people, and stay.
 *
 * @param {string} endpoint - Graph path below the API root, e.g. `/users/a@b/manager`
 * @returns {string} e.g. `/users/{user}/manager`
 */
export function graphEndpointForLog(endpoint) {
  const path = String(endpoint).split('?')[0];
  return path.replace(/^\/users\/[^/]+/, '/users/{user}');
}

/**
 * Entra ID (Azure AD) Service for Microsoft Graph API integration
 * Provides user search, profile data, and team information functionality
 */
class EntraService {
  constructor() {
    this.graphUrl = 'https://graph.microsoft.com/v1.0';
    this.accessToken = null;
    this.tokenExpiry = null;
    this.tokenFor = null;
  }

  /** The current settings of the `entra` installation (with `AZURE_*` fallbacks). */
  getConfig() {
    return getEntraConfig();
  }

  isConfigured() {
    return isEntraConfigured(this.getConfig());
  }

  /** Forget the cached token: the installation changed. */
  resetConfig() {
    this.accessToken = null;
    this.tokenExpiry = null;
    this.tokenFor = null;
  }

  /**
   * A client-credentials token for `cfg`, from the cache while the cached one
   * was acquired for the same tenant, client and secret and has over a minute
   * left.
   * @param {object} [cfg] The Entra settings (default: the installation's)
   * @param {{ fresh?: boolean }} [options] `fresh` always asks the tenant for a
   *   new token and leaves the shared cache alone, both ways: the installation
   *   test uses it so an unsaved draft neither reads a token the runtime got
   *   with the saved secret nor stores one the runtime would reuse.
   */
  async _getAccessToken(cfg = this.getConfig(), { fresh = false } = {}) {
    if (!cfg.enabled) {
      throw new Error('The Microsoft Entra ID directory integration is disabled.');
    }
    if (!cfg.tenantId || !cfg.clientId || !cfg.clientSecret) {
      throw new Error(
        'The Microsoft Entra ID directory integration is missing its tenant id, client id or client secret.'
      );
    }
    const key = tokenCacheKey(cfg);
    if (
      !fresh &&
      this.accessToken &&
      this.tokenFor === key &&
      this.tokenExpiry &&
      this.tokenExpiry > Date.now() + 60000
    ) {
      return this.accessToken;
    }
    logger.info('No valid token found, fetching a new one', { component: 'EntraService' });
    const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`;
    const params = new URLSearchParams();
    params.append('client_id', cfg.clientId);
    params.append('scope', 'https://graph.microsoft.com/.default');
    params.append('client_secret', cfg.clientSecret);
    params.append('grant_type', 'client_credentials');

    try {
      const response = await httpFetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        logger.error('Error fetching access token', {
          component: 'EntraService',
          error: errorData
        });
        throw new Error('Failed to acquire access token.');
      }

      const tokenData = await response.json();
      if (!tokenData.access_token) {
        logger.error('Error fetching access token', {
          component: 'EntraService',
          error: 'token response without access_token'
        });
        throw new Error('Failed to acquire access token.');
      }
      logger.info('Token acquired', { component: 'EntraService', fresh });
      if (fresh) return tokenData.access_token;
      this.accessToken = tokenData.access_token;
      this.tokenExpiry = Date.now() + tokenData.expires_in * 1000;
      this.tokenFor = key;
      return this.accessToken;
    } catch (error) {
      if (error.message === 'Failed to acquire access token.') throw error;
      logger.error('Error fetching access token', { component: 'EntraService', error });
      throw new Error('Failed to acquire access token.');
    }
  }

  async _makeGraphRequest(endpoint, options = {}) {
    const token = options.token || (await this._getAccessToken());
    const url = `${this.graphUrl}${endpoint}`;
    try {
      const response = await httpFetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (!response.ok) {
        if (response.status === 404) {
          logger.info('Resource not found at endpoint', {
            component: 'EntraService',
            endpoint: graphEndpointForLog(endpoint)
          });
          return null;
        }
        const errorData = await response.json().catch(() => ({}));
        logger.error('Error calling Graph API endpoint', {
          component: 'EntraService',
          endpoint: graphEndpointForLog(endpoint),
          error: errorData
        });
        return null;
      }

      if (options.responseType === 'arraybuffer') {
        return await response.arrayBuffer();
      }
      return await response.json();
    } catch (error) {
      logger.error('Error calling Graph API endpoint', {
        component: 'EntraService',
        endpoint: graphEndpointForLog(endpoint),
        error
      });
      return null;
    }
  }

  async findUser(name) {
    // The search term is a person's name (or part of one), not an id: not logged.
    logger.info('Searching for user', { component: 'EntraService' });
    const encodedName = encodeURIComponent(name);
    const endpoint = `/users?$filter=startswith(displayName,'${encodedName}') or startswith(mail,'${encodedName}')&$select=id,displayName,mail,jobTitle,department,officeLocation`;
    const result = await this._makeGraphRequest(endpoint);
    return result?.value[0] || null;
  }

  async getAllUserDetails(userId) {
    logger.info('Getting all details for user', {
      component: 'EntraService',
      ...userLogFields(userId, 'target')
    });
    return this._makeGraphRequest(`/users/${userId}`);
  }

  async getUserManager(userId) {
    logger.info('Getting manager for user', {
      component: 'EntraService',
      ...userLogFields(userId, 'target')
    });
    return this._makeGraphRequest(`/users/${userId}/manager`);
  }

  async getUserPhotoBase64(userId) {
    logger.info('Getting photo for user', {
      component: 'EntraService',
      ...userLogFields(userId, 'target')
    });
    const photoBuffer = await this._makeGraphRequest(`/users/${userId}/photo/$value`, {
      responseType: 'arraybuffer'
    });
    return photoBuffer ? Buffer.from(photoBuffer).toString('base64') : null;
  }

  async getUserGroups(userId) {
    logger.info('Getting groups for user', {
      component: 'EntraService',
      ...userLogFields(userId, 'target')
    });
    const endpoint = `/users/${userId}/memberOf?$select=id,displayName,description,resourceProvisioningOptions`;
    const result = await this._makeGraphRequest(endpoint);
    const teams = result?.value.filter(group =>
      group.resourceProvisioningOptions?.includes('Team')
    );
    return teams || [];
  }

  async getTeamMembers(groupId) {
    logger.info('Getting members for group', { component: 'EntraService', groupId });
    const endpoint = `/groups/${groupId}/members?$select=id,displayName,jobTitle`;
    const result = await this._makeGraphRequest(endpoint);
    return result?.value || [];
  }

  async getTeamChannels(teamId) {
    logger.info('Getting channels for team', { component: 'EntraService', teamId });
    const result = await this._makeGraphRequest(`/teams/${teamId}/channels`);
    return result?.value || [];
  }
}

// Export singleton instance
export default new EntraService();
