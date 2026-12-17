// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The settings of follow-ups (#3197): `platform.followUps`, with defaults
 * filled and every number clamped, and whether follow-ups are offered at all.
 *
 * A follow-up is unattended work like a scheduled task: it needs the feature
 * `followUps`, scheduled tasks to be available (the same storage, the same
 * unattended pool), and a user whose groups grant the permission
 * `scheduledTasks` ('Unattended work').
 *
 * @module services/followups/followUpSettings
 */
import { isFeatureEnabled } from '../../featureRegistry.js';
import { canUseScheduledTasks, isScheduledTasksConfigured } from '../scheduler/tasks/taskPolicy.js';

/** The feature that switches follow-ups on. */
export const FOLLOW_UPS_FEATURE = 'followUps';

/** Defaults of `platform.followUps`. */
export const DEFAULT_FOLLOW_UP_SETTINGS = Object.freeze({
  maxPendingPerUser: 20,
  maxDelayDays: 30,
  minDelayMinutes: 5,
  maxChainLength: 3,
  maxLatenessMinutes: 60,
  maxPromptLength: 2000
});

/** Bounds each setting is clamped into. */
const BOUNDS = Object.freeze({
  maxPendingPerUser: [1, 1000],
  maxDelayDays: [1, 366],
  minDelayMinutes: [0, 24 * 60],
  maxChainLength: [1, 10],
  maxLatenessMinutes: [0, 24 * 60],
  maxPromptLength: [100, 8000]
});

function clamp(value, [min, max], fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/**
 * `platform.followUps` with defaults filled and every number clamped.
 *
 * @param {Object} [platformConfig]
 * @returns {typeof DEFAULT_FOLLOW_UP_SETTINGS}
 */
export function followUpSettings(platformConfig) {
  const raw = platformConfig?.followUps || {};
  const out = {};
  for (const [key, bounds] of Object.entries(BOUNDS)) {
    out[key] = clamp(raw[key], bounds, DEFAULT_FOLLOW_UP_SETTINGS[key]);
  }
  return out;
}

/**
 * Whether the installation offers follow-ups: the feature is on and scheduled
 * tasks are available.
 *
 * @param {Object} [features]
 * @param {Object} [platformConfig]
 * @param {() => boolean} [storageReady] - injectable for tests
 * @returns {boolean}
 */
export function areFollowUpsConfigured(features, platformConfig, storageReady) {
  if (!isFeatureEnabled(FOLLOW_UPS_FEATURE, features || {})) return false;
  return isScheduledTasksConfigured(features, platformConfig, storageReady);
}

/**
 * Whether a principal may schedule follow-ups: a real, interactive user whose
 * groups grant unattended work. Anonymous users and guests, OAuth clients,
 * agents and delegated tokens never may.
 *
 * @param {Object|null} user - expanded principal
 * @returns {boolean}
 */
export function canUseFollowUps(user) {
  return canUseScheduledTasks(user);
}
