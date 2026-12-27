// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import { xmlEscape } from '../ooxml/opcPackage.js';

/**
 * Icons on slides, as native PowerPoint shapes: each icon is a freeform
 * (`a:custGeom`) drawn with a line in a colour of the template, so it stays
 * sharp at every size and the user can recolour or resize it in PowerPoint.
 *
 * The icons are the outline set of Heroicons (MIT, Tailwind Labs), the set
 * iHub's own user interface uses; `heroicons-outline.json` holds the path
 * data of each 24 × 24 icon by name, copied unchanged from the `heroicons`
 * package (version 2.2.0).
 */

const require = createRequire(import.meta.url);
const ICONS = require('./heroicons-outline.json');

/** The size of the icons' view box. */
const VIEW = 24;
/** Path coordinates are written in thousandths of the view box unit. */
const SCALE = 1000;
/** The icons' stroke width in view box units. */
const STROKE = 1.5;

/** Names people and models use for an icon, mapped to the set's name. */
const ALIASES = {
  idea: 'light-bulb',
  lightbulb: 'light-bulb',
  bulb: 'light-bulb',
  security: 'shield-check',
  shield: 'shield-check',
  lock: 'lock-closed',
  search: 'magnifying-glass',
  magnifier: 'magnifying-glass',
  settings: 'cog-6-tooth',
  gear: 'cog-6-tooth',
  cog: 'cog-6-tooth',
  user: 'user',
  people: 'user-group',
  team: 'user-group',
  users: 'users',
  chart: 'chart-bar',
  'bar-chart': 'chart-bar',
  growth: 'arrow-trending-up',
  trend: 'arrow-trending-up',
  'trending-up': 'arrow-trending-up',
  decline: 'arrow-trending-down',
  money: 'banknotes',
  euro: 'currency-euro',
  dollar: 'currency-dollar',
  cloud: 'cloud',
  database: 'circle-stack',
  server: 'server-stack',
  document: 'document-text',
  file: 'document',
  mail: 'envelope',
  email: 'envelope',
  calendar: 'calendar-days',
  time: 'clock',
  clock: 'clock',
  check: 'check-circle',
  done: 'check-circle',
  warning: 'exclamation-triangle',
  alert: 'exclamation-triangle',
  error: 'x-circle',
  info: 'information-circle',
  question: 'question-mark-circle',
  star: 'star',
  heart: 'heart',
  rocket: 'rocket-launch',
  launch: 'rocket-launch',
  target: 'viewfinder-circle',
  globe: 'globe-alt',
  world: 'globe-europe-africa',
  home: 'home',
  building: 'building-office-2',
  company: 'building-office-2',
  chat: 'chat-bubble-left-right',
  message: 'chat-bubble-left',
  ai: 'sparkles',
  sparkle: 'sparkles',
  magic: 'sparkles',
  bolt: 'bolt',
  energy: 'bolt',
  fast: 'bolt',
  speed: 'bolt',
  code: 'code-bracket',
  cpu: 'cpu-chip',
  chip: 'cpu-chip',
  link: 'link',
  puzzle: 'puzzle-piece',
  integration: 'puzzle-piece',
  key: 'key',
  flag: 'flag',
  map: 'map',
  location: 'map-pin',
  pin: 'map-pin',
  phone: 'phone',
  book: 'book-open',
  learning: 'academic-cap',
  education: 'academic-cap',
  trophy: 'trophy',
  award: 'trophy',
  gift: 'gift',
  cart: 'shopping-cart',
  shop: 'shopping-bag',
  truck: 'truck',
  delivery: 'truck',
  scale: 'scale',
  legal: 'scale',
  law: 'scale',
  eye: 'eye',
  share: 'share',
  download: 'arrow-down-tray',
  upload: 'arrow-up-tray',
  refresh: 'arrow-path',
  cycle: 'arrow-path',
  arrow: 'arrow-right',
  'arrow-right': 'arrow-right',
  plus: 'plus-circle',
  minus: 'minus-circle',
  list: 'list-bullet',
  filter: 'funnel',
  funnel: 'funnel',
  layers: 'square-3-stack-3d',
  stack: 'square-3-stack-3d',
  cube: 'cube',
  product: 'cube',
  wrench: 'wrench-screwdriver',
  tools: 'wrench-screwdriver',
  support: 'lifebuoy',
  help: 'lifebuoy',
  handshake: 'hand-raised',
  bell: 'bell',
  notification: 'bell',
  camera: 'camera',
  photo: 'photo',
  image: 'photo',
  video: 'video-camera',
  microphone: 'microphone',
  presentation: 'presentation-chart-bar',
  clipboard: 'clipboard-document-check',
  checklist: 'clipboard-document-check',
  folder: 'folder',
  archive: 'archive-box',
  fingerprint: 'finger-print',
  identity: 'identification',
  beaker: 'beaker',
  science: 'beaker',
  research: 'beaker',
  sun: 'sun',
  moon: 'moon',
  fire: 'fire',
  leaf: 'globe-europe-africa'
};

