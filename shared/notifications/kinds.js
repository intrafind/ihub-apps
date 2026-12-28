// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a notification can be about: a closed set, so a new kind is a reviewed
 * change and a metric label never takes a value from outside it. The server
 * decides the kind of each notification; the client picks its icon and its
 * group from it and never infers one from anything else.
 *
 * Concept: `concepts/notification-center/README.md`.
 *
 * @module shared/notifications/kinds
 */

/** Every kind of notification. */
export const NOTIFICATION_KINDS = Object.freeze([
  'run.finished',
  'run.failed',
  'workflow.finished',
  'workflow.failed',
  'subagent.reported',
  'followup.woke',
  'notice',
  'chat.answered',
  'share.received',
  'project.added',
  'project.documents_changed',
  'project.default_app_changed',
  'review.requested',
  'review.approved',
  'review.rejected',
  'agent.problem',
  'agent.handed_over',
  'agent.no_owner',
  'export.started',
  'export.finished',
  'export.failed'
]);

const KIND_SET = new Set(NOTIFICATION_KINDS);

/** Kinds that report a failure: a source muted to "failures only" still sends them. */
export const FAILURE_KINDS = Object.freeze(['run.failed', 'workflow.failed', 'export.failed']);

const FAILURE_SET = new Set(FAILURE_KINDS);

/** How a person can mute one source (a task, a project, a chat). */
export const MUTE_MODES = Object.freeze(['all', 'failures', 'never']);

/**
 * Whether `kind` is a notification kind.
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isNotificationKind(kind) {
  return typeof kind === 'string' && KIND_SET.has(kind);
}

/**
 * Whether `kind` reports a failure.
 *
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isFailureKind(kind) {
  return typeof kind === 'string' && FAILURE_SET.has(kind);
}
