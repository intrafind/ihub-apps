// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  ContentTypes,
  NS,
  REL_TYPES,
  childElements,
  descendants,
  firstChild,
  nextRelId,
  openPackage,
  parseXml,
  readRels,
  readXmlPart,
  relativeTarget,
  resolveTarget,
  writePackage,
  writeRels,
  writeXmlPart
} from '../ooxml/opcPackage.js';
import { flowPages } from './pageFlow.js';
import {
  NUMBERING_TYPE,
  bodyOf,
  headerFooterParts,
  isLandscape,
  lastSectPr,
  mainPartOf,
  maxIdOf,
  paragraphText,
  setWAttr,
  stylesOf,
  wAttr
} from './wordTemplate.js';

/**
 * Prepare a Word document someone wrote elsewhere for the company's template.
 *
 * `mergeIntoWordTemplate` puts content into a template, but content that is
 * formatted by hand stays as it was: a bold line in 13 pt is no heading a
 * template can style. This module turns the look back into structure, so that
 * the template decides the look:
 *
 * - bold, larger lines become headings (only in a document without real ones);
 * - typed bullets become a Word list;
 * - fonts, sizes and text colours set by hand go; bold, italic, links stay;
 * - the document's main colour becomes the company's, its light tints a light
 *   grey; other colours (a red or green cell) carry meaning and stay;
 * - tables and pictures are fitted to the template's page, keeping the
 *   proportions of the columns;
 * - pages break where they should on the new page size (see `pageFlow.js`);
 * - tracked changes are accepted and comments removed.
 *
 * The text itself is never changed, except for typed bullets and a title that
 * moves to the template's cover.
 */

/** Fonts whose characters are symbols, or that mark code: never replaced. */
const KEPT_FONTS = /symbol|wingding|webding|dingbat|courier|consol|mono|menlo/i;
const BULLET = /^\s*[•▪▫●○◦‣■□∙·›►▸➤][\s\u00a0]*/;
/** A dash is a bullet only with a hanging indent: "– see above" is text. */
const DASH_BULLET = /^\s*[-–][\s\u00a0]+/;
const DECIMAL_NUMBER = /^(\d{1,2}(?:\.\d{1,2})+)\.?\s/;
const TOP_NUMBER =
  /^(?:§\s*\d+|\d{1,2}\.?|(?:Kapitel|Teil|Anhang|Anlage|Chapter|Part|Appendix|Annex)\s+[\dA-Z]{1,4})(?=[\s:.–-])/;
/** A heading over a table of contents the author typed. */
const CONTENTS_HEADING =
  /^(inhalt|inhaltsverzeichnis|inhaltsübersicht|contents|table of contents)$/i;
const MAX_HEADING_LENGTH = 150;
/** Marks of tracked changes that hold no text of their own. */
const CHANGE_MARK =
  /Change$|^cell(Ins|Merge)$|^move(From|To)Range(Start|End)$|^customXml(Ins|Del|MoveFrom|MoveTo)Range(Start|End)$/;
const LIGHT_GREY = 'F2F2F2';
const RULE_GREY = 'D9D9D9';
const EMU_PER_TWIP = 635;

// --- Colours ------------------------------------------------------------------

