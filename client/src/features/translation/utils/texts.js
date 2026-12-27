// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  isOpenFinding,
  OPEN_FINDINGS
} from '../../../../../shared/documentTranslation/translation.js';

/** Whether a person should still look at a text. */
export const isOpen = text =>
  !text.checked && text.findings.some(({ code }) => isOpenFinding(code));

/** How many texts need a look, by part of the file. */
export function openByPart(texts) {
  const counts = new Map();
  for (const text of texts) {
    if (!isOpen(text)) continue;
    for (const part of [text.part, ...(text.alsoIn || [])]) {
      counts.set(part, (counts.get(part) || 0) + 1);
    }
  }
  return counts;
}

/** The findings of a text, the most harmful first. */
export function sortedFindings({ findings }) {
  const rank = code => {
    const at = OPEN_FINDINGS.indexOf(code);
    return at === -1 ? OPEN_FINDINGS.length : at;
  };
  return findings.toSorted((a, b) => rank(a.code) - rank(b.code));
}

/** The next open text after the given one, starting over at the end. */
export function nextOpen(texts, currentId) {
  const at = texts.findIndex(({ id }) => id === currentId);
  return [...texts.slice(at + 1), ...texts.slice(0, at + 1)].find(isOpen) || null;
}

/** The open text before the given one, starting over at the start. */
export function previousOpen(texts, currentId) {
  return nextOpen(texts.toReversed(), currentId);
}

const RIGHT_TO_LEFT = new Set(['ar', 'fa', 'he', 'ur', 'yi', 'ps', 'ckb', 'dv']);

/** `lang` and `dir` of a text in a language, for screen readers and Arabic or Hebrew. */
export function languageProps(language) {
  if (!language) return {};
  const isRightToLeft = RIGHT_TO_LEFT.has(language.split('-')[0]);
  return { lang: language, dir: isRightToLeft ? 'rtl' : 'ltr' };
}
