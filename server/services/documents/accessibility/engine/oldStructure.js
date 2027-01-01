// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The structure a file already has: what its marks say, and its tree as a plan
 * like `planStructure` makes one, to keep what somebody did by hand.
 *
 * @module services/documents/accessibility/engine/oldStructure
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { readMark } from './oldMarks.js';
import { dictAt, listAt, name, pageContent, textAt } from './pdfObjects.js';
import { namedLanguage } from './structure/language.js';
import { readTree } from './tagWriter.js';

const DEEPEST = 100;
const MOST_NODES = 200_000;
const MOST_DRAWINGS = 20_000;

/** Which objects stand in which old mark: `mcids` by stream and number, `marked` by key. */
function marksOfPage(page) {
  const { context } = page.doc;
  const resources = page.node.Resources();
  const tree = readTree(context, pageContent(page), resources, {
    pageResources: resources,
    left: MOST_DRAWINGS,
    stats: {}
  });
  const byMark = new Map();
  const visit = ({ bytes, drawing, forms, resources: own }, prefix, streamTag, inherited) => {
    const steps = [...drawing.atoms, ...drawing.marks].sort((a, b) => a.start - b.start);
    const open = [];
    for (const step of steps) {
      if (step.name === 'EMC') open.pop();
      else if (step.name) {
        const { mcid } = step.name === 'BDC' ? readMark(bytes, step.operands, own) : { mcid: null };
        open.push(mcid === null ? (open.at(-1) ?? inherited) : `${streamTag}|${mcid}`);
      } else if (step.key) {
        const mark = open.at(-1) ?? inherited;
        const key = `${prefix}${step.key}`;
        const form = forms.get(step.key);
        if (form) {
          visit(form, key, form.ref instanceof PDFRef ? form.ref.tag : key, mark);
        } else if (mark) {
          if (!byMark.has(mark)) byMark.set(mark, []);
          byMark.get(mark).push(key);
        }
      }
    }
  };
  visit(tree, '', '', null);
  return byMark;
}

const STANDARD = new Set(
  `Document Part Art Sect Div BlockQuote Caption TOC TOCI Index NonStruct Private P H H1 H2 H3 H4 H5 H6
   L LI Lbl LBody Table TR TH TD THead TBody TFoot Span Quote Note Reference BibEntry Code Link Annot
   Ruby RB RT RP Warichu WT WP Figure Formula Form`.split(/\s+/)
);

function roleReader(root) {
  const map = dictAt(root, 'RoleMap');
  return element => {
    let role = element.lookup(name('S'));
    for (let step = 0; role instanceof PDFName && step < 10; step += 1) {
      const text = role.decodeText();
      if (STANDARD.has(text)) return text;
      role = map?.lookup(role);
    }
    return null;
  };
}

/** `{ O: Table, Scope … }` wherever the attributes of an element stand. */
function attributesOf(element, context) {
  const value = element.lookup(name('A'));
  const list =
    value instanceof PDFArray ? value.asArray().map(item => context.lookup(item)) : [value];
  const found = {};
  for (const item of list) {
    if (!(item instanceof PDFDict)) continue;
    for (const [key, entry] of item.entries()) found[key.decodeText()] = context.lookup(entry);
  }
  return found;
}

const numberOf = value => (value instanceof PDFNumber ? value.asNumber() : undefined);
const nameOf = value => (value instanceof PDFName ? value.decodeText() : undefined);

/**
 * The old tree as a plan, or null when the file has none.
 *
 * @param {import('pdf-lib').PDFDocument} doc
 * @returns {{ children: Object[], keys: Map<string, Object>, language: string }|null} `keys`: the
 *   node of each marked object, by `page:key`.
 */
export function readOldStructure(doc) {
  const { context } = doc;
  const root = dictAt(doc.catalog, 'StructTreeRoot');
  if (!root?.has(name('K'))) return null;
  const pages = doc.getPages();
  const numberOfPage = new Map(pages.map((page, index) => [page.ref.tag, index]));
  const marks = pages.map(marksOfPage);
  const annotations = new Map();
  pages.forEach((page, index) => {
    (listAt(page.node, 'Annots')?.asArray() || []).forEach((ref, at) => {
      if (ref instanceof PDFRef) annotations.set(ref.tag, { page: index, annotation: at });
    });
  });
  const roleOf = roleReader(root);
  const keys = new Map();
  let id = 0;
  const seen = new Set();
  const pageAt = ref => (ref instanceof PDFRef ? numberOfPage.get(ref.tag) : undefined);

  const read = (ref, inheritedPage, depth) => {
    const element = context.lookup(ref);
    if (!(element instanceof PDFDict) || depth > DEEPEST || id > MOST_NODES) return null;
    if (ref instanceof PDFRef) {
      if (seen.has(ref.tag)) return null;
      seen.add(ref.tag);
    }
    const own = pageAt(element.get(name('Pg'))) ?? inheritedPage;
    const attributes = attributesOf(element, context);
    const node = { id: (id += 1), role: roleOf(element), children: [] };
    const alt = textAt(element, 'Alt').trim();
    const words = textAt(element, 'ActualText');
    const lang = namedLanguage(textAt(element, 'Lang'));
    if (alt) node.alt = alt;
    if (words) node.actualText = words;
    if (lang) node.lang = lang;
    if (['Column', 'Row'].includes(nameOf(attributes.Scope))) node.scope = nameOf(attributes.Scope);
    if (numberOf(attributes.ColSpan) > 1) node.colSpan = numberOf(attributes.ColSpan);
    if (numberOf(attributes.RowSpan) > 1) node.rowSpan = numberOf(attributes.RowSpan);
    if (nameOf(attributes.ListNumbering)) node.numbering = nameOf(attributes.ListNumbering);
    const addContent = item => {
      const last = node.children.at(-1);
      if (last && !last.role && last.content) last.content.push(item);
      else node.children.push({ id: (id += 1), role: null, content: [item] });
    };
    const addMark = (page, mark) => {
      const found = marks[page]?.get(mark);
      if (!found?.length) return;
      const fresh = found.filter(key => !keys.has(`${page}:${key}`));
      if (!fresh.length) return;
      for (const key of fresh) keys.set(`${page}:${key}`, node);
      addContent({ page, keys: fresh });
    };
    const kids = element.lookup(name('K'));
    for (const kid of kids instanceof PDFArray ? kids.asArray() : [element.get(name('K'))]) {
      const value = context.lookup(kid);
      if (value instanceof PDFNumber) addMark(own, `|${value.asNumber()}`);
      else if (value instanceof PDFDict) {
        const type = nameOf(value.lookup(name('Type')));
        const page = pageAt(value.get(name('Pg'))) ?? own;
        if (type === 'MCR') {
          const stream = value.get(name('Stm'));
          const tag = stream instanceof PDFRef ? stream.tag : '';
          addMark(page, `${tag}|${numberOf(value.lookup(name('MCID')))}`);
        } else if (type === 'OBJR') {
          const place = annotations.get(value.get(name('Obj'))?.tag);
          if (place) addContent(place);
        } else {
          const child = read(kid, own, depth + 1);
          if (child) node.children.push(child);
        }
      }
    }
    return node;
  };
  const top = root.lookup(name('K'));
  const children = (top instanceof PDFArray ? top.asArray() : [root.get(name('K'))])
    .map(ref => read(ref, undefined, 0))
    .filter(Boolean);
  return { children, keys, language: namedLanguage(textAt(doc.catalog, 'Lang')) || '' };
}
