// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/* eslint-disable @eslint-react/no-array-index-key -- a slide is drawn from a fixed plan whose items have no ids */
import { useId } from 'react';
import * as Outline from '@heroicons/react/24/outline';
import {
  highlightOf,
  iconExportName,
  inlineRuns,
  listOf,
  paint,
  paragraphs,
  pt,
  safeImage,
  seriesColors,
  slideWidthPt,
  headingToneOf,
  kickerOf,
  stylesFor,
  stylesOf,
  textOf,
  textOn,
  toneStyle
} from './slideStyle';
import { toneOfItem } from '../../../../shared/slideTones.js';
import SlideChart from './SlideChart';
import TemplateLayer, { JUSTIFY, backgroundStyle, boxStyle } from './TemplateLayer';

/**
 * One slide of a slide plan, drawn in HTML: the same fields `create_pptx`
 * puts on the PowerPoint template (title, text, cards, steps, callouts,
 * metrics, split, table, chart, diagrams, picture, free shapes, two columns),
 * in the template's colours and fonts. The slide scales with its width: sizes
 * are in points of a 13.333 in (or 10 in) wide slide.
 *
 * Everything the model wrote is shown as text; no HTML is built from it, and
 * pictures are only the inline `data:image/…` URIs the PowerPoint builder takes.
 */

const SIZES = { title: 30, section: 40, cover: 40, subtitle: 18, body: 16, small: 11 };

/**
 * The colours of text that sits directly on the slide: the template's text and
 * heading colours when the slide has its look (a dark template has light text),
 * else the theme's dark ones. Text on a fill of its own keeps `dk1`.
 */
const inkOf = colors => colors.ink || colors.dk1;
const headingOf = colors => colors.heading || colors.dk2;

function Runs({ text }) {
  return inlineRuns(text).map((run, i) =>
    run.bold ? (
      <strong key={i}>{run.text}</strong>
    ) : run.italic ? (
      <em key={i}>{run.text}</em>
    ) : (
      <span key={i}>{run.text}</span>
    )
  );
}

/**
 * Marks a part of a slide that appears on its own when the slide is presented step by step
 * (`slideShow.js`); `withPart` marks what comes along with the part before or after it.
 */
const PART = { 'data-reveal': '' };
const withPart = which => ({ 'data-reveal-with': which });

/**
 * Markdown text: paragraphs, bullets and numbered steps. With `parts`, each of them (its
 * indented lines included) is a part of the slide of its own.
 */
