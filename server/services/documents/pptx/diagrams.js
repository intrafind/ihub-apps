// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { iconName, similarIcons } from './icons.js';
import { EMU_PER_INCH } from './pptxXml.js';
import { styleOf, toneName } from '../../../../shared/slideTones.js';

/**
 * Ready-made diagrams of a generated slide: a 2 × 2 matrix, a timeline, a
 * funnel, an agenda and a quote. The model gives their content; the layout is
 * computed here, as shapes of the free canvas (`canvas.js`), so a small model
 * gets a designed slide without placing anything itself.
 */

export const DIAGRAMS = Object.freeze(['matrix', 'timeline', 'funnel', 'agenda', 'quote']);

export const DIAGRAM_LIMITS = Object.freeze({ timeline: 8, funnel: 6, agenda: 8 });

const IN = EMU_PER_INCH;
const text = (value, max) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, max) : '';

function toneOf(item, fallback) {
  const tone = toneName(item?.tone);
  if (tone) return tone;
  if (item?.highlight === true || item?.current === true) return 'accent';
  return fallback;
}

/** An item's icon, or nothing with a warning when the name is no icon. */
function iconOf(item, warn, where) {
  if (!item?.icon) return null;
  const name = iconName(item.icon);
  if (!name) {
    const similar = similarIcons(String(item.icon));
    warn(
      `${where}: "${text(item.icon, 40)}" is not an icon and was left out${similar.length ? `. Similar: ${similar.join(', ')}` : ''}`
    );
  }
  return name;
}

const asItems = value =>
  (Array.isArray(value) ? value : [])
    .map(item => (typeof item === 'string' ? { title: item } : item))
    .filter(item => item && typeof item === 'object' && !Array.isArray(item));

/**
 * Check and normalise a diagram from the model.
 *
 * @param {string} kind - One of {@link DIAGRAMS}.
 * @param {unknown} value
 * @param {(message: string) => void} warn
 * @returns {Object|null}
 */
export function sanitizeDiagram(kind, value, warn) {
  if (kind === 'quote' && typeof value === 'string')
    return sanitizeDiagram(kind, { text: value }, warn);
  if (!value || typeof value !== 'object') {
    warn(
      `"${kind}" must be an object or a list (see the tool description); the ${kind} was left out`
    );
    return null;
  }
  if (kind === 'quote') {
    const body = text(value.text ?? value.quote, 600);
    if (!body) {
      warn('"quote" has no "text"; the quote was left out');
      return null;
    }
    const quote = value;
    return {
      text: body,
      author: text(quote.author ?? quote.name, 120),
      role: text(quote.role ?? quote.source, 160)
    };
  }
  if (kind === 'matrix') {
    const items = asItems(value.quadrants ?? value.items ?? (Array.isArray(value) ? value : []));
    if (items.length !== 4) {
      warn(
        `"matrix" needs exactly 4 quadrants (top left, top right, bottom left, bottom right), not ${items.length}`
      );
      if (items.length < 2) return null;
    }
    return {
      xAxis: text(value.xAxis ?? value.x, 80),
      yAxis: text(value.yAxis ?? value.y, 80),
      quadrants: [0, 1, 2, 3].map(i => {
        const item = items[i] || {};
        return {
          title: text(item.title ?? item.label, 120),
          text: text(item.text, 400),
          tone: toneOf(item, i === 1 ? 'accent' : 'light'),
          icon: iconOf(item, warn, `matrix quadrant ${i + 1}`)
        };
      })
    };
  }
  const limit = DIAGRAM_LIMITS[kind];
  const raw = asItems(Array.isArray(value) ? value : (value.items ?? value.stages ?? value.events));
  if (raw.length > limit) warn(`only the first ${limit} items of "${kind}" were kept`);
  const items = raw.slice(0, limit).map((item, i) => ({
    date: text(item.date ?? item.when ?? item.label, 40),
    title: text(item.title ?? item.name ?? (kind === 'funnel' ? item.label : ''), 160),
    value: text(item.value, 40),
    text: text(item.text ?? item.description, 400),
    tone: toneOf(item, kind === 'agenda' ? 'light' : 'dark'),
    current: item.current === true || item.highlight === true,
    icon: iconOf(item, warn, `${kind} item ${i + 1}`)
  }));
  const kept = items.filter(item => item.title || item.text || item.value || item.date);
  if (kept.length < (kind === 'agenda' ? 1 : 2)) {
    warn(`"${kind}" needs at least ${kind === 'agenda' ? 1 : 2} items`);
    return null;
  }
  return { items: kept };
}

