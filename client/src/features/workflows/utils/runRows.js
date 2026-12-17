// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How My runs lists a person's workflow runs: grouped by the day they started,
 * each run named by its workflow and one of the values it was started with,
 * with that input's label.
 *
 * @module features/workflows/utils/runRows
 */
import { getLocalizedContent } from '../../../utils/localizeContent';
import { startFieldsOf } from './workflowStart';

/** A preview value that summarizes a list or an object (`[3 items]`, `{a, b}`): not a label. */
const SUMMARY = /^(\[\d+ items\]|\{.*\})$/;

/**
 * The value a run is told apart by, with its input's label: the first input of
 * its preview that holds text or a number. The label comes from the workflow's
 * Start step when the workflow is known, else the input's name.
 *
 * @param {Object} execution - An item of `GET /api/workflows/my-executions`
 * @param {Object|null} workflow - The workflow it ran, when the list has it
 * @param {string} language
 * @returns {{label: string, value: string}|null}
 */
export function runLabelOf(execution, workflow, language) {
  const preview = execution?.inputPreview;
  if (!preview || typeof preview !== 'object') return null;
  const fields = workflow ? startFieldsOf(workflow) : [];
  for (const [name, raw] of Object.entries(preview)) {
    if (name === '__more') continue;
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const value = String(raw).trim();
    if (!value || SUMMARY.test(value)) continue;
    const field = fields.find(entry => entry.name === name);
    const label = (field && getLocalizedContent(field.label, language)) || name;
    return { label, value };
  }
  return null;
}

/** The start of the local day of a time. */
function dayStart(time) {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Runs grouped by the local day they started, newest day first and newest run
 * first in a day. A run without a start time goes into a last group.
 *
 * @param {Object[]} executions
 * @param {Object} [options]
 * @param {number} [options.now]
 * @returns {Array<{key: string, day: number|null, relative: 'today'|'yesterday'|null,
 *   runs: Object[]}>}
 */
export function groupRunsByDay(executions, { now = Date.now() } = {}) {
  const today = dayStart(now);
  const yesterday = dayStart(today - 12 * 60 * 60_000);
  const groups = new Map();
  const timeOf = run => Date.parse(run?.startedAt || '');
  const sorted = [...executions].sort((a, b) => (timeOf(b) || 0) - (timeOf(a) || 0));
  for (const run of sorted) {
    const time = timeOf(run);
    const day = Number.isFinite(time) ? dayStart(time) : null;
    const key = day === null ? 'unknown' : String(day);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        day,
        relative: day === today ? 'today' : day === yesterday ? 'yesterday' : null,
        runs: []
      });
    }
    groups.get(key).runs.push(run);
  }
  return [...groups.values()];
}
