// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The look of the template a presentation was built on, read from the
 * PowerPoint file: for each slide iHub wrote, the background and the pictures
 * and shapes its layout and slide master draw behind it, and where the layout
 * puts the title, the content, the footer and the slide number.
 *
 * iHub Slides draws the slide plan's content into these boxes, so a deck made
 * on a company template looks like it in the browser too. Only what a template
 * holds is read: no text of the slides, no script. Pictures become `data:`
 * URLs of raster or SVG images and are shown with `<img>`, where an SVG cannot
 * run code.
 *
 * Shared: the browser reads it from a PowerPoint file it shows, the server from the
 * file it lays a web deck out with (`create_web_slides`). XML is parsed by the parts'
 * own `parseXml` (the server's), else by the browser's `DOMParser`.
 */

const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
};
const PRESENTATION = 'ppt/presentation.xml';
const REL = {
  slide: '/slide',
  layout: '/slideLayout',
  master: '/slideMaster'
};
const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp'
};
/** Pictures larger than this are left out: the preview stays light. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** Placeholder types that hold content (the content area). */
const CONTENT_TYPES = new Set(['obj', 'body', 'tbl', 'chart', 'dgm', 'media', 'clipArt']);
const TITLE_TYPES = new Set(['title', 'ctrTitle']);
/** Shape outlines drawn with CSS; any other preset is drawn as a rectangle. */
const ROUND = { ellipse: '50%', roundRect: '12%', flowChartAlternateProcess: '12%' };

// --- XML helpers -----------------------------------------------------------

function parse(zip, xml) {
  if (!xml) return null;
  if (zip.parseXml) return zip.parseXml(xml);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? null : doc;
}

/** Child elements of `node` named `ns:local`. */
function children(node, ns, local) {
  if (!node) return [];
  return Array.from(node.childNodes).filter(
    n => n.nodeType === 1 && n.namespaceURI === NS[ns] && n.localName === local
  );
}

function child(node, ns, local) {
  return children(node, ns, local)[0] || null;
}

/** Follows a path of `ns:local` steps from `node`. */
function path(node, ...steps) {
  let current = node;
  for (const step of steps) {
    const [ns, local] = step.split(':');
    current = child(current, ns, local);
    if (!current) return null;
  }
  return current;
}

function descendant(node, ns, local) {
  return node?.getElementsByTagNameNS(NS[ns], local)[0] || null;
}

function num(element, name) {
  const value = Number(element?.getAttribute(name));
  return Number.isFinite(value) ? value : null;
}

function relId(element, name = 'id') {
  return element?.getAttributeNS(NS.r, name) || element?.getAttribute(`r:${name}`) || null;
}

/** The part a relationship target points to, from the part that names it. */
export function resolvePart(from, target) {
  if (!target) return null;
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  return parts.join('/');
}

function relsPath(part) {
  const at = part.lastIndexOf('/');
  return `${part.slice(0, at)}/_rels/${part.slice(at + 1)}.rels`;
}

async function readRels(zip, part) {
  const doc = parse(zip, await zip.text(relsPath(part)));
  if (!doc) return [];
  return Array.from(doc.documentElement.childNodes)
    .filter(n => n.nodeType === 1 && n.localName === 'Relationship')
    .map(n => ({
      id: n.getAttribute('Id'),
      type: n.getAttribute('Type') || '',
      target: resolvePart(part, n.getAttribute('Target') || ''),
      external: n.getAttribute('TargetMode') === 'External'
    }));
}

// --- Colours ---------------------------------------------------------------

function clamp(value) {
  return Math.min(1, Math.max(0, value));
}

function toHsl(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) / 6
      : max === g
        ? ((b - r) / d + 2) / 6
        : ((r - g) / d + 4) / 6;
  return [h, s, l];
}

function fromHsl([h, s, l]) {
  const hue = t => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channels = s === 0 ? [l, l, l] : [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)];
  return `#${channels
    .map(c =>
      Math.round(clamp(c) * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')
    .toUpperCase()}`;
}

