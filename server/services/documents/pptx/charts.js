// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createRequire } from 'node:module';
import JSZip from 'jszip';
import { INVALID_XML_CHARS, REL_TYPES, readRels, resolveTarget } from '../ooxml/opcPackage.js';
import { highlightsBars, showsValues } from '../../../../shared/slideCharts.js';
import { isColourfulAccent, styleOf, tint, toneOfItem } from '../../../../shared/slideTones.js';
import { EMU_PER_INCH } from './pptxXml.js';

/**
 * Native PowerPoint charts (editable in PowerPoint, with their data in an
 * embedded workbook).
 *
 * pptxgenjs writes the chart parts: it renders every chart of a presentation
 * onto a slide of a scratch presentation of the same size, at the position it
 * will have. `buildPptx.js` then moves each chart part, its workbook and its
 * frame onto the real slide. Colours are the template's theme accents and the
 * labels use its body font, so charts match the deck.
 *
 * Only data reaches pptxgenjs: numbers and short strings. Nothing is read
 * from disk or fetched.
 */

const require = createRequire(import.meta.url);
const PptxGenJS = require('pptxgenjs');

export const CHART_TYPES = Object.freeze(['bar', 'column', 'line', 'pie', 'doughnut', 'area']);

export const CHART_LIMITS = Object.freeze({
  maxSeries: 12,
  maxCategories: 60,
  maxLabelChars: 80
});

/**
 * Check and normalise a chart from the model.
 *
 * @param {unknown} chart
 * @param {string[]} warnings
 * @returns {Object|null}
 */
export function sanitizeChart(chart, warnings) {
  if (!chart || typeof chart !== 'object') return null;
  const type = CHART_TYPES.includes(chart.type) ? chart.type : 'column';
  // pptxgenjs escapes markup but passes control characters through, which
  // XML (the chart part, its workbook) cannot hold.
  const clean = value => String(value ?? '').replace(INVALID_XML_CHARS, '');
  const label = value => clean(value).slice(0, CHART_LIMITS.maxLabelChars);
  const categories = Array.isArray(chart.categories)
    ? chart.categories.slice(0, CHART_LIMITS.maxCategories).map(label)
    : [];
  const series = (Array.isArray(chart.series) ? chart.series : [])
    .slice(0, CHART_LIMITS.maxSeries)
    .map((s, i) => ({
      name: label(s?.name || `Series ${i + 1}`),
      values: categories.map((_, c) => {
        const value = Number(Array.isArray(s?.values) ? s.values[c] : undefined);
        return Number.isFinite(value) ? value : 0;
      })
    }))
    .filter(s => s.values.length);
  if (!categories.length || !series.length) {
    warnings.push('A chart was skipped: it needs "categories" and at least one series of values.');
    return null;
  }
  let highlight = highlightsOf(chart.highlight, categories);
  if (![undefined, null, '', false].includes(chart.highlight)) {
    const reason = !highlightsBars({ type, series })
      ? 'only bar, column, pie and doughnut charts with one series can highlight a category'
      : highlight.length
        ? null
        : 'it is not one of the categories';
    if (reason) {
      highlight = [];
      warnings.push(`The "highlight" of a chart was left out: ${reason}.`);
    }
  }
  return {
    type,
    title: typeof chart.title === 'string' ? clean(chart.title).slice(0, 200) : undefined,
    categories,
    series: type === 'pie' || type === 'doughnut' ? series.slice(0, 1) : series,
    highlight,
    tone: toneOfItem(chart),
    stacked: chart.stacked === true && ['bar', 'column', 'area'].includes(type),
    showValues: showsValues(chart),
    numberFormat:
      typeof chart.numberFormat === 'string' ? chart.numberFormat.slice(0, 40) : undefined
  };
}

