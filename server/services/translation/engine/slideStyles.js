// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The size and the text settings of the boxes on a slide, with what they
 * inherit from the layout, the master and the theme.
 *
 * @module services/translation/engine/slideStyles
 */
import {
  NS,
  REL_TYPES,
  childElements,
  descendants,
  firstChild,
  readRels,
  readXmlPart,
  resolveTarget
} from '../../documents/ooxml/opcPackage.js';

export const EMU_PER_POINT = 12700;

/** Inner margins of a text box and of a table cell, in EMU. */
const DEFAULT_INSETS = { lIns: 91440, tIns: 45720, rIns: 91440, bIns: 45720 };
const DEFAULT_CELL_MARGINS = { marL: 91440, marT: 45720, marR: 91440, marB: 45720 };

const DEFAULT_FONT_SIZE = 1800;

const AUTOFITS = new Set(['normAutofit', 'noAutofit', 'spAutoFit']);

const number = (element, name) => {
  const value = element?.getAttribute(name);
  return value === null || value === undefined || value === '' ? null : Number(value);
};
/** Text is not made smaller than this, in points. */
const SMALLEST_SIZE = 10;

/** A font size after making it smaller, in half points. */
function smaller(size, shrink = 1) {
  if (shrink === 1 || size <= SMALLEST_SIZE) return size;
  return Math.max(SMALLEST_SIZE, Math.ceil(size * shrink * 2) / 2);
}

const path = (element, ...names) => names.reduce((at, name) => at && firstChild(at, name), element);

/** The placeholder element of a shape, or null. */
export function placeholderOf(shape) {
  return path(shape, 'nvSpPr', 'nvPr', 'ph') || null;
}

const isTitle = type => type === 'title' || type === 'ctrTitle';

/** The kind of master placeholder a layout placeholder follows. */
function masterTypeOf(type) {
  if (isTitle(type)) return 'title';
  return ['dt', 'ftr', 'sldNum'].includes(type) ? type : 'body';
}

function rectOf(shape) {
  // A SmartArt shape says where its text stands.
  const xfrm = firstChild(shape, 'txXfrm') || path(shape, 'spPr', 'xfrm');
  const off = firstChild(xfrm, 'off');
  const ext = firstChild(xfrm, 'ext');
  if (!off || !ext) return null;
  return {
    x: number(off, 'x'),
    y: number(off, 'y'),
    width: number(ext, 'cx'),
    height: number(ext, 'cy')
  };
}

/** Move a rectangle out of the groups it is in: a group can scale its children. */
function outOfGroups(shape, rect) {
  let out = rect;
  for (let node = shape.parentNode; node; node = node.parentNode) {
    if (node.localName !== 'grpSp') continue;
    const xfrm = path(node, 'grpSpPr', 'xfrm');
    const [off, ext, chOff, chExt] = ['off', 'ext', 'chOff', 'chExt'].map(name =>
      firstChild(xfrm, name)
    );
    if (!off || !ext || !chOff || !chExt) continue;
    const scaleX = number(ext, 'cx') / (number(chExt, 'cx') || 1);
    const scaleY = number(ext, 'cy') / (number(chExt, 'cy') || 1);
    out = {
      x: number(off, 'x') + (out.x - number(chOff, 'x')) * scaleX,
      y: number(off, 'y') + (out.y - number(chOff, 'y')) * scaleY,
      width: out.width * scaleX,
      height: out.height * scaleY
    };
  }
  return out;
}

/**
 * What the slides of a deck share: slide size, default text style, and the
 * layouts and masters, read once.
 *
 * @param {import('jszip')} zip
 * @param {Document} presentation
 */
export function createDeckStyles(zip, presentation) {
  const size = firstChild(presentation.documentElement, 'sldSz');
  const slideSize = {
    width: number(size, 'cx') || 12192000,
    height: number(size, 'cy') || 6858000
  };
  const defaultStyle = firstChild(presentation.documentElement, 'defaultTextStyle');
  const layouts = new Map();

  async function related(part, type) {
    const rel = (await readRels(zip, part)).find(item => item.type === type && !item.external);
    return rel ? resolveTarget(part, rel.target) : null;
  }

  async function readLayout(part) {
    const masterPart = await related(part, REL_TYPES.slideMaster);
    const layout = await readXmlPart(zip, part);
    const master = masterPart && (await readXmlPart(zip, masterPart));
    const themePart = masterPart && (await related(masterPart, REL_TYPES.theme));
    const theme = themePart && (await readXmlPart(zip, themePart));
    const fontOf = kind => {
      const element = theme && descendants(theme, kind)[0];
      return firstChild(element, 'latin')?.getAttribute('typeface') || '';
    };
    return {
      layout,
      master,
      textStyles: master && descendants(master, 'txStyles')[0],
      fonts: { major: fontOf('majorFont'), minor: fontOf('minorFont') }
    };
  }

  /**
   * @param {string} slidePart
   * @returns {Promise<Object>} What {@link boxesOf} needs for this slide.
   */
  async function forSlide(slidePart) {
    const part = await related(slidePart, REL_TYPES.slideLayout);
    if (!part) return { slideSize, defaultStyle, fonts: {} };
    if (!layouts.has(part)) layouts.set(part, readLayout(part));
    return { slideSize, defaultStyle, ...(await layouts.get(part)) };
  }

  return { slideSize, forSlide };
}