// --- Layout ---------------------------------------------------------------------

/** A plain text shape. */
const label = (rect, content, { size = 14, bold = false, align, valign, color, name } = {}) => ({
  kind: 'text',
  rect,
  text: content,
  size,
  bold,
  align: align || null,
  valign: valign || null,
  color,
  name
});

/** A box in a tone with an icon and its text: the rectangle, the icon, the text. */
function panel(rect, item, ctx, { name, size = 14 }) {
  const style = styleOf(ctx.styles, item.tone);
  const pad = Math.round(0.15 * IN);
  const shapes = [{ kind: 'rect', rect, fill: { tone: item.tone }, name }];
  let top = rect.y + pad;
  if (item.icon) {
    const side = Math.round(0.36 * IN);
    shapes.push({
      kind: 'icon',
      icon: item.icon,
      rect: { x: rect.x + pad, y: top, cx: side, cy: side },
      color: { hex: style.label },
      name: `${name} icon`
    });
    top += side + Math.round(0.1 * IN);
  }
  const body = [item.title ? `**${item.title}**` : '', item.text].filter(Boolean).join('\n');
  if (body) {
    shapes.push(
      label(
        {
          x: rect.x + pad,
          y: top,
          cx: rect.cx - 2 * pad,
          cy: Math.max(1, rect.y + rect.cy - pad - top)
        },
        body,
        { size, color: { hex: style.text }, name: `${name} text` }
      )
    );
  }
  return shapes;
}

function matrixShapes(matrix, rect, ctx) {
  const axis = Math.round(0.4 * IN);
  const gap = Math.round(0.1 * IN);
  const left = matrix.yAxis ? axis : 0;
  const bottom = matrix.xAxis ? axis : 0;
  const grid = { x: rect.x + left, y: rect.y, cx: rect.cx - left, cy: rect.cy - bottom };
  const w = (grid.cx - gap) / 2;
  const h = (grid.cy - gap) / 2;
  const longest = Math.max(...matrix.quadrants.map(q => q.title.length + q.text.length));
  const size = longest > 220 ? 13 : longest > 120 ? 15 : 18;
  const shapes = [];
  matrix.quadrants.forEach((quadrant, i) => {
    const r = {
      x: grid.x + (i % 2) * (w + gap),
      y: grid.y + Math.floor(i / 2) * (h + gap),
      cx: w,
      cy: h
    };
    shapes.push(...panel(r, quadrant, ctx, { name: `Quadrant ${i + 1}`, size }));
  });
  const muted = { hex: ctx.styles.muted };
  if (matrix.yAxis) {
    // A vertical label: a box as wide as the grid is tall, turned a quarter to the left.
    const cx = grid.cy;
    const cy = axis;
    shapes.push({
      ...label(
        { x: rect.x + axis / 2 - cx / 2, y: grid.y + grid.cy / 2 - cy / 2, cx, cy },
        `${matrix.yAxis} →`,
        { size: 13, bold: true, align: 'ctr', valign: 'ctr', color: muted, name: 'Y axis' }
      ),
      rotation: 270
    });
  }
  if (matrix.xAxis) {
    shapes.push(
      label({ x: grid.x, y: grid.y + grid.cy, cx: grid.cx, cy: axis }, `${matrix.xAxis} →`, {
        size: 13,
        bold: true,
        align: 'ctr',
        valign: 'ctr',
        color: muted,
        name: 'X axis'
      })
    );
  }
  return shapes;
}