/** The indexes of the categories to highlight, given by name. */
function highlightsOf(value, categories) {
  const names = (Array.isArray(value) ? value : [value])
    .filter(name => typeof name === 'string' || typeof name === 'number')
    .map(name => String(name).trim().toLowerCase());
  const wanted = new Set(names);
  return categories
    .map((category, i) => (wanted.has(category.trim().toLowerCase()) ? i : -1))
    .filter(i => i >= 0);
}

/**
 * The colours of a chart's bars, lines or parts. One series is one colour (else
 * PowerPoint colours every bar differently): the chart's `tone`, else the
 * template's highlight colour. With highlighted categories they take that
 * colour and the others a grey, so the eye goes to the ones that matter.
 */
function colorsOf(chart, { colors, styles }) {
  const pie = chart.type === 'pie' || chart.type === 'doughnut';
  const style = chart.tone && styles ? styleOf(styles, chart.tone) : null;
  const main = style ? style.rule || style.fill : firstChromatic(colors);
  const quiet = styles ? tint(styles.dark.fill, 0.35) : 'BFBFBF';
  if (chart.highlight.length) {
    return chart.categories.map((_, i) => (chart.highlight.includes(i) ? main : quiet));
  }
  if (pie) {
    if (!styles) return colors;
    // Parts of a whole: the first in the main colour, the others in the colours that remain.
    const rest = colors.filter(hex => hex !== main);
    return [main, ...rest];
  }
  if (chart.series.length === 1) return [main];
  // Several series: the main colour for the first, then the other colours, greys last.
  const others = colors.filter(hex => hex !== main);
  return [
    main,
    ...others.filter(isColourfulAccent),
    ...others.filter(hex => !isColourfulAccent(hex))
  ];
}

/** The first colour of the list with visible hue; the first one when all are greys. */
export function firstChromatic(colors) {
  const chroma = hex => {
    const [r, g, b] = [0, 2, 4].map(i => Number.parseInt(String(hex).slice(i, i + 2), 16) || 0);
    return Math.max(r, g, b) - Math.min(r, g, b);
  };
  return colors.find(hex => chroma(hex) > 40) || colors[0];
}

function chartOptions(chart, rect, { colors, font, styles }) {
  const inches = value => value / EMU_PER_INCH;
  const pie = chart.type === 'pie' || chart.type === 'doughnut';
  const options = {
    x: inches(rect.x),
    y: inches(rect.y),
    w: inches(rect.cx),
    h: inches(rect.cy),
    chartColors: colorsOf(chart, { colors, styles }),
    showLegend: pie || chart.series.length > 1,
    legendPos: 'b',
    legendFontFace: font,
    legendFontSize: 12,
    showTitle: false,
    showValue: chart.showValues,
    // Text of the chart in the text colour of the template, not in black.
    ...(styles
      ? {
          catAxisLabelColor: styles.muted,
          valAxisLabelColor: styles.muted,
          legendColor: styles.muted,
          dataLabelColor: styles.muted
        }
      : {}),
    dataLabelFontFace: font,
    dataLabelFontSize: 11,
    // Pie and doughnut labels are shares of the whole (0.41): a format such as 0"%" would
    // show them as 0 %, so they always take a percent format.
    dataLabelFormatCode: pie ? '0%' : chart.numberFormat || 'General'
  };
  if (pie) {
    options.showPercent = chart.showValues;
    options.showValue = false;
    options.dataLabelColor = 'FFFFFF';
    options.dataLabelFontBold = true;
    options.dataLabelFontSize = 14;
    if (chart.type === 'doughnut') options.holeSize = 55;
    return options;
  }
  const bars = chart.type === 'bar' || chart.type === 'column';
  const labelled = bars && chart.showValues;
  return {
    ...options,
    ...(labelled ? { dataLabelFontBold: true, dataLabelFontSize: 12 } : {}),
    catAxisLabelFontFace: font,
    catAxisLabelFontSize: 12,
    valAxisLabelFontFace: font,
    valAxisLabelFontSize: 11,
    // Bars with their values written on them need no value axis and no grid.
    ...(labelled
      ? { valAxisHidden: true, valGridLine: { style: 'none' } }
      : { valGridLine: { color: 'D9D9D9', size: 0.5 } }),
    ...(bars ? { barGapWidthPct: chart.series.length > 1 && !chart.stacked ? 60 : 45 } : {}),
    catGridLine: { style: 'none' },
    ...(chart.numberFormat ? { valAxisLabelFormatCode: chart.numberFormat } : {}),
    ...(chart.type === 'bar' ? { barDir: 'bar' } : {}),
    ...(chart.type === 'column' ? { barDir: 'col' } : {}),
    ...(chart.stacked ? { barGrouping: 'stacked' } : {}),
    ...(chart.stacked && chart.showValues && (chart.type === 'bar' || chart.type === 'column')
      ? { dataLabelPosition: 'ctr', dataLabelColor: 'FFFFFF' }
      : {}),
    ...(chart.type === 'line'
      ? { lineSize: 2.5, lineDataSymbol: 'circle', lineDataSymbolSize: 7 }
      : {})
  };
}

