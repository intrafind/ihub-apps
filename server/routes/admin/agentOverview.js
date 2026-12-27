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
 * | `GET /api/admin/agent-health` | `{ items, nextCursor, figures }`: which agents need attention |
 * | `GET /api/admin/agent-outages` | `{ items, nextCursor }`: the model outages of the last 7 days |
 * | `GET /api/admin/agent-activity` | runs, failures and tokens of a period, of all agents or one |
 * | `POST /api/admin/agent-outages/{outageId}/_restart` | 202 `{ started, leftOut }` |
 * | `GET /api/admin/agents/{agentId}/overview` | the page of one agent |
 * | `POST /api/admin/agents/{agentId}/_transfer` | 204: a shared agent without an owner gets a new one |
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
  agentHealthForAdmin,
  describeAgentForAdmin,
  listAgentsForAdmin,
  modelNameOf
} from '../../services/agents/agentOverview.js';
import {
  assertCanGetNewOwner,
  giveToNewOwner,
  newOwnerOf
} from '../../services/agents/agentOwnership.js';
import { agentActivity } from '../../services/agents/agentActivity.js';
import { recentModelOutages, restartOutage } from '../../services/scheduler/tasks/modelOutages.js';
import { transferSchema } from '../../validators/agentDefinitionSchema.js';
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
   * /api/admin/agent-health:
   *   get:
   *     summary: Which agents need attention
   *     description: |
   *       The problems of the agents, the most urgent first. An item has `agent` (`id`, `name`,
   *       `kind`), `owner` (null for a provided agent), `kind` (`not_moving`, `blocked`, `failing`,
   *       `circling`, `waiting`, `silent`), `cause` (a code), `since`, `count` (runs or tasks),
   *       `runId` (when one run stands for it), `solver` (`operations`, `administrators`, `owner`,
   *       `asked`) and `adminsToldAt`. `figures` has `needAttention` (agents listed),
   *       `privateWithProblem` (private agents with a problem: counted, never named), `running`
   *       and `waiting` (runs of agents), and `withoutAsking` (agents). All problems are on one
   *       page: `nextCursor` is always null. Nothing of what an agent did is in the answer.
   *     tags: [Admin - Agents]
   *     responses:
   *       200:
   *         description: The problems and the figures
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/agent-health'), ...gate, adminAuth, async (req, res) => {
    const answer = await agentHealthForAdmin();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(answer);
  });

  /**
   * @swagger
   * /api/admin/agent-activity:
   *   get:
   *     summary: What the agents did in a period
   *     description: |
   *       From the usage records, so the figures agree with `GET /api/admin/usage/breakdown`
   *       with `dimension=agent`. `runs` has `total`, `previous` (the period before) and `ends`:
   *       runs by how they ended (`done` and `nothing` as the agent reported it, `person`: it
   *       needs one, `failed`, `stopped` by a person, `continued` in a new run). `series` has
   *       `ends` per day, or per hour for `today` and `24h`. `causes` counts failed runs by
   *       category. `signals` has `rejectedApprovals`, `stoppedRuns`, `badRatings`, `ratings` and
   *       `averageRating`. `tokens` has `total`, `previous` and `perRun`; `models` the tokens and
   *       calls by model. `agents` has a row for each provided and shared agent, with `models`,
   *       `tokens`, `previousTokens`, `runs`, `tokensPerRun`, `calls`, `backupShare` (calls a
   *       backup model answered) and `limit` (how much of the limit of its own identity is used).
   *       The last row, with the `kind` `private`, sums all private and deleted agents, which are
   *       never named. `tracking` is false while usage tracking is off.
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: query, name: range, schema: { type: string, enum: [today, 24h, 7d, 30d, 90d, 12m, custom] } }
   *       - { in: query, name: from, schema: { type: string, format: date } }
   *       - { in: query, name: to, schema: { type: string, format: date } }
   *       - { in: query, name: agent, description: Only this agent, schema: { type: string } }
   *     responses:
   *       200:
   *         description: The figures
   *       400:
   *         description: Invalid range
   *       403:
   *         description: Admin access required
   *       404:
   *         description: '`AGENT_NOT_FOUND`, also for a private agent'
   */
  app.get(buildServerPath('/api/admin/agent-activity'), ...gate, adminAuth, async (req, res) => {
    const text = value => (typeof value === 'string' && value ? value : undefined);
    const activity = await agentActivity(
      { range: text(req.query.range) || '30d', from: text(req.query.from), to: text(req.query.to) },
      { agentId: text(req.query.agent) || null, language: languageOf(req) }
    );
    if (!activity) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(activity);
  });

  /**
   * @swagger
   * /api/admin/agent-outages:
   *   get:
   *     summary: Model outages that stopped unattended runs
   *     description: |
   *       The outages of the last 7 days, the newest first. An outage is a model and the failures
   *       of scheduled runs that followed each other within two hours, because the model was
   *       overloaded or unreachable. An item has `id`, `modelId`, `modelName`, `startedAt`,
   *       `lastFailureAt`, `failed` (runs), `waiting` (runs that start by themselves when the
   *       model answers),
   *       `restartable` (runs a restart would start) and `leftOut` (runs a restart leaves out, by
   *       reason: `may_have_changed`, `newer_run`, `later_success`, `already_restarted`,
   *       `not_active`, `busy`). Runs are counted, no task, agent or person is named. All outages
   *       are on one page: `nextCursor` is always null.
   *     tags: [Admin - Agents]
   *     responses:
   *       200:
   *         description: The outages
   *       403:
   *         description: Admin access required
   */
  app.get(buildServerPath('/api/admin/agent-outages'), ...gate, adminAuth, async (req, res) => {
    const items = (await recentModelOutages()).map(outage => ({
      ...outage,
      modelName: modelNameOf(outage.modelId, languageOf(req))
    }));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ items, nextCursor: null });
  });

  /**
   * @swagger
   * /api/admin/agent-outages/{outageId}/_restart:
   *   post:
   *     summary: Start the runs of a model outage again
   *     description: |
   *       Starts the failed runs of an outage again that can start safely: the newest of each task,
   *       unless it may have changed something, a later run succeeded, or the task or its agent is
   *       paused. A run starts from the beginning when the model answers, a few at a time, as whom
   *       the task runs and with the rights of that moment. A second call starts nothing twice.
   *       Answers `started` and `leftOut` (runs by reason, as `GET /api/admin/agent-outages`).
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: path, name: outageId, required: true, schema: { type: string } }
   *     responses:
   *       202:
   *         description: The runs wait for the model
   *       403:
   *         description: Admin access required
   *       404:
   *         description: The outage is not known, or older than 7 days
   */
  app.post(
    buildServerPath('/api/admin/agent-outages/:outageId/_restart'),
    ...gate,
    adminAuth,
    async (req, res) => {
      const result = await restartOutage(String(req.params.outageId));
      if (!result) throw new ServiceError('NOT_FOUND', 'Outage not found');
      const { modelId, started, leftOut } = result;
      logAudit({
        req,
        action: 'execute',
        resource: 'modelOutage',
        resourceId: req.params.outageId,
        summary: `Started ${started} runs again after an outage of the model ${modelId}`
      });
      res.status(202).json({ started, leftOut });
    }
  );

  /**
   * @swagger
   * /api/admin/agents/{agentId}/overview:
   *   get:
   *     summary: One agent for its administration page
   *     description: |
   *       Any agent, a personal one included: an item of the overview, plus `starts`
   *       (`activeTasks`, `pausedTasks`, `webhooks`, `nextRunAt`), `consent` (`givenAt`,
   *       `givenBy`, `current`; null when there is none), `problems` (as
   *       `GET /api/admin/agent-health` lists them, without agent and owner) and `versions`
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
   * /api/admin/agents/{agentId}/_transfer:
   *   post:
   *     summary: Give a shared agent without an owner to a new owner
   *     description: |
   *       Body: `ownerId`, the user id, user name or email of the new owner, who gets a
   *       notification. Only a shared agent whose owner's account is deleted or deactivated; any
   *       other agent is refused with `AGENT_HAS_OWNER` (409). The new owner has to be allowed to
   *       use and share agents: otherwise `AGENT_OWNER_NOT_ALLOWED` (409). The agent runs with the
   *       rights and connections of the new owner and never with those of the old one. Its older
   *       versions, its lessons, the consent to act without asking, and the projects and personal
   *       skills of the old owner are removed. Answers 204.
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: path, name: agentId, required: true, schema: { type: string } }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [ownerId]
   *             properties:
   *               ownerId: { type: string }
   *     responses:
   *       204:
   *         description: The agent has a new owner
   *       400:
   *         description: No such user
   *       403:
   *         description: Admin access required
   *       404:
   *         description: '`AGENT_NOT_FOUND`'
   *       409:
   *         description: '`AGENT_HAS_OWNER`, `AGENT_OWNER_NOT_ALLOWED` or `AGENT_OWNER_AT_LIMIT`'
   */
  app.post(buildServerPath(`${base}/_transfer`), ...gate, adminAuth, async (req, res) => {
    const { agentId } = req.params;
    const agent = isAgentId(agentId) ? await getAgentRepository().get(agentId) : null;
    if (!agent) throw new ServiceError('AGENT_NOT_FOUND', NOT_FOUND);
    assertCanGetNewOwner(agent);
    const owner = newOwnerOf(transferSchema.parse(req.body || {}).ownerId, { shared: true });
    await giveToNewOwner(agent, owner, { authorize: assertCanGetNewOwner, by: 'admin' });
    logAudit({
      req,
      action: 'update',
      resource: 'agent',
      resourceId: agent.id,
      summary: `Gave agent ${agent.id}, which had no owner any more, to a new owner`,
      details: { newOwnerId: owner.id }
    });
    res.status(204).end();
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