/** About how tall a text of `chars` characters is at a size in a width (EMU), with its title line. */
function textBlockHeight(item, width, size) {
  const perLine = Math.max(1, width / (size * 0.5 * 12700));
  const lines = value => (value ? Math.ceil((value.length * 1.05) / perLine) : 0);
  return (lines(item.title) + lines(item.text)) * size * 1.25 * 12700;
}

/**
 * A timeline: the dates on a line, each with a marker, and below each date a
 * box with what happens; the current one in the highlight colour.
 */
function timelineShapes({ items }, rect, ctx) {
  const n = items.length;
  const gap = Math.round(0.2 * IN);
  const slot = (rect.cx - gap * (n - 1)) / n;
  const marker = Math.round(0.2 * IN);
  const dateBand = Math.round(0.42 * IN);
  const pad = Math.round(0.14 * IN);
  const inner = slot - 2 * pad;
  const lineY = rect.y + dateBand + marker / 2;
  const top = lineY + marker / 2 + Math.round(0.14 * IN);
  const room = Math.max(1, rect.y + rect.cy - top);
  const iconBand = items.some(item => item.icon) ? Math.round(0.48 * IN) : 0;
  const needed = size =>
    Math.max(...items.map(item => textBlockHeight(item, inner, size))) + iconBand + 2 * pad;
  const size = [18, 17, 16, 15, 14, 13].find(step => needed(step) <= room) || 12;
  const height = Math.min(room, Math.max(needed(size) * 1.25, 1.1 * IN));
  const shapes = [
    {
      kind: 'line',
      from: { x: rect.x, y: lineY },
      to: { x: rect.x + rect.cx, y: lineY },
      line: { tone: 'dark' },
      lineWidth: 1.5,
      name: 'Timeline'
    }
  ];
  items.forEach((item, i) => {
    const x = rect.x + i * (slot + gap);
    const highlight = item.current || item.tone === 'accent';
    // Events are light boxes unless they have a tone of their own; the marker has their colour.
    const tone = highlight ? 'accent' : item.tone === 'dark' ? 'light' : item.tone;
    const style = styleOf(ctx.styles, tone);
    const colour = tone === 'light' ? ctx.styles.muted : style.rule || style.fill;
    if (item.date) {
      shapes.push(
        label({ x, y: rect.y, cx: slot, cy: dateBand - Math.round(0.06 * IN) }, item.date, {
          size: n > 6 ? 14 : 18,
          bold: true,
          valign: 'b',
          color: { hex: tone === 'light' || highlight ? colour : style.label },
          name: `Date ${i + 1}`
        })
      );
    }
    shapes.push({
      kind: 'ellipse',
      rect: { x, y: lineY - marker / 2, cx: marker, cy: marker },
      fill: { hex: colour },
      name: `Marker ${i + 1}`
    });
    if (item.title || item.text) {
      shapes.push(
        ...panel({ x, y: top, cx: slot, cy: height }, { ...item, tone }, ctx, {
          name: `Event ${i + 1}`,
          size
        })
      );
    }
  });
  return shapes;
}

function funnelShapes({ items }, rect, ctx) {
  const n = items.length;
  const withText = items.some(item => item.text);
  const funnelWidth = withText ? rect.cx * 0.55 : rect.cx;
  const gap = Math.round(0.06 * IN);
  const h = (rect.cy - gap * (n - 1)) / n;
  const size = h < 0.55 * IN ? 13 : 16;
  const shapes = [];
  items.forEach((item, i) => {
    const share = n === 1 ? 1 : 1 - (0.55 * i) / (n - 1);
    const w = funnelWidth * share;
    const y = rect.y + i * (h + gap);
    const tone = item.current || item.tone === 'accent' ? 'accent' : item.tone;
    const style = styleOf(ctx.styles, tone);
    const content = [item.value ? `**${item.value}**` : '', item.title].filter(Boolean).join('  ');
    shapes.push({
      kind: 'rect',
      rect: { x: rect.x + (funnelWidth - w) / 2, y, cx: w, cy: h },
      fill: { tone },
      text: content,
      size,
      color: { hex: style.text },
      name: `Stage ${i + 1}`
    });
    if (item.text) {
      const x = rect.x + funnelWidth + Math.round(0.3 * IN);
      shapes.push(
        label({ x, y, cx: rect.x + rect.cx - x, cy: h }, item.text, {
          size: Math.min(size, 14),
          valign: 'ctr',
          name: `Stage ${i + 1} text`
        })
      );
    }
  });
  return shapes;
}

