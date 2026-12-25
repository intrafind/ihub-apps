// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Word files (.docx) in the redaction app (#4436, slice 3).
 *
 * A Word file is read as one text: the paragraphs of the body, then of the
 * headers, footers, footnotes, endnotes and comments, one paragraph a line.
 * Every character keeps where it came from (which `w:t` of which part), so a
 * redacted range is replaced inside the very text elements that held it.
 *
 * Before the file is read, and again before it is written, it is cleaned the
 * same way: tracked changes are accepted (deleted text is dropped, so it can
 * never come back), embedded objects are removed, and the names of authors
 * and the document properties are emptied. The preview picture of the first
 * page, the custom XML data store (which bound content controls fill
 * themselves from when Word opens the file) and the path of the attached
 * template go too. Pictures are listed; a ticked one is replaced by a grey
 * picture shown at the same size, with every image it showed (an SVG
 * version, the original kept for an effect) and its name and alt text.
 *
 * @module services/guardrails/redaction/docxDocument
 */

import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { BLACK_OUT_TEXT } from '../../../../shared/redaction/kinds.js';
import { coverOf, labelKey, labelsOf } from './textDocument.js';

/** The parts whose text is read, in this order. */
const TEXT_PARTS = [
  /^word\/document\.xml$/,
  /^word\/header\d*\.xml$/,
  /^word\/footer\d*\.xml$/,
  /^word\/footnotes\.xml$/,
  /^word\/endnotes\.xml$/,
  /^word\/comments\.xml$/
];

/** Every XML part of the package whose markup is cleaned. */
const XML_PART = /^(word|docProps|customXml)\/.*\.xml$/;

/** Elements that hold text of a tracked deletion or a moved-away range: dropped. */
const DROPPED = ['w:del', 'w:moveFrom', 'w:object', 'c:externalData'];

/** Elements of a tracked insertion: their content stays, the wrapper goes. */
const UNWRAPPED = ['w:ins', 'w:moveTo'];

/** Records of earlier formatting in tracked changes: dropped. */
const CHANGE_RECORDS = [
  'w:rPrChange',
  'w:pPrChange',
  'w:sectPrChange',
  'w:tblPrChange',
  'w:trPrChange',
  'w:tcPrChange',
  'w:tblGridChange',
  'w:numberingChange',
  'w:moveFromRangeStart',
  'w:moveFromRangeEnd',
  'w:moveToRangeStart',
  'w:moveToRangeEnd'
];

/** Attributes that name a person: emptied everywhere. */
const PERSON_ATTRIBUTES = ['w:author', 'w:initials', 'w15:author', 'w15:userId', 'w15:providerId'];

/** Document properties that can name a person or the content: emptied. */
const CORE_PROPERTIES = [
  'dc:creator',
  'cp:lastModifiedBy',
  'dc:title',
  'dc:subject',
  'dc:description',
  'cp:keywords',
  'cp:category',
  'cp:contentStatus'
];
const APP_PROPERTIES = ['Company', 'Manager', 'HyperlinkBase'];

/** A grey (#808080) 1×1 PNG; Word stretches it to the size of the picture it replaces. */
const GREY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC',
  'base64'
);

/** Where a package keeps its pictures and embedded objects. */
const MEDIA = /^word\/(media|embeddings)\//;

const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** The first bytes of an OLE compound file. */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Most parts a package may have before it is refused (a zip bomb guard). */
const MAX_ENTRIES = 5000;
/** Most bytes of all its parts together, unpacked. */
const MAX_UNPACKED_BYTES = 500 * 1024 * 1024;

/** An error the job service turns into the person's message (as for PDFs). */
function docxError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function unreadable() {
  return docxError('unreadable', 'The Word file could not be read');
}

function parseXml(text) {
  let failed = false;
  const doc = new DOMParser({
    onError: level => {
      if (level !== 'warning') failed = true;
    }
  }).parseFromString(text, 'text/xml');
  if (failed || !doc?.documentElement) throw unreadable();
  return doc;
}

const serialize = doc => new XMLSerializer().serializeToString(doc);

const elements = (doc, name) => Array.from(doc.getElementsByTagName(name));

function removeElement(node) {
  node.parentNode?.removeChild(node);
}

function unwrap(node) {
  const parent = node.parentNode;
  if (!parent) return;
  while (node.firstChild) parent.insertBefore(node.firstChild, node);
  parent.removeChild(node);
}

