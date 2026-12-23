// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  REL_TYPES,
  childElements,
  descendants,
  firstChild,
  openPackage,
  readRels,
  readXmlPart,
  resolveTarget
} from '../ooxml/opcPackage.js';

/**
 * Read a PowerPoint template: its slide size, theme, masters and layouts with
 * their placeholders, and which layout serves which kind of slide.
 *
 * Positions a layout leaves to its master are resolved from the master, so
 * every placeholder has a rectangle. Layout kinds come from the layout's
 * type (`title`, `secHead`, `obj`, `twoObj`, `titleOnly`, `blank`), else from
 * its placeholders, else from its name.
 *
 * A layout can also carry **text slots**: small text placeholders next to its
 * title that a slide fills besides its title and content — a label above the
 * title (`kicker`), an introduction under it (`lead`), the presenter on a title
 * slide. A slot is an ordinary body placeholder that follows a naming
 * convention (`Kicker`/`Eyebrow`, `Lead`/`Einleitung`). Slots are not content
 * areas. The layout of a slide with slots is the one of its
 * kind that has the most of them.
 */

const PRESENTATION = 'ppt/presentation.xml';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** Placeholder types that hold a slide's main content. */
const CONTENT_TYPES = new Set(['obj', 'body', 'tbl', 'chart', 'pic', 'dgm', 'media', 'clipArt']);

/**
 * Slots a template gets without declaring them, found by the placeholder's
 * name in the layout, with what happens to their text when a layout has no
 * such placeholder (`drop`, or `text`: it becomes a paragraph of the slide).
 */
export const CONVENTIONAL_SLOTS = Object.freeze({
  kicker: {
    pattern: /kicker|eyebrow/i,
    // Without a placeholder: a small label at the top of the content area.
    ifMissing: 'label',
    description: {
      en: 'A short label above the slide title, for example the chapter or topic.',
      de: 'Ein kurzes Label über dem Folientitel, zum Beispiel Kapitel oder Thema.'
    }
  },
  lead: {
    pattern: /\blead\b|einleitung|teaser/i,
    ifMissing: 'text',
    description: {
      en: 'One sentence under the title that gives the context of the slide.',
      de: 'Ein Satz unter dem Titel, der den Zusammenhang der Folie beschreibt.'
    }
  }
});

const KIND_BY_TYPE = {
  title: 'title',
  secHead: 'section',
  obj: 'content',
  tx: 'content',
  twoObj: 'twoColumn',
  twoTxTwoObj: 'twoColumn',
  twoColTx: 'twoColumn',
  objTx: 'content',
  titleOnly: 'titleOnly',
  blank: 'blank'
};

const NAME_HINTS = [
  ['title', /title slide|titelfolie|titel-folie|diapositive de titre|cover|deckblatt/i],
  ['section', /section|abschnitt|kapitel|chapter|divider|trenn/i],
  ['twoColumn', /two|zwei|2 /i],
  ['titleOnly', /title only|nur titel|titre seul/i],
  ['blank', /blank|leer|vide/i],
  ['content', /content|inhalt|text|contenu/i]
];

function attr(element, name) {
  const value = element?.getAttribute(name);
  return value === null || value === undefined || value === '' ? undefined : value;
}

function rectOf(spPr) {
  const xfrm = firstChild(spPr, 'xfrm');
  const off = firstChild(xfrm, 'off');
  const ext = firstChild(xfrm, 'ext');
  if (!off || !ext) return null;
  const rect = {
    x: Number(off.getAttribute('x')),
    y: Number(off.getAttribute('y')),
    cx: Number(ext.getAttribute('cx')),
    cy: Number(ext.getAttribute('cy'))
  };
  return Object.values(rect).every(Number.isFinite) && rect.cx > 0 && rect.cy > 0 ? rect : null;
}

/** First `a:defRPr@sz` (hundredths of a point) under a list style level. */
function levelSize(listStyle, level = 1) {
  const lvl = firstChild(listStyle, `lvl${level}pPr`);
  const size = Number(firstChild(lvl, 'defRPr')?.getAttribute('sz'));
  return Number.isFinite(size) && size > 0 ? size : undefined;
}

/**
 * The slots to look for in a template: the conventional ones, found by the
 * name of a body placeholder.
 *
 * @returns {Array<{ id: string, matches: (name: string) => boolean }>}
 */
