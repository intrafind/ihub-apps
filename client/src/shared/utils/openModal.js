// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The attribute the shell's phone drawer carries. The drawer is a modal dialog
 * of its own (`aria-modal="true"`), but it holds the shell's regions, so the
 * shell's keys (F6, Escape of the panel overlay) keep working while it is open.
 */
export const SHELL_DRAWER_ATTRIBUTE = 'data-shell-drawer';

/**
 * The open modal dialog on the page (`aria-modal="true"`: a `Modal`, a
 * `ConfirmDialog`, the `DisclaimerPopup`), if any. The page behind a modal is
 * not `inert`, so keys handled on the document (F6, Escape) have to ask first
 * and leave the key to the dialog.
 *
 * A dialog that is hidden (itself or inside a `hidden` ancestor) does not
 * count, and neither does the shell's own phone drawer.
 *
 * @param {Document} [doc=document]
 * @returns {Element|null} The first open modal, or null.
 *
 * @example
 * if (findOpenModal()) return; // a dialog has the keyboard
 */
export function findOpenModal(doc = document) {
  if (!doc?.querySelectorAll) return null;
  const modals = Array.from(doc.querySelectorAll('[aria-modal="true"]'));
  return (
    modals.find(
      element => !element.hasAttribute(SHELL_DRAWER_ATTRIBUTE) && !element.closest('[hidden]')
    ) || null
  );
}
