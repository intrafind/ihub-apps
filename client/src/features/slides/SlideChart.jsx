// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/* eslint-disable @eslint-react/no-array-index-key -- a chart is drawn from a fixed plan whose items have no ids */
import { pt, seriesColors } from './slideStyle';

/**
 * A chart of the slide plan as SVG: `column`, `bar`, `line`, `area`, `pie`
 * and `doughnut`, stacked or not, with the values shown when asked for. The
 * PowerPoint file has the native, editable chart; this is its picture.
 */

const W = 400;
const H = 240;
const PAD = { left: 44, right: 8, top: 10, bottom: 30 };
const TYPES = ['column', 'bar', 'line', 'area', 'pie', 'doughnut'];

/** A number as the plan's `numberFormat` roughly asks (`0.0%`, `#,##0`, decimals). */
export function formatValue(value, numberFormat) {
  if (!Number.isFinite(value)) return '';
  const format = typeof numberFormat === 'string' ? numberFormat : '';
  const decimals = /\.(0+)/.exec(format)?.[1].length ?? (Number.isInteger(value) ? 0 : 1);
  if (format.includes('%')) return `${(value * 100).toFixed(decimals)} %`;
  return value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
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

function Pie({ data, palette, chart, colors }) {
  const values = data.series[0]?.values || [];
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0) || 1;
  const r = 100;
  const inner = data.type === 'doughnut' ? 55 : 0;
  let angle = -Math.PI / 2;
  const point = (a, radius) => [W / 2 + radius * Math.cos(a), H / 2 + radius * Math.sin(a)];
  return (
    <>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="min-h-0 w-full flex-1"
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
              {chart?.showValues && share > 0.04 && (
                <text
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize="13"
                  fill="#fff"
                >
                  {formatValue(v, chart.numberFormat)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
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
  const data = chartData(chart);
  const palette = seriesColors(colors);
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
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const extent = horizontal ? plotW : plotH;
  const band = (horizontal ? plotH : plotW) / categories.length;
  // Distance of a value from the low end of the axis.
  const at = v => ((v - low) / (high - low)) * extent;
  const zero = at(0);
  const ink = colors.dk1;
  const marks = [];

  if (data.type === 'line' || data.type === 'area') {
    series.forEach((s, si) => {
      const pts = s.values.map((v, c) => [
        PAD.left + band * (c + 0.5),
        PAD.top + plotH - at(lineStack ? cumulative(si, c) : v)
      ]);
      const color = palette[si % palette.length];
      const path = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
      if (data.type === 'area') {
        const base = PAD.top + plotH - zero;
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
        if (chart?.showValues) {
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
        const color = palette[si % palette.length];
        const rect = horizontal
          ? { x: PAD.left + Math.min(from, to), y: PAD.top + start, width: length, height: width }
          : { x: PAD.left + start, y: PAD.top + plotH - Math.max(from, to), width, height: length };
        marks.push(<rect key={`r${si}-${c}`} {...rect} fill={color} />);
        if (chart?.showValues && value !== 0) {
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
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="min-h-0 w-full flex-1"
        role="img"
        aria-label={chart?.title || series.map(s => s.name).join(', ')}
      >
        {ticks.map((tick, i) => {
          const position = at(tick);
          return horizontal ? (
            <g key={i}>
              <line
                x1={PAD.left + position}
                x2={PAD.left + position}
                y1={PAD.top}
                y2={PAD.top + plotH}
                stroke={tick === 0 && low < 0 ? ink : colors.lt2}
              />
              <text x={PAD.left + position} y={H - 12} textAnchor="middle" fontSize="12" fill={ink}>
                {formatValue(tick, chart?.numberFormat)}
              </text>
            </g>
          ) : (
            <g key={i}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={PAD.top + plotH - position}
                y2={PAD.top + plotH - position}
                stroke={tick === 0 && low < 0 ? ink : colors.lt2}
              />
              <text
                x={PAD.left - 4}
                y={PAD.top + plotH - position}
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
        {categories.map((name, c) =>
          horizontal ? (
            <text
              key={c}
              x={PAD.left - 4}
              y={PAD.top + band * (c + 0.5)}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize="13"
              fill={ink}
            >
              {name.length > 8 ? `${name.slice(0, 7)}…` : name}
            </text>
          ) : (
            <text
              key={c}
              x={PAD.left + band * (c + 0.5)}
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
      <Legend names={series.map(s => s.name)} palette={palette} color={ink} />
    </div>
  );
}