function slotMatchers() {
  return Object.entries(CONVENTIONAL_SLOTS).map(([id, { pattern }]) => ({
    id,
    matches: name => pattern.test(name)
  }));
}

/** The slot a placeholder is, by its name, or undefined. */
function slotOf(type, name, matchers) {
  if (type !== 'body') return undefined;
  return matchers.find(matcher => matcher.matches(name))?.id;
}

/**
 * The placeholders of a master or layout.
 *
 * @param {Document} doc
 * @param {Array} [matchers] - From {@link slotMatchers}.
 * @returns {Array<{ type: string, idx?: string, name: string, slot?: string, text: string, rect: Object|null, size?: number, orient?: string }>}
 */
function placeholdersOf(doc, matchers = []) {
  const tree = firstChild(firstChild(doc.documentElement, 'cSld'), 'spTree');
  const out = [];
  for (const sp of descendants(tree, 'sp')) {
    const ph = descendants(firstChild(sp, 'nvSpPr'), 'ph')[0];
    if (!ph) continue;
    const type = attr(ph, 'type') || 'obj';
    const name = attr(descendants(firstChild(sp, 'nvSpPr'), 'cNvPr')[0], 'name') || '';
    out.push({
      type,
      idx: attr(ph, 'idx'),
      orient: attr(ph, 'orient'),
      name,
      slot: slotOf(type, name, matchers),
      // The text the layout shows in it: a footer placeholder can carry a default.
      text: descendants(firstChild(sp, 'txBody'), 't')
        .map(t => t.textContent)
        .join('')
        .trim(),
      rect: rectOf(firstChild(sp, 'spPr')),
      inset: leftInsetOf(firstChild(sp, 'txBody')),
      size: levelSize(firstChild(firstChild(sp, 'txBody'), 'lstStyle'))
    });
  }
  return out;
}

/** The left inset (EMU) a text body sets, or undefined. */
function leftInsetOf(txBody) {
  const value = attr(firstChild(txBody, 'bodyPr'), 'lIns');
  return value === undefined ? undefined : Number(value);
}

/** The left inset of a text box that sets none (EMU). */
const DEFAULT_INSET = 91440;

/** The rectangles of what a master or layout draws itself: pictures, shapes, lines, groups. */
function decorationsOf(doc) {
  const tree = firstChild(firstChild(doc.documentElement, 'cSld'), 'spTree');
  return ['sp', 'pic', 'cxnSp', 'grpSp', 'graphicFrame'].flatMap(kind =>
    childElements(tree, kind)
      .filter(shape => !descendants(shape, 'ph').length)
      .map(shape => {
        const xfrm = descendants(shape, 'xfrm')[0];
        const off = firstChild(xfrm, 'off');
        const ext = firstChild(xfrm, 'ext');
        const rect = {
          x: Number(off?.getAttribute('x')),
          y: Number(off?.getAttribute('y')),
          cx: Number(ext?.getAttribute('cx')),
          cy: Number(ext?.getAttribute('cy'))
        };
        // A rule is a line of no height: it counts too.
        return off && ext && Object.values(rect).every(Number.isFinite) ? rect : null;
      })
      .filter(Boolean)
  );
}

/** The master placeholder a layout placeholder inherits from. */
function masterPlaceholderFor(master, ph) {
  const kind =
    ph.type === 'ctrTitle' || ph.type === 'title'
      ? 'title'
      : ['dt', 'ftr', 'sldNum'].includes(ph.type)
        ? ph.type
        : 'body';
  return master.placeholders.find(p => p.type === kind) || null;
}

export function themeOf(doc) {
  const colors = {};
  const scheme = descendants(doc?.documentElement, 'clrScheme')[0];
  for (const child of childElements(scheme)) {
    const color =
      firstChild(child, 'srgbClr')?.getAttribute('val') ||
      firstChild(child, 'sysClr')?.getAttribute('lastClr');
    if (color) colors[child.localName] = color.toUpperCase();
  }
  const fonts = {};
  for (const [key, tag] of [
    ['major', 'majorFont'],
    ['minor', 'minorFont']
  ]) {
    const typeface = firstChild(descendants(doc?.documentElement, tag)[0], 'latin')?.getAttribute(
      'typeface'
    );
    if (typeface) fonts[key] = typeface;
  }
  return { colors, fonts };
}

