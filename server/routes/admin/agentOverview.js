// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every agent of the installation, for administrators: who is responsible for
 * it, what it can reach, and its page (`services/agents/agentOverview.js`).
 * No answer holds what an agent is told or knows.
 *
 * | Route | Answers |
 * | --- | --- |
 * | `GET /api/admin/agents?scope=all` | `{ items, nextCursor, counts }` (registered in `agentDefinitions.js`) |
 * | `GET /api/admin/agents/{agentId}/overview` | the page of one agent |
 * | `POST /api/admin/agents/{agentId}/_withdraw-consent` | 204: the agent asks when nobody is present |
 *
 * @module routes/admin/agentOverview
 */
import { requireFeature } from '../../featureRegistry.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { limitFrom } from '../../utils/pagination.js';
import { isAdmin } from '../../utils/authorization.js';
import { logAudit } from '../../services/AuditLogService.js';
import { AGENTS_FEATURE } from '../../services/agents/agentAccess.js';
import { getAgentRepository } from '../../services/agents/AgentRepository.js';
import {
  AGENT_FILTERS,
  AGENT_SCOPES,
  describeAgentForAdmin,
  listAgentsForAdmin
} from '../../services/agents/agentOverview.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

const NOT_FOUND = 'Agent not found';
const MAX_QUERY_CHARS = 200;

function oneOf(value, allowed, name) {
  if (value === undefined || value === '') return null;
  if (!allowed.includes(value)) {
    throw new ServiceError('VALIDATION_FAILED', `${name} must be one of ${allowed.join(', ')}`);
  }
  return value;
}

/** Whether a request of the list asks for the overview; the default is the provided agents. */
export function wantsOverview(query) {
  const scope = oneOf(query.scope, AGENT_SCOPES, 'scope') || 'provided';
  return oneOf(query.view, ['overview'], 'view') !== null || scope !== 'provided';
}

const cursorOf = position =>
  position ? Buffer.from(JSON.stringify(position), 'utf8').toString('base64url') : null;

function positionOf(cursor) {
  if (cursor === undefined || cursor === '') return null;
  try {
    const { rank, name, id } = JSON.parse(
      Buffer.from(String(cursor), 'base64url').toString('utf8')
    );
    if (Number.isInteger(rank) && typeof name === 'string' && typeof id === 'string') {
      return { rank, name, id };
    }
  } catch {
    // falls through to the refusal
  }
  throw new ServiceError('INVALID_CURSOR', 'The cursor is not valid');
}

const languageOf = req => (typeof req.query.lang === 'string' && req.query.lang) || 'en';

/**
 * Answer `GET /api/admin/agents` with the overview.
 *
 * @param {Object} req
 * @param {Object} res
 * @param {Object} repository
 */
export async function sendAgentOverview(req, res, repository) {
  if (!isAdmin(req.user)) {
    throw new ServiceError('FORBIDDEN', 'Only an administrator sees every agent');
  }
  const { q } = req.query;
  if (q !== undefined && (typeof q !== 'string' || q.length > MAX_QUERY_CHARS)) {
    throw new ServiceError('VALIDATION_FAILED', `q must be text of ${MAX_QUERY_CHARS} characters`);
  }
  const { items, next, counts } = await listAgentsForAdmin({
    scope: oneOf(req.query.scope, AGENT_SCOPES, 'scope') || 'provided',
    filter: oneOf(req.query.filter, AGENT_FILTERS, 'filter'),
    q,
    limit: limitFrom(req.query.limit, { fallback: 50, max: 100 }),
    after: positionOf(req.query.cursor),
    language: languageOf(req),
    repository
  });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ items, nextCursor: cursorOf(next), counts });
}

export default function registerAdminAgentOverviewRoutes(app) {
  const gate = [requireFeature(AGENTS_FEATURE)];
  const base = '/api/admin/agents/:agentId';

  /**
   * @swagger
   * /api/admin/agents/{agentId}/overview:
   *   get:
   *     summary: One agent for its administration page
   *     description: |
   *       Any agent, a personal one included: an item of the overview, plus `starts`
   *       (`activeTasks`, `pausedTasks`, `webhooks`, `nextRunAt`), `consent` (`givenAt`,
   *       `givenBy`, `current`; null when there is none) and `versions`
   *       (the last 20: `version`, `savedAt`, `savedBy`, `restoredFrom`). Never the description,
   *       goal, instructions, memory, lessons or chats of the agent, nor the names of its tasks.
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: path, name: agentId, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: The agent
   *       403:
   *         description: Admin access required
   *       404:
   *         description: '`AGENT_NOT_FOUND`'
   */
  app.get(buildServerPath(`${base}/overview`), ...gate, adminAuth, async (req, res) => {
    const { agentId } = req.params;
    const agent = isAgentId(agentId)
      ? await describeAgentForAdmin(agentId, { language: languageOf(req) })
      : null;
    if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(agent);
  });

  /**
   * @swagger
   * /api/admin/agents/{agentId}/_withdraw-consent:
   *   post:
   *     summary: Make an agent ask again when nobody is present
   *     description: >-
   *       Withdraws the consent to act without asking when nobody is present, of any agent. The next step that sends something out or deletes something asks, also in a run that is under way. Only the owner of a personal agent, or an administrator for a provided one, can give the consent again. Answers 204, also for an agent that has none.
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: path, name: agentId, required: true, schema: { type: string } }
   *     responses:
   *       204:
   *         description: The agent asks
   *       403:
   *         description: Admin access required
   *       404:
   *         description: '`AGENT_NOT_FOUND`'
   */
  app.post(buildServerPath(`${base}/_withdraw-consent`), ...gate, adminAuth, async (req, res) => {
    const { agentId } = req.params;
    const result = isAgentId(agentId) ? await getAgentRepository().setConsent(agentId, null) : null;
    if (!result) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    if (result.before) {
      logAudit({
        req,
        action: 'delete',
        resource: 'agentConsent',
        resourceId: agentId,
        summary: `Withdrew the consent of agent ${agentId} to run without approval`
      });
    }
    res.status(204).end();
  });
}
