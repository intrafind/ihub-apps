// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a message's action row stays visible without hover or focus.
 *
 * With the iAssistant patterns (`features.intrafindLook`) the toolbar of the
 * newest answer is always visible, and on a touch screen (`(hover: none)`)
 * every row is, since there is no hover to reveal it. Without the patterns
 * the row shows on hover and focus only, as before.
 *
 * Hover, focus and a running read-aloud still reveal a row that is not
 * pinned; the caller adds those.
 *
 * @param {Object} state
 * @param {boolean} state.family - Whether the iAssistant patterns are on
 * @param {boolean} state.isUser - Whether the message is the user's
 * @param {boolean} state.isLatestAssistantMessage - Whether it is the newest answer
 * @param {boolean} state.coarsePointer - Whether the device has no hover
 * @returns {boolean} true when the row is always visible
 *
 * @example
 * isAnswerToolbarPinned({ family: true, isUser: false, isLatestAssistantMessage: true, coarsePointer: false }); // true
 */
export function isAnswerToolbarPinned({ family, isUser, isLatestAssistantMessage, coarsePointer }) {
  if (!family) return false;
  if (coarsePointer) return true;
  return !isUser && isLatestAssistantMessage;
}

export default isAnswerToolbarPinned;
