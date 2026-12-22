// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The level of a chat turn as route and enforce mode use it: the conversation
 * that will be sent is scanned (a very long one at its start and its end, the
 * part in between counting as unsure), and the soft rules the person set
 * aside earlier in the chat do not raise it again.
 *
 * @module services/routing/assessTurn
 */
import { highestLevel, levelRank } from '../../../shared/routing/levels.js';
import { cappedText, conversationPieces, isCapped } from './observeTurn.js';
import { assessLevel } from './sensitivity.js';

/**
 * The ids of the policy's soft rules: the ones a person may set aside.
 *
 * @param {Object} policy
 * @returns {Set<string>}
 */
export function softRuleIds(policy) {
  return new Set(
    (policy?.levelRules || []).filter(rule => rule.dismiss === 'soft').map(rule => rule.id)
  );
}

/**
 * Assess a turn.
 *
 * @param {Object} policy - A validated `modelRouting.json`
 * @param {Object} input
 * @param {Array<Object>} input.messages - The conversation that will be sent
 * @param {string} [input.appId]
 * @param {string[]} [input.groups]
 * @param {string[]} [input.dismissedRules] - Soft rules set aside earlier in this chat; a
 *   hard rule listed here still counts
 * @returns {{level: string, rank: number, levelSources: Array<Object>, detectorError: boolean,
 *   truncated: boolean}} As `assessLevel`, without the sources set aside
 */
export function assessTurn(policy, { messages, appId, groups = [], dismissedRules = [] }) {
  const pieces = conversationPieces(messages);
  const assessed = assessLevel(policy, {
    text: cappedText(pieces),
    omitted: isCapped(pieces),
    appId,
    groups
  });
  const setAside = new Set(Array.isArray(dismissedRules) ? dismissedRules : []);
  if (setAside.size === 0) return assessed;
  const soft = softRuleIds(policy);
  // The text that raised a rule set aside is still in the conversation and
  // would raise it again.
  const kept = assessed.levelSources.filter(
    source => !(source.source === 'rule' && soft.has(source.id) && setAside.has(source.id))
  );
  if (kept.length === assessed.levelSources.length) return assessed;
  const level = highestLevel(policy.levels, [
    policy.unsure?.startLevel,
    ...kept.map(source => source.level)
  ]);
  return { ...assessed, level, rank: levelRank(policy.levels, level), levelSources: kept };
}
