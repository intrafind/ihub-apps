// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import tokenStorage from '../TokenStorageService.js';
import { httpFetch } from '../../utils/httpConfig.js';
import { JIRA_INSTANCE_ID, getJiraConfig, isJiraConfigured } from './jiraConfig.js';
import { errorTypeOf, isJiraIssueKey, projectRefOf } from './jiraProjects.js';
import { PROJECT_KEY_PATTERN } from '../../validators/integrationsConfigSchema.js';
import credentialService from '../CredentialService.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../AuditLogService.js';
import { recordSecurityEvent } from '../../telemetry/metrics.js';
import { userLogFields } from '../../telemetry/identity.js';
import { isUnavailableError } from './oauthRefreshError.js';
import { createFixedEndpointStrategy } from './auth/strategies/fixedEndpoint.js';
import { getIntegrationConnectionService } from './auth/IntegrationConnectionService.js';
import { isIntegrationAuthRequired } from './auth/integrationAuthRequired.js';
import { tokenStorageIdFor } from './auth/tokenSecrets.js';
import { ATLASSIAN_ISSUER } from './auth/connectionProviders.js';

/** What a Jira sign-in asks for; `offline_access` is required for a refresh token. */
const JIRA_SCOPES = Object.freeze([
  'read:jira-user',
  'read:jira-work',
  'write:jira-work',
  'offline_access'
]);

/** How many projects one page of Jira's project search returns, and how many iHub lists. */
const PROJECT_PAGE_SIZE = 50;
/** How many issue types of a project one request asks for. */
const ISSUE_TYPE_PAGE_SIZE = 100;

export const MAX_LISTED_PROJECTS = 1000;

/**
 * Text as the Atlassian document format Jira Cloud requires: a paragraph per
 * line, blank lines left out.
 * @param {string} text
 * @returns {Object}
 */
function adfText(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .filter(line => line.trim());
  return {
    version: 1,
    type: 'doc',
    content: lines.map(line => ({ type: 'paragraph', content: [{ type: 'text', text: line }] }))
  };
}

/**
 * The issue key, once it is known to be one: any other text would change
 * which Jira API path the user's token is sent to.
 * @param {unknown} issueKey
 * @returns {string}
 * @throws {ServiceError} `BAD_REQUEST`
 */
function requireIssueKey(issueKey) {
  if (!isJiraIssueKey(issueKey)) {
    throw new ServiceError('BAD_REQUEST', 'The issue key must look like DEMO-42');
  }
  return issueKey;
}

/** The same for the key of a project. */
function requireProjectKey(projectKey) {
  if (!PROJECT_KEY_PATTERN.test(projectKey)) {
    throw new ServiceError('BAD_REQUEST', 'The project key must look like DEMO');
  }
  return projectKey;
}

/**
 * The security event of an attachment address outside the user's Jira
 * (`ihub.security.events`); who it was is in the audit log, never on the metric.
 */
export const ADDRESS_REFUSED_EVENT = 'jira_attachment_address_refused';

/** A Jira attachment id: the number Jira gives it, in decimal digits. */
const ATTACHMENT_ID = /^\d+$/;

/**
 * Whether a value is a Jira attachment id. Anything else (`../myself`, `12a`,
 * an empty string) would change which Jira API path the user's token is sent
 * to, so it is refused before anything is asked.
 *
 * @param {unknown} attachmentId - From a URL path or a tool call; a model may send a number.
 * @returns {boolean}
 *
 * @example
 * isJiraAttachmentId('10001');        // true
 * isJiraAttachmentId('../../myself'); // false
 */
export function isJiraAttachmentId(attachmentId) {
  if (typeof attachmentId === 'number') {
    return Number.isSafeInteger(attachmentId) && attachmentId >= 0;
  }
  return typeof attachmentId === 'string' && ATTACHMENT_ID.test(attachmentId);
}

/**
 * Throw `BAD_REQUEST` unless the value is a Jira attachment id ({@link isJiraAttachmentId}).
 * @param {unknown} attachmentId
 * @throws {ServiceError}
 */
function requireAttachmentId(attachmentId) {
  if (!isJiraAttachmentId(attachmentId)) {
    throw new ServiceError('BAD_REQUEST', 'Invalid attachment ID');
  }
}

/**
 * The origin of a URL, or null when the value is no URL.
 * @param {unknown} value
 * @returns {string|null}
 */