/**
 * Open a .docx and clean it (see the module).
 *
 * @param {Buffer} bytes
 * @returns {Promise<{zip: JSZip, parts: Map<string, Document>, removed: {objects: number, revisions: number}}>}
 */
export async function openDocx(bytes) {
  // A Word file with a password is not a zip but an OLE compound file
  // holding the encrypted package (an old .doc renamed is one too).
  if (OLE_MAGIC.every((byte, index) => bytes[index] === byte)) {
    throw docxError('encrypted', 'The Word file is protected by a password');
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw unreadable();
  }
  const names = Object.keys(zip.files);
  if (names.length > MAX_ENTRIES) throw unreadable();
  if (names.includes('EncryptedPackage') || names.includes('EncryptionInfo')) {
    throw docxError('encrypted', 'The Word file is protected by a password');
  }
  if (!zip.file('word/document.xml')) throw unreadable();
  let unpacked = 0;
  const parts = new Map();
  const removed = { objects: 0, revisions: 0 };
  for (const name of names) {
    const entry = zip.files[name];
    if (entry.dir) continue;
    unpacked += entry._data?.uncompressedSize || 0;
    if (unpacked > MAX_UNPACKED_BYTES) throw unreadable();
    if (!XML_PART.test(name)) continue;
    const doc = parseXml(await entry.async('string'));
    for (const tag of DROPPED) {
      for (const node of elements(doc, tag)) {
        if (tag === 'w:object' || tag === 'c:externalData') removed.objects += 1;
        else removed.revisions += 1;
        removeElement(node);
      }
    }
    for (const tag of UNWRAPPED) {
      for (const node of elements(doc, tag)) {
        removed.revisions += 1;
        unwrap(node);
      }
    }
    for (const tag of CHANGE_RECORDS) for (const node of elements(doc, tag)) removeElement(node);
    // A bound content control would refill itself from the data store; the
    // attached template names a path, often with the author's account in it.
    for (const tag of ['w:dataBinding', 'w:attachedTemplate']) {
      for (const node of elements(doc, tag)) removeElement(node);
    }
    for (const attribute of PERSON_ATTRIBUTES) {
      for (const node of elements(doc, '*')) {
        if (node.hasAttribute(attribute)) node.setAttribute(attribute, '');
      }
    }
    parts.set(name, doc);
  }
  cleanProperties(zip, parts);
  return { zip, parts, removed };
}

function cleanProperties(zip, parts) {
  const core = parts.get('docProps/core.xml');
  if (core) {
    for (const tag of CORE_PROPERTIES) {
      for (const node of elements(core, tag)) node.textContent = '';
    }
  }
  const app = parts.get('docProps/app.xml');
  if (app) {
    for (const tag of APP_PROPERTIES) for (const node of elements(app, tag)) node.textContent = '';
    // Word writes the title here a second time.
    for (const list of elements(app, 'TitlesOfParts')) {
      for (const node of elements(list, 'vt:lpstr')) node.textContent = '';
    }
  }
  // The preview of the first page (Word for Mac, "Save preview picture",
  // templates) shows the text as it was; the custom XML data store holds
  // the values bound content controls show, and SharePoint columns.
  for (const name of Object.keys(zip.files)) {
    if (/^docProps\/thumbnail\./i.test(name) || name.startsWith('customXml/')) {
      parts.delete(name);
      zip.remove(name);
    }
  }
  // Custom properties are free text and names: the part goes.
  if (parts.has('docProps/custom.xml')) {
    parts.delete('docProps/custom.xml');
    zip.remove('docProps/custom.xml');
  }
}

/** The text parts of a package, in reading order. */
function textPartsOf(parts) {
  const names = [...parts.keys()];
  const ordered = [];
  for (const pattern of TEXT_PARTS) {
    ordered.push(...names.filter(name => pattern.test(name)).sort(byNumber));
  }
  return ordered;
}

function byNumber(a, b) {
  const number = name => Number(/(\d+)\.xml$/.exec(name)?.[1] || 0);
  return number(a) - number(b) || a.localeCompare(b);
}

/** Footnote and endnote separators: a line Word draws, never text of the document. */
const SEPARATOR_TYPES = new Set(['separator', 'continuationSeparator', 'continuationNotice']);

