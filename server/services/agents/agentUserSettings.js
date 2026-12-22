// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What one person changed on a provided agent for themselves: the fields the
 * publisher left open to them (`userSettableFields`: `model`, `skills`).
 *
 *   `agent-user-settings/<agentId>__<digest of the person>`
 *
 * filed under the person, so it goes when they are deleted, and removed by
 * key prefix when the agent goes. A stored value the publisher no longer
 * leaves open is ignored, never deleted: opening the field again brings it
 * back.
 *
 * @module services/agents/agentUserSettings
 */
import { createHash } from 'node:crypto';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { isAgentId } from '../../../shared/agentDefinition.js';

/** Namespace of the settings. */
export const AGENT_USER_SETTINGS_NAMESPACE = RUNTIME_NAMESPACES.agentUserSettings;

/** The fields a publisher may leave open to the people who use a provided agent. */
export const USER_SETTABLE_FIELDS = Object.freeze(['model', 'skills']);

/**
 * Key of the settings one person keeps with a provided agent.
 *
 * @param {string} agentId
 * @param {string} userId
 * @returns {string}
 */
export function userSettingsKey(agentId, userId) {
  const digest = createHash('sha256').update(String(userId)).digest('hex').slice(0, 32);
  return `${agentId}__${digest}`;
}

/**
 * The content a person runs: the provided agent's content with the person's
 * own values for the fields the publisher left open.
 *
 * @param {Object} content - The stored content.
 * @param {string[]|undefined} openFields - The agent's `userSettableFields`.
 * @param {Object|null} settings - The person's settings ({@link AgentUserSettingsStore#get}).
 * @returns {Object}
 */
export function applyUserSettings(content, openFields, settings) {
  if (!settings || !Array.isArray(openFields) || openFields.length === 0) return content;
  const next = { ...content };
  for (const field of openFields) {
    if (!USER_SETTABLE_FIELDS.includes(field)) continue;
    if (settings[field] === undefined) continue;
    if (field === 'model' && settings.model === null) continue;
    next[field] = settings[field];
  }
  return next;
}

/**
 * The settings store on a document store.
 */
export class AgentUserSettingsStore {
  constructor({ documents = null } = {}) {
    this.documents = documents || null;
  }

  isAvailable() {
    return Boolean(this.documents);
  }

  /**
   * One person's settings of a provided agent, or null when they set nothing.
   *
   * @param {string} agentId
   * @param {string} userId
   * @returns {Promise<{model?: string|null, skills?: boolean, updatedAt: string}|null>}
   */
  async get(agentId, userId) {
    if (!this.isAvailable() || !isAgentId(agentId) || !userId) return null;
    const doc = await this.documents.get(
      AGENT_USER_SETTINGS_NAMESPACE,
      userSettingsKey(agentId, userId)
    );
    return doc?.data || null;
  }

  /**
   * Replace one person's settings of a provided agent. An empty object
   * removes them.
   *
   * @param {string} agentId
   * @param {string} userId
   * @param {{model?: string|null, skills?: boolean}} values
   * @returns {Promise<Object|null>}
   */
  async put(agentId, userId, values) {
    if (!this.isAvailable() || !isAgentId(agentId) || !userId) return null;
    const key = userSettingsKey(agentId, userId);
    const kept = Object.fromEntries(
      USER_SETTABLE_FIELDS.filter(field => values?.[field] !== undefined).map(field => [
        field,
        values[field]
      ])
    );
    if (Object.keys(kept).length === 0) {
      await this.documents.delete(AGENT_USER_SETTINGS_NAMESPACE, key);
      return null;
    }
    const next = { ...kept, updatedAt: new Date().toISOString() };
    const stored = await this.documents.put(AGENT_USER_SETTINGS_NAMESPACE, key, next, {
      ownerId: String(userId)
    });
    return stored?.data || next;
  }

  /**
   * Remove everyone's settings of an agent: what deleting the agent does.
   *
   * @param {string} agentId
   * @returns {Promise<void>}
   */
  async removeAgent(agentId) {
    if (!this.isAvailable() || !isAgentId(agentId)) return;
    await this.documents.deletePrefix(AGENT_USER_SETTINGS_NAMESPACE, `${agentId}__`);
  }

  /**
   * Remove every setting one person keeps: what deleting the person does.
   *
   * @param {string} userId
   * @returns {Promise<number>} How many were removed.
   */
  async removeOfUser(userId) {
    if (!this.isAvailable() || !userId) return 0;
    let removed = 0;
    for (;;) {
      const page = await this.documents.list(AGENT_USER_SETTINGS_NAMESPACE, {
        ownerId: String(userId),
        includeData: false,
        limit: 200
      });
      let gone = 0;
      for (const doc of page.items) {
        if (await this.documents.delete(AGENT_USER_SETTINGS_NAMESPACE, doc.key)) gone += 1;
      }
      removed += gone;
      if (gone === 0) break;
    }
    return removed;
  }
}

let cached = null;
let cachedProvider = null;

/**
 * The process-wide settings store on the configured storage.
 *
 * @returns {AgentUserSettingsStore}
 */
export function getAgentUserSettingsStore() {
  const provider = getStorage();
  if (!cached || cachedProvider !== provider) {
    cachedProvider = provider;
    cached = new AgentUserSettingsStore({ documents: readFacet(provider, 'documents') });
  }
  return cached;
}
