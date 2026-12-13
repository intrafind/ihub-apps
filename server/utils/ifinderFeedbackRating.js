// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The rating iFinder stores for an iAssistant answer, from the rating iHub
 * stores (0.5–5).
 *
 * - Star ratings (`scale` absent or `'stars'`) map linearly: 0.5–2.5 to
 *   −100…0 and 2.5–5 to 0…+100 (1 star → −75).
 * - Thumbs (`scale: 'thumbs'`) are a yes or no: thumbs up (stored as 5) is
 *   +100 and thumbs down (stored as 1) is −100. A thumbs rating is never
 *   neutral, so anything below 2.5 counts as down.
 *
 * @param {number} rating - The stored rating, 0.5–5 in 0.5 steps
 * @param {'thumbs'|'stars'|null|undefined} [scale] - How the user rated
 * @returns {number} An integer from −100 to +100
 *
 * @example
 * toIfinderRating(1);           // -75
 * toIfinderRating(1, 'thumbs'); // -100
 * toIfinderRating(5, 'thumbs'); // 100
 */
export function toIfinderRating(rating, scale) {
  if (scale === 'thumbs') return rating >= 2.5 ? 100 : -100;
  if (rating < 2.5) return Math.round(((rating - 2.5) / 2) * 100);
  if (rating === 2.5) return 0;
  return Math.round(((rating - 2.5) / 2.5) * 100);
}

export default toIfinderRating;
