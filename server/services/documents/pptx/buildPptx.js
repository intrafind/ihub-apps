// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Lexer } from 'marked';
import {
  ContentTypes,
  IMAGE_CONTENT_TYPES,
  INVALID_XML_CHARS,
  NS,
  REL_TYPES,
  childElements,
  descendants,
  firstChild,
  nextRelId,
  readRels,
  relativeTarget,
  relsPathOf,
  removeUnreachableParts,
  resolveTarget,
  setCoreProperties,
  writePackage,
  writeRels,
  writeXmlPart,
  xmlEscape
} from '../ooxml/opcPackage.js';
import { checkImageDataUri, imagePixelSize, LIMITS } from '../pdf/validators.js';
import { addNotesMaster, NOTES_MASTER_TYPE, THEME_TYPE } from './baseTemplate.js';
import { drawShapes, placeShapes, sanitizeShapes } from './canvas.js';
import { renderCharts, sanitizeChart } from './charts.js';
import { deckWarnings } from './deckChecks.js';
import { DIAGRAMS, diagramShapes, sanitizeDiagram } from './diagrams.js';
import { iconName, similarIcons } from './icons.js';
import {
  CONVENTIONAL_SLOTS,
  chooseLayoutForSlots,
  chooseLayouts,
  contentPlaceholders,
  layoutSlotIds,
  loadPresentationTemplate,
  namedLayoutKind,
  slotPlaceholder,
  subtitleLine,
  subtitleStrip,
  titlePlaceholder
} from './pptxTemplate.js';
import { MAX_SLOTS, SLOT_ID_PATTERN } from './slotIds.js';
import {
  HEADING_BAND,
  bannerFit,
  bannerShapes,
  bannersHeight,
  calloutShapes,
  cardGrid,
  cardShapes,
  cardsHeight,
  chevronShape,
  headingShape,
  kickerCapacity,
  kickerShape,
  sourceShape,
  splitShapes,
  stepShapes,
  stepsHeight,
  toneStyles
} from './pptxShapes.js';
import { slideStyles, toneName, toneOfItem } from '../../../../shared/slideTones.js';
import {
  EMU_PER_INCH,
  GROUP_PROPS,
  inlineRuns,
  PML_NAMESPACES,
  XML_HEAD,
  markdownToSlideText,
  metricCards,
  paragraphsXml,
  pictureShape,
  placeholderShape,
  tableFrame,
  textBoxShape,
  textLength,
  wrappedLines
} from './pptxXml.js';

/**
 * Build a presentation by filling a template with slides.
 *
 * Every slide uses one of the template's layouts (title, section, content,
 * two columns, title only, blank) and puts its title and text into the
 * layout's own placeholders, so fonts, sizes, colours, bullets, logos and
 * backgrounds come from the template. Tables, pictures and charts are placed
 * in the layout's content area. Slides the template file itself contained
 * (a sample deck) are removed.
 *
 * @typedef {Object} SlideSpec
 * @property {string} [layout] - `title`, `section`, `content`, `two-column`,
 *   `title-only`, `blank`.
 * @property {string} [title]
 * @property {Object<string, string>} [slots] - Text by slot id (`kicker`, `lead` …) for the
 *   text slots the template's layouts have besides title and content. A slot the layout of
 *   the slide does not have is left out, or becomes the first paragraph of the text, as the
 *   slot's `ifMissing` says.
 * @property {string} [footer] - Text of the footer strip of a title slide (and, on other
 *   slides, in place of the deck's footer).
 * @property {string} [subtitle] - Title and section slides.
 * @property {string} [text] - Markdown: paragraphs, bullet and numbered lists.
 * @property {Object} [table] - `{ header: string[], rows: string[][], align?: string[], highlight?: string }`.
 * @property {Array<Object>} [rows] - Rows of parts below the lead: each a block, or
 *   `{ columns: [block, …], height, arrows }` with a `width` per column.
 * @property {Object} [chart] - See `charts.js`.
 * @property {Object|string} [image] - A `data:` URI or `{ data, caption }`.
 * @property {Object} [left] - Two-column slides: `{ heading, text, table, chart, image }`.
 * @property {Object} [right]
 * @property {string} [notes] - Speaker notes.
 */

const SLIDE_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const NOTES_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml';
const CHART_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PRESENTATION_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
const PRESENTATION = 'ppt/presentation.xml';

export const DECK_LIMITS = Object.freeze({
  maxSlides: 60,
  maxTableRows: 30,
  maxTableColumns: 12,
  maxCellChars: 300,
  maxTitleChars: 300,
  maxSlotChars: 300,
  maxTextChars: 8000
});

const LAYOUT_ALIASES = {
  title: 'title',
  cover: 'title',
  section: 'section',
  content: 'content',
  'two-column': 'twoColumn',
  twocolumn: 'twoColumn',
  two_column: 'twoColumn',
  comparison: 'twoColumn',
  'title-only': 'titleOnly',
  titleonly: 'titleOnly',
  blank: 'blank'
};

function text(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function sanitizeTable(table, warnings, slideNumber) {
  if (!table || typeof table !== 'object') return null;
  const header = (Array.isArray(table.header) ? table.header : [])
    .slice(0, DECK_LIMITS.maxTableColumns)
    .map(cell => text(String(cell ?? ''), DECK_LIMITS.maxCellChars));
  const rows = (Array.isArray(table.rows) ? table.rows : [])
    .filter(Array.isArray)
    .map(row =>
      header.map((_, i) =>
        text(
          row[i] === undefined || row[i] === null ? '' : String(row[i]),
          DECK_LIMITS.maxCellChars
        )
      )
    );
  if (!header.length) return null;
  if (rows.length > DECK_LIMITS.maxTableRows) {
    warnings.push(
      `Slide ${slideNumber}: the table was cut to ${DECK_LIMITS.maxTableRows} rows. Split long tables over several slides.`
    );
  }
  return {
    header,
    rows: rows.slice(0, DECK_LIMITS.maxTableRows),
    align: Array.isArray(table.align) ? table.align.slice(0, header.length).map(String) : [],
    highlight: text(table.highlight, DECK_LIMITS.maxCellChars)
  };
}

function sanitizeImage(image, ctx, slideNumber) {
  const src = typeof image === 'string' ? image : image?.data || image?.src;
  if (!src) return null;
  const check = checkImageDataUri(src);
  if (!check.ok) {
    ctx.warnings.push(`Slide ${slideNumber}: an image was skipped (${check.reason}).`);
    return null;
  }
  ctx.imageBytes += check.bytes;
  if (ctx.imageBytes > LIMITS.maxTotalImageBytes) {
    ctx.warnings.push(`Slide ${slideNumber}: images beyond the 15 MB budget were skipped.`);
    return null;
  }
  return {
    dataUri: check.dataUri,
    caption: typeof image === 'object' ? text(image.caption, 300) : '',
    pixels: imagePixelSize(check.dataUri) || { width: 800, height: 600 }
  };
}

function sanitizeMetrics(metrics) {
  if (!Array.isArray(metrics)) return null;
  const clean = (val, max) =>
    typeof val === 'string' || typeof val === 'number'
      ? String(val).replace(INVALID_XML_CHARS, '').trim().slice(0, max)
      : '';
  const items = metrics
    .filter(m => m && typeof m === 'object')
    .map(m => ({
      value: clean(m.value, 40),
      label: clean(m.label, 80),
      note: clean(m.note ?? m.change ?? m.subtitle, 100),
      tone: toneOf(m, null)
    }))
    .filter(m => m.value && m.label)
    .slice(0, 4);
  return items.length ? items : null;
}

/** Text by slot id: valid ids with text, at most {@link MAX_SLOTS}. */
function sanitizeSlots(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [id, raw] of Object.entries(value).slice(0, MAX_SLOTS)) {
    if (!SLOT_ID_PATTERN.test(id) || typeof raw !== 'string') continue;
    const clean = raw.replace(INVALID_XML_CHARS, '').trim().slice(0, DECK_LIMITS.maxSlotChars);
    if (clean) out[id] = clean;
  }
  return out;
}

/** Most items of each structured element a slide shows; more are cut, with a warning. */
export const ELEMENT_LIMITS = Object.freeze({ cards: 6, steps: 6, callout: 2, split: 4 });

/** The fields of a slide and of a column (`left`, `right`) the tool reads. */
const BLOCK_FIELDS = [
  'heading',
  'text',
  'markdown',
  'metrics',
  'table',
  'chart',
  'image',
  'cards',
  'steps',
  'callout',
  'split',
  'source',
  'shapes',
  ...DIAGRAMS
];
const SLIDE_FIELDS = new Set([
  ...BLOCK_FIELDS,
  'rows',
  'layout',
  'title',
  'slots',
  'footer',
  'subtitle',
  'left',
  'right',
  'notes'
]);
const COLUMN_FIELDS = new Set(BLOCK_FIELDS);
/** The fields of a part of a row: a column's, its share of the width and its heading's colour. */
const CELL_FIELDS = new Set([...BLOCK_FIELDS, 'width', 'tone']);
/** Most rows of a slide, and most columns of a row. */
export const ROW_LIMITS = Object.freeze({ rows: 4, columns: 4 });

/**
 * Markdown from the model: a string, or a list of lines (each one a bullet
 * unless it is a list item already).
 */
function markdownOf(value) {
  // Models sometimes escape line breaks twice; a literal "\\n" in slide text is never meant.
  if (typeof value === 'string') return value.replace(/\\n/g, '\n');
  if (!Array.isArray(value) || !value.every(line => typeof line === 'string')) return '';
  return value.map(line => (/^\s*([-*+]|\d+[.)])\s/.test(line) ? line : `- ${line}`)).join('\n');
}

function toneOf(item, fallback) {
  const tone = toneOfItem(item);
  if (tone) return tone;
  if (item.highlight === true || item.current === true) return 'accent';
  return fallback;
}

/** Cards, steps or callouts: a list of boxes (a single object is a list of one). */
function sanitizeBoxes(value, field, { defaultTone, warn }) {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : null;
  if (!list) return null;
  const items = list
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => ({
      number: text(typeof item.number === 'number' ? String(item.number) : item.number, 12),
      label: text(item.label ?? item.kicker, 80),
      title: text(item.title ?? item.heading, 160),
      text: text(markdownOf(item.text ?? item.body ?? item.description), 800),
      tone: toneOf(item, defaultTone),
      ...(item.highlight === true || item.current === true ? { highlight: true } : {}),
      ...(item.icon ? { icon: boxIcon(item.icon, warn) } : {})
    }))
    .filter(item => item.number || item.label || item.title || item.text);
  const max = ELEMENT_LIMITS[field];
  if (items.length > max) {
    warn(`only the first ${max} ${field === 'callout' ? 'callouts' : field} were kept`);
  }
  return items.length ? items.slice(0, max) : null;
}