/** All icon names of the set, sorted. */
export const ICON_NAMES = Object.freeze(Object.keys(ICONS).sort((a, b) => a.localeCompare(b)));

/**
 * The set's name for an icon: its own name (`light-bulb`), with an `-icon`
 * suffix or camel case tolerated (`LightBulbIcon`), or a common alias (`idea`).
 *
 * @param {unknown} name
 * @returns {string|null}
 */
export function iconName(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const plain = name
    .trim()
    .replace(/Icon$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-icon$/, '');
  if (Object.hasOwn(ICONS, plain)) return plain;
  if (Object.hasOwn(ALIASES, plain)) return ALIASES[plain];
  return null;
}

/**
 * Names close to an unknown one, for the warning: names that share a word with it.
 *
 * @param {string} name
 * @returns {string[]} At most five.
 */
export function similarIcons(name) {
  const words = String(name || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word.length > 2);
  if (!words.length) return [];
  return ICON_NAMES.filter(icon => words.some(word => icon.includes(word))).slice(0, 5);
}

// --- SVG path data to DrawingML -----------------------------------------------------

const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** The commands of SVG path data with their numbers: `[{ cmd: 'M', args: [x, y] }, …]`. */
function tokenize(d) {
  const commands = [];
  const pattern = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/g;
  let current = null;
  for (const [, cmd, number] of d.matchAll(pattern)) {
    if (cmd) {
      current = { cmd, args: [] };
      commands.push(current);
    } else if (current) {
      current.args.push(Number(number));
    }
  }
  // A command with more numbers than it takes repeats (an `M` repeats as `L`).
  const out = [];
  for (const { cmd, args } of commands) {
    const count = ARGS[cmd.toUpperCase()];
    if (!count) {
      out.push({ cmd, args: [] });
      continue;
    }
    for (let i = 0; i + count <= args.length; i += count) {
      const repeated = i === 0 ? cmd : cmd === 'M' ? 'L' : cmd === 'm' ? 'l' : cmd;
      out.push({ cmd: repeated, args: args.slice(i, i + count) });
    }
  }
  return out;
}

/**
 * Cubic Bézier segments for an SVG elliptical arc (endpoint parameterisation,
 * SVG 1.1 appendix F.6), each at most a quarter turn.
 *
 * @returns {Array<number[]>} `[c1x, c1y, c2x, c2y, x, y]` per segment.
 */