function bodySizes(masterDoc) {
  const styles = descendants(masterDoc.documentElement, 'bodyStyle')[0];
  return Array.from(
    { length: 9 },
    (_, i) => levelSize(styles, i + 1) || [2000, 1800, 1600][i] || 1400
  );
}

function titleSize(masterDoc) {
  return levelSize(descendants(masterDoc.documentElement, 'titleStyle')[0]) || 3200;
}

/** The slide size of a presentation part, in EMU (16:9 widescreen when it names none). */
function slideSizeOf(presentation) {
  const size = firstChild(presentation.documentElement, 'sldSz');
  return {
    cx: Number(size?.getAttribute('cx')) || 12192000,
    cy: Number(size?.getAttribute('cy')) || 6858000
  };
}

/**
 * One layout of a master: its placeholders (with the rectangle and size they
 * inherit from the master), name and type; null when its part is missing.
 */
async function readLayout(zip, { layoutId, rels, master, matchers }) {
  const relId = layoutId.getAttributeNS(NS_R, 'id') || layoutId.getAttribute('r:id');
  const rel = rels.find(r => r.id === relId);
  if (!rel) return null;
  const layoutPath = resolveTarget(master.path, rel.target);
  const layoutDoc = await readXmlPart(zip, layoutPath);
  if (!layoutDoc) return null;
  const placeholders = placeholdersOf(layoutDoc, matchers).map(ph => {
    const inherited = masterPlaceholderFor(master, ph);
    return {
      ...ph,
      rect: ph.rect || inherited?.rect || null,
      size: ph.size || inherited?.size,
      inset: ph.inset ?? inherited?.inset ?? DEFAULT_INSET
    };
  });
  return {
    path: layoutPath,
    master,
    name: attr(firstChild(layoutDoc.documentElement, 'cSld'), 'name') || '',
    type: attr(layoutDoc.documentElement, 'type') || 'cust',
    placeholders: markSubtitleStrips(placeholders),
    decorations: [
      ...(attr(layoutDoc.documentElement, 'showMasterSp') === '0' ? [] : master.decorations),
      ...decorationsOf(layoutDoc)
    ]
  };
}

/** A subtitle strip is at most this tall … */
const STRIP_MAX_HEIGHT = 0.8 * 914400;
/** … and at most this share of the height of the content area under it. */
const STRIP_MAX_SHARE = 0.25;
/** How far a strip may reach into the content area under it (rounding in templates). */
const STRIP_OVERLAP = 0.05 * 914400;

/**
 * Mark the text placeholders that are a subtitle line under the title, not a
 * content area: a thin body placeholder between the title and a content area
 * many times its height ("Title, Subtitle and Content"). Without this, such a
 * layout counts as a two-column layout, and two-column slides land on it
 * instead of the template's real two-column layout. A placeholder named as a
 * text slot stays a slot.
 *
 * @param {Array} placeholders - With their rectangles resolved.
 * @returns {Array} The same placeholders; strips get `strip: true`.
 */
function markSubtitleStrips(placeholders) {
  const title = placeholders.find(ph => (ph.type === 'title' || ph.type === 'ctrTitle') && ph.rect);
  if (!title) return placeholders;
  const areas = placeholders.filter(ph => CONTENT_TYPES.has(ph.type) && ph.rect && !ph.slot);
  return placeholders.map(ph => {
    if ((ph.type !== 'body' && ph.type !== 'obj') || ph.slot || !ph.rect) return ph;
    const { rect } = ph;
    const belowTitle = rect.y >= title.rect.y + title.rect.cy / 2;
    const underIt = areas.some(
      other =>
        other !== ph &&
        rect.y + rect.cy <= other.rect.y + STRIP_OVERLAP &&
        rect.cy <= other.rect.cy * STRIP_MAX_SHARE &&
        rect.x < other.rect.x + other.rect.cx &&
        other.rect.x < rect.x + rect.cx
    );
    return belowTitle && rect.cy <= STRIP_MAX_HEIGHT && underIt ? { ...ph, strip: true } : ph;
  });
}

/**
 * One slide master with its theme and its layouts; null when its part is
 * missing.
 */
