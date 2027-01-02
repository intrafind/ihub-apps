// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { canonical, fingerprint, pointer } from '../../ledger.js';

/**
 * Topics: the fixed dialogs of a Copilot Studio agent. iHub has no dialogs,
 * so a topic is a loss, except the standard ones every new agent gets, as
 * long as nobody changed them.
 *
 * @module shared/switchover/readers/copilotStudio/topics
 */

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Texts of a dialog; the rest of it is what the dialog does. */
const TEXT_KEYS = new Set([
  ...['activity', 'text', 'speak', 'prompt', 'title', 'displayName', 'triggerQueries']
]);

/** Fields of a dialog that say nothing about what it does. */
const NO_STEPS = new Set(['id', 'mcs.metadata', '#comments', '#remarks']);

/** A dialog without what differs from agent to agent: step IDs, the agent's own name. */
function comparable(value, withoutTexts, key) {
  if (withoutTexts && TEXT_KEYS.has(key) && !isObject(value)) return '';
  if (Array.isArray(value)) return value.map(item => comparable(item, withoutTexts));
  if (isObject(value)) {
    const kept = Object.entries(value).filter(([name]) => !NO_STEPS.has(name));
    // "None of these", the one text of a standard topic in a field called `value`.
    const label = withoutTexts && value.kind === 'SetTextVariable';
    return Object.fromEntries(
      kept.map(([name, child]) => [
        name,
        label && name === 'value' ? '' : comparable(child, withoutTexts, name)
      ])
    );
  }
  if (key === 'dialog' && typeof value === 'string') return value.slice(value.indexOf('.'));
  return value;
}

const encoder = new TextEncoder();
const mark = value => fingerprint(encoder.encode(canonical(value)));

const normalize = topic => mark(comparable(topic, false));
const textless = topic => mark(comparable(topic, true));

/** Standard topics as Copilot Studio creates them (2024 to 2026, English). */
const STANDARD = new Set([
  '393 bytes, checksum f1bf351e', // Greeting
  '703 bytes, checksum ff5ead60', // Goodbye
  '265 bytes, checksum 53b27737', // ThankYou
  '618 bytes, checksum e7ab0b31', // StartOver
  '305 bytes, checksum 52aa6d9d', // ResetConversation
  '1350 bytes, checksum 27eb566d', // EndofConversation
  '1690 bytes, checksum 9be2c8a3', // Escalate
  '1682 bytes, checksum 0e970629', // Escalate, 2024
  '347 bytes, checksum 421fea02', // Fallback
  '328 bytes, checksum 9756211d', // Search
  '358 bytes, checksum 07762052', // Signin
  '920 bytes, checksum 271a6404', // MultipleTopicsMatched
  '1017 bytes, checksum a5e47676', // OnError
  '953 bytes, checksum f2e59d2e', // OnError, 2024
  '360 bytes, checksum 21930330', // ConversationStart
  '291 bytes, checksum e1a6a796', // ConversationStart
  '568 bytes, checksum b761aaf0' // ConversationStart, 2025
]);
/**
 * The same without their texts, by name: a standard topic in another language
 * or with edited texts.
 */
const STANDARD_STEPS = {
  Greeting: ['247 bytes, checksum f9c7dd25'],
  Goodbye: ['552 bytes, checksum 169dc2da'],
  ThankYou: ['199 bytes, checksum b375f32e'],
  StartOver: ['483 bytes, checksum 43fd22c1'],
  ResetConversation: ['280 bytes, checksum c21dd555'],
  EndofConversation: ['1141 bytes, checksum 3ecd8a46'],
  Escalate: ['261 bytes, checksum 50945229'],
  Fallback: ['277 bytes, checksum acf7c2a2'],
  Signin: ['272 bytes, checksum 52e2d46c'],
  MultipleTopicsMatched: ['882 bytes, checksum b9fbd5d2'],
  OnError: ['695 bytes, checksum 60e53426', '631 bytes, checksum d9bce75e']
};

export const isStandardTopic = topic => STANDARD.has(normalize(topic));
/** "One phrase, one answer" is what many a topic of the customer looks like, so here the name counts. */
const PLAIN = new Set(['Greeting', 'ThankYou']);

/** Whether a topic does what a standard one does, whatever the language of its texts. */
export function hasStandardSteps(topic, schemaName) {
  const steps = textless(topic);
  const own = String(schemaName).split('.').pop();
  return Object.entries(STANDARD_STEPS).some(
    ([name, marks]) => marks.includes(steps) && (!PLAIN.has(name) || name === own)
  );
}

/**
 * Whether the texts of a topic can hold something people need to know: a
 * number, an address, or anything at all where the topic says whom to ask.
 */
export function mayHoldFacts(topic) {
  if (topic.beginDialog?.kind === 'OnEscalate') return true;
  const visit = (value, key) => {
    if (typeof value === 'string') return TEXT_KEYS.has(key) && /[\d@]|https?:|www\./i.test(value);
    if (Array.isArray(value)) return value.some(item => visit(item, key));
    return isObject(value) && Object.entries(value).some(([name, child]) => visit(child, name));
  };
  return visit(topic.beginDialog?.actions, '');
}

/** Every step of a dialog as `[step, pointer]`, nested ones too. */
export function stepsOf(topic) {
  const steps = [];
  const visit = (value, at) => {
    if (value === null || typeof value !== 'object') return;
    if (!Array.isArray(value) && typeof value.kind === 'string') steps.push([value, at]);
    for (const [key, child] of Object.entries(value)) visit(child, at + pointer(key));
  };
  visit(topic?.beginDialog?.actions, '/beginDialog/actions');
  visit(topic?.beginDialog?.elseActions, '/beginDialog/elseActions');
  return steps;
}

