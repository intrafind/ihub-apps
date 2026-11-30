// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, useContext } from 'react';

/**
 * The label of a chat list shown beside others (compare mode: "Model A"), so a
 * card in the list that speaks through the page's live region says which list
 * it belongs to, as the run announcer does. Empty outside such a list.
 */
export const AnnounceLabelContext = createContext('');

/** The label of the list this component is in; '' when there is none. */
export function useAnnounceLabel() {
  return useContext(AnnounceLabelContext);
}

/**
 * A text with the list's label before it ("Model A: Approval needed: search").
 *
 * @param {string} label
 * @param {string} text
 * @returns {string}
 */
export function withAnnounceLabel(label, text) {
  return label ? `${label}: ${text}` : text;
}
