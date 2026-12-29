// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { PAGE_REASONS } from '../../../../../shared/pdfAccessibility/repair.js';

/** Why somebody has to look at a page, in words. */
export const reasonText = (t, reason) =>
  t(`accessibilityRepair.reasons.${PAGE_REASONS.includes(reason) ? reason : 'other'}`);

/** Kinds of text a screen reader names; the others it only reads. */
const NAMES = {
  LI: 'entry',
  TOCI: 'contents',
  Caption: 'caption',
  Figure: 'picture',
  Formula: 'formula',
  Link: 'link',
  Form: 'field',
  Note: 'note'
};

/** What a screen reader says before the words of an entry. */
export function kindOf(t, { role, rows }) {
  const level = /^H([1-6])$/.exec(role)?.[1];
  if (level) return t('accessibilityRepair.speech.heading', { level });
  if (role === 'Table') {
    const widthOf = row => row.reduce((sum, { colSpan = 1 }) => sum + colSpan, 0);
    return t('accessibilityRepair.speech.table', {
      rows: rows?.length || 0,
      columns: Math.max(0, ...(rows || []).map(widthOf))
    });
  }
  return t(`accessibilityRepair.speech.${NAMES[role] || 'paragraph'}`);
}

/** The words of an entry. A picture is told by its description, not by letters in it. */
export function wordsOf(t, { role, text, alt }) {
  if (role === 'Figure') return alt || t('accessibilityRepair.speech.noPictureText');
  return alt || text;
}
