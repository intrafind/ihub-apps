// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a translation holds and what somebody should look at in it, counted
 * from its stored files.
 *
 * @module services/translation/translationReview
 */
import { isOpenFinding } from '../../../shared/documentTranslation/translation.js';

/** Findings of the texts and of the written file, by segment id. */
export function findingsBySegment(texts, fit) {
  const bySegment = new Map();
  for (const { id, code, percent, cell, count } of [...texts.findings, ...(fit?.findings || [])]) {
    const list = bySegment.get(id) || [];
    list.push({ code, ...(percent ? { percent } : {}), ...(cell ? { cell, count } : {}) });
    bySegment.set(id, list);
  }
  return bySegment;
}

/**
 * How many texts still need a look, and how often each finding occurs. A text
 * the person marked as checked needs none.
 *
 * @param {{ findings: Object[], checked: number[] }} texts
 * @param {{ findings: Object[] }|null} fit
 * @returns {{ open: number, findings: Object<string, number> }}
 */
export function reviewCounts(texts, fit) {
  const checked = new Set(texts.checked);
  const findings = {};
  let open = 0;
  for (const [id, list] of findingsBySegment(texts, fit)) {
    for (const { code } of list) findings[code] = (findings[code] || 0) + 1;
    if (!checked.has(id) && list.some(({ code }) => isOpenFinding(code))) open += 1;
  }
  return { open, findings };
}
