// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a message's action row stays visible without hover or focus.
 *
 * The toolbar of the newest answer is always visible (the iAssistant
 * patterns), and on a touch screen (`(hover: none)`) every row is, since there
 * is no hover to reveal it. Other rows show on hover and focus.
 *
 * Hover, focus and a running read-aloud still reveal a row that is not
 * pinned; the caller adds those.
 *
 * @param {Object} state
 * @param {boolean} state.isUser - Whether the message is the user's
 * @param {boolean} state.isLatestAssistantMessage - Whether it is the newest answer
 * @param {boolean} state.coarsePointer - Whether the device has no hover
 * @returns {boolean} true when the row is always visible
 *
 * @example
 * isAnswerToolbarPinned({ isUser: false, isLatestAssistantMessage: true, coarsePointer: false }); // true
 */
export function isAnswerToolbarPinned({ isUser, isLatestAssistantMessage, coarsePointer }) {
  if (coarsePointer) return true;
  return !isUser && isLatestAssistantMessage;
}

export default isAnswerToolbarPinned;