/** The shapes a placeholder on a slide inherits from: layout first, then master. */
function ancestorsOf(shape, styles) {
  const placeholder = placeholderOf(shape);
  if (!placeholder || !styles.layout) return [];
  const type = placeholder.getAttribute('type') || 'obj';
  const idx = placeholder.getAttribute('idx') || '0';
  const shapesIn = doc =>
    (doc ? descendants(doc, 'sp') : []).map(sp => ({ sp, ph: placeholderOf(sp) }));
  const inLayout = shapesIn(styles.layout).filter(item => item.ph);
  const layoutShape =
    inLayout.find(
      ({ ph }) =>
        (ph.getAttribute('idx') || '0') === idx &&
        isTitle(ph.getAttribute('type') || 'obj') === isTitle(type)
    ) || inLayout.find(({ ph }) => (ph.getAttribute('type') || 'obj') === type);
  const masterType = masterTypeOf(layoutShape?.ph.getAttribute('type') || type);
  const masterShape = shapesIn(styles.master).find(
    ({ ph }) => ph && ph.getAttribute('type') === masterType
  );
  return [layoutShape?.sp, masterShape?.sp].filter(Boolean);
}

/** The list styles that apply to a text, nearest first. */
function listStylesOf(shape, ancestors, styles) {
  const placeholder = shape && placeholderOf(shape);
  const type = placeholder?.getAttribute('type') || 'obj';
  let masterStyle = null;
  if (placeholder) {
    const name = { title: 'titleStyle', body: 'bodyStyle' }[masterTypeOf(type)] || 'otherStyle';
    masterStyle = firstChild(styles.textStyles, name);
  }
  return [
    ...[shape, ...ancestors].map(item => path(item, 'txBody', 'lstStyle')),
    masterStyle,
    styles.defaultStyle
  ].filter(Boolean);
}

/**
 * The paragraphs of a text body with every size and space resolved.
 * `styles.shrink` measures them with smaller fonts.
 */
function paragraphsOf(
  body,
  listStyles,
  { fonts, shrink },
  { fontScale = 1, lineReduction = 0, bold } = {}
) {
  const familyOf = name => {
    if (!name || name.startsWith('+mn')) return fonts.minor;
    return name.startsWith('+mj') ? fonts.major : name;
  };
  return childElements(body, 'p').map(paragraph => {
    const own = firstChild(paragraph, 'pPr');
    const level = (number(own, 'lvl') || 0) + 1;
    const levels = listStyles.map(style => firstChild(style, `lvl${level}pPr`)).filter(Boolean);
    const chain = [own, ...levels].filter(Boolean);
    const attribute = name => chain.map(item => number(item, name)).find(value => value !== null);
    const child = name => chain.map(item => firstChild(item, name)).find(Boolean);
    const defaults = chain.map(item => firstChild(item, 'defRPr')).filter(Boolean);

    const runStyle = props => {
      const sources = [props, ...defaults].filter(Boolean);
      const size = sources.map(item => number(item, 'sz')).find(value => value !== null);
      const weight = sources.map(item => item.getAttribute('b')).find(Boolean);
      const latin = sources.map(item => firstChild(item, 'latin')).find(Boolean);
      return {
        size: smaller(((size ?? DEFAULT_FONT_SIZE) / 100) * fontScale, shrink),
        bold: weight ? weight === '1' || weight === 'true' : Boolean(bold),
        family: familyOf(latin?.getAttribute('typeface')),
        caps: sources.map(item => item.getAttribute('cap')).find(Boolean) === 'all'
      };
    };

    const runs = [];
    for (const node of childElements(paragraph)) {
      if (!['r', 'fld', 'br'].includes(node.localName)) continue;
      const { caps, ...style } = runStyle(firstChild(node, 'rPr'));
      if (node.localName === 'br') runs.push({ ...style, node, isBreak: true });
      else {
        const text = firstChild(node, 't')?.textContent || '';
        runs.push({ ...style, node, text: caps ? text.toUpperCase() : text });
      }
    }
    const empty = runStyle(firstChild(paragraph, 'endParaRPr'));
    const size = runs[0]?.size ?? empty.size;
    const spacing = name => {
      const element = child(name);
      const points = number(firstChild(element, 'spcPts'), 'val');
      if (points !== null) return { points: points / 100 };
      const percent = number(firstChild(element, 'spcPct'), 'val');
      return percent === null ? {} : { percent: percent / 100000 };
    };
    const line = spacing('lnSpc');
    const gap = name => {
      const { points, percent } = spacing(name);
      return points ?? (percent || 0) * size;
    };
    return {
      element: paragraph,
      fontScale,
      runs,
      size,
      endSize: empty.size,
      family: empty.family,
      indent: (attribute('marL') || 0) / EMU_PER_POINT,
      linePoints: line.points,
      linePercent: Math.max(0.5, (line.percent ?? 1) - lineReduction),
      before: gap('spcBef'),
      after: gap('spcAft')
    };
  });
}