/** The icon of a card, step or callout, or nothing (with a warning for a name that is no icon). */
function boxIcon(value, warn) {
  if (value === undefined || value === null || value === '') return null;
  const name = iconName(value);
  if (!name) {
    const similar = similarIcons(String(value));
    warn(
      `"${text(String(value), 40)}" is not an icon and was left out${similar.length ? ` (similar: ${similar.join(', ')})` : ''}`
    );
  }
  return name;
}

/** The parts of a split bar; a part without a share takes the number in its value, else an equal one. */
function sanitizeSplit(value, warn) {
  if (!Array.isArray(value)) return null;
  const defaults = ['dark', 'accent', 'light', 'light'];
  const parts = value
    .filter(part => part && typeof part === 'object')
    .map((part, index) => {
      const fromValue = Number.parseFloat(
        String(part.value ?? '')
          .replace(/[^\d.,-]/g, '')
          .replace(',', '.')
      );
      const share = Number(part.share);
      return {
        value: text(typeof part.value === 'number' ? String(part.value) : part.value, 40),
        label: text(part.label, 120),
        share: Number.isFinite(share) && share > 0 ? share : fromValue > 0 ? fromValue : 0,
        tone: toneOf(part, defaults[index] || 'light')
      };
    })
    .filter(part => part.value || part.label);
  if (parts.length > ELEMENT_LIMITS.split)
    warn(`only the first ${ELEMENT_LIMITS.split} parts of "split" were kept`);
  const kept = parts.slice(0, ELEMENT_LIMITS.split);
  if (kept.length < 2) return null;
  if (kept.some(part => !part.share)) for (const part of kept) part.share = 1;
  return kept;
}

/** `column`: `left` or `right`, or the name of a part of a row ("row 1, column 2"). */
const where = (slideNumber, column) => {
  if (!column) return `Slide ${slideNumber}`;
  return `Slide ${slideNumber}, ${column.startsWith('row') ? column : `${column} column`}`;
};

/**
 * The content of a slide or a column, with a warning for every field that
 * could not be read: a field the slides do not have, or one in a form the
 * tool cannot use. Nothing the model sent disappears without a word.
 */
function sanitizeBlock(block, ctx, slideNumber, column = null) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
  const place = where(slideNumber, column);
  const cell = Boolean(column?.startsWith('row'));
  const known = cell ? CELL_FIELDS : column ? COLUMN_FIELDS : SLIDE_FIELDS;
  const unknown = Object.keys(block).filter(key => !known.has(key));
  if (unknown.length) {
    ctx.warnings.push(
      `${place}: ${unknown.map(key => `"${key}"`).join(', ')} ${unknown.length === 1 ? 'is not a field' : 'are not fields'} of ${column ? 'a column' : 'a slide'} and ${unknown.length === 1 ? 'was' : 'were'} left out. ${column ? 'Column' : 'Slide'} fields: ${[...known].join(', ')}.`
    );
  }
  const warn = message => ctx.warnings.push(`${place}: ${message}.`);
  const rawText = block.text ?? block.markdown;
  const result = {
    heading: text(block.heading, DECK_LIMITS.maxTitleChars),
    text: text(markdownOf(rawText), DECK_LIMITS.maxTextChars),
    metrics: sanitizeMetrics(block.metrics),
    table: sanitizeTable(block.table, ctx.warnings, slideNumber),
    chart: sanitizeChart(block.chart, ctx.warnings),
    image: sanitizeImage(block.image, ctx, slideNumber),
    cards: sanitizeBoxes(block.cards, 'cards', { defaultTone: 'light', warn }),
    steps: sanitizeBoxes(block.steps, 'steps', { defaultTone: 'light', warn }),
    callout: sanitizeBoxes(block.callout, 'callout', { defaultTone: 'dark', warn }),
    split: sanitizeSplit(block.split, warn),
    source: text(block.source, 300),
    shapes: sanitizeShapes(block.shapes, warn),
    diagram: null
  };
  const diagrams = DIAGRAMS.filter(kind => block[kind] !== undefined && block[kind] !== null);
  for (const kind of diagrams) {
    const data = sanitizeDiagram(kind, block[kind], warn);
    if (!data) continue;
    if (result.diagram) {
      warn(`only one diagram fits a ${column ? 'column' : 'slide'}; "${kind}" was left out`);
      continue;
    }
    result.diagram = { kind, data };
  }
  // Pictures of the canvas count against the deck's budget for images.
  if (result.shapes) {
    result.shapes = result.shapes.filter(shape => {
      if (!shape.image) return true;
      ctx.imageBytes += shape.image.bytes;
      if (ctx.imageBytes <= LIMITS.maxTotalImageBytes) return true;
      warn('images beyond the 15 MB budget were skipped');
      return false;
    });
    if (!result.shapes.length) result.shapes = null;
  }
  // A field that was sent but could not be used (an image is reported where it is checked).
  const unread = [
    'metrics',
    'table',
    'chart',
    'cards',
    'steps',
    'callout',
    'split',
    'shapes'
  ].filter(key => block[key] !== undefined && block[key] !== null && !result[key]);
  if (rawText !== undefined && rawText !== null && rawText !== '' && !result.text)
    unread.unshift('text');
  if (unread.length) {
    warn(
      `${unread.map(key => `"${key}"`).join(', ')} could not be read and ${unread.length === 1 ? 'was' : 'were'} left out (see the slide fields in the tool description)`
    );
  }
  return result;
}

const positive = value =>
  Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : null;

/**
 * The rows of a slide: `[{ columns: [block…], height, arrows }]`. A row given
 * as a plain block is a row of one column; a list of blocks is a row of
 * several.
 */
function sanitizeRows(value, ctx, slideNumber) {
  if (value === undefined || value === null) return null;
  const warn = message => ctx.warnings.push(`Slide ${slideNumber}: ${message}.`);
  if (!Array.isArray(value)) {
    warn('"rows" must be a list of rows, each {"columns": [ … ]}; it was left out');
    return null;
  }
  if (value.length > ROW_LIMITS.rows) warn(`only the first ${ROW_LIMITS.rows} rows were kept`);
  const rows = value.slice(0, ROW_LIMITS.rows).map((row, r) => {
    const cells = Array.isArray(row) ? row : Array.isArray(row?.columns) ? row.columns : [row];
    if (cells.length > ROW_LIMITS.columns) {
      warn(`only the first ${ROW_LIMITS.columns} columns of row ${r + 1} were kept`);
    }
    const columns = cells.slice(0, ROW_LIMITS.columns).map((cell, c) => {
      const source = typeof cell === 'string' ? { text: cell } : { ...cell };
      if (cells[0] === row) {
        delete source.height;
        delete source.arrows;
      }
      const block = sanitizeBlock(source, ctx, slideNumber, `row ${r + 1}, column ${c + 1}`);
      if (!hasContent(block) && !block?.source) return null;
      return { ...block, width: positive(source.width) || 1, tone: toneName(source.tone) };
    });
    return {
      columns: columns.filter(Boolean),
      height: positive(row?.height),
      arrows: row?.arrows === true
    };
  });
  const kept = rows.filter(row => row.columns.length);
  if (!kept.length) {
    warn('"rows" has no content the slide can show; it was left out');
    return null;
  }
  return kept;
}

const BODY_FIELDS = [
  'text',
  'metrics',
  'table',
  'chart',
  'image',
  'cards',
  'steps',
  'callout',
  'split',
  'shapes',
  'diagram',
  'rows'
];

/** The fields of a slide's own content that are set, but for those named. */
function droppedFields(slide, except = []) {
  const fields = BLOCK_FIELDS.filter(
    field => !DIAGRAMS.includes(field) && !except.includes(field) && slide[field]
  );
  if (slide.rows && !except.includes('rows')) fields.push('rows');
  return slide.diagram && !except.includes('diagram') ? [...fields, slide.diagram.kind] : fields;
}

/** Whether a sanitized block shows anything. */
function hasContent(block) {
  return Boolean(block && BODY_FIELDS.some(key => block[key]));
}

/**
 * Check and normalise the slides from the model.
 *
 * @param {Array} slides
 * @param {Object} ctx - `warnings`, `imageBytes`.
 * @returns {Array<Object>}
 */
export function sanitizeSlides(slides, ctx) {
  if (!Array.isArray(slides) || !slides.length) {
    throw new Error('The presentation has no slides. Provide "slides".');
  }
  if (slides.length > DECK_LIMITS.maxSlides) {
    ctx.warnings.push(
      `Only the first ${DECK_LIMITS.maxSlides} slides were kept. Split the presentation.`
    );
  }
  let previous = null;
  return slides.slice(0, DECK_LIMITS.maxSlides).map((slide, index) => {
    const number = index + 1;
    const source = slide && typeof slide === 'object' ? slide : { text: String(slide ?? '') };
    const content = sanitizeBlock(source, ctx, number) || {};
    content.rows = sanitizeRows(source.rows, ctx, number);
    const left = sanitizeBlock(source.left, ctx, number, 'left');
    const right = sanitizeBlock(source.right, ctx, number, 'right');
    const requested = LAYOUT_ALIASES[String(source.layout || '').toLowerCase()];
    // A layout of the template by its name: the slide is built on it, as the kind it serves.
    const named =
      !requested && source.layout ? templateLayoutNamed(ctx.layouts, source.layout) : null;
    if (source.layout && !requested && !named) {
      const names = (ctx.layouts || []).map(l => l.name).filter(Boolean);
      ctx.warnings.push(
        `Slide ${number}: "${String(source.layout).slice(0, 40)}" is not a layout; the slide was built as ${left || right ? 'two-column' : 'content'}. Layouts: title, section, content, two-column, title-only, blank${
          names.length
            ? `, or one of the template's: ${names
                .slice(0, 30)
                .map(n => `"${n}"`)
                .join(', ')}`
            : ''
        }.`
      );
    }
    let kind = named
      ? slideKindOnLayout(named, left || right)
      : requested || defaultKind(content, left || right, index);
    // A content slide with nothing but its title is a chapter divider: build it as one.
    // Only when the model sent no content at all: content it got wrong is reported below.
    const sentContent = [...BODY_FIELDS, ...DIAGRAMS, 'left', 'right'].some(
      field => source[field] !== undefined
    );
    if (
      !named &&
      !sentContent &&
      kind === 'content' &&
      showsOnlyTitle(kind, content, left, right)
    ) {
      kind = 'section';
    } else if (showsOnlyTitle(kind, content, left, right)) {
      ctx.warnings.push(
        `Slide ${number}: the slide shows nothing but its title. Give it content (text, cards, steps, callout, split, metrics, table, chart, image, a diagram or shapes), or use layout "title-only" or "section".`
      );
    }
    const sanitized = {
      kind,
      ...(named ? { layoutName: named.name } : {}),
      title: text(source.title, DECK_LIMITS.maxTitleChars),
      slots: sanitizeSlots(source.slots),
      footer: text(source.footer, 200),
      subtitle: text(source.subtitle, 500),
      ...content,
      left,
      right,
      notes: text(source.notes, DECK_LIMITS.maxTextChars)
    };
    if (kind !== 'blank' && !sanitized.title) ctx.warnings.push(untitled(number, previous));
    previous = sanitized;
    return sanitized;
  });
}

