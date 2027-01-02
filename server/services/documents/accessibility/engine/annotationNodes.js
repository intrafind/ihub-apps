// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Links, form fields and comments: each needs a place in the structure and
 * words that say what it is.
 *
 * @module services/documents/accessibility/engine/annotationNodes
 */
import { PDFDict, PDFHexString } from 'pdf-lib';
import { lastIdOf } from '../planNodes.js';
import { placeInCells } from './fieldsInCells.js';
import { nameOfLink } from './linkNames.js';
import { dictAt, listAt, name, textAt } from './pdfObjects.js';
import { HIDDEN } from './readDocument.js';

const ROLES = { Link: 'Link', Widget: 'Form' };
/** Not read out: they belong to the printing. */
const SILENT = new Set(['PrinterMark', 'TrapNet']);

/** What is drawn on a page, when nobody has written what for: in German, and in English. */
const KINDS = {
  Square: ['Rechteck', 'Rectangle'],
  Circle: ['Ellipse', 'Ellipse'],
  Line: ['Linie', 'Line'],
  Polygon: ['Vieleck', 'Polygon'],
  PolyLine: ['Linienzug', 'Line with corners'],
  Ink: ['Freihandzeichnung', 'Freehand drawing'],
  Stamp: ['Stempel', 'Stamp'],
  Highlight: ['Hervorhebung', 'Highlighted text'],
  Underline: ['Unterstreichung', 'Underlined text'],
  Squiggly: ['Unterstreichung', 'Underlined text'],
  StrikeOut: ['Durchgestrichener Text', 'Crossed out text'],
  Caret: ['Einfügung', 'Insertion'],
  Text: ['Notiz', 'Note'],
  FreeText: ['Textfeld', 'Text box'],
  Popup: ['Kommentar', 'Comment'],
  FileAttachment: ['Angehängte Datei', 'Attached file'],
  Screen: ['Video oder Ton', 'Video or sound'],
  Movie: ['Video', 'Video'],
  Sound: ['Tonaufnahme', 'Sound recording'],
  RichMedia: ['Video oder Ton', 'Video or sound'],
  '3D': ['3D-Modell', '3D model'],
  Redact: ['Schwärzung', 'Redaction'],
  Watermark: ['Wasserzeichen', 'Watermark']
};
const OTHER_KIND = ['Anmerkung', 'Annotation'];
/** These show something that their kind does not say. */
const SHOWS = new Set(['Stamp', 'Ink', 'FreeText', 'Screen', 'Movie', 'RichMedia', '3D']);

/** What a program writes as the words of a link: what it does, and not where it leads. */
const NO_WORDS = /^\s*(?:GoTo[RE]?|URI|Link|Launch|Named|JavaScript)?\s*$/i;

const textOf = node =>
  [node.text || '', ...(node.children || []).map(textOf)].filter(Boolean).join(' ').trim();

/** Every annotation the plan has no place for goes into its cell, or to the end of its page. */
export function placeAnnotations(plan, pages) {
  placeInCells(plan, pages);
  const placed = new Map();
  const lastOnPage = new Map();
  let id = lastIdOf(plan);
  plan.children.forEach((top, at) => {
    const visit = node => {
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
    const isWindow = ({ subtype }) => subtype === 'Popup';
    const inOrder = [...annotations].sort((a, b) => isWindow(a) - isWindow(b));
    for (const annotation of inOrder) {
      if (annotation.isHidden || SILENT.has(annotation.subtype)) continue;
      if (placed.has(`${index}/${annotation.index}`)) continue;
      // The window of a comment belongs to the comment.
      const comment = isWindow(annotation) && placed.get(`${index}/${annotation.owner}`);
      if (comment) {
        comment.content.push({ page: index, annotation: annotation.index });
        placed.set(`${index}/${annotation.index}`, comment);
        continue;
      }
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
 * Gives a field the name of its first place on a page. A field with several places is asked for its
 * name itself: what stands at the places alone does not count.
 */
function nameField(annotation, tooltip) {
  const field = annotation.has(name('T')) ? annotation : dictAt(annotation, 'Parent');
  if (!field || textAt(field, 'TU').trim()) return;
  const words = textAt(annotation, 'TU').trim() || tooltip.trim();
  if (words) field.set(name('TU'), PDFHexString.fromText(words));
}

/** A drawing over the page: what the tags say of it, else what kind it is. */
function wordsOfDrawing({ subtype }, own, language) {
  const [german, english] = KINDS[subtype] || OTHER_KIND;
  return own || (/^de\b/i.test(language) ? german : english);
}

/**
 * Write the words of each annotation into the file.
 *
 * @param {Object} doc
 * @param {Object[]} pages
 * @param {Map<string, Object>} placed - From `placeAnnotations`.
 * @param {string} [language] - Of the document.
 * @returns {Array<{ page: number, code: string }>} Places where the words are only a guess.
 */
export function describeAnnotations(doc, pages, placed, language = '') {
  const unsure = [];
  const named = new Set();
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
          nameField(annotation, entry.tooltip);
          continue;
        }
        if (!label) unsure.push({ page: index, code: 'form-label' });
        const words = wordsOf(entry.fieldName);
        const isWord = /\p{L}/u.test(words);
        const text = PDFHexString.fromText(label || (isWord && words) || 'Formularfeld');
        // The name of a group of buttons is at their parent.
        const isPart = !annotation.has(name('T')) && dictAt(annotation, 'Parent');
        if (isPart && !named.has(isPart)) isPart.set(name('TU'), text);
        if (isPart) named.add(isPart);
        annotation.set(name('TU'), text);
        continue;
      }
      // Only for a printer, and not allowed: no viewer shows it.
      if (entry.subtype === 'TrapNet') annotation.set(name('F'), doc.context.obj(HIDDEN));
      const isNamed =
        entry.subtype === 'Link' ? !NO_WORDS.test(entry.contents) : entry.contents.trim();
      if (isNamed) continue;
      const own = node ? textOf(node) : '';
      const comment = annotations.find(({ index: at }) => at === entry.owner);
      const link =
        entry.subtype === 'Link' && !own ? nameOfLink(entry, pages[index], pages, sources) : {};
      const words =
        entry.subtype === 'Link'
          ? own || link.own || targetOf(entry.uri || '') || link.other || 'Link'
          : comment?.contents.trim() || wordsOfDrawing(entry, own, language);
      if (!own && !entry.isHidden && SHOWS.has(entry.subtype))
        unsure.push({ page: index, code: 'picture-text' });
      annotation.set(name('Contents'), PDFHexString.fromText(words.slice(0, 500)));
      if (words === 'Link') unsure.push({ page: index, code: 'link-text' });
    }
  }
  return unsure;
}
