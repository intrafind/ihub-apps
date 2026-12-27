// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
'use strict';

/**
 * The building blocks a slide script gets as `kit`: a header, cards, steps
 * with arrows, figures, banners, tables and charts in the template's colours,
 * and helpers that divide the slide into columns and rows. A script that uses
 * them says what is on the slide; sizes, spacing and colours are done here.
 *
 * Runs in the script's child process (`scriptHost.cjs`), so it uses nothing
 * but its own code. All positions are inches, all rectangles `{ x, y, w, h }`.
 */

const GAP = 0.2;
const PAD = 0.15;
/** Above and below the text of a box whose text is centred. */
const LOW_PAD = 0.06;
const padOf = aside => (aside ? LOW_PAD : PAD);
const RULE = 0.05;
const ICON = 0.36;
const ICON_COLUMN = 0.48;
/** No text of the kit is smaller than this (points). */
const MIN_FONT = 10;
/** The text sizes of a box, which grow and shrink together. */
const SIZES = { number: 30, label: 11, title: 16, text: 13 };
const SCALES = [1.4, 1.3, 1.2, 1.1, 1, 0.95, 0.9, 0.85, 0.8];
/** A box is at most this many times as tall as its text needs. */
const MAX_FILL = 1.9;
/** Bold text and capitals are wider than average body text. */
const WIDE = { number: 0.58, label: 0.62, title: 0.54, text: 0.5 };

const GREY = 'BFBFBF';
/** The shares of a pie that do not stand out. */
const GREYS = ['757575', '8C8C8C', 'A0A0A0', 'B0B0B0'];

const list = value => (Array.isArray(value) ? value : value ? [value] : []);
const text = value => (value === undefined || value === null ? '' : String(value));

/** The lines a text takes at a size in a width. */
function linesOf(value, width, size, factor) {
  const perLine = Math.max(1, (width * 72) / (size * factor));
  return text(value)
    .split('\n')
    .reduce(
      (sum, line) =>
        sum + Math.max(1, Math.ceil(line.replaceAll('**', '').length / perLine - 0.02)),
      0
    );
}

