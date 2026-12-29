// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// JIRA Integration Tool
// Provides comprehensive JIRA ticket management capabilities

import JiraService, { isJiraAttachmentId } from '../services/integrations/JiraService.js';
import {
  contentOfProjects,
  errorTypeOf,
  hasProjectSettings,
  projectAccess,
  projectRefOf
} from '../services/integrations/jiraProjects.js';
import logger from '../utils/logger.js';
import { auditRefusal } from '../services/run/runAudit.js';
import { JIRA_INSTANCE_ID } from '../services/integrations/jiraConfig.js';
import { getIntegrationConnectionService } from '../services/integrations/auth/IntegrationConnectionService.js';
import {
  INTEGRATION_AUTH_REASONS,
  integrationAuthRequiredResult,
  isIntegrationAuthRequired
} from '../services/integrations/auth/integrationAuthRequired.js';

/**
 * The structured "connect first" result when the caller has no usable Jira
 * connection, or null when they do. Resolves the caller's **own** connection
 * (in a scheduled run: the task owner's), never anybody else's.
 *
 * @param {Object} user - The caller (params.user)
 * @param {string} message - What to tell the user when they never connected
 * @returns {Promise<Object|null>}
 */
async function jiraConnectionMissing(user, message) {
  const principal = { type: 'user', id: user?.id ? String(user.id) : '' };
  const resolved =
    user?.id && user.id !== 'anonymous'
      ? await getIntegrationConnectionService().resolve(principal, JIRA_INSTANCE_ID)
      : { ok: false, error: { reason: INTEGRATION_AUTH_REASONS.NOT_CONNECTED } };
  if (resolved.ok) return null;
  const reason = resolved.error?.reason || INTEGRATION_AUTH_REASONS.NOT_CONNECTED;
  return integrationAuthRequiredResult({
    integration: JIRA_INSTANCE_ID,
    reason,
    message:
      reason === INTEGRATION_AUTH_REASONS.NOT_CONNECTED
        ? message
        : 'JIRA authentication expired. Please reconnect your account.'
  });
}

/**
 * The "connect first" result for an error a Jira call threw because the
 * connection could not be used (refresh token refused, revoked), or null.
 * @param {Error} error
 * @returns {Object|null}
 */
function jiraAuthFailure(error) {
  if (
    !isIntegrationAuthRequired(error) &&
    !/authentication (required|expired)/i.test(error?.message || '')
  ) {
    return null;
  }
  return integrationAuthRequiredResult({
    integration: JIRA_INSTANCE_ID,
    reason: error.reason || INTEGRATION_AUTH_REASONS.EXPIRED,
    message: 'JIRA authentication expired. Please reconnect your account.'
  });
}

/** A call an admin's settings for the project do not allow. */
class JiraProjectRefusal extends Error {
  constructor(message, projectKey) {
    super(message);
    this.projectKey = projectKey;
  }
}

/** Refuse a project the admin left out, or a change in a read-only one. */
function refuseProject(project, change) {
  const readable = projectAccess(project) === 'read';
  throw new JiraProjectRefusal(
    change && readable
      ? `An administrator set the Jira project ${project.key} to read only. Nothing was changed.`
      : 'An administrator does not allow this Jira project here.',
    project.key
  );
}

/**
 * Hold a call to what an admin set for the issue's project, and report whose
 * content it is. The project is asked from Jira: an issue key can be an old
 * one of an issue that moved. Asks nothing while no project has settings.
 *
 * @param {Object} params
 * @param {string} params.issueKey
 * @param {string} params.userId
 * @param {boolean} [params.change=false] - the call changes the issue
 * @param {(content: 'company'|'outside') => void} [params.reportContent]
 * @returns {Promise<{project: {key: string, id?: string}, attachmentIds: string[]}|null>}
 * @throws {JiraProjectRefusal}
 */
async function admitIssue({ issueKey, userId, change = false, reportContent }) {
  if (!hasProjectSettings()) return null;
  const issue = await JiraService.getIssueProject({ issueKey, userId });
  admitProject({ project: issue.project, change, reportContent });
  return issue;
}

/** {@link admitIssue} for a project that is known already. */
function admitProject({ project, change = false, reportContent }) {
  const access = projectAccess(project);
  if (access === 'none' || (change && access !== 'write')) refuseProject(project, change);
  const content = contentOfProjects([project]);
  if (content) reportContent?.(content);
}

