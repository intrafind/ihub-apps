// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// JIRA OAuth Integration Routes
// The JIRA connection (OAuth 2.0 with PKCE through the connection service) and the attachment proxy

import express from 'express';
import JiraService, { isJiraAttachmentId } from '../../services/integrations/JiraService.js';
import { JIRA_INSTANCE_ID } from '../../services/integrations/jiraConfig.js';
import { authRequired } from '../../middleware/authRequired.js';
import { requireFeature } from '../../featureRegistry.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { buildContentDisposition } from '../../utils/safeContentDisposition.js';
import { extractMimeEssence } from '../../utils/activeContentHeaders.js';
import { sendProviderContent } from '../../utils/sendProviderContent.js';
import { registerIntegrationCallbackAlias } from './oauthIntegrationFactory.js';

const router = express.Router();

// Gate all Jira routes behind the integrations feature flag
router.use(requireFeature('integrations'));

// The OAuth callback registered in the vendor app: an alias of the one integration
// callback (see oauthIntegrationFactory.js). Connecting, the status and disconnecting
// are the one connect flow (POST /api/integrations/:id/_connect|_disconnect).
// The redirect URI sent to Atlassian is the configured one or derived from the
// request (resolveJiraRedirectUri).
registerIntegrationCallbackAlias(router, {
  providerKey: 'jira',
  requiresProviderId: false,
  installationId: JIRA_INSTANCE_ID,
  stack: 'jira'
});

/**
 * Whether the proxy asks to show an attachment inline: an image, unless a
 * download was asked for. Every other type is a download, as it always was.
 *
 * The type is read as a browser reads it ({@link extractMimeEssence}), so
 * `image/png, text/html` is HTML, not an image. Asking is not deciding:
 * `sendProviderContent` keeps only the images of its inline allow-list
 * (`isInlineContentType`) inline, which are PNG, JPEG, GIF and WebP. Any other
 * image (SVG, AVIF, BMP, ICO, ...) is sent as a sandboxed attachment, so it
 * downloads. The allow-list is shared with the iFinder content route; widen it
 * there, not here.
 *
 * @param {string|undefined} mimeType - The attachment's type as Jira reports it.
 * @param {boolean} downloadRequested - Whether `?download=true` was given.
 * @returns {boolean}
 */
function wantsInline(mimeType, downloadRequested) {
  if (downloadRequested) return false;
  return extractMimeEssence(mimeType)?.startsWith('image/') ?? false;
}

/**
 * Proxy endpoint for downloading JIRA attachments
 * GET /api/integrations/jira/attachment/:attachmentId
 *
 * The id is the number Jira gives the attachment; anything else (`../myself`,
 * `12a`) is `400 BAD_REQUEST` before Atlassian is asked, as it would change
 * which Jira API path the user's token is sent to. No id at all matches no
 * route (404).
 *
 * The file and its type come from whoever attached it in Jira and are served
 * from iHub's own origin, so they go through `sendProviderContent`: `nosniff`
 * always, inline only for a PNG, JPEG, GIF or WebP image ({@link wantsInline}),
 * and every other type as an `attachment` under a sandboxing CSP; a type a
 * browser would run (SVG, HTML, XML, script) can never be inline. The file
 * name goes into `Content-Disposition` through `buildContentDisposition`.
 */
router.get('/attachment/:attachmentId', authRequired, async (req, res) => {
  const { attachmentId } = req.params;
  const { download } = req.query;

  if (!req.user?.id || req.user.id === 'anonymous') {
    throw new ServiceError('AUTH_REQUIRED', 'Authentication required');
  }
  if (!isJiraAttachmentId(attachmentId)) {
    throw new ServiceError('BAD_REQUEST', 'Invalid attachment ID');
  }

  // Get attachment metadata and content
  const attachment = await JiraService.getAttachmentProxy({
    attachmentId,
    userId: req.user.id
  });

  try {
    const inline = wantsInline(attachment.mimeType, download === 'true');
    sendProviderContent(res, {
      contentType: attachment.mimeType || 'application/octet-stream',
      contentDisposition: buildContentDisposition(attachment.filename, {
        type: inline ? 'inline' : 'attachment'
      }),
      // The length of the bytes Jira sends, not the size in its metadata; none: chunked.
      contentLength: attachment.contentLength,
      stream: attachment.stream
    });
  } catch (error) {
    // Nothing reads the response body from Jira now: release its connection.
    attachment.stream?.destroy?.();
    throw error;
  }
});

export default router;
