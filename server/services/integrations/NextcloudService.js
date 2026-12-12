// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import 'dotenv/config';
import { httpFetch } from '../../utils/httpConfig.js';
import logger from '../../utils/logger.js';
import { userLogFields } from '../../telemetry/identity.js';
import { readBoundedBody, MAX_DOWNLOAD_BYTES } from '../../utils/boundedBodyReader.js';
import OAuthIntegrationBase from './OAuthIntegrationBase.js';
import { isUnavailableError } from './oauthRefreshError.js';
import { createFixedEndpointStrategy } from './auth/strategies/fixedEndpoint.js';
import { getIntegrationConnectionService } from './auth/IntegrationConnectionService.js';
import {
  INTEGRATION_AUTH_REASONS,
  IntegrationAuthRequiredError
} from './auth/integrationAuthRequired.js';

/**
 * Nextcloud Service for Nextcloud file access integration.
 *
 * Uses Nextcloud's OAuth 2.0 implementation for authentication and the
 * WebDAV endpoint at `/remote.php/dav/files/{userId}/` for listing,
 * navigating, and downloading files. The OCS API
 * (`/ocs/v2.php/cloud/user`) is used to resolve the authenticated user's
 * Nextcloud login (which is the path segment used in WebDAV URLs).
 *
 * Auth endpoints:
 *   - Authorize: {serverUrl}/apps/oauth2/authorize
 *   - Token:     {serverUrl}/apps/oauth2/api/v1/token
 *
 * Notes / known constraints:
 *   - The sign-in runs through the shared OAuth client with PKCE and a
 *     server-side, user- and installation-bound state
 *     (`auth/IntegrationConnectionService.js`); older Nextcloud servers
 *     ignore the PKCE parameters.
 *   - Nextcloud rotates refresh tokens on every refresh; the connection
 *     service always stores the freshly issued one.
 *   - WebDAV PROPFIND / OCS calls below don't go through the shared
 *     Graph/Drive-style `makeApiRequest` wrapper (unlike Google
 *     Drive/Office 365) since the response shape (XML) and verbs
 *     (PROPFIND) are fundamentally different from those JSON REST APIs.
 */
// PROPFIND responses are small XML directory listings — a tighter cap
// than the download budget defends against malicious or misconfigured
// servers without affecting healthy responses.
const MAX_PROPFIND_BYTES = 10 * 1024 * 1024; // 10 MiB

/**
 * Nextcloud refused the access token (401): "connect first" with reason
 * `expired`, so the storage routes answer with the Connect card (409) instead
 * of a generic failure.
 *
 * @param {string} [providerId] - The installation id
 * @returns {IntegrationAuthRequiredError}
 */
function nextcloudAuthRequired(providerId) {
  return new IntegrationAuthRequiredError({
    integration: providerId,
    reason: INTEGRATION_AUTH_REASONS.EXPIRED,
    message: 'Nextcloud authentication required. Please reconnect your account.'
  });
}

class NextcloudService extends OAuthIntegrationBase {
  constructor() {
    super({
      serviceName: 'nextcloud',
      displayName: 'Nextcloud',
      componentName: 'NextcloudService'
    });
    logger.info('NextcloudService initialized', { component: 'NextcloudService' });
  }

  _normalizeServerUrl(serverUrl) {
    if (!serverUrl || typeof serverUrl !== 'string') return serverUrl;
    return serverUrl.replace(/\/+$/, '');
  }

  _getProviderConfig(providerId) {
    return super._getProviderConfig(providerId, {
      type: 'nextcloud',
      requiredFields: ['serverUrl', 'clientId', 'clientSecretRef'],
      secretFields: ['clientSecretRef'],
      postProcess: provider => ({
        ...provider,
        serverUrl: this._normalizeServerUrl(provider.serverUrl)
      })
    });
  }

  /**
   * The provider's authorization server for the shared OAuth client: the
   * Nextcloud OAuth 2.0 app of the configured server. PKCE (S256) is sent
   * like everywhere else; a Nextcloud without PKCE support ignores it, one
   * with it checks it.
   * @param {string} providerId - The installation id
   * @returns {import('./auth/OAuthUserClient.js').OAuthStrategy}
   */
  oauthStrategy(providerId) {
    const provider = this._getProviderConfig(providerId);
    return createFixedEndpointStrategy({
      id: `fixed:nextcloud:${providerId}`,
      issuer: provider.serverUrl,
      authorizationEndpoint: `${provider.serverUrl}/apps/oauth2/authorize`,
      tokenEndpoint: `${provider.serverUrl}/apps/oauth2/api/v1/token`,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret
    });
  }