function hslOf(hex) {
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = ((g - b) / d) % 6;
  if (max === g) h = (b - r) / d + 2;
  else if (max === b) h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

const isHex = value => /^[0-9a-f]{6}$/i.test(value || '');
const isNeutral = ({ s, l }) => s < 0.16 || l > 0.97 || l < 0.08;
const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** The attributes that hold a colour, by element. */
const COLOUR_ATTRIBUTES = { color: 'val', shd: 'fill' };
const BORDERS = new Set(['top', 'left', 'bottom', 'right', 'start', 'end', 'insideH', 'insideV']);

/** The hue most of a document's strong colours share, or null for a document in greys. */
function mainHueOf(roots) {
  const weights = new Map();
  for (const root of roots) {
    for (const element of descendants(root)) {
      const name = COLOUR_ATTRIBUTES[element.localName];
      const value = name && wAttr(element, name);
      if (!isHex(value)) continue;
      const colour = hslOf(value);
      // Near-black text is text, whatever its tint; a pale fill is no main colour.
      if (isNeutral(colour) || colour.l > 0.6 || (colour.l < 0.25 && colour.s < 0.35)) continue;
      const bucket = Math.round(colour.h / 20) % 18;
      weights.set(bucket, (weights.get(bucket) || 0) + 1);
    }
  }
  let best = null;
  for (const [bucket, weight] of weights) {
    if (!best || weight > best.weight) best = { hue: bucket * 20, weight };
  }
  return best?.hue ?? null;
}

/** Map the colours of the old design to the company's. `undefined` drops a colour. */
function colourMapper(hue, primary, accent) {
  const isMain = colour => hue !== null && hueDistance(colour.h, hue) <= 30;
  return {
    text(hex, onDark) {
      const colour = hslOf(hex);
      if (onDark) return colour.l > 0.6 ? 'FFFFFF' : hex;
      if (isNeutral(colour) || colour.l > 0.9 || (colour.l < 0.25 && colour.s < 0.35)) {
        return undefined;
      }
      return isMain(colour) ? primary : hex;
    },
    fill(hex, isBar) {
      const colour = hslOf(hex);
      if (/^f{6}$/i.test(hex)) return hex;
      if (isNeutral(colour)) return colour.l > 0.85 ? LIGHT_GREY : hex;
      if (isMain(colour)) {
        if (colour.l > 0.85) return LIGHT_GREY;
        return colour.l > 0.6 ? RULE_GREY : primary;
      }
      return isBar && colour.l < 0.6 ? accent : hex;
    },
    border(hex) {
      const colour = hslOf(hex);
      if (isNeutral(colour) || (isMain(colour) && colour.l > 0.6)) {
        return colour.l > 0.6 ? RULE_GREY : hex;
      }
      return isMain(colour) ? primary : hex;
    }
  };
}

/** A colour taken from accent 1 of the old theme is the old main colour. */
function resolveAccentColours(root) {
  for (const element of descendants(root)) {
    for (const name of ['themeColor', 'themeFill']) {
      if (wAttr(element, name) !== 'accent1') continue;
      for (const suffix of ['', 'Tint', 'Shade']) element.removeAttributeNS(NS.w, name + suffix);
    }
  }
}

function cellOf(element) {
  for (let node = element.parentNode; node; node = node.parentNode) {
    if (node.localName === 'tc') return node;
  }
  return null;
}

function mapColours(root, colours) {
  // Fills first: whether a text stands on a dark fill decides about its colour.
  for (const shd of descendants(root, 'shd')) {
    const fill = wAttr(shd, 'fill');
    if (!isHex(fill)) continue;
    const cell = shd.parentNode?.localName === 'tcPr' ? shd.parentNode.parentNode : null;
    // An empty coloured cell in a table of one row is a bar beside a text. In
    // any other table its colour can be a status.
    const isBar =
      Boolean(cell) &&
      childElements(cell.parentNode.parentNode, 'tr').length === 1 &&
      !descendants(cell, 't').some(t => t.textContent.trim());
    setWAttr(shd, 'fill', colours.fill(fill, isBar));
  }
  for (const element of descendants(root)) {
    if (element.localName === 'color' && element.namespaceURI === NS.w) {
      const value = wAttr(element, 'val');
      if (!isHex(value)) continue;
      const cell = cellOf(element);
      const fill = cell && wAttr(firstChild(firstChild(cell, 'tcPr'), 'shd'), 'fill');
      const mapped = colours.text(value, isHex(fill) && hslOf(fill).l < 0.5);
      if (mapped) setWAttr(element, 'val', mapped);
      else element.parentNode.removeChild(element);
    } else if (BORDERS.has(element.localName) && isHex(wAttr(element, 'color'))) {
      setWAttr(element, 'color', colours.border(wAttr(element, 'color')));
    }
  }
}

// --- Reading the look -----------------------------------------------------------

/** What the styles say, following `basedOn`. */
function styleReader(stylesDoc) {
  const styles = new Map();
  let defaultId = null;
  for (const style of childElements(stylesDoc?.documentElement, 'style')) {
    const id = wAttr(style, 'styleId');
    styles.set(id, style);
    if (wAttr(style, 'type') === 'paragraph' && /^(1|true|on)$/.test(wAttr(style, 'default') || ''))
      defaultId = id;
  }
  const defaults = firstChild(
    firstChild(firstChild(stylesDoc?.documentElement, 'docDefaults'), 'rPrDefault'),
    'rPr'
  );
  const nameOf = id => (wAttr(firstChild(styles.get(id), 'name'), 'val') || '').toLowerCase();
  const lookup = (id, find) => {
    const seen = new Set();
    for (let at = id || defaultId; at && !seen.has(at);) {
      seen.add(at);
      const found = find(styles.get(at));
      if (found) return found;
      at = wAttr(firstChild(styles.get(at), 'basedOn'), 'val');
    }
    return null;
  };
  return {
    nameOf,
    runProperty: (id, name) =>
      lookup(id, style => firstChild(firstChild(style, 'rPr'), name)) || firstChild(defaults, name),
    outlineLevel: id => lookup(id, style => firstChild(firstChild(style, 'pPr'), 'outlineLvl'))
  };
}

const isOn = element =>
  Boolean(element) && !/^(0|false|off|none)$/.test(wAttr(element, 'val') || '');

const styleIdOf = paragraph => wAttr(firstChild(firstChild(paragraph, 'pPr'), 'pStyle'), 'val');

/** Runs with text, with their size (half-points) and whether they are bold. */
function textRuns(paragraph, styles) {
  const styleId = styleIdOf(paragraph);
  return descendants(paragraph, 'r')
    .filter(run => run.namespaceURI === NS.w)
    .map(run => {
      const text = childElements(run, 't')
        .map(t => t.textContent)
        .join('');
      const properties = firstChild(run, 'rPr');
      const property = name => firstChild(properties, name) || styles.runProperty(styleId, name);
      return {
        run,
        text,
        size: Number(wAttr(property('sz'), 'val')) || 20,
        bold: isOn(property('b')),
        italic: isOn(property('i'))
      };
    })
    .filter(({ text }) => text.trim());
}

/** The size most of the running text has. */
function bodySizeOf(paragraphs) {
  const lengths = new Map();
  for (const { runs } of paragraphs) {
    for (const { size, text, bold } of runs) {
      if (!bold) lengths.set(size, (lengths.get(size) || 0) + text.length);
    }
  }
  return [...lengths].sort((a, b) => b[1] - a[1])[0]?.[0] || 20;
}

const sizeOf = item => Math.max(...item.runs.map(run => run.size));

/** Whether a paragraph looks like a heading: a short bold line that stands out. */
function looksLikeHeading(item, bodySize) {
  const { paragraph, runs, text } = item;
  if (!runs.length || text.length > MAX_HEADING_LENGTH || /[.;,]$/.test(text)) return false;
  if (BULLET.test(text) || !runs.every(run => run.bold)) return false;
  const properties = firstChild(paragraph, 'pPr');
  if (firstChild(properties, 'numPr') || firstChild(properties, 'sectPr')) return false;
  const underlined = firstChild(firstChild(properties, 'pBdr'), 'bottom');
  return (
    sizeOf(item) >= bodySize + 2 ||
    Boolean(underlined) ||
    (isOn(firstChild(properties, 'keepNext')) && sizeOf(item) >= bodySize)
  );
}

/**
 * Find the title and the headings (`item.level`, 0 for the title). A document
 * with real headings keeps those; only a document without any is read by its look.
 */
function findHeadings(items, styles) {
  for (const item of items) {
    const id = styleIdOf(item.paragraph);
    const own = firstChild(firstChild(item.paragraph, 'pPr'), 'outlineLvl');
    const named = /^heading ([1-9])$/.exec(styles.nameOf(id));
    const outline = Number(wAttr(own || (id && styles.outlineLevel(id)), 'val') ?? 9);
    if (!item.text) continue;
    if (named) item.level = Number(named[1]);
    else if (styles.nameOf(id) === 'title') item.level = 0;
    else if (outline < 9 && !/^toc /.test(styles.nameOf(id))) item.level = outline + 1;
  }
  if (items.some(item => item.level > 0)) return false;
  const bodySize = bodySizeOf(items);
  const found = items.filter(item => item.level === undefined && looksLikeHeading(item, bodySize));
  const sizes = [...new Set(found.map(sizeOf))].sort((a, b) => b - a);
  // One line larger than every other, before them, is the title.
  if (
    !items.some(item => item.level === 0) &&
    sizes.length > 1 &&
    sizeOf(found[0]) === sizes[0] &&
    sizes[0] >= bodySize * 1.4 &&
    found.filter(item => sizeOf(item) === sizes[0]).length === 1
  ) {
    found.shift().level = 0;
    sizes.shift();
  }
  for (const item of found) {
    const decimal = DECIMAL_NUMBER.exec(item.text);
    if (decimal) item.level = decimal[1].split('.').length;
    else if (TOP_NUMBER.test(item.text)) item.level = 1;
  }
  // The numbers say which size stands for which level: a heading without one
  // takes the level of the numbered heading closest in size.
  const numbered = found.filter(item => item.level !== undefined);
  for (const item of found) {
    if (item.level === undefined) {
      const distance = other => Math.abs(sizeOf(other) - sizeOf(item));
      item.level = numbered.length
        ? numbered.reduce((best, other) => (distance(other) < distance(best) ? other : best)).level
        : sizes.indexOf(sizeOf(item)) + 1;
    }
    item.level = Math.min(item.level, 4);
  }
  return found.length > 0;
}

// --- Rewriting ------------------------------------------------------------------

function wElement(doc, name, attributes = {}) {
  const element = doc.createElementNS(NS.w, `w:${name}`);
  for (const [key, value] of Object.entries(attributes)) setWAttr(element, key, value);
  return element;
}

/** Give a paragraph new properties; page and section breaks stay. */
function setProperties(paragraph, children) {
  const doc = paragraph.ownerDocument;
  const old = firstChild(paragraph, 'pPr');
  const properties = wElement(doc, 'pPr');
  const [style, ...rest] = children;
  properties.appendChild(style);
  const pageBreak = firstChild(old, 'pageBreakBefore');
  if (pageBreak) properties.appendChild(pageBreak);
  for (const child of rest) properties.appendChild(child);
  const section = firstChild(old, 'sectPr');
  if (section) properties.appendChild(section);
  if (old) paragraph.replaceChild(properties, old);
  else paragraph.insertBefore(properties, paragraph.firstChild);
}

/**
 * Remove a paragraph whose text now stands on the cover. What the cover does
 * not take over stays: a note, a picture, the end of a section with content.
 */
function removeWording(body, paragraph) {
  const blocks = childElements(body);
  const endsSection =
    firstChild(firstChild(paragraph, 'pPr'), 'sectPr') &&
    blocks
      .slice(0, blocks.indexOf(paragraph))
      .some(node => node.localName === 'tbl' || paragraphText(node).trim());
  const holdsMore = ['drawing', 'pict', 'object', 'footnoteReference', 'endnoteReference'].some(
    name => descendants(paragraph, name).length
  );
  if (!endsSection && !holdsMore) {
    body.removeChild(paragraph);
    return;
  }
  for (const run of descendants(paragraph, 'r')) {
    if (closest(run, 'p') !== paragraph) continue;
    for (const child of childElements(run)) {
      if (['t', 'br', 'tab'].includes(child.localName)) run.removeChild(child);
    }
  }
}

const RUN_PROPERTIES_OF_HEADINGS = new Set(['rStyle', 'vertAlign', 'lang']);

function makeHeading(item, styleId, withoutNumber) {
  const doc = item.paragraph.ownerDocument;
  const properties = [wElement(doc, 'pStyle', { val: styleId })];
  const own = firstChild(firstChild(item.paragraph, 'pPr'), 'numPr');
  if (own) {
    // The author numbered this heading: that number stays.
    properties.push(own);
  } else if (withoutNumber) {
    // The number is typed: the template's own numbering would add a second one.
    const numbering = wElement(doc, 'numPr');
    numbering.appendChild(wElement(doc, 'numId', { val: 0 }));
    properties.push(numbering);
  }
  setProperties(item.paragraph, properties);
  for (const run of descendants(item.paragraph, 'r')) {
    const rPr = firstChild(run, 'rPr');
    for (const property of childElements(rPr)) {
      if (!RUN_PROPERTIES_OF_HEADINGS.has(property.localName)) rPr.removeChild(property);
    }
  }
}

/** Remove a typed bullet; false when the paragraph has none. */
function removeTypedBullet(item) {
  const properties = firstChild(item.paragraph, 'pPr');
  if (firstChild(properties, 'numPr')) return false;
  const indent = firstChild(properties, 'ind');
  const pattern =
    BULLET.test(item.text) && item.text.replace(BULLET, '')
      ? BULLET
      : Number(wAttr(indent, 'hanging')) > 0 && DASH_BULLET.test(item.text)
        ? DASH_BULLET
        : null;
  if (!pattern) return false;
  const texts = descendants(item.paragraph, 't');
  const all = texts.map(t => t.textContent).join('');
  let left = pattern.exec(all)[0].length;
  for (const t of texts) {
    const cut = Math.min(left, t.textContent.length);
    t.textContent = t.textContent.slice(cut);
    left -= cut;
    if (!left) break;
  }
  // A tab between the bullet and the text goes with the bullet.
  for (const run of descendants(item.paragraph, 'r')) {
    const tab = firstChild(run, 'tab');
    const text = childElements(run, 't')
      .map(t => t.textContent)
      .join('');
    if (tab && !text) run.removeChild(tab);
    if (text) break;
  }
  return true;
}

function previousElement(node) {
  let at = node.previousSibling;
  while (at && at.nodeType !== 1) at = at.previousSibling;
  return at;
}

/** Elements of `w:pPr` that come before `w:spacing` (schema order). */
const BEFORE_SPACING = new Set(
  (
    'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr ' +
    'shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE ' +
    'autoSpaceDN bidi adjustRightInd snapToGrid'
  ).split(' ')
);

/** Text right under a table needs a gap; the paragraph style gives none. */
function addSpaceBefore(paragraph) {
  const doc = paragraph.ownerDocument;
  let properties = firstChild(paragraph, 'pPr');
  if (!properties) {
    properties = wElement(doc, 'pPr');
    paragraph.insertBefore(properties, paragraph.firstChild);
  }
  const next = childElements(properties).find(child => !BEFORE_SPACING.has(child.localName));
  properties.insertBefore(wElement(doc, 'spacing', { before: 120 }), next || null);
}

function cleanBodyParagraph(item, bodySize) {
  const properties = firstChild(item.paragraph, 'pPr');
  // An empty paragraph is a gap: its small size is the size of the gap.
  if (!item.text) return;
  for (const name of ['spacing', 'ind', 'shd', 'contextualSpacing']) {
    // An indent belongs to a list level.
    if (name === 'ind' && firstChild(properties, 'numPr')) continue;
    const property = firstChild(properties, name);
    if (property) properties.removeChild(property);
  }
  if (previousElement(item.paragraph)?.localName === 'tbl') addSpaceBefore(item.paragraph);
  for (const rPr of descendants(item.paragraph, 'rPr')) {
    const size = Number(wAttr(firstChild(rPr, 'sz'), 'val'));
    if (!size || Math.abs(size - bodySize) > 4) continue;
    for (const name of ['sz', 'szCs']) {
      const property = firstChild(rPr, name);
      if (property) rPr.removeChild(property);
    }
  }
}

function dropFonts(root) {
  for (const fonts of descendants(root, 'rFonts')) {
    if (!KEPT_FONTS.test(wAttr(fonts, 'ascii') || wAttr(fonts, 'hAnsi') || '')) {
      fonts.parentNode.removeChild(fonts);
    }
  }
}

function unwrap(element) {
  while (element.firstChild) element.parentNode.insertBefore(element.firstChild, element);
  element.parentNode.removeChild(element);
}

/** The closest element around another one with a given local name. */
function closest(element, name) {
  let node = element.parentNode;
  while (node && node.localName !== name) node = node.parentNode;
  return node;
}

/** Remove a table row or cell, and what is left empty around it. */
function removeFromTable(element) {
  const parent = element?.parentNode;
  if (!parent) return;
  parent.removeChild(element);
  if (parent.localName === 'tr' && !firstChild(parent, 'tc')) removeFromTable(parent);
  if (parent.localName === 'tbl' && !firstChild(parent, 'tr')) removeFromTable(parent);
}

/** A paragraph whose end was deleted goes on in the next one. */
function joinWithNext(paragraph) {
  const properties = firstChild(paragraph, 'pPr');
  if (!paragraph.parentNode || firstChild(properties, 'sectPr')) return;
  let next = paragraph.nextSibling;
  while (next && next.nodeType !== 1) next = next.nextSibling;
  const rest = childElements(paragraph).filter(child => child !== properties);
  if (next?.localName === 'p') {
    const before =
      firstChild(next, 'pPr')?.nextSibling || (firstChild(next, 'pPr') ? null : next.firstChild);
    for (const child of rest) next.insertBefore(child, before);
  } else if (rest.length || !next) return;
  paragraph.parentNode.removeChild(paragraph);
}

/** Accept tracked changes and remove comments. Says what was there. */
function acceptChanges(root) {
  let changes = 0;
  let comments = 0;
  const joined = [];
  for (const element of descendants(root)) {
    if (element.namespaceURI !== NS.w || !element.parentNode) continue;
    const name = element.localName;
    if (name === 'del' || name === 'moveFrom') {
      changes += 1;
      const parent = element.parentNode;
      // In the properties of a row or a paragraph mark it stands for the row or the mark itself.
      if (parent.localName === 'trPr') removeFromTable(closest(element, 'tr'));
      else if (parent.localName === 'rPr' && parent.parentNode?.localName === 'pPr') {
        joined.push(closest(element, 'p'));
      }
      parent.removeChild(element);
    } else if (name === 'cellDel') {
      changes += 1;
      removeFromTable(closest(element, 'tc'));
    } else if (name === 'ins' || name === 'moveTo') {
      changes += 1;
      unwrap(element);
    } else if (CHANGE_MARK.test(name)) {
      element.parentNode.removeChild(element);
    } else if (/^comment(RangeStart|RangeEnd|Reference)$/.test(name)) {
      if (name === 'commentReference') comments += 1;
      element.parentNode.removeChild(element);
    } else if (name === 'dataBinding') element.parentNode.removeChild(element);
  }
  joined.forEach(joinWithNext);
  return { changes, comments };
}

/**
 * The body-level nodes of the document's own table of contents (a `TOC` field or Word's block).
 *
 * @param {Element} body
 * @param {boolean} [figures] - Lists of figures and tables too: they are `TOC` fields with `\c` or `\a`.
 */
export function tableOfContents(body, figures = false) {
  const nodes = [];
  let instruction = '';
  let depth = 0;
  let tocDepth = 0;
  for (const child of childElements(body)) {
    if (
      child.localName === 'sdt' &&
      descendants(child, 'docPartGallery').some(g => wAttr(g, 'val') === 'Table of Contents')
    ) {
      nodes.push(child);
      continue;
    }
    let inside = tocDepth > 0;
    for (const element of descendants(child)) {
      if (element.localName === 'fldChar') {
        const type = wAttr(element, 'fldCharType');
        if (type === 'begin') {
          depth += 1;
          instruction = '';
        } else if (
          !tocDepth &&
          /^\s*TOC\s/.test(instruction) &&
          (figures || !/\\[ac]\b/i.test(instruction))
        ) {
          tocDepth = depth;
          inside = true;
        }
        if (type !== 'begin') instruction = '';
        if (type === 'end') {
          if (depth === tocDepth) tocDepth = 0;
          depth -= 1;
        }
      } else if (element.localName === 'instrText') instruction += element.textContent;
    }
    if (inside && !firstChild(firstChild(child, 'pPr'), 'sectPr')) nodes.push(child);
  }
  return nodes;
}

/** Remove the document's own table of contents, and the heading right above it. */
function removeContents(body, nodes) {
  const blocks = childElements(body);
  const heading = blocks
    .slice(0, blocks.indexOf(nodes[0]))
    .findLast(node => node.localName !== 'p' || paragraphText(node).trim());
  if (
    heading?.localName === 'p' &&
    CONTENTS_HEADING.test(paragraphText(heading).trim()) &&
    !descendants(heading, 'sectPr').length
  ) {
    body.removeChild(heading);
  }
  for (const node of nodes) body.removeChild(node);
}

// --- Fitting the page -------------------------------------------------------------

function contentWidthOf(sectPr) {
  const size = firstChild(sectPr, 'pgSz');
  const margin = firstChild(sectPr, 'pgMar');
  const number = (element, name, fallback) => Number(wAttr(element, name) ?? fallback) || 0;
  return number(size, 'w', 11906) - number(margin, 'left', 1417) - number(margin, 'right', 1417);
}

function scaleTwips(element, name, factor) {
  const value = Number(wAttr(element, name));
  if (value) setWAttr(element, name, Math.max(1, Math.round(value * factor)));
}

/** Fit a table to the page, keeping the proportions of its columns. */
function fitTable(table, from, to) {
  const properties = firstChild(table, 'tblPr');
  const columns = childElements(firstChild(table, 'tblGrid'), 'gridCol');
  const width = columns.reduce((sum, column) => sum + (Number(wAttr(column, 'w')) || 0), 0);
  if (!width) return;
  // A table as wide as the text stays so; a narrower one only shrinks.
  const factor = width > from * 0.9 ? to / width : Math.min(1, to / width);
  const indent = firstChild(properties, 'tblInd');
  if (indent && width > from * 0.9) properties.removeChild(indent);
  for (const column of descendants(table, 'gridCol')) scaleTwips(column, 'w', factor);
  for (const name of ['tblW', 'tcW']) {
    for (const element of descendants(table, name)) {
      if (wAttr(element, 'type') === 'dxa') scaleTwips(element, 'w', factor);
    }
  }
}

function fitPictures(node, to) {
  for (const drawing of descendants(node, 'drawing')) {
    // A floating picture is placed on the page, not in the text: it may be wider.
    if (firstChild(drawing, 'anchor')) continue;
    const extent = descendants(drawing, 'extent')[0];
    const width = Number(extent?.getAttribute('cx'));
    const factor = (to * EMU_PER_TWIP) / width;
    if (!width || factor >= 1) continue;
    // What is inside a group follows the size of the group. A canvas has none: it stays as wide as it is.
    const shape = childElements(descendants(drawing, 'graphicData')[0])[0];
    if (shape?.localName === 'wpc') continue;
    const properties = firstChild(shape, 'spPr') || firstChild(shape, 'grpSpPr');
    const own = firstChild(firstChild(properties, 'xfrm'), 'ext');
    for (const element of own ? [extent, own] : [extent]) {
      for (const name of ['cx', 'cy']) {
        const value = Number(element.getAttribute(name));
        if (value) element.setAttribute(name, String(Math.round(value * factor)));
      }
    }
  }
}

/** Repeat a table's header row on every page: a first row that is filled dark. */
function repeatHeaderRow(table) {
  const rows = childElements(table, 'tr');
  if (rows.length < 3) return;
  const dark = childElements(rows[0], 'tc').every(cell => {
    const fill = wAttr(firstChild(firstChild(cell, 'tcPr'), 'shd'), 'fill');
    return isHex(fill) && hslOf(fill).l < 0.5;
  });
  let properties = firstChild(rows[0], 'trPr');
  if (!dark || firstChild(properties, 'tblHeader')) return;
  if (!properties) {
    properties = wElement(table.ownerDocument, 'trPr');
    const exception = firstChild(rows[0], 'tblPrEx');
    rows[0].insertBefore(properties, exception ? exception.nextSibling : rows[0].firstChild);
  }
  properties.appendChild(wElement(table.ownerDocument, 'tblHeader'));
}

// --- Styles and numbering of the document --------------------------------------------

const HEADING_SIZES = [32, 26, 24, 22];

/** Make sure the document has a style, so that it can be mapped to the template's. */
function ensureStyle(stylesDoc, name, id, extra) {
  const existing = childElements(stylesDoc.documentElement, 'style').find(
    style => (wAttr(firstChild(style, 'name'), 'val') || '').toLowerCase() === name
  );
  if (existing) return wAttr(existing, 'styleId');
  const xml =
    `<w:style xmlns:w="${NS.w}" w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>` +
    `<w:qFormat/>${extra}</w:style>`;
  const style = parseXml(xml, 'style').documentElement;
  stylesDoc.documentElement.appendChild(stylesDoc.importNode(style, true));
  return id;
}

function headingStyle(stylesDoc, level) {
  return ensureStyle(
    stylesDoc,
    `heading ${level}`,
    `Heading${level}`,
    `<w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>` +
      `<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:b/><w:color w:val="1F3864"/><w:sz w:val="${HEADING_SIZES[level - 1] || HEADING_SIZES.at(-1)}"/></w:rPr>`
  );
}

/** Add a bullet list to the document's numbering and give its id. */
async function addBulletList(zip, mainPart, rels, colour) {
  const rel = rels.find(r => r.type === REL_TYPES.numbering);
  const partPath = rel ? resolveTarget(mainPart, rel.target) : 'word/numbering.xml';
  const doc =
    (rel && (await readXmlPart(zip, partPath))) ||
    parseXml(`<w:numbering xmlns:w="${NS.w}"/>`, 'numbering');
  const root = doc.documentElement;
  const abstractId = maxIdOf(childElements(root, 'abstractNum'), 'abstractNumId') + 1;
  const id = maxIdOf(childElements(root, 'num'), 'numId') + 1;
  const parts = parseXml(
    `<w:numbering xmlns:w="${NS.w}"><w:abstractNum w:abstractNumId="${abstractId}">` +
      '<w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
      '<w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>' +
      '<w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr>' +
      `<w:rPr><w:color w:val="${colour}"/></w:rPr></w:lvl></w:abstractNum>` +
      `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/></w:num></w:numbering>`,
    'numbering'
  ).documentElement;
  const abstract = doc.importNode(firstChild(parts, 'abstractNum'), true);
  root.insertBefore(abstract, firstChild(root, 'num') || null);
  const lastNum = childElements(root, 'num').at(-1);
  root.insertBefore(
    doc.importNode(firstChild(parts, 'num'), true),
    lastNum ? lastNum.nextSibling : null
  );
  writeXmlPart(zip, partPath, doc);
  if (!rel) {
    rels.push({
      id: nextRelId(rels),
      type: REL_TYPES.numbering,
      target: relativeTarget(mainPart, partPath)
    });
    writeRels(zip, mainPart, rels);
    const types = await ContentTypes.read(zip);
    types.setOverride(partPath, NUMBERING_TYPE);
    types.write(zip);
  }
  return id;
}

/** The text in the document's own headers and footers, which the template's replace. */
async function pageTexts(zip, mainPart) {
  const texts = new Set();
  for (const part of await headerFooterParts(zip, mainPart)) {
    const doc = await readXmlPart(zip, part);
    const text = descendants(doc?.documentElement, 'p')
      .map(paragraphText)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) texts.add(text);
  }
  return [...texts];
}