/** The result of a refused call, which is audited, or null for any other error. */
function projectRefusal(error, user) {
  if (!(error instanceof JiraProjectRefusal)) return null;
  const code = 'PROJECT_NOT_ALLOWED';
  auditRefusal({
    principal: user,
    resource: 'integration',
    resourceId: JIRA_INSTANCE_ID,
    code,
    summary: `Refused a Jira action: an admin does not allow it in project ${error.projectKey}`
  });
  return { error: code, message: error.message };
}

/** How many pages of a search are read to fill up what the admin's settings leave out. */
const MAX_SEARCH_PAGES = 5;

/**
 * The issues of a search in the projects an admin allows. Issues of another
 * project are dropped from Jira's answer, so no query can reach them, and
 * further pages fill the list up again.
 */
async function searchAllowed({ jql, maxResults, userId }) {
  const first = await JiraService.searchTickets({ jql, maxResults, userId });
  if (!hasProjectSettings()) return first;
  const allowed = issue => projectAccess(projectRefOf(issue.projectRef)) !== 'none';
  const issues = first.issues.filter(allowed);
  let pageToken = first.nextPageToken;
  for (let page = 1; pageToken && issues.length < maxResults && page < MAX_SEARCH_PAGES; page++) {
    const next = await JiraService.searchTickets({ jql, maxResults, pageToken, userId });
    issues.push(...next.issues.filter(allowed));
    pageToken = next.nextPageToken;
  }
  // Jira's own total would tell how many issues were left out.
  return {
    maxResults: first.maxResults,
    issues: issues.slice(0, maxResults),
    ...(pageToken && issues.length < maxResults ? { truncated: true } : {})
  };
}

/**
 * List the Jira projects the person can see and an admin allows.
 * @param {Object} params
 * @param {string} [params.query] - Part of a project's name or key
 * @param {Object} params.user - User object from authentication context
 * @param {Function} [params.reportContent] - Told whose content the project names are
 * @returns {Object} The projects, with `readOnly` where nothing may be changed
 */
export async function listProjects({ query, user, reportContent }) {
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to list projects'
    );
    if (missing) return missing;
    const { projects, truncated } = await JiraService.listProjects({
      userId: user.id,
      query,
      maxProjects: 200
    });
    const allowed = projects.filter(project => projectAccess(project) !== 'none');
    const content = contentOfProjects(allowed);
    if (content) reportContent?.(content);
    return {
      success: true,
      projects: allowed.map(project => ({
        key: project.key,
        name: project.name,
        ...(projectAccess(project) === 'read' ? { readOnly: true } : {})
      })),
      ...(truncated ? { truncated: true } : {}),
      message: `Found ${allowed.length} projects`
    };
  } catch (error) {
    logger.error('Error in listProjects', { component: 'JiraTool', errorType: errorTypeOf(error) });
    return (
      jiraAuthFailure(error) ?? {
        error: 'LIST_PROJECTS_FAILED',
        message: `Failed to list JIRA projects: ${error.message}`
      }
    );
  }
}

/**
 * Create a JIRA ticket
 * @param {Object} params - Ticket parameters
 * @param {string} params.projectKey - Key of the project, e.g. 'PROJ'
 * @param {string} params.summary - Title of the ticket
 * @param {string} [params.description] - Description as plain text
 * @param {string} [params.issueType='Task'] - Name of the issue type
 * @param {string[]} [params.labels] - Labels to set
 * @param {Object} params.user - User object from authentication context
 * @param {Function} [params.reportContent] - Told whose content the project holds
 * @returns {Object} The key of the new ticket
 */
