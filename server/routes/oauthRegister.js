// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  createOAuthClient,
  findDcrClientByFingerprint,
  loadOAuthClients,
  recordDcrReRegistration,
  approvePendingDcrClientByPolicy
} from '../utils/oauthClientManager.js';
import { computeClientFingerprint, validateRegistrationRequest } from '../utils/dcrValidation.js';
import { initialDcrApprovalState, isDcrClientPending } from '../utils/dcrApproval.js';
import { buildServerPath } from '../utils/basePath.js';
import { logAudit } from '../services/AuditLogService.js';
import configCache from '../configCache.js';
import logger from '../utils/logger.js';
import { oauthClientsFile } from '../utils/contentsPath.js';

/**
 * OAuth 2.0 Dynamic Client Registration (RFC 7591).
 *
 * MCP-aware clients (Claude, Claude Desktop, Cursor, VS Code, …) discover the
 * registration_endpoint from /.well-known/oauth-authorization-server and
 * self-register before running the authorization_code + PKCE flow. Without
 * this endpoint every user would have to manually create an OAuth client in
 * the admin UI and paste its id/secret into their MCP client.
 *
 * Registration is unauthenticated by design (that is how the MCP client
 * ecosystem uses DCR), so the policy is intentionally narrow — see
 * dcrValidation.js — and the endpoint is:
 *   - opt-in via platform.oauth.dcr.enabled (default false),
 *   - rate-limited by the shared /api/oauth limiter,
 *   - capped at platform.oauth.dcr.maxClients auto-registered clients.
 *
 * Registered clients always require user consent (consentRequired: true) and
 * are never trusted, so a user must still sign in and approve the requested
 * mcp:* scopes before any token is issued.
 *
 * Administrator approval is optional (platform.oauth.dcr.approvalMode, default
 * `auto`). Under `approval` a new client is stored inactive and `pending` —
 * unless every redirect URI is on platform.oauth.dcr.autoApproveRedirectHosts —
 * and nothing can connect through it until an administrator activates it.
 * Registration itself still answers 201: the client needs its id to start the
 * authorization flow, which is where the user is told to ask for approval.
 * See utils/dcrApproval.js.
 *
 * De-duplication: a client that registers as *public* (no secret is minted)
 * with byte-identical metadata gets the client_id it was already given rather
 * than a fresh record. Claude re-registers on every fresh connection, so
 * without this each user adds another indistinguishable row and the
 * maxClients cap turns into a per-user cap. The returned id is useless to
 * anyone who does not control the registered redirect URI and complete PKCE,
 * which is why sharing it between registrations of the same software is safe.
 * Confidential registrations receive their own secret and are never merged.
 * The lasting fix is CIMD (utils/clientIdMetadata.js), where a client brings
 * its own stable identity and registers nothing at all.
 */
