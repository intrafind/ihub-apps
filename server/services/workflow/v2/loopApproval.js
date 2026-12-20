// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One approval for a loop of a model-written plan (slice G "G5", #3785):
 * when the steps of a loop call an action whose approval policy asks for a
 * person, the engine lists the loop's items first and asks once for all of
 * them (`engine.js`, `_loopApproval`). The card names the action and every
 * item. Nothing is split into several approvals: a loop with more items than
 * `platform.workflows.plan.maxForEachItems` asks whether to go on with the
 * first ones or to stop, and only then shows the approval.
 *
 * The approval keeps what it covered: a hash of each item and a hash of each
 * action's arguments as the plan wrote them. An item whose hash is not among
 * them, or an action whose arguments changed, is parked: the action is not
 * called for it, and the item is listed as held back.
 *
 * A loop of a fixed workflow keeps asking per call, as before.
 *
 * @module services/workflow/v2/loopApproval
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import { itemLabelOf } from './plan.js';

/** What a loop's approval asks: approve the items, or what to do with too many. */
export const LOOP_GATE = Object.freeze({ items: 'items', tooMany: 'too_many' });

/** The answers of the question about too many items. */
export const TOO_MANY_ANSWERS = Object.freeze({ first: 'first', stop: 'stop' });

/** The error code of an item whose action was held back. */
export const ITEM_PARKED = 'ITEM_PARKED';

/** The error code of a loop that stopped because it had too many items. */
export const LOOP_TOO_LARGE = 'PLAN_LOOP_TOO_LARGE';

/** The most characters of one item the card shows. */
const MAX_ITEM_CHARS = 100;

/** The most characters of a card's text. */
const MAX_PROMPT_CHARS = 9500;

/** A hash of a value, the same for the same value whatever the order of its keys. */
function hashOf(value) {
  return createHash('sha256')
    .update(canonicalJson(value ?? null))
    .digest('hex')
    .slice(0, 32);
}

/** The hash of an item, as an approval keeps it. */
export function itemHashOf(item) {
  return hashOf({ item });
}

/** The hash of an Action step's call as the plan wrote it: the action and its arguments. */
export function templateHashOf(step) {
  return hashOf({ action: step?.action ?? null, with: step?.with ?? null });
}

/** Whether a run's definition is a plan its model wrote (a planned agent's run). */
export function isModelWrittenRun(record) {
  return record?.source?.locked === false && Boolean(record?.source?.plan);
}

/**
 * What a loop's approval covers once it is approved.
 *
 * @param {Object} params
 * @param {unknown[]} params.items - The items the card listed.
 * @param {Object[]} params.actions - The Action steps that asked.
 * @param {string|null} params.interactionId
 * @param {string} params.approvedAt
 * @returns {{interactionId: string|null, approvedAt: string, items: string[], actions: Object<string, string>}}
 */
export function coverageOf({ items, actions, interactionId, approvedAt }) {
  return {
    interactionId: interactionId ?? null,
    approvedAt,
    items: items.map(itemHashOf),
    actions: Object.fromEntries(actions.map(step => [step.id, templateHashOf(step)]))
  };
}

/**
 * Whether the approval of a loop covers one call of one of its Action steps:
 * null when the step did not ask (it follows its own policy), `covered` when
 * the item and the step's arguments are those that were approved, else
 * `parked`.
 *
 * @param {Object|null} coverage - {@link coverageOf}.
 * @param {Object} step - The Action step.
 * @param {unknown} item - The item it runs for.
 * @returns {'covered'|'parked'|null}
 */
export function coverageFor(coverage, step, item) {
  const expected = coverage?.actions?.[step?.id];
  if (expected === undefined) return null;
  if (expected !== templateHashOf(step)) return 'parked';
  return coverage.items.includes(itemHashOf(item)) ? 'covered' : 'parked';
}

/** The value of an answer: the value of a choice, or the answer itself. */
export function answerValueOf(answer) {
  return answer && typeof answer === 'object' ? answer.value : answer;
}

