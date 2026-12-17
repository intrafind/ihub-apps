// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The report of a sub-agent (#3196): what it found, what that rests on, what
 * stayed open and what it did not do, for every way a sub-agent can end.
 *
 * The sub-agent is asked to answer with the four sections
 * ({@link REPORT_SECTIONS}, `assemble/fromBrief.js`). When its answer lacks
 * one, or it ended without an answer (failed, stopped, out of time, rounds or
 * tokens), the server writes the report: the answer as the findings, the tools
 * it called as the evidence, and the reason it ended under "Not done".
 *
 * The full report is stored as an artifact of the parent chat. The parent's
 * model reads a summary cut at `subAgents.maxOutputChars`, framed as data of
 * origin `child_report` (`assemble/dataFrame.js`): a report is never a
 * message of the person, and a steer marker or "ignore previous instructions"
 * in it stays data.
 *
 * @module services/delegation/report
 */

import { createEnvelope } from '../run/events/envelope.js';
import { frameData } from '../run/assemble/dataFrame.js';

/** The sections of a report, in order. */
export const REPORT_SECTIONS = Object.freeze([
  'Findings',
  'Evidence',
  'Open questions',
  'Not done'
]);

/** How a sub-agent ended. */
export const CHILD_END_STATES = Object.freeze([
  'completed',
  'rounds',
  'tokens',
  'time',
  'stopped',
  'failed'
]);

/** Characters of the summary when no `maxOutputChars` is set. */
export const DEFAULT_SUMMARY_CHARS = 4000;

/** What "Not done" says for an end state other than `completed`. */
const NOT_DONE = Object.freeze({
  rounds: 'The sub-agent used all the tool rounds it may take and stopped before it finished.',
  tokens: 'The sub-agent used all the tokens it may use and stopped before it finished.',
  time: 'The sub-agent ran out of time and stopped before it finished.',
  stopped: 'The sub-agent was stopped before it finished.',
  failed: 'The sub-agent failed before it finished.'
});

/**
 * The items under a report's "Open questions": its list items, or 1 for a
 * section of plain text that is not "None…". 0 when the section is empty or
 * missing.
 *
 * @param {string} text - the report
 * @returns {number}
 */
export function openQuestionsOf(text) {
  if (typeof text !== 'string') return 0;
  const match = /^##\s+Open questions\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(text);
  const body = match ? match[1].trim() : '';
  if (!body || /^none\b/i.test(body)) return 0;
  const items = body.split('\n').filter(line => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line));
  return items.length || 1;
}

/** Whether the text holds every section as a level-2 heading. */
export function hasAllSections(text) {
  if (typeof text !== 'string') return false;
  return REPORT_SECTIONS.every(section => new RegExp(`^##\\s+${section}\\s*$`, 'mi').test(text));
}

/**
 * The end state of a child from what its host returned.
 *
 * @param {Object} outcome - the child host's result (`childRun.ChildHost`)
 * @returns {'completed'|'rounds'|'tokens'|'time'|'stopped'|'failed'}
 */
export function endStateOf(outcome) {
  if (!outcome) return 'failed';
  if (outcome.aborted) return 'stopped';
  if (outcome.status === 'ok') {
    if (outcome.budgetReason === 'rounds' || outcome.budgetReason === 'tokens') {
      return outcome.budgetReason;
    }
    return 'completed';
  }
  if (outcome.error?.providerCode === 'WALL_CLOCK') return 'time';
  return 'failed';
}

/** The evidence the server can name: the tools the child called. */
function evidenceOf(toolCalls) {
  const lines = (Array.isArray(toolCalls) ? toolCalls : [])
    .map(call => call?.toolName)
    .filter(Boolean)
    .map(name => `- Called \`${String(name).slice(0, 100)}\``);
  return lines.length > 0 ? lines.join('\n') : 'No tool was called.';
}

/**
 * The report of a child, in Markdown, with every section.
 *
 * @param {Object} params
 * @param {string} params.task - the brief's task
 * @param {Object} params.outcome - the child host's result
 * @returns {{state: string, text: string}}
 */
