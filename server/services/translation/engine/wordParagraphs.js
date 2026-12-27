// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A Word paragraph (`w:p`) as one text with markers, and back.
 *
 * Unlike in PowerPoint, one run can hold text, tabs and pictures, a link is an
 * element around runs, and a field (a page number, a link in a table of
 * contents) is a sequence of runs: begin, instruction, separate, result, end.
 *
 * @module services/translation/engine/wordParagraphs
 */
import {
  INVALID_XML_CHARS,
  NS,
  childElements,
  descendants,
  firstChild
} from '../../documents/ooxml/opcPackage.js';
import { markText, piecesFor, splitAtReserved } from './markedText.js';

/** What a program leaves behind and nobody sees. */
const DROPPED = new Set(['proofErr', 'lastRenderedPageBreak', 'softHyphen']);
/** The bookmark Word sets where somebody typed last, often in the middle of a sentence. */
const LAST_EDIT = '_GoBack';
/** Elements around runs that mean nothing for the text. */
const TRANSPARENT = new Set(['smartTag', 'customXml']);
/** Children of `w:rPr` that do not change how Latin text looks. */
const INVISIBLE_LOOKS = new Set(['lang', 'noProof', 'kern', 'rPrChange']);
/** Bold, italic and size of scripts such as Arabic, Hebrew, Hindi and Thai: Latin text ignores them. */
const COMPLEX_LOOKS = new Set(['bCs', 'iCs', 'szCs']);
const COMPLEX_SCRIPT = /[\u0590-\u08FF\u0900-\u109F\u1780-\u17FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
/** Fields whose result is text of the document; the result of the others is made by Word. */
const TEXT_FIELDS = /^\s*(HYPERLINK|TOC)\b/i;

const wordAttribute = (element, name) => element?.getAttributeNS(NS.w, name) || null;
const isWord = (node, name) => node.namespaceURI === NS.w && node.localName === name;

/** A field with one element around its result, as some programs write a link. */
const isSimpleLink = node =>
  isWord(node, 'fldSimple') && /^\s*HYPERLINK\b/i.test(wordAttribute(node, 'instr') || '');

function lookOf(run) {
  const looks = childElements(firstChild(run, 'rPr'));
  // Any text can be marked to be shown like these scripts.
  const isComplex =
    COMPLEX_SCRIPT.test(run.textContent) ||
    looks.some(({ localName }) => localName === 'cs' || localName === 'rtl');
  return looks
    .filter(
      ({ localName }) =>
        !INVISIBLE_LOOKS.has(localName) && (isComplex || !COMPLEX_LOOKS.has(localName))
    )
    .map(child => child.toString().replace(/ xmlns(:\w+)?="[^"]*"/g, ''))
    .sort((a, b) => a.localeCompare(b))
    .join('');
}

/** A run with the formatting of another one, for a part of what that holds. */
function runLike(run, ...content) {
  const out = run.cloneNode(false);
  const props = firstChild(run, 'rPr');
  if (props) out.appendChild(props.cloneNode(true));
  for (const node of content) out.appendChild(node);
  return out;
}

/**
 * What stands in a paragraph, one item per text and per other thing. Nothing
 * is changed yet: `node()` takes a thing out of the paragraph when it is
 * written again.
 */
function itemsOf(container, wrapper = null) {
  const items = [];
  const nodes = childElements(container);
  const cursors = nodes.filter(node => wordAttribute(node, 'name') === LAST_EDIT);
  const isCursor = node =>
    node.localName.startsWith('bookmark') &&
    cursors.some(cursor => wordAttribute(cursor, 'id') === wordAttribute(node, 'id'));
  for (const node of nodes) {
    if (node.localName === 'pPr' || DROPPED.has(node.localName) || isCursor(node)) continue;
    if (isWord(node, 'r')) items.push(...itemsOfRun(node, wrapper));
    else if ((isWord(node, 'hyperlink') || isSimpleLink(node)) && !wrapper) {
      items.push(...itemsOf(node, { element: node }));
    } else if (TRANSPARENT.has(node.localName)) items.push(...itemsOf(node, wrapper));
    else items.push({ wrapper, node: () => node });
  }
  return items;
}

function itemsOfRun(run, wrapper) {
  const look = lookOf(run);
  return childElements(run)
    .filter(child => child.localName !== 'rPr' && !DROPPED.has(child.localName))
    .map(child => {
      // `node` of a text too: in a field such as a date it stays as it is.
      const item = { wrapper, node: () => runLike(run, child) };
      if (isWord(child, 't')) return { ...item, run, look, text: child.textContent };
      if (isWord(child, 'noBreakHyphen')) return { ...item, run, look, text: '\u2011' };
      if (isWord(child, 'fldChar')) item.field = wordAttribute(child, 'fldCharType');
      if (isWord(child, 'instrText')) item.instruction = child.textContent;
      return item;
    })
    .filter(item => item.text !== '');
}

/** The place of the end of the field that begins at `start`, and of its separator. */
function fieldFrom(items, start) {
  let depth = 0;
  let separator = -1;
  let instruction = '';
  for (let at = start; at < items.length; at += 1) {
    const { field } = items[at];
    if (field === 'begin') depth += 1;
    if (field === 'separate' && depth === 1) separator = at;
    if (depth === 1 && separator < 0) instruction += items[at].instruction || '';
    if (field === 'end') depth -= 1;
    if (depth === 0) return { end: at, separator, instruction };
  }
  return { end: -1, separator, instruction };
}

/**
 * Join what belongs to a field. The result of a link is text; a link that is
 * a field is put around its text again, like one that is an element. A table
 * of contents begins in one paragraph and ends in another.
 */
function joinFields(items) {
  const out = [];
  for (let at = 0; at < items.length; at += 1) {
    if (items[at].field !== 'begin') {
      out.push(items[at]);
      continue;
    }
    const { end, separator, instruction } = fieldFrom(items, at);
    const { wrapper } = items[at];
    if (end < 0) {
      const last = separator < 0 ? items.length - 1 : separator;
      out.push({ wrapper, members: items.slice(at, last + 1) });
      at = last;
    } else if (TEXT_FIELDS.test(instruction) && separator > 0 && !wrapper) {
      const link = { before: items.slice(at, separator + 1), after: [items[end]] };
      const result = items.slice(separator + 1, end).map(item => ({ ...item, wrapper: link }));
      out.push(...joinFields(result));
      at = end;
    } else {
      out.push({ wrapper, members: items.slice(at, end + 1) });
      at = end;
    }
  }
  return out;
}

const membersOf = item => item.members || [item];

/** Texts with a look, and one piece for all other things that stand together. */
function piecesOf(container) {
  const links = new Map();
  const linkName = wrapper => {
    if (!links.has(wrapper)) links.set(wrapper, `link${links.size}`);
    return links.get(wrapper);
  };
  const pieces = [];
  let texts = [];
  const endTexts = () => {
    pieces.push(...splitAtReserved(texts));
    texts = [];
  };
  for (const item of joinFields(itemsOf(container))) {
    if (item.text) {
      const look = item.wrapper ? `${linkName(item.wrapper)}|${item.look}` : item.look;
      texts.push({ ...item, look });
      continue;
    }
    endTexts();
    const last = pieces.at(-1);
    if (last?.members) last.members.push(...membersOf(item));
    else pieces.push({ members: [...membersOf(item)] });
  }
  endTexts();
  return pieces;
}

const MARK_AT_START = /^<x\d+\/>/;
const MARK_AT_END = /<x\d+\/>$/;
/** A chapter number that somebody typed, or that stands in a table of contents. */
const NUMBER_AT_START = /^[\d.]+\s*(?=<x\d+\/>)/;

/**
 * Tabs, page numbers and bookmarks at the ends stay outside, so an entry of
 * the table of contents is the same text as its heading.
 */
function endsOf(source) {
  let rest = source;
  for (let before = null; before !== rest;) {
    before = rest;
    rest = rest.trimStart().replace(MARK_AT_START, '').replace(NUMBER_AT_START, '');
  }
  const lead = source.slice(0, source.length - rest.length);
  let length = rest.length;
  for (let before = -1; before !== length;) {
    before = length;
    length = rest.slice(0, length).trimEnd().length;
    const mark = MARK_AT_END.exec(rest.slice(Math.max(0, length - 12), length));
    if (mark) length -= mark[0].length;
  }
  return { lead, tail: rest.slice(length) };
}

/** Put nodes into the paragraph, and those of a link into the link. */
function writer(container) {
  let open = null;
  let target = container;
  const close = () => {
    for (const item of open?.after || []) container.appendChild(item.node().cloneNode(true));
  };
  const add = (wrapper, node) => {
    if (wrapper !== open) {
      close();
      open = wrapper;
      target = container;
      if (wrapper?.element) {
        target = wrapper.element.cloneNode(false);
        container.appendChild(target);
      }
      for (const item of wrapper?.before || []) container.appendChild(item.node().cloneNode(true));
    }
    target.appendChild(node);
  };
  return { add, close: () => close() };
}

function textRun({ run }, text, language) {
  const node = run.ownerDocument.createElementNS(NS.w, 'w:t');
  node.setAttribute('xml:space', 'preserve');
  node.textContent = text.replace(INVALID_XML_CHARS, '').replace(/[\r\n\t]+/g, ' ');
  const out = runLike(run, node);
  const lang = firstChild(firstChild(out, 'rPr'), 'lang');
  if (lang && language) lang.setAttributeNS(NS.w, 'w:val', language);
  return out;
}

function writeContent(container, read, translation, { language } = {}) {
  const old = childElements(container).filter(node => node.localName !== 'pPr');
  // Written beside the old content, which is still needed: things are moved out of it.
  const fresh = container.cloneNode(false);
  const { add, close } = writer(fresh);
  for (const { piece, text } of piecesFor(read, translation)) {
    if (text !== undefined) add(piece.wrapper || null, textRun(piece, text, language));
    else for (const member of piece.members) add(member.wrapper, member.node());
  }
  close();
  for (const node of old) if (node.parentNode === container) container.removeChild(node);
  while (fresh.firstChild) container.appendChild(fresh.firstChild);
}

/**
 * The content of a paragraph, or of a content control in one, as a text to
 * translate. Null when it holds no letters.
 *
 * @param {Element} container
 * @returns {{ source: string, write: (translation: string, options?: Object) => boolean } | null}
 */
export function wordText(container) {
  const read = markText(piecesOf(container), { isLink: piece => Boolean(piece.wrapper), endsOf });
  if (!read?.source) return null;
  return {
    source: read.source,
    write(translation, options) {
      writeContent(container, read, translation, options);
      return true;
    }
  };
}

/** Whether the text of a content control comes from somewhere else, or has to be one of a list. */
function isBound(control) {
  const props = childElements(firstChild(control, 'sdtPr')).map(({ localName }) => localName);
  return ['dataBinding', 'comboBox', 'dropDownList', 'date'].some(name => props.includes(name));
}

function closest(node, matches) {
  for (let at = node.parentNode; at; at = at.parentNode) if (matches(at)) return at;
  return null;
}

/**
 * Everything below `root` that holds text, in the order of the file:
 * paragraphs, and content controls inside of a paragraph.
 *
 * @param {Node} root
 * @returns {{ containers: Element[], bound: number }} `bound`: content controls that are left
 *   as they are.
 */
export function textContainersOf(root) {
  const bound = new Set(descendants(root, 'sdt').filter(isBound));
  const containers = descendants(root).filter(
    node =>
      (isWord(node, 'p') ||
        (isWord(node, 'sdtContent') && (firstChild(node, 'r') || firstChild(node, 'hyperlink')))) &&
      !closest(node, at => bound.has(at))
  );
  return { containers, bound: bound.size };
}

/** The copy of a text box for old programs, beside the one Word shows. */
export const fallbackOf = container => closest(container, at => at.localName === 'Fallback');
/** The element that holds a text box and its copy. */
export const choicesOf = container => closest(container, at => at.localName === 'AlternateContent');
export const isInTable = container => Boolean(closest(container, at => isWord(at, 'tc')));
export const isInTextBox = container =>
  Boolean(closest(container, at => at.localName === 'txbxContent'));