/**
 * Write the sizes of measured paragraphs into the file, as real font sizes:
 * PowerPoint and other programs do not agree on "shrink text on overflow".
 *
 * @param {Object[]} paragraphs - Measured with `styles.shrink`.
 */
export function writeSizes(paragraphs) {
  for (const { element, fontScale, runs, endSize } of paragraphs) {
    // The program that shows the file makes the text smaller by this once more.
    const setSize = (props, points) =>
      props.setAttribute('sz', String(Math.round((points / fontScale) * 100)));
    const create = name => element.ownerDocument.createElementNS(NS.a, `a:${name}`);
    for (const run of runs) {
      let props = firstChild(run.node, 'rPr');
      if (!props) {
        props = create('rPr');
        run.node.insertBefore(props, run.node.firstChild);
      }
      setSize(props, run.size);
    }
    let end = firstChild(element, 'endParaRPr');
    if (!end && !runs.length) {
      end = create('endParaRPr');
      element.appendChild(end);
    }
    if (end) setSize(end, endSize);
  }
}

/** The first of a shape and what it inherits from that says how the text adapts to the box. */
function autofitOf(shape, ancestors) {
  return [shape, ...ancestors]
    .flatMap(item => childElements(path(item, 'txBody', 'bodyPr')))
    .find(item => AUTOFITS.has(item.localName));
}

/** Where a shape stands on the slide, in EMU, or null. */
export function shapeRectOf(shape, styles) {
  const own = [shape, ...ancestorsOf(shape, styles)].map(rectOf).find(Boolean);
  return own ? outOfGroups(shape, own) : null;
}

/**
 * Write what "shrink text on overflow" does to a text into the text itself,
 * and switch it off: LibreOffice calculates its own number, so its picture
 * would show another size than PowerPoint does.
 *
 * @param {Element} shape - A `p:sp` with text.
 * @param {Object} styles - From `createDeckStyles().forSlide()`.
 */
export function fixAutofit(shape, styles) {
  const autofit = autofitOf(shape, ancestorsOf(shape, styles));
  if (autofit?.localName !== 'normAutofit') return;
  const box = boxOf(shape, styles);
  const reduction = number(autofit, 'lnSpcReduction');
  if (box) {
    writeSizes(box.paragraphs.map(paragraph => ({ ...paragraph, fontScale: 1 })));
    if (reduction) box.paragraphs.forEach(writeLineSpacing);
  }
  const create = name => shape.ownerDocument.createElementNS(NS.a, `a:${name}`);
  const body = firstChild(shape, 'txBody');
  let props = firstChild(body, 'bodyPr');
  if (!props) {
    props = create('bodyPr');
    body.insertBefore(props, body.firstChild);
  }
  for (const own of childElements(props).filter(item => AUTOFITS.has(item.localName))) {
    props.removeChild(own);
  }
  // It stands after the shape of the text and before everything else.
  const warp = firstChild(props, 'prstTxWarp');
  props.insertBefore(create('noAutofit'), warp ? warp.nextSibling : props.firstChild);
}

function writeLineSpacing({ element, linePoints, linePercent }) {
  if (linePoints) return;
  const create = name => element.ownerDocument.createElementNS(NS.a, `a:${name}`);
  let props = firstChild(element, 'pPr');
  if (!props) {
    props = create('pPr');
    element.insertBefore(props, element.firstChild);
  }
  const old = firstChild(props, 'lnSpc');
  if (old) props.removeChild(old);
  const spacing = create('lnSpc');
  const percent = create('spcPct');
  percent.setAttribute('val', String(Math.round(linePercent * 100000)));
  spacing.appendChild(percent);
  props.insertBefore(spacing, props.firstChild);
}

/**
 * The box a shape's text has to fit in, and the text as it is now.
 *
 * @param {Element} shape - A `p:sp`.
 * @param {Object} styles - From `createDeckStyles().forSlide()`.
 * @returns {{ rect: Object, width: number, height: number, wraps: boolean, align: string,
 *   paragraphs: Object[] } | null} Null when the shape has no size.
 */
