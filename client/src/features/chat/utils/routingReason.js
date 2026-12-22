// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the chat says about an answer the router ("Automatisch") picked the
 * model for: the router's name, the chat's level by its configured name, and
 * the reason in a sentence. Everything comes from what the server sent
 * (`run/started.routing`, stored as `routing`, and the router entry of the
 * model list); nothing is worked out here.
 *
 * @module features/chat/utils/routingReason
 */
import { getLocalizedContent } from '../../../utils/localizeContent';
import { isRouterEntry } from '../../../utils/modelFiltering';

/** The router entry of a model list, or null. */
export function routerOf(models) {
  return Array.isArray(models) ? models.find(isRouterEntry) || null : null;
}

/** The router's name as a person reads it. */
export function routerName(router, language, t) {
  const name = router ? getLocalizedContent(router.name, language) : '';
  return name || t('modelRouting.router.name', 'Automatic');
}

/**
 * A level's configured name, or its id when the router entry does not know it
 * (renamed since, or the model list is not loaded).
 */
export function levelName(router, levelId, language) {
  if (typeof levelId !== 'string' || !levelId) return '';
  const level = Array.isArray(router?.levels)
    ? router.levels.find(entry => entry?.id === levelId)
    : null;
  return (level && getLocalizedContent(level.name, language)) || levelId;
}

/**
 * The name of the route a pattern or the judge chose, as the router entry
 * names it; empty for the default route or a route the list does not know.
 *
 * @param {Object|null} router
 * @param {{id: string|null, source: string}|undefined} route
 * @param {string} [language]
 * @returns {string}
 */
export function routeName(router, route, language) {
  if (!route?.id || (route.source !== 'pattern' && route.source !== 'judge')) return '';
  const entry = Array.isArray(router?.routes)
    ? router.routes.find(candidate => candidate?.id === route.id)
    : null;
  return (entry && getLocalizedContent(entry.name, language)) || '';
}

/**
 * The highest level any answer of the chat ran at, by the router's order:
 * what the chat header shows. Null when no answer was routed.
 *
 * @param {Array<Object>} messages
 * @param {Object|null} router
 * @returns {string|null}
 */
export function chatLevelOf(messages, router) {
  const order = Array.isArray(router?.levels) ? router.levels.map(level => level.id) : [];
  let best = null;
  let bestRank = -1;
  for (const message of Array.isArray(messages) ? messages : []) {
    const level = message?.routing?.level;
    if (typeof level !== 'string' || !level) continue;
    const rank = order.indexOf(level);
    // A level the list does not know (yet) still counts: better shown than hidden.
    if (best === null || rank > bestRank) {
      best = level;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * Why the chat has its level, in one sentence ("Your chat counts as
 * Confidential because it holds IBAN."). Empty when nothing raised it.
 *
 * @param {{level: string, because: string|null, kinds?: string[]}} routing
 * @param {Object|null} router - The router entry of the model list
 * @param {Function} t
 * @param {string} [language]
 * @returns {string}
 */
export function levelReasonSentence(routing, router, t, language) {
  const level = levelName(router, routing?.level, language);
  const kinds = (Array.isArray(routing?.kinds) ? routing.kinds : [])
    .map(kind => t(`guardrails.kinds.${kind}`, kind))
    .join(', ');
  const reasons = {
    rule: t(
      'modelRouting.reason.rule',
      'Your chat counts as {{level}} because it holds {{kinds}}.',
      {
        level,
        kinds
      }
    ),
    keyword: t(
      'modelRouting.reason.keyword',
      'Your chat counts as {{level}} because of a marking in it.',
      {
        level
      }
    ),
    app: t('modelRouting.reason.app', 'Chats in this app count as at least {{level}}.', { level }),
    group: t('modelRouting.reason.group', 'Your chats count as at least {{level}}.', { level }),
    chat: t('modelRouting.reason.chat', 'An earlier message put this chat at {{level}}.', {
      level
    }),
    unsure: t(
      'modelRouting.reason.unsure',
      'Your chat counts as {{level}} because it could not be checked in full.',
      { level }
    ),
    policy: t('modelRouting.reason.policy', 'Every chat counts as at least {{level}}.', { level })
  };
  return reasons[routing?.because] || '';
}

/**
 * Why the router picked the answer's model, in one or two sentences. In
 * enforce mode a cleared model may have answered instead of the one the
 * person picked (`routing.rerouted`): the sentence names both.
 *
 * @param {Object} routing - `{ level, because, kinds, sticky, route, rerouted }`
 * @param {Object|null} router - The router entry of the model list
 * @param {string} modelName - The answer's model as a person reads it
 * @param {Function} t
 * @param {string} [language]
 * @param {string} [requestedName] - The model the person picked, when it was rerouted
 * @returns {string}
 */
export function routingSentence(routing, router, modelName, t, language, requestedName = '') {
  const chose = routing?.rerouted
    ? t(
        'modelRouting.reason.rerouted',
        '{{requested}} is not approved for this chat, so {{model}} answered.',
        { requested: requestedName || routing.rerouted.from, model: modelName }
      )
    : t('modelRouting.reason.chose', '{{router}} chose {{model}} for this message.', {
        router: routerName(router, language, t),
        model: modelName
      });
  const route = routeName(router, routing?.route, language);
  const fits = route
    ? t(
        'modelRouting.reason.route',
        'Your message is about {{route}}, and this model is meant for it.',
        {
          route
        }
      )
    : '';
  const reason =
    levelReasonSentence(routing, router, t, language) ||
    t('modelRouting.reason.none', 'Nothing in your chat needed a stricter model.');
  const sticky = routing?.sticky
    ? t('modelRouting.reason.sticky', 'The chat stays on this model while it is allowed.')
    : '';
  return [chose, fits, reason, sticky].filter(Boolean).join(' ');
}
