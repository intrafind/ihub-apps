// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pictures and drawings that stand on a page and in no figure of the plan. Nobody would hear of
 * them, and nobody would be told: the picture under the title of a cover, a photo that fades into
 * the paper, a map under its signs, a chart on a photo.
 *
 * The plan says what is held, the file says what is drawn, and the drawn page says what can be seen
 * of it. Paper is no picture: what is plain or pale, and what comes back on other pages.
 *
 * @module services/documents/accessibility/engine/lostPictures
 */
import { areaOf, common, gapsOf, heightOf, join, shareIn, widthOf } from './boxes.js';
import { provenCharts } from './chartEvidence.js';
import { linesOf } from './legends.js';
import { usePdfium } from './readDocument.js';

/** Of the page, and points along the shorter side. */
const SMALLEST = 0.03;
const SHORTEST = 50;
/** Points between two pieces of one picture, and of one drawing. */
const EDGE = 1.5;
const DRAWN_GAP = 6;
/** A drawing: so many shapes with curves or corners. */
const MANY_CORNERS = 8;
const FEWEST_SHAPES = 12;
const MOST_SHAPES = 4000;
/** Signs on a map: so many figures, each this small a part of it. */
const MANY_SIGNS = 5;
const SIGN = 0.02;
/** Of a group: what lies in a figure is part of it. */
const INSIDE = 0.6;
/** Pixels of a square that is looked at, at one pixel a point, and the steps of light in it. */
const SQUARE = 8;
const LONGEST_SIDE = 2400;
const STEP = 36;
/** So many pages show the same at the same place: it is their paper. */
const REPEATED = 3;
const SAME_PLACE = 6;
const SAME_LOOK = 10;
/** Shares of the page that show something, and that have a deep color. */
const SEEN = 0.015;
const DEEP_PART = 0.02;
const SEEN_DRAWN = 0.03;
/** Of what can be seen of a group: squares with something in them. */
const FULL = 0.3;
/** Colors of a photo or a map, and of a plan. Paper has hardly more than one. */
const MANY_COLORS = 12;
const SOME_COLORS = 5;
/** Of the page: what covers more of it is its paper, when it is not full of colors. */
const WHOLE = 0.85;
/** Of the squares of a group: so few have text on them when nobody wrote on it. */
const WRITTEN = 0.15;
/** Steps of a color channel: what the picture changes, and how far its color is from white. */
const CHANGED = 16;
const DEEP = 60;
/** Steps of a color that count as another one, and the share of the squares it has at least. */
const SHADE = 24;
const LEAST_SHADE = 0.005;

const contentOf = node => [...(node.content || []), ...(node.children || []).flatMap(contentOf)];

/** What is left of a shape where it may be drawn. */
function visible({ box, clip }, pageBox) {
  const parts = [box, clip, pageBox].filter(Boolean);
  const own = [0, 1, 2, 3].map(side =>
    Math[side < 2 ? 'max' : 'min'](...parts.map(part => part[side]))
  );
  return own[2] > own[0] && own[3] > own[1] ? own : null;
}

/** Shapes in groups, each close to another one of its group. */
function groupsOf(shapes, room) {
  const sorted = [...shapes].sort((a, b) => a.seen[0] - b.seen[0]);
  const groups = [];
  let open = [];
  for (const shape of sorted) {
    const near = own =>
      own.shapes.some(other => gapsOf(other.seen, shape.seen).every(g => g <= room));
    open = open.filter(({ box }) => box[2] >= shape.seen[0] - room);
    const hosts = open.filter(
      group => gapsOf(group.box, shape.seen).every(gap => gap <= room) && near(group)
    );
    const host = hosts[0] || { shapes: [], box: shape.seen };
    if (!hosts.length) {
      groups.push(host);
      open.push(host);
    }
    for (const other of hosts.slice(1)) {
      host.shapes.push(...other.shapes);
      host.box = join(host.box, other.box);
      groups.splice(groups.indexOf(other), 1);
      open.splice(open.indexOf(other), 1);
    }
    host.shapes.push(shape);
    host.box = join(host.box, shape.seen);
  }
  return groups;
}