async function readMaster(zip, { masterId, relTarget, matchers }) {
  const path = relTarget(masterId.getAttributeNS(NS_R, 'id') || masterId.getAttribute('r:id'));
  const doc = path ? await readXmlPart(zip, path) : null;
  if (!doc) return null;
  const rels = await readRels(zip, path);
  const themeRel = rels.find(r => r.type === REL_TYPES.theme);
  const master = {
    path,
    placeholders: placeholdersOf(doc, matchers),
    decorations: decorationsOf(doc),
    theme: themeRel
      ? themeOf(await readXmlPart(zip, resolveTarget(path, themeRel.target)))
      : themeOf(null),
    bodySizes: bodySizes(doc),
    titleSize: titleSize(doc)
  };
  const layouts = await Promise.all(
    descendants(doc.documentElement, 'sldLayoutId').map(layoutId =>
      readLayout(zip, { layoutId, rels, master, matchers })
    )
  );
  return { master, layouts: layouts.filter(Boolean) };
}

/**
 * Open and read a template.
 *
 * @param {Buffer|Uint8Array} buffer
 * @returns {Promise<Object>} `{ zip, slideSize, masters, layouts, slideIds,
 *   notesMaster }` — the package is ready to be filled.
 */
export async function loadPresentationTemplate(buffer) {
  const matchers = slotMatchers();
  const zip = await openPackage(buffer);
  const presentation = await readXmlPart(zip, PRESENTATION);
  if (!presentation) throw new Error('The file has no presentation part.');
  const presRels = await readRels(zip, PRESENTATION);
  const relTarget = id => {
    const rel = presRels.find(r => r.id === id);
    return rel ? resolveTarget(PRESENTATION, rel.target) : null;
  };
  const slideSize = slideSizeOf(presentation);
  const read = await Promise.all(
    descendants(presentation.documentElement, 'sldMasterId').map(masterId =>
      readMaster(zip, { masterId, relTarget, matchers })
    )
  );
  const found = read.filter(Boolean);
  const masters = found.map(entry => entry.master);
  const layouts = found.flatMap(entry => entry.layouts);
  if (!layouts.length) throw new Error('The template has no slide layouts.');
  const notesRel = presRels.find(r => r.type === REL_TYPES.notesMaster);
  return {
    zip,
    presentation,
    presRels,
    slideSize,
    masters,
    layouts,
    notesMaster: notesRel ? resolveTarget(PRESENTATION, notesRel.target) : null
  };
}

function contentPlaceholders(layout) {
  return layout.placeholders.filter(
    ph => CONTENT_TYPES.has(ph.type) && ph.rect && !ph.slot && !ph.strip
  );
}

/** The layout's subtitle line under the title (see {@link markSubtitleStrips}), or null. */
export function subtitleStrip(layout) {
  return layout.placeholders.find(ph => ph.strip) || null;
}

/**
 * Where a content slide's subtitle goes: a subtitle placeholder, else the layout's
 * only subtitle strip. A layout with several strips has column headings, not a subtitle.
 */
export function subtitleLine(layout) {
  const placeholder = layout.placeholders.find(ph => ph.type === 'subTitle');
  if (placeholder) return placeholder;
  const strips = layout.placeholders.filter(ph => ph.strip);
  return strips.length === 1 ? strips[0] : null;
}

/** The ids of the text slots a layout has. */
export function layoutSlotIds(layout) {
  return [...new Set(layout.placeholders.filter(ph => ph.slot && ph.rect).map(ph => ph.slot))];
}

/** The layout's placeholder for a slot, or null. */
export function slotPlaceholder(layout, id) {
  return layout.placeholders.find(ph => ph.slot === id && ph.rect) || null;
}

/** Whether a layout has any text slot. */
export function hasTextSlots(layout) {
  return layoutSlotIds(layout).length > 0;
}

function titlePlaceholder(layout) {
  return layout.placeholders.find(ph => ph.type === 'title' || ph.type === 'ctrTitle') || null;
}

/** What a layout's placeholders say it is for. */
function kindFromPlaceholders(layout) {
  const title = titlePlaceholder(layout);
  const contents = contentPlaceholders(layout);
  if (title?.type === 'ctrTitle') return 'title';
  if (layout.placeholders.some(ph => ph.type === 'subTitle')) return 'title';
  if (title && contents.length === 1) return 'content';
  if (title && contents.length === 2) return 'twoColumn';
  if (title && contents.length === 0) return 'titleOnly';
  if (!title && contents.length === 0) return 'blank';
  return null;
}

