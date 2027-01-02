// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Why somebody has to look at a page, in words. */
export const reasonText = (t, reason) =>
  t(`accessibilityRepair.reasons.${reason}`, {
    defaultValue: t('accessibilityRepair.reasons.other')
  });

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

/** How many columns a table has: a cell over two of them counts twice. */
export const columnsOf = rows =>
  Math.max(0, ...rows.map(row => row.reduce((sum, { colSpan = 1 }) => sum + colSpan, 0)));

/** What a screen reader says before the words of an entry. */
export function kindOf(t, { role, rows }) {
  const level = /^H([1-6])$/.exec(role)?.[1];
  if (level) return t('accessibilityRepair.speech.heading', { level });
  if (role === 'Table') {
    return t('accessibilityRepair.speech.table', {
      rows: rows?.length || 0,
      columns: columnsOf(rows || [])
    });
  }
  return t(`accessibilityRepair.speech.${NAMES[role] || 'paragraph'}`);
}

/** The words of an entry. A picture is told by its description, not by letters in it. */
export function wordsOf(t, { role, text, alt }) {
  if (role === 'Figure') return alt || t('accessibilityRepair.speech.noPictureText');
  return alt || text;
}
