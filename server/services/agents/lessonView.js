// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How a lesson of the learning job is shown and decided over HTTP: by the
 * owner of a personal agent (`routes/agents.js`) and by a publisher of a
 * provided agent (`routes/admin/agentDefinitions.js`).
 *
 * @module services/agents/lessonView
 */
import { z } from 'zod';
import { stripHiddenCharacters } from '../../validators/userAppSchema.js';

/** The body of approving a lesson: the text as the owner edited it, if they did. */
export const lessonApprovalSchema = z
  .object({ text: z.string().max(2000).transform(stripHiddenCharacters).optional() })
  .strict();

/**
 * A lesson as its owner sees it: how often it was seen within the window, and
 * links only to the owner's own runs; the runs of others as a count. Without
 * `links` (a provided agent, whose runs belong to the people who use it or to
 * its own identity) every run is a count.
 *
 * @param {Object} lesson
 * @param {{windowDays: number, minRuns: number}} learning
 * @param {{now?: number, links?: boolean, governance?: Set<string>}} [options] -
 *   `governance`: the chats whose check reasons the reader may see as a member of
 *   Governance ({@link module:services/agents/lessonGovernance}), read and audited.
 * @returns {Object}
 */
export function lessonView(
  lesson,
  learning,
  { now = Date.now(), links = true, governance = null } = {}
) {
  const from = now - learning.windowDays * 24 * 60 * 60 * 1000;
  const recent = (lesson.evidence || []).filter(entry => Date.parse(entry.endedAt) >= from);
  return {
    id: lesson.id,
    kind: lesson.kind,
    text: lesson.text,
    why: lesson.why || '',
    critical: lesson.critical === true,
    status: lesson.status,
    seenInRuns: recent.length,
    runsNeeded: learning.minRuns,
    ownRuns: recent
      .filter(entry => links && entry.own)
      .slice(0, 10)
      .map(entry => ({ chatId: entry.chatId, endedAt: entry.endedAt })),
    othersRuns: recent.filter(entry => !links || !entry.own).length,
    firstSeenAt: lesson.firstSeenAt || null,
    lastSeenAt: lesson.lastSeenAt || null,
    proposedAt: lesson.proposedAt || null,
    decidedAt: lesson.decidedAt || null,
    check: checkView(lesson, { links, governance }),
    ...(lesson.editedText ? { editedText: true } : {}),
    ...(lesson.appliedVersion ? { appliedVersion: lesson.appliedVersion } : {})
  };
}

/**
 * The check of a lesson (`lessonCheck.js`) as its owner sees it; null when
 * it was not checked. `current` is false when the text changed since. Runs
 * are linked only where the owner may open them.
 *
 * @param {Object} lesson
 * @param {{links?: boolean, governance?: Set<string>}} [options] - `governance`: the
 *   chats whose reason a member of Governance reads through an open access.
 * @returns {Object|null}
 */
export function checkView(lesson, { links = true, governance = null } = {}) {
  const check = lesson?.check;
  if (!check || typeof check !== 'object') return null;
  return {
    status: check.status,
    checkedAt: check.checkedAt || null,
    current:
      check.text === lesson.text &&
      (check.proposedAt === undefined || check.proposedAt === (lesson.proposedAt || null)),
    ...(check.status === 'done'
      ? {
          verdict: check.verdict,
          better: check.better || 0,
          same: check.same || 0,
          worse: check.worse || 0,
          tasksMissed: check.tasksMissed || 0,
          // The reasons are the grader's words about a run's request and answers: only
          // for whoever may open the run (`links`). Publishers get the verdicts. A check
          // task is the owner's own request, read by whoever edits the agent: its reason
          // and text are shown to them all.
          cases: (check.cases || []).map(entry =>
            entry.task
              ? {
                  verdict: entry.verdict,
                  task: entry.task,
                  taskText: entry.taskText || '',
                  reason: entry.reason || ''
                }
              : !links && entry.chatId && entry.reason && governance?.has(entry.chatId)
                ? { verdict: entry.verdict, reason: entry.reason, viaGovernance: true }
                : {
                    verdict: entry.verdict,
                    ...(links ? { reason: entry.reason || '' } : {}),
                    ...(links && entry.chatId ? { chatId: entry.chatId } : {})
                  }
          )
        }
      : {})
  };
}

/** Proposals first, then candidates, then decided lessons; newest first within each. */
export const LESSON_ORDER = { proposed: 0, candidate: 1, approved: 2, rejected: 3 };