/**
 * The layouts a slide may be built on: all but those the template's admin
 * hid from the model ("Do not use"). A layout a slide type is built on stays,
 * so a hidden name never changes the standard slides.
 *
 * @param {Array} layouts - From `loadPresentationTemplate`.
 * @param {Object} chosen - From `chooseLayouts`.
 * @param {string[]} [hidden] - Names of hidden layouts.
 */
export function usableLayouts(layouts, chosen, hidden) {
  if (!Array.isArray(hidden) || !hidden.length) return layouts;
  const key = name =>
    String(name || '')
      .trim()
      .toLowerCase();
  const names = new Set(hidden.map(key));
  const kept = new Set(Object.values(chosen));
  return layouts.filter(layout => kept.has(layout) || !names.has(key(layout.name)));
}

/** A layout of the template by its name, ignoring case and spaces at the ends; null if none. */
function templateLayoutNamed(layouts, name) {
  const wanted = String(name).trim().toLowerCase();
  if (!wanted || !Array.isArray(layouts)) return null;
  return (
    layouts.find(
      layout =>
        String(layout.name || '')
          .trim()
          .toLowerCase() === wanted
    ) || null
  );
}

/**
 * The kind a slide on a named layout is built as: the kind the layout serves.
 * A two-column layout without columns in the slide is filled as one content area.
 */
function slideKindOnLayout(layout, hasColumns) {
  const kind = namedLayoutKind(layout);
  if (kind === 'twoColumn' && !hasColumns) return 'content';
  return kind;
}

/** The kind of a slide that names no layout: two-column with columns, a title slide first. */
function defaultKind(content, hasColumns, index) {
  if (hasColumns) return 'twoColumn';
  return index === 0 && !hasContent(content) && !content.source ? 'title' : 'content';
}

/** Whether a content or two-column slide shows nothing but its title (a source line counts). */
function showsOnlyTitle(kind, content, left, right) {
  if (content.source || hasContent(content)) return false;
  if (kind === 'content') return true;
  return kind === 'twoColumn' && !hasContent(left) && !hasContent(right);
}

/**
 * The warning for a slide without a title. After a section slide that has only a title, that
 * title is often the label above this slide's heading, split off into a slide of its own.
 */
function untitled(number, previous) {
  const bareSection =
    previous?.kind === 'section' && !previous.subtitle && !hasContent(previous) && previous.title;
  return `Slide ${number}: the slide has no title. Give it the heading of its page or its takeaway as "title".${
    bareSection
      ? ` If "${previous.title.slice(0, 40)}" on slide ${number - 1} is the label above this heading, delete slide ${number - 1} and put it into "slots": {"kicker": "…"} of this slide.`
      : ''
  }`;
}

// --- Geometry ------------------------------------------------------------------

/** The height a kicker label takes at the top of the content area, with its gap. */
const KICKER_BAND = Math.round(0.4 * EMU_PER_INCH);

/** The smallest rectangle around all of the given ones. */
function spanOf(rects) {
  const x = Math.min(...rects.map(r => r.x));
  const y = Math.min(...rects.map(r => r.y));
  return {
    x,
    y,
    cx: Math.max(...rects.map(r => r.x + r.cx)) - x,
    cy: Math.max(...rects.map(r => r.y + r.cy)) - y
  };
}

function splitHorizontally(rect, share, gap) {
  const leftWidth = Math.round((rect.cx - gap) * share);
  return [
    { ...rect, cx: leftWidth },
    { ...rect, x: rect.x + leftWidth + gap, cx: rect.cx - leftWidth - gap }
  ];
}

/** The content area of a layout, falling back to the content layout's. */
export function contentArea(layout, chosen, slideSize) {
  // A picture placeholder is the area only when the layout has no other.
  const own = (
    contentPlaceholders(layout).find(ph => ph.type !== 'pic') || contentPlaceholders(layout)[0]
  )?.rect;
  if (own) return own;
  const fallback = contentPlaceholders(chosen.content)[0]?.rect;
  if (fallback) return fallback;
  const title = titlePlaceholder(layout)?.rect;
  const top = title ? title.y + title.cy + slideSize.cy * 0.03 : slideSize.cy * 0.12;
  return {
    x: slideSize.cx * 0.06,
    y: top,
    cx: slideSize.cx * 0.88,
    cy: slideSize.cy * 0.88 - top
  };
}

function fitImage(pixels, rect) {
  const ratio = pixels.height / pixels.width;
  // At most twice the natural size (96 dpi), so small pictures stay sharp.
  const natural = (pixels.width / 96) * EMU_PER_INCH * 2;
  let cx = Math.min(rect.cx, natural);
  let cy = cx * ratio;
  if (cy > rect.cy) {
    cy = rect.cy;
    cx = cy / ratio;
  }
  return {
    x: Math.round(rect.x + (rect.cx - cx) / 2),
    y: Math.round(rect.y + (rect.cy - cy) / 2),
    cx: Math.round(cx),
    cy: Math.round(cy)
  };
}

/** Estimated height (EMU) of paragraphs of body text in a box of a width. */
function estimateTextHeight(paragraphs, width, size = 1800, breadth = 1) {
  const points = size / 100;
  let height = 0.2 * EMU_PER_INCH;
  for (const paragraph of paragraphs) {
    const indent = (paragraph.level || 0) * 0.4 * EMU_PER_INCH + 0.3 * EMU_PER_INCH;
    const perLine = Math.max(1, (width - indent) / (points * 0.5 * breadth * 12700));
    height += wrappedLines(paragraph, perLine) * points * 1.2 * 12700 + points * 0.5 * 12700;
  }
  return height;
}

/**
 * `a:bodyPr` autofit for text that may not fit its box: an estimate of the
 * lines it needs, and the font scale PowerPoint would apply.
 *
 * @param {Array} paragraphs
 * @param {Object|null} rect
 * @param {number[]} sizes - Font size per level (hundredths of a point).
 * @param {Object} ctx
 * @param {number} slideNumber
 * @param {Object} [options]
 * @param {boolean} [options.compact] - A box without insets, list indents and
 *   paragraph spacing (a text slot of a slide), so none is assumed.
 */
function autofit(
  paragraphs,
  rect,
  sizes,
  ctx,
  slideNumber,
  { compact = false, title = false } = {}
) {
  if (!rect) return '<a:normAutofit/>';
  if (title) return titleAutofit(paragraphs, rect, sizes[0] || 3200, ctx, slideNumber);
  const pad = compact ? 0 : 0.1 * EMU_PER_INCH;
  const width = rect.cx - 2 * pad;
  let height = 0;
  for (const paragraph of paragraphs) {
    const size = (sizes[Math.min(paragraph.level || 0, sizes.length - 1)] || 2000) / 100;
    const indent = compact ? 0 : (paragraph.level || 0) * 0.4 * EMU_PER_INCH + 0.3 * EMU_PER_INCH;
    const charWidth = size * 0.5 * 12700;
    const lines = wrappedLines(paragraph, Math.max(1, (width - indent) / charWidth));
    height += lines * size * 1.2 * 12700 + (compact ? 0 : size * 0.5 * 12700);
  }
  const available = rect.cy - pad;
  if (height <= available) return '<a:normAutofit/>';
  const scale = Math.max(0.4, available / height);
  const fontScale = Math.max(40000, Math.floor((scale * 100000) / 2500) * 2500);
  if (scale < 0.6) {
    ctx.warnings.push(
      `Slide ${slideNumber}: the text is too long for the slide and was shrunk to ${Math.round(scale * 100)} %. Split it over two slides or shorten it.`
    );
  }
  return `<a:normAutofit fontScale="${fontScale}" lnSpcReduction="${scale < 0.8 ? 20000 : 10000}"/>`;
}

/** The smallest share of its size a slide title is shrunk to. */
export const MIN_TITLE_SCALE = 0.75;

/**
 * Autofit for a slide title. A title shrinks to {@link MIN_TITLE_SCALE} of the
 * template's size at most: one that needs more is too long for the template's
 * title box, and the model is told how much fits, instead of the title turning
 * into small print.
 */
function titleAutofit(paragraphs, rect, size, ctx, slideNumber) {
  const pad = 0.05 * EMU_PER_INCH;
  const width = Math.max(1, rect.cx - 2 * pad);
  const heightAt = scale => {
    const points = (size / 100) * scale;
    const perLine = Math.max(1, width / (points * 0.52 * 12700));
    // Line breaks in the title count as lines.
    const lines = paragraphs.reduce((n, p) => n + wrappedLines(p, perLine), 0) || 1;
    return lines * points * 1.15 * 12700;
  };
  const available = rect.cy - pad;
  // The longest word must fit on one line, or PowerPoint breaks it inside the word.
  const longest = Math.max(
    0,
    ...paragraphs
      .flatMap(p =>
        (p.runs || [])
          .map(r => r.text || '')
          .join('')
          .split(/\s+/)
      )
      .map(word => word.length)
  );
  const wordFits = scale => longest <= width / ((size / 100) * scale * 0.55 * 12700);
  const fits = scale => heightAt(scale) <= available && wordFits(scale);
  if (fits(1)) return '<a:normAutofit/>';
  let scale = 1;
  while (scale > MIN_TITLE_SCALE && !fits(scale)) scale -= 0.05;
  scale = Math.max(MIN_TITLE_SCALE, scale);
  if (heightAt(scale) > available + 1) {
    const points = (size / 100) * MIN_TITLE_SCALE;
    const lines = Math.max(1, Math.floor(available / (points * 1.15 * 12700)));
    const perLine = Math.floor(width / (points * 0.52 * 12700));
    ctx.warnings.push(
      `Slide ${slideNumber}: the title is too long for the template's title box; about ${Math.max(10, Math.floor((lines * perLine) / 5) * 5)} characters fit. Shorten it and put the rest into the text.`
    );
  }
  const fontScale = Math.round(scale * 20) * 5000;
  return fontScale >= 100000 ? '<a:normAutofit/>' : `<a:normAutofit fontScale="${fontScale}"/>`;
}

