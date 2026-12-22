// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The patterns of the router's routes (`routes.js`): the first route whose
 * pattern matches the last user message, and the examples a pattern sends to
 * another route. Without I/O, so the config loader can check a policy file.
 *
 * @module services/routing/routePatterns
 */
import logger from '../../utils/logger.js';
import { runCustomRegex } from '../guardrails/detectors/customRegex.js';

const COMPONENT = 'ModelRouting';

/** The text of a message, without attachments. */
function textOf(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part === 'string' ? part : part?.type === 'text' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/** The person's messages, oldest first. */
export function userTexts(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(message => message?.role === 'user')
    .map(textOf)
    .filter(text => text.trim().length > 0);
}

/** Cut a text from the middle to `max` characters. */
export function cutMiddle(text, max) {
  if (text.length <= max) return text;
  const half = Math.floor((max - 3) / 2);
  return `${text.slice(0, half)} … ${text.slice(text.length - half)}`;
}

/**
 * The first route whose pattern matches the last user message, or null. A
 * pattern that runs out of time or does not compile counts as no match.
 *
 * @param {Object} policy - A validated `modelRouting.json`
 * @param {Array<Object>} messages - The conversation
 * @returns {Object|null} The route
 */
export function matchPatternRoute(policy, messages) {
  const routes = policy?.router?.routes || [];
  if (routes.length === 0) return null;
  const last = userTexts(messages).at(-1);
  if (!last) return null;
  return matchingRoute(routes, last);
}

/** The first route with a pattern that matches `text`. */
function matchingRoute(routes, text) {
  for (const route of routes) {
    for (const pattern of route.patterns || []) {
      try {
        if (runCustomRegex({ pattern, flags: 'i' }, text).length > 0) return route;
      } catch (error) {
        logger.warn('A route pattern was skipped', {
          component: COMPONENT,
          routeId: route.id,
          error: error?.code || error?.name
        });
      }
    }
  }
  return null;
}

/**
 * The examples that a pattern sends to another route than their own, so the
 * admin sees that the patterns and the examples disagree.
 *
 * @param {Object} policy - A validated `modelRouting.json`
 * @returns {Array<{routeId: string, example: number, matchedRouteId: string}>}
 */
export function crossCheckExamples(policy) {
  const routes = policy?.router?.routes || [];
  const conflicts = [];
  for (const route of routes) {
    (route.examples || []).forEach((example, index) => {
      const matched = matchingRoute(routes, example);
      if (matched && matched.id !== route.id) {
        conflicts.push({ routeId: route.id, example: index, matchedRouteId: matched.id });
      }
    });
  }
  return conflicts;
}
