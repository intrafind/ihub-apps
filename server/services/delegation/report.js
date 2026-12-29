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
 * model reads a summary of at most `subAgents.maxOutputChars` characters that
 * starts with the findings ({@link summaryOf}), framed as data of
 * origin `child_report` (`assemble/dataFrame.js`): a report is never a
 * message of the person, and a steer marker or "ignore previous instructions"
 * in it stays data.
 *
 * @module services/delegation/report
 */

import { createEnvelope } from '../run/events/envelope.js';
import { frameData } from '../run/assemble/dataFrame.js';
import {
  REPORT_SECTIONS,
  TASK_LABEL_PATTERN,
  headingPatternOf,
  reportWordsOf
} from './reportHeadings.js';

export { REPORT_SECTIONS };

/** A section's heading line, in any language of a report. */
const headingOf = section => new RegExp(`^##\\s+(${headingPatternOf(section)})\\s*$`, 'mi');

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
  const match = new RegExp(
    `^##\\s+${headingPatternOf('Open questions')}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`,
    'im'
  ).exec(text);
  const body = match ? match[1].trim() : '';
  if (!body || /^(?:none|keine)\b/i.test(body)) return 0;
  const items = body.split('\n').filter(line => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line));
  return items.length || 1;
}

/** Whether the text holds every section as a level-2 heading. */
export function hasAllSections(text) {
  if (typeof text !== 'string') return false;
  return REPORT_SECTIONS.every(section => headingOf(section).test(text));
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
    // `time`: the loop forced the last answer before the time limit cut the run off.
    if (['rounds', 'tokens', 'time'].includes(outcome.budgetReason)) return outcome.budgetReason;
    return 'completed';
  }
  if (outcome.error?.providerCode === 'WALL_CLOCK') return 'time';
  return 'failed';
}

/**
 * Why a sub-agent ended without finishing, for its row in the chat
 * (`CHILD_END_REASONS`, shared/runEvents.js), or null for one that finished.
 * A stop names who stopped it: the person or an admin, for this sub-agent
 * alone (`stopCode` of its own Stop), or the stop of the answer it belongs to.
 *
 * @param {Object} outcome - the child host's result
 * @param {string} [userStopCode] - the stop code of a Stop of this sub-agent alone
 * @param {string} [adminStopCode] - the stop code of an admin's stop of this sub-agent
 * @param {string} [restartStopCode] - the stop code of the server's shutdown
 * @returns {string|null}
 */
export function endReasonOf(outcome, userStopCode, adminStopCode, restartStopCode) {
  const state = endStateOf(outcome);
  if (state === 'completed') return null;
  if (state === 'stopped') {
    if (restartStopCode && outcome?.stopCode === restartStopCode) return 'restart';
    if (adminStopCode && outcome?.stopCode === adminStopCode) return 'stopped_by_admin';
    return userStopCode && outcome?.stopCode === userStopCode
      ? 'stopped_by_user'
      : 'stopped_with_answer';
  }
  return state === 'failed' ? 'error' : state;
}

/** The evidence the server can name: the tools the child called. */
function evidenceOf(toolCalls, words) {
  const lines = (Array.isArray(toolCalls) ? toolCalls : [])
    .map(call => call?.toolName)
    .filter(Boolean)
    .map(name => `- ${words.called} \`${String(name).slice(0, 100)}\``);
  return lines.length > 0 ? lines.join('\n') : words.noTool;
}

/**
 * The report of a child, in Markdown, with every section.
 *
 * @param {Object} params
 * @param {string} params.task - the brief's task
 * @param {Object} params.outcome - the child host's result
 * @param {string} [params.language] - the language of the chat; what the server
 *   writes into the report is in it (`reportHeadings.js`)
 * @param {boolean} [params.restart] - a restart of the server ended the child
 * @returns {{state: string, text: string}}
 */
export function buildReport({ task, outcome, language, restart = false }) {
  const words = reportWordsOf(language);
  const state = endStateOf(outcome);
  const answer =
    typeof outcome?.finalMessage?.content === 'string' ? outcome.finalMessage.content.trim() : '';
  // A restart of the server ended it: say that, not only that it was stopped.
  const notDone = restart && state !== 'completed' ? words.restart : words.notDone[state];
  const title = `# ${words.title}\n\n**${words.task}:** ${String(task).trim()}`;
  if (state === 'completed' && hasAllSections(answer)) {
    return { state, text: `${title}\n\n${answer}\n` };
  }
  if (hasAllSections(answer)) {
    // The sub-agent wrote a report and then hit a limit: say so under "Not done".
    return {
      state,
      text: `${title}\n\n${answer.replace(headingOf('Not done'), heading => `${heading.trimEnd()}\n\n${notDone}\n`)}\n`
    };
  }
  const sections = {
    Findings: answer || words.noAnswer,
    Evidence: evidenceOf(outcome?.toolCalls, words),
    'Open questions': words.noneStated,
    'Not done': notDone || words.nothing
  };
  const body = REPORT_SECTIONS.map(
    section => `## ${words.sections[section]}\n\n${sections[section]}`
  ).join('\n\n');
  return { state, text: `${title}\n\n${body}\n` };
}

