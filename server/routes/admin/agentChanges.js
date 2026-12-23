// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an agent changed, for administrators: the change record
 * (`services/agents/agentChanges.js`) of any agent, a personal one and a
 * deleted one included.
 *
 * | Route | Answers |
 * | --- | --- |
 * | `GET /api/admin/agents/{agentId}/changes` | `{ items, nextCursor, agent }`, newest first |
 * | `GET /api/admin/agents/{agentId}/changes/_export` | the same entries as CSV |
 *
 * Both take `from`, `to`, `integration` and `result`. A day in `from` or `to` is
 * a day in UTC; a caller with its own days sends times instead. An entry says which
 * action ran where, for whom, who allowed it and what came of it; it never
 * holds arguments or results, because the record does not.
 *
 * @module routes/admin/agentChanges
 */
import { requireFeature } from '../../featureRegistry.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { limitFrom } from '../../utils/pagination.js';
import { buildCsv } from '../../utils/csv.js';
import { AGENTS_FEATURE } from '../../services/agents/agentAccess.js';
import { getAgentRepository } from '../../services/agents/AgentRepository.js';
import {
  CHANGE_RESULTS,
  hasAgentChanges,
  listAgentChanges
} from '../../services/agents/agentChanges.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

/** The most rows of an export; the header `X-Export-Truncated` says when there are more. */
const MAX_EXPORT_ROWS = 100000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** A bound of the record as an ISO time: `edge` completes a value that is a day. */
function timeOf(value, name, edge) {
  if (value === undefined || value === '') return undefined;
  const text = typeof value === 'string' ? value : '';
  const time = Date.parse(DAY.test(text) ? `${text}T${edge}` : text);
  if (!(DAY.test(text) || TIME.test(text)) || Number.isNaN(time)) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      `${name} must be a day (YYYY-MM-DD) or a time (YYYY-MM-DDThh:mm:ssZ)`
    );
  }
  return new Date(time).toISOString();
}

/** A filter given once, repeated or comma-separated. */
function valuesOf(value) {
  return [value]
    .flat()
    .filter(entry => typeof entry === 'string')
    .flatMap(entry => entry.split(','))
    .map(entry => entry.trim())
    .filter(Boolean)
    .slice(0, 100);
}

function filtersOf(query) {
  const results = valuesOf(query.result);
  const unknown = results.find(result => !CHANGE_RESULTS.includes(result));
  if (unknown !== undefined) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      `result must be one of ${CHANGE_RESULTS.join(', ')}`
    );
  }
  return {
    from: timeOf(query.from, 'from', '00:00:00.000Z'),
    to: timeOf(query.to, 'to', '23:59:59.999Z'),
    integrations: valuesOf(query.integration),
    results
  };
}

function cursorOf(position) {
  return position ? Buffer.from(JSON.stringify(position), 'utf8').toString('base64url') : null;
}

function positionOf(cursor) {
  if (cursor === undefined || cursor === '') return null;
  try {
    const { ts, id } = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (typeof id === 'string' && typeof ts === 'string' && !Number.isNaN(Date.parse(ts))) {
      return { ts, id };
    }
  } catch {
    // falls through to the refusal
  }
  throw new ServiceError('INVALID_CURSOR', 'The cursor is not valid');
}

/** The agent of the request: one that exists, or one that is gone but left a record. */
async function agentOf(req) {
  const { agentId } = req.params;
  const agent = isAgentId(agentId) ? await getAgentRepository().get(agentId) : null;
  if (!agent && !(await hasAgentChanges(agentId))) {
    throw new ServiceError('AGENT_NOT_FOUND', 'Agent not found');
  }
  return { id: agentId, name: agent?.content?.name ?? null, deleted: !agent };
}