export async function createTicket({
  projectKey,
  summary,
  description,
  issueType = 'Task',
  labels,
  user,
  reportContent
}) {
  let key = String(projectKey ?? '')
    .trim()
    .toUpperCase();
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to create tickets'
    );
    if (missing) return missing;
    const userId = user.id;
    if (hasProjectSettings()) {
      // Jira also takes a key the project had before, which has no settings.
      const project = await JiraService.getProject({ projectKey: key, userId });
      admitProject({ project, change: true, reportContent });
      key = project.key;
    }

    const types = await JiraService.getIssueTypes({ projectKey: key, userId });
    const type = types.find(name => name.toLowerCase() === issueType.toLowerCase());
    if (!type) {
      return {
        error: 'INVALID_ISSUE_TYPE',
        message: `Issue type "${issueType}" does not exist in project ${key}. Available types: ${types.join(', ')}`
      };
    }
    const created = await JiraService.createTicket({
      projectKey: key,
      issueType: type,
      summary,
      description,
      labels,
      userId
    });
    return { success: true, key: created.key, message: `Created ticket ${created.key}` };
  } catch (error) {
    const refused = projectRefusal(error, user);
    if (refused) return refused;
    logger.error('Error in createTicket', { component: 'JiraTool', errorType: errorTypeOf(error) });
    return (
      jiraAuthFailure(error) ?? {
        error: 'CREATE_TICKET_FAILED',
        message: `Failed to create a ticket in ${key}: ${error.message}`
      }
    );
  }
}

/**
 * Search and list JIRA tickets using JQL queries
 * @param {Object} params - Search parameters
 * @param {string} params.jql - JQL query to search tickets
 * @param {number} [params.maxResults=50] - Maximum number of results to return
 * @param {Object} params.user - User object from authentication context
 * @returns {Object} Search results with tickets
 */
export async function searchTickets({ jql, maxResults = 50, user, reportContent }) {
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to search tickets'
    );
    if (missing) return missing;
    const userId = user.id;

    const { nextPageToken: _nextPageToken, ...results } = await searchAllowed({
      jql,
      maxResults,
      userId
    });
    if (hasProjectSettings()) {
      const content = contentOfProjects(
        results.issues.map(issue => projectRefOf(issue.projectRef))
      );
      if (content) reportContent?.(content);
    }

    return {
      success: true,
      ...results,
      issues: results.issues.map(({ projectRef: _projectRef, ...issue }) => issue),
      message: `Found ${results.total ?? results.issues.length} tickets matching your query${
        results.truncated ? '. There may be more: narrow the query, for example to one project' : ''
      }`
    };
  } catch (error) {
    logger.error('Error in searchTickets', {
      component: 'JiraTool',
      errorType: errorTypeOf(error)
    });

    const authFailure = jiraAuthFailure(error);
    if (authFailure) return authFailure;

    return {
      error: 'SEARCH_FAILED',
      message: `Failed to search JIRA tickets: ${error.message}`
    };
  }
}

/**
 * Get detailed information about a specific JIRA ticket
 * @param {Object} params - Ticket parameters
 * @param {string} params.issueKey - JIRA issue key (e.g., 'PROJ-123')
 * @param {boolean} [params.includeComments=true] - Include comments in the response
 * @param {Object} params.user - User object from authentication context
 * @returns {Object} Detailed ticket information
 */
export async function getTicket({ issueKey, includeComments = true, user, reportContent }) {
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to view tickets'
    );
    if (missing) return missing;
    const userId = user.id;

    const { projectRef, ...ticket } = await JiraService.getTicket({
      issueKey,
      includeComments,
      userId
    });
    // The project of this very answer: the issue can move between two requests.
    if (hasProjectSettings()) admitProject({ project: projectRefOf(projectRef), reportContent });

    return {
      success: true,
      ticket,
      message: `Retrieved details for ticket ${issueKey}`
    };
  } catch (error) {
    const refused = projectRefusal(error, user);
    if (refused) return refused;
    logger.error('Error in getTicket', { component: 'JiraTool', errorType: errorTypeOf(error) });

    const authFailure = jiraAuthFailure(error);
    if (authFailure) return authFailure;

    return {
      error: 'GET_TICKET_FAILED',
      message: `Failed to get ticket ${issueKey}: ${error.message}`
    };
  }
}

/**
 * Add a comment to a JIRA ticket
 * @param {Object} params - Comment parameters
 * @param {string} params.issueKey - JIRA issue key (e.g., 'PROJ-123')
 * @param {string} params.comment - Comment text to add
 * @param {boolean} [params.requireConfirmation=true] - Require user confirmation
 * @param {Object} params.user - User object from authentication context
 * @returns {Object} Comment addition result
 */
