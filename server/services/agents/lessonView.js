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
 * @param {{now?: number, links?: boolean}} [options]
 * @returns {Object}
 */
export function lessonView(lesson, learning, { now = Date.now(), links = true } = {}) {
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
    ...(lesson.editedText ? { editedText: true } : {}),
    ...(lesson.appliedVersion ? { appliedVersion: lesson.appliedVersion } : {})
  };
}

/** Proposals first, then candidates, then decided lessons; newest first within each. */
export const LESSON_ORDER = { proposed: 0, candidate: 1, approved: 2, rejected: 3 };
