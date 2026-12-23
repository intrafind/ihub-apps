// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/* eslint-disable @eslint-react/no-array-index-key -- a chart is drawn from a fixed plan whose items have no ids */
import { useEffect, useRef, useState } from 'react';
import { highlightsBars, showsValues } from '../../../../shared/slideCharts.js';
import { toneOfItem } from '../../../../shared/slideTones.js';
import { listOf, pt, seriesColors, stylesOf, textOn, toneStyle } from './slideStyle';

/**
 * A chart of the slide plan as SVG: `column`, `bar`, `line`, `area`, `pie`
 * and `doughnut`, stacked or not, with the values shown when asked for. The
 * PowerPoint file has the native, editable chart; this is its picture.
 */

/** The size a chart is drawn at before its room is known, in points of the slide. */
const DEFAULT_SIZE = { W: 400, H: 240 };
const TYPES = ['column', 'bar', 'line', 'area', 'pie', 'doughnut'];

/** A number as the plan's `numberFormat` roughly asks (`0.0%`, `#,##0`, decimals). */
export function formatValue(value, numberFormat) {
  if (!Number.isFinite(value)) return '';
  const format = typeof numberFormat === 'string' ? numberFormat : '';
  const given = /\.(0+)/.exec(format)?.[1].length;
  if (format.includes('%')) {
    return `${(value * 100).toFixed(given ?? (Number.isInteger(value) ? 0 : 1))} %`;
  }
  // Without a format the value as it is, like PowerPoint: 1.35 is not 1.4.
  return value.toLocaleString(undefined, {
    minimumFractionDigits: given ?? 0,
    maximumFractionDigits: given ?? (format ? 0 : 2)
  });
}

/** The chart's data, cleaned: categories, series with numeric values, its type. */
export function chartData(chart) {
  const type = TYPES.includes(chart?.type) ? chart.type : 'column';
  const categories = Array.isArray(chart?.categories) ? chart.categories.map(String) : [];
  const series = (Array.isArray(chart?.series) ? chart.series : [])
    .filter(s => s && Array.isArray(s.values))
    .map((s, i) => ({
      name: typeof s.name === 'string' ? s.name : `Series ${i + 1}`,
      values: categories.map((_, c) => {
        const v = Number(s.values[c]);
        return Number.isFinite(v) ? v : 0;
      })
    }));
  // The PowerPoint builder stacks only these types; a stacked line shows its real values there.
  const stacked = chart?.stacked === true && ['bar', 'column', 'area'].includes(type);
  return { type, categories, series, stacked };
}

const GREY = '#BFBFBF';

/**
 * The colours of the bars (one series: by category) or of the series, and whether bars are
 * coloured one by one. The categories named in `highlight` stand out, the others are grey.
 */
export function chartColors(chart, data, colors) {
  const palette = seriesColors(colors);
  // An unknown tone is ignored, as in the PowerPoint file.
  const name = toneOfItem(chart);
  const tone = name ? toneStyle(name, colors) : null;
  const main = tone ? tone.rule || tone.fill : palette[0];
  const own = [main, ...palette.filter(color => color !== main)];
  const highlighted = (
    typeof chart?.highlight === 'string' || typeof chart?.highlight === 'number'
      ? [chart.highlight]
      : listOf(chart?.highlight)
  ).map(name => String(name).trim().toLowerCase());
  const names = new Set(highlighted);
  const marked = data.categories.map(name => names.has(name.trim().toLowerCase()));
  if (highlightsBars(data) && marked.some(Boolean)) {
    return { palette: marked.map(mark => (mark ? main : GREY)), byCategory: true };
  }
  return { palette: own, byCategory: false };
}

function niceStep(value) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].find(s => s * power >= value) * power;
}

/**
 * The value axis: from `low` (0, or below it for negative values) to `high`,
 * in four or so even steps. Negative values are drawn below the zero line, as
 * the native PowerPoint chart draws them.
 */
export function valueAxis(min, max) {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (lo === hi) return { low: 0, high: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
  const step = niceStep((hi - lo) / 4);
  const low = Math.floor(lo / step) * step;
  const high = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let tick = low; tick <= high + step / 2; tick += step)
    ticks.push(Math.round(tick * 1e9) / 1e9);
  return { low, high, ticks };
}

function Legend({ names, palette, color }) {
  if (names.length < 2) return null;
  return (
    <div className="flex flex-wrap justify-center" style={{ gap: pt(10), fontSize: pt(10), color }}>
      {names.map((name, i) => (
        <span key={i} className="inline-flex items-center" style={{ gap: pt(4) }}>
          <span
            aria-hidden="true"
            style={{ width: pt(8), height: pt(8), background: palette[i % palette.length] }}
          />
          {name}
        </span>
      ))}
    </div>
  );
}

/**
 * The room a chart has, in points of the slide, so its text has the size of the other text and
 * the bars fill the width. `ref` goes on the box around the chart, `probe` is drawn inside it.
 */