function Text({ text, size = SIZES.body, color, accent, parts = false }) {
  const items = paragraphs(text);
  if (!items.length) return null;
  return (
    <div style={{ fontSize: pt(size), color, lineHeight: 1.3 }} className="space-y-[0.35em]">
      {items.map((item, i) => (
        <div
          key={i}
          {...(parts ? (item.level && i ? withPart('previous') : PART) : {})}
          className={item.kind === 'p' ? undefined : 'flex gap-[0.5em]'}
          style={{
            marginLeft: `${item.level * 1.2}em`,
            fontSize: item.level ? '0.9em' : undefined
          }}
        >
          {item.kind === 'bullet' && (
            <span aria-hidden="true" style={{ color: accent }}>
              •
            </span>
          )}
          {item.kind === 'number' && (
            <span aria-hidden="true" style={{ color: accent, fontWeight: 600 }}>
              {item.n}.
            </span>
          )}
          <span className="min-w-0">
            <Runs text={item.text} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** A Heroicons outline icon by name, or nothing for an unknown one. */
export function SlideIcon({ name, color, size = 24 }) {
  const Icon = Outline[iconExportName(name)];
  if (!Icon) return null;
  return <Icon aria-hidden="true" style={{ width: pt(size), height: pt(size), color }} />;
}

/** The tone a box is drawn in: its own, or the highlight for a plain one that is marked. */
const toneOf = (item, fallback) =>
  toneOfItem(item) || (item?.highlight || item?.current ? 'accent' : fallback);

/** An item of a list of boxes: an object, or a text alone. */
const boxItem = item => (item && typeof item === 'object' ? item : { text: textOf(item) });

/** The line at the edge of a pale box, in its colour. */
function ruleStyle(tone, side) {
  if (!tone.rule) return {};
  const line = `${pt(3)} solid ${tone.rule}`;
  return side === 'left' ? { borderLeft: line } : { borderTop: line };
}

/**
 * A card, step or callout box. `stacked` boxes lie on top of each other in a column: low, with
 * their icon at the left.
 */
function Box({ item: value, colors, fonts, scale = 1, defaultTone = 'light', stacked = false }) {
  const item = boxItem(value);
  if (!item.number && !item.label && !item.title && !item.text) return null;
  const tone = toneStyle(toneOf(item, defaultTone), colors);
  const framed = (item.highlight || item.current) && tone.rule;
  const beside = item.icon && (stacked || !item.number);
  const icon = item.icon && <SlideIcon name={item.icon} color={tone.label} size={26} />;
  const heading = (
    <>
      {item.label && (
        <div style={{ fontSize: pt(11 * scale), fontWeight: 700, color: tone.label }}>
          {String(item.label)}
        </div>
      )}
      {item.title && (
        <div style={{ fontWeight: 700, fontSize: pt(16 * scale), lineHeight: 1.2 }}>
          <Runs text={item.title} />
        </div>
      )}
    </>
  );
  const text = item.text && (
    <Text text={item.text} size={13 * scale} color={tone.text} accent={tone.text} />
  );
  return (
    <div
      {...PART}
      className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${stacked ? 'items-center' : ''}`}
      style={{
        background: tone.fill,
        color: tone.text,
        padding: `${pt(stacked ? 5 : 10)} ${pt(10)}`,
        gap: pt(8),
        fontFamily: fonts.body,
        ...ruleStyle(tone, stacked ? 'left' : 'top'),
        ...(framed ? { outline: `${pt(1.5)} solid ${tone.rule}`, outlineOffset: pt(-1.5) } : {})
      }}
    >
      {stacked && icon}
      <div className="flex min-w-0 flex-1 flex-col" style={{ gap: pt(3) }}>
        {item.number && (
          <div className="flex justify-between" style={{ color: tone.label }}>
            <span
              style={{
                fontSize: pt(30 * scale),
                fontWeight: 700,
                lineHeight: 1.1,
                fontFamily: fonts.heading
              }}
            >
              {item.number}
            </span>
            {!beside && icon}
          </div>
        )}
        {beside && !stacked ? (
          <div className="flex items-center" style={{ gap: pt(8) }}>
            <span className="shrink-0">{icon}</span>
            <div className="min-w-0">{heading}</div>
          </div>
        ) : (
          heading
        )}
        {text}
      </div>
    </div>
  );
}

/** The arrow head between two steps or two columns. */
function Chevron({ colors }) {
  return (
    <span
      {...withPart('next')}
      aria-hidden="true"
      className="shrink-0 self-center"
      style={{
        width: pt(9),
        height: pt(17),
        background: toneStyle('dark', colors).fill,
        clipPath: 'polygon(0 0, 35% 0, 100% 50%, 35% 100%, 0 100%, 65% 50%)'
      }}
    />
  );
}

/** Text without its line breaks. */
const oneLine = text =>
  String(text)
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ');

/** Callouts across the foot of a slide: a bar each, its label and title in bold. */
function Banners({ items, colors }) {
  return (
    <div className="flex shrink-0 flex-col" style={{ gap: pt(7) }}>
      {items.map((value, i) => {
        const item = boxItem(value);
        const tone = toneStyle(toneOf(item, 'dark'), colors);
        const lead = [item.label, item.title].filter(Boolean).join(': ');
        return (
          <div
            key={i}
            {...PART}
            style={{
              background: tone.fill,
              color: tone.text,
              padding: `${pt(8)} ${pt(10)}`,
              fontSize: pt(15),
              lineHeight: 1.25,
              ...ruleStyle(tone, 'left')
            }}
          >
            {lead && (
              <strong>
                <Runs text={lead} />
                {item.text ? (/[.:!?…]$/.test(lead) ? ' ' : ': ') : ''}
              </strong>
            )}
            {item.text && <Runs text={oneLine(item.text)} />}
          </div>
        );
      })}
    </div>
  );
}

function Row({ children, gap = 14, column = false, grow = false }) {
  return (
    <div
      className={`flex min-h-0 items-stretch ${column ? 'flex-1 flex-col' : grow ? 'flex-auto' : ''}`}
      style={{ gap: pt(gap) }}
    >
      {children}
    </div>
  );
}

function Metrics({ items, share, colors, fonts }) {
  const stacked = items.length > 1 && (share * CONTENT_INCHES) / items.length < 1.6;
  return (
    <Row column={stacked}>
      {items.map((m, i) => {
        const tone = toneStyle(toneOf(m, 'light'), colors);
        const plain = !toneOf(m, null);
        return (
          <div
            key={i}
            {...PART}
            className="min-w-0 flex-1"
            style={{
              background: tone.fill,
              color: tone.text,
              padding: pt(10),
              ...ruleStyle(tone, stacked ? 'left' : 'top')
            }}
          >
            <div
              style={{
                fontSize: pt(30),
                fontWeight: 700,
                lineHeight: 1.15,
                color: plain ? highlightOf(colors) : tone.label,
                fontFamily: fonts.heading
              }}
            >
              {String(m?.value ?? '')}
            </div>
            <div style={{ fontSize: pt(13), fontWeight: 600 }}>{textOf(m?.label)}</div>
            {m?.note && <div style={{ fontSize: pt(12), opacity: 0.85 }}>{m.note}</div>}
          </div>
        );
      })}
    </Row>
  );
}

/** The tones of the parts of a split bar that name none, as the PowerPoint builder gives them. */
const SPLIT_TONES = ['dark', 'accent', 'light', 'light'];

/** The pale fill of the highlight colour: the marked row or column of a table. */
function pale(colors) {
  const role = Object.keys(stylesOf(colors).hues)[0];
  return toneStyle(role || 'light', colors);
}

function Split({ items, colors }) {
  const total =
    items.reduce((sum, s) => sum + (Number(s?.share) > 0 ? Number(s.share) : 0), 0) || items.length;
  return (
    <div className="flex shrink-0 overflow-hidden" style={{ height: pt(40), gap: pt(2) }}>
      {items.map((s, i) => {
        const share = Number(s?.share) > 0 ? Number(s.share) : total / items.length;
        const tone = toneStyle(toneOf(s, SPLIT_TONES[i] || 'light'), colors);
        return (
          <div
            key={i}
            className="flex items-center overflow-hidden"
            style={{
              width: `${(share / total) * 100}%`,
              background: tone.fill,
              color: tone.text,
              gap: pt(8),
              fontSize: pt(14),
              padding: `0 ${pt(10)}`
            }}
          >
            <strong>{String(s?.value ?? '')}</strong>
            <span>{textOf(s?.label)}</span>
          </div>
        );
      })}
    </div>
  );
}

function Table({ table, colors }) {
  const header = Array.isArray(table?.header) ? table.header : [];
  const rows = Array.isArray(table?.rows) ? table.rows.filter(Array.isArray) : [];
  const align = Array.isArray(table?.align) ? table.align : [];
  const [dark, light, accent] = ['dark', 'light', 'accent'].map(tone => toneStyle(tone, colors));
  const mark = pale(colors);
  const same = (value, name) =>
    typeof name === 'string' &&
    String(value ?? '')
      .trim()
      .toLowerCase() === name.trim().toLowerCase();
  const column = header.findIndex(name => same(name, table?.highlight));
  const row = column < 0 ? rows.findIndex(cells => same(cells[0], table?.highlight)) : -1;
  const cell = i => ({
    textAlign: ['left', 'center', 'right'].includes(align[i]) ? align[i] : 'left',
    padding: `${pt(5)} ${pt(9)}`
  });
  const named = header.length > 1 && !rows.every(cells => /^[\d\s.,%€$+-]*$/.test(cells[0] ?? ''));
  return (
    <table
      className="w-full border-collapse"
      style={{ fontSize: pt(13), color: inkOf(colors), lineHeight: 1.25 }}
    >
      {header.length > 0 && (
        <thead>
          <tr>
            {header.map((h, i) => {
              const tone = i === column ? accent : dark;
              return (
                <th
                  key={i}
                  style={{ ...cell(i), fontWeight: 700, background: tone.fill, color: tone.text }}
                >
                  {String(h ?? '')}
                </th>
              );
            })}
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map((cells, r) => (
          <tr key={r} style={{ borderBottom: '1px solid #D9D9D9' }}>
            {cells.map((value, i) => {
              const tone = r === row || i === column ? mark : r % 2 ? light : null;
              return (
                <td
                  key={i}
                  style={{
                    ...cell(i),
                    background: tone?.fill,
                    color: tone?.text,
                    fontWeight: r === row || (named && i === 0) ? 700 : undefined
                  }}
                >
                  <Runs text={String(value ?? '')} />
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Matrix({ matrix, colors, fonts }) {
  const quadrants = listOf(matrix?.quadrants).slice(0, 4);
  return (
    <div
      className="flex h-full min-h-0 gap-[0.4em]"
      style={{ fontSize: pt(11), color: inkOf(colors) }}
    >
      {matrix?.yAxis && (
        <div
          className="flex items-center"
          style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)', fontWeight: 600 }}
        >
          {matrix.yAxis} →
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-[0.4em]">
        <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2" style={{ gap: pt(6) }}>
          {quadrants.map((q, i) => (
            <Box key={i} item={q} colors={colors} fonts={fonts} scale={0.9} />
          ))}
        </div>
        {matrix?.xAxis && (
          <div style={{ textAlign: 'center', fontWeight: 600 }}>{matrix.xAxis} →</div>
        )}
      </div>
    </div>
  );
}

function Timeline({ items, colors, fonts }) {
  return (
    <div className="relative flex" style={{ gap: pt(14), color: inkOf(colors) }}>
      <div
        aria-hidden="true"
        className="absolute left-0 right-0"
        style={{ top: pt(31), height: pt(1.5), background: toneStyle('dark', colors).fill }}
      />
      {items.map((item, i) => {
        const current = item?.current || item?.highlight;
        const name = current ? 'accent' : toneOf(item, 'light');
        const tone = toneStyle(name, colors);
        const plain = name === 'light';
        const colour = plain ? inkOf(colors) : tone.rule || tone.fill;
        return (
          <div key={i} {...PART} className="relative flex min-w-0 flex-1 flex-col">
            <div
              style={{
                height: pt(24),
                fontSize: pt(items.length > 6 ? 13 : 16),
                fontWeight: 700,
                color: plain || current ? colour : tone.label
              }}
            >
              {String(item?.date ?? '')}
            </div>
            <div
              aria-hidden="true"
              className="rounded-full"
              style={{ width: pt(14), height: pt(14), background: colour, marginBottom: pt(10) }}
            />
            {(item?.title || item?.text) && (
              <Box
                item={{ ...item, highlight: false, current: false, tone: name }}
                colors={colors}
                fonts={fonts}
                scale={items.length > 5 ? 0.85 : 1}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function Funnel({ items, colors, fonts }) {
  const palette = seriesColors(colors);
  return (
    <div className="flex h-full flex-col items-center justify-center" style={{ gap: pt(4) }}>
      {items.map((stage, i) => {
        const fill = palette[i % palette.length];
        return (
          <div
            key={i}
            {...PART}
            className="flex items-center justify-between rounded-[0.3em]"
            style={{
              width: `${100 - (i * 50) / Math.max(1, items.length - 1)}%`,
              minHeight: pt(30),
              background: fill,
              color: textOn(fill, colors),
              padding: `${pt(4)} ${pt(12)}`,
              fontSize: pt(12)
            }}
          >
            <span style={{ fontWeight: 700, fontFamily: fonts.heading }}>
              {textOf(stage?.title ?? stage)}
            </span>
            {stage?.value !== undefined && (
              <span style={{ fontWeight: 700 }}>{String(stage.value)}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Agenda({ items, colors, fonts }) {
  return (
    <ol className="flex flex-col" style={{ gap: pt(6), color: inkOf(colors) }}>
      {items.map((item, i) => {
        const current = item?.current || item?.highlight;
        return (
          <li
            key={i}
            {...PART}
            className="flex items-baseline"
            style={{ gap: pt(12), fontSize: pt(16) }}
          >
            <span
              className="inline-flex shrink-0 items-center justify-center rounded-full"
              style={{
                width: pt(26),
                height: pt(26),
                background: current ? highlightOf(colors) : colors.lt2,
                color: current ? textOn(highlightOf(colors), colors) : colors.dk1,
                fontWeight: 700,
                fontSize: pt(12)
              }}
            >
              {i + 1}
            </span>
            <span>
              <span style={{ fontWeight: current ? 700 : 500, fontFamily: fonts.heading }}>
                {typeof item === 'string' ? item : textOf(item?.title ?? item)}
              </span>
              {item?.text && item?.title && (
                <span style={{ display: 'block', fontSize: pt(12), opacity: 0.75 }}>
                  {item.text}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Quote({ quote, colors, fonts }) {
  const text = textOf(quote);
  return (
    <figure
      className="flex h-full flex-col justify-center"
      style={{
        color: inkOf(colors),
        paddingLeft: pt(16),
        borderLeft: `${pt(4)} solid ${highlightOf(colors)}`
      }}
    >
      <blockquote style={{ fontSize: pt(24), fontFamily: fonts.heading, lineHeight: 1.3 }}>
        “<Runs text={text} />”
      </blockquote>
      {quote?.author && (
        <figcaption style={{ marginTop: pt(12), fontSize: pt(14) }}>
          <strong>{quote.author}</strong>
          {quote.role && <span style={{ opacity: 0.7 }}>, {quote.role}</span>}
        </figcaption>
      )}
    </figure>
  );
}

function Picture({ image, colors }) {
  const src = safeImage(image);
  if (!src) return null;
  return (
    <figure className="flex h-full min-h-0 flex-col">
      <img
        src={src}
        alt={image?.caption || image?.alt || ''}
        className="min-h-0 w-full flex-1 object-contain"
      />
      {image?.caption && (
        <figcaption
          style={{ fontSize: pt(10), color: inkOf(colors), opacity: 0.75, marginTop: pt(4) }}
        >
          {image.caption}
        </figcaption>
      )}
    </figure>
  );
}

const CLIPS = {
  triangle: 'polygon(50% 0, 100% 100%, 0 100%)',
  diamond: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
  hexagon: 'polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)',
  chevron: 'polygon(0 0, 80% 0, 100% 50%, 80% 100%, 0 100%, 20% 50%)',
  homePlate: 'polygon(0 0, 80% 0, 100% 50%, 80% 100%, 0 100%)',
  pentagon: 'polygon(0 0, 80% 0, 100% 50%, 80% 100%, 0 100%)',
  arrow: 'polygon(0 30%, 70% 30%, 70% 0, 100% 50%, 70% 100%, 70% 70%, 0 70%)',
  rightArrow: 'polygon(0 30%, 70% 30%, 70% 0, 100% 50%, 70% 100%, 70% 70%, 0 70%)',
  leftArrow: 'polygon(100% 30%, 30% 30%, 30% 0, 0 50%, 30% 100%, 30% 70%, 100% 70%)',
  star: 'polygon(50% 0, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)',
  star5:
    'polygon(50% 0, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)',
  parallelogram: 'polygon(20% 0, 100% 0, 80% 100%, 0 100%)',
  trapezoid: 'polygon(20% 0, 80% 0, 100% 100%, 0 100%)',
  octagon: 'polygon(30% 0, 70% 0, 100% 30%, 100% 70%, 70% 100%, 30% 100%, 0 70%, 0 30%)'
};
const ROUND = {
  ellipse: '50%',
  donut: '50%',
  roundRect: '0.6em',
  cloud: '40%',
  can: '20% / 10%',
  callout: '0.4em'
};
const VALIGN = { t: 'flex-start', top: 'flex-start', b: 'flex-end', bottom: 'flex-end' };
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = value => Math.min(110, Math.max(-10, value));

/** The free canvas: shapes placed in percent of the content area or the slide. */
function Shapes({ shapes, colors, fonts, area }) {
  const markerId = `ihub-slide-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const lines = shapes.filter(
    s => s?.type === 'line' && (s.area === 'slide') === (area === 'slide')
  );
  return (
    <>
      {shapes.map((shape, i) => {
        if (!shape || typeof shape !== 'object' || shape.type === 'line') return null;
        if ((shape.area === 'slide') !== (area === 'slide')) return null;
        const box = {
          position: 'absolute',
          left: `${clamp(num(shape.x))}%`,
          top: `${clamp(num(shape.y))}%`,
          width: `${Math.max(0, num(shape.w, 20))}%`,
          height: `${Math.max(0, num(shape.h, 15))}%`,
          transform: shape.rotation ? `rotate(${num(shape.rotation)}deg)` : undefined
        };
        if (shape.type === 'icon') {
          const color = paint(shape.color || shape.fill, colors)?.fill || highlightOf(colors);
          const Icon = Outline[iconExportName(shape.icon)];
          return Icon ? <Icon key={i} aria-hidden="true" style={{ ...box, color }} /> : null;
        }
        if (shape.type === 'image') {
          const src = safeImage(shape);
          return src ? (
            <img
              key={i}
              src={src}
              alt={shape.alt || ''}
              style={{ ...box, objectFit: shape.fit === 'cover' ? 'cover' : 'contain' }}
            />
          ) : null;
        }
        const isText = shape.type === 'text';
        const fill = paint(shape.fill, colors) || (isText ? null : toneStyle('accent', colors));
        const line = paint(shape.line, colors);
        const color =
          paint(shape.color, colors)?.fill || (fill && !fill.none ? fill.text : inkOf(colors));
        const align = {
          l: 'left',
          left: 'left',
          r: 'right',
          right: 'right',
          ctr: 'center',
          center: 'center'
        }[shape.align];
        return (
          <div
            key={i}
            className="flex flex-col overflow-hidden"
            style={{
              ...box,
              background: fill?.fill || 'transparent',
              border:
                line && !line.none
                  ? `${pt(num(shape.lineWidth, 1))} ${shape.dash ? 'dashed' : 'solid'} ${line.fill}`
                  : undefined,
              borderRadius: ROUND[shape.type],
              clipPath: CLIPS[shape.type],
              color,
              justifyContent: VALIGN[shape.valign] || (isText ? 'flex-start' : 'center'),
              textAlign: align || (isText ? 'left' : 'center'),
              padding: isText ? 0 : pt(6),
              fontWeight: shape.bold ? 700 : undefined,
              fontStyle: shape.italic ? 'italic' : undefined,
              fontFamily: fonts.body
            }}
          >
            {shape.text && (
              <Text
                text={String(shape.text)}
                size={num(shape.size, isText ? 14 : 16)}
                color={color}
                accent={color}
              />
            )}
          </div>
        );
      })}
      {lines.length > 0 && (
        <svg
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <marker
              id={markerId}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={headingOf(colors)} />
            </marker>
          </defs>
          {lines.map((l, i) => {
            const stroke = paint(l.line || l.color || l.fill, colors)?.fill || headingOf(colors);
            return (
              <line
                key={i}
                x1={num(l.x)}
                y1={num(l.y)}
                x2={num(l.x2, num(l.x) + num(l.w))}
                y2={num(l.y2, num(l.y) + num(l.h))}
                stroke={stroke}
                strokeWidth={num(l.lineWidth, 1.5)}
                strokeDasharray={l.dash ? '4 3' : undefined}
                vectorEffect="non-scaling-stroke"
                markerEnd={
                  l.arrow === 'end' || l.arrow === 'both' ? `url(#${markerId})` : undefined
                }
                markerStart={
                  l.arrow === 'start' || l.arrow === 'both' ? `url(#${markerId})` : undefined
                }
              />
            );
          })}
        </svg>
      )}
    </>
  );
}

/** The heading above one part of a slide: a column, a chart, a row of boxes. */
function Heading({ text, tone, colors }) {
  return (
    <div
      className="shrink-0"
      style={{
        fontSize: pt(15),
        fontWeight: 700,
        color: tone ? headingToneOf(tone, colors) : inkOf(colors)
      }}
    >
      <Runs text={text} />
    </div>
  );
}

/** The one chart, table, picture or diagram of a block. */
function visualOf(block, props) {
  if (block.chart) {
    return (
      <div className="flex h-full min-h-0 flex-col" style={{ gap: pt(4) }}>
        {block.chart.title && <Heading text={textOf(block.chart.title)} {...props} />}
        <div className="min-h-0 flex-1">
          <SlideChart chart={block.chart} colors={props.colors} />
        </div>
      </div>
    );
  }
  if (block.table) return <Table table={block.table} colors={props.colors} />;
  if (block.matrix) return <Matrix matrix={block.matrix} {...props} />;
  if (block.timeline) return <Timeline items={listOf(block.timeline)} {...props} />;
  if (block.funnel) return <Funnel items={listOf(block.funnel)} {...props} />;
  if (block.agenda) return <Agenda items={listOf(block.agenda)} {...props} />;
  if (block.quote) return <Quote quote={block.quote} {...props} />;
  if (safeImage(block.image)) return <Picture image={block.image} colors={props.colors} />;
  return null;
}

/** The width of the content area of a wide slide, in inches: a `share` of it is a column. */
const CONTENT_INCHES = 12.1;

/** The columns a number of cards can take, most first: four are never three and one. */
const columnChoices = count => {
  if (count === 4) return [4, 2];
  return [3, 2].filter(columns => columns <= count);
};

/** How many cards stand side by side, as the PowerPoint builder arranges them. */
function cardColumns(count, share) {
  const width = share * CONTENT_INCHES;
  const part = width < 7.5;
  const narrowest = part ? (count === 4 ? 2.4 : 2.9) : 1.9;
  const wide = columns => (width - 0.2 * (columns - 1)) / columns >= narrowest;
  return columnChoices(count).find(wide) || 1;
}

function Cards({ items, share, colors, fonts }) {
  const columns = cardColumns(items.length, share);
  const narrow = share < 0.6;
  const stacked = columns === 1 && items.length > 1;
  const scale = narrow ? 1 : columns <= 3 && items.length <= 3 ? 1.1 : 1;
  const height = items.length > columns || narrow ? undefined : pt(270);
  return (
    <div
      className="grid min-h-0 flex-1"
      style={{
        gap: pt(stacked ? 9 : 14),
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridAutoRows: 'minmax(0, 1fr)',
        maxHeight: height
      }}
    >
      {items.map((card, i) => (
        <Box key={i} item={card} colors={colors} fonts={fonts} scale={scale} stacked={stacked} />
      ))}
    </div>
  );
}

const positive = value => (Number(value) > 0 ? Number(value) : 0);

/** The blocks of a row of the plan: `{columns: […]}`, a list of blocks, or one block. */
function columnsOf(row) {
  const list = Array.isArray(row) ? row : Array.isArray(row?.columns) ? row.columns : [row];
  return list
    .slice(0, 4)
    .map(block => (typeof block === 'string' ? { text: block } : block))
    .filter(block => block && typeof block === 'object');
}

/** Whether a row can use free height: it has cards, a chart or another picture of its content. */
const GROWING = [
  'chart',
  'table',
  'cards',
  'steps',
  'image',
  'matrix',
  'timeline',
  'funnel',
  'quote'
];

/** Parts without a height of their own: their row starts from this share of the slide (points). */
const VISUALS = ['chart', 'image', 'matrix', 'timeline', 'funnel'];
const VISUAL_HEIGHT = 150;

/**
 * Rows of parts: several forms on one slide. Each row gets the height it needs, and the rows
 * that can use more share the rest, as in the PowerPoint file.
 */
function Rows({ rows, colors, fonts }) {
  return rows.slice(0, 4).map((row, r) => {
    const columns = columnsOf(row);
    const total = columns.reduce((sum, block) => sum + (positive(block.width) || 1), 0);
    const arrows = row?.arrows === true;
    const grows = columns.some(block => GROWING.some(key => block[key]));
    const visual = columns.some(block => VISUALS.some(key => block[key]));
    return (
      <div
        key={r}
        className="flex min-h-0"
        style={{
          gap: pt(arrows ? 8 : 14),
          flex: grows
            ? `${positive(row?.height) || 1} 1 ${visual ? pt(VISUAL_HEIGHT) : 'auto'}`
            : '0 0 auto'
        }}
      >
        {columns.flatMap((block, c) => {
          const part = (
            <div
              key={c}
              className="min-h-0 min-w-0"
              style={{ flex: `${positive(block.width) || 1} 1 0%` }}
            >
              <Block
                block={block}
                colors={colors}
                fonts={fonts}
                compact
                share={(positive(block.width) || 1) / total}
              />
            </div>
          );
          return arrows && c ? [<Chevron key={`a${c}`} colors={colors} />, part] : [part];
        })}
      </div>
    );
  });
}

/** The content of a slide or of one column, in the order the PowerPoint builder places it. */
function Block({ block, colors, fonts, compact = false, share = compact ? 0.48 : 1 }) {
  const props = { colors, fonts };
  const narrow = share < 0.6;
  const metrics = listOf(block.metrics);
  const split = listOf(block.split);
  const steps = listOf(block.steps);
  const cards = listOf(block.cards);
  const rows = compact ? [] : listOf(block.rows);
  const callouts = listOf(block.callout).slice(0, 2);
  const visual = visualOf(block, props);
  const text =
    typeof block.text === 'string'
      ? block.text
      : Array.isArray(block.bullets)
        ? block.bullets.map(b => `- ${textOf(b)}`).join('\n')
        : '';
  const bodySize = compact ? 14 : SIZES.body;
  // One short paragraph with boxes is their lead: it stands above them and the callouts become
  // the banner below, as in the PowerPoint file.
  const lead =
    Boolean(text) &&
    cards.length + rows.length + steps.length + split.length > 0 &&
    !visual &&
    text.length <= 240 &&
    !text.includes('\n') &&
    !/^\s*([-*+]|\d+[.)])\s/.test(text);
  const banner = callouts.length > 0 && (Boolean(visual) || !text || lead);
  const others = visual || cards.length || rows.length || steps.length || split.length;
  const bars = others || metrics.length || (compact && !narrow);
  const body = lead ? '' : text;
  return (
    <div className="flex h-full min-h-0 flex-col" style={{ gap: pt(narrow ? 9 : 14) }}>
      {block.heading && <Heading text={textOf(block.heading)} tone={block.tone} {...props} />}
      {lead && (
        <div className="shrink-0">
          <Text text={text} size={bodySize} color={inkOf(colors)} accent={highlightOf(colors)} />
        </div>
      )}
      {metrics.length > 0 && <Metrics items={metrics} share={share} {...props} />}
      {split.length > 0 && <Split items={split} colors={colors} />}
      {steps.length > 0 && (
        <Row gap={8} grow={compact}>
          {steps.flatMap((step, i) => [
            ...(i ? [<Chevron key={`a${i}`} colors={colors} />] : []),
            <Box key={i} item={step} {...props} scale={steps.length > 4 || narrow ? 0.9 : 1} />
          ])}
        </Row>
      )}
      {(body || visual || (callouts.length > 0 && !banner)) && (
        <div className="flex min-h-0 flex-1" style={{ gap: pt(20) }}>
          {body && (
            <div className="min-w-0 flex-1">
              <Text
                text={body}
                size={bodySize}
                color={inkOf(colors)}
                accent={highlightOf(colors)}
                parts
              />
            </div>
          )}
          {visual && <div className="min-h-0 min-w-0 flex-1">{visual}</div>}
          {!banner && callouts.length > 0 && (
            <div
              className="flex min-w-0 flex-col self-start"
              style={{ gap: pt(10), flexBasis: '42%' }}
            >
              {callouts.map((c, i) => (
                <Box key={i} item={c} {...props} defaultTone="dark" scale={1.1} />
              ))}
            </div>
          )}
        </div>
      )}
      {cards.length > 0 && <Cards items={cards} share={share} {...props} />}
      {rows.length > 0 && <Rows rows={rows} {...props} />}
      {banner &&
        (bars ? (
          <Banners items={callouts} colors={colors} />
        ) : (
          <div className="flex min-h-0 flex-col" style={{ gap: pt(10) }}>
            {callouts.map((c, i) => (
              <Box key={i} item={c} {...props} defaultTone="dark" scale={narrow ? 1 : 1.2} />
            ))}
          </div>
        ))}
      {block.source && (
        <div
          className="mt-auto"
          style={{ fontSize: pt(SIZES.small), color: inkOf(colors), opacity: 0.65 }}
        >
          {String(block.source)}
        </div>
      )}
    </div>
  );
}

/** The layout names the PowerPoint builder accepts, with its aliases. */
const LAYOUTS = {
  title: 'title',
  cover: 'title',
  section: 'section',
  content: 'content',
  'two-column': 'two-column',
  twocolumn: 'two-column',
  two_column: 'two-column',
  comparison: 'two-column',
  'title-only': 'title-only',
  titleonly: 'title-only',
  blank: 'blank'
};

/** What a slide can show besides its title, as the plan names it. */
const BODY = [
  'text',
  'metrics',
  'table',
  'chart',
  'image',
  'cards',
  'steps',
  'callout',
  'split',
  'rows',
  'shapes',
  'diagram',
  'matrix',
  'timeline',
  'funnel',
  'agenda',
  'quote',
  'source'
];

/**
 * The slide type a slide is drawn as, resolved the way the PowerPoint builder
 * resolves it: a known layout name or alias, else two-column when it has
 * columns, a title slide when it is the first and shows nothing but its title
 * and subtitle, a section slide when a later content slide shows nothing but its
 * title, and content otherwise.
 *
 * @param {Object} slide
 * @param {number} [index] - Its place in the deck, from 0.
 */
export function slideKind(slide, index = -1) {
  const layout = String(slide?.layout || '')
    .trim()
    .toLowerCase();
  const empty = !BODY.some(key => slide?.[key]);
  // A content slide with nothing but its title is built as a section slide.
  if (LAYOUTS[layout] === 'content' && empty) return 'section';
  if (LAYOUTS[layout]) return LAYOUTS[layout];
  if (slide?.left || slide?.right) return 'two-column';
  if (index === 0 && empty) return 'title';
  return layout || !empty ? 'content' : 'section';
}

function Kicker({ slide, colors }) {
  const kicker = slide?.slots?.kicker;
  if (typeof kicker !== 'string' || !kicker.trim()) return null;
  return (
    <div style={{ fontSize: pt(12), fontWeight: 700, color: colors.kicker || kickerOf(colors) }}>
      {kicker}
    </div>
  );
}

/** The content area of a layout, from where the builder starts the content of the slide. */
function contentArea(box, top) {
  if (typeof top !== 'number' || top >= box.top + box.height) return box;
  return { ...box, top, height: box.top + box.height - top };
}

/**
 * One slide.
 *
 * @param {Object} props
 * @param {Object} props.slide - A slide of the plan.
 * @param {Object} props.deck - From `readDeck` (`theme`, `aspectRatio`, `footer`, `slideNumbers`).
 * @param {number} props.number - Its number, from 1.
 */
export default function SlideView({ slide, deck, number }) {
  // The template's fonts, with the widespread stand-in for one the reader's device lacks.
  const family = name => `"${name}", "${deck.theme.fonts.body}", Carlito, system-ui, sans-serif`;
  const fonts = {
    heading: family(deck.theme.fonts.heading),
    body: family(deck.theme.fonts.body)
  };
  // The tones of this slide, as the PowerPoint builder uses them.
  const colors = { ...deck.theme.colors, styles: stylesFor(slide, deck.theme.colors) };
  const kind = slideKind(slide, number - 1);
  // The template's look for this slide, when the file has it: background, graphics, boxes.
  const look = deck.look?.slides?.[number - 1] || null;
  const size = deck.look?.size;
  const ratio =
    look && size ? `${size.cx} / ${size.cy}` : deck.aspectRatio === '4:3' ? '4 / 3' : '16 / 9';
  const shapes = listOf(slide.shapes);
  const lead = typeof slide?.slots?.lead === 'string' ? slide.slots.lead : '';
  const dark = kind === 'section' && !look;
  const background = look
    ? look.background?.color || colors.lt1
    : dark
      ? highlightOf(colors)
      : colors.lt1;
  const ink =
    look?.textColor || (dark ? textOn(highlightOf(colors), colors) : textOn(background, colors));
  const heading = look?.titleColor || (dark ? ink : look ? textOn(background, colors) : colors.dk2);
  // Text on the slide's own background takes the template's colours; filled parts keep theirs.
  const surface = look ? { ...colors, ink, heading } : colors;
  const props = { colors: surface, fonts };
  // Where the title, the subtitle and the content go: the layout's boxes, else iHub's own.
  // The builder moves the title of a content slide up or down in its header (`look.header`).
  const header = kind === 'title' || kind === 'section' ? null : look?.header;
  const titleBox = header
    ? { ...boxStyle(header.title), justifyContent: 'center' }
    : look?.title
      ? { ...boxStyle(look.title.box), justifyContent: JUSTIFY[look.title.anchor] }
      : null;
  const subtitleBox = look?.subtitle
    ? { ...boxStyle(look.subtitle.box), justifyContent: JUSTIFY[look.subtitle.anchor] }
    : null;

  const subtitle = slide.subtitle && (
    <p
      style={{
        fontSize: pt(SIZES.subtitle),
        color: subtitleBox ? ink : undefined,
        marginTop: subtitleBox ? 0 : pt(12),
        opacity: 0.85
      }}
    >
      <Runs text={slide.subtitle} />
    </p>
  );

  let body;
  if ((kind === 'title' || kind === 'section') && titleBox) {
    body = (
      <>
        <div className="absolute flex flex-col" style={{ ...titleBox, color: heading }}>
          <Kicker slide={slide} colors={{ ...surface, kicker: heading }} />
          <h2
            style={{
              fontSize: pt(kind === 'title' ? SIZES.cover : SIZES.section),
              fontWeight: 700,
              fontFamily: fonts.heading,
              lineHeight: 1.1
            }}
          >
            <Runs text={kind === 'title' ? slide.title || deck.title : slide.title} />
          </h2>
          {!subtitleBox && subtitle}
        </div>
        {subtitleBox && subtitle && (
          <div className="absolute flex flex-col" style={subtitleBox}>
            {subtitle}
          </div>
        )}
      </>
    );
  } else if (kind === 'title') {
    body = (
      <div className="absolute inset-0 flex flex-col justify-center" style={{ padding: '0 8%' }}>
        {!look && (
          <div
            className="absolute left-0 top-0 h-full"
            style={{ width: '2.2%', background: highlightOf(colors) }}
          />
        )}
        <Kicker slide={slide} colors={colors} />
        <h2
          style={{
            fontSize: pt(SIZES.cover),
            fontWeight: 700,
            color: heading,
            fontFamily: fonts.heading,
            lineHeight: 1.1
          }}
        >
          <Runs text={slide.title || deck.title} />
        </h2>
        {slide.subtitle && (
          <p
            style={{
              fontSize: pt(SIZES.subtitle),
              color: ink,
              marginTop: pt(14),
              opacity: 0.85
            }}
          >
            <Runs text={slide.subtitle} />
          </p>
        )}
      </div>
    );
  } else if (kind === 'section') {
    body = (
      <div
        className="absolute inset-0 flex flex-col justify-center"
        style={{ padding: '0 8%', color: ink }}
      >
        <Kicker slide={slide} colors={{ ...surface, kicker: ink }} />
        <h2
          style={{
            fontSize: pt(SIZES.section),
            fontWeight: 700,
            fontFamily: fonts.heading,
            lineHeight: 1.1,
            color: heading
          }}
        >
          <Runs text={slide.title} />
        </h2>
        {subtitle}
      </div>
    );
  } else {
    const content =
      kind === 'blank' || kind === 'title-only' ? (
        kind === 'title-only' ? null : (
          <Block block={slide} {...props} />
        )
      ) : kind === 'two-column' ? (
        <div className="flex h-full min-h-0" style={{ gap: pt(24) }}>
          {[slide.left, slide.right].map((column, i) => (
            <div key={i} className="min-w-0 flex-1">
              {column && typeof column === 'object' ? (
                <Block block={column} {...props} compact />
              ) : (
                <Text text={textOf(column)} color={ink} accent={highlightOf(colors)} parts />
              )}
            </div>
          ))}
        </div>
      ) : (
        <Block block={slide} {...props} />
      );
    const contentBox =
      look?.body && kind !== 'blank'
        ? boxStyle(contentArea(look.body.box, header?.top))
        : {
            left: '5%',
            right: '5%',
            top: kind === 'blank' ? '6%' : lead ? '27%' : '22%',
            bottom: '10%'
          };
    body = (
      <>
        {header?.kicker && kind !== 'blank' && (
          <div
            className="absolute flex flex-col justify-end"
            style={{
              ...boxStyle({ ...header.kicker, left: header.title.left }),
              whiteSpace: 'nowrap'
            }}
          >
            <Kicker slide={slide} colors={surface} />
          </div>
        )}
        {kind !== 'blank' && (
          <div
            className="absolute flex flex-col"
            style={titleBox || { left: '5%', right: '5%', top: '5.5%' }}
          >
            {!header?.kicker && <Kicker slide={slide} colors={surface} />}
            <h2
              style={{
                fontSize: pt(SIZES.title),
                fontWeight: 700,
                color: heading,
                fontFamily: fonts.heading,
                lineHeight: 1.15
              }}
            >
              <Runs text={slide.title} />
            </h2>
            {lead && (
              <p style={{ fontSize: pt(14), color: ink, marginTop: pt(4), opacity: 0.8 }}>{lead}</p>
            )}
          </div>
        )}
        <div className="absolute" style={contentBox}>
          {content}
          <Shapes shapes={shapes} colors={surface} fonts={fonts} area="content" />
        </div>
      </>
    );
  }

  const footerText = slide.footer || (kind !== 'title' ? deck.footer : '');
  const showNumber = deck.slideNumbers && kind !== 'title';
  const smallStyle = { fontSize: pt(9), color: ink, opacity: 0.6 };
  let footer = null;
  if (look?.footer || look?.number) {
    footer = (
      <>
        {footerText && look.footer && (
          <div
            className="absolute flex items-center"
            style={{ ...boxStyle(look.footer.box), ...smallStyle }}
          >
            {footerText}
          </div>
        )}
        {showNumber && look.number && (
          <div
            className="absolute flex items-center justify-end"
            style={{ ...boxStyle(look.number.box), ...smallStyle }}
          >
            {number}
          </div>
        )}
      </>
    );
  } else if (footerText || showNumber) {
    footer = (
      <div
        className="absolute flex justify-between"
        style={{ left: '5%', right: '5%', bottom: kind === 'title' ? '6%' : '3.5%', ...smallStyle }}
      >
        <span>{footerText}</span>
        {showNumber && <span>{number}</span>}
      </div>
    );
  }

  // Sizes are points of the slide: `--pt` is one point at the width the slide is shown at.
  // Container units resolve against the outer box.
  return (
    <div className="w-full" style={{ containerType: 'inline-size' }}>
      <div
        className="relative w-full overflow-hidden"
        style={{
          aspectRatio: ratio,
          '--pt': `calc(100cqw / ${deck.size?.widthPt || slideWidthPt(deck.aspectRatio)})`,
          ...backgroundStyle(look?.background, background),
          color: ink,
          textAlign: 'left',
          fontFamily: fonts.body
        }}
        lang={deck.language}
      >
        {look && <TemplateLayer decorations={look.decorations} ink={ink} />}
        {body}
        <Shapes shapes={shapes} colors={surface} fonts={fonts} area="slide" />
        {footer}
      </div>
    </div>
  );
}