export async function addComment({
  issueKey,
  comment,
  requireConfirmation = true,
  user,
  reportContent
}) {
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to add comments'
    );
    if (missing) return missing;
    const userId = user.id;

    // Note: In a real implementation, confirmation would be handled by the UI
    // For now, we'll add a warning in the response
    if (requireConfirmation) {
      logger.info('Adding comment requires user confirmation', {
        component: 'JiraTool',
        issueKey
      });
    }

    await admitIssue({ issueKey, userId, change: true, reportContent });
    const result = await JiraService.addComment({ issueKey, comment, userId });

    return {
      success: true,
      comment: result,
      message: `Comment added to ticket ${issueKey}`,
      requiresConfirmation: requireConfirmation
    };
  } catch (error) {
    const refused = projectRefusal(error, user);
    if (refused) return refused;
    logger.error('Error in addComment', { component: 'JiraTool', errorType: errorTypeOf(error) });

    const authFailure = jiraAuthFailure(error);
    if (authFailure) return authFailure;

    return {
      error: 'ADD_COMMENT_FAILED',
      message: `Failed to add comment to ${issueKey}: ${error.message}`
    };
  }
}

/**
 * Get available status transitions for a ticket
 * @param {Object} params - Transition parameters
 * @param {string} params.issueKey - JIRA issue key (e.g., 'PROJ-123')
 * @param {Object} params.user - User object from authentication context
 * @returns {Object} Available transitions
 */
export async function getTransitions({ issueKey, user, reportContent }) {
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to view transitions'
    );
    if (missing) return missing;
    const userId = user.id;

    await admitIssue({ issueKey, userId, reportContent });
    const result = await JiraService.getTransitions({ issueKey, userId });

    return {
      success: true,
      ...result,
      message: `Found ${result.transitions.length} available transitions for ${issueKey}`
    };
  } catch (error) {
    const refused = projectRefusal(error, user);
    if (refused) return refused;
    logger.error('Error in getTransitions', {
      component: 'JiraTool',
      errorType: errorTypeOf(error)
    });

    const authFailure = jiraAuthFailure(error);
    if (authFailure) return authFailure;

    return {
      error: 'GET_TRANSITIONS_FAILED',
      message: `Failed to get transitions for ${issueKey}: ${error.message}`
    };
  }
}

/**
 * Change the status of a JIRA ticket
 * @param {Object} params - Transition parameters
 * @param {string} params.issueKey - JIRA issue key (e.g., 'PROJ-123')
 * @param {string} params.transitionId - ID or name of the transition to perform
 * @param {string} [params.comment] - Optional comment to add with transition
 * @param {boolean} [params.requireConfirmation=true] - Require user confirmation
 * @param {Object} params.user - User object from authentication context
 * @returns {Object} Transition result
 */
export async function transitionTicket({
  issueKey,
  transitionId,
  comment,
  requireConfirmation = true,
  user,
  reportContent
}) {
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to transition tickets'
    );
    if (missing) return missing;
    const userId = user.id;

    // Note: In a real implementation, confirmation would be handled by the UI
    // For now, we'll add a warning in the response
    if (requireConfirmation) {
      logger.info('Transitioning issue requires user confirmation', {
        component: 'JiraTool',
        issueKey
      });
    }

    await admitIssue({ issueKey, userId, change: true, reportContent });

    // If transitionId is not a number, try to find the transition by name
    let actualTransitionId = transitionId;
    if (Number.isNaN(Number.parseInt(transitionId))) {
      const transitions = await JiraService.getTransitions({ issueKey, userId });
      const matchingTransition = transitions.transitions.find(
        t =>
          t.name.toLowerCase() === transitionId.toLowerCase() ||
          t.to.name.toLowerCase() === transitionId.toLowerCase()
      );

      if (matchingTransition) {
        actualTransitionId = matchingTransition.id;
        logger.info('Resolved transition to ID', {
          component: 'JiraTool',
          transitionId,
          actualTransitionId
        });
      } else {
        return {
          error: 'INVALID_TRANSITION',
          message: `Transition "${transitionId}" not found for ticket ${issueKey}. Available transitions: ${transitions.transitions.map(t => t.name).join(', ')}`
        };
      }
    }

    const result = await JiraService.transitionTicket({
      issueKey,
      transitionId: actualTransitionId,
      comment,
      userId
    });

    return {
      success: true,
      ...result,
      requiresConfirmation: requireConfirmation
    };
  } catch (error) {
    const refused = projectRefusal(error, user);
    if (refused) return refused;
    logger.error('Error in transitionTicket', {
      component: 'JiraTool',
      errorType: errorTypeOf(error)
    });

    const authFailure = jiraAuthFailure(error);
    if (authFailure) return authFailure;

    return {
      error: 'TRANSITION_FAILED',
      message: `Failed to transition ${issueKey}: ${error.message}`
    };
  }
}

