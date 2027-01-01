// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Keeps the page from reloading itself while a reload would lose something:
 * text in the composer, a message that did not reach the server, an answer that
 * is being reconnected. Asked by whatever reloads without the person asking for
 * it (`OfflineOverlay` once the server is back).
 *
 * @module shared/utils/reloadGuard
 */

const holds = new Set();

/**
 * Hold automatic reloads until the returned function is called.
 *
 * @returns {() => void}
 */
export function holdReload() {
  const hold = Symbol('reload');
  holds.add(hold);
  return () => {
    holds.delete(hold);
  };
}

/** Whether something on the page would be lost by a reload. */
export const isReloadHeld = () => holds.size > 0;
