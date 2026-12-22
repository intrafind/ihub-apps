// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import configCache from '../configCache.js';
import { enhanceUserWithPermissions } from '../utils/authorization.js';
import { mayPublishAgents } from '../services/agents/agentAccess.js';
import { ServiceError } from '../utils/ServiceError.js';

/**
 * Publisher authentication middleware for Admin → Agents (`/api/admin/agents`).
 *
 * Allows a signed-in person who may publish agents: the feature `agents` is
 * on and their groups grant `publishAgents` (`adminAccess` implies it).
 * Anonymous callers, OAuth clients, agents and third-party apps acting for a
 * user never pass (`agentAccess.canHoldAgents`).
 */
export function publishAgentsAuth(req, res, next) {
  if (!req.user || req.user.id === 'anonymous') {
    throw new ServiceError('AUTH_REQUIRED', 'You must be logged in to access this resource.');
  }
  if (!req.user.permissions) {
    const platform = configCache.getPlatform?.() || {};
    req.user = enhanceUserWithPermissions(req.user, platform.auth || {}, platform);
  }
  if (!mayPublishAgents(req.user)) {
    throw new ServiceError('AGENTS_NOT_ALLOWED', 'You may not publish agents');
  }
  return next();
}