export function buildReport({ task, outcome }) {
  const state = endStateOf(outcome);
  const answer =
    typeof outcome?.finalMessage?.content === 'string' ? outcome.finalMessage.content.trim() : '';
  const notDone = NOT_DONE[state];
  const title = `# Sub-agent report\n\n**Task:** ${String(task).trim()}`;
  if (state === 'completed' && hasAllSections(answer)) {
    return { state, text: `${title}\n\n${answer}\n` };
  }
  if (hasAllSections(answer)) {
    // The sub-agent wrote a report and then hit a limit: say so under "Not done".
    return {
      state,
      text: `${title}\n\n${answer.replace(/^##\s+Not done\s*$/im, `## Not done\n\n${notDone}\n`)}\n`
    };
  }
  const sections = {
    Findings: answer || 'The sub-agent gave no answer.',
    Evidence: evidenceOf(outcome?.toolCalls),
    'Open questions': 'None stated.',
    'Not done': notDone || 'Nothing.'
  };
  const body = REPORT_SECTIONS.map(section => `## ${section}\n\n${sections[section]}`).join('\n\n');
  return { state, text: `${title}\n\n${body}\n` };
}

/**
 * The report cut to `maxChars`, at a line break where there is one close by.
 *
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {{summary: string, cut: boolean}}
 */
export function summaryOf(text, maxChars = DEFAULT_SUMMARY_CHARS) {
  const limit =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_SUMMARY_CHARS;
  const value = String(text ?? '');
  if (value.length <= limit) return { summary: value, cut: false };
  const head = value.slice(0, limit);
  const lineBreak = head.lastIndexOf('\n');
  return { summary: lineBreak > limit * 0.8 ? head.slice(0, lineBreak) : head, cut: true };
}

/**
 * What a report event carries: the summary, cut at `maxChars`, and the fields
 * the server sets (the child, its end state, whether the summary was cut, the
 * stored report). The same for a report the parent waits for and for one that
 * comes back later and wakes the parent chat (`reportWake.js`).
 *
 * @param {Object} params
 * @param {string} params.childRunId
 * @param {string} params.state - {@link CHILD_END_STATES}
 * @param {string} params.report - the full report
 * @param {number} [params.maxChars] - `subAgents.maxOutputChars`
 * @param {Object|null} [params.artifact] - the stored report's descriptor
 * @param {Object} [params.extra] - further fields the server sets (title, app, depth)
 * @returns {{text: string, fields: Object<string, string>}}
 */
export function reportPayload({
  childRunId,
  state,
  report,
  maxChars,
  artifact = null,
  extra = {}
}) {
  const { summary, cut } = summaryOf(report, maxChars);
  const note = cut
    ? artifact
      ? '\n\n(The report was cut here. The full report is stored in this chat.)'
      : '\n\n(The report was cut here.)'
    : '';
  return {
    text: `${summary}${note}`,
    fields: {
      child: childRunId,
      state,
      cut: cut ? 'true' : 'false',
      ...(artifact?.id ? { report: artifact.id } : {}),
      ...extra
    }
  };
}

/**
 * What the parent's model reads: the summary, framed as data of origin
 * `child_report`, with the child, its end state and the stored report as
 * fields the server sets.
 *
 * @param {Object} params
 * @param {Readonly<Object>|string} params.run - the parent's run context (its frame delimiter)
 * @param {string} params.chatId - the parent chat
 * @param {string} params.childRunId
 * @param {string} params.state - {@link CHILD_END_STATES}
 * @param {string} params.report - the full report
 * @param {number} [params.maxChars] - `subAgents.maxOutputChars`
 * @param {Object|null} [params.artifact] - the stored report's descriptor
 * @returns {string}
 */
export function reportResult({
  run,
  chatId,
  childRunId,
  state,
  report,
  maxChars,
  artifact = null
}) {
  const envelope = createEnvelope({
    type: 'delegate.report',
    origin: 'child_report',
    chatId: chatId || null,
    causedBy: childRunId,
    payload: reportPayload({ childRunId, state, report, maxChars, artifact })
  });
  return frameData(envelope, run);
}