/** The text of an old recognition lies under its scan: the page is read, not described. */
const isScan = ({ characters }) =>
  characters.filter(({ text }) => text.isInvisible).length > 0.5 * characters.length &&
  characters.length > 0;

/** The groups of a page that are in no figure, by their place alone. */
function groupsOn(page, held, figures) {
  if (isScan(page)) return [];
  const size = areaOf(page.pageBox);
  const free = page.shapes.flatMap(shape => {
    const seen = shape.key && !held.has(shape.key) && visible(shape, page.pageBox);
    return seen ? [{ ...shape, seen }] : [];
  });
  const isLarge = ({ box }) =>
    areaOf(box) > SMALLEST * size && Math.min(widthOf(box), heightOf(box)) > SHORTEST;
  const pictures = groupsOf(
    free.filter(({ isPicture }) => isPicture),
    EDGE
  ).filter(isLarge);
  const corners = free.filter(
    ({ isPicture, isShading, hasCurves, points = 0, seen }) =>
      !isPicture && !isShading && (hasCurves || points > MANY_CORNERS) && areaOf(seen) > 4
  );
  const drawings =
    corners.length < FEWEST_SHAPES || corners.length > MOST_SHAPES
      ? []
      : groupsOf(corners, DRAWN_GAP).filter(
          group =>
            isLarge(group) &&
            group.shapes.length >= FEWEST_SHAPES &&
            !pictures.some(({ box }) => shareIn(group.box, box) > INSIDE)
        );
  return [
    ...pictures.map(group => ({ ...group, isPicture: true })),
    ...drawings.map(group => ({ ...group, isPicture: false }))
  ].filter(({ box }) => !figures.some(figure => shareIn(box, figure) > INSIDE));
}

const PATH = 2;
const PICTURE = 3;
const FORM = 5;
const DEEPEST = 8;
const NAME_BYTES = 200;

/** The pictures and paths of a page by their key, as `readPages` counts them. */
function drawnObjects(module, page) {
  const found = new Map();
  const walk = (count, get, key, depth) => {
    let [pictureAt, pathAt, formAt] = [0, 0, 0];
    for (let index = 0; index < count; index += 1) {
      const object = get(index);
      const type = module._FPDFPageObj_GetType(object);
      if (type === PICTURE) {
        found.set(`${key}i${pictureAt}`, object);
        pictureAt += 1;
      } else if (type === PATH) {
        found.set(`${key}p${pathAt}`, object);
        pathAt += 1;
      } else if (type === FORM && depth < DEEPEST) {
        walk(
          module._FPDFFormObj_CountObjects(object),
          inner => module._FPDFFormObj_GetObject(object, inner),
          `${key}${formAt}/`,
          depth + 1
        );
        formAt += 1;
      }
    }
  };
  walk(
    module._FPDFPage_CountObjects(page),
    index => module._FPDFPage_GetObject(page, index),
    '',
    0
  );
  return found;
}

/** The names of the marks around an object. */
function marksOn(module, object) {
  const names = [];
  const at = module.wasmExports.malloc(NAME_BYTES + 4);
  for (let index = 0; index < module._FPDFPageObj_CountMarks(object); index += 1) {
    const mark = module._FPDFPageObj_GetMark(object, index);
    module._FPDFPageObjMark_GetName(mark, at, NAME_BYTES, at + NAME_BYTES);
    const [length] = new Int32Array(module.HEAPU8.buffer, at + NAME_BYTES, 1);
    names.push(
      new TextDecoder('utf-16le').decode(module.HEAPU8.slice(at, at + Math.max(0, length - 2)))
    );
  }
  module.wasmExports.free(at);
  return names;
}

