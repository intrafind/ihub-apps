// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { findOpenModal } from '../utils/openModal';

/**
 * F6 / Shift+F6 region cycling for the whole app shell (WAI-ARIA landmark
 * cycling, as in desktop apps and iFinder).
 *
 * Regions are marked with `data-f6-region`. The order is the rail, the area
 * panel, then the content: on a chat page the content splits into the message
 * list, the composer and the workspace pane; elsewhere it is the `main` region.
 * Regions that are hidden, `inert`, or inside a hidden or inert ancestor are
 * skipped, so a collapsed panel is never a stop.
 */
export const REGION_ORDER = ['rail', 'panel', 'main', 'chatlog', 'composer', 'pane'];

/** The regions that replace `main` when a chat page provides them. */
const CHAT_REGIONS = ['chatlog', 'composer', 'pane'];

/** WORKSPACE heading id; the pane is entered on its heading (see WorkspacePane). */
const PANE_HEADING_ID = 'workspace-pane-heading';

/** The modal-sheet rule of the chat's workspace pane (registered by ArtifactViewerHost). */
let modalSheetHandler = null;

/**
 * Registers the check the chat's workspace pane makes while it is a modal sheet:
 * the regions behind a modal are not reachable, so F6 lands on the sheet.
 *
 * @param {(() => boolean)|null} handler - Returns `true` when it took the key
 *   (the sheet is open and got the focus). `null` unregisters.
 * @returns {() => void} Unregisters this handler.
 */
export function setModalSheetHandler(handler) {
  modalSheetHandler = handler;
  return () => {
    if (modalSheetHandler === handler) modalSheetHandler = null;
  };
}

/**
 * Whether an element can take part in the cycle: not hidden, not inert, and
 * rendered (it has a box), or the only candidate in a document without layout
 * (jsdom).
 *
 * @param {Element} element
 * @returns {boolean}
 */
function isUsable(element) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  return true;
}

/**
 * The visible element of a region (a region may be rendered twice, one copy hidden).
 *
 * @param {string} name
 * @param {Document} [doc]
 * @returns {HTMLElement|null}
 */
export function visibleRegion(name, doc = document) {
  const candidates = Array.from(doc.querySelectorAll(`[data-f6-region="${name}"]`)).filter(
    isUsable
  );
  const withBox = candidates.find(
    element => element.offsetParent !== null || element.getClientRects().length > 0
  );
  if (withBox) return withBox;
  // Without layout information (jsdom: no copy has a box) the only copy is it.
  return candidates.length === 1 && candidates[0].getClientRects().length === 0
    ? candidates[0]
    : null;
}

/**
 * The regions F6 visits now, in order. `main` drops out when the page offers
 * the chat's own regions inside it.
 *
 * @param {Document} [doc]
 * @returns {Array<[string, HTMLElement]>}
 */
export function cycleRegions(doc = document) {
  const found = REGION_ORDER.map(name => [name, visibleRegion(name, doc)]).filter(
    ([, element]) => element
  );
  const hasChatRegions = found.some(([name]) => CHAT_REGIONS.includes(name));
  return hasChatRegions ? found.filter(([name]) => name !== 'main') : found;
}

/**
 * The index of the next region.
 *
 * @param {number} count - How many regions there are.
 * @param {number} current - The index of the region holding the focus, or -1.
 * @param {boolean} backwards - Shift+F6.
 * @returns {number}
 */
export function nextRegionIndex(count, current, backwards) {
  if (count <= 0) return -1;
  if (current === -1) return backwards ? count - 1 : 0;
  return (current + (backwards ? -1 : 1) + count) % count;
}

/**
 * Moves the focus into a region: the composer's text field, the pane's
 * heading, the current (or first) item of the rail and the panel, else the
 * region itself.
 *
 * @param {string} name
 * @param {HTMLElement} element
 * @returns {void}
 */
export function focusRegion(name, element) {
  if (name === 'composer') {
    (element.querySelector('textarea') || element).focus();
    return;
  }
  if (name === 'pane') {
    (element.ownerDocument.getElementById(PANE_HEADING_ID) || element).focus();
    return;
  }
  if (name === 'rail' || name === 'panel') {
    const target =
      element.querySelector('[aria-current="page"]') ||
      element.querySelector('a[href], button:not([disabled]), input:not([disabled])');
    (target || element).focus();
    return;
  }
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus();
}

/**
 * Handles one F6 key press. Exported for tests.
 *
 * While a modal dialog is open (a `Modal`, a `ConfirmDialog`, the disclaimer)
 * the key is left alone: the page behind the dialog is not `inert`, and F6
 * must not lead the focus out of a dialog that waits for an answer. The
 * shell's own phone drawer is not such a dialog; it holds the regions.
 *
 * @param {KeyboardEvent} event
 * @returns {boolean} Whether it moved the focus.
 */
export function handleRegionKey(event) {
  if (event.key !== 'F6' || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (modalSheetHandler?.()) {
    event.preventDefault();
    return true;
  }
  const doc = event.target?.ownerDocument || document;
  if (findOpenModal(doc)) return false;
  const regions = cycleRegions(doc);
  if (regions.length === 0) return false;
  event.preventDefault();
  const active = doc.activeElement;
  // The innermost region holding the focus (the composer lies inside `main`).
  let current = -1;
  regions.forEach(([, element], index) => {
    if (element.contains(active)) current = index;
  });
  const next = nextRegionIndex(regions.length, current, event.shiftKey);
  focusRegion(...regions[next]);
  return true;
}

/** How many mounted users want the handler; the document gets one listener. */
let mounted = 0;

/**
 * Mounts the F6 handler on the document while `enabled`. The shell mounts it
 * for every page, and the chat's workspace mounts it too (for hosts that render
 * a chat without the shell); a count keeps it to one listener.
 *
 * @param {boolean} [enabled=true]
 * @returns {void}
 */
export default function useRegionCycle(enabled = true) {
  useEffect(() => {
    if (!enabled) return undefined;
    if (mounted === 0) document.addEventListener('keydown', handleRegionKey);
    mounted += 1;
    return () => {
      mounted -= 1;
      if (mounted === 0) document.removeEventListener('keydown', handleRegionKey);
    };
  }, [enabled]);
}