/** Characters of the task line in the summary the parent reads. */
export const SUMMARY_TASK_CHARS = 200;

/** The share of the summary each of "Open questions" and "Not done" may take when it is cut. */
const SUMMARY_TAIL_SHARE = 0.15;

/** What stands in for a section the summary has no room for. */
const SECTION_LEFT_OUT = '(Left out here. It is in the full report.)';

/** Text cut to `limit` characters, at a line break where there is one close by. */
function cutText(text, limit) {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const lineBreak = head.lastIndexOf('\n');
  return (lineBreak > limit * 0.8 ? head.slice(0, lineBreak) : head).trimEnd();
}

/**
 * A report as its parts: the text before the first section, the body of each
 * section and the heading it was written with. Null when it does not hold the four sections in order.
 */
function partsOf(text) {
  if (!hasAllSections(text)) return null;
  const headings = REPORT_SECTIONS.map(section => {
    const match = headingOf(section).exec(text);
    return { section, label: match[1], at: match.index, end: match.index + match[0].length };
  });
  if (headings.some((heading, i) => i > 0 && heading.at < headings[i - 1].at)) return null;
  const bodies = {};
  const labels = {};
  headings.forEach((heading, i) => {
    const until = i + 1 < headings.length ? headings[i + 1].at : text.length;
    bodies[heading.section] = text.slice(heading.end, until).trim();
    labels[heading.section] = heading.label;
  });
  return { before: text.slice(0, headings[0].at).trim(), bodies, labels };
}

/** The text before the sections with the task shortened to one line. */
function shortTaskOf(before) {
  const match = new RegExp(`\\*\\*(${TASK_LABEL_PATTERN}):\\*\\*\\s*([\\s\\S]*)$`).exec(before);
  if (!match) return cutText(before, SUMMARY_TASK_CHARS);
  const task = match[2].replace(/\s+/g, ' ').trim();
  const short =
    task.length > SUMMARY_TASK_CHARS ? `${task.slice(0, SUMMARY_TASK_CHARS).trimEnd()}…` : task;
  return `${before.slice(0, match.index)}**${match[1]}:** ${short}`.trim();
}

/**
 * The summary of a report, at most `maxChars` characters (#4659).
 *
 * The parent's model wrote the task itself, so the summary carries it as one
 * shortened line and spends its room on what the sub-agent found. When the
 * report is longer than the limit, the sections are cut by what the parent
 * needs most: "Not done" and "Open questions" keep a bounded share, because a
 * failure or an open point must reach the answer; "Findings" gets the rest;
 * "Evidence" gets what is left and is the first to go. A text without the
 * four sections is cut from its head.
 *
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {{summary: string, cut: boolean}} `cut`: the summary lacks part of
 *   what the sub-agent wrote (the shortened task line alone does not count)
 */
export function summaryOf(text, maxChars = DEFAULT_SUMMARY_CHARS) {
  const limit =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_SUMMARY_CHARS;
  const value = String(text ?? '');
  const parts = partsOf(value);
  if (!parts) {
    if (value.length <= limit) return { summary: value, cut: false };
    return { summary: cutText(value, limit), cut: true };
  }
  const before = shortTaskOf(parts.before);
  const render = bodies =>
    [before, ...REPORT_SECTIONS.map(section => `## ${parts.labels[section]}\n\n${bodies[section]}`)]
      .filter(Boolean)
      .join('\n\n');
  const complete = render(parts.bodies);
  if (complete.length <= limit) return { summary: complete, cut: false };

  const frame = render(Object.fromEntries(REPORT_SECTIONS.map(section => [section, '']))).length;
  let room = limit - frame;
  // No room for the frame of four headings: the findings alone.
  if (room <= 0) {
    return {
      summary: cutText(`## ${parts.labels.Findings}\n\n${parts.bodies.Findings}`, limit),
      cut: true
    };
  }
  const bodies = {};
  const take = (section, most) => {
    const body = parts.bodies[section];
    const kept = cutText(body, Math.min(most, room));
    // A few characters of a section say less than that it was left out.
    const whole = kept.length === body.length || kept.length >= SECTION_LEFT_OUT.length;
    bodies[section] = whole ? kept : room >= SECTION_LEFT_OUT.length ? SECTION_LEFT_OUT : '';
    room -= bodies[section].length;
  };
  const tailShare = Math.floor((limit - frame) * SUMMARY_TAIL_SHARE);
  take('Not done', tailShare);
  take('Open questions', tailShare);
  // The findings leave room to say that the evidence was left out.
  take('Findings', room - (parts.bodies.Evidence ? SECTION_LEFT_OUT.length : 0));
  take('Evidence', room);
  return { summary: cutText(render(bodies), limit), cut: true };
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