/** The paragraphs of a body outside tables, with their text and runs. */
function paragraphItems(body, reader, without = []) {
  return childElements(body, 'p')
    .filter(paragraph => !without.includes(paragraph))
    .map(paragraph => ({
      paragraph,
      text: paragraphText(paragraph).trim(),
      runs: textRuns(paragraph, reader)
    }));
}

/** The heading paragraphs of a document (its title, too), real ones or recognised by their look. */
export function headingsOf(body, stylesDoc) {
  const reader = styleReader(stylesDoc);
  const items = paragraphItems(body, reader, tableOfContents(body));
  findHeadings(items, reader);
  return new Set(items.filter(item => item.level !== undefined).map(item => item.paragraph));
}

/**
 * How a document that is formatted by hand looks, so that new content can look
 * the same: the properties of its running text and of each heading level.
 * A document that uses heading styles gives nothing: new content takes its styles.
 *
 * @param {Element} body
 * @param {Document} [stylesDoc]
 * @returns {{ headings: Map<number, { paragraph: Element|null, run: Element }>, text: { run: Element }|null, colour: string|null }}
 */
export function lookOf(body, stylesDoc) {
  const reader = styleReader(stylesDoc);
  const items = paragraphItems(body, reader);
  const headings = new Map();
  const look = { headings, text: null, colour: null };
  if (!findHeadings(items, reader)) return look;
  const formatOf = ({ paragraph, runs }) => {
    const run = firstChild(runs[0].run, 'rPr');
    return run && { paragraph: firstChild(paragraph, 'pPr'), run };
  };
  for (const item of items) {
    const format = item.level > 0 && !headings.has(item.level) && formatOf(item);
    if (format) headings.set(item.level, format);
  }
  const bodySize = bodySizeOf(items);
  const text = items.find(
    item =>
      item.level === undefined &&
      item.text.length > 60 &&
      !item.runs[0].bold &&
      item.runs[0].size === bodySize
  );
  look.text = (text && formatOf(text)) || null;
  const colour = wAttr(firstChild(headings.get(1)?.run, 'color'), 'val');
  if (isHex(colour) && hslOf(colour).l < 0.6) look.colour = colour.toUpperCase();
  return look;
}