/** A page as it is seen, one pixel a point, also without some of its pictures. */
function openPage(module, document, index) {
  const page = module._FPDF_LoadPage(document, index);
  if (!page) return null;
  const at = module.wasmExports.malloc(8);
  const [wide, tall] = [module._FPDF_GetPageWidthF(page), module._FPDF_GetPageHeightF(page)];
  const scale = Math.min(1, LONGEST_SIDE / Math.max(wide, tall));
  const [width, height] = [Math.ceil(wide * scale), Math.ceil(tall * scale)];
  // The page can be turned, so three of its points tell where all others are.
  const point = (x, y) => {
    module._FPDF_PageToDevice(page, 0, 0, width * 16, height * 16, 0, x, y, at, at + 4);
    return [...new Int32Array(module.HEAPU8.buffer, at, 2)].map(value => value / 16);
  };
  const [zero, right, up] = [point(0, 0), point(1000, 0), point(0, 1000)];
  module.wasmExports.free(at);
  const corner = (x, y) =>
    [0, 1].map(
      axis => zero[axis] + ((right[axis] - zero[axis]) * x + (up[axis] - zero[axis]) * y) / 1000
    );
  const placeOf = ([l, b, r, t]) => {
    const [one, other] = [corner(l, b), corner(r, t)];
    return [0, 1, 0, 1].map((axis, no) => Math[no < 2 ? 'min' : 'max'](one[axis], other[axis]));
  };
  const draw = () => {
    const bitmap = module._FPDFBitmap_Create(width, height, 0);
    module._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    module._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 0);
    const from = module._FPDFBitmap_GetBuffer(bitmap);
    const data = module.HEAPU8.slice(from, from + width * height * 4);
    module._FPDFBitmap_Destroy(bitmap);
    return data;
  };
  let objects = null;
  return {
    width,
    height,
    placeOf,
    draw,
    /** Makes pictures so small that nobody sees them, and keeps the rest of the page. */
    hide(shapes) {
      objects ??= drawnObjects(module, page);
      for (const { key } of shapes)
        if (objects.has(key))
          module._FPDFPageObj_Transform(objects.get(key), 0, 0, 0, 0, -9999, -9999);
    },
    /** Whether the author of the file marked all of these as decoration. */
    isDecoration(shapes) {
      objects ??= drawnObjects(module, page);
      return shapes.every(
        ({ key }) => objects.has(key) && marksOn(module, objects.get(key)).includes('Artifact')
      );
    },
    close: () => module._FPDF_ClosePage(page)
  };
}

/** Squares of a picture of a page that something covers. */
function coveredIn({ width, height, placeOf }, boxes) {
  const columns = Math.ceil(width / SQUARE);
  const covered = new Uint8Array(columns * Math.ceil(height / SQUARE));
  for (const box of boxes) {
    const [x0, y0, x1, y1] = placeOf(box);
    const [right, low] = [Math.min(width - 1, x1), Math.min(height - 1, y1)];
    for (let y = Math.floor(Math.max(0, y0) / SQUARE); y <= Math.floor(low / SQUARE); y += 1)
      for (let x = Math.floor(Math.max(0, x0) / SQUARE); x <= Math.floor(right / SQUARE); x += 1)
        covered[y * columns + x] = 1;
  }
  return covered;
}

/** The range of light and the mean color of a square. */
function squareAt(data, width, column, row) {
  let [low, high] = [255, 0];
  const sums = [0, 0, 0];
  for (let y = row * SQUARE; y < (row + 1) * SQUARE; y += 1) {
    for (let x = column * SQUARE; x < (column + 1) * SQUARE; x += 1) {
      const at = (y * width + x) * 4;
      const light = (data[at] + 2 * data[at + 1] + data[at + 2]) / 4;
      if (light < low) low = light;
      if (light > high) high = light;
      for (let channel = 0; channel < 3; channel += 1) sums[channel] += data[at + channel];
    }
  }
  return { range: high - low, color: sums.map(sum => sum / SQUARE ** 2) };
}