function tableLayout(table, rect) {
  const columns = table.header.length;
  const lengths = table.header.map((cell, i) =>
    Math.max(String(cell).length, ...table.rows.map(row => String(row[i] ?? '').length))
  );
  const weights = lengths.map(len => Math.sqrt(Math.min(Math.max(len, 3), 80)));
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map(w => Math.floor((rect.cx * w) / sum));
  let fontSize = 16;
  let wraps = false;
  for (; fontSize > 9; fontSize -= 1) {
    wraps = false;
    const lineHeight = fontSize * 1.25 * 12700;
    let total = 0;
    for (const row of [table.header, ...table.rows]) {
      let lines = 1;
      row.forEach((cell, i) => {
        const charWidth = fontSize * 0.52 * 12700;
        const width = Math.max(1, widths[i] - 182880);
        lines = Math.max(lines, Math.ceil((String(cell ?? '').length * charWidth) / width) || 1);
      });
      if (lines > 1) wraps = true;
      total += lines * lineHeight + 91440;
    }
    if (total <= rect.cy) break;
  }
  // Rows take some of the free height, so a short table does not cling to the top.
  const tight = fontSize * 1.25 * 12700 + 91440;
  const rows = table.rows.length + 1;
  const roomy = Math.min(rect.cy / rows, tight * 1.5);
  return {
    columnWidths: widths,
    fontSize,
    rowHeight: Math.round(wraps ? tight : Math.max(tight, roomy)),
    columns
  };
}

/** The size of text in a part of a row (hundredths of a point). */
const DENSE_TEXT_SIZE = 1400;
const DENSE_TEXT = Object.freeze({ rPr: { sz: DENSE_TEXT_SIZE } });

/**
 * About how tall a part of a row has to be, and whether it can use more: a
 * chart, a table, a picture or cards can; numbers, steps and a banner stay as
 * tall as their content.
 *
 * @returns {{ height: number, grows: boolean }}
 */
function blockNeed(block, width) {
  const inch = EMU_PER_INCH;
  const gap = 0.2 * inch;
  const parts = [];
  if (block.metrics?.length) {
    const stacked = block.metrics.length > 1 && width / block.metrics.length < 1.6 * inch;
    parts.push({ height: stacked ? block.metrics.length * 0.95 * inch : 1.2 * inch });
  }
  if (block.split) parts.push({ height: 0.5 * inch });
  if (block.steps) parts.push({ height: stepsHeight(block.steps, width, 3 * inch) });
  if (block.text) {
    const { paragraphs } = markdownToSlideText(block.text);
    parts.push({ height: estimateTextHeight(paragraphs, width, DENSE_TEXT_SIZE) });
  }
  if (block.chart || block.image || block.diagram) parts.push({ height: 2.2 * inch, grows: true });
  if (block.table) parts.push({ height: (block.table.rows.length + 1) * 0.36 * inch, grows: true });
  if (block.cards) parts.push({ height: cardsHeight(block.cards, width), grows: true });
  if (block.callout) parts.push({ height: bannersHeight(block.callout, width) });
  if (block.shapes) parts.push({ height: 2 * inch, grows: true });
  const height =
    parts.reduce((sum, part) => sum + part.height, 0) +
    gap * Math.max(0, parts.length - 1) +
    (block.heading ? HEADING_BAND : 0) +
    (block.source ? 0.38 * inch : 0);
  return { height, grows: parts.some(part => part.grows) };
}

/**
 * The heights of rows in a room. Rows get what they need; free height goes to
 * the rows that can use it, by their `height` (a weight), at most as much again
 * as a row of boxes needs. Too little room is shared by need.
 */