export function arcToCubics(x1, y1, rxIn, ryIn, angle, largeArc, sweep, x2, y2) {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!rx || !ry) return [[x1, y1, x2, y2, x2, y2]];
  const phi = (angle * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const factor = (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (factor * rx * y1p) / ry;
  const cyp = (-factor * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angleOf = (ux, uy, vx, vy) => {
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    const dot = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
    return sign * Math.acos(Math.max(-1, Math.min(1, dot)));
  };
  const theta = angleOf(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angleOf((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const segments = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / segments;
  const k = (4 / 3) * Math.tan(step / 4);
  const point = (t, ox = 0, oy = 0) => {
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    return [cos * ex - sin * ey + cx + ox, sin * ex + cos * ey + cy + oy];
  };
  const out = [];
  for (let i = 0; i < segments; i += 1) {
    const t1 = theta + i * step;
    const t2 = t1 + step;
    const [sx, sy] = point(t1);
    const [ex, ey] = point(t2);
    const d1 = [-rx * Math.sin(t1), ry * Math.cos(t1)];
    const d2 = [-rx * Math.sin(t2), ry * Math.cos(t2)];
    const c1 = [sx + k * (cos * d1[0] - sin * d1[1]), sy + k * (sin * d1[0] + cos * d1[1])];
    const c2 = [ex - k * (cos * d2[0] - sin * d2[1]), ey - k * (sin * d2[0] + cos * d2[1])];
    out.push([c1[0], c1[1], c2[0], c2[1], ex, ey]);
  }
  // The last point is exactly the arc's end.
  out[out.length - 1][4] = x2;
  out[out.length - 1][5] = y2;
  return out;
}

/**
 * SVG path data as absolute drawing commands: `moveTo`, `lnTo`, `cubicBezTo`
 * and `close`, with their points.
 *
 * @param {string} d
 * @returns {Array<{ op: string, points: number[] }>}
 */
export function pathCommands(d) {
  const out = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let lastControl = null;
  for (const { cmd, args } of tokenize(d)) {
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    let control = null;
    switch (cmd.toUpperCase()) {
      case 'M':
        x = args[0] + ox;
        y = args[1] + oy;
        startX = x;
        startY = y;
        out.push({ op: 'moveTo', points: [x, y] });
        break;
      case 'L':
        x = args[0] + ox;
        y = args[1] + oy;
        out.push({ op: 'lnTo', points: [x, y] });
        break;
      case 'H':
        x = args[0] + (rel ? x : 0);
        out.push({ op: 'lnTo', points: [x, y] });
        break;
      case 'V':
        y = args[0] + (rel ? y : 0);
        out.push({ op: 'lnTo', points: [x, y] });
        break;
      case 'C': {
        const points = [
          args[0] + ox,
          args[1] + oy,
          args[2] + ox,
          args[3] + oy,
          args[4] + ox,
          args[5] + oy
        ];
        out.push({ op: 'cubicBezTo', points });
        control = [points[2], points[3]];
        x = points[4];
        y = points[5];
        break;
      }
      case 'S': {
        const c1 = lastControl ? [2 * x - lastControl[0], 2 * y - lastControl[1]] : [x, y];
        const points = [c1[0], c1[1], args[0] + ox, args[1] + oy, args[2] + ox, args[3] + oy];
        out.push({ op: 'cubicBezTo', points });
        control = [points[2], points[3]];
        x = points[4];
        y = points[5];
        break;
      }
      case 'Q': {
        // A quadratic curve as the cubic one it equals.
        const [qx, qy, ex, ey] = [args[0] + ox, args[1] + oy, args[2] + ox, args[3] + oy];
        out.push({
          op: 'cubicBezTo',
          points: [
            x + (2 / 3) * (qx - x),
            y + (2 / 3) * (qy - y),
            ex + (2 / 3) * (qx - ex),
            ey + (2 / 3) * (qy - ey),
            ex,
            ey
          ]
        });
        x = ex;
        y = ey;
        break;
      }
      case 'T': {
        x = args[0] + ox;
        y = args[1] + oy;
        out.push({ op: 'lnTo', points: [x, y] });
        break;
      }
      case 'A': {
        const ex = args[5] + ox;
        const ey = args[6] + oy;
        for (const points of arcToCubics(
          x,
          y,
          args[0],
          args[1],
          args[2],
          args[3] ? 1 : 0,
          args[4] ? 1 : 0,
          ex,
          ey
        )) {
          out.push({ op: 'cubicBezTo', points });
        }
        x = ex;
        y = ey;
        break;
      }
      case 'Z':
        out.push({ op: 'close', points: [] });
        x = startX;
        y = startY;
        break;
      default:
        break;
    }
    lastControl = control;
  }
  return out;
}

const pt = (px, py) => `<a:pt x="${Math.round(px * SCALE)}" y="${Math.round(py * SCALE)}"/>`;

/** The `a:path` children for drawing commands. */
function pathXml(commands) {
  return commands
    .map(({ op, points }) => {
      if (op === 'close') return '<a:close/>';
      const pts = [];
      for (let i = 0; i < points.length; i += 2) pts.push(pt(points[i], points[i + 1]));
      return `<a:${op}>${pts.join('')}</a:${op}>`;
    })
    .join('');
}

/** The drawing commands of an icon, for a writer that draws its own shapes ({@link pathCommands}). */
export const iconCommands = name => ICONS[name].flatMap(pathCommands);

const geometryCache = new Map();

/** The `a:custGeom` of an icon (cached by name). */
function iconGeometry(name) {
  if (!geometryCache.has(name)) {
    const size = VIEW * SCALE;
    const paths = ICONS[name]
      .map(
        d =>
          `<a:path w="${size}" h="${size}" fill="none" extrusionOk="0">${pathXml(pathCommands(d))}</a:path>`
      )
      .join('');
    geometryCache.set(
      name,
      `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>${paths}</a:pathLst></a:custGeom>`
    );
  }
  return geometryCache.get(name);
}

/**
 * An icon as a shape: a freeform in a square, drawn with a round line in a colour.
 *
 * @param {Object} params
 * @param {number} params.id - Shape id, unique on the slide.
 * @param {string} params.name - The icon's name in the set (see {@link iconName}).
 * @param {{ x: number, y: number, cx: number, cy: number }} params.rect - EMU; the icon is
 *   centred in it at the size of its shorter side.
 * @param {string} params.color - Hex, no `#`, or a scheme colour as `scheme:accent1`.
 * @param {number} [params.rotation] - Degrees, clockwise.
 * @returns {string} `p:sp` XML.
 */
export function iconShape({ id, name, rect, color, rotation = 0 }) {
  const side = Math.max(1, Math.round(Math.min(rect.cx, rect.cy)));
  const x = Math.round(rect.x + (rect.cx - side) / 2);
  const y = Math.round(rect.y + (rect.cy - side) / 2);
  const width = Math.max(3175, Math.round((side * STROKE) / VIEW));
  const fill = colorFill(color);
  const rot = rotation ? ` rot="${Math.round(rotation * 60000)}"` : '';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(`Icon ${name}`)}" descr="${xmlEscape(name)}"/><p:cNvSpPr><a:spLocks noChangeAspect="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${rot}><a:off x="${x}" y="${y}"/><a:ext cx="${side}" cy="${side}"/></a:xfrm>${iconGeometry(name)}<a:noFill/><a:ln w="${width}" cap="rnd">${fill}<a:round/></a:ln></p:spPr></p:sp>`;
}

/**
 * A solid fill for a colour: a hex value (`1E3A8A`) or a theme colour (`scheme:accent1`).
 *
 * @param {string} color
 * @returns {string}
 */
export function colorFill(color) {
  if (typeof color === 'string' && color.startsWith('scheme:')) {
    return `<a:solidFill><a:schemeClr val="${xmlEscape(color.slice(7))}"/></a:solidFill>`;
  }
  return `<a:solidFill><a:srgbClr val="${xmlEscape(color || '262626')}"/></a:solidFill>`;
}
