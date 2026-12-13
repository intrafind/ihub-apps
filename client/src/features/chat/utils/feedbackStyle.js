// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How an answer is rated, and what each thumb stores.
 *
 * The stored rating stays on the 0.5–5 scale for both styles, so the admin
 * feedback reports keep working: thumbs up is 5, thumbs down is 1. The
 * `scale` sent with it only changes the rating an iAssistant answer reaches
 * iFinder with (thumbs: ±100, server/utils/ifinderFeedbackRating.js).
 *
 * @module features/chat/utils/feedbackStyle
 */

/** The rating thumbs up stores. */
export const THUMBS_UP_RATING = 5;

/** The rating thumbs down stores. */
export const THUMBS_DOWN_RATING = 1;

/** The rating styles an app can choose (`features.feedbackStyle`). */
export const FEEDBACK_STYLES = Object.freeze(['thumbs', 'stars']);

/**
 * The rating style of an app's answers.
 *
 * The app's `features.feedbackStyle` decides; absent or unknown means thumbs
 * (the default since iHub 5.8).
 *
 * @param {Object|null|undefined} app - The app configuration
 * @returns {'thumbs'|'stars'} The style to render
 *
 * @example
 * resolveFeedbackStyle({ features: { feedbackStyle: 'stars' } }); // 'stars'
 * resolveFeedbackStyle({});  // 'thumbs'
 */
export function resolveFeedbackStyle(app) {
  return app?.features?.feedbackStyle === 'stars' ? 'stars' : 'thumbs';
}

/**
 * Which thumb a stored rating stands for, so a thumb shows pressed again.
 *
 * @param {number} rating - The rating last sent (0 when none)
 * @returns {'up'|'down'|null} The thumb, or null for no rating
 */
export function thumbOfRating(rating) {
  if (!rating) return null;
  return rating >= 2.5 ? 'up' : 'down';
}

/**
 * The thumbs recorded in this tab, per message: the server keeps no rating on
 * the message, so a thumb shows pressed again when the answer is drawn anew
 * (a scroll back, a switch between chats). Lost on reload.
 */
const recordedThumbs = new Map();

/**
 * The thumb recorded for a message in this tab.
 *
 * @param {string|null|undefined} messageId
 * @returns {'up'|'down'|null}
 */
export function recalledThumb(messageId) {
  return (messageId && recordedThumbs.get(messageId)) || null;
}

/**
 * Remember the thumb recorded for a message (see {@link recalledThumb}).
 *
 * @param {string|null|undefined} messageId
 * @param {'up'|'down'} thumb
 */
export function rememberThumb(messageId, thumb) {
  if (messageId && thumb) recordedThumbs.set(messageId, thumb);
}

/** Forget every recorded thumb (tests, and a sign-out that keeps the tab). */
export function forgetRecordedThumbs() {
  recordedThumbs.clear();
}
