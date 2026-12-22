// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reading the model routing policy (`modelRouting.json`, concept
 * `concepts/auto-model-routing-2026-12/`).
 *
 * @module services/routing/routingPolicy
 */
import { ROUTING_MODES } from '../../../shared/routing/levels.js';

/**
 * The rollout state for one app: its own entry in `appModes`, else the global
 * `mode`. Anything unknown means `off`.
 *
 * @param {Object|null|undefined} policy - A validated `modelRouting.json`
 * @param {string} [appId]
 * @returns {'off'|'observe'|'route'|'enforce'}
 */
export function routingModeFor(policy, appId) {
  if (!policy || typeof policy !== 'object') return 'off';
  const own = appId ? policy.appModes?.[appId] : undefined;
  const mode = own ?? policy.mode;
  return ROUTING_MODES.includes(mode) ? mode : 'off';
}
