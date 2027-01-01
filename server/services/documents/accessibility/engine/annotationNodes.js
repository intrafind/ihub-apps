// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Links, form fields and comments: each needs a place in the structure and
 * words that say what it is.
 *
 * @module services/documents/accessibility/engine/annotationNodes
 */
import { PDFDict, PDFHexString } from 'pdf-lib';
import { placeInCells } from './fieldsInCells.js';
import { nameOfLink } from './linkNames.js';
import { dictAt, listAt, name } from './pdfObjects.js';

const ROLES = { Link: 'Link', Widget: 'Form' };
/** Not read out: they belong to another comment or to the printing. */
const SILENT = new Set(['Popup', 'PrinterMark', 'TrapNet']);

const textOf = node =>
  [node.text || '', ...(node.children || []).map(textOf)].filter(Boolean).join(' ').trim();

/** Every annotation the plan has no place for goes into its cell, or to the end of its page. */
export function placeAnnotations(plan, pages) {
  placeInCells(plan, pages);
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

/** What a program writes when nobody gave the field a name. */
const NO_NAME =
  /^(?:undefined|null|unbenannt|untitled|(?:text|check|chk|radio|options?|kontroll|auswahl|formular)?[ _-]?(?:feld|field|box|button|k(?:ä|ae)stchen)|text)?[\s_\-.]*\d*(?:\[\d+\])*$/i;

/** An answer without its question, in the languages that forms come in. */
export const isBareAnswer = text =>
  /^(?:ja|nein|yes|no|oui|non|sí|si|sì|nee|tak|nie|evet|hayır|да|нет)[.:]?$/iu.test(text.trim());

/** Whether the author gave a field a name to be read out. */
export const hasOwnName = ({ tooltip = '' }) =>
  !NO_NAME.test(tooltip.trim()) && !isBareAnswer(tooltip);

const partsOf = text =>
  text
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu)
    ?.map(word => word.slice(0, 5)) || [];
/** Whether two names have a word in common: `Postal code`, `postal_code2`. */
const isAlike = (a, b) => {
  const words = partsOf(b);
  return partsOf(a).some(word =>
    words.some(other => word.startsWith(other) || other.startsWith(word))
  );
};
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Whether one name is the other, or how it begins. */
const isSameName = (a, b) => {
  const [short, long] = [lettersOf(a), lettersOf(b)].sort((x, y) => x.length - y.length);
  return short.length > 2 && long.startsWith(short);
};

/**
 * Names from the author that belong to another field: a form in which the
 * names have slipped by one, so that the field after `Town` is called `Town`.
 *
 * @param {Object[]} annotations - Of one page.
 * @param {(entry: Object) => string} labelOf - What is written beside a field.
 * @returns {Map<Object, boolean>} The fields, and whether what is written beside them is sure to be
 *   their name.
 */
function findSlipped(annotations, labelOf) {
  const fields = annotations.filter(
    entry => entry.subtype === 'Widget' && entry.fieldType !== 'Btn' && labelOf(entry)
  );
  const slipped = fields.filter(entry => {
    const { tooltip } = entry;
    if (!hasOwnName(entry) || isAlike(tooltip, labelOf(entry))) return false;
    return fields.some(other => other !== entry && isSameName(tooltip, labelOf(other)));
  });
  const isProven = entry => isAlike(wordsOf(entry.fieldName), labelOf(entry));
  const isRow = slipped.filter(isProven).length > 1;
  // `Amount` in `Amount_4` before the word `euros` is what the author wanted.
  const isMeant = entry => !isProven(entry) && isAlike(wordsOf(entry.fieldName), entry.tooltip);
  return new Map(
    slipped
      .filter(entry => isRow || !isMeant(entry))
      .map(entry => [entry, isRow || isProven(entry)])
  );
}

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
    const labelOf = entry => placed.get(`${index}/${entry.index}`)?.label?.trim() || '';
    const slipped = findSlipped(annotations, labelOf);
    for (const entry of annotations) {
      const annotation = doc.context.lookup(list.get(entry.index));
      if (!(annotation instanceof PDFDict)) continue;
      const node = placed.get(`${index}/${entry.index}`);
      if (entry.subtype === 'Widget') {
        const label = labelOf(entry);
        const hasName = hasOwnName(entry);
        if (hasName && !slipped.get(entry)) {
          // The name of another field, and nothing proves which one is right.
          if (slipped.has(entry)) unsure.push({ page: index, code: 'form-label' });
          // The same form for several persons: the name has to say for whom.
          const person = node?.person;
          if (person && !entry.tooltip.includes(person)) {
            const text = PDFHexString.fromText(`${person}: ${entry.tooltip.trim()}`);
            const field = !annotation.has(name('T')) && dictAt(annotation, 'Parent');
            annotation.set(name('TU'), text);
            if (field && listAt(field, 'Kids')?.size() === 1) field.set(name('TU'), text);
          }
          continue;
        }
        if (!label) unsure.push({ page: index, code: 'form-label' });
        const words = wordsOf(entry.fieldName);
        const isWord = /\p{L}/u.test(words);
        const text = PDFHexString.fromText(label || (isWord && words) || 'Formularfeld');
        // The name of a group of buttons is at their parent.
        const isPart = !annotation.has(name('T')) && dictAt(annotation, 'Parent');
        (isPart || annotation).set(name('TU'), text);
        if (isPart) annotation.set(name('TU'), text);
        continue;
      }
      if (entry.contents.trim() || SILENT.has(entry.subtype)) continue;
      const own = node ? textOf(node) : '';
      const link =
        entry.subtype === 'Link' && !own ? nameOfLink(entry, pages[index], pages, sources) : {};
      const words =
        entry.subtype === 'Link'
          ? own || link.own || targetOf(entry.uri || '') || link.other || 'Link'
          : own || entry.subtype;
      annotation.set(name('Contents'), PDFHexString.fromText(words.slice(0, 500)));
      if (words === 'Link') unsure.push({ page: index, code: 'link-text' });
    }
  }
  return unsure;
}