export function boxOf(shape, styles) {
  const body = firstChild(shape, 'txBody');
  const ancestors = ancestorsOf(shape, styles);
  const own = [shape, ...ancestors].map(rectOf).find(Boolean);
  if (!body || !own) return null;
  const rect = outOfGroups(shape, own);

  const bodies = [shape, ...ancestors].map(item => path(item, 'txBody', 'bodyPr')).filter(Boolean);
  const setting = name => bodies.map(item => item.getAttribute(name)).find(Boolean);
  const inset = name => Number(setting(name) ?? DEFAULT_INSETS[name]);
  const autofit = autofitOf(shape, ancestors);
  const shrinks = autofit?.localName === 'normAutofit' ? autofit : null;

  // Text in an ellipse stands in the rectangle inside it.
  const isEllipse =
    !firstChild(shape, 'txXfrm') &&
    path(shape, 'spPr', 'prstGeom')?.getAttribute('prst') === 'ellipse';
  const usable = isEllipse ? Math.SQRT1_2 : 1;

  let width = rect.width * usable - inset('lIns') - inset('rIns');
  let height = rect.height * usable - inset('tIns') - inset('bIns');
  const isUpright = ['vert', 'vert270', 'eaVert', 'mongolianVert'].includes(setting('vert'));
  if (isUpright) [width, height] = [height, width];
  const columns = Math.max(1, Number(setting('numCol') || 1));
  const gap = Number(setting('spcCol') || 0);

  const listStyles = listStylesOf(shape, ancestors, styles);
  const align = childElements(body, 'p')
    .map(p => firstChild(p, 'pPr')?.getAttribute('algn'))
    .concat(listStyles.map(style => firstChild(style, 'lvl1pPr')?.getAttribute('algn')))
    .find(Boolean);
  return {
    rect,
    width: (width - gap * (columns - 1)) / columns / EMU_PER_POINT,
    height: (height * columns) / EMU_PER_POINT,
    wraps: setting('wrap') !== 'none',
    align: align || 'l',
    paragraphs: paragraphsOf(body, listStyles, styles, {
      fontScale: (number(shrinks, 'fontScale') ?? 100000) / 100000,
      lineReduction: (number(shrinks, 'lnSpcReduction') ?? 0) / 100000
    })
  };
}

/**
 * The rows of a table with their cells, merged cells left out.
 *
 * @param {Element} table - An `a:tbl`.
 * @param {Object} styles
 * @returns {Array<{ height: number, cells: Array<{ width: number, margin: number, rows: number,
 *   paragraphs: Object[] }> }>}
 */
export function tableRowsOf(table, styles) {
  const columns = childElements(firstChild(table, 'tblGrid'), 'gridCol').map(
    column => number(column, 'w') || 0
  );
  const hasHeader = firstChild(table, 'tblPr')?.getAttribute('firstRow') === '1';
  return childElements(table, 'tr').map((row, rowIndex) => ({
    height: (number(row, 'h') || 0) / EMU_PER_POINT,
    cells: childElements(row, 'tc').flatMap((cell, column) => {
      if (cell.getAttribute('hMerge') === '1' || cell.getAttribute('vMerge') === '1') return [];
      const span = number(cell, 'gridSpan') || 1;
      const props = firstChild(cell, 'tcPr');
      const margin = name => number(props, name) ?? DEFAULT_CELL_MARGINS[name];
      const width = columns.slice(column, column + span).reduce((sum, value) => sum + value, 0);
      return [
        {
          width: (width - margin('marL') - margin('marR')) / EMU_PER_POINT,
          margin: (margin('marT') + margin('marB')) / EMU_PER_POINT,
          rows: number(cell, 'rowSpan') || 1,
          paragraphs: paragraphsOf(
            firstChild(cell, 'txBody'),
            [path(cell, 'txBody', 'lstStyle'), styles.defaultStyle].filter(Boolean),
            styles,
            { bold: hasHeader && rowIndex === 0 }
          )
        }
      ];
    })
  }));
}

/** Where a table, a chart or a diagram stands on the slide, in EMU, or null. */
export function frameRectOf(frame) {
  const xfrm = firstChild(frame, 'xfrm');
  const off = firstChild(xfrm, 'off');
  const ext = firstChild(xfrm, 'ext');
  if (!off || !ext) return null;
  return outOfGroups(frame, {
    x: number(off, 'x'),
    y: number(off, 'y'),
    width: number(ext, 'cx'),
    height: number(ext, 'cy')
  });
}

export const isInFallback = node => {
  for (let at = node.parentNode; at; at = at.parentNode) {
    if (at.localName === 'Fallback') return true;
  }
  return false;
};

export const isDrawingText = node => node.namespaceURI === NS.a;