const quote = text => {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return say`"${line.length > 60 ? `${line.slice(0, 59)}…` : line}"`;
};

const TRIGGERS = {
  OnUnknownIntent: say`when nothing else fits the question`,
  OnConversationStart: say`at the start of a chat`,
  OnEscalate: say`when someone asks for a person`,
  OnError: say`after an error`,
  OnSignIn: say`when someone has to sign in`,
  OnSelectIntent: say`when several topics fit`,
  OnSystemRedirect: say`when another topic calls it`,
  OnRedirect: say`when another topic calls it`,
  OnInactivity: say`when the person stops writing`,
  OnKnowledgeRequested: say`before knowledge is searched`,
  OnGeneratedResponse: say`before a generated answer is sent`,
  OnOutgoingMessage: say`before a message is sent`,
  OnPlanComplete: say`when the agent has finished its steps`,
  OnActivity: say`when a message or event arrives`,
  OnEventActivity: say`when an event arrives`,
  OnToolSelected: say`when the model picks it`
};

/** When a topic starts, in words. `isCalled`: another topic starts it by its name. */
export function triggerOf(topic, isCalled = false) {
  const begin = topic?.beginDialog;
  const phrases = [begin?.intent?.triggerQueries].flat().filter(text => typeof text === 'string');
  if (begin?.kind === 'OnRecognizedIntent') {
    if (phrases.length > 0) {
      const more = phrases.length > 1 ? say` or ${phrases.length - 1} similar` : '';
      return say`when someone writes ${quote(phrases[0])}${more}`;
    }
    if (isCalled && !topic.modelDescription) return say`when another topic calls it`;
    return topic.modelDescription
      ? say`when the model picks it: ${quote(topic.modelDescription)}`
      : say`when the model picks it`;
  }
  return (
    TRIGGERS[begin?.kind] ||
    (begin?.kind ? say`trigger ${begin.kind}` : say`this importer did not find when it starts`)
  );
}

const DOES = [
  [/^InvokeFlow/, say`ran a flow`],
  [/^InvokeConnector/, say`used a connector`],
  [/^InvokeAIBuilder/, say`ran an AI Builder prompt`],
  [/^InvokeSkill/, say`called a skill`],
  [/^InvokeMcp/, say`used an MCP server`],
  [/^HttpRequest/, say`called a web address`],
  [/^(SearchAndSummarize|SearchKnowledge|AnswerQuestion)/, say`searched the knowledge`],
  [/^(Question|AdaptiveCardPrompt|CSATQuestion|OAuthInput)$/, say`asked for details`],
  [/^TransferConversation/, say`handed the chat to a person`],
  [/^SetVariable|^ParseValue|^EditTable/, say`worked with stored values`]
];

/** What is lost with a topic, and what a person can do about it. */
export function lossOf(topic) {
  const kinds = stepsOf(topic).map(([step]) => step.kind);
  const does = DOES.filter(([pattern]) => kinds.some(kind => pattern.test(kind))).map(
    ([, text]) => text
  );
  const start = say`iHub has no fixed dialogs; the model of the app answers freely.`;
  if (does.length === 0 && kinds.includes('SendActivity')) {
    return say`${start} This topic gave fixed answers: copy them into the instructions or into a file of the app.`;
  }
  const facts = kinds.includes('SendActivity')
    ? say` If its messages hold facts, copy them into the instructions.`
    : '';
  return does.length > 0 ? say`${start} This topic ${joined(does, ', ')}.${facts}` : start;
}

/** `[pointer, text]` of the instructions a topic gives to the model in its own steps. */
export function instructionsIn(topic) {
  return stepsOf(topic).flatMap(([step, at]) =>
    Object.entries(step)
      .filter(([key, value]) => /instructions$/i.test(key) && typeof value === 'string' && value)
      .map(([key, value]) => [at + pointer(key), value])
  );
}

/** Schema names of the topics a topic calls. */
export const calledTopics = topic =>
  stepsOf(topic)
    .map(([step]) => step.dialog)
    .filter(name => typeof name === 'string' && !name.startsWith('='));

/** The parts of a start topic that only greets, or `null`. */
export function greetingOf(topic) {
  const begin = topic?.beginDialog;
  if (begin?.kind !== 'OnConversationStart' || begin.condition) return null;
  const actions = Array.isArray(begin.actions) ? begin.actions : [];
  const [first] = actions;
  if (first?.kind !== 'SendActivity') return null;
  const at = '/beginDialog/actions/0/activity';
  const activity = first.activity;
  if (typeof activity === 'string') return { text: activity, at, replies: [] };
  if (typeof activity?.text === 'string') {
    return { text: activity.text, at: `${at}/text`, replies: repliesOf(activity, at) };
  }
  if (typeof activity?.text?.[0] !== 'string') return null;
  return { text: activity.text[0], at: `${at}/text/0`, replies: repliesOf(activity, at) };
}

function repliesOf(activity, at) {
  return (Array.isArray(activity.quickReplies) ? activity.quickReplies : [])
    .map((reply, index) => ({ reply, at: `${at}/quickReplies/${index}` }))
    .filter(({ reply }) => typeof reply?.text === 'string' && reply.text && !reply.value)
    .map(({ reply, at: replyAt }) => ({ text: reply.text, at: replyAt }));
}