function kindFromName(layout) {
  for (const [kind, pattern] of NAME_HINTS) if (pattern.test(layout.name)) return kind;
  return null;
}

/**
 * The kind of slide a layout serves (`title`, `section`, `content`,
 * `twoColumn`, `titleOnly`, `blank`), or null when it cannot be told.
 *
 * @param {Object} layout - From {@link loadPresentationTemplate}.
 * @returns {string|null}
 */
export function layoutKind(layout) {
  const byType = KIND_BY_TYPE[layout.type];
  if (byType) return byType;
  return kindFromPlaceholders(layout) || kindFromName(layout);
}

/**
 * The kind a slide is built as when the model names this layout: the kind the
 * layout serves, except that what it holds wins over a type that says less
 * (a "title only" copy with text areas added), and a picture placeholder
 * beside one text area makes a content slide (its picture goes there).
 *
 * @param {Object} layout - From {@link loadPresentationTemplate}.
 * @returns {string}
 */
export function namedLayoutKind(layout) {
  const kind = layoutKind(layout) || 'content';
  const contents = contentPlaceholders(layout);
  const texts = contents.filter(ph => ph.type !== 'pic');
  if (texts.length === 1 && contents.length > 1) return 'content';
  if ((kind === 'titleOnly' || kind === 'blank') && contents.length) {
    return texts.length >= 2 ? 'twoColumn' : 'content';
  }
  return kind;
}

/** The layouts that can serve a kind of slide: by type, else by placeholders, else by name. */
function layoutsOfKind(layouts, kind) {
  return [
    ...layouts.filter(l => KIND_BY_TYPE[l.type] === kind),
    ...layouts.filter(l => KIND_BY_TYPE[l.type] === undefined && kindFromPlaceholders(l) === kind),
    ...layouts.filter(l => kindFromName(l) === kind)
  ];
}

/**
 * The layout for each kind of slide, with fallbacks.
 *
 * @param {Array} layouts - From {@link loadPresentationTemplate}.
 * @returns {Object<string, Object>} Kind → layout.
 */
export function chooseLayouts(layouts) {
  const chosen = {};
  // A layout with a kicker or lead placeholder is for the slides that have one:
  // the plain layouts of a kind come first.
  const candidates = kind => {
    const all = layoutsOfKind(layouts, kind);
    return [...all.filter(l => !hasTextSlots(l)), ...all.filter(hasTextSlots)];
  };
  for (const kind of ['title', 'section', 'content', 'twoColumn', 'titleOnly', 'blank']) {
    if (chosen[kind]) continue;
    const [first] = candidates(kind).filter(
      l => kind !== 'content' || contentPlaceholders(l).length
    );
    if (first) chosen[kind] = first;
  }
  chosen.content ||= layouts.find(l => contentPlaceholders(l).length) || layouts[0];
  chosen.title ||= chosen.content;
  chosen.section ||= chosen.title;
  chosen.titleOnly ||= chosen.content;
  chosen.twoColumn ||= chosen.content;
  chosen.blank ||= chosen.titleOnly;
  return chosen;
}

/**
 * The layout for a slide that fills text slots: of the layouts of its kind,
 * the one that has the most of the slots, then the fewest others. The layout
 * chosen for the kind (`base`) wins a tie, and stays when no layout has any.
 *
 * @param {Array} layouts - From {@link loadPresentationTemplate}.
 * @param {string} kind - The slide's kind.
 * @param {Object} base - The layout chosen for the kind.
 * @param {string[]} slotIds - The slots the slide fills.
 * @returns {Object} A layout.
 */
export function chooseLayoutForSlots(layouts, kind, base, slotIds) {
  if (!slotIds.length) return base;
  // The same rules as for the layout of the kind, so a layout chosen by its name is a candidate too.
  const candidates = [...new Set([base, ...layoutsOfKind(layouts, kind)])];
  let best = null;
  for (const layout of candidates) {
    const ids = layoutSlotIds(layout);
    const covered = slotIds.filter(id => ids.includes(id)).length;
    const extra = ids.length - covered;
    if (!best || covered > best.covered || (covered === best.covered && extra < best.extra)) {
      best = { layout, covered, extra };
    }
  }
  return best.covered > 0 ? best.layout : base;
}