/**
 * Download and access ticket attachments
 * @param {Object} params - Attachment parameters
 * @param {string} params.attachmentId - JIRA attachment ID
 * @param {string} [params.issueKey] - The issue that holds it; needed where an admin set
 *   anything per project, because Jira does not tell an attachment's project
 * @param {boolean} [params.returnBase64=false] - Return attachment content as Base64 for LLM image analysis
 * @param {Object} params.user - User object from authentication context
 * @returns {Object} Attachment information with passthrough URL or base64 for analysis
 */
export async function getAttachment({
  attachmentId,
  issueKey,
  returnBase64 = false,
  user,
  reportContent
}) {
  // Checked before anything is asked: another value would change which Jira API path the
  // user's token is sent to, and the proxy URL below.
  if (!isJiraAttachmentId(attachmentId)) {
    return {
      error: 'INVALID_ATTACHMENT_ID',
      message: 'The attachment ID must be the number Jira gives the attachment, such as 10001.'
    };
  }
  try {
    const missing = await jiraConnectionMissing(
      user,
      'Please connect your JIRA account to access attachments'
    );
    if (missing) return missing;
    const userId = user.id;

    if (hasProjectSettings()) {
      if (!issueKey) {
        return {
          error: 'ISSUE_KEY_REQUIRED',
          message: 'Name the issue that holds the attachment in issueKey, such as DEMO-42.'
        };
      }
      const issue = await admitIssue({ issueKey, userId, reportContent });
      if (!issue.attachmentIds.includes(String(attachmentId))) {
        return {
          error: 'ATTACHMENT_NOT_FOUND',
          message: `${issueKey} has no attachment ${attachmentId}`
        };
      }
    }

    // Get attachment with base64 if requested (for image analysis)
    const attachment = await JiraService.getAttachment({
      attachmentId,
      returnBase64: returnBase64,
      userId
    });

    // Create a passthrough URL that the frontend can use directly
    const passthroughUrl = `/api/integrations/jira/attachment/${attachmentId}`;

    // If base64 is requested and it's an image, prepare for LLM vision analysis
    if (returnBase64 && attachment.mimeType?.startsWith('image/')) {
      return {
        success: true,
        attachment: {
          ...attachment,
          // Include base64 for LLM vision analysis
          imageData: {
            type: 'image',
            format: attachment.mimeType,
            base64: attachment.content,
            filename: attachment.filename
          },
          // Also include passthrough for frontend display
          passthrough: {
            type: 'image',
            url: passthroughUrl,
            filename: attachment.filename,
            mimeType: attachment.mimeType,
            size: attachment.size,
            attachmentId: attachmentId
          }
        },
        message: `Retrieved image ${attachment.filename} for analysis.`
      };
    }

    // For non-analysis cases or non-images, use passthrough only
    return {
      success: true,
      attachment: {
        ...attachment,
        // Add passthrough information for frontend handling
        passthrough: {
          type: attachment.mimeType?.startsWith('image/') ? 'image' : 'file',
          url: passthroughUrl,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          size: attachment.size,
          attachmentId: attachmentId
        }
      },
      message: `Retrieved attachment ${attachment.filename}. ${
        attachment.mimeType?.startsWith('image/')
          ? 'The image can be displayed inline.'
          : 'The file can be downloaded.'
      }`
    };
  } catch (error) {
    const refused = projectRefusal(error, user);
    if (refused) return refused;
    logger.error('Error in getAttachment', {
      component: 'JiraTool',
      errorType: errorTypeOf(error)
    });

    const authFailure = jiraAuthFailure(error);
    if (authFailure) return authFailure;

    return {
      error: 'GET_ATTACHMENT_FAILED',
      message: `Failed to get attachment ${attachmentId}: ${error.message}`
    };
  }
}

// Export default with all methods for tool loader compatibility
export default {
  listProjects,
  searchTickets,
  getTicket,
  createTicket,
  addComment,
  getTransitions,
  transitionTicket,
  getAttachment
};
