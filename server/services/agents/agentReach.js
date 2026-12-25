// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What an agent can reach: its connected systems, whether it can change
 * something there, and whether it reads content from outside.
 *
 * Decided by the same rules as the approval of a call (`utils/toolApproval.js`,
 * `run/seams/taintGate.js`): an administrator's override first, then what the
 * integration's definition declares. A read only a remote server claims is not
 * trusted. No connected system is asked: an action nobody declared is
 * `unknown`, and counts as one that can change something.
 *
 * @module services/agents/agentReach
 */
import { resolveSideEffect, resolveUntrustedInput } from '../../utils/toolApproval.js';
import { toolDefinitionOf } from '../integrations/actionDetail.js';
import installedIntegrationService from '../integrations/InstalledIntegrationService.js';

/** What an agent can do in other systems, from harmless to the most. */
export const REACH_EFFECTS = Object.freeze(['none', 'read', 'unknown', 'write', 'destructive']);

const stronger = (a, b) => (REACH_EFFECTS.indexOf(b) > REACH_EFFECTS.indexOf(a) ? b : a);

/** Whether an effect is one that can change something. */
export function canChange(effect) {
  return REACH_EFFECTS.indexOf(effect) >= REACH_EFFECTS.indexOf('unknown');
}

/**
 * Works out the reach of many agents, asking for each installation and set of
 * actions once.
 *
 * @param {Object} [options]
 * @param {string} [options.language] - For the names of the systems.
 * @param {(id: string, language: string) => Promise<Object|null>} [options.resolve]
 * @returns {(entry: {integrations: Array<{id: string, actions: string[]}>, webSearch: boolean}) =>
 *   Promise<{effect: string, outside: boolean, systems: Array<Object>}>}
 */
export function createReachResolver({
  language = 'en',
  resolve = (id, lang) => installedIntegrationService.resolve(id, lang)
} = {}) {
  const installations = new Map();
  const bindings = new Map();

  const installationOf = id => {
    if (!installations.has(id)) {
      installations.set(
        id,
        Promise.resolve()
          .then(() => resolve(id, language))
          .catch(() => null)
      );
    }
    return installations.get(id);
  };

  async function systemOf({ id, actions }) {
    const resolved = await installationOf(id);
    if (!resolved?.definition) {
      // Not installed any more, or its definition is gone: it can do nothing now.
      return { id, name: resolved?.label || id, available: false, effect: 'none', outside: false };
    }
    let effect = 'none';
    let outside = false;
    for (const name of actions) {
      const listed = (resolved.definition.actions || []).find(action => action.name === name);
      const tool = toolDefinitionOf(resolved, { ...listed, name });
      const own = resolveSideEffect(tool, resolved.instance);
      effect = stronger(
        effect,
        own.sideEffect === 'read' && own.sideEffectSource === 'annotation'
          ? 'unknown'
          : own.sideEffect
      );
      outside ||= resolveUntrustedInput(tool, resolved.instance);
    }
    return {
      id,
      name: resolved.label || id,
      available: resolved.instance.enabled !== false && !resolved.blocked && !resolved.incompatible,
      effect,
      outside
    };
  }

  const bindingOf = binding => {
    const key = `${binding.id}\n${[...binding.actions].sort((a, b) => a.localeCompare(b)).join('\n')}`;
    if (!bindings.has(key)) bindings.set(key, systemOf(binding));
    return bindings.get(key);
  };

  return async entry => {
    const systems = await Promise.all((entry.integrations || []).map(bindingOf));
    return {
      effect: systems.reduce((most, system) => stronger(most, system.effect), 'none'),
      outside: entry.webSearch === true || systems.some(system => system.outside),
      systems
    };
  };
}