/**
 * Turn a document formatted by hand into content for a template.
 *
 * @param {Buffer} source - The `.docx` to restyle.
 * @param {Object} options
 * @param {{ contentWidth: number, height: number, margins: Object }} options.setup - The
 *   template's page (`readWordTemplateLayout`).
 * @param {string} options.primary - The company's main colour (hex, no `#`).
 * @param {string} options.accent - Its second colour (hex, no `#`).
 * @param {boolean} [options.titleOnCover] - The template prints the title: it leaves the text.
 * @param {boolean} [options.subtitleOnCover] - The same for the line under the title.
 * @param {boolean} [options.tocInTemplate] - The template has a table of contents: the
 *   document's own goes.
 * @returns {Promise<{ buffer: Buffer, title: string, subtitle: string, typedContents: boolean, meta: Object, warnings: string[] }>}
 */
export async function normalizeForTemplate(source, options) {
  const zip = await openPackage(source);
  const mainPart = await mainPartOf(zip);
  const rels = await readRels(zip, mainPart);
  const doc = await readXmlPart(zip, mainPart);
  const body = doc && bodyOf(doc);
  if (!body) throw new Error('The file is not a Word document.');
  const warnings = [];

  let styles = await stylesOf(zip, mainPart);
  if (!styles) {
    styles = {
      partPath: 'word/styles.xml',
      doc: parseXml(`<w:styles xmlns:w="${NS.w}"/>`, 'styles')
    };
    rels.push({
      id: nextRelId(rels),
      type: REL_TYPES.styles,
      target: relativeTarget(mainPart, styles.partPath)
    });
    writeRels(zip, mainPart, rels);
  }

  let { changes, comments } = acceptChanges(body);
  // Notes are parts of their own: deleted text in them must not travel along either.
  for (const { type, target } of rels) {
    if (type !== `${NS.r}/footnotes` && type !== `${NS.r}/endnotes`) continue;
    const partPath = resolveTarget(mainPart, target);
    const notes = await readXmlPart(zip, partPath);
    if (!notes) continue;
    const inNotes = acceptChanges(notes.documentElement);
    changes += inNotes.changes;
    comments += inNotes.comments;
    writeXmlPart(zip, partPath, notes);
  }
  if (changes) warnings.push('The document had tracked changes: they were accepted.');
  if (comments) warnings.push(`${comments} comment(s) were removed.`);
  const ownToc = tableOfContents(body);
  const replacesToc = Boolean(options.tocInTemplate && ownToc.length);
  if (replacesToc) removeContents(body, ownToc);

  // Structure: paragraphs outside tables.
  const reader = styleReader(styles.doc);
  const items = paragraphItems(body, reader, ownToc);
  const guessed = findHeadings(items, reader);
  const bodySize = bodySizeOf(items.filter(item => item.level === undefined));
  const headings = items.filter(item => item.level > 0);
  const typedContents = !replacesToc && headings.some(item => CONTENTS_HEADING.test(item.text));
  const numberTyped = headings.some(
    item => DECIMAL_NUMBER.test(item.text) || /^(§|\d{1,2}\.?\s)/.test(item.text)
  );

  // The title, and a short line in another style right under it.
  const titleItem = items.find(item => item.level === 0);
  const title = titleItem?.text || '';
  let subtitle = '';
  if (titleItem) {
    const next = items[items.indexOf(titleItem) + 1];
    const isSubtitle =
      next?.text &&
      next.level === undefined &&
      next.text.length <= 200 &&
      titleItem.paragraph.nextSibling === next.paragraph &&
      (reader.nameOf(styleIdOf(next.paragraph)) === 'subtitle' ||
        next.runs.every(run => run.italic || run.size > bodySize + 2));
    if (options.titleOnCover) {
      removeWording(body, titleItem.paragraph);
      items.splice(items.indexOf(titleItem), 1);
      if (isSubtitle) {
        subtitle = next.text;
        if (options.subtitleOnCover) {
          removeWording(body, next.paragraph);
          items.splice(items.indexOf(next), 1);
        }
      }
    } else {
      makeHeading(
        titleItem,
        ensureStyle(styles.doc, 'title', 'Title', '<w:rPr><w:b/><w:sz w:val="48"/></w:rPr>'),
        false
      );
    }
  }

  for (const item of headings) {
    makeHeading(item, headingStyle(styles.doc, item.level), numberTyped);
  }
  let listId = null;
  let listItems = 0;
  for (const item of items) {
    if (item.level !== undefined) continue;
    if (removeTypedBullet(item)) {
      listId ??= await addBulletList(zip, mainPart, rels, options.primary);
      const listStyle = ensureStyle(styles.doc, 'list paragraph', 'ListParagraph', '');
      const numbering = wElement(doc, 'numPr');
      numbering.appendChild(wElement(doc, 'ilvl', { val: 0 }));
      numbering.appendChild(wElement(doc, 'numId', { val: listId }));
      setProperties(item.paragraph, [wElement(doc, 'pStyle', { val: listStyle }), numbering]);
      listItems += 1;
    }
    cleanBodyParagraph(item, bodySize);
  }

  // Look: fonts and colours.
  const roots = [body, styles.doc.documentElement];
  const hue = mainHueOf(roots.slice(0, 1)) ?? mainHueOf(roots.slice(1));
  const colours = colourMapper(hue, options.primary, options.accent);
  for (const root of roots) {
    resolveAccentColours(root);
    dropFonts(root);
    mapColours(root, colours);
  }

  // Page: every section's tables and pictures on the template's page.
  const { setup } = options;
  const long = Math.max(setup.width, setup.height);
  const short = Math.min(setup.width, setup.height);
  const targetOf = section =>
    (section && isLandscape(section) ? long : short) - setup.margins.left - setup.margins.right;
  let pending = [];
  let tables = 0;
  const closeSection = section => {
    const from = contentWidthOf(section);
    const to = targetOf(section);
    for (const node of pending) {
      if (node.localName === 'tbl') {
        fitTable(node, from, to);
        repeatHeaderRow(node);
        tables += 1;
      }
      fitPictures(node, to);
    }
    pending = [];
  };
  for (const child of childElements(body)) {
    const section =
      child.localName === 'sectPr' ? child : firstChild(firstChild(child, 'pPr'), 'sectPr');
    if (child.localName !== 'sectPr') pending.push(child);
    if (section) closeSection(section);
  }
  if (pending.length) closeSection(lastSectPr(body));
  flowPages(body, headings, {
    isContents: text => CONTENTS_HEADING.test(text),
    areaOf: section => ({
      width: targetOf(section),
      height:
        (section && isLandscape(section) ? short : long) - setup.margins.top - setup.margins.bottom
    })
  });

  if (options.titleOnCover && !title) {
    warnings.push(
      "No title was found in the document, so the template's cover shows the given title or the file name. If the document has a cover page of its own, it now follows the template's cover: tell the user."
    );
  }
  const lost = await pageTexts(zip, mainPart);
  if (lost.length) {
    warnings.push(
      `The document's own headers and footers were replaced by the template's. Their text is no longer in the document; tell the user: ${lost
        .slice(0, 6)
        .map(text => `"${text.slice(0, 160)}"`)
        .join('; ')}.`
    );
  }
  if (guessed) {
    warnings.push(
      'The document had no Word headings, so they were recognised by their look. Ask the user to check the headings.'
    );
  }

  writeXmlPart(zip, styles.partPath, styles.doc);
  writeXmlPart(zip, mainPart, doc);
  return {
    buffer: await writePackage(zip),
    title,
    subtitle,
    typedContents,
    meta: { headings: headings.length, listItems, tables },
    warnings
  };
}