function useRoom() {
  const ref = useRef(null);
  const [size, setSize] = useState(DEFAULT_SIZE);
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const point = (box.querySelector('[data-point]')?.getBoundingClientRect().width || 0) / 100;
      const { width, height } = box.getBoundingClientRect();
      if (!point || width < point * 40 || height < point * 40) return;
      setSize({ W: Math.round(width / point), H: Math.round(height / point) });
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const probe = (
    <span data-point aria-hidden="true" className="invisible absolute" style={{ width: pt(100) }} />
  );
  return { ref, probe, ...size };
}

function Pie({ data, palette, chart, colors }) {
  const { ref, probe, W, H } = useRoom();
  const values = data.series[0]?.values || [];
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0) || 1;
  const r = Math.min(W, H) * 0.46;
  const inner = data.type === 'doughnut' ? r * 0.55 : 0;
  let angle = -Math.PI / 2;
  const point = (a, radius) => [W / 2 + radius * Math.cos(a), H / 2 + radius * Math.sin(a)];
  return (
    <>
      <div ref={ref} className="relative min-h-0 w-full flex-1">
        {probe}
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="absolute inset-0 h-full w-full"
          role="img"
          aria-label={chart?.title || data.series[0]?.name || ''}
        >
          {values.map((v, i) => {
            const share = Math.max(0, v) / total;
            if (share <= 0) return null;
            const start = angle;
            const end = angle + share * 2 * Math.PI;
            angle = end;
            const large = end - start > Math.PI ? 1 : 0;
            const [x1, y1] = point(start, r);
            const [x2, y2] = point(end - 1e-6, r);
            const [x3, y3] = point(end - 1e-6, inner);
            const [x4, y4] = point(start, inner);
            const d = inner
              ? `M${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} L${x3},${y3} A${inner},${inner} 0 ${large} 0 ${x4},${y4} Z`
              : `M${W / 2},${H / 2} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z`;
            const [lx, ly] = point((start + end) / 2, inner ? (r + inner) / 2 : r * 0.62);
            return (
              <g key={i}>
                <path
                  d={d}
                  fill={palette[i % palette.length]}
                  stroke={colors.lt1}
                  strokeWidth="1.5"
                />
                {showsValues(chart) && share > 0.04 && (
                  <text
                    x={lx}
                    y={ly}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontSize="13"
                    fill={textOn(palette[i % palette.length], colors)}
                    fontWeight="600"
                  >
                    {formatValue(v, chart.numberFormat)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <Legend names={data.categories} palette={palette} color={colors.dk1} />
    </>
  );
}

/**
 * @param {Object} props
 * @param {Object} props.chart - The plan's `chart`.
 * @param {Object} props.colors - Theme colours.
 */
export default function SlideChart({ chart, colors }) {
  const { ref, probe, W, H } = useRoom();
  const data = chartData(chart);
  const { palette, byCategory } = chartColors(chart, data, colors);
  if (!data.categories.length || !data.series.length) return null;
  if (data.type === 'pie' || data.type === 'doughnut') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <Pie data={data} palette={palette} chart={chart} colors={colors} />
      </div>
    );
  }
  const { categories, series, stacked } = data;
  const horizontal = data.type === 'bar';
  // Stacked values add up from the zero line: positive ones upward, negative ones downward.
  const sums = sign =>
    categories.map((_, c) =>
      series.reduce((sum, s) => sum + (Math.sign(s.values[c]) === sign ? s.values[c] : 0), 0)
    );
  const all = series.flatMap(s => s.values);
  const lineStack = stacked && data.type === 'area';
  const cumulative = (si, c) => series.slice(0, si + 1).reduce((sum, t) => sum + t.values[c], 0);
  const extremes =
    stacked && !lineStack
      ? [...sums(1), ...sums(-1)]
      : lineStack
        ? categories.flatMap((_, c) => series.map((__, si) => cumulative(si, c)))
        : all;
  const { low, high, ticks } = valueAxis(Math.min(...extremes), Math.max(...extremes));
  // Bars with their values written on them need no value axis and no grid.
  const labelled = showsValues(chart) && (data.type === 'column' || data.type === 'bar');
  const pad = {
    left: horizontal ? 96 : labelled && !horizontal ? 8 : 44,
    right: horizontal ? 40 : 8,
    top: labelled ? 18 : 10,
    bottom: labelled && horizontal ? 8 : 30
  };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const extent = horizontal ? plotW : plotH;
  const band = (horizontal ? plotH : plotW) / categories.length;
  // Distance of a value from the low end of the axis.
  const at = v => ((v - low) / (high - low)) * extent;
  const zero = at(0);
  const ink = `#${stylesOf(colors).muted}`;
  const marks = [];

  if (data.type === 'line' || data.type === 'area') {
    series.forEach((s, si) => {
      const pts = s.values.map((v, c) => [
        pad.left + band * (c + 0.5),
        pad.top + plotH - at(lineStack ? cumulative(si, c) : v)
      ]);
      const color = palette[si % palette.length];
      const path = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
      if (data.type === 'area') {
        const base = pad.top + plotH - zero;
        marks.push(
          <path
            key={`a${si}`}
            d={`${path} L${pts.at(-1)[0]},${base} L${pts[0][0]},${base} Z`}
            fill={color}
            opacity="0.35"
          />
        );
      }
      marks.push(<path key={`l${si}`} d={path} fill="none" stroke={color} strokeWidth="2.5" />);
      pts.forEach(([x, y], c) => {
        marks.push(<circle key={`p${si}-${c}`} cx={x} cy={y} r="3" fill={color} />);
        if (showsValues(chart)) {
          marks.push(
            <text key={`v${si}-${c}`} x={x} y={y - 7} textAnchor="middle" fontSize="13" fill={ink}>
              {formatValue(s.values[c], chart.numberFormat)}
            </text>
          );
        }
      });
    });
  } else {
    categories.forEach((_, c) => {
      const offsets = { 1: 0, [-1]: 0 };
      const width = stacked ? band * 0.6 : (band * 0.7) / series.length;
      series.forEach((s, si) => {
        const value = s.values[c];
        const sign = value < 0 ? -1 : 1;
        // The bar runs from `from` to `to`, both measured from the low end of the axis.
        const from = at(stacked ? offsets[sign] : 0);
        const to = at((stacked ? offsets[sign] : 0) + value);
        if (stacked) offsets[sign] += value;
        const length = Math.abs(to - from);
        const start = band * c + band * (stacked ? 0.2 : 0.15) + (stacked ? 0 : width * si);
        const color = palette[(byCategory ? c : si) % palette.length];
        const rect = horizontal
          ? { x: pad.left + Math.min(from, to), y: pad.top + start, width: length, height: width }
          : { x: pad.left + start, y: pad.top + plotH - Math.max(from, to), width, height: length };
        marks.push(<rect key={`r${si}-${c}`} {...rect} fill={color} />);
        if (showsValues(chart) && value !== 0) {
          const below = value < 0;
          marks.push(
            <text
              key={`v${si}-${c}`}
              x={
                horizontal
                  ? below
                    ? rect.x - 3
                    : rect.x + rect.width + 3
                  : rect.x + rect.width / 2
              }
              y={
                horizontal
                  ? rect.y + rect.height / 2
                  : below
                    ? rect.y + rect.height + 13
                    : rect.y - 3
              }
              textAnchor={horizontal ? (below ? 'end' : 'start') : 'middle'}
              dominantBaseline={horizontal ? 'middle' : 'auto'}
              fontSize="13"
              fontWeight="600"
              fill={ink}
            >
              {formatValue(value, chart.numberFormat)}
            </text>
          );
        }
      });
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ gap: pt(4) }}>
      <div ref={ref} className="relative min-h-0 w-full flex-1">
        {probe}
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="absolute inset-0 h-full w-full"
          role="img"
          aria-label={chart?.title || series.map(s => s.name).join(', ')}
        >
          {(labelled ? [] : ticks).map((tick, i) => {
            const position = at(tick);
            return horizontal ? (
              <g key={i}>
                <line
                  x1={pad.left + position}
                  x2={pad.left + position}
                  y1={pad.top}
                  y2={pad.top + plotH}
                  stroke={tick === 0 && low < 0 ? ink : '#D9D9D9'}
                />
                <text
                  x={pad.left + position}
                  y={H - 10}
                  textAnchor="middle"
                  fontSize="12"
                  fill={ink}
                >
                  {formatValue(tick, chart?.numberFormat)}
                </text>
              </g>
            ) : (
              <g key={i}>
                <line
                  x1={pad.left}
                  x2={W - pad.right}
                  y1={pad.top + plotH - position}
                  y2={pad.top + plotH - position}
                  stroke={tick === 0 && low < 0 ? ink : '#D9D9D9'}
                />
                <text
                  x={pad.left - 4}
                  y={pad.top + plotH - position}
                  textAnchor="end"
                  dominantBaseline="middle"
                  fontSize="12"
                  fill={ink}
                >
                  {formatValue(tick, chart?.numberFormat)}
                </text>
              </g>
            );
          })}
          {marks}
          {labelled && low < 0 && (
            <line
              {...(horizontal
                ? { x1: pad.left + zero, x2: pad.left + zero, y1: pad.top, y2: pad.top + plotH }
                : {
                    x1: pad.left,
                    x2: W - pad.right,
                    y1: pad.top + plotH - zero,
                    y2: pad.top + plotH - zero
                  })}
              stroke={ink}
            />
          )}
          {categories.map((name, c) =>
            horizontal ? (
              <text
                key={c}
                x={pad.left - 4}
                y={pad.top + band * (c + 0.5)}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize="13"
                fill={ink}
              >
                {name.length > 15 ? `${name.slice(0, 14)}…` : name}
              </text>
            ) : (
              <text
                key={c}
                x={pad.left + band * (c + 0.5)}
                y={H - 12}
                textAnchor="middle"
                fontSize="13"
                fill={ink}
              >
                {name}
              </text>
            )
          )}
        </svg>
      </div>
      <Legend names={series.map(s => s.name)} palette={palette} color={ink} />
    </div>
  );
}