/**
 * What a group shows where no text and no figure lies on it: the squares it changes, those with
 * something in them, those of a deep color, and how many colors it has.
 */
function lookOf({ width, height, placeOf }, covered, box, [before, after]) {
  const columns = Math.ceil(width / SQUARE);
  const [x0, y0, x1, y1] = placeOf(box);
  let [all, free, own, seen, deep] = [0, 0, 0, 0, 0];
  const shades = new Map();
  const look = new Array(64).fill(null);
  const first = at => Math.max(0, Math.ceil(at / SQUARE));
  for (let row = first(y0); (row + 1) * SQUARE <= Math.min(y1, height); row += 1) {
    for (let column = first(x0); (column + 1) * SQUARE <= Math.min(x1, width); column += 1) {
      all += 1;
      if (covered[row * columns + column]) continue;
      free += 1;
      const now = squareAt(before, width, column, row);
      const then = after && squareAt(after, width, column, row);
      if (then && now.color.every((value, at) => Math.abs(value - then.color[at]) < CHANGED))
        continue;
      own += 1;
      if (now.range - (then?.range ?? 0) >= STEP) seen += 1;
      if (Math.min(...now.color) < 255 - DEEP) deep += 1;
      const shade = now.color.map(value => Math.round(value / SHADE)).join();
      shades.set(shade, (shades.get(shade) || 0) + 1);
      const cell =
        8 * Math.floor((8 * (row * SQUARE - y0)) / (y1 - y0)) +
        Math.floor((8 * (column * SQUARE - x0)) / (x1 - x0));
      look[cell] ??= now.color;
    }
  }
  return {
    all,
    free,
    own,
    seen,
    deep,
    shades: [...shades.values()].filter(count => count > LEAST_SHADE * own).length,
    ofPage: (SQUARE * SQUARE) / (width * height),
    look: look.map(color => color ?? [-1, -1, -1]).flat()
  };
}

/** The same picture at the same place of two pages, where neither has text over it. */
function isSame(one, other) {
  if (one.box.some((side, at) => Math.abs(side - other.box[at]) > SAME_PLACE)) return false;
  let [sum, count] = [0, 0];
  one.look.forEach((value, at) => {
    if (value < 0 || other.look[at] < 0) return;
    sum += Math.abs(value - other.look[at]);
    count += 1;
  });
  return count > 0 && sum / count < SAME_LOOK;
}

/**
 * @param {Uint8Array} bytes
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 * @param {boolean} [isOfAuthor] - The plan is the structure of the author: pictures that are marked
 *   as decoration stay that.
 * @returns {Promise<Object[]>} `{ page, box, shapes, isPicture }` with what can be seen of it.
 */