export default function registerAdminAgentChangeRoutes(app) {
  const gate = [requireFeature(AGENTS_FEATURE)];
  const base = '/api/admin/agents/:agentId/changes';

  /**
   * @swagger
   * /api/admin/agents/{agentId}/changes:
   *   get:
   *     summary: What an agent changed, newest first
   *     description: |
   *       Every tool call of the agent's runs that may have changed something, also of a
   *       deleted agent. An item has `ts`, `agentVersion`, `agentName` (at that time),
   *       `actsAs` (`kind`: `person` or `agent`; `name`: null for a deleted person),
   *       `integration` (`id`, `name`; null for a tool of iHub), `tool` (`id`, `name`),
   *       `sideEffect` (`write`, `destructive`, `unknown`), `allowedBy` (`approved`, `rule`,
   *       `without_asking`, `not_needed`; null for a call that did not run), `result`,
   *       `runId`, `parentRunId` and `origin`. No arguments and no results.
   *       `agent` is `{ id, name, deleted }`.
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: path, name: agentId, required: true, schema: { type: string } }
   *       - { in: query, name: from, schema: { type: string }, description: 'First day (UTC), or a time with its zone' }
   *       - { in: query, name: to, schema: { type: string }, description: 'Last day (UTC), or a time with its zone' }
   *       - { in: query, name: integration, schema: { type: string }, description: 'Installation ids, comma-separated' }
   *       - { in: query, name: result, schema: { type: string }, description: 'Of `succeeded`, `failed`, `held`, `refused`, `unknown`, comma-separated' }
   *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 200, default: 50 } }
   *       - { in: query, name: cursor, schema: { type: string } }
   *     responses:
   *       200:
   *         description: '`{ items, nextCursor, agent }`'
   *       400:
   *         description: '`VALIDATION_FAILED` (a filter), `INVALID_CURSOR`'
   *       403:
   *         description: Admin access required
   *       404:
   *         description: '`AGENT_NOT_FOUND`: no such agent, and no record of one'
   */
  app.get(buildServerPath(base), ...gate, adminAuth, async (req, res) => {
    const filters = filtersOf(req.query);
    const after = positionOf(req.query.cursor);
    const agent = await agentOf(req);
    const limit = limitFrom(req.query.limit, { fallback: 50, max: 200 });
    const { items, next } = await listAgentChanges(agent.id, { ...filters, after, limit });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      items,
      nextCursor: cursorOf(next),
      agent: { ...agent, name: agent.name ?? (await lastNameOf(agent.id, items)) }
    });
  });

  /**
   * @swagger
   * /api/admin/agents/{agentId}/changes/_export:
   *   get:
   *     summary: What an agent changed, as CSV
   *     description: |
   *       The entries of `GET /api/admin/agents/{agentId}/changes` with the same filters, one
   *       row each, at most 100,000. The header `X-Export-Truncated: true` says when there are
   *       more: narrow the days then.
   *     tags: [Admin - Agents]
   *     parameters:
   *       - { in: path, name: agentId, required: true, schema: { type: string } }
   *       - { in: query, name: from, schema: { type: string } }
   *       - { in: query, name: to, schema: { type: string } }
   *       - { in: query, name: integration, schema: { type: string } }
   *       - { in: query, name: result, schema: { type: string } }
   *     responses:
   *       200:
   *         description: The CSV file
   *       403:
   *         description: Admin access required
   *       404:
   *         description: '`AGENT_NOT_FOUND`'
   */
  app.get(buildServerPath(`${base}/_export`), ...gate, adminAuth, async (req, res) => {
    const filters = filtersOf(req.query);
    const agent = await agentOf(req);
    const { items, next } = await listAgentChanges(agent.id, {
      ...filters,
      limit: MAX_EXPORT_ROWS
    });
    if (next) res.setHeader('X-Export-Truncated', 'true');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="agent-changes-${agent.id}.csv"`);
    res.send(
      buildCsv(
        [
          'ts',
          'agentId',
          'agentName',
          'agentVersion',
          'actsAs',
          'person',
          'integration',
          'integrationId',
          'tool',
          'toolId',
          'sideEffect',
          'allowedBy',
          'result',
          'origin',
          'runId',
          'parentRunId'
        ],
        items.map(entry => [
          entry.ts,
          entry.agentId,
          entry.agentName,
          entry.agentVersion,
          entry.actsAs.kind,
          entry.actsAs.name,
          entry.integration?.name,
          entry.integration?.id,
          entry.tool?.name,
          entry.tool?.id,
          entry.sideEffect,
          entry.allowedBy,
          entry.result,
          entry.origin,
          entry.runId,
          entry.parentRunId
        ])
      )
    );
  });
}

/** The name a deleted agent had last, from its newest entry. */
async function lastNameOf(agentId, items) {
  const newest = items[0] ?? (await listAgentChanges(agentId, { limit: 1 })).items[0];
  return newest?.agentName ?? null;
}