/**
 * The colour of a DrawingML colour element (`a:srgbClr`, `a:schemeClr`,
 * `a:sysClr`), with its brightness changes, as `{color, alpha}`; null when
 * there is none.
 */
function colorOf(holder, palette) {
  if (!holder) return null;
  const element = Array.from(holder.childNodes).find(
    n => n.nodeType === 1 && ['srgbClr', 'schemeClr', 'sysClr'].includes(n.localName)
  );
  if (!element) return null;
  let hex = null;
  if (element.localName === 'srgbClr') hex = element.getAttribute('val');
  else if (element.localName === 'sysClr') hex = element.getAttribute('lastClr');
  else hex = palette.scheme(element.getAttribute('val'))?.slice(1);
  if (!/^[0-9a-f]{6}$/i.test(hex || '')) return null;
  let color = `#${hex.toUpperCase()}`;
  const mod = num(child(element, 'a', 'lumMod'), 'val');
  const off = num(child(element, 'a', 'lumOff'), 'val');
  const tint = num(child(element, 'a', 'tint'), 'val');
  const shade = num(child(element, 'a', 'shade'), 'val');
  if (mod !== null || off !== null || tint !== null || shade !== null) {
    const [h, s, l] = toHsl(color);
    let light = l;
    if (mod !== null) light *= mod / 100000;
    if (off !== null) light += off / 100000;
    if (tint !== null) light += (1 - light) * (1 - tint / 100000);
    if (shade !== null) light *= shade / 100000;
    color = fromHsl([h, s, clamp(light)]);
  }
  const alpha = num(child(element, 'a', 'alpha'), 'val');
  return { color, alpha: alpha === null ? 1 : clamp(alpha / 100000) };
}