export async function findLostPictures(bytes, plan, pages, isOfAuthor = false) {
  const held = pages.map(() => new Set());
  for (const { page, keys = [] } of plan.children.flatMap(contentOf))
    for (const key of keys) held[page]?.add(key);
  const figures = pages.map(() => []);
  const visit = node => {
    const page = contentOf(node)[0]?.page;
    if (node.role === 'Figure' && figures[page]) {
      const keys = new Set(contentOf(node).flatMap(({ keys: own = [] }) => own));
      const boxes = pages[page].shapes.flatMap(shape =>
        keys.has(shape.key) ? [visible(shape, pages[page].pageBox)].filter(Boolean) : []
      );
      if (boxes.length) figures[page].push(boxes.reduce(join));
    }
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  const wanted = pages.flatMap((page, at) => {
    const groups = groupsOn(page, held[at], figures[at]);
    return groups.length ? [{ page, at, groups }] : [];
  });
  if (!wanted.length) return [];
  const { module } = await usePdfium();
  const from = module.wasmExports.malloc(bytes.length);
  module.HEAPU8.set(bytes, from);
  const document = module._FPDF_LoadMemDocument(from, bytes.length, 0);
  const found = [];
  try {
    for (const { page, at, groups } of document ? wanted : []) {
      const picture = openPage(module, document, page.index);
      if (!picture) continue;
      const before = picture.draw();
      const letters = page.characters.filter(({ code }) => code > 32).map(({ box }) => box);
      for (const group of groups) {
        const others = figures[at].filter(box => common(box, group.box) > 0);
        const covered = coveredIn(picture, [...letters, ...others]);
        if (isOfAuthor && picture.isDecoration(group.shapes)) continue;
        let without = null;
        if (group.isPicture) {
          picture.hide(group.shapes);
          without = picture.draw();
        }
        found.push({
          ...group,
          at,
          page: page.index,
          ...lookOf(picture, covered, group.box, [before, without])
        });
      }
      picture.close();
    }
  } finally {
    if (document) module._FPDF_CloseDocument(document);
    module.wasmExports.free(from);
  }
  for (const one of found)
    one.pages = new Set(found.filter(other => isSame(one, other)).map(({ page }) => page)).size;
  return found.filter(one => isPicture(one, pages[one.at]));
}

/** Whether a group is a picture, and not the paper, the ground of a table or a frame. */
function isPicture(group, { pageBox }) {
  const { pages, all, free, own, seen, deep, shades, ofPage, box } = group;
  if (pages >= REPEATED) return false;
  const isWritten = all - free > WRITTEN * all;
  if (!group.isPicture) return !isWritten && seen * ofPage >= SEEN_DRAWN;
  if (shades >= MANY_COLORS && deep * ofPage >= DEEP_PART) return true;
  if (areaOf(box) > WHOLE * areaOf(pageBox) || shades < SOME_COLORS) return false;
  const isFull = seen >= FULL * own && seen * ofPage >= SEEN;
  return isFull || (!isWritten && (seen * ofPage >= SEEN || deep * ofPage >= DEEP_PART));
}

const middleOf = (box, axis) => (box[axis] + box[axis + 2]) / 2;
const isAt = (box, other) =>
  [0, 1].every(axis => {
    const middle = middleOf(box, axis);
    return middle > other[axis] && middle < other[axis + 2];
  });

/** Where a picture is read: behind what is written on it, else behind what stands above it. */
function placeFor({ box }, nodes) {
  const placed = nodes.filter(node => node.box);
  const host = placed.find(({ role, box: own }) => role === 'Table' && isAt(box, own));
  if (host) return host;
  const onIt = placed.filter(node => node.role !== 'Figure' && isAt(node.box, box));
  if (onIt.length) return onIt.at(-1);
  return placed.findLast(
    ({ box: own }) => own[1] >= middleOf(box, 1) && own[0] < box[2] && own[2] > box[0]
  );
}

/** The cell of a table a picture lies in, when a row and a column show it. */
function cellFor({ page, box }, table, boxOf) {
  const rows = [];
  const visit = node => {
    if (node.role === 'TR') rows.push(node.children || []);
    else node.children?.forEach(visit);
  };
  visit(table);
  if (rows.some(row => row.some(({ rowSpan, colSpan }) => rowSpan || colSpan))) return null;
  const spans = (cells, axis) => {
    const boxes = cells.map(cell => boxOf(cell, page)).filter(Boolean);
    if (!boxes.length) return null;
    const own = boxes.reduce(join);
    return [own[axis], own[axis + 2]];
  };
  const isOn = (span, axis) =>
    span && middleOf(box, axis) > span[0] - 2 && middleOf(box, axis) < span[1] + 2;
  const own = rows.filter(row => isOn(spans(row, 1), 1));
  const columns = [...new Set(rows.flatMap(row => [...row.keys()]))].filter(at =>
    isOn(
      spans(
        rows.flatMap(row => row[at] ?? []),
        0
      ),
      0
    )
  );
  return own.length === 1 && columns.length === 1 ? (own[0][columns[0]] ?? null) : null;
}

/** Whether charts stand on a picture. Their words are theirs, so they are gathered before it. */
export function isUnderCharts({ page, box, isPicture: isImage }, pages) {
  if (!isImage) return false;
  const { characters, shapes, pageBox } = pages[page];
  const own = shapes.map(shape => ({ ...shape, box: visible(shape, pageBox) ?? shape.box }));
  return provenCharts(linesOf(characters), own, areaOf(pageBox)).some(
    chart => shareIn(chart.box, box) > INSIDE && areaOf(chart.box) < 0.5 * areaOf(box)
  );
}

/**
 * Puts pictures nobody holds into the plan, each as one figure.
 *
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages
 * @param {Object[]} lost - From `findLostPictures`. Each gets its `node`.
 */
export function placeLostPictures(plan, pages, lost) {
  let id = 0;
  const count = node => {
    id = Math.max(id, node.id || 0);
    node.children?.forEach(count);
  };
  plan.children.forEach(count);
  const isOnPage = (node, page) => contentOf(node).some(own => own.page === page);
  const boxOf = (node, page) => {
    const keys = new Set(contentOf(node).flatMap(own => (own.page === page ? own.keys || [] : [])));
    const boxes = pages[page].characters.filter(({ text }) => keys.has(text.key));
    return boxes.length ? boxes.map(({ box }) => box).reduce(join) : null;
  };
  for (const group of lost) {
    const { page, box, shapes, isPicture: isImage } = group;
    const nodes = plan.children.filter(node => isOnPage(node, page));
    const keys = [...new Set(shapes.map(({ key }) => key))];
    // Signs on a map, each a figure of its own, are part of it.
    const signs = nodes.filter(
      node =>
        node.role === 'Figure' &&
        !node.alt &&
        !node.children?.length &&
        node.box &&
        shareIn(node.box, box) > 0.9 &&
        areaOf(node.box) < SIGN * areaOf(box)
    );
    const parts = signs.length >= MANY_SIGNS ? signs : [];
    const node = {
      id: (id += 1),
      role: 'Figure',
      alt: '',
      box: box.map(value => Math.round(value * 100) / 100),
      isPicture: isImage,
      content: [{ page, keys }, ...parts.flatMap(contentOf)]
    };
    group.node = node;
    const others = nodes.filter(own => !parts.includes(own));
    const before = placeFor(group, others);
    const cell = before?.role === 'Table' && cellFor(group, before, boxOf);
    if (cell) {
      const { content, text, ...rest } = cell;
      const said = content?.length
        ? [{ id: (id += 1), role: 'P', text, content, box: boxOf(cell, page) }]
        : [];
      for (const key of Object.keys(cell)) if (!(key in rest)) delete cell[key];
      cell.children = [...(cell.children || said), node];
    } else {
      const first = plan.children.findIndex(own => others.includes(own));
      const later = plan.children.findIndex(own => (contentOf(own)[0]?.page ?? -1) > page);
      const end = later < 0 ? plan.children.length : later;
      const at = before ? plan.children.indexOf(before) + 1 : first < 0 ? end : first;
      plan.children.splice(at, 0, node);
    }
    if (parts.length) plan.children = plan.children.filter(own => !parts.includes(own));
  }
}

/** The pictures of a plan by their figure, to find those that a later step drops. */
export function picturesIn(plan) {
  const found = [];
  const visit = node => {
    if (node.role === 'Figure')
      for (const { page, keys = [] } of contentOf(node))
        if (keys.length) found.push({ page, keys });
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
  return found;
}

/** The pages on which a picture that was known is in no figure any more. */
export function pagesWithLoss(known, plan) {
  const held = new Set(
    picturesIn(plan).flatMap(({ page, keys }) => keys.map(key => `${page}:${key}`))
  );
  return new Set(
    known
      .filter(({ page, keys }) => !keys.some(key => held.has(`${page}:${key}`)))
      .map(({ page }) => page)
  );
}