function typeFor(pptx, chart) {
  return {
    bar: pptx.ChartType.bar,
    column: pptx.ChartType.bar,
    line: pptx.ChartType.line,
    pie: pptx.ChartType.pie,
    doughnut: pptx.ChartType.doughnut,
    area: pptx.ChartType.area
  }[chart.type];
}

/**
 * Render charts with pptxgenjs and return their parts.
 *
 * @param {Array<{ chart: Object, rect: Object }>} requests - Sanitised
 *   charts with their place on the slide (EMU).
 * @param {Object} options
 * @param {{ cx: number, cy: number }} options.slideSize
 * @param {string[]} options.colors - Hex colours (theme accents).
 * @param {string} options.font - Label font.
 * @returns {Promise<Array<{ chartXml: string, workbook: Buffer|null, frameXml: string }>>}
 */
export async function renderCharts(requests, { slideSize, colors, font, styles }) {
  if (!requests.length) return [];
  const pptx = new PptxGenJS();
  pptx.defineLayout({
    name: 'IHUB',
    width: slideSize.cx / EMU_PER_INCH,
    height: slideSize.cy / EMU_PER_INCH
  });
  pptx.layout = 'IHUB';
  for (const { chart, rect } of requests) {
    const slide = pptx.addSlide();
    slide.addChart(
      typeFor(pptx, chart),
      chart.series.map(s => ({ name: s.name, labels: chart.categories, values: s.values })),
      chartOptions(chart, rect, { colors, font, styles })
    );
  }
  const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }));
  const out = [];
  for (let i = 1; i <= requests.length; i += 1) {
    const slidePath = `ppt/slides/slide${i}.xml`;
    const slideXml = await zip.file(slidePath).async('string');
    const chartRel = (await readRels(zip, slidePath)).find(r => r.type === REL_TYPES.chart);
    const chartPath = chartRel ? resolveTarget(slidePath, chartRel.target) : null;
    const frameStart = slideXml.indexOf('<p:graphicFrame>');
    const frameEnd = slideXml.indexOf('</p:graphicFrame>', frameStart);
    const chartFile = chartPath ? zip.file(chartPath) : null;
    if (frameStart < 0 || frameEnd < 0 || !chartFile) {
      throw new Error('A chart could not be created.');
    }
    const workbookRel = (await readRels(zip, chartPath)).find(r => r.type === REL_TYPES.package);
    const workbookFile = workbookRel
      ? zip.file(resolveTarget(chartPath, workbookRel.target))
      : null;
    out.push({
      chartXml: await chartFile.async('string'),
      workbook: workbookFile ? await workbookFile.async('nodebuffer') : null,
      frameXml: slideXml.slice(frameStart, frameEnd + '</p:graphicFrame>'.length)
    });
  }
  return out;
}
