// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import useFeatureFlags from './useFeatureFlags';

/** The attribute on `<html>` that CSS-only pattern rules key on. */
export const PATTERNS_ATTRIBUTE = 'data-patterns';

/** Its value while the iAssistant patterns are on. */
export const FAMILY_PATTERNS = 'family';

/**
 * Whether the chat shows the iAssistant patterns (epic #4212, phase 3): the
 * answer header, the always-visible answer toolbar, thumbs feedback, the one
 * command menu and the calm chat header.
 *
 * Behind the internal switch `features.intrafindLook`. The look picker
 * (`theme.look`) only changes token values, so the patterns show in both
 * looks while the switch is on. With the switch off every surface keeps
 * today's UI.
 *
 * @returns {boolean} true while `features.intrafindLook` is on
 *
 * @example
 * const family = useFamilyPatterns();
 * return family ? <ChatPageHeader {...props} /> : <ChatHeader {...props} />;
 */
export function useFamilyPatterns() {
  return useFeatureFlags().isEnabled('intrafindLook', false);
}

/**
 * Write `<html data-patterns="family">` while the patterns are on, and remove
 * it while they are off, so rules in plain CSS (the question bubble, the
 * citation chips) need no prop.
 *
 * @param {boolean} on - Whether the patterns are on
 * @param {Document} [doc=document] - The document to mark (tests pass their own)
 */
export function applyFamilyPatterns(on, doc = typeof document !== 'undefined' ? document : null) {
  const root = doc?.documentElement;
  if (!root) return;
  if (on) root.setAttribute(PATTERNS_ATTRIBUTE, FAMILY_PATTERNS);
  else root.removeAttribute(PATTERNS_ATTRIBUTE);
}

export default useFamilyPatterns;
