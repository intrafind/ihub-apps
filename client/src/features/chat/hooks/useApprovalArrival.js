// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { isShown, mayTakeFocus } from '../../../shared/utils/focusPolicy';
import { useAnnounceLabel, withAnnounceLabel } from '../announceLabel';

/**
 * How a card that asks for a decision arrives: it takes the focus once, or,
 * when the person is typing or the surface cannot answer, says it is there
 * through the page's live region (`mayTakeFocus`). A re-render never steals the
 * focus back, and a copy the page does not show stays quiet.
 *
 * @param {Object} options
 * @param {string|null} options.interactionId
 * @param {boolean} options.pending - The card waits for a decision.
 * @param {boolean} options.canAnswer - It waits, and this surface can answer it.
 * @param {string} options.text - What is said when it does not take the focus.
 * @returns {Object} The ref for the card's region
 */
export function useApprovalArrival({ interactionId, pending, canAnswer, text }) {
  const regionRef = useRef(null);
  const arrivedForRef = useRef(null);
  const announce = useAnnounce();
  const announceLabel = useAnnounceLabel();
  useEffect(() => {
    if (!pending || !regionRef.current || arrivedForRef.current === interactionId) return;
    if (!isShown(regionRef.current)) return;
    arrivedForRef.current = interactionId;
    if (canAnswer && mayTakeFocus()) regionRef.current.focus({ preventScroll: false });
    else announce(withAnnounceLabel(announceLabel, text));
  }, [pending, canAnswer, interactionId, announce, announceLabel, text]);
  return regionRef;
}