function originOf(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * The length of the body a `fetch` response hands over, from its own
 * `Content-Length`, or undefined when it names none that holds. A compressed
 * body is handed over decompressed, so its `Content-Length` (of the compressed
 * bytes) does not hold; the size in Jira's metadata is no length of these bytes
 * either.
 *
 * @param {Headers} headers - The headers of the content response.
 * @returns {number|undefined} the length in bytes, or undefined to send the body chunked
 */
function bodyLength(headers) {
  const encoding = headers.get('content-encoding');
  if (encoding && encoding.trim().toLowerCase() !== 'identity') return undefined;
  const length = headers.get('content-length');
  if (!/^\d+$/.test(length ?? '')) return undefined;
  const bytes = Number(length);
  return Number.isSafeInteger(bytes) ? bytes : undefined;
}

/**
 * JIRA Service for comprehensive ticket management integration: the Jira
 * Cloud API as the signed-in user. The user's Atlassian connection (OAuth 2.0
 * with PKCE, token storage, refresh, disconnect) runs through the shared
 * OAuth client and the connection service; this service declares Atlassian's
 * endpoints (`oauthStrategy`) and calls the API.
 */
class JiraService {
  constructor() {
    this.serviceName = 'jira';

    // Use Atlassian Cloud OAuth endpoints (NOT your site URL)
    this.tokenUrl = 'https://auth.atlassian.com/oauth/token';
    this.authUrl = 'https://auth.atlassian.com/authorize';
    this.resourcesUrl = 'https://api.atlassian.com/oauth/token/accessible-resources';

    // API base will be determined after getting cloudId
    this.apiUrlBase = 'https://api.atlassian.com/ex/jira';
  }

  /**
   * The Jira settings of the installed integration `jira` (see jiraConfig.js).
   * @returns {Object} Jira config with baseUrl, clientId, clientSecretRef, redirectUri, enabled
   */
  getConfig() {
    return getJiraConfig();
  }

  /**
   * Check if Jira is fully configured and enabled.
   * @returns {boolean} True if enabled and has required OAuth credentials
   */
  isConfigured() {
    return isJiraConfigured(this.getConfig());
  }

  /**
   * Atlassian Cloud's authorization server for the shared OAuth client
   * (`auth/OAuthUserClient.js`): OAuth 2.0 (3LO) with PKCE, the Jira scopes
   * plus `offline_access` (so a refresh token is issued), the
   * `api.atlassian.com` audience and a consent prompt. The sign-in, the token
   * exchange, storage, refresh and disconnect run through the connection
   * service; this only says where and as whom.
   * @returns {import('./auth/OAuthUserClient.js').OAuthStrategy}
   * @throws {Error} When the installation has no client id
   */
  oauthStrategy() {
    const jiraConfig = this.getConfig();
    return createFixedEndpointStrategy({
      id: 'fixed:jira',
      issuer: ATLASSIAN_ISSUER,
      authorizationEndpoint: this.authUrl,
      tokenEndpoint: this.tokenUrl,
      clientId: jiraConfig.clientId,
      clientSecret: () => credentialService.resolveSecret(jiraConfig.clientSecretRef),
      scopes: JIRA_SCOPES,
      extraAuthorizationParams: {
        audience: 'api.atlassian.com',
        access_type: 'offline',
        prompt: 'consent'
      }
    });
  }

  /**
   * Get accessible Atlassian resources (to find cloudId)
   */
  async getAccessibleResources(accessToken) {
    try {
      const response = await httpFetch(this.resourcesUrl, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        logger.error('Error fetching accessible resources', {
          component: 'JiraService',
          error: errorData
        });
        throw new Error('Failed to fetch accessible resources');
      }

      return await response.json();
    } catch (error) {
      if (error.message === 'Failed to fetch accessible resources') throw error;
      logger.error('Error fetching accessible resources', { component: 'JiraService', error });
      throw new Error('Failed to fetch accessible resources');
    }
  }

  /**
   * The Jira site the user's token is for, as Atlassian lists it among the
   * accessible resources: `{ id, name, url, scopes }`, `id` being the cloud id.
   * @param {string} accessToken
   * @returns {Promise<{ id: string, url?: string }>}
   */
  async getJiraResource(accessToken) {
    const resources = await this.getAccessibleResources(accessToken);

    // Find JIRA resource
    const jiraResource = resources.find(
      resource =>
        (resource.name && resource.name.toLowerCase().includes('jira')) ||
        (resource.scopes && resource.scopes.includes('read:jira-user'))
    );

    if (!jiraResource) {
      throw new Error('No JIRA resource found in accessible resources');
    }

    return jiraResource;
  }

  /**
   * Get the JIRA cloud ID for API calls
   */
  async getJiraCloudId(accessToken) {
    return (await this.getJiraResource(accessToken)).id;
  }

  /**
   * The Jira Cloud API URL of an endpoint of one cloud id.
   * @param {string} cloudId
   * @param {string} endpoint - Starting with `/`, e.g. `/attachment/10001`.
   * @returns {string}
   */
  apiUrlFor(cloudId, endpoint) {
    return `${this.apiUrlBase}/${cloudId}/rest/api/3${endpoint}`;
  }

  /**
   * Build API URL for JIRA Cloud calls
   */
  async buildApiUrl(accessToken, endpoint) {
    return this.apiUrlFor(await this.getJiraCloudId(accessToken), endpoint);
  }

  /**
   * The address of an attachment's bytes, as Jira's attachment metadata names
   * it (`content`), once it is known to belong to the user's Jira: the user's
   * token is sent there. Trusted are the Jira site configured for the
   * installation (`siteUrl`), the site Atlassian reports for the user's cloud
   * id, and the API gateway below that cloud id. A redirect from there to
   * another host does not carry the token (node-fetch drops it).
   *
   * Any other address is a security event: it is counted
   * ({@link ADDRESS_REFUSED_EVENT}), audited with the user and the integration
   * only, and logged with its host only. The file name, the path and the query
   * stay out of all three.
   *
   * @param {unknown} contentUrl - `content` of the attachment metadata.
   * @param {{ id: string, url?: string }} resource - The user's Jira site ({@link getJiraResource}).
   * @param {Object} [context]
   * @param {string} [context.userId] - Whose token it is, for the audit entry.
   * @returns {string} the URL to fetch
   * @throws {ServiceError} `UPSTREAM_ERROR` (502) for any other address
   */
  attachmentContentUrl(contentUrl, resource, { userId } = {}) {
    let url = null;
    try {
      url = typeof contentUrl === 'string' ? new URL(contentUrl) : null;
    } catch {
      url = null;
    }
    if (url && /^https?:$/.test(url.protocol) && !url.username && !url.password) {
      const gateway = new URL(`${this.apiUrlFor(resource.id, '')}/`);
      if (url.origin === gateway.origin && url.pathname.startsWith(gateway.pathname)) {
        return url.href;
      }
      const sites = [originOf(this.getConfig().baseUrl), originOf(resource.url)];
      if (sites.includes(url.origin)) return url.href;
    }
    logger.warn('Refused a Jira attachment address outside the Jira site', {
      component: 'JiraService',
      host: url?.host ?? null
    });
    recordSecurityEvent(ADDRESS_REFUSED_EVENT);
    logAudit({
      actor: { id: userId },
      action: 'read',
      resource: 'integration',
      resourceId: JIRA_INSTANCE_ID,
      result: 'failure',
      summary: 'Refused a Jira attachment address outside the Jira site'
    });
    throw new ServiceError(
      'UPSTREAM_ERROR',
      'Jira named an attachment address outside the Jira site',
      { status: 502 }
    );
  }

  /**
   * The user's Atlassian tokens, refreshed when they expired (or after a
   * 401 with `forceRefresh`). The connection service owns the lifecycle: a
   * refused refresh token ends the connection, a temporary failure keeps it.
   * @param {string} userId
   * @param {Object} [options]
   * @param {boolean} [options.forceRefresh]
   * @param {string} [options.usedAccessToken]
   * @returns {Promise<{accessToken: string, refreshToken?: string, expiresIn?: number, scope?: string}>}
   * @throws {IntegrationAuthRequiredError} `User not authenticated with JIRA` / `JIRA authentication expired. …`
   */
  async getUserTokens(userId, options = {}) {
    try {
      return await getIntegrationConnectionService().getUserTokens({
        installationId: JIRA_INSTANCE_ID,
        userId,
        ...options
      });
    } catch (error) {
      if (isIntegrationAuthRequired(error) || isUnavailableError(error)) throw error;
      logger.error('Error retrieving user tokens', { component: 'JiraService', error });
      throw new Error('Failed to retrieve user tokens');
    }
  }

  /**
   * Disconnect the user's Atlassian account (audit `connection.revoke`).
   * @param {string} userId
   * @param {import('express').Request} [req] - For the audit entry
   * @returns {Promise<boolean>} Whether tokens were removed
   */
  async deleteUserTokens(userId, req) {
    try {
      const { removed } = await getIntegrationConnectionService().disconnect({
        installationId: JIRA_INSTANCE_ID,
        userId,
        req
      });
      return removed;
    } catch (error) {
      logger.error('Error deleting user tokens', { component: 'JiraService', error });
      return false;
    }
  }

  /**
   * Make authenticated JIRA Cloud API request using the cloud gateway
   */
  async makeApiRequest(endpoint, method = 'GET', data = null, userId, retryCount = 0) {
    const maxRetries = 1; // Allow one retry for token refresh

    try {
      const tokens = await this.getUserTokens(userId);

      // Build the full API URL using cloud gateway
      const apiUrl = await this.buildApiUrl(tokens.accessToken, endpoint);

      const fetchOptions = {
        method,
        headers: {
          Authorization: `Bearer ${tokens.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json'
        }
      };

      if (data && (method === 'POST' || method === 'PUT')) {
        fetchOptions.body = JSON.stringify(data);
      }

      const response = await httpFetch(apiUrl, fetchOptions);

      if (!response.ok) {
        if (response.status === 401 && retryCount < maxRetries) {
          logger.info('Received 401 error, attempting to force token refresh and retry', {
            component: 'JiraService',
            attempt: retryCount + 1,
            maxAttempts: maxRetries + 1
          });

          // A refused refresh token ends the connection inside the service
          // (and surfaces as "authentication expired"); a temporary failure
          // keeps the tokens.
          await this.getUserTokens(userId, {
            forceRefresh: true,
            usedAccessToken: tokens.accessToken
          });
          return await this.makeApiRequest(endpoint, method, data, userId, retryCount + 1);
        } else if (response.status === 401) {
          throw new Error('JIRA authentication required. Please reconnect your account.');
        }

        const errorData = await response.json().catch(() => ({}));
        // Jira's own words can quote what a person wrote; they stay out of the log.
        logger.error('JIRA API request failed', {
          component: 'JiraService',
          status: response.status
        });
        throw new Error(
          `JIRA API error: ${errorData.errorMessages?.[0] || Object.values(errorData.errors ?? {})[0] || response.statusText}`
        );
      }

      if (response.status === 204) return null;
      return await response.json();
    } catch (error) {
      // Re-throw known errors
      if (
        isIntegrationAuthRequired(error) ||
        isUnavailableError(error) ||
        error.message.includes('JIRA authentication') ||
        error.message.includes('JIRA API error')
      ) {
        throw error;
      }
      // The code says why Jira was not reached (`ECONNREFUSED`, a TLS code); the message of a
      // broken answer would quote it.
      logger.error('JIRA API request failed', {
        component: 'JiraService',
        errorType: error.cause?.code ?? errorTypeOf(error)
      });
      throw new Error(`JIRA API error: ${error.message}`);
    }
  }

  /**
   * The projects the person's Atlassian account can see, by name.
   *
   * @param {Object} params
   * @param {string} params.userId
   * @param {string} [params.query] - part of a project's name or key
   * @param {number} [params.maxProjects] - stop after this many
   * @returns {Promise<{projects: Array<{key: string, id: string, name: string, type: string|null}>,
   *   truncated: boolean}>}
   */
  async listProjects({ userId, query, maxProjects = MAX_LISTED_PROJECTS }) {
    const projects = [];
    let startAt = 0;
    for (;;) {
      const params = new URLSearchParams({
        startAt,
        maxResults: PROJECT_PAGE_SIZE,
        orderBy: 'name',
        ...(query ? { query } : {})
      });
      const page = await this.makeApiRequest(`/project/search?${params}`, 'GET', null, userId);
      const values = page?.values ?? [];
      projects.push(
        ...values.map(project => ({
          ...projectRefOf(project),
          name: project.name,
          type: project.projectTypeKey ?? null
        }))
      );
      const last = page?.isLast !== false || values.length === 0;
      if (last || projects.length >= maxProjects) {
        return {
          projects: projects.slice(0, maxProjects),
          truncated: !last || projects.length > maxProjects
        };
      }
      startAt += values.length;
    }
  }

  /**
   * The project an issue is in now, and the ids of its attachments. An old key of a moved issue names another one.
   * @param {{issueKey: string, userId: string}} params
   * @returns {Promise<{project: {key: string, id?: string}, attachmentIds: string[]}>}
   */
  async getIssueProject({ issueKey, userId }) {
    const data = await this.makeApiRequest(
      `/issue/${requireIssueKey(issueKey)}?fields=project,attachment`,
      'GET',
      null,
      userId
    );
    return {
      project: projectRefOf(data.fields.project),
      attachmentIds: (data.fields.attachment ?? []).map(attachment => String(attachment.id))
    };
  }

  /**
   * A project with the key it has now. Jira also takes the keys it had before.
   * @param {{projectKey: string, userId: string}} params
   * @returns {Promise<{key: string, id?: string}>}
   */
  async getProject({ projectKey, userId }) {
    const project = await this.makeApiRequest(
      `/project/${requireProjectKey(projectKey)}`,
      'GET',
      null,
      userId
    );
    return projectRefOf(project);
  }

  /**
   * The issue types a person can create in a project.
   * @param {{projectKey: string, userId: string}} params
   * @returns {Promise<string[]>} their names, sub-tasks left out
   */
  async getIssueTypes({ projectKey, userId }) {
    const types = [];
    for (;;) {
      const params = new URLSearchParams({
        startAt: types.length,
        maxResults: ISSUE_TYPE_PAGE_SIZE
      });
      const page = await this.makeApiRequest(
        `/issue/createmeta/${requireProjectKey(projectKey)}/issuetypes?${params}`,
        'GET',
        null,
        userId
      );
      const values = page?.issueTypes ?? page?.values ?? [];
      types.push(...values);
      if (values.length === 0 || types.length >= (page.total ?? 0)) break;
    }
    return types.filter(type => type.subtask !== true).map(type => type.name);
  }

  /**
   * Create an issue.
   * @param {{projectKey: string, issueType: string, summary: string, description?: string,
   *   labels?: string[], userId: string}} params
   * @returns {Promise<{id: string, key: string}>}
   */
  async createTicket({ projectKey, issueType, summary, description, labels, userId }) {
    const created = await this.makeApiRequest(
      '/issue',
      'POST',
      {
        fields: {
          project: { key: projectKey },
          issuetype: { name: issueType },
          summary,
          ...(description ? { description: adfText(description) } : {}),
          ...(labels?.length ? { labels } : {})
        }
      },
      userId
    );
    return { id: created.id, key: created.key };
  }

  /**
   * Search JIRA tickets using JQL
   */
  async searchTickets({ jql, maxResults = 50, pageToken, userId }) {
    try {
      const params = new URLSearchParams({
        jql,
        maxResults: Math.min(maxResults, 100),
        fields:
          'key,summary,status,assignee,reporter,created,updated,priority,issuetype,description,project',
        expand: 'renderedFields',
        ...(pageToken ? { nextPageToken: pageToken } : {})
      });

      const data = await this.makeApiRequest(`/search/jql?${params}`, 'GET', null, userId);

      return {
        total: data.total,
        startAt: data.startAt,
        maxResults: data.maxResults,
        ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
        issues: data.issues.map(issue => ({
          key: issue.key,
          projectRef: issue.fields.project,
          summary: issue.fields.summary,
          status: issue.fields.status?.name,
          assignee: issue.fields.assignee?.displayName,
          reporter: issue.fields.reporter?.displayName,
          created: issue.fields.created,
          updated: issue.fields.updated,
          priority: issue.fields.priority?.name,
          issueType: issue.fields.issuetype?.name,
          description: issue.renderedFields?.description || issue.fields.description
        }))
      };
    } catch (error) {
      logger.error('Error searching JIRA tickets', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Get detailed information about a JIRA ticket
   */
  async getTicket({ issueKey, includeComments = true, userId }) {
    try {
      const expand = includeComments ? 'renderedFields,comments' : 'renderedFields';
      const data = await this.makeApiRequest(
        `/issue/${requireIssueKey(issueKey)}?expand=${expand}`,
        'GET',
        null,
        userId
      );

      const ticket = {
        key: data.key,
        projectRef: data.fields.project,
        summary: data.fields.summary,
        description: data.renderedFields?.description || data.fields.description,
        status: data.fields.status?.name,
        assignee: data.fields.assignee?.displayName,
        reporter: data.fields.reporter?.displayName,
        created: data.fields.created,
        updated: data.fields.updated,
        priority: data.fields.priority?.name,
        issueType: data.fields.issuetype?.name,
        project: data.fields.project?.name,
        labels: data.fields.labels || [],
        fixVersions: data.fields.fixVersions?.map(v => v.name) || [],
        components: data.fields.components?.map(c => c.name) || [],
        attachments:
          data.fields.attachment?.map(att => ({
            id: att.id,
            filename: att.filename,
            size: att.size,
            mimeType: att.mimeType,
            author: att.author?.displayName,
            created: att.created
          })) || []
      };

      if (includeComments && data.fields.comment?.comments) {
        ticket.comments = data.fields.comment.comments.map(comment => ({
          id: comment.id,
          author: comment.author?.displayName,
          body: comment.body,
          created: comment.created,
          updated: comment.updated
        }));
      }

      return ticket;
    } catch (error) {
      logger.error('Error getting JIRA ticket', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Add a comment to a JIRA ticket
   */
  async addComment({ issueKey, comment, userId }) {
    try {
      const commentData = { body: adfText(comment) };

      const response = await this.makeApiRequest(
        `/issue/${requireIssueKey(issueKey)}/comment`,
        'POST',
        commentData,
        userId
      );

      return {
        id: response.id,
        author: response.author?.displayName,
        body: response.body,
        created: response.created
      };
    } catch (error) {
      logger.error('Error adding comment to JIRA ticket', { component: 'JiraService', error });
      throw error;
    }
  }

  /**
   * Get available transitions for a ticket
   */
  async getTransitions({ issueKey, userId }) {
    try {
      const data = await this.makeApiRequest(
        `/issue/${requireIssueKey(issueKey)}/transitions`,
        'GET',
        null,
        userId
      );

      return {
        transitions: data.transitions.map(transition => ({
          id: transition.id,
          name: transition.name,
          to: {
            id: transition.to.id,
            name: transition.to.name,
            description: transition.to.description
          }
        }))
      };
    } catch (error) {
      logger.error('Error getting JIRA ticket transitions', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Transition a ticket to a new status
   */
  async transitionTicket({ issueKey, transitionId, comment = null, userId }) {
    try {
      const transitionData = {
        transition: {
          id: Number.parseInt(transitionId, 10) // Convert to integer as required by JIRA API
        }
      };

      if (comment) {
        transitionData.update = { comment: [{ add: { body: adfText(comment) } }] };
      }

      await this.makeApiRequest(
        `/issue/${requireIssueKey(issueKey)}/transitions`,
        'POST',
        transitionData,
        userId
      );

      // Get updated ticket information
      const updatedTicket = await this.getTicket({ issueKey, includeComments: false, userId });

      return {
        success: true,
        newStatus: updatedTicket.status,
        message: `Ticket ${issueKey} successfully transitioned to ${updatedTicket.status}`
      };
    } catch (error) {
      logger.error('Error transitioning JIRA ticket', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Get attachment content for proxy streaming
   */
  async getAttachmentProxy({ attachmentId, userId }) {
    requireAttachmentId(attachmentId);
    try {
      const tokens = await this.getUserTokens(userId);

      // Get attachment metadata using the cloud API
      const resource = await this.getJiraResource(tokens.accessToken);
      const apiUrl = this.apiUrlFor(resource.id, `/attachment/${attachmentId}`);
      const metaResponse = await httpFetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${tokens.accessToken}`,
          Accept: 'application/json'
        }
      });

      if (!metaResponse.ok) {
        throw new Error(`Failed to get attachment metadata: ${metaResponse.statusText}`);
      }

      const attachmentInfo = await metaResponse.json();
      const contentUrl = this.attachmentContentUrl(attachmentInfo.content, resource, { userId });

      // Get attachment content as stream
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 60000);
      const contentResponse = await httpFetch(contentUrl, {
        headers: {
          Authorization: `Bearer ${tokens.accessToken}`,
          Accept: '*/*'
        },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!contentResponse.ok) {
        throw new Error(`Failed to download attachment: ${contentResponse.statusText}`);
      }

      return {
        filename: attachmentInfo.filename,
        mimeType: attachmentInfo.mimeType,
        size: attachmentInfo.size,
        contentLength: bodyLength(contentResponse.headers),
        stream: contentResponse.body
      };
    } catch (error) {
      logger.error('Error getting JIRA attachment for proxy', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Get attachment content
   */
  async getAttachment({ attachmentId, returnBase64 = false, userId }) {
    requireAttachmentId(attachmentId);
    try {
      const tokens = await this.getUserTokens(userId);

      // Get attachment metadata using the cloud API
      const resource = await this.getJiraResource(tokens.accessToken);
      const apiUrl = this.apiUrlFor(resource.id, `/attachment/${attachmentId}`);
      const metaResponse = await httpFetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${tokens.accessToken}`,
          Accept: 'application/json'
        }
      });

      if (!metaResponse.ok) {
        throw new Error(`Failed to get attachment metadata: ${metaResponse.statusText}`);
      }

      const attachmentInfo = await metaResponse.json();

      // Neither the file name nor the address of the bytes is logged.
      logger.info('Attachment metadata retrieved', {
        component: 'JiraService',
        attachmentId,
        mimeType: attachmentInfo.mimeType,
        size: attachmentInfo.size
      });

      // The user's token goes only to an address of the user's Jira
      const contentUrl = this.attachmentContentUrl(attachmentInfo.content, resource, { userId });

      logger.info('Downloading attachment', { component: 'JiraService', attachmentId });

      // Get attachment content with proper authorization
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      let contentResponse;
      try {
        contentResponse = await httpFetch(contentUrl, {
          headers: {
            Authorization: `Bearer ${tokens.accessToken}`,
            Accept: '*/*'
          },
          signal: controller.signal
        });

        if (!contentResponse.ok) {
          throw new Error(`Failed to download attachment: ${contentResponse.statusText}`);
        }

        if (returnBase64) {
          // Keep timeout active until body is fully consumed
          const buffer = Buffer.from(await contentResponse.arrayBuffer());
          const base64Content = buffer.toString('base64');
          return {
            filename: attachmentInfo.filename,
            mimeType: attachmentInfo.mimeType,
            size: attachmentInfo.size,
            content: base64Content
          };
        } else {
          return {
            filename: attachmentInfo.filename,
            mimeType: attachmentInfo.mimeType,
            size: attachmentInfo.size,
            downloadUrl: contentUrl
          };
        }
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      logger.error('Error getting JIRA attachment', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Check if user has valid JIRA authentication
   * This method attempts to get tokens and refresh if needed
   */
  async isUserAuthenticated(userId) {
    try {
      // Try to get tokens - this will attempt refresh if expired
      await this.getUserTokens(userId);

      // Double-check by trying to make a lightweight API call
      await this.makeApiRequest('/myself', 'GET', null, userId);

      logger.info('User has valid JIRA authentication', {
        component: 'JiraService',
        ...userLogFields(userId)
      });
      return true;
    } catch (error) {
      logger.info('User JIRA authentication failed', {
        component: 'JiraService',
        ...userLogFields(userId),
        error
      });
      return false;
    }
  }

  /**
   * Get user's JIRA account information
   */
  async getUserInfo(userId) {
    try {
      const data = await this.makeApiRequest('/myself', 'GET', null, userId);

      return {
        accountId: data.accountId,
        displayName: data.displayName,
        emailAddress: data.emailAddress,
        avatarUrls: data.avatarUrls,
        active: data.active,
        accountType: data.accountType
      };
    } catch (error) {
      logger.error('Error getting JIRA user info', {
        component: 'JiraService',
        errorType: errorTypeOf(error)
      });
      throw error;
    }
  }

  /**
   * Get token expiration info for monitoring
   */
  async getTokenExpirationInfo(userId) {
    try {
      const metadata = await tokenStorage.getTokenMetadata(
        tokenStorageIdFor(userId),
        this.serviceName
      );
      const now = new Date();
      const expiresAt = new Date(metadata.expiresAt);
      const minutesUntilExpiry = Math.floor((expiresAt - now) / (1000 * 60));

      return {
        expiresAt: metadata.expiresAt,
        minutesUntilExpiry,
        isExpiring: minutesUntilExpiry <= 10, // Consider expiring if less than 10 minutes
        isExpired: metadata.expired
      };
    } catch (error) {
      return {
        expiresAt: null,
        minutesUntilExpiry: 0,
        isExpiring: true,
        isExpired: true
      };
    }
  }
}

// Export singleton instance
export default new JiraService();