function inSeparator(paragraph) {
  const note = paragraph.parentNode;
  return (
    (note?.nodeName === 'w:footnote' || note?.nodeName === 'w:endnote') &&
    SEPARATOR_TYPES.has(note.getAttribute('w:type'))
  );
}

/**
 * Walk the paragraphs of a part: for each `w:p`, its pieces in order, each a
 * text element (`w:t`), a tab, a line break or a picture.
 */
function* paragraphsOf(doc) {
  for (const paragraph of elements(doc, 'w:p')) {
    if (inSeparator(paragraph)) continue;
    // A paragraph inside another one's text box is walked on its own.
    const pieces = [];
    const walk = node => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const tag = child.nodeName;
        if (tag === 'w:p' || tag === 'w:txbxContent') continue;
        if (tag === 'w:t') pieces.push({ type: 'text', node: child });
        else if (tag === 'w:tab') pieces.push({ type: 'char', char: '\t' });
        else if (tag === 'w:br' || tag === 'w:cr') pieces.push({ type: 'char', char: ' ' });
        else if (tag === 'w:drawing' || tag === 'w:pict') {
          pieces.push({ type: 'picture', node: child });
          walk(child);
        } else walk(child);
      }
    };
    walk(paragraph);
    yield pieces;
  }
}

/**
 * Read the text of a cleaned package.
 *
 * @param {{parts: Map<string, Document>}} docx
 * @returns {{text: string, segments: Array<{part: string, index: number, start: number, end: number}>, pictures: Array<{part: string, index: number, offset: number, name: string}>}}
 *   `segments`: each `w:t` with its range in `text` (`index` counts the part's `w:t`);
 *   `pictures`: each picture with the offset of its paragraph
 */
export function readDocxText(docx) {
  const lines = [];
  const segments = [];
  const pictures = [];
  let at = 0;
  for (const part of textPartsOf(docx.parts)) {
    const doc = docx.parts.get(part);
    const textNodes = elements(doc, 'w:t');
    const indexOf = new Map(textNodes.map((node, index) => [node, index]));
    const pictureNodes = pictureNodesOf(doc);
    const pictureIndex = new Map(pictureNodes.map((node, index) => [node, index]));
    for (const pieces of paragraphsOf(doc)) {
      let line = '';
      for (const piece of pieces) {
        if (piece.type === 'text') {
          const value = piece.node.textContent || '';
          segments.push({
            part,
            index: indexOf.get(piece.node),
            start: at + line.length,
            end: at + line.length + value.length
          });
          line += value;
        } else if (piece.type === 'char') {
          line += piece.char;
        } else if (pictureIndex.has(piece.node)) {
          pictures.push({
            part,
            index: pictureIndex.get(piece.node),
            offset: at + line.length,
            name: pictureNameOf(piece.node)
          });
        }
      }
      lines.push(line);
      at += line.length + 1;
    }
  }
  return { text: lines.join('\n'), segments, pictures };
}

/** The picture elements of a part that show an image of the package. */
function pictureNodesOf(doc) {
  return [...elements(doc, 'w:drawing'), ...elements(doc, 'w:pict')].filter(
    node => imageRefsOf(node).length > 0
  );
}

/**
 * The relationship ids a picture element shows: `a:blip r:embed`, and the
 * other images of the same picture Word keeps in the blip's extensions (an
 * SVG version, `asvg:svgBlip`; the original under an effect, `a14:imgLayer`),
 * and `v:imagedata r:id`.
 */
function imageRefsOf(node) {
  const refs = [];
  for (const tag of ['a:blip', 'asvg:svgBlip', 'a14:imgLayer']) {
    for (const blip of elements(node, tag)) {
      const id = blip.getAttribute('r:embed') || blip.getAttributeNS(NS_R, 'embed');
      if (id) refs.push({ node: blip, attribute: 'r:embed', id });
    }
  }
  for (const image of elements(node, 'v:imagedata')) {
    const id = image.getAttribute('r:id') || image.getAttributeNS(NS_R, 'id');
    if (id) refs.push({ node: image, attribute: 'r:id', id });
  }
  return refs;
}

function pictureNameOf(node) {
  const docPr = elements(node, 'wp:docPr')[0];
  return String(docPr?.getAttribute('name') || '').slice(0, 120);
}

/** The relationships part of a part: `word/document.xml` → `word/_rels/document.xml.rels`. */
function relsNameOf(part) {
  const slash = part.lastIndexOf('/');
  return `${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`;
}

