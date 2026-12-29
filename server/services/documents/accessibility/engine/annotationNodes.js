// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Links, form fields and comments: each needs a place in the structure and
 * words that say what it is.
 *
 * @module services/documents/accessibility/engine/annotationNodes
 */
import { PDFDict, PDFHexString } from 'pdf-lib';
import { dictAt, listAt, name } from './pdfObjects.js';

const ROLES = { Link: 'Link', Widget: 'Form' };
/** Not read out: they belong to another comment or to the printing. */
const SILENT = new Set(['Popup', 'PrinterMark', 'TrapNet']);

const textOf = node =>
  [node.text || '', ...(node.children || []).map(textOf)].filter(Boolean).join(' ').trim();

/** Every annotation the plan has no place for goes to the end of its page. */
export function placeAnnotations(plan, pages) {
  const placed = new Map();
  const lastOnPage = new Map();
  let id = 0;
  plan.children.forEach((top, at) => {
    const visit = node => {
      id = Math.max(id, node.id || 0);
      for (const item of node.content || []) {
        lastOnPage.set(item.page, at);
        if (item.annotation !== undefined) placed.set(`${item.page}/${item.annotation}`, node);
      }
      node.children?.forEach(visit);
    };
    visit(top);
  });
  const added = new Map();
  let before = -1;
  pages.forEach(({ index, annotations }) => {
    before = Math.max(before, lastOnPage.get(index) ?? before);
    for (const annotation of annotations) {
      if (annotation.isHidden || SILENT.has(annotation.subtype)) continue;
      if (placed.has(`${index}/${annotation.index}`)) continue;
      const node = {
        id: (id += 1),
        role: ROLES[annotation.subtype] || 'Annot',
        content: [{ page: index, annotation: annotation.index }],
        box: annotation.box
      };
      placed.set(`${index}/${annotation.index}`, node);
      if (!added.has(before)) added.set(before, []);
      // A link stands in a paragraph of its own; a screen reader expects text around it.
      added
        .get(before)
        .push(node.role === 'Link' ? { id: (id += 1), role: 'P', children: [node] } : node);
    }
  });
  plan.children = [
    ...(added.get(-1) || []),
    ...plan.children.flatMap((node, at) => [node, ...(added.get(at) || [])])
  ];
  return placed;
}

/** `txt_Name_Vorname2` as words. */
const wordsOf = fieldName =>
  fieldName
    .replace(/([a-zäöüß])([A-ZÄÖÜ])/g, '$1 $2')
    .replace(/[_\-.[\]]+/g, ' ')
    .trim();

const targetOf = uri => uri.replace(/^(https?:\/\/(www\.)?|mailto:|tel:)/i, '').replace(/\/$/, '');

/**
 * Write the words of each annotation into the file.
 *
 * @returns {Array<{ page: number, code: string }>} Places where the words are only a guess.
 */
export function describeAnnotations(doc, pages, placed) {
  const unsure = [];
  const sources = doc.getPages();
  for (const { index, annotations } of pages) {
    const list = listAt(sources[index].node, 'Annots');
    for (const entry of annotations) {
      const annotation = doc.context.lookup(list.get(entry.index));
      if (!(annotation instanceof PDFDict)) continue;
      const node = placed.get(`${index}/${entry.index}`);
      if (entry.subtype === 'Widget') {
        if (entry.tooltip.trim()) continue;
        const label = node?.label?.trim();
        if (!label) unsure.push({ page: index, code: 'form-label' });
        const text = PDFHexString.fromText(label || wordsOf(entry.fieldName) || 'Formularfeld');
        // The name of a group of buttons is at their parent.
        const isPart = !annotation.has(name('T')) && dictAt(annotation, 'Parent');
        (isPart || annotation).set(name('TU'), text);
        if (isPart) annotation.set(name('TU'), text);
        continue;
      }
      if (entry.contents.trim() || SILENT.has(entry.subtype)) continue;
      const own = node ? textOf(node) : '';
      const words =
        entry.subtype === 'Link'
          ? own || targetOf(entry.uri || '') || 'Link'
          : own || entry.subtype;
      annotation.set(name('Contents'), PDFHexString.fromText(words.slice(0, 500)));
      if (words === 'Link') unsure.push({ page: index, code: 'link-text' });
    }
  }
  return unsure;
}