function rowHeights(rows, room) {
  const needed = rows.reduce((sum, row) => sum + row.need, 0);
  if (needed >= room) {
    // The rows that can shrink (a chart, cards) give first, down to 60 %.
    const soft = rows.filter(row => row.grows).reduce((sum, row) => sum + row.need, 0);
    const missing = needed - room;
    if (soft * 0.4 >= missing) {
      return rows.map(row => row.need * (row.grows ? 1 - missing / soft : 1));
    }
    return rows.map(row => (row.need * room) / needed);
  }
  const weights = rows.map(row => (row.grows ? row.height || 1 : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return rows.map(row => row.need);
  return rows.map((row, i) => row.need + ((room - needed) * weights[i]) / total);
}

// --- Slide assembly ------------------------------------------------------------

class SlideBuilder {
  constructor({ number, layout, ctx }) {
    this.number = number;
    this.layout = layout;
    this.ctx = ctx;
    this.nextId = 2;
    this.shapes = [];
    this.rels = [];
    this.charts = [];
  }

  id() {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  rel(type, target, external = false) {
    const existing = this.rels.find(r => r.type === type && r.target === target);
    if (existing) return existing.id;
    const id = `rId${this.rels.length + 2}`;
    this.rels.push({ id, type, target, external });
    return id;
  }

  linkId = url => this.rel(REL_TYPES.hyperlink, url, true);

  textXml(paragraphs, options = {}) {
    return paragraphsXml(paragraphs, { lang: this.ctx.lang, linkId: this.linkId, ...options });
  }

  placeholder(
    ph,
    paragraphs,
    { rect, bullets = true, sizes, name, compact = false, title = false } = {}
  ) {
    const box = rect || ph.rect;
    const bodyPr = autofit(
      paragraphs,
      box,
      sizes || (bullets ? this.ctx.bodySizes(ph) : [this.ctx.titleSize(ph)]),
      this.ctx,
      this.number,
      { compact, title }
    );
    this.shapes.push(
      placeholderShape({
        id: this.id(),
        name:
          name ||
          `${ph.type === 'title' || ph.type === 'ctrTitle' ? 'Title' : 'Content'} ${this.nextId}`,
        ph,
        body: this.textXml(paragraphs, { bullets }),
        rect,
        bodyPr
      })
    );
  }

  /**
   * A text box, for text no placeholder of the layout can take: list items
   * get bullets of their own, sized like the template's body text.
   */
  textBox(rect, paragraphs, options = {}) {
    const sizes = options.rPr?.sz ? [options.rPr.sz] : this.ctx.bodySizes(null);
    this.shapes.push(
      textBoxShape({
        id: this.id(),
        name: `Text ${this.nextId}`,
        rect,
        body: this.textXml(paragraphs, { bullets: 'explicit', sizes, ...options }),
        bodyPr: autofit(paragraphs, rect, sizes, this.ctx, this.number)
      })
    );
  }

  /** Put a picture into the package; returns the slide's relationship id for it. */
  addImage(dataUri) {
    const index = (this.ctx.mediaCount += 1);
    const ext = dataUri.startsWith('data:image/png') ? 'png' : 'jpeg';
    const path = `ppt/media/ihub-image-${index}.${ext}`;
    this.ctx.zip.file(path, Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64'));
    this.ctx.types.ensureDefault(ext, IMAGE_CONTENT_TYPES[ext]);
    return this.rel(REL_TYPES.image, `../media/ihub-image-${index}.${ext}`);
  }

  /** What the canvas writers of `canvas.js` need from the slide. */
  canvasContext(column) {
    return {
      nextId: () => this.id(),
      styles: this.ctx.styles,
      themeColors: this.ctx.themeColors,
      lang: this.ctx.lang,
      linkId: this.linkId,
      addImage: dataUri => this.addImage(dataUri),
      warn: message => this.ctx.warnings.push(`${where(this.number, column)}: ${message}.`)
    };
  }

  /** Shapes the model placed, in the area (percentages of it) or on the slide. */
  canvas(shapes, rect, column) {
    const context = this.canvasContext(column);
    this.shapes.push(
      ...drawShapes(placeShapes(shapes, rect, this.ctx.slideSize, context.warn), context)
    );
  }

  /** A ready-made diagram (matrix, timeline, funnel, agenda, quote) in a rectangle. */
  diagram(diagram, rect, column) {
    const context = this.canvasContext(column);
    this.shapes.push(
      ...drawShapes(diagramShapes(diagram.kind, diagram.data, rect, context), context)
    );
  }

  picture(image, rect) {
    const relId = this.addImage(image.dataUri);
    let area = rect;
    if (image.caption) {
      const captionHeight = 0.4 * EMU_PER_INCH;
      area = { ...rect, cy: Math.max(1, rect.cy - captionHeight) };
      this.textBox(
        { x: rect.x, y: rect.y + rect.cy - captionHeight, cx: rect.cx, cy: captionHeight },
        [{ runs: [{ text: image.caption, italic: true }] }],
        { align: 'ctr', rPr: { sz: 1200 } }
      );
    }
    this.shapes.push(
      pictureShape({
        id: this.id(),
        name: `Picture ${this.nextId}`,
        rect: fitImage(image.pixels, area),
        relId,
        description: image.caption
      })
    );
  }

  table(table, rect) {
    const layout = tableLayout(table, rect);
    this.shapes.push(
      tableFrame({
        id: this.id(),
        rect,
        table,
        lang: this.ctx.lang,
        styles: this.ctx.styles,
        ...layout
      })
    );
  }

  /** The heading of a part of the slide; returns the room below it. */
  headingLine(text, rect, tone = null) {
    this.shapes.push(headingShape({ text, rect, tone, ctx: this.shapeContext() }));
    return { ...rect, y: rect.y + HEADING_BAND, cy: Math.max(1, rect.cy - HEADING_BAND) };
  }

  chart(chart, whole) {
    // The title is a line of the slide above the chart, set like every other heading.
    const rect = chart.title ? this.headingLine(chart.title, whole) : whole;
    const request = this.ctx.charts.length;
    this.ctx.charts.push({ chart, rect, slide: this });
    const id = this.id();
    this.charts.push({ request, id });
    this.shapes.push(`<!--ihub-chart-${request}-->`);
  }

  metrics(metrics, rect, { stretch = false } = {}) {
    this.shapes.push(
      ...metricCards({
        stretch,
        nextId: () => this.id(),
        rect,
        metrics,
        lang: this.ctx.lang,
        colors: this.ctx.themeColors
      })
    );
  }

  /** What the shape writers of `pptxShapes.js` need from the slide. */
  shapeContext() {
    return {
      nextId: () => this.id(),
      styles: this.ctx.styles,
      lang: this.ctx.lang,
      linkId: this.linkId
    };
  }

  /** Warn about a box whose text does not fit, with about how much does. */
  overflow(what, column) {
    return (index, chars) =>
      this.ctx.warnings.push(
        `${where(this.number, column)}: the text of ${what} ${index + 1} does not fit its box${chars ? `; keep it to about ${chars} characters` : ''}, or use fewer ${what === 'callout' ? 'callouts' : `${what}s`}.`
      );
  }

  /**
   * Whether the content rectangles have room for a kicker band at their top; if not, the
   * kicker is left out and the model is told.
   */
  roomForKicker(kicker, rects) {
    const quoted = `"${kicker.slice(0, 40)}"`;
    if (!rects.every(rect => rect.cy >= 3 * KICKER_BAND)) {
      this.ctx.warnings.push(
        `Slide ${this.number}: the content area is too small for a kicker; ${quoted} was left out.`
      );
      return false;
    }
    const capacity = kickerCapacity(spanOf(rects).cx);
    const shown = slotParagraphs(kicker)[0]
      .runs.map(run => run.text || '')
      .join('');
    if (shown.length > capacity) {
      this.ctx.warnings.push(
        `Slide ${this.number}: the kicker ${quoted} is longer than one line and was left out; keep it to about ${capacity} characters.`
      );
      return false;
    }
    return true;
  }

  /** The kicker above the title. */
  headerKicker(text, rect) {
    if (
      slotParagraphs(text)[0]
        .runs.map(run => run.text || '')
        .join('').length > kickerCapacity(rect.cx)
    ) {
      this.roomForKicker(text, [{ ...rect, cy: 3 * KICKER_BAND }]);
      return;
    }
    this.shapes.push(
      kickerShape({ runs: slotParagraphs(text)[0].runs, rect, ctx: this.shapeContext() })
    );
  }

  /** A label across the top of a rectangle (a kicker); returns the room below it. */
  kickerLine(text, rect) {
    const height = KICKER_BAND - Math.round(0.1 * EMU_PER_INCH);
    this.shapes.push(
      kickerShape({
        runs: slotParagraphs(text)[0].runs,
        rect: { x: rect.x, y: rect.y, cx: rect.cx, cy: height },
        ctx: this.shapeContext()
      })
    );
    return { ...rect, y: rect.y + KICKER_BAND, cy: Math.max(1, rect.cy - KICKER_BAND) };
  }

  /** A source line across the bottom of a rectangle; returns the room above it. */
  sourceLine(text, rect) {
    const height = Math.round(0.3 * EMU_PER_INCH);
    this.shapes.push(
      sourceShape({
        text,
        rect: { x: rect.x, y: rect.y + rect.cy - height, cx: rect.cx, cy: height },
        ctx: this.shapeContext()
      })
    );
    return { ...rect, cy: Math.max(1, rect.cy - height - Math.round(0.08 * EMU_PER_INCH)) };
  }

  /**
   * One block of content in a rectangle, top to bottom: KPI metrics, a split
   * bar and a row of steps as bands across the top; then the text (with
   * callouts beside it) or text and a visual side by side; then cards; then
   * callouts as a banner when there is no text for them to stand beside; a
   * source line at the very bottom.
   */
  block(block, rect, options = {}) {
    if (!block) return;
    this.blockContent(block, rect, options);
    // Shapes the model placed itself go on top, in the whole rectangle.
    if (block.shapes) this.canvas(block.shapes, rect, options.column || null);
  }

  blockContent(block, whole, { ph, column = null, dense = false, stretch = false } = {}) {
    const { paragraphs, table: markdownTable } = markdownToSlideText(block.text);
    // A GFM table in the text gets the same limits as a `table` field.
    const table = block.table || sanitizeTable(markdownTable, this.ctx.warnings, this.number);
    const visual = block.chart
      ? 'chart'
      : table
        ? 'table'
        : block.image
          ? 'image'
          : block.diagram
            ? 'diagram'
            : null;
    for (const [field, set] of [
      ['image', block.image],
      ['diagram', block.diagram]
    ]) {
      if (set && visual !== field) {
        this.ctx.warnings.push(
          `${where(this.number, column)}: a slide shows one chart, table, picture or diagram; its ${field === 'diagram' ? block.diagram.kind : field} was left out. Put it on a slide of its own or into the other column.`
        );
      }
    }
    let rect = whole;
    // Above boxes, a visual or numbers the heading is a line of its own; above text it is its
    // first line.
    const textOnly =
      !dense &&
      paragraphs.length > 0 &&
      BODY_FIELDS.every(key => !block[key] || ['text', 'callout', 'shapes'].includes(key));
    if (block.heading && textOnly) {
      paragraphs.unshift({ runs: [{ text: block.heading, bold: true }], heading: true });
    } else if (block.heading) rect = this.headingLine(block.heading, whole, block.tone);
    const cards = block.cards || [];
    const steps = block.steps || [];
    const callouts = block.callout || [];
    const split = block.split || [];
    const rows = block.rows || [];
    const gap = Math.round(0.2 * EMU_PER_INCH);
    const shapes = this.shapeContext();
    let area = block.source ? this.sourceLine(block.source, rect) : rect;
    // One short paragraph with steps, a split bar or cards is their introduction: it goes above
    // them, and callouts become the banner below (lead, cards, conclusion).
    const intro =
      (steps.length > 0 || split.length > 0 || cards.length > 0 || rows.length > 0) &&
      !visual &&
      paragraphs.length === 1 &&
      !paragraphs[0].list &&
      textLength(paragraphs) <= 240;
    if (intro) {
      const height = Math.min(
        area.cy * 0.25,
        estimateTextHeight(
          paragraphs,
          area.cx,
          dense ? DENSE_TEXT_SIZE : this.ctx.bodySizes(ph)[0],
          this.ctx.breadth
        )
      );
      const [first] = paragraphs.splice(0, 1);
      const rect = { x: area.x, y: area.y, cx: area.cx, cy: Math.round(height) };
      if (ph) this.placeholder(ph, [first], { rect });
      else this.textBox(rect, [first], dense ? DENSE_TEXT : {});
      const after = Math.round(gap / 2);
      area = { ...area, y: area.y + rect.cy + after, cy: Math.max(1, area.cy - rect.cy - after) };
    }
    const hasText = paragraphs.length > 0;
    const hasBody = hasText || Boolean(visual);
    const beside = callouts.length > 0 && hasText && !visual;
    const banner = callouts.length > 0 && !beside;
    const below = hasBody || cards.length > 0 || rows.length > 0 || banner;
    const take = height => {
      const band = { x: area.x, y: area.y, cx: area.cx, cy: Math.max(1, Math.round(height)) };
      area = {
        ...area,
        y: area.y + band.cy + gap,
        cy: Math.max(1, area.cy - band.cy - gap)
      };
      return band;
    };

    if (block.metrics?.length) {
      if (!below && !steps.length && !split.length) {
        this.metrics(block.metrics, area, { stretch });
        return;
      }
      // Metrics with one short sentence are the slide's message: they take most of the height.
      const hero =
        hasText &&
        !visual &&
        !cards.length &&
        !steps.length &&
        !split.length &&
        !callouts.length &&
        !rows.length &&
        textLength(paragraphs) <= 240;
      this.metrics(
        block.metrics,
        take(hero ? area.cy * 0.62 : Math.min(1.6 * EMU_PER_INCH, area.cy * 0.36))
      );
    }
    if (split.length) {
      this.shapes.push(
        ...splitShapes({
          parts: split,
          rect: take(Math.min(0.55 * EMU_PER_INCH, area.cy * 0.2)),
          ctx: shapes
        })
      );
    }
    if (steps.length) {
      // Steps with nothing below them take some of the free room; text stays at their top.
      const height = stepsHeight(steps, area.cx, below ? area.cy * 0.5 : area.cy, {
        fill: !below || (banner && !hasBody && !cards.length)
      });
      this.shapes.push(
        ...stepShapes({
          steps,
          rect: take(height),
          ctx: shapes,
          onOverflow: this.overflow('step', column)
        })
      );
    }
    if (!below) return;

    // The rest of the area, top to bottom: the text (beside a visual or callouts), cards, a banner.
    let bannerHeight = 0;
    if (banner) {
      const others = hasBody || cards.length > 0 || rows.length > 0;
      // Below other content callouts are bars; on their own they are boxes.
      bannerHeight = Math.min(bannersHeight(callouts, area.cx), area.cy * (others ? 0.35 : 1));
      if (others) area = { ...area, cy: Math.max(1, area.cy - bannerHeight - gap) };
    }
    let bottom = area.y;
    if (hasBody) {
      let bodyRect = area;
      if (cards.length || rows.length) {
        // The text above the cards takes the room it needs, between a fifth and half.
        const needed = estimateTextHeight(
          paragraphs,
          area.cx,
          dense ? DENSE_TEXT_SIZE : this.ctx.bodySizes(ph)[0]
        );
        const height = visual
          ? area.cy * 0.45
          : Math.min(area.cy * 0.5, Math.max(area.cy * 0.2, needed));
        bodyRect = { ...area, cy: Math.max(1, Math.round(height)) };
      }
      if (beside) {
        const [textRect, calloutRect] = splitHorizontally(
          bodyRect,
          0.56,
          Math.round(0.35 * EMU_PER_INCH)
        );
        this.shapes.push(
          ...calloutShapes({
            callouts,
            rect: calloutRect,
            ctx: shapes,
            onOverflow: this.overflow('callout', column)
          })
        );
        bodyRect = textRect;
      }
      this.body(paragraphs, visual, table, block, bodyRect, ph, column, dense);
      bottom =
        area.y + (cards.length || rows.length ? Math.round(bodyRect.cy) + gap : area.cy + gap);
    }
    if (cards.length) {
      const rect = { ...area, y: bottom, cy: Math.max(1, area.y + area.cy - bottom) };
      this.shapes.push(
        ...cardShapes({
          cards,
          rect,
          ctx: shapes,
          stretch,
          onOverflow: this.overflow('card', column)
        })
      );
      bottom += cardGrid(cards, rect, { stretch }).used + gap;
    }
    if (rows.length) {
      const rect = { ...area, y: bottom, cy: Math.max(1, area.y + area.cy - bottom) };
      bottom += this.rows(rows, rect) + gap;
    }
    if (banner) {
      const others = hasBody || cards.length > 0 || rows.length > 0;
      const top = others ? Math.min(bottom, area.y + area.cy + gap) : area.y;
      // Two or more callouts alone, or one with much text, are boxes; else a bar.
      const bars =
        others ||
        steps.length ||
        split.length ||
        block.metrics ||
        // The foot of a slide of rows.
        (dense && callouts.every(callout => bannerFit(callout, area.cx)));
      const draw = bars ? bannerShapes : calloutShapes;
      const alone = draw === calloutShapes;
      this.shapes.push(
        ...draw({
          callouts,
          rect: { x: area.x, y: top, cx: area.cx, cy: alone ? area.cy : bannerHeight },
          ctx: shapes,
          onOverflow: this.overflow('callout', column)
        })
      );
    }
  }

  /**
   * Rows of parts: each row as tall as its content needs, and the free height for the rows
   * that can use it (a chart, a table, cards). Returns the height the rows take.
   */
  rows(rows, rect) {
    const gap = Math.round(0.2 * EMU_PER_INCH);
    const arrowGap = Math.round(0.36 * EMU_PER_INCH);
    const placed = rows.map(row => {
      const between = row.arrows ? arrowGap : gap;
      const usable = rect.cx - between * (row.columns.length - 1);
      const shares = row.columns.reduce((sum, column) => sum + column.width, 0);
      const widths = row.columns.map(column => (usable * column.width) / shares);
      const needs = row.columns.map((column, i) => blockNeed(column, widths[i]));
      return {
        ...row,
        between,
        widths,
        need: Math.max(...needs.map(need => need.height)),
        grows: needs.some(need => need.grows)
      };
    });
    // Cards under the rows can leave them no room at all; a height is never negative.
    const heights = rowHeights(placed, Math.max(rows.length, rect.cy - gap * (rows.length - 1)));
    let { y } = rect;
    placed.forEach((row, r) => {
      let { x } = rect;
      row.columns.forEach((column, c) => {
        const cell = {
          x: Math.round(x),
          y: Math.round(y),
          cx: Math.round(row.widths[c]),
          cy: Math.round(heights[r])
        };
        this.block(column, cell, {
          column: `row ${r + 1}, column ${c + 1}`,
          dense: true,
          stretch: true
        });
        x += row.widths[c] + row.between;
        if (row.arrows && c < row.columns.length - 1) {
          // Level with the boxes, not with the headings above them.
          const top = row.columns.some(part => part.heading) ? HEADING_BAND : 0;
          this.shapes.push(
            chevronShape({
              x: x - row.between / 2,
              y: y + top + (heights[r] - top) / 2,
              ctx: this.shapeContext()
            })
          );
        }
      });
      y += heights[r] + gap;
    });
    return y - gap - rect.y;
  }

  /** Text, a visual, or text beside a visual. */
  body(paragraphs, visual, table, block, rect, ph, column = null, dense = false) {
    let visualRect = rect;
    if (paragraphs.length && visual) {
      // Text beside the visual: a third of the width for short text, more
      // for longer text.
      const share = textLength(paragraphs) > 300 ? 0.45 : visual === 'diagram' ? 0.32 : 0.36;
      const [textRect, otherRect] = splitHorizontally(rect, share, 0.3 * EMU_PER_INCH);
      if (ph) this.placeholder(ph, paragraphs, { rect: textRect });
      else this.textBox(textRect, paragraphs, dense ? DENSE_TEXT : {});
      visualRect = otherRect;
    } else if (paragraphs.length) {
      if (ph) this.placeholder(ph, paragraphs, { rect: ph.rect === rect ? undefined : rect });
      else this.textBox(rect, paragraphs, dense ? DENSE_TEXT : {});
      return;
    }
    if (visual === 'chart') this.chart(block.chart, visualRect);
    else if (visual === 'table') this.table(table, visualRect);
    else if (visual === 'image') this.picture(block.image, visualRect);
    else if (visual === 'diagram') this.diagram(block.diagram, visualRect, column);
  }

  /**
   * The footer strip of a title slide. Only a layout whose footer placeholder is
   * meant for it takes part: the deck's footer text is for the other slides, so
   * the strip shows the slide's own `footer`, else the text the layout has in it.
   */
  titleStrip(text) {
    const strip = this.layout.placeholders.find(ph => ph.type === 'ftr' && ph.rect);
    const value = text || strip?.text;
    if (!strip || !value) return;
    this.shapes.push(
      placeholderShape({
        id: this.id(),
        name: 'Footer',
        ph: strip,
        body: this.textXml([{ runs: [{ text: value }] }], { bullets: false })
      })
    );
  }

  footer(spec) {
    const footer = this.layout.placeholders.find(ph => ph.type === 'ftr');
    if (footer && spec.footer) {
      this.shapes.push(
        placeholderShape({
          id: this.id(),
          name: 'Footer',
          ph: footer,
          body: this.textXml([{ runs: [{ text: spec.footer }] }], { bullets: false })
        })
      );
    }
    const number = this.layout.placeholders.find(ph => ph.type === 'sldNum');
    if (number && spec.slideNumbers !== false) {
      this.shapes.push(
        placeholderShape({
          id: this.id(),
          name: 'Slide Number',
          ph: number,
          body: `<a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="${xmlEscape(this.ctx.lang)}"/><a:t>${this.number}</a:t></a:fld><a:endParaRPr lang="${xmlEscape(this.ctx.lang)}"/></a:p>`
        })
      );
    }
  }
}

function plainParagraphs(value) {
  return value ? [{ runs: [{ text: value }] }] : [];
}

/**
 * The layout of a slide: the layout of its kind, or — for a slide that fills
 * text slots — the template's layout of that kind that has most of them.
 */
function layoutFor(slide, ctx) {
  if (slide.layoutName) {
    const named = templateLayoutNamed(ctx.allLayouts, slide.layoutName);
    if (named) return named;
  }
  const base = ctx.layouts[slide.kind] || ctx.layouts.content;
  return chooseLayoutForSlots(ctx.allLayouts, slide.kind, base, Object.keys(slide.slots));
}

/**
 * The text of slots the layout has no placeholder for, where the slot says so
 * (`ifMissing: 'text'`): the first paragraph of the slide's text (of the left
 * column of a two-column slide), or the subtitle of a title or section slide.
 * A title-only or blank slide has no text to put it in.
 */
function withSlotText(slide, texts) {
  if (!texts.length) return slide;
  const join = value => [...texts, value].filter(Boolean).join('\n\n');
  if (slide.kind === 'twoColumn' && slide.left) {
    return { ...slide, left: { ...slide.left, text: join(slide.left.text) } };
  }
  if (slide.kind === 'content' || slide.kind === 'twoColumn') {
    return { ...slide, text: join(slide.text) };
  }
  if (slide.kind === 'title' || slide.kind === 'section') {
    return { ...slide, subtitle: [...texts, slide.subtitle].filter(Boolean).join(' ') };
  }
  return slide;
}

/** Slot text as inline Markdown (bold, links), on one line. */
function slotParagraphs(value) {
  const line = value.replace(/\s*\n\s*/g, ' ');
  return [{ runs: inlineRuns(new Lexer({ gfm: true }).inlineTokens(line)) }];
}

/**
 * How wide the letters of the theme's fonts are, relative to the average the
 * estimates use: Calibri, the font of most templates, is clearly narrower.
 */
function fontBreadth(fonts = {}) {
  const names = [fonts.major, fonts.minor].filter(Boolean);
  const narrow = names.length > 0 && names.every(name => /^(calibri|carlito)/i.test(name));
  return narrow ? 0.9 : 1;
}

/** The height of a kicker above a title, with the gap to it (EMU). */
const HEADER_KICKER = Math.round(0.27 * EMU_PER_INCH);

/** The forms that need the room: a slide of plain text keeps the template's content area. */
const isDesigned = slide =>
  Boolean(slide.left || slide.right) || BODY_FIELDS.some(key => key !== 'text' && slide[key]);

/**
 * Where the kicker, the title and the content go in the room between the top of
 * the layout's title and its content area: the kicker above the title, the
 * title as tall as its text, and the content right below it, so nothing of the
 * page is lost to an empty band. Null where the layout does not allow it:
 * another placeholder or something the template draws lies in that room, or
 * there is none.
 *
 * @returns {{ kicker: Object|null, title: Object, top: number }|null}
 */
function headerPlan({ slide, title, layout, kicker, contents, area, ctx }) {
  if (!title?.rect || !slide.title || title.rect.y >= area.y) return null;
  const right = Math.max(...[area, ...contents.map(ph => ph.rect)].map(r => r.x + r.cx));
  const zone = {
    x: title.rect.x,
    y: title.rect.y,
    cx: Math.max(title.rect.cx, right - title.rect.x),
    cy: area.y - title.rect.y
  };
  const overlaps = rect =>
    rect.x < zone.x + zone.cx &&
    zone.x < rect.x + rect.cx &&
    rect.y < zone.y + zone.cy &&
    zone.y < rect.y + rect.cy;
  const taken = layout.placeholders.some(
    ph => ph !== title && ph.rect && !['ftr', 'sldNum', 'dt'].includes(ph.type) && overlaps(ph.rect)
  );
  // A picture or panel behind the whole slide is no obstacle; a rule under the title is.
  const drawn = (layout.decorations || []).some(
    rect => overlaps(rect) && !(rect.cy > zone.cy * 3 && rect.cx > zone.cx * 0.9)
  );
  if (taken || drawn) return null;
  const size = ctx.titleSize(title) / 100;
  const perLine = (zone.cx - 2 * title.inset) / (size * 0.52 * ctx.breadth * 12700);
  const lines = Math.max(1, Math.ceil(slide.title.length / Math.max(1, perLine)));
  const height = Math.round(Math.min(lines, 2) * size * 1.2 * 12700 + 0.1 * EMU_PER_INCH);
  const above = kicker ? HEADER_KICKER : 0;
  const top = zone.y + above + height + Math.round(0.06 * EMU_PER_INCH);
  // A long title may reach a little into the content area, not more.
  if (top > area.y + 0.4 * EMU_PER_INCH) return null;
  return {
    kicker: kicker
      ? { x: zone.x + title.inset, y: zone.y, cx: zone.cx - 2 * title.inset, cy: above }
      : null,
    title: { x: zone.x, y: zone.y + above, cx: zone.cx, cy: height },
    top
  };
}

/** A rectangle that starts at another height and keeps its bottom. */
const from = (rect, top) => ({ ...rect, y: top, cy: Math.max(1, rect.y + rect.cy - top) });

function buildSlide(source, number, ctx, spec) {
  ctx.styles = slideStyles(source, ctx.deckStyles);
  const layout = layoutFor(source, ctx);
  // Slots the layout has go into their placeholders; the others follow the slot's rule.
  const filled = [];
  const fallback = [];
  const labels = [];
  for (const [id, value] of Object.entries(source.slots)) {
    if (!ctx.slotIds.has(id)) {
      ctx.warnings.push(
        `Slide ${number}: the template has no slot "${id}"; its text was left out. Slots: ${[...ctx.slotIds].join(', ')}.`
      );
      continue;
    }
    const ph = slotPlaceholder(layout, id);
    if (ph) filled.push({ id, ph, value });
    else if (ctx.slotRules[id] === 'text') fallback.push(value);
    else if (ctx.slotRules[id] === 'label') labels.push(value);
    else if (ctx.layoutSlotIds.has(id)) {
      // Another layout has this slot but the one serving the slide does not: the model can combine differently.
      ctx.warnings.push(
        `Slide ${number}: the text of slot "${id}" was left out, as no layout has it together with the slide's other slots. Use slots that go together (see the tool description).`
      );
    }
  }
  const slide = withSlotText(source, fallback);
  const builder = new SlideBuilder({ number, layout, ctx });
  const title = titlePlaceholder(layout);
  const contents = contentPlaceholders(layout).sort((a, b) => a.rect.x - b.rect.x);
  // Text only goes into placeholders made for text (not picture or media ones).
  const textPlaceholders = contents.filter(ph => ph.type === 'obj' || ph.type === 'body');
  const headline = slide.kind === 'title' || slide.kind === 'section';
  const subtitlePh = headline
    ? subtitleLine(layout) || subtitleStrip(layout) || textPlaceholders[0] || null
    : subtitleLine(layout);

  // A kicker without a placeholder is a label above the title, else at the top of the content
  // area. A title or section slide has none, and its background can be dark: there it is left out.
  const kicker = labels.join(' · ');
  const layoutArea = headline ? null : contentArea(layout, ctx.layouts, ctx.slideSize);
  const header =
    headline || slide.kind === 'blank'
      ? null
      : headerPlan({ slide, title, layout, kicker, contents, area: layoutArea, ctx });
  if (header?.kicker) builder.headerKicker(kicker, header.kicker);
  const raised = header && (kicker || isDesigned(slide));

  if (slide.title) {
    if (title) {
      builder.placeholder(title, plainParagraphs(slide.title), {
        bullets: false,
        title: true,
        ...(header ? { rect: header.title } : {})
      });
    } else {
      const area = contentArea(layout, ctx.layouts, ctx.slideSize);
      builder.textBox(
        {
          x: area.x,
          y: Math.max(0, area.y - 0.9 * EMU_PER_INCH),
          cx: area.cx,
          cy: 0.8 * EMU_PER_INCH
        },
        plainParagraphs(slide.title),
        { rPr: { sz: 2800, bold: true } }
      );
    }
  }

  for (const { id, ph, value } of filled) {
    builder.placeholder(ph, slotParagraphs(value), {
      bullets: false,
      sizes: [ph.size || ctx.bodySizes(ph)[0]],
      name: ph.name || id,
      compact: true
    });
  }

  const subtitle = headline
    ? slide.subtitle || (slide.text && !slide.table && !slide.chart ? slide.text : '')
    : slide.subtitle;
  if (subtitle && subtitlePh) {
    const { paragraphs } = markdownToSlideText(subtitle);
    // On a content slide the subtitle is a line, set like a slot's text.
    builder.placeholder(
      subtitlePh,
      paragraphs,
      headline
        ? { bullets: false, sizes: ctx.bodySizes(subtitlePh) }
        : {
            bullets: false,
            sizes: [subtitlePh.size || ctx.bodySizes(subtitlePh)[0]],
            compact: true
          }
    );
  } else if (subtitle) {
    ctx.warnings.push(
      `Slide ${number}: its layout has no subtitle line, so the subtitle was left out. Put it into the slide's text.`
    );
  }

  if (kicker && (headline || (slide.kind === 'blank' && !hasContent(slide) && !slide.source))) {
    ctx.warnings.push(
      `Slide ${number}: a ${slide.kind} slide has no place for a kicker; "${kicker.slice(0, 40)}" was left out.${headline ? ' Put it into the subtitle, or leave it out.' : ''}`
    );
  }

  if (headline) {
    // A title or section slide shows its title and subtitle only.
    const dropped = droppedFields(slide, subtitle === slide.text ? ['text'] : []);
    if (dropped.length) {
      ctx.warnings.push(
        `Slide ${number}: a ${slide.kind} slide shows only its title and subtitle; its ${dropped.join(', ')} ${dropped.length > 1 ? 'were' : 'was'} left out. Use a content slide for them.`
      );
    }
  } else if (slide.kind === 'twoColumn') {
    if (slide.left) {
      // The columns are `left` and `right`; text, cards etc. of the slide itself have no place.
      const dropped = droppedFields(slide, ['source']);
      if (dropped.length) {
        ctx.warnings.push(
          `Slide ${number}: with "left" and "right", the slide's own ${dropped.join(', ')} ${dropped.length > 1 ? 'were' : 'was'} left out. Put them into a column.`
        );
      }
    }
    // A slide-level source runs under both columns.
    const left =
      slide.left ||
      Object.fromEntries(
        [...BLOCK_FIELDS.filter(f => f !== 'source' && !DIAGRAMS.includes(f)), 'diagram'].map(
          field => [field, slide[field]]
        )
      );
    const right = slide.right;
    let rects;
    let phs = [null, null];
    // The two largest text placeholders, left to right — not a heading box
    // stacked over a content box (as in "Comparison" layouts).
    const columns = [...textPlaceholders]
      .sort((a, b) => b.rect.cx * b.rect.cy - a.rect.cx * a.rect.cy)
      .slice(0, 2)
      .sort((a, b) => a.rect.x - b.rect.x);
    const sideBySide =
      columns.length === 2 && columns[0].rect.x + columns[0].rect.cx <= columns[1].rect.x;
    if (sideBySide) {
      rects = [columns[0].rect, columns[1].rect];
      phs = columns;
    } else {
      // Both columns as text boxes, so they look alike.
      rects = splitHorizontally(
        contentArea(layout, ctx.layouts, ctx.slideSize),
        0.5,
        0.4 * EMU_PER_INCH
      );
    }
    // A kicker runs across the top of both columns, a slide-level source under both.
    if (raised) rects = rects.map(r => from(r, header.top));
    if (kicker && !header && builder.roomForKicker(kicker, rects)) {
      const { y: top } = builder.kickerLine(kicker, spanOf(rects));
      rects = rects.map(r => (r.y < top ? { ...r, y: top, cy: Math.max(1, r.y + r.cy - top) } : r));
    }
    if (slide.source) {
      const above = builder.sourceLine(slide.source, spanOf(rects));
      const limit = above.y + above.cy;
      rects = rects.map(r => ({ ...r, cy: Math.max(1, Math.min(r.cy, limit - r.y)) }));
    }
    // Boxes in both columns end at the same height.
    const stretch = Boolean(left?.cards && right?.cards);
    builder.block(left, rects[0], { ph: phs[0], column: slide.left ? 'left' : null, stretch });
    builder.block(right, rects[1], { ph: phs[1], column: 'right', stretch });
  } else if (slide.kind !== 'blank' || hasContent(slide) || slide.source) {
    const own = layoutArea;
    const area = raised ? from(own, header.top) : own;
    const ph = textPlaceholders.find(p => p.rect === own) || null;
    // A layout with a picture placeholder besides its text area (such as "Picture with
    // Caption") shows the slide's picture there, and the rest of the slide in the text area.
    const picture = slide.image && contentPlaceholders(layout).find(p => p.type === 'pic');
    if (picture && picture.rect !== own) builder.picture(slide.image, picture.rect);
    const rest = picture && picture.rect !== own ? { ...slide, image: null } : slide;
    const withKicker = kicker && !header && builder.roomForKicker(kicker, [area]);
    builder.block(rest, withKicker ? builder.kickerLine(kicker, area) : area, { ph });
  }

  if (slide.kind === 'title') builder.titleStrip(slide.footer);
  else builder.footer({ ...spec, footer: slide.footer || spec.footer });
  return builder;
}

function notesSlideXml(notes, lang) {
  const paragraphs = notes
    .split(/\n+/)
    .filter(line => line.trim())
    .map(
      line =>
        `<a:p><a:r><a:rPr lang="${xmlEscape(lang)}" dirty="0"/><a:t>${xmlEscape(line)}</a:t></a:r></a:p>`
    )
    .join('');
  return `${XML_HEAD}<p:notes ${PML_NAMESPACES}><p:cSld><p:spTree>${GROUP_PROPS}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

export function uniquePath(zip, pattern) {
  for (let n = 1; ; n += 1) {
    const path = pattern.replace('{n}', String(n));
    if (!zip.file(path)) return path;
  }
}

/** Remove the slides a template file came with (and what lists them). */
export async function removeTemplateSlides(template) {
  const { zip, presentation } = template;
  const root = presentation.documentElement;
  const list = firstChild(root, 'sldIdLst');
  const removed = new Set();
  for (const slideId of childElements(list, 'sldId')) {
    const relId = slideId.getAttributeNS(NS.r, 'id');
    const rel = template.presRels.find(r => r.id === relId);
    if (rel) {
      const path = resolveTarget(PRESENTATION, rel.target);
      for (const slideRel of await readRels(zip, path)) {
        if (slideRel.type === REL_TYPES.notesSlide) {
          const notesPath = resolveTarget(path, slideRel.target);
          zip.remove(notesPath);
          zip.remove(relsPathOf(notesPath));
        }
      }
      zip.remove(path);
      zip.remove(relsPathOf(path));
      removed.add(relId);
    }
  }
  if (list) root.removeChild(list);
  template.presRels = template.presRels.filter(r => !removed.has(r.id));
  // Custom shows and sections list slides by id.
  const shows = firstChild(root, 'custShowLst');
  if (shows) root.removeChild(shows);
  for (const ext of descendants(firstChild(root, 'extLst'), 'ext')) {
    if (descendants(ext, 'sectionLst').length) ext.parentNode.removeChild(ext);
  }
}

/** Insert an element into `p:presentation` at its schema position. */
export function insertPresentationChild(root, element, after) {
  let anchor = null;
  for (const name of after) {
    const found = childElements(root, name).at(-1);
    if (found) anchor = found;
  }
  if (anchor) root.insertBefore(element, anchor.nextSibling);
  else root.insertBefore(element, root.firstChild);
}

/**
 * The template's notes master; a template without one gets a plain one.
 *
 * @param {Object} template - From `loadPresentationTemplate`.
 * @param {import('../ooxml/opcPackage.js').ContentTypes} types
 * @returns {string} The notes master's part path.
 */
export function ensureNotesMaster(template, types) {
  if (template.notesMaster) return template.notesMaster;
  const { zip } = template;
  const themePath = uniquePath(zip, 'ppt/theme/theme{n}.xml');
  const notesMaster = addNotesMaster(zip, { themePath });
  types.setOverride(notesMaster, NOTES_MASTER_TYPE);
  types.setOverride(themePath, THEME_TYPE);
  const relId = nextRelId(template.presRels);
  template.presRels.push({
    id: relId,
    type: REL_TYPES.notesMaster,
    target: relativeTarget(PRESENTATION, notesMaster)
  });
  const list = template.presentation.createElementNS(NS.p, 'p:notesMasterIdLst');
  const entry = template.presentation.createElementNS(NS.p, 'p:notesMasterId');
  entry.setAttributeNS(NS.r, 'r:id', relId);
  list.appendChild(entry);
  insertPresentationChild(template.presentation.documentElement, list, ['sldMasterIdLst']);
  template.notesMaster = notesMaster;
  return notesMaster;
}

/**
 * What a template's slots are: their ids (the conventional `kicker` and `lead`,
 * and any other the layouts name by convention) and what happens to a slot's
 * text when the slide's layout has no placeholder for it.
 */
function slotRulesOf(layouts) {
  const slotRules = {};
  for (const [id, conventional] of Object.entries(CONVENTIONAL_SLOTS)) {
    slotRules[id] = conventional.ifMissing;
  }
  for (const layout of layouts) {
    for (const id of layoutSlotIds(layout)) slotRules[id] ||= 'drop';
  }
  return {
    slotRules,
    slotIds: new Set(Object.keys(slotRules)),
    layoutSlotIds: new Set(layouts.flatMap(layoutSlotIds))
  };
}

/**
 * Build the presentation.
 *
 * @param {Object} spec - `title`, `author`, `language`, `slides`, `footer`,
 *   `slideNumbers`.
 * @param {Object} options
 * @param {Buffer} options.template - The template package (`.pptx`/`.potx`).
 * @param {boolean} [options.keepTemplateSlides] - Keep the slides the template
 *   file already has and add the new ones after them (`append`); by default
 *   they are removed and only the master and layouts are used.
 * @returns {Promise<{ buffer: Buffer, slides: number, warnings: string[] }>}
 */
export async function buildPptx(
  spec,
  { template: templateBuffer, keepTemplateSlides = false } = {}
) {
  const warnings = [];
  const template = await loadPresentationTemplate(templateBuffer);
  const chosen = chooseLayouts(template.layouts);
  const usable = usableLayouts(template.layouts, chosen, spec.hiddenLayouts);
  const slides = sanitizeSlides(spec.slides, {
    warnings,
    imageBytes: 0,
    layouts: usable
  });
  const { zip } = template;
  const types = await ContentTypes.read(zip);
  types.setOverride(PRESENTATION, PRESENTATION_TYPE);
  if (!keepTemplateSlides) await removeTemplateSlides(template);

  const master = template.masters[0];
  const theme = master?.theme || { colors: {}, fonts: {} };
  const accents = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']
    .map(key => theme.colors[key])
    .filter(Boolean);
  const lang =
    typeof spec.language === 'string' && spec.language ? spec.language.slice(0, 10) : 'en-US';
  const ctx = {
    zip,
    types,
    lang,
    warnings,
    imageBytes: 0,
    mediaCount: 0,
    charts: [],
    slideSize: template.slideSize,
    themeColors: theme.colors,
    breadth: fontBreadth(theme.fonts),
    deckStyles: toneStyles(theme.colors),
    layouts: chosen,
    allLayouts: usable,
    ...slotRulesOf(template.layouts),
    bodySizes: ph => {
      const sizes = master?.bodySizes || [2000, 1800, 1600];
      return ph?.size ? [ph.size, ...sizes.slice(1)] : sizes;
    },
    titleSize: ph => ph?.size || master?.titleSize || 3200
  };

  const builders = slides.map((slide, index) => buildSlide(slide, index + 1, ctx, spec));
  warnings.push(...deckWarnings(slides));

  // Charts are rendered together, then moved onto their slides.
  const rendered = await renderCharts(
    ctx.charts.map(({ chart, rect }) => ({ chart, rect })),
    {
      slideSize: template.slideSize,
      colors: accents.length ? accents : ['1E3A8A', '0F766E', 'F59E0B', '10B981'],
      font: theme.fonts.minor || 'Calibri',
      styles: ctx.deckStyles
    }
  );
  rendered.forEach((part, index) => {
    const builder = ctx.charts[index].slide;
    const chartPath = uniquePath(zip, 'ppt/charts/chart{n}.xml');
    zip.file(chartPath, part.chartXml);
    types.setOverride(chartPath, CHART_TYPE);
    if (part.workbook) {
      const workbookPath = uniquePath(zip, 'ppt/embeddings/ihub-chart-{n}.xlsx');
      zip.file(workbookPath, part.workbook);
      types.ensureDefault('xlsx', XLSX_TYPE);
      const relId = /<c:externalData r:id="([^"]+)"/.exec(part.chartXml)?.[1] || 'rId1';
      writeRels(zip, chartPath, [
        { id: relId, type: REL_TYPES.package, target: relativeTarget(chartPath, workbookPath) }
      ]);
    }
    const relId = builder.rel(REL_TYPES.chart, `../charts/${chartPath.split('/').pop()}`);
    const { id } = builder.charts.find(c => c.request === index);
    const frame = part.frameXml
      .replace(/<p:cNvPr id="\d+"/, `<p:cNvPr id="${id}"`)
      .replace(/(<c:chart\b[^>]*\br:id=")[^"]+"/, `$1${relId}"`);
    builder.shapes = builder.shapes.map(shape =>
      shape === `<!--ihub-chart-${index}-->` ? frame : shape
    );
  });

  // Speaker notes need a notes master.
  const presRoot = template.presentation.documentElement;
  const notesMaster = builders.some((_, i) => slides[i].notes)
    ? ensureNotesMaster(template, types)
    : template.notesMaster;

  const existingList = keepTemplateSlides ? firstChild(presRoot, 'sldIdLst') : null;
  const slideList = existingList || template.presentation.createElementNS(NS.p, 'p:sldIdLst');
  let nextSlideId = 255;
  for (const entry of childElements(existingList, 'sldId')) {
    nextSlideId = Math.max(nextSlideId, Number(entry.getAttribute('id')) || 0);
  }
  builders.forEach((builder, index) => {
    const number = index + 1;
    const slidePath = uniquePath(zip, 'ppt/slides/slide{n}.xml');
    const layoutRel = {
      id: 'rId1',
      type: REL_TYPES.slideLayout,
      target: relativeTarget(slidePath, builder.layout.path)
    };
    const rels = [layoutRel, ...builder.rels];
    const notes = slides[index].notes;
    if (notes && notesMaster) {
      const notesPath = uniquePath(zip, 'ppt/notesSlides/notesSlide{n}.xml');
      zip.file(notesPath, notesSlideXml(notes, ctx.lang));
      writeRels(zip, notesPath, [
        { id: 'rId1', type: REL_TYPES.notesMaster, target: relativeTarget(notesPath, notesMaster) },
        { id: 'rId2', type: REL_TYPES.slide, target: relativeTarget(notesPath, slidePath) }
      ]);
      types.setOverride(notesPath, NOTES_TYPE);
      rels.push({
        id: nextRelId(rels),
        type: REL_TYPES.notesSlide,
        target: relativeTarget(slidePath, notesPath)
      });
    }
    zip.file(
      slidePath,
      `${XML_HEAD}<p:sld ${PML_NAMESPACES}><p:cSld><p:spTree>${GROUP_PROPS}${builder.shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
    );
    writeRels(zip, slidePath, rels);
    types.setOverride(slidePath, SLIDE_TYPE);
    const relId = nextRelId(template.presRels);
    template.presRels.push({
      id: relId,
      type: REL_TYPES.slide,
      target: relativeTarget(PRESENTATION, slidePath)
    });
    const entry = template.presentation.createElementNS(NS.p, 'p:sldId');
    entry.setAttribute('id', String(nextSlideId + number));
    entry.setAttributeNS(NS.r, 'r:id', relId);
    slideList.appendChild(entry);
  });
  if (!existingList) {
    insertPresentationChild(presRoot, slideList, [
      'sldMasterIdLst',
      'notesMasterIdLst',
      'handoutMasterIdLst'
    ]);
  }
  writeXmlPart(zip, PRESENTATION, template.presentation);
  writeRels(zip, PRESENTATION, template.presRels);

  zip.file(
    'docProps/app.xml',
    `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>iHub Apps</Application><Slides>${childElements(slideList, 'sldId').length}</Slides></Properties>`
  );
  await setCoreProperties(zip, types, {
    title: spec.title,
    author: spec.author,
    subject: spec.subtitle,
    language: spec.language
  });
  await removeUnreachableParts(zip, types);
  types.write(zip);
  const totalSlides = childElements(slideList, 'sldId').length;
  return { buffer: await writePackage(zip), slides: totalSlides, warnings };
}