export { contentPlaceholders, titlePlaceholder };

/** Where a placeholder is, in words a model understands: relative to the title, else on a 3 × 3 grid. */
function positionOf(rect, title, size) {
  if (title && rect !== title) {
    if (rect.y + rect.cy <= title.y + title.cy / 2) return 'above-title';
    if (rect.y >= title.y + title.cy * 0.75 && rect.y + rect.cy / 2 < size.cy * 0.4) {
      return 'below-title';
    }
  }
  const cx = rect.x + rect.cx / 2;
  const cy = rect.y + rect.cy / 2;
  const vertical = cy < size.cy / 3 ? 'top' : cy > (size.cy * 2) / 3 ? 'bottom' : 'middle';
  const horizontal = cx < size.cx / 3 ? 'left' : cx > (size.cx * 2) / 3 ? 'right' : 'centre';
  return `${vertical}-${horizontal}`;
}

/**
 * How much text fits a box, as an estimate: lines of the font size and
 * characters per line (bold and capital text is wider than average).
 */
function capacityOf(rect, hundredths) {
  const points = (hundredths || 1800) / 100;
  const lines = Math.max(1, Math.floor(rect.cy / (points * 1.2 * 12700)));
  const perLine = Math.max(1, Math.floor(rect.cx / (points * 0.55 * 12700)));
  return { lines, chars: Math.floor((lines * perLine) / 5) * 5 };
}

const FOOTER_ROLES = { ftr: 'footer', dt: 'date', sldNum: 'slideNumber' };

/** The placeholders of a layout, described for the admin page and for the model. */
function describeLayout(layout, template) {
  const master = layout.master || template.masters[0];
  const title = titlePlaceholder(layout)?.rect || null;
  const inches = value => Math.round((value / 914400) * 100) / 100;
  return layout.placeholders
    .filter(ph => ph.rect)
    .map(ph => {
      let role = FOOTER_ROLES[ph.type] || 'other';
      if (ph.type === 'title' || ph.type === 'ctrTitle') role = 'title';
      else if (ph.type === 'subTitle' || ph.strip) role = 'subtitle';
      else if (ph.slot) role = 'slot';
      else if (CONTENT_TYPES.has(ph.type)) role = 'content';
      const textual = role === 'slot' || role === 'content' || role === 'subtitle';
      return {
        role,
        ...(ph.slot ? { slot: ph.slot } : {}),
        name: ph.name,
        type: ph.type,
        ...(ph.text && role === 'footer' ? { text: ph.text } : {}),
        ...(ph.text && (role === 'slot' || role === 'content') ? { prompt: ph.text } : {}),
        position: positionOf(ph.rect, title, template.slideSize),
        left: inches(ph.rect.x),
        top: inches(ph.rect.y),
        width: inches(ph.rect.cx),
        height: inches(ph.rect.cy),
        ...(textual
          ? { capacity: capacityOf(ph.rect, ph.size || (master?.bodySizes || [])[0]) }
          : {})
      };
    });
}

/** The slots of a template: the ones its layouts have by convention. */
function summarizeSlots(layouts) {
  const found = new Map();
  for (const layout of layouts) {
    for (const id of layoutSlotIds(layout)) {
      const entry = found.get(id) || [];
      entry.push({ name: layout.name, kind: layoutKind(layout) });
      found.set(id, entry);
    }
  }
  return [...found.keys()].map(id => ({
    id,
    description: CONVENTIONAL_SLOTS[id]?.description || {},
    ifMissing: CONVENTIONAL_SLOTS[id]?.ifMissing || 'drop',
    layouts: found.get(id)
  }));
}

/** How many of a template's own slides are read as examples. */
const MAX_EXAMPLE_SLIDES = 20;
/** How much text of one placeholder of an example slide is kept. */
const MAX_EXAMPLE_TEXT = 160;

/** The text of a shape's text body: paragraphs joined by " / ". */
function shapeText(sp) {
  return descendants(firstChild(sp, 'txBody'), 'p')
    .map(p =>
      descendants(p, 't')
        .map(t => t.textContent)
        .join('')
        .trim()
    )
    .filter(Boolean)
    .join(' / ');
}