function agendaShapes({ items }, rect) {
  const n = items.length;
  const row = Math.min(rect.cy / n, 0.95 * IN);
  const circle = Math.min(Math.round(0.5 * IN), Math.round(row * 0.7));
  const shapes = [];
  items.forEach((item, i) => {
    const y = rect.y + i * row;
    const current = item.current || item.tone === 'accent';
    if (current) {
      shapes.push({
        kind: 'rect',
        rect: { x: rect.x, y: y + row * 0.05, cx: rect.cx, cy: row * 0.9 },
        fill: { tone: 'light' },
        name: `Row ${i + 1}`
      });
    }
    const cy = y + (row - circle) / 2;
    shapes.push({
      kind: 'ellipse',
      rect: { x: rect.x + Math.round(0.1 * IN), y: cy, cx: circle, cy: circle },
      fill: { tone: current ? 'accent' : 'dark' },
      text: String(i + 1),
      size: Math.max(12, Math.round((circle / IN) * 30)),
      bold: true,
      name: `Number ${i + 1}`
    });
    const x = rect.x + Math.round(0.1 * IN) + circle + Math.round(0.25 * IN);
    const body = [item.title ? `**${item.title}**` : '', item.text].filter(Boolean).join('\n');
    shapes.push(
      label({ x, y, cx: rect.x + rect.cx - x, cy: row }, body, {
        size: n > 6 ? 16 : 20,
        valign: 'ctr',
        name: `Item ${i + 1}`
      })
    );
  });
  return shapes;
}

function quoteShapes(quote, rect, ctx) {
  const mark = Math.round(1.1 * IN);
  const size = quote.text.length > 350 ? 16 : quote.text.length > 200 ? 20 : 26;
  const attribution = [quote.author, quote.role].filter(Boolean).join(', ');
  const footer = attribution ? Math.round(0.6 * IN) : 0;
  const shapes = [
    label({ x: rect.x, y: rect.y, cx: mark, cy: Math.round(1.5 * IN) }, '“', {
      size: 88,
      bold: true,
      color: { hex: ctx.styles.kicker },
      name: 'Quote mark'
    }),
    label(
      {
        x: rect.x + mark,
        y: rect.y + Math.round(0.2 * IN),
        cx: rect.cx - mark,
        cy: rect.cy - footer - Math.round(0.2 * IN)
      },
      quote.text,
      { size, valign: 'ctr', name: 'Quote' }
    )
  ];
  shapes[1].italic = true;
  if (attribution) {
    shapes.push(
      label(
        { x: rect.x + mark, y: rect.y + rect.cy - footer, cx: rect.cx - mark, cy: footer },
        `— ${attribution}`,
        {
          size: 14,
          bold: true,
          color: { hex: ctx.styles.muted },
          name: 'Attribution'
        }
      )
    );
  }
  return shapes;
}

/**
 * The shapes of a diagram in a rectangle (EMU), for `drawShapes`.
 *
 * @param {string} kind - One of {@link DIAGRAMS}.
 * @param {Object} diagram - From {@link sanitizeDiagram}.
 * @param {{ x: number, y: number, cx: number, cy: number }} rect
 * @param {Object} ctx - `styles` (`toneStyles`).
 * @returns {Array<Object>}
 */
export function diagramShapes(kind, diagram, rect, ctx) {
  switch (kind) {
    case 'matrix':
      return matrixShapes(diagram, rect, ctx);
    case 'timeline':
      return timelineShapes(diagram, rect, ctx);
    case 'funnel':
      return funnelShapes(diagram, rect, ctx);
    case 'agenda':
      return agendaShapes(diagram, rect);
    case 'quote':
      return quoteShapes(diagram, rect, ctx);
    default:
      return [];
  }
}
