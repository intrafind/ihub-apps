// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/* eslint-disable @eslint-react/no-array-index-key -- a slide is drawn from a fixed plan whose items have no ids */
import { useId } from 'react';
import * as Outline from '@heroicons/react/24/outline';
import {
  iconExportName,
  inlineRuns,
  listOf,
  paint,
  paragraphs,
  pt,
  safeImage,
  seriesColors,
  slideWidthPt,
  textOf,
  textOn,
  toneStyle
} from './slideStyle';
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

/** Markdown text: paragraphs, bullets and numbered steps. */
function Text({ text, size = SIZES.body, color, accent }) {
  const items = paragraphs(text);
  if (!items.length) return null;
  return (
    <div style={{ fontSize: pt(size), color, lineHeight: 1.3 }} className="space-y-[0.35em]">
      {items.map((item, i) => (
        <div
          key={i}
          className="flex gap-[0.5em]"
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

/** A card, step or callout box. */
function Box({ item, colors, fonts, size = 14, defaultTone = 'light', arrow = false }) {
  if (!item || typeof item !== 'object') {
    if (typeof item !== 'string') return null;
    item = { text: item };
  }
  const tone = toneStyle(
    item.highlight || item.current ? 'accent' : item.tone || defaultTone,
    colors
  );
  return (
    <div
      className="relative flex min-w-0 flex-1 flex-col gap-[0.3em] overflow-hidden rounded-[0.4em]"
      style={{
        background: tone.fill,
        color: tone.text,
        padding: pt(12),
        fontSize: pt(size)
      }}
    >
      <div className="flex items-start gap-[0.5em]">
        {item.number && (
          <span
            style={{ fontSize: '1.7em', fontWeight: 700, lineHeight: 1, fontFamily: fonts.heading }}
          >
            {item.number}
          </span>
        )}
        {item.icon && <SlideIcon name={item.icon} color={tone.text} size={size * 1.6} />}
      </div>
      {item.label && (
        <div style={{ fontSize: '0.75em', fontWeight: 700, letterSpacing: '0.06em', opacity: 0.8 }}>
          {String(item.label).toUpperCase()}
        </div>
      )}
      {item.title && (
        <div
          style={{ fontWeight: 700, fontFamily: fonts.heading, fontSize: '1.1em', lineHeight: 1.2 }}
        >
          <Runs text={item.title} />
        </div>
      )}
      {item.text && (
        <Text text={item.text} size={size * 0.9} color={tone.text} accent={tone.text} />
      )}
      {arrow && (
        <span
          aria-hidden="true"
          className="absolute right-[0.3em] top-1/2 -translate-y-1/2"
          style={{ opacity: 0.5, fontSize: '1.4em' }}
        >
          ›
        </span>
      )}
    </div>
  );
}

function Row({ children, gap = 10, grow = false }) {
  // A row that grows takes the free height, up to a cap, as cards do in the PowerPoint file.
  return (
    <div
      className={`flex min-h-0 items-stretch ${grow ? 'flex-1' : ''}`}
      style={{ gap: pt(gap), ...(grow ? { maxHeight: pt(245) } : {}) }}
    >
      {children}
    </div>
  );
}

function Metrics({ items, colors, fonts }) {
  return (
    <Row>
      {items.map((m, i) => (
        <div
          key={i}
          className="flex-1 rounded-[0.4em]"
          style={{
            background: colors.lt2,
            padding: pt(10),
            borderTop: `${pt(3)} solid ${colors.accent1}`
          }}
        >
          <div
            style={{
              fontSize: pt(28),
              fontWeight: 700,
              color: colors.accent1,
              fontFamily: fonts.heading
            }}
          >
            {String(m?.value ?? '')}
          </div>
          <div style={{ fontSize: pt(12), fontWeight: 600, color: colors.dk1 }}>
            {textOf(m?.label)}
          </div>
          {m?.note && (
            <div style={{ fontSize: pt(10), color: colors.dk1, opacity: 0.7 }}>{m.note}</div>
          )}
        </div>
      ))}
    </Row>
  );
}

function Split({ items, colors }) {
  const palette = seriesColors(colors);
  const total =
    items.reduce((sum, s) => sum + (Number(s?.share) > 0 ? Number(s.share) : 0), 0) || items.length;
  return (
    <div className="flex overflow-hidden rounded-[0.4em]" style={{ height: pt(44) }}>
      {items.map((s, i) => {
        const share = Number(s?.share) > 0 ? Number(s.share) : total / items.length;
        const fill = palette[i % palette.length];
        return (
          <div
            key={i}
            className="flex flex-col justify-center overflow-hidden"
            style={{
              width: `${(share / total) * 100}%`,
              background: fill,
              color: textOn(fill, colors),
              padding: `0 ${pt(8)}`
            }}
          >
            <span style={{ fontSize: pt(14), fontWeight: 700 }}>{String(s?.value ?? '')}</span>
            <span style={{ fontSize: pt(10) }}>{textOf(s?.label)}</span>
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
  const cell = i => ({
    textAlign: ['left', 'center', 'right'].includes(align[i]) ? align[i] : 'left',
    padding: `${pt(4)} ${pt(8)}`
  });
  return (
    <table className="w-full border-collapse" style={{ fontSize: pt(12), color: inkOf(colors) }}>
      {header.length > 0 && (
        <thead>
          <tr style={{ background: colors.accent1, color: textOn(colors.accent1, colors) }}>
            {header.map((h, i) => (
              <th key={i} style={{ ...cell(i), fontWeight: 700 }}>
                {String(h ?? '')}
              </th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map((row, r) => (
          <tr
            key={r}
            style={{
              background: r % 2 ? colors.lt2 : 'transparent',
              color: r % 2 ? colors.dk1 : undefined,
              borderBottom: `1px solid ${colors.lt2}`
            }}
          >
            {row.map((value, i) => (
              <td key={i} style={cell(i)}>
                <Runs text={String(value ?? '')} />
              </td>
            ))}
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
            <Box key={i} item={q} colors={colors} fonts={fonts} size={12} />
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
    <div className="relative flex" style={{ gap: pt(8), paddingTop: pt(26), color: inkOf(colors) }}>
      <div
        className="absolute left-0 right-0"
        style={{ top: pt(32), height: pt(2), background: colors.lt2 }}
      />
      {items.map((item, i) => {
        const current = item?.current || item?.highlight;
        const dot = current ? colors.accent1 : headingOf(colors);
        return (
          <div key={i} className="relative min-w-0 flex-1" style={{ fontSize: pt(12) }}>
            <div
              className="absolute rounded-full"
              style={{
                top: pt(-1),
                left: 0,
                width: pt(14),
                height: pt(14),
                background: dot,
                transform: `translateY(-${pt(-1)})`
              }}
            />
            <div
              style={{
                position: 'absolute',
                top: pt(-24),
                fontWeight: 700,
                color: current ? colors.accent1 : headingOf(colors)
              }}
            >
              {String(item?.date ?? '')}
            </div>
            <div style={{ paddingTop: pt(22) }} className="space-y-[0.25em]">
              {item?.icon && <SlideIcon name={item.icon} color={dot} size={18} />}
              <div style={{ fontWeight: 700, fontFamily: fonts.heading }}>
                <Runs text={textOf(item)} />
              </div>
              {item?.text && item?.title && (
                <Text text={item.text} size={11} color={inkOf(colors)} accent={colors.accent1} />
              )}
            </div>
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
          <li key={i} className="flex items-baseline" style={{ gap: pt(12), fontSize: pt(16) }}>
            <span
              className="inline-flex shrink-0 items-center justify-center rounded-full"
              style={{
                width: pt(26),
                height: pt(26),
                background: current ? colors.accent1 : colors.lt2,
                color: current ? textOn(colors.accent1, colors) : colors.dk1,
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
        borderLeft: `${pt(4)} solid ${colors.accent1}`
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
          const color = paint(shape.color || shape.fill, colors)?.fill || colors.accent1;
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

/** The one chart, table, picture or diagram of a block. */
function visualOf(block, props) {
  if (block.chart) return <SlideChart chart={block.chart} colors={props.colors} />;
  if (block.table) return <Table table={block.table} colors={props.colors} />;
  if (block.matrix) return <Matrix matrix={block.matrix} {...props} />;
  if (block.timeline) return <Timeline items={listOf(block.timeline)} {...props} />;
  if (block.funnel) return <Funnel items={listOf(block.funnel)} {...props} />;
  if (block.agenda) return <Agenda items={listOf(block.agenda)} {...props} />;
  if (block.quote) return <Quote quote={block.quote} {...props} />;
  if (safeImage(block.image)) return <Picture image={block.image} colors={props.colors} />;
  return null;
}

/** The content of a slide or of one column, in the order the PowerPoint builder places it. */
function Block({ block, colors, fonts, compact = false }) {
  const props = { colors, fonts };
  const metrics = listOf(block.metrics);
  const split = listOf(block.split);
  const steps = listOf(block.steps);
  const cards = listOf(block.cards);
  const callouts = listOf(block.callout).slice(0, 2);
  const visual = visualOf(block, props);
  const text =
    typeof block.text === 'string'
      ? block.text
      : Array.isArray(block.bullets)
        ? block.bullets.map(b => `- ${textOf(b)}`).join('\n')
        : '';
  const bodySize = compact ? 14 : SIZES.body;
  // One short paragraph with cards is their lead: it stands above them and the callouts become
  // the banner below, as in the PowerPoint file.
  const lead =
    cards.length > 0 &&
    !visual &&
    text.length <= 240 &&
    !text.includes('\n') &&
    !/^\s*([-*+]|\d+[.)])\s/.test(text);
  const banner = callouts.length > 0 && !visual && (!text || lead);
  return (
    <div className="flex h-full min-h-0 flex-col" style={{ gap: pt(10) }}>
      {block.heading && (
        <div
          style={{
            fontSize: pt(18),
            fontWeight: 700,
            color: headingOf(colors),
            fontFamily: fonts.heading
          }}
        >
          <Runs text={block.heading} />
        </div>
      )}
      {metrics.length > 0 && <Metrics items={metrics} {...props} />}
      {split.length > 0 && <Split items={split} colors={colors} />}
      {steps.length > 0 && (
        <Row gap={6}>
          {steps.map((s, i) => (
            <Box
              key={i}
              item={s}
              {...props}
              size={compact ? 11 : 12}
              arrow={i < steps.length - 1}
            />
          ))}
        </Row>
      )}
      {(text || visual || (callouts.length > 0 && !banner)) && (
        <div className="flex min-h-0 flex-1" style={{ gap: pt(16) }}>
          {text && (
            <div className="min-w-0 flex-1">
              <Text text={text} size={bodySize} color={inkOf(colors)} accent={colors.accent1} />
            </div>
          )}
          {visual && <div className="min-h-0 min-w-0 flex-1">{visual}</div>}
          {!visual && callouts.length > 0 && (
            <div
              className="flex min-w-0 flex-col"
              style={{ gap: pt(8), flexBasis: text ? '38%' : '100%' }}
            >
              {callouts.map((c, i) => (
                <Box key={i} item={c} {...props} defaultTone="dark" size={13} />
              ))}
            </div>
          )}
        </div>
      )}
      {cards.length > 0 && (
        <Row gap={8} grow>
          {cards.map((c, i) => (
            <Box key={i} item={c} {...props} size={compact ? 11 : 12} />
          ))}
        </Row>
      )}
      {banner && (
        <Row gap={8}>
          {callouts.map((c, i) => (
            <Box key={i} item={c} {...props} defaultTone="dark" size={13} />
          ))}
        </Row>
      )}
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
    <div
      style={{ fontSize: pt(11), fontWeight: 700, letterSpacing: '0.08em', color: colors.accent1 }}
    >
      {kicker.toUpperCase()}
    </div>
  );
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
  const { colors, fonts } = deck.theme;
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
      ? colors.accent1
      : colors.lt1;
  const ink =
    look?.textColor || (dark ? textOn(colors.accent1, colors) : textOn(background, colors));
  const heading = look?.titleColor || (dark ? ink : look ? textOn(background, colors) : colors.dk2);
  // Text on the slide's own background takes the template's colours; filled parts keep theirs.
  const surface = look ? { ...colors, ink, heading } : colors;
  const props = { colors: surface, fonts };
  // Where the title, the subtitle and the content go: the layout's boxes, else iHub's own.
  const titleBox = look?.title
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
          <Kicker slide={slide} colors={{ ...colors, accent1: heading }} />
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
            style={{ width: '2.2%', background: colors.accent1 }}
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
        <Kicker slide={slide} colors={{ ...colors, accent1: ink }} />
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
                <Text text={textOf(column)} color={ink} accent={colors.accent1} />
              )}
            </div>
          ))}
        </div>
      ) : (
        <Block block={slide} {...props} />
      );
    const contentBox =
      look?.body && kind !== 'blank'
        ? boxStyle(look.body.box)
        : {
            left: '5%',
            right: '5%',
            top: kind === 'blank' ? '6%' : lead ? '27%' : '22%',
            bottom: '10%'
          };
    body = (
      <>
        {kind !== 'blank' && (
          <div
            className="absolute flex flex-col"
            style={titleBox || { left: '5%', right: '5%', top: '5.5%' }}
          >
            <Kicker slide={slide} colors={colors} />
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
          fontFamily: `"${fonts.body}", system-ui, sans-serif`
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