/**
 * The slides a template file holds, as examples of how its layouts are filled:
 * the layout each slide uses and the text of its placeholders by role (title,
 * subtitle, content, a slot). Footers and slide numbers are left out.
 *
 * @param {Object} template - From {@link loadPresentationTemplate}.
 * @returns {Promise<Array<{ layout: string, texts: Array<{ role: string, slot?: string, text: string }> }>>}
 */
export async function readExampleSlides(template) {
  const { zip, presentation, presRels } = template;
  const list = firstChild(presentation.documentElement, 'sldIdLst');
  const out = [];
  for (const slideId of childElements(list, 'sldId').slice(0, MAX_EXAMPLE_SLIDES)) {
    const relId = slideId.getAttributeNS(NS_R, 'id') || slideId.getAttribute('r:id');
    const rel = presRels.find(r => r.id === relId && r.type === REL_TYPES.slide);
    if (!rel) continue;
    const path = resolveTarget(PRESENTATION, rel.target);
    const doc = await readXmlPart(zip, path);
    if (!doc) continue;
    const layoutRel = (await readRels(zip, path)).find(r => r.type === REL_TYPES.slideLayout);
    const layoutPath = layoutRel ? resolveTarget(path, layoutRel.target) : null;
    const layout = template.layouts.find(l => l.path === layoutPath);
    if (!layout) continue;
    const texts = [];
    const tree = firstChild(firstChild(doc.documentElement, 'cSld'), 'spTree');
    for (const sp of descendants(tree, 'sp')) {
      const ph = descendants(firstChild(sp, 'nvSpPr'), 'ph')[0];
      if (!ph) continue;
      const type = attr(ph, 'type') || 'obj';
      if (FOOTER_ROLES[type]) continue;
      const text = shapeText(sp).slice(0, MAX_EXAMPLE_TEXT);
      if (!text) continue;
      // The layout's placeholder of the same index (or type) tells what it is.
      const idx = attr(ph, 'idx');
      const own =
        layout.placeholders.find(p => idx !== undefined && p.idx === idx) ||
        layout.placeholders.find(p => p.type === type);
      let role = 'content';
      if (type === 'title' || type === 'ctrTitle') role = 'title';
      else if (type === 'subTitle') role = 'subtitle';
      else if (own?.strip) {
        // Several strips under the title head columns; one is the subtitle.
        role = layout.placeholders.filter(p => p.strip).length > 1 ? 'heading' : 'subtitle';
      } else if (own?.slot) role = 'slot';
      texts.push({ role, ...(own?.slot ? { slot: own.slot } : {}), text });
    }
    if (texts.length) out.push({ layout: layout.name, texts });
  }
  return out;
}

/**
 * What a PowerPoint template offers, for the admin page and for the model:
 * its layouts, the one chosen for each kind of slide, and its text slots.
 *
 * @param {Buffer} buffer
 * @returns {Promise<Object>}
 */
export async function analyzePowerpointTemplate(buffer) {
  const template = await loadPresentationTemplate(buffer);
  const chosen = chooseLayouts(template.layouts);
  const ratio = template.slideSize.cx / template.slideSize.cy;
  const theme = template.masters[0]?.theme || { colors: {}, fonts: {} };
  const layouts = template.layouts.map(layout => ({
    name: layout.name,
    type: layout.type,
    kind: layoutKind(layout),
    namedKind: namedLayoutKind(layout),
    placeholders: layout.placeholders.map(ph => ph.type),
    elements: describeLayout(layout, template)
  }));
  const slotSummary = summarizeSlots(template.layouts);
  return {
    slideSize: {
      width: Math.round((template.slideSize.cx / 914400) * 100) / 100,
      height: Math.round((template.slideSize.cy / 914400) * 100) / 100,
      aspectRatio:
        Math.abs(ratio - 16 / 9) < 0.02
          ? '16:9'
          : Math.abs(ratio - 4 / 3) < 0.02
            ? '4:3'
            : ratio.toFixed(2)
    },
    layouts,
    mapping: Object.fromEntries(
      Object.entries(chosen).map(([kind, layout]) => [kind, layout.name])
    ),
    slots: slotSummary,
    theme: { colors: theme.colors, fonts: theme.fonts },
    hasNotesMaster: Boolean(template.notesMaster),
    examples: await readExampleSlides(template).catch(() => [])
  };
}