/**
 * Write the redacted package: each redacted range replaced in its text
 * elements, each ticked picture replaced by a grey one, and the accepted
 * values also taken out of hyperlink targets, field codes and picture
 * descriptions.
 *
 * @param {Buffer} bytes - The original
 * @param {Object[]} accepted - Ticked text findings (`start`, `end`, `kind`, `text`)
 * @param {Array<{part: string, index: number}>} pictures - Ticked pictures
 * @param {'blackOut'|'labels'} output
 * @returns {Promise<{bytes: Buffer, mapping: Object[], inserted: string[]}>}
 */
export async function writeRedactedDocx(bytes, accepted, pictures, output) {
  const docx = await openDocx(bytes);
  const { segments } = readDocxText(docx);
  const labels = output === 'labels' ? labelsOf(accepted) : null;
  const replacementOf = finding => (labels ? labels.get(labelKey(finding)) : BLACK_OUT_TEXT);
  const textNodes = new Map();
  const nodeOf = segment => {
    if (!textNodes.has(segment.part)) {
      textNodes.set(segment.part, elements(docx.parts.get(segment.part), 'w:t'));
    }
    return textNodes.get(segment.part)[segment.index];
  };
  // Each text element changed at most once: collect its cuts first.
  const cuts = new Map();
  let first = 0;
  for (const range of coverOf(accepted)) {
    let written = false;
    while (first < segments.length && segments[first].end <= range.start) first += 1;
    for (let i = first; i < segments.length && segments[i].start < range.end; i += 1) {
      const segment = segments[i];
      if (segment.end <= range.start) continue;
      const from = Math.max(range.start, segment.start) - segment.start;
      const to = Math.min(range.end, segment.end) - segment.start;
      const node = nodeOf(segment);
      if (!cuts.has(node)) cuts.set(node, []);
      cuts.get(node).push({ from, to, with: written ? '' : replacementOf(range) });
      written = true;
    }
  }
  for (const [node, list] of cuts) {
    let value = node.textContent || '';
    for (const cut of list.sort((a, b) => b.from - a.from)) {
      value = value.slice(0, cut.from) + cut.with + value.slice(cut.to);
    }
    node.textContent = value;
    node.setAttribute('xml:space', 'preserve');
  }
  const values = [...new Set(accepted.map(finding => finding.text).filter(Boolean))];
  scrubHiddenPlaces(docx, values);
  await replacePictures(docx, pictures);
  for (const [name, doc] of docx.parts) docx.zip.file(name, serialize(doc));
  await dropDanglingReferences(docx.zip);
  const out = await docx.zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });
  const mapping = labels
    ? [...labels.entries()].map(([key, label]) => {
        const [kind, , value] = key.split('\u0000');
        return { label, kind, value };
      })
    : [];
  return { bytes: out, mapping, inserted: labels ? [...labels.values()] : [] };
}

/** A case-insensitive search for any of the values, longest first. */
function patternOf(values) {
  const escaped = [...values]
    .sort((a, b) => b.length - a.length)
    .map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return escaped.length ? new RegExp(escaped.join('|'), 'giu') : null;
}

/**
 * Attributes a reader can see in Word without them being text: picture
 * names, titles and descriptions (alt text), simple field codes (a
 * `HYPERLINK "mailto:…"`) and link tooltips.
 */
const HIDDEN_ATTRIBUTES = Object.freeze({
  'wp:docPr': ['descr', 'title', 'name'],
  'pic:cNvPr': ['descr', 'title', 'name'],
  'v:shape': ['alt', 'o:title'],
  'v:imagedata': ['o:title'],
  'w:fldSimple': ['w:instr'],
  'w:hyperlink': ['w:tooltip']
});

/** The attributes of a picture that describe it. */
const PICTURE_TEXT = Object.freeze({
  'wp:docPr': ['descr', 'title', 'name'],
  'pic:cNvPr': ['descr', 'title', 'name'],
  'v:shape': ['alt', 'o:title'],
  'v:imagedata': ['o:title']
});

function* hiddenAttributesOf(doc) {
  for (const [tag, attributes] of Object.entries(HIDDEN_ATTRIBUTES)) {
    for (const node of elements(doc, tag)) {
      for (const attribute of attributes) {
        if (node.hasAttribute(attribute)) yield { node, attribute };
      }
    }
  }
}