/** `**bold**` in a line as runs. */
function boldRuns(line, options) {
  return line
    .split(/(\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map(part =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4
        ? { text: part.slice(2, -2), options: { ...options, bold: true } }
        : { text: part, options: { ...options } }
    );
}

const LIST_LINE = /^\s*[-•*]\s+/;

/** Text with lines, `- ` list items and `**bold**` as PptxGenJS runs, one paragraph per line. */
function runsOf(value, options) {
  const lines = text(value)
    .split('\n')
    .filter((line, i, all) => line.trim() || (i && i < all.length - 1));
  return lines.flatMap(line => {
    const item = LIST_LINE.test(line);
    const runs = boldRuns(line.replace(LIST_LINE, '') || ' ', options);
    if (item) {
      runs[0].options.bullet = { indent: 13 };
      runs[0].options.paraSpaceAfter = 3;
    }
    runs.at(-1).options.breakLine = true;
    return runs;
  });
}

/**
 * @param {Object} params
 * @param {Object} params.pres - The PptxGenJS presentation.
 * @param {Object} params.brand - What `scriptBrandFor` gives.
 * @param {Object<string, Array>} [params.icons] - Drawing commands of the icons the script names.
 * @param {boolean} [params.onTemplate] - The slides are moved onto the template's master afterwards.
 * @param {(message: string) => void} [params.warn]
 * @returns {Object} The kit.
 */
function createKit({ pres, brand, icons = {}, onTemplate = false, warn = () => {} }) {
  const size = brand.slide || { width: 13.333, height: 7.5 };
  const tones = brand.tones || {};
  const body = brand.fonts?.body || 'Calibri';
  const heading = brand.fonts?.heading || body;
  const highlight = brand.highlight || brand.colors?.accent1 || '1E3A8A';
  const muted = brand.muted || '404040';
  const shape = pres.ShapeType;
  /** The room of a slide: the template's content area, or the page inside its margins. */
  const page =
    onTemplate && brand.area
      ? { ...brand.area }
      : { x: 0.6, y: 0.45, w: size.width - 1.2, h: size.height - 0.95 };

  // --- Colours and geometry ----------------------------------------------------------

  const LIGHT = { fill: 'F2F2F2', text: '262626', label: '262626', rule: highlight };
  /** The colours of a tone: `light`, `dark`, `accent`, `none`, `blue`, `blue-solid`, … */
  function tone(name) {
    const key = text(name).toLowerCase();
    if (key === 'none') return { fill: null, text: muted, label: highlight, rule: null };
    if (key === 'neutral') {
      const light = tones.light || LIGHT;
      return { ...light, label: light.text, rule: tone('dark').fill };
    }
    if (tones[key]) return tones[key];
    const hue = brand.hues?.[key.replace(/-solid$/, '')];
    if (!hue) return tones.light || LIGHT;
    return key.endsWith('-solid') ? hue.solid : hue;
  }

  const NEUTRAL = new Set(['', 'light', 'dark', 'accent', 'none']);
  /**
   * The items of a row with their tones settled: beside coloured boxes a light one is neutral, so
   * the highlight colour does not mark a box that means nothing special.
   */
  function settled(items) {
    const all = list(items).filter(item => item && typeof item === 'object');
    const coloured = all.some(item => !NEUTRAL.has(text(item.tone).toLowerCase()));
    if (!coloured) return all;
    return all.map(item =>
      ['', 'light'].includes(text(item.tone).toLowerCase()) ? { ...item, tone: 'neutral' } : item
    );
  }

  const number = (value, fallback) => (Number.isFinite(value) ? value : fallback);

  /** Shares (numbers) and fixed sizes ("0.6in") of a length, with gaps between them. */
  function divide(length, parts, gap) {
    const sizes = typeof parts === 'number' ? Array.from({ length: parts }, () => 1) : list(parts);
    const fixed = sizes.map(part =>
      typeof part === 'string' ? Math.max(0, Number.parseFloat(part) || 0) : null
    );
    const shares = sizes.map((part, i) => (fixed[i] === null ? Math.max(0, number(part, 1)) : 0));
    const free =
      length - gap * (sizes.length - 1) - fixed.reduce((sum, value) => sum + (value || 0), 0);
    const total = shares.reduce((a, b) => a + b, 0) || 1;
    return sizes.map((_, i) => fixed[i] ?? Math.max(0.1, (free * shares[i]) / total));
  }

  /** A rectangle as columns: `columns(area, 3)`, `columns(area, [2, 1])`, `columns(area, ['3in', 1])`. */
  function columns(rect, parts, gap = 0.3) {
    let { x } = rect;
    return divide(rect.w, parts, gap).map(w => {
      const column = { x, y: rect.y, w, h: rect.h };
      x += w + gap;
      return column;
    });
  }

  /** A rectangle as rows, as `columns` does it. */
  function rows(rect, parts, gap = GAP) {
    let { y } = rect;
    return divide(rect.h, parts, gap).map(h => {
      const row = { x: rect.x, y, w: rect.w, h };
      y += h + gap;
      return row;
    });
  }

  function rectangle(slide, rect, fill, line) {
    slide.addShape(shape.rect, {
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      ...(fill ? { fill: { color: fill } } : {}),
      line: line ? { color: line, width: 1.5 } : { type: 'none' }
    });
  }

  /** One text box without inner margins; the size is the largest that fits, down to `min`. */
  function write(slide, rect, value, options = {}) {
    const { fontSize = 14, min = MIN_FONT, wide = 0.5, ...rest } = options;
    let points = fontSize;
    const needs = at => (linesOf(value, rect.w, at, wide) * at * 1.22) / 72;
    while (points > min && needs(points) > rect.h + 0.02) points -= 1;
    if (needs(points) > rect.h * 1.05 + 0.02) {
      warn(`the text "${text(value).slice(0, 40)}…" does not fit its box; shorten it.`);
    }
    slide.addText(runsOf(value, { fontSize: points }), {
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      margin: 0,
      valign: 'top',
      fontFace: body,
      color: muted,
      ...rest
    });
    return points;
  }

  // --- The slide -----------------------------------------------------------------------

  /**
   * A new slide with its header: the kicker, the title, one lead sentence.
   * @returns {{ slide: Object, area: Object }} `area`: the room below the header.
   */
  function newSlide({ kicker, title, lead, notes } = {}) {
    const slide = pres.addSlide();
    let { y } = page;
    if (kicker) {
      write(slide, { x: page.x, y, w: page.w, h: 0.24 }, text(kicker).toUpperCase(), {
        fontSize: 12,
        bold: true,
        color: highlight,
        valign: 'middle',
        wide: 0.6
      });
      y += 0.27;
    }
    if (title) {
      const points = linesOf(title, page.w, 30, 0.5) === 1 ? 30 : 26;
      const lines = Math.min(2, linesOf(title, page.w, points, 0.5));
      if (linesOf(title, page.w, points, 0.5) > 2) {
        warn(`the title "${text(title).slice(0, 40)}…" is longer than two lines; shorten it.`);
      }
      const h = (lines * points * 1.2) / 72 + 0.04;
      write(slide, { x: page.x, y, w: page.w, h }, title, {
        fontSize: points,
        min: 22,
        fontFace: heading,
        color: brand.colors?.dk2 || muted,
        valign: 'middle'
      });
      y += h + 0.05;
    }
    if (lead) {
      const lines = Math.min(2, linesOf(lead, page.w, 16, 0.48));
      const h = (lines * 16 * 1.22) / 72;
      write(slide, { x: page.x, y, w: page.w, h }, lead, { fontSize: 16, min: 13, wide: 0.48 });
      y += h;
    }
    y += 0.18;
    if (notes) slide.addNotes(text(notes));
    return { slide, area: { x: page.x, y, w: page.w, h: page.y + page.h - y } };
  }

  /** The first slide: the title and one line below it. On the template's cover, only the text. */
  function cover({ title, subtitle, notes } = {}) {
    const slide = pres.addSlide();
    const colours = onTemplate ? { text: muted } : tone('dark');
    if (!onTemplate) {
      slide.background = { color: colours.fill };
      rectangle(slide, { x: 0, y: 0, w: 0.35, h: size.height }, highlight);
    }
    const x = page.x + (onTemplate ? 0 : 0.5);
    const w = page.w * 0.8;
    const top = size.height * 0.3;
    write(slide, { x, y: top, w, h: 1.6 }, title, {
      fontSize: 44,
      min: 28,
      fontFace: heading,
      color: colours.text,
      valign: 'bottom',
      wide: 0.52
    });
    if (subtitle) {
      write(slide, { x, y: top + 1.8, w, h: 0.8 }, subtitle, {
        fontSize: 20,
        min: 14,
        color: colours.text
      });
    }
    if (notes) slide.addNotes(text(notes));
    return { slide };
  }

  // --- Boxes ---------------------------------------------------------------------------

  /** One of the icons, drawn as lines, in a square. */
  function icon(slide, rect, name, colour) {
    const commands = icons[name];
    if (!commands) {
      if (name) warn(`there is no icon "${text(name).slice(0, 30)}".`);
      return false;
    }
    const side = Math.min(rect.w, rect.h);
    const at = value => (value / 24) * side;
    const points = commands.map(({ op, points: p }) => {
      if (op === 'close') return { close: true };
      if (op === 'cubicBezTo') {
        const curve = { type: 'cubic', x1: at(p[0]), y1: at(p[1]), x2: at(p[2]), y2: at(p[3]) };
        return { x: at(p[4]), y: at(p[5]), curve };
      }
      return { x: at(p[0]), y: at(p[1]), moveTo: op === 'moveTo' };
    });
    slide.addShape(shape.custGeom, {
      x: rect.x + (rect.w - side) / 2,
      y: rect.y + (rect.h - side) / 2,
      w: side,
      h: side,
      points,
      line: { color: colour || highlight, width: Math.max(1, (side * 72 * 1.5) / 24) }
    });
    return true;
  }

  const PARTS = ['number', 'label', 'title', 'text'];
  const hasIcon = item => Boolean(item.icon && icons[item.icon]);

  /** The height the texts of a box need at a scale. `aside`: the icon has a column of its own. */
  function needOf(item, width, scale, aside) {
    const inner = width - 2 * PAD - (aside && hasIcon(item) ? ICON_COLUMN : 0);
    let height = 0;
    for (const key of PARTS) {
      if (!text(item[key])) continue;
      const points = Math.max(MIN_FONT, SIZES[key] * scale);
      // An icon without a number stands beside the label and the title.
      const beside =
        !aside && key !== 'text' && hasIcon(item) && (!item.number || key === 'number');
      const lines = linesOf(item[key], inner - (beside ? ICON_COLUMN : 0), points, WIDE[key]);
      height += (lines * points * 1.22) / 72 + (key === 'text' ? 0 : 0.05);
    }
    return height;
  }

  function runsOfBox(item, scale, colours) {
    return PARTS.flatMap(key => {
      if (!text(item[key])) return [];
      const marked = key === 'number' || key === 'label';
      return runsOf(item[key], {
        fontSize: Math.max(MIN_FONT, Math.round(SIZES[key] * scale)),
        color: marked ? colours.label || colours.text : colours.text,
        ...(key === 'text' ? {} : { bold: true, paraSpaceAfter: 3 })
      });
    });
  }

  /** The largest scale at which every box fits its height; the last one when none does. */
  const scaleFor = (items, width, height, aside, start = 1.4) =>
    SCALES.filter(scale => scale <= start).find(scale =>
      items.every(item => needOf(item, width, scale, aside) <= height - 2 * padOf(aside))
    ) || SCALES.at(-1);

  function drawBox(slide, item, rect, { scale, rule = 'top', aside = false }) {
    const colours = tone(item.tone);
    const needed = needOf(item, rect.w, scale, aside);
    if (needed > rect.h - padOf(aside)) {
      warn(
        `the text of the box "${text(item.title || item.label || item.text).slice(0, 40)}" does not fit; shorten it or give the box more room.`
      );
    }
    const withIcon = hasIcon(item);
    if (item.icon && !withIcon) warn(`there is no icon "${text(item.icon).slice(0, 30)}".`);
    const frame = item.highlight ? colours.rule || highlight : null;
    const left = PAD + (aside && withIcon ? ICON_COLUMN : 0);
    const beside = withIcon && !aside && !item.number;
    const options = {
      margin: [left * 72, PAD * 72, padOf(aside) * 72, padOf(aside) * 72],
      valign: aside ? 'middle' : 'top',
      fontFace: body,
      color: colours.text
    };
    if (beside) {
      // PptxGenJS has no indent without a bullet: the heading beside the icon is a text of its own.
      rectangle(slide, rect, colours.fill, frame);
      const { text: _rest, ...head } = item;
      const headHeight = Math.max(ICON, needOf(head, rect.w, scale, false));
      slide.addText(runsOfBox(head, scale, colours), {
        ...options,
        margin: 0,
        valign: 'middle',
        x: rect.x + PAD + ICON_COLUMN,
        y: rect.y + PAD,
        w: rect.w - 2 * PAD - ICON_COLUMN,
        h: headHeight
      });
      if (item.text) {
        slide.addText(runsOfBox({ text: item.text }, scale, colours), {
          ...options,
          margin: 0,
          x: rect.x + PAD,
          y: rect.y + PAD + headHeight + 0.06,
          w: rect.w - 2 * PAD,
          h: Math.max(0.2, rect.h - 2 * PAD - headHeight - 0.06)
        });
      }
      icon(
        slide,
        { x: rect.x + PAD, y: rect.y + PAD + Math.min(0, headHeight - ICON) / 2, w: ICON, h: ICON },
        item.icon,
        colours.label
      );
    } else {
      slide.addText(runsOfBox(item, scale, colours), {
        ...options,
        shape: shape.rect,
        ...(colours.fill ? { fill: { color: colours.fill } } : {}),
        ...(frame ? { line: { color: frame, width: 1.5 } } : {}),
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h
      });
      if (withIcon) {
        const x = aside ? rect.x + PAD : rect.x + rect.w - PAD - ICON;
        const y = aside ? rect.y + (rect.h - ICON) / 2 : rect.y + PAD;
        icon(slide, { x, y, w: ICON, h: ICON }, item.icon, colours.label);
      }
    }
    if (rule && colours.rule && colours.fill) {
      rectangle(slide, rule === 'left' ? { ...rect, w: RULE } : { ...rect, h: RULE }, colours.rule);
    }
    return rect;
  }

  /** The height boxes get in a room: all of it, but not so much that they are mostly empty. */
  function boxHeight(items, width, room, scale, aside) {
    const natural =
      Math.max(0.5, ...items.map(item => needOf(item, width, scale, aside))) + 2 * PAD;
    const height = Math.min(room, Math.max(natural * MAX_FILL, 1.1));
    if (height < room * 0.75) {
      warn(
        'boxes have little text for their room, so part of the slide stays empty; give them a smaller row (kit.rows), more detail, or add a chart, a table or a banner.'
      );
    }
    return height;
  }

  /**
   * Cards side by side, in rows, or stacked in a narrow column.
   * @returns {Array<Object>} The rectangles of the cards, for `kit.arrow`.
   */
  function cards(slide, rect, items, { columns: wanted } = {}) {
    const all = settled(items);
    if (!all.length) return [];
    let count = wanted || (all.length <= 4 ? all.length : all.length === 8 ? 4 : 3);
    // In a part of the slide a few cards read better stacked than as narrow columns.
    const narrowest = rect.w < 7.5 ? (all.length === 4 ? 2.4 : 2.9) : 1.9;
    if (!wanted) {
      while (count > 1 && (rect.w - GAP * (count - 1)) / count < narrowest) count -= 1;
      if (all.length === 4 && count === 3) count = 2;
    }
    const lines = Math.ceil(all.length / count);
    const aside = count === 1 && all.length > 1;
    const w = (rect.w - GAP * (count - 1)) / count;
    const gap = lines > 2 ? 0.12 : GAP;
    const room = (rect.h - gap * (lines - 1)) / lines;
    const scale = scaleFor(all, w, room, aside, aside ? 1.2 : 1.4);
    const h = aside ? room : boxHeight(all, w, room, scale, aside);
    return all.map((item, i) =>
      drawBox(
        slide,
        item,
        {
          x: rect.x + (i % count) * (w + GAP),
          y: rect.y + Math.floor(i / count) * (h + gap),
          w,
          h
        },
        { scale, aside, rule: aside ? 'left' : 'top' }
      )
    );
  }

  /** Boxes in a row with an arrow from each to the next: a process, a pipeline. */
  function steps(slide, rect, items) {
    const all = settled(items);
    if (!all.length) return [];
    const gap = all.length > 4 ? 0.28 : 0.36;
    const w = (rect.w - gap * (all.length - 1)) / all.length;
    const scale = scaleFor(all, w, rect.h, false);
    const h = boxHeight(all, w, rect.h, scale, false);
    return all.map((item, i) => {
      const place = { x: rect.x + i * (w + gap), y: rect.y, w, h };
      drawBox(slide, item, place, { scale });
      if (i < all.length - 1) {
        slide.addShape(shape.chevron, {
          x: place.x + w + (gap - 0.14) / 2,
          y: rect.y + h / 2 - 0.12,
          w: 0.14,
          h: 0.24,
          fill: { color: tone('dark').fill },
          line: { type: 'none' }
        });
      }
      return place;
    });
  }

  /** One box in a rectangle: a side note, a key message, a list with a heading. */
  function box(slide, rect, item) {
    const scale = scaleFor([item], rect.w, rect.h, false);
    return drawBox(slide, item, rect, { scale, rule: 'left' });
  }

  /** Big numbers with their label and a comparison. */
  function metrics(slide, rect, items) {
    const all = settled(items);
    if (!all.length) return [];
    const stacked = rect.w / all.length < 1.7;
    const places = stacked ? rows(rect, all.length, 0.15) : columns(rect, all.length, GAP);
    return places.map((place, i) => {
      const item = all[i];
      const colours = tone(item.tone);
      const { h } = place;
      const at = { ...place, h };
      rectangle(slide, at, colours.fill);
      if (colours.rule) {
        rectangle(slide, stacked ? { ...at, w: RULE } : { ...at, h: RULE }, colours.rule);
      }
      const inner = { x: at.x + PAD, w: at.w - 2 * PAD };
      const note = text(item.text);
      const valueHeight = Math.min(0.85, h * (note ? 0.48 : 0.58));
      const [top, labelHeight] = [at.y + PAD * 0.7, note ? h * 0.2 : h * 0.3];
      write(slide, { ...inner, y: top, h: valueHeight }, item.value, {
        fontSize: Math.min(44, Math.floor((valueHeight * 72) / 1.22)),
        min: 16,
        bold: true,
        wide: 0.56,
        color: colours.label || colours.text,
        valign: 'middle'
      });
      write(slide, { ...inner, y: top + valueHeight, h: labelHeight }, item.label, {
        fontSize: 13,
        bold: true,
        color: colours.text
      });
      if (note) {
        const y = top + valueHeight + labelHeight;
        write(slide, { ...inner, y, h: Math.max(0.2, at.y + h - y - 0.06) }, note, {
          fontSize: 12,
          color: colours.text
        });
      }
      return at;
    });
  }

  /** The one bar at the foot of a slide with its conclusion: the lead in bold, then the text. */
  function banner(slide, rect, item) {
    const {
      lead,
      text: rest,
      tone: name = 'dark'
    } = typeof item === 'string' ? { text: item } : item || {};
    const colours = tone(name);
    const whole = [text(lead), text(rest)].filter(Boolean).join('  ');
    const inner = rect.w - 2 * PAD;
    const points = [16, 15, 14, 13, 12].find(
      at => (linesOf(whole, inner, at, 0.52) * at * 1.22) / 72 <= rect.h - 0.1
    );
    if (!points) warn('the text of the banner does not fit; shorten it.');
    slide.addText(
      [
        ...(lead ? [{ text: `${text(lead)}  `, options: { bold: true } }] : []),
        ...boldRuns(text(rest), {})
      ],
      {
        shape: shape.rect,
        ...(colours.fill ? { fill: { color: colours.fill } } : {}),
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        margin: [PAD * 72, PAD * 72, 3, 3],
        valign: 'middle',
        fontFace: body,
        fontSize: points || 12,
        color: colours.text
      }
    );
    return rect;
  }

  /** A heading above one part of a slide. @returns {Object} The room below it. */
  function headingLine(slide, rect, value, name) {
    write(slide, { ...rect, h: 0.3 }, value, {
      fontSize: 15,
      min: 12,
      bold: true,
      wide: 0.54,
      color: name ? tone(name).label : muted,
      valign: 'middle'
    });
    return { ...rect, y: rect.y + 0.38, h: rect.h - 0.38 };
  }

  /** Plain text or a list, as large as fits (up to 18 points). */
  function paragraph(slide, rect, value, options = {}) {
    const content = Array.isArray(value) ? value.map(line => `- ${line}`).join('\n') : value;
    write(slide, rect, content, { fontSize: 18, min: 12, ...options });
    return rect;
  }

  // --- Lines ---------------------------------------------------------------------------

  function segment(slide, from, to, { colour, width, arrow }) {
    slide.addShape(shape.line, {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      w: Math.abs(to.x - from.x),
      h: Math.abs(to.y - from.y),
      flipH: to.x < from.x,
      flipV: to.y < from.y,
      line: { color: colour, width, ...(arrow ? { endArrowType: 'triangle' } : {}) }
    });
  }

  /**
   * An arrow from one box to another, from edge to edge and never across them:
   * straight where the boxes face each other, else with two corners.
   */
  function arrow(slide, from, to, { tone: name, width = 1.75 } = {}) {
    const colour = name ? tone(name).rule || tone(name).fill : muted;
    const line = { colour, width };
    const overlap = (a, b, side) => Math.min(a + from[side], b + to[side]) - Math.max(a, b);
    const across = overlap(from.y, to.y, 'h');
    const down = overlap(from.x, to.x, 'w');
    const right = to.x >= from.x + from.w - 0.01;
    const left = from.x >= to.x + to.w - 0.01;
    if (right || left) {
      const x1 = right ? from.x + from.w : from.x;
      const x2 = right ? to.x : to.x + to.w;
      if (across > 0.1) {
        const y = Math.max(from.y, to.y) + across / 2;
        segment(slide, { x: x1, y }, { x: x2, y }, { ...line, arrow: true });
        return;
      }
      const middle = (x1 + x2) / 2;
      const [y1, y2] = [from.y + from.h / 2, to.y + to.h / 2];
      segment(slide, { x: x1, y: y1 }, { x: middle, y: y1 }, line);
      segment(slide, { x: middle, y: y1 }, { x: middle, y: y2 }, line);
      segment(slide, { x: middle, y: y2 }, { x: x2, y: y2 }, { ...line, arrow: true });
      return;
    }
    const below = to.y >= from.y;
    const y1 = below ? from.y + from.h : from.y;
    const y2 = below ? to.y : to.y + to.h;
    if ((below && y2 < y1) || (!below && y2 > y1)) {
      warn('an arrow between boxes that overlap was left out.');
      return;
    }
    const x = Math.max(from.x, to.x) + down / 2;
    segment(slide, { x, y: y1 }, { x, y: y2 }, { ...line, arrow: true });
  }

  /** Dates on a line, each with a box below it. */
  function timeline(slide, rect, items) {
    const all = settled(items);
    if (!all.length) return [];
    const places = columns(rect, all.length, GAP);
    const y = rect.y + 0.5;
    segment(slide, { x: places[0].x, y }, { x: rect.x + rect.w, y }, { colour: GREY, width: 2 });
    const boxes = all.map(({ date: _date, ...item }) => item);
    const room = rect.h - 0.72;
    const w = places[0].w;
    const scale = scaleFor(boxes, w, room, false);
    const h = boxHeight(boxes, w, room, scale, false);
    return all.map((item, i) => {
      const colours = tone(item.tone);
      const colour = colours.rule || colours.fill || highlight;
      write(slide, { x: places[i].x, y: rect.y, w, h: 0.32 }, item.date, {
        fontSize: 15,
        bold: true,
        wide: 0.56,
        color: muted
      });
      slide.addShape(shape.ellipse, {
        x: places[i].x,
        y: y - 0.09,
        w: 0.18,
        h: 0.18,
        fill: { color: colour },
        line: { color: 'FFFFFF', width: 1.5 }
      });
      return drawBox(slide, boxes[i], { ...places[i], y: rect.y + 0.72, h }, { scale });
    });
  }

  // --- Tables and charts ---------------------------------------------------------------

  const isNumber = value => /^[\s\d.,%€$£+\-–]+$/.test(text(value));

  /**
   * A table with a dark header and one row or column that stands out.
   * @param {Object} data - `{ header, rows, widths, highlight }`; `highlight` is the header of a
   *   column or the first cell of a row.
   */
  function table(slide, rect, { header = [], rows: data = [], widths, highlight: marked } = {}) {
    const all = [header, ...data].map(row => list(row).map(text));
    const count = Math.max(...all.map(row => row.length));
    const longest = Array.from({ length: count }, (_, c) =>
      Math.min(60, Math.max(8, ...all.map(row => (row[c] || '').length)))
    );
    const colW = divide(rect.w, list(widths).length === count ? widths : longest, 0);
    const heights = points =>
      all.map(
        row =>
          Math.max(...row.map((cell, c) => linesOf(cell, colW[c] - 0.24, points, 0.52))) *
            ((points * 1.22) / 72) +
          0.08
      );
    const needs = points => heights(points).reduce((a, b) => a + b, 0);
    const points = [16, 15, 14, 13, 12, 11, 10].find(at => needs(at) <= rect.h) || 10;
    if (needs(points) > rect.h * 1.03) warn('the table does not fit; use fewer rows or less text.');
    const free = Math.min(0.22, Math.max(0, rect.h - needs(points)) / all.length);
    const column = marked === undefined ? -1 : all[0].indexOf(text(marked));
    const [dark, light, mark] = [tone('dark'), tone('light'), tone(brand.highlightHue || 'accent')];
    const cells = all.map((row, r) => {
      const markedRow = r > 0 && column < 0 && marked !== undefined && row[0] === text(marked);
      return Array.from({ length: count }, (_, c) => {
        const value = row[c] || '';
        const colours =
          r === 0
            ? c === column
              ? tone('accent')
              : dark
            : markedRow || c === column
              ? mark
              : { fill: r % 2 ? 'FFFFFF' : light.fill, text: light.text };
        const numeric = c > 0 && data.every(line => !line[c] || isNumber(line[c]));
        return {
          text: value.replaceAll('**', ''),
          options: {
            fill: { color: colours.fill },
            color: colours.text,
            bold: r === 0 || markedRow || (c === 0 && !isNumber(value)),
            align: numeric ? 'right' : 'left'
          }
        };
      });
    });
    slide.addTable(cells, {
      x: rect.x,
      y: rect.y,
      w: rect.w,
      colW,
      rowH: heights(points).map(h => h + free),
      fontFace: body,
      fontSize: points,
      valign: 'middle',
      margin: [0.02, 0.1, 0.02, 0.1],
      border: { type: 'solid', color: 'D9D9D9', pt: 0.5 }
    });
    return { ...rect, h: needs(points) + free * all.length };
  }

  const CHARTS = {
    column: { type: 'bar', options: { barDir: 'col' } },
    bar: { type: 'bar', options: { barDir: 'bar', catAxisOrientation: 'maxMin' } },
    stacked: { type: 'bar', options: { barDir: 'col', barGrouping: 'stacked' } },
    line: { type: 'line', options: { lineSize: 2.5, lineDataSymbolSize: 7 } },
    area: { type: 'area', options: {} },
    pie: { type: 'pie', options: {} },
    doughnut: { type: 'doughnut', options: { holeSize: 58 } }
  };

  /**
   * A native chart in the template's colours.
   * @param {Object} data - `{ type, title, categories, series: [{ name, values }] or values,
   *   highlight, tone, format }`; `highlight` is the category (or series) that stands out;
   *   a line or area chart with one series has none.
   */
  function chart(slide, rect, data = {}) {
    const kind = CHARTS[data.type] || CHARTS.column;
    const round = kind.type === 'pie' || kind.type === 'doughnut';
    const area = data.title ? headingLine(slide, rect, data.title) : rect;
    const categories = list(data.categories).map(text);
    const series = (data.series || [{ name: data.title || 'Values', values: data.values }]).map(
      item => ({ name: text(item.name), labels: categories, values: list(item.values).map(Number) })
    );
    const own = data.tone ? tone(data.tone).rule || highlight : highlight;
    const palette = [
      own,
      ...Object.values(brand.hues || {})
        .map(hue => hue.rule)
        .filter((hex, i, all) => hex && hex !== own && all.indexOf(hex) === i),
      '7F7F7F'
    ];
    const names = round || series.length === 1 ? categories : series.map(item => item.name);
    let colours = round || series.length > 1 ? palette : [own];
    if (data.highlight !== undefined) {
      const at = list(data.highlight).map(text);
      if (names === categories && ['line', 'area'].includes(kind.type)) {
        warn('a line or area chart with one series cannot highlight a category.');
      } else if (names.some(name => at.includes(name))) {
        colours = names.map((name, i) =>
          at.includes(name) ? own : round ? GREYS[i % GREYS.length] : GREY
        );
      } else warn(`the chart has no "${at[0]}" to highlight.`);
    }
    if (round) colours = categories.map((_, i) => colours[i % colours.length]);
    const few = categories.length * series.length <= 16;
    const labels = { color: muted, fontFace: body, fontSize: 12 };
    const stacked = data.type === 'stacked';
    slide.addChart(pres.ChartType[kind.type], series, {
      x: area.x,
      y: area.y,
      w: area.w,
      h: area.h,
      ...kind.options,
      chartColors: colours,
      showLegend: round || series.length > 1,
      legendPos: 'b',
      legendColor: labels.color,
      legendFontFace: body,
      legendFontSize: 12,
      showValue: few && !round,
      showPercent: round,
      showTitle: false,
      dataLabelColor: round || stacked ? 'FFFFFF' : labels.color,
      dataLabelFontFace: body,
      dataLabelFontSize: 12,
      dataLabelFontBold: true,
      dataLabelFormatCode: round ? '0%' : data.format || '#,##0.##',
      ...(kind.type === 'bar' && !stacked ? { dataLabelPosition: 'outEnd' } : {}),
      ...(kind.type === 'line' ? { dataLabelPosition: 't' } : {}),
      ...(round
        ? { dataBorder: { pt: 1, color: 'FFFFFF' } }
        : {
            barGapWidthPct: 55,
            catAxisLabelColor: labels.color,
            catAxisLabelFontFace: body,
            catAxisLabelFontSize: 12,
            valAxisLabelColor: labels.color,
            valAxisLabelFontFace: body,
            valAxisLabelFontSize: 11,
            valAxisLabelFormatCode: data.format || '#,##0.##',
            // Values stand at the bars, so the axis would only repeat them.
            valAxisHidden: few,
            valGridLine: few ? { style: 'none' } : { color: 'E3E3E3', size: 0.5 },
            catGridLine: { style: 'none' }
          }),
      ...data.options
    });
    return area;
  }

  /** A small line with the source, at the foot of a rectangle. */
  function source(slide, rect, value) {
    write(slide, { ...rect, y: rect.y + rect.h - 0.2, h: 0.2 }, value, { fontSize: 10 });
  }

  return Object.freeze({
    page: Object.freeze(page),
    tone,
    slide: newSlide,
    cover,
    columns,
    rows,
    cards,
    steps,
    box,
    metrics,
    banner,
    timeline,
    table,
    chart,
    heading: headingLine,
    text: paragraph,
    icon: (slide, rect, name, toneOfIcon) =>
      icon(slide, rect, name, toneOfIcon ? tone(toneOfIcon).label : undefined),
    arrow,
    source
  });
}

module.exports = { createKit };