const WORDS = Object.freeze({
  en: {
    title: title => `Approve the loop "${title}"`,
    ask: (actions, count) =>
      `The agent's plan runs ${actions} once for each of these ${count} ${count === 1 ? 'item' : 'items'}. One approval covers all of them; an item that is not listed here is held back.`,
    item: (number, label) => `${number}. ${label}`,
    yes: count => `Run it for ${count === 1 ? 'this item' : `these ${count} items`}`,
    no: "Don't run it",
    tooManyTitle: title => `Too many items for the loop "${title}"`,
    tooMany: (actions, total, max) =>
      `The agent's plan would run ${actions} for ${total} items. One approval covers at most ${max}.`,
    first: max => `Go on with the first ${max}`,
    stop: 'Stop the run',
    notApproved: 'The loop was not approved, so its actions did not run',
    tooLarge: 'The loop had more items than one approval covers, and the run was stopped',
    parked: 'This item was not on the approved list, so its action did not run',
    unnamed: 'an item without a name'
  },
  de: {
    title: title => `Schleife „${title}“ freigeben`,
    ask: (actions, count) =>
      `Der Plan des Agenten führt ${actions} für jeden dieser ${count} ${count === 1 ? 'Eintrag' : 'Einträge'} einmal aus. Eine Freigabe gilt für alle; ein Eintrag, der hier nicht steht, wird zurückgehalten.`,
    item: (number, label) => `${number}. ${label}`,
    yes: count => `Für ${count === 1 ? 'diesen Eintrag' : `diese ${count} Einträge`} ausführen`,
    no: 'Nicht ausführen',
    tooManyTitle: title => `Zu viele Einträge für die Schleife „${title}“`,
    tooMany: (actions, total, max) =>
      `Der Plan des Agenten würde ${actions} für ${total} Einträge ausführen. Eine Freigabe gilt für höchstens ${max}.`,
    first: max => `Mit den ersten ${max} weitermachen`,
    stop: 'Ausführung beenden',
    notApproved: 'Die Schleife wurde nicht freigegeben, ihre Aktionen liefen nicht',
    tooLarge:
      'Die Schleife hatte mehr Einträge, als eine Freigabe abdeckt, und die Ausführung wurde beendet',
    parked: 'Dieser Eintrag stand nicht auf der freigegebenen Liste, seine Aktion lief nicht',
    unnamed: 'ein Eintrag ohne Namen'
  }
});

/** The words of a language, English when there are none. */
export function loopApprovalWords(language) {
  return WORDS[String(language || 'en').slice(0, 2)] || WORDS.en;
}

/** The actions of a card, each in quotes. */
function actionsText(titles) {
  return titles.map(title => `"${title}"`).join(', ');
}

/** One item as the card lists it. */
function shownItem(item, words) {
  const label =
    itemLabelOf(item) ??
    (item && typeof item === 'object' ? JSON.stringify(item).slice(0, MAX_ITEM_CHARS) : null);
  if (!label) return words.unnamed;
  return label.length > MAX_ITEM_CHARS ? `${label.slice(0, MAX_ITEM_CHARS - 1)}…` : label;
}

/**
 * The question that approves a loop: the action, every item, and a yes or no.
 *
 * @param {Object} params
 * @param {string[]} params.actions - The titles of the actions that ask.
 * @param {unknown[]} params.items
 * @param {string} [params.language]
 * @returns {{message: string, count: number, inputType: string, options: Object[]}}
 *   `count`: the items the card lists, from the first; the approval covers those.
 */
export function itemsPrompt({ actions, items, language = 'en' }) {
  const words = loopApprovalWords(language);
  const lines = items.map((item, index) => words.item(index + 1, shownItem(item, words)));
  // The card names only the items that fit on it, and the approval covers
  // only those: an item the person did not see is held back.
  let count = items.length;
  const lengthOf = shown =>
    [words.ask(actionsText(actions), shown), '', ...lines.slice(0, shown)].join('\n').length;
  while (count > 1 && lengthOf(count) > MAX_PROMPT_CHARS) count -= 1;
  let message = [words.ask(actionsText(actions), count), '', ...lines.slice(0, count)].join('\n');
  if (message.length > MAX_PROMPT_CHARS) message = `${message.slice(0, MAX_PROMPT_CHARS - 1)}…`;
  return {
    message,
    count,
    inputType: 'single_select',
    options: [
      { value: 'yes', label: words.yes(count) },
      { value: 'no', label: words.no }
    ]
  };
}

/**
 * The question of a loop with more items than one approval covers.
 *
 * @param {Object} params
 * @param {string[]} params.actions
 * @param {number} params.total - Every item the loop found.
 * @param {number} params.max - The items one approval covers.
 * @param {string} [params.language]
 * @returns {{message: string, inputType: string, options: Object[]}}
 */
export function tooManyPrompt({ actions, total, max, language = 'en' }) {
  const words = loopApprovalWords(language);
  return {
    message: words.tooMany(actionsText(actions), total, max),
    inputType: 'single_select',
    options: [
      { value: TOO_MANY_ANSWERS.first, label: words.first(max) },
      { value: TOO_MANY_ANSWERS.stop, label: words.stop }
    ]
  };
}