/**
 * Take the values out of the places the text does not show: field codes
 * (a `mailto:` link), external link targets, and picture names and
 * descriptions.
 */
function scrubHiddenPlaces(docx, values) {
  const pattern = patternOf(values);
  if (!pattern) return;
  const scrub = text => text.replace(pattern, BLACK_OUT_TEXT);
  for (const [name, doc] of docx.parts) {
    if (!name.startsWith('word/')) continue;
    for (const node of elements(doc, 'w:instrText')) {
      node.textContent = scrub(node.textContent || '');
    }
    for (const { node, attribute } of hiddenAttributesOf(doc)) {
      node.setAttribute(attribute, scrub(node.getAttribute(attribute)));
    }
  }
  docx.relsToScrub = scrub;
}

/** Replace the ticked pictures, then drop media no relationship shows any more. */
async function replacePictures(docx, pictures) {
  const { zip, parts } = docx;
  const relsDocs = new Map();
  const relsOf = async part => {
    const name = relsNameOf(part);
    if (!relsDocs.has(name)) {
      const file = zip.file(name);
      relsDocs.set(name, file ? parseXml(await file.async('string')) : null);
    }
    return relsDocs.get(name);
  };
  let grey = 0;
  for (const { part, index } of pictures) {
    const doc = parts.get(part);
    const node = doc && pictureNodesOf(doc)[index];
    const rels = node && (await relsOf(part));
    if (!rels) continue;
    grey += 1;
    const target = `media/redacted-${grey}.png`;
    const id = `rIdRedacted${grey}`;
    const relationship = rels.createElement('Relationship');
    relationship.setAttribute('Id', id);
    relationship.setAttribute('Type', REL_IMAGE);
    relationship.setAttribute('Target', target);
    rels.documentElement.appendChild(relationship);
    zip.file(`word/${target}`, GREY_PNG);
    for (const ref of imageRefsOf(node)) ref.node.setAttribute(ref.attribute, id);
    // A linked picture names its file; the grey one stands for it.
    for (const blip of elements(node, 'a:blip')) blip.removeAttribute('r:link');
    // Its name, title and alt text describe what it showed.
    for (const [tag, attributes] of Object.entries(PICTURE_TEXT)) {
      for (const element of elements(node, tag)) {
        for (const attribute of attributes) {
          if (element.hasAttribute(attribute)) element.setAttribute(attribute, BLACK_OUT_TEXT);
        }
      }
    }
  }
  if (grey > 0) await ensurePngType(zip);
  // Every relationships part of word/: external targets scrubbed, image
  // relationships nothing shows any more removed.
  for (const name of Object.keys(zip.files)) {
    if (/^word\/_rels\/.+\.rels$/.test(name) && !relsDocs.has(name)) {
      relsDocs.set(name, parseXml(await zip.file(name).async('string')));
    }
  }
  const used = new Set();
  for (const [relsName, rels] of relsDocs) {
    if (!rels) continue;
    const part = relsName.replace('/_rels/', '/').replace(/\.rels$/, '');
    const shown = new Set();
    const doc = parts.get(part);
    if (doc) {
      for (const node of elements(doc, '*')) {
        for (const attribute of ['r:embed', 'r:id', 'r:link']) {
          const value = node.getAttribute(attribute);
          if (value) shown.add(value);
        }
      }
    }
    for (const relationship of elements(rels, 'Relationship')) {
      const external = relationship.getAttribute('TargetMode') === 'External';
      if (external && docx.relsToScrub) {
        const target = decodeURIComponentSafe(relationship.getAttribute('Target') || '');
        const scrubbed = docx.relsToScrub(target);
        if (scrubbed !== target) relationship.setAttribute('Target', scrubbed);
      }
      if (external) continue;
      const resolved = resolveTarget(relsName, relationship.getAttribute('Target') || '');
      // A picture or embedded object nothing shows any more: its relationship goes.
      if (doc && MEDIA.test(resolved) && !shown.has(relationship.getAttribute('Id'))) {
        removeElement(relationship);
        continue;
      }
      used.add(resolved);
    }
    zip.file(relsName, serialize(rels));
  }
  // Media and embedded objects no relationship points to any more go.
  for (const name of Object.keys(zip.files)) {
    // A folder entry is skipped: removing it would remove everything in it.
    if (MEDIA.test(name) && !zip.files[name].dir && !used.has(name)) zip.remove(name);
  }
}