export default function registerOAuthRegisterRoutes(app) {
  /**
   * @swagger
   * /api/oauth/register:
   *   post:
   *     summary: OAuth 2.0 Dynamic Client Registration endpoint (RFC 7591)
   *     description: |
   *       Registers a new OAuth client for the authorization_code + PKCE flow.
   *       Only available when platform.oauth.dcr.enabled is true.
   *     tags:
   *       - OAuth
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - redirect_uris
   *             properties:
   *               redirect_uris:
   *                 type: array
   *                 items:
   *                   type: string
   *               client_name:
   *                 type: string
   *               grant_types:
   *                 type: array
   *                 items:
   *                   type: string
   *               response_types:
   *                 type: array
   *                 items:
   *                   type: string
   *               token_endpoint_auth_method:
   *                 type: string
   *                 enum: [none, client_secret_post, client_secret_basic]
   *               scope:
   *                 type: string
   *     responses:
   *       201:
   *         description: Client registered
   *       400:
   *         description: Invalid client metadata
   *       404:
   *         description: Dynamic client registration is not enabled
   */
  app.post(buildServerPath('/api/oauth/register'), async (req, res) => {
    try {
      const platform = configCache.getPlatform() || {};
      const oauthConfig = platform.oauth || {};
      const dcrConfig = oauthConfig.dcr || {};

      // Hard-404 while disabled, matching the MCP gateway posture — probing
      // must not reveal whether the feature exists.
      if (!oauthConfig.enabled?.authz || dcrConfig.enabled !== true) {
        return res.status(404).json({
          error: 'not_found',
          error_description: 'Dynamic client registration is not enabled'
        });
      }

      const validation = validateRegistrationRequest(req.body, {
        allowedScopes: dcrConfig.allowedScopes
      });
      if (!validation.ok) {
        return res
          .status(400)
          .json({ error: validation.error, error_description: validation.errorDescription });
      }

      const clientsFilePath = oauthClientsFile(oauthConfig);

      const clientsConfig = loadOAuthClients(clientsFilePath);
      if (clientsConfig?.metadata?.error) {
        return res.status(503).json({
          error: 'service_unavailable',
          error_description: 'OAuth client store unavailable'
        });
      }

      const meta = validation.clientMetadata;
      const isPublic = meta.tokenEndpointAuthMethod === 'none';
      const fingerprint = isPublic ? computeClientFingerprint(meta) : null;

      // De-duplicate before the cap is consulted: an existing registration
      // creates no record, so answering it must not fail once the store is
      // full. That is the whole point — the cap counts distinct software, not
      // connections.
      const existing = isPublic ? findDcrClientByFingerprint(clientsConfig, fingerprint) : null;
      if (existing) {
        await recordDcrReRegistration(existing.clientId, clientsFilePath);

        // A client that was left pending is let through once the policy no
        // longer asks for approval — the mode was switched to `auto`, or its
        // redirect host was added to the auto-approved list. A suspended
        // client is not pending and stays as the administrator left it.
        // Decided on the stored record, inside the write that activates it.
        if (
          isDcrClientPending(existing) &&
          (await approvePendingDcrClientByPolicy(existing.clientId, dcrConfig, clientsFilePath))
        ) {
          logAudit({
            req,
            action: 'update',
            resource: 'oauthClient',
            resourceId: existing.clientId,
            summary: `Approved "${existing.name}" by the dynamic registration policy`,
            source: 'api',
            actor: { id: 'dcr', username: 'dcr', groups: [], authenticated: false }
          });
        }

        logger.info('[OAuth DCR] Registration de-duplicated', {
          component: 'OAuthRegister',
          clientId: existing.clientId,
          clientName: meta.name,
          registrationCount: (existing.metadata?.registrationCount || 1) + 1,
          ip: req.ip
        });
        logAudit({
          req,
          action: 'create',
          resource: 'oauthClient',
          resourceId: existing.clientId,
          summary: `Dynamic client registration de-duplicated onto "${existing.name}"${
            existing.active === false && !isDcrClientPending(existing) ? ' (suspended)' : ''
          }`,
          source: 'api',
          actor: { id: 'dcr', username: 'dcr', groups: [], authenticated: false }
        });

        return res.status(201).json({
          client_id: existing.clientId,
          client_id_issued_at: Math.floor(Date.parse(existing.createdAt) / 1000),
          client_name: existing.name,
          redirect_uris: existing.redirectUris || meta.redirectUris,
          grant_types: existing.grantTypes || meta.grantTypes,
          response_types: ['code'],
          token_endpoint_auth_method: meta.tokenEndpointAuthMethod,
          scope: (existing.scopes || meta.scopes).join(' ')
        });
      }

      // Cap the number of auto-registered clients so an unauthenticated
      // caller cannot grow the client store unboundedly.
      const maxClients = Number.isInteger(dcrConfig.maxClients) ? dcrConfig.maxClients : 100;
      const dcrClientCount = Object.values(clientsConfig.clients || {}).filter(
        c => c?.metadata?.dcr === true
      ).length;
      if (dcrClientCount >= maxClients) {
        logger.warn('[OAuth DCR] Registration rejected — client limit reached', {
          component: 'OAuthRegister',
          dcrClientCount,
          maxClients
        });
        return res.status(400).json({
          error: 'invalid_client_metadata',
          error_description:
            'Dynamic client registration limit reached — ask an administrator to remove unused clients'
        });
      }

      const approvalState = initialDcrApprovalState(meta.redirectUris, dcrConfig);
      const pending = approvalState === 'pending';

      const created = await createOAuthClient(
        {
          name: meta.name,
          description: 'Dynamically registered client (RFC 7591)',
          clientType: isPublic ? 'public' : 'confidential',
          grantTypes: meta.grantTypes,
          redirectUris: meta.redirectUris,
          scopes: meta.scopes,
          consentRequired: true,
          trusted: false,
          active: !pending,
          approvalState,
          tokenExpirationMinutes: oauthConfig.defaultTokenExpirationMinutes || 60,
          metadata: {
            dcr: true,
            tokenEndpointAuthMethod: meta.tokenEndpointAuthMethod,
            ...(fingerprint ? { fingerprint, registrationCount: 1 } : {}),
            ...(meta.softwareId ? { softwareId: meta.softwareId } : {}),
            ...(meta.softwareVersion ? { softwareVersion: meta.softwareVersion } : {})
          }
        },
        clientsFilePath,
        'dcr'
      );

      logger.info('[OAuth DCR] Client registered', {
        component: 'OAuthRegister',
        clientId: created.clientId,
        clientName: meta.name,
        clientType: isPublic ? 'public' : 'confidential',
        scopes: meta.scopes,
        approvalState,
        ip: req.ip
      });
      logAudit({
        req,
        action: 'create',
        resource: 'oauthClient',
        resourceId: created.clientId,
        summary: `Dynamic client registration created "${meta.name}" (${isPublic ? 'public' : 'confidential'})${
          pending ? ', waiting for administrator approval' : ''
        }`,
        source: 'api',
        actor: { id: 'dcr', username: 'dcr', groups: [], authenticated: false }
      });

      // RFC 7591 §3.2.1 response. The plaintext secret is only returned for
      // confidential clients and only in this one response.
      const response = {
        client_id: created.clientId,
        client_id_issued_at: Math.floor(Date.parse(created.createdAt) / 1000),
        client_name: meta.name,
        redirect_uris: meta.redirectUris,
        grant_types: meta.grantTypes,
        response_types: ['code'],
        token_endpoint_auth_method: meta.tokenEndpointAuthMethod,
        scope: meta.scopes.join(' ')
      };
      if (!isPublic) {
        response.client_secret = created.clientSecret;
        response.client_secret_expires_at = 0;
      }

      res.status(201).json(response);
    } catch (error) {
      logger.error('[OAuth DCR] Registration endpoint error', {
        component: 'OAuthRegister',
        error: error.message,
        stack: error.stack
      });
      res.status(500).json({
        error: 'server_error',
        error_description: 'An internal error occurred'
      });
    }
  });
}