/** The scheme colours of a master: `bg1`, `tx1`, … mapped onto the theme's. */
function paletteOf(masterDoc, colors, override = null) {
  const map = override || descendant(masterDoc, 'p', 'clrMap');
  const mapped = name =>
    map?.getAttribute(name) || { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' }[name];
  return {
    scheme(name) {
      if (!name) return null;
      if (['bg1', 'tx1', 'bg2', 'tx2'].includes(name)) return colors[mapped(name)] || null;
      if (name === 'phClr') return colors.accent1;
      return colors[name] || null;
    }
  };
}

/** The fill of a shape properties or background element: colour, picture or none. */
function fillOf(holder, palette, images) {
  if (!holder) return null;
  if (child(holder, 'a', 'noFill')) return { none: true };
  const solid = child(holder, 'a', 'solidFill');
  if (solid) return colorOf(solid, palette);
  const gradient = child(holder, 'a', 'gradFill');
  if (gradient) {
    const stops = Array.from(gradient.getElementsByTagNameNS(NS.a, 'gs'))
      .map(gs => ({ at: num(gs, 'pos') / 1000, ...colorOf(gs, palette) }))
      .filter(stop => stop.color);
    if (stops.length) {
      const angle = (num(descendant(gradient, 'a', 'lin'), 'ang') || 0) / 60000;
      return {
        color: stops[0].color,
        gradient: `linear-gradient(${angle + 90}deg, ${stops.map(s => `${s.color} ${s.at}%`).join(', ')})`
      };
    }
  }
  const blip = descendant(child(holder, 'a', 'blipFill') || holder, 'a', 'blip');
  if (blip && child(holder, 'a', 'blipFill')) {
    const src = images(relId(blip, 'embed'));
    return src ? { image: src } : null;
  }
  return null;
}

// --- Geometry --------------------------------------------------------------

const xfrmOf = holder => frameOf(child(holder, 'a', 'xfrm'));

/** The rectangle of an `xfrm` element. */
function frameOf(xfrm) {
  const off = child(xfrm, 'a', 'off');
  const ext = child(xfrm, 'a', 'ext');
  if (!off || !ext) return null;
  const rect = { x: num(off, 'x'), y: num(off, 'y'), cx: num(ext, 'cx'), cy: num(ext, 'cy') };
  if (!Object.values(rect).every(v => v !== null) || rect.cx < 0 || rect.cy < 0) return null;
  return {
    ...rect,
    rot: (num(xfrm, 'rot') || 0) / 60000,
    flipH: xfrm.getAttribute('flipH') === '1',
    flipV: xfrm.getAttribute('flipV') === '1'
  };
}

/** A rectangle in EMU as shares of the slide, in per cent. */
function percent(rect, size) {
  if (!rect) return null;
  const round = v => Math.round(v * 1000) / 1000;
  return {
    left: round((rect.x / size.cx) * 100),
    top: round((rect.y / size.cy) * 100),
    width: round((rect.cx / size.cx) * 100),
    height: round((rect.cy / size.cy) * 100)
  };
}

function union(rects) {
  const list = rects.filter(Boolean);
  if (!list.length) return null;
  const x = Math.min(...list.map(r => r.x));
  const y = Math.min(...list.map(r => r.y));
  return {
    x,
    y,
    cx: Math.max(...list.map(r => r.x + r.cx)) - x,
    cy: Math.max(...list.map(r => r.y + r.cy)) - y
  };
}

// --- Placeholders ----------------------------------------------------------

function placeholderOf(shape) {
  const nv = Array.from(shape.childNodes).find(
    n => n.nodeType === 1 && n.localName.startsWith('nv')
  );
  const ph = descendant(path(nv, 'p:nvPr') || nv, 'p', 'ph');
  if (!ph) return null;
  return { type: ph.getAttribute('type') || 'obj', idx: ph.getAttribute('idx') };
}

function shapesOf(doc) {
  const tree = path(doc?.documentElement, 'p:cSld', 'p:spTree');
  return tree ? Array.from(tree.childNodes).filter(n => n.nodeType === 1) : [];
}

/** The placeholders of a part: type, idx, rectangle (own), text anchor and colour. */
function placeholdersOf(doc) {
  return shapesOf(doc)
    .filter(shape => shape.localName === 'sp')
    .map(shape => {
      const ph = placeholderOf(shape);
      if (!ph) return null;
      const body = path(shape, 'p:txBody', 'a:bodyPr');
      const level = path(shape, 'p:txBody', 'a:lstStyle', 'a:lvl1pPr', 'a:defRPr');
      return {
        ...ph,
        rect: xfrmOf(child(shape, 'p', 'spPr')),
        anchor: body?.getAttribute('anchor') || null,
        colorHolder: level ? child(level, 'a', 'solidFill') : null
      };
    })
    .filter(Boolean);
}

/** The kind of master placeholder a layout or slide placeholder takes what it lacks from. */
function masterKind(type) {
  if (TITLE_TYPES.has(type)) return 'title';
  if (['dt', 'ftr', 'sldNum'].includes(type)) return type;
  return 'body';
}

/** A placeholder's own values, completed from the one it inherits from. */
function inherit(ph, parents) {
  const parent =
    parents.find(p => ph.idx && p.idx === ph.idx && masterKind(p.type) === masterKind(ph.type)) ||
    parents.find(p => p.type === ph.type) ||
    parents.find(p => masterKind(p.type) === masterKind(ph.type));
  if (!parent) return ph;
  return {
    ...ph,
    rect: ph.rect || parent.rect,
    anchor: ph.anchor || parent.anchor,
    colorHolder: ph.colorHolder || parent.colorHolder
  };
}

// --- Decorations -----------------------------------------------------------

/**
 * The pictures and shapes a part draws that are not placeholders, with
 * groups resolved, in drawing order.
 */
function decorationsOf(doc, { palette, images, size }) {
  const out = [];
  const walk = (nodes, transform) => {
    for (const node of nodes) {
      if (node.localName === 'grpSp') {
        const props = child(node, 'p', 'grpSpPr');
        const xfrm = child(props, 'a', 'xfrm');
        const own = xfrmOf(props);
        const chOff = child(xfrm, 'a', 'chOff');
        const chExt = child(xfrm, 'a', 'chExt');
        let inner = transform;
        if (own && chOff && chExt && num(chExt, 'cx') && num(chExt, 'cy')) {
          const sx = own.cx / num(chExt, 'cx');
          const sy = own.cy / num(chExt, 'cy');
          const ox = num(chOff, 'x');
          const oy = num(chOff, 'y');
          inner = rect =>
            transform({
              ...rect,
              x: own.x + (rect.x - ox) * sx,
              y: own.y + (rect.y - oy) * sy,
              cx: rect.cx * sx,
              cy: rect.cy * sy
            });
        }
        walk(
          Array.from(node.childNodes).filter(
            n => n.nodeType === 1 && ['sp', 'pic', 'grpSp', 'cxnSp'].includes(n.localName)
          ),
          inner
        );
        continue;
      }
      if (!['sp', 'pic', 'cxnSp'].includes(node.localName) || placeholderOf(node)) continue;
      const props = child(node, 'p', 'spPr');
      const raw = xfrmOf(props);
      if (!raw) continue;
      const rect = transform(raw);
      const box = { ...percent(rect, size), rotate: raw.rot, flipH: raw.flipH, flipV: raw.flipV };
      if (node.localName === 'pic') {
        const blip = descendant(child(node, 'p', 'blipFill'), 'a', 'blip');
        const src = images(relId(blip, 'embed'));
        if (src) out.push({ kind: 'image', box, src });
        continue;
      }
      if (child(props, 'a', 'custGeom')) continue;
      const preset = child(props, 'a', 'prstGeom')?.getAttribute('prst') || 'rect';
      const line = child(props, 'a', 'ln');
      // A shape left in its theme style has its colours in `p:style`, not in its properties.
      const style = child(node, 'p', 'style');
      const styled = name => {
        const ref = child(style, 'a', name);
        return ref && ref.getAttribute('idx') !== '0' ? colorOf(ref, palette) : null;
      };
      const stroke =
        line && child(line, 'a', 'noFill')
          ? null
          : colorOf(child(line, 'a', 'solidFill'), palette) || styled('lnRef');
      const strokeWidth = Math.max(0.5, (num(line, 'w') || 12700) / 12700);
      if (node.localName === 'cxnSp' || preset === 'line' || preset.endsWith('Connector1')) {
        if (stroke) out.push({ kind: 'line', box, stroke, strokeWidth });
        continue;
      }
      const ownFill = fillOf(props, palette, images);
      const fill = ownFill || styled('fillRef');
      const text = Array.from(node.getElementsByTagNameNS(NS.a, 'p'))
        .map(p =>
          Array.from(p.getElementsByTagNameNS(NS.a, 't'))
            .map(t => t.textContent)
            .join('')
        )
        .join('\n')
        .trim();
      const run = descendant(child(node, 'p', 'txBody'), 'a', 'rPr');
      const textColor = run ? colorOf(child(run, 'a', 'solidFill'), palette) : null;
      const hasFill = fill && !fill.none;
      if (!hasFill && !stroke && !text) continue;
      out.push({
        kind: 'shape',
        box,
        fill: hasFill ? fill : null,
        stroke,
        strokeWidth,
        radius: ROUND[preset] || null,
        text: text.slice(0, 200),
        textSize: (num(run, 'sz') || 1200) / 100,
        textColor: textColor?.color || null,
        anchor: path(node, 'p:txBody', 'a:bodyPr')?.getAttribute('anchor') || 't',
        align: descendant(child(node, 'p', 'txBody'), 'a', 'pPr')?.getAttribute('algn') || 'l'
      });
    }
  };
  walk(shapesOf(doc), rect => rect);
  return out;
}

/** The background of a part, or null when it sets none. */
function backgroundOf(doc, palette, images) {
  const bg = path(doc?.documentElement, 'p:cSld', 'p:bg');
  if (!bg) return null;
  const props = child(bg, 'p', 'bgPr');
  if (props) return fillOf(props, palette, images);
  const ref = child(bg, 'p', 'bgRef');
  return ref ? colorOf(ref, palette) : null;
}

// --- Reading a file --------------------------------------------------------

/** The text style colour a master gives titles (`titleStyle`) or body text (`bodyStyle`). */
function styleColor(masterDoc, style, palette) {
  const level = path(
    masterDoc?.documentElement,
    'p:txStyles',
    `p:${style}`,
    'a:lvl1pPr',
    'a:defRPr'
  );
  return colorOf(child(level, 'a', 'solidFill'), palette)?.color || null;
}

/**
 * Reads the look of the slides iHub wrote.
 *
 * @param {{text: (part: string) => Promise<string|null>, base64: (part: string) => Promise<string|null>, parseXml?: (xml: string) => Document}} zip
 *   Access to the file's parts, and the XML parser where there is no `DOMParser`.
 * @param {number} count - How many slides the slide plan has; iHub's slides are the last ones.
 * @param {Object<string,string>} colors - The theme colours.
 * @returns {Promise<{size: {cx: number, cy: number}, slides: Array<Object|null>}|null>}
 */
export async function readTemplateLook(zip, count, colors) {
  const presentation = parse(zip, await zip.text(PRESENTATION));
  if (!presentation) return null;
  const sldSz = descendant(presentation, 'p', 'sldSz');
  const size = { cx: num(sldSz, 'cx'), cy: num(sldSz, 'cy') };
  if (!size.cx || !size.cy) return null;
  const presRels = await readRels(zip, PRESENTATION);
  const slideParts = Array.from(presentation.getElementsByTagNameNS(NS.p, 'sldId'))
    .map(entry => presRels.find(rel => rel.id === relId(entry))?.target)
    .filter(Boolean);
  const ours = slideParts.slice(Math.max(0, slideParts.length - count));

  const cache = new Map();
  const once = (key, load) => {
    if (!cache.has(key)) cache.set(key, load());
    return cache.get(key);
  };
  // The pictures a part uses, by relationship id.
  const imagesOf = async rels => {
    const found = {};
    for (const rel of rels) {
      if (rel.external || !rel.type.endsWith('/image')) continue;
      const type = IMAGE_TYPES[rel.target.split('.').pop().toLowerCase()];
      if (!type) continue;
      const data = await once(`image:${rel.target}`, () => zip.base64(rel.target));
      if (data && data.length <= (MAX_IMAGE_BYTES * 4) / 3) {
        found[rel.id] = `data:${type};base64,${data}`;
      }
    }
    return id => (id && found[id]) || null;
  };
  // A slide's own pictures are drawn from the slide plan: only layouts and masters need theirs.
  const readPart = (part, { images = true } = {}) =>
    once(part, async () => {
      const doc = parse(zip, await zip.text(part));
      const rels = await readRels(zip, part);
      return { doc, rels, images: images ? await imagesOf(rels) : () => null };
    });

  const slides = [];
  for (let i = 0; i < count; i += 1) {
    const slidePart = ours[i];
    if (!slidePart) {
      slides.push(null);
      continue;
    }
    const slide = await readPart(slidePart, { images: false });
    const layoutPart = slide.rels.find(rel => rel.type.endsWith(REL.layout))?.target;
    const layout = layoutPart ? await readPart(layoutPart) : null;
    const masterPart = layout?.rels.find(rel => rel.type.endsWith(REL.master))?.target;
    const master = masterPart ? await readPart(masterPart) : null;
    if (!layout?.doc || !master?.doc) {
      slides.push(null);
      continue;
    }
    const look = once(`look:${layoutPart}`, () => lookOf({ layout, master, size, colors }));
    slides.push({ ...look, header: headerOf(slide.doc, size) });
  }
  return { size, slides };
}

/**
 * Where the header of a slide is, when the PowerPoint builder placed it: the label above the
 * title, the title, and where the content below them starts. Null for a slide whose title is
 * where its layout has it.
 */
function headerOf(doc, size) {
  const shapes = shapesOf(doc)
    .map(shape => ({
      title: TITLE_TYPES.has(placeholderOf(shape)?.type),
      small: ['ftr', 'sldNum', 'dt'].includes(placeholderOf(shape)?.type),
      name: descendant(shape, 'p', 'cNvPr')?.getAttribute('name') || '',
      rect:
        xfrmOf(child(shape, 'p', 'spPr') || child(shape, 'p', 'grpSpPr')) ||
        frameOf(child(shape, 'p', 'xfrm'))
    }))
    .filter(shape => shape.rect && !shape.small);
  const title = shapes.find(shape => shape.title);
  if (!title) return null;
  const kicker = shapes.find(shape => shape.name === 'Kicker' && shape.rect.y < title.rect.y);
  const tops = shapes
    .filter(shape => shape !== title && shape !== kicker && shape.rect.y > title.rect.y)
    .map(shape => shape.rect.y);
  return {
    title: percent(title.rect, size),
    kicker: kicker ? percent(kicker.rect, size) : null,
    top: tops.length ? (Math.min(...tops) / size.cy) * 100 : null
  };
}

/** The look of one layout, as the slides on it show it. */
function lookOf({ layout, master, size, colors }) {
  const palette = paletteOf(master.doc, colors);
  // A layout can map the colours its own graphics use differently (a dark title layout).
  const override = descendant(
    path(layout.doc.documentElement, 'p:clrMapOvr'),
    'a',
    'overrideClrMapping'
  );
  const layoutPalette = override ? paletteOf(master.doc, colors, override) : palette;
  const masterPhs = placeholdersOf(master.doc);
  const layoutPhs = placeholdersOf(layout.doc).map(ph => inherit(ph, masterPhs));
  const showMaster = layout.doc.documentElement.getAttribute('showMasterSp') !== '0';
  const decorations = [
    ...(showMaster ? decorationsOf(master.doc, { palette, images: master.images, size }) : []),
    ...decorationsOf(layout.doc, { palette: layoutPalette, images: layout.images, size })
  ];
  const background = backgroundOf(layout.doc, layoutPalette, layout.images) ||
    backgroundOf(master.doc, palette, master.images) || { color: colors.lt1 };

  const title = layoutPhs.find(ph => TITLE_TYPES.has(ph.type) && ph.rect);
  const subtitle =
    layoutPhs.find(ph => ph.type === 'subTitle' && ph.rect) ||
    (title &&
      layoutPhs.find(
        ph => ph.type === 'body' && ph.rect && ph.rect.y >= title.rect.y + title.rect.cy / 2
      ));
  // The content area: the layout's content placeholders that are more than a heading strip.
  const tall = ph => ph.rect && ph.rect.cy >= size.cy * 0.12;
  const contents = layoutPhs.filter(ph => CONTENT_TYPES.has(ph.type) && tall(ph));
  const pictures = layoutPhs.filter(ph => ph.type === 'pic' && tall(ph));
  const body = union((contents.length ? contents : pictures).map(ph => ph.rect));
  const footer = layoutPhs.find(ph => ph.type === 'ftr' && ph.rect);
  const number = layoutPhs.find(ph => ph.type === 'sldNum' && ph.rect);
  const bodyPh = contents[0] || subtitle;

  return {
    background,
    decorations,
    title: title && { box: percent(title.rect, size), anchor: title.anchor || 'ctr' },
    subtitle: subtitle && { box: percent(subtitle.rect, size), anchor: subtitle.anchor || 't' },
    body: body && { box: percent(body, size) },
    footer: footer && { box: percent(footer.rect, size) },
    number: number && { box: percent(number.rect, size) },
    titleColor:
      colorOf(title?.colorHolder, palette)?.color || styleColor(master.doc, 'titleStyle', palette),
    textColor:
      colorOf(bodyPh?.colorHolder, palette)?.color || styleColor(master.doc, 'bodyStyle', palette)
  };
}