/**
 * Parts this module removed (custom properties, embedded objects) must not
 * stay named in `[Content_Types].xml` or the package relationships, or Word
 * reports the file as damaged.
 */
async function dropDanglingReferences(zip) {
  const exists = name => Boolean(zip.file(name));
  const types = zip.file('[Content_Types].xml');
  if (types) {
    const doc = parseXml(await types.async('string'));
    for (const node of elements(doc, 'Override')) {
      const part = (node.getAttribute('PartName') || '').replace(/^\//, '');
      if (!exists(part)) removeElement(node);
    }
    zip.file('[Content_Types].xml', serialize(doc));
  }
  // Every relationships part: a relationship to a removed part goes (the
  // data store items a document names, a thumbnail, a chart's workbook).
  for (const name of Object.keys(zip.files)) {
    if (!/(^|\/)_rels\/[^/]*\.rels$/.test(name) || zip.files[name].dir) continue;
    const doc = parseXml(await zip.file(name).async('string'));
    let changed = false;
    for (const node of elements(doc, 'Relationship')) {
      const type = node.getAttribute('Type') || '';
      // The attached template's path can hold the author's account name.
      const template = type.endsWith('/attachedTemplate');
      if (node.getAttribute('TargetMode') === 'External' && !template) continue;
      const target = resolveTarget(name, node.getAttribute('Target') || '');
      if (template || !(exists(target) || exists(decodeURIComponentSafe(target)))) {
        removeElement(node);
        changed = true;
      }
    }
    if (changed) zip.file(name, serialize(doc));
  }
}

function resolveTarget(relsName, target) {
  const base = relsName.replace(/_rels\/[^/]+$/, '');
  const parts = `${base}${target}`.split('/');
  const resolved = [];
  for (const part of parts) {
    if (part === '..') resolved.pop();
    else if (part && part !== '.') resolved.push(part);
  }
  return target.startsWith('/') ? target.slice(1) : resolved.join('/');
}

async function ensurePngType(zip) {
  const name = '[Content_Types].xml';
  const file = zip.file(name);
  if (!file) return;
  const text = await file.async('string');
  if (/Extension="png"/i.test(text)) return;
  zip.file(
    name,
    text.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>')
  );
}

/**
 * Everything of a written package a reader could still see: its text, field
 * codes, link targets, picture names and descriptions, and properties. The
 * check after writing looks for redacted values in this.
 *
 * @param {Buffer} bytes
 * @returns {Promise<string>}
 */
export async function visibleTextOfDocx(bytes) {
  const docx = await openDocx(bytes);
  const pieces = [readDocxText(docx).text];
  for (const [name, doc] of docx.parts) {
    if (name.startsWith('word/')) {
      for (const node of elements(doc, 'w:instrText')) pieces.push(node.textContent || '');
      for (const { node, attribute } of hiddenAttributesOf(doc)) {
        pieces.push(node.getAttribute(attribute));
      }
    }
    if (name.startsWith('docProps/')) pieces.push(doc.documentElement.textContent || '');
  }
  for (const name of Object.keys(docx.zip.files)) {
    if (!/^word\/_rels\/.+\.rels$/.test(name)) continue;
    const rels = parseXml(await docx.zip.file(name).async('string'));
    for (const relationship of elements(rels, 'Relationship')) {
      if (relationship.getAttribute('TargetMode') === 'External') {
        pieces.push(decodeURIComponentSafe(relationship.getAttribute('Target') || ''));
      }
    }
  }
  return pieces.join('\n');
}

function decodeURIComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * The calls the worker pool runs (`runRedactionDocx`), each on the bytes of a
 * file. Their results cross a thread, so they are plain data.
 */
export const DOCX_CALLS = Object.freeze({
  /** The text, the pictures and what cleaning removed. */
  read: async bytes => {
    const docx = await openDocx(bytes);
    const { text, pictures } = readDocxText(docx);
    return { text, pictures, removed: docx.removed };
  },
  /** The redacted file (`accepted`, `pictures`, `output` as `writeRedactedDocx`). */
  write: async (bytes, { accepted, pictures, output }) => {
    const { bytes: out, mapping } = await writeRedactedDocx(bytes, accepted, pictures, output);
    return { bytes: out, mapping };
  },
  /** What a reader of the file can still see (`visibleTextOfDocx`). */
  visible: async bytes => ({ text: await visibleTextOfDocx(bytes) })
});