  /**
   * Fields stored next to the tokens: Nextcloud names the resource owner in
   * the token response (`user_id`), which is the WebDAV path segment; a
   * refresh that omits it keeps the cached one.
   * @param {import('./auth/OAuthUserClient.js').NormalizedTokens} tokens
   * @param {Object|null} previous - The stored payload before a refresh
   * @returns {{nextcloudUserId?: string}}
   */
  oauthStoredExtras(tokens, previous) {
    const nextcloudUserId = tokens?.raw?.user_id || previous?.nextcloudUserId;
    return nextcloudUserId ? { nextcloudUserId } : {};
  }

  /**
   * Resolve the authenticated user's Nextcloud username (used as the
   * path segment in WebDAV URLs). Prefers the cached value from the OAuth
   * token response, falls back to the OCS API.
   */
  async _resolveNextcloudUsername(userId, tokens, provider, { signal } = {}) {
    if (tokens.nextcloudUserId) return tokens.nextcloudUserId;

    const ocsUrl = `${provider.serverUrl}/ocs/v2.php/cloud/user?format=json`;
    const response = await httpFetch(ocsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        'OCS-APIREQUEST': 'true',
        Accept: 'application/json'
      },
      ...(signal ? { signal } : {})
    });

    if (!response.ok) {
      throw new Error(`Failed to look up Nextcloud user info: ${response.statusText}`);
    }

    const data = await response.json();
    const username = data?.ocs?.data?.id;
    if (!username) {
      throw new Error('Nextcloud user info response did not include a user id');
    }

    // Cache it so future calls skip this round-trip
    await getIntegrationConnectionService().patchStoredTokens({
      installationId: tokens.providerId,
      userId,
      patch: { nextcloudUserId: username }
    });
    return username;
  }

  /**
   * Get current user info from Nextcloud's OCS API.
   */
  async getUserInfo(userId, providerId) {
    const tokens = await this.getUserTokens(userId, providerId);
    const provider = this._getProviderConfig(tokens.providerId);

    const ocsUrl = `${provider.serverUrl}/ocs/v2.php/cloud/user?format=json`;
    const response = await httpFetch(ocsUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        'OCS-APIREQUEST': 'true',
        Accept: 'application/json'
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to get Nextcloud user info: ${response.statusText}`);
    }

    const data = await response.json();
    const ocsData = data?.ocs?.data || {};

    return {
      id: ocsData.id,
      displayName: ocsData['display-name'] || ocsData.displayname || ocsData.id,
      email: ocsData.email || null,
      serverUrl: provider.serverUrl
    };
  }

  async isUserAuthenticated(userId, providerId) {
    try {
      const tokens = await this.getUserTokens(userId, providerId);
      const provider = this._getProviderConfig(tokens.providerId);

      // Lightweight reachability check — OCS user endpoint
      const response = await httpFetch(`${provider.serverUrl}/ocs/v2.php/cloud/user?format=json`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokens.accessToken}`,
          'OCS-APIREQUEST': 'true',
          Accept: 'application/json'
        }
      });

      if (!response.ok) {
        logger.info('Nextcloud auth check returned non-OK status', {
          component: 'NextcloudService',
          ...userLogFields(userId),
          status: response.status
        });
        return false;
      }

      return true;
    } catch (error) {
      // A temporary failure says nothing about the connection; let the caller report it.
      if (isUnavailableError(error)) throw error;
      logger.info('User Nextcloud authentication check failed', {
        component: 'NextcloudService',
        ...userLogFields(userId),
        error: error.message
      });
      return false;
    }
  }

  /**
   * Parse a WebDAV PROPFIND multistatus response into a list of items.
   * Uses a minimal regex-based parser — every iHub deployment already
   * controls its dependency tree, so adding an XML parser purely for one
   * endpoint isn't worth it. The Nextcloud PROPFIND response is shallow
   * and predictable, so regex extraction is reliable here.
   *
   * @param {string} xml - The PROPFIND multistatus body
   * @param {string} userRootPrefix - The encoded WebDAV prefix for the
   *   user's storage root (e.g. `/remote.php/dav/files/alice/`). Returned
   *   `path` values are relative to this prefix so each item is
   *   self-contained — callers don't need to remember which folder was
   *   listed to navigate into or download an item.
   */
  _parsePropfindResponse(xml, userRootPrefix) {
    const items = [];
    const responseRegex = /<d:response[\s\S]*?<\/d:response>/g;
    const responses = xml.match(responseRegex) || [];

    // Normalize so the prefix always has a single trailing slash; we
    // compare hrefs in their percent-encoded form (Nextcloud returns
    // them encoded) and only decode when extracting display names.
    const normalizedRoot = userRootPrefix.endsWith('/') ? userRootPrefix : `${userRootPrefix}/`;

    for (const responseXml of responses) {
      const hrefMatch = responseXml.match(/<d:href>([^<]+)<\/d:href>/);
      if (!hrefMatch) continue;

      // Keep `href` percent-encoded for prefix comparison. Decoding it
      // here would break the comparison for any segment containing
      // escaped characters (spaces, `%`, etc.) and could double-decode
      // filenames that happen to contain literal `%`.
      const hrefEncoded = hrefMatch[1];

      if (!hrefEncoded.startsWith(normalizedRoot)) {
        // Skip the user-root entry itself, or anything outside the
        // user's storage (shouldn't happen, but defense in depth).
        continue;
      }

      const isCollection = /<d:resourcetype>[\s\S]*?<d:collection\s*\/>/.test(responseXml);
      const sizeMatch = responseXml.match(/<d:getcontentlength>(\d+)<\/d:getcontentlength>/);
      const mimeMatch = responseXml.match(/<d:getcontenttype>([^<]+)<\/d:getcontenttype>/);
      const modifiedMatch = responseXml.match(/<d:getlastmodified>([^<]+)<\/d:getlastmodified>/);
      const idMatch = responseXml.match(/<oc:fileid>([^<]+)<\/oc:fileid>/);

      // Trim the user-root prefix and any trailing slash (PROPFIND
      // appends `/` to collection hrefs). Then decode each segment
      // exactly once so display names with `%` round-trip correctly.
      const relativeEncoded = hrefEncoded.slice(normalizedRoot.length).replace(/\/$/, '');
      if (relativeEncoded.length === 0) continue; // user-root entry

      const segments = relativeEncoded.split('/').filter(Boolean);
      let decodedSegments;
      try {
        decodedSegments = segments.map(seg => decodeURIComponent(seg));
      } catch {
        // Malformed encoding — fall back to the raw segments rather
        // than throwing and aborting the entire listing.
        decodedSegments = segments;
      }
      const path = decodedSegments.join('/');
      const name = decodedSegments.at(-1) || '';

      items.push({
        // Prefer Nextcloud's stable file id when available; fall back
        // to the path (which is unique within the user's storage).
        id: idMatch ? idMatch[1] : path,
        name,
        path,
        size: sizeMatch ? Number.parseInt(sizeMatch[1], 10) : 0,
        mimeType: mimeMatch ? mimeMatch[1] : null,
        // Guard against non-RFC-1123 timestamps from third-party
        // Nextcloud plugins: `new Date('bogus').toISOString()` throws
        // `RangeError: Invalid time value`, which would abort the
        // whole listing for one bad entry. Fall back to null instead.
        lastModifiedDateTime: (() => {
          if (!modifiedMatch) return null;
          const d = new Date(modifiedMatch[1]);
          return Number.isNaN(d.getTime()) ? null : d.toISOString();
        })(),
        isFolder: isCollection,
        isFile: !isCollection
      });
    }

    return items;
  }

  _buildWebDavPath(username, relativePath = '') {
    // split('/') + filter(Boolean) handles leading/trailing/duplicate
    // slashes without needing a backtracking replace — avoids the
    // polynomial-regex CodeQL warning on user-supplied paths.
    const encoded = (relativePath || '')
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
    return `/remote.php/dav/files/${encodeURIComponent(username)}/${encoded}`;
  }

  /**
   * List items in a folder (relative path within the user's files
   * directory; empty / "/" means the root).
   */
  async listItems(userId, folderPath = '', providerId) {
    const tokens = await this.getUserTokens(userId, providerId);
    const provider = this._getProviderConfig(tokens.providerId);
    const username = await this._resolveNextcloudUsername(userId, tokens, provider);

    const webdavPath = this._buildWebDavPath(username, folderPath);
    const url = `${provider.serverUrl}${webdavPath}`;

    const propfindBody = `<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getcontenttype/>
    <d:getlastmodified/>
    <oc:fileid/>
  </d:prop>
</d:propfind>`;

    const response = await httpFetch(url, {
      method: 'PROPFIND',
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        Depth: '1',
        'Content-Type': 'application/xml'
      },
      body: propfindBody
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw nextcloudAuthRequired(tokens.providerId);
      }
      if (response.status === 404) {
        throw new Error(`Nextcloud folder not found: ${folderPath || '/'}`);
      }
      throw new Error(`Failed to list Nextcloud items: ${response.statusText}`);
    }

    // Cap the PROPFIND body so a runaway folder (or malicious server)
    // can't OOM the worker; 10 MiB comfortably handles realistic
    // folder sizes since each entry is a few hundred bytes of XML.
    const buf = await readBoundedBody(response, MAX_PROPFIND_BYTES, 'Nextcloud PROPFIND response');
    const xml = buf.toString('utf8');
    // Pass the *user-root* prefix (not the listed-folder path) so each
    // returned item carries its full path relative to the user's
    // storage root — that keeps `item.path` self-contained for the
    // client and avoids surprises when navigating into nested folders.
    const userRootPrefix = this._buildWebDavPath(username, '');
    const items = this._parsePropfindResponse(xml, userRootPrefix);
    // PROPFIND with Depth: 1 also returns the listed folder itself as
    // the first response; strip it out so the client sees only the
    // folder's contents.
    const normalizedFolder = (folderPath || '').split('/').filter(Boolean).join('/');
    return normalizedFolder.length > 0
      ? items.filter(item => item.path !== normalizedFolder)
      : items;
  }

  /**
   * Search files inside a single folder by filename.
   *
   * This is intentionally NOT recursive: we issue one PROPFIND with
   * `Depth: 1` (via `listItems`) and filter by substring match on the
   * client. A true global search would use WebDAV SEARCH (RFC 5323),
   * which Nextcloud does support, but the response shape varies between
   * major versions and the picker UX only needs in-folder lookup.
   */
  async searchItems(userId, query, folderPath = '', providerId) {
    if (!query || query.trim().length === 0) return [];

    const items = await this.listItems(userId, folderPath, providerId);
    const needle = query.trim().toLowerCase();
    return items.filter(item => item.name.toLowerCase().includes(needle));
  }

  /**
   * Download a file by its relative path within the user's Nextcloud
   * storage. Returns the file content as a Buffer plus metadata, with
   * `lastModified` (ISO) from the response's `Last-Modified`.
   *
   * @param {string} userId
   * @param {string} filePath
   * @param {string} [providerId]
   * @param {{signal?: AbortSignal}} [options] - `signal` aborts the requests,
   *   body included
   */
  async downloadFile(userId, filePath, providerId, { signal } = {}) {
    if (!filePath) throw new Error('filePath is required');

    const tokens = await this.getUserTokens(userId, providerId);
    const provider = this._getProviderConfig(tokens.providerId);
    const username = await this._resolveNextcloudUsername(userId, tokens, provider, { signal });

    const webdavPath = this._buildWebDavPath(username, filePath);
    const url = `${provider.serverUrl}${webdavPath}`;

    const response = await httpFetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`
      },
      ...(signal ? { signal } : {})
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw nextcloudAuthRequired(tokens.providerId);
      }
      if (response.status === 404) {
        throw new Error(`Nextcloud file not found: ${filePath}`);
      }
      throw new Error(`Failed to download Nextcloud file: ${response.statusText}`);
    }

    const segments = filePath.split('/').filter(Boolean);
    const name = segments.at(-1) || 'download';
    const mimeType = response.headers.get('content-type') || 'application/octet-stream';
    const sizeHeader = response.headers.get('content-length');
    const size = sizeHeader ? Number.parseInt(sizeHeader, 10) : 0;
    const modified = Date.parse(response.headers.get('last-modified') || '');

    // Cap download bytes so a single huge file (intentional or not)
    // can't OOM the worker. The client also enforces a per-file upload
    // cap (`uploadConfig.maxFileSizeMB`), but that is bypassable by
    // calling this endpoint directly — the real safety belt belongs
    // here on the server.
    const content = await readBoundedBody(response, MAX_DOWNLOAD_BYTES, 'Nextcloud download');

    return {
      id: filePath,
      name,
      mimeType,
      size,
      lastModified: Number.isFinite(modified) ? new Date(modified).toISOString() : null,
      content
    };
  }
}

export default new NextcloudService();
