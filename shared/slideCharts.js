// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** At most this many bars show their values when the chart does not say. */
const LABELLED_BARS = 12;

/**
 * Whether a chart of a slide shows its values at the bars, points or slices:
 * what the chart says, else yes for a column or bar chart with few bars, whose
 * axis would only repeat them. The PowerPoint builder and iHub Slides both ask this.
 *
 * @param {{ type?: string, showValues?: boolean, categories?: Array, series?: Array }} chart
 * @returns {boolean}
 */
export function showsValues(chart) {
  if (typeof chart?.showValues === 'boolean') return chart.showValues;
  const bars = !chart?.type || chart.type === 'column' || chart.type === 'bar';
  const count = (chart?.categories?.length || 0) * (chart?.series?.length || 1);
  return bars && !chart?.stacked && count > 0 && count <= LABELLED_BARS;
}

/**
 * Whether a chart can highlight a category: one series, drawn as one bar or part per category. A
 * line or an area has one colour.
 *
 * @param {{ type: string, series: Array }} chart
 * @returns {boolean}
 */
export const highlightsBars = ({ type, series }) =>
  series.length === 1 && type !== 'line' && type !== 'area';
