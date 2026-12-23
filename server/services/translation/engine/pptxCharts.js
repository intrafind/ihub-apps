// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of a chart: titles and text boxes, and the names of series and
 * categories, which stand in the chart and in its Excel file.
 *
 * @module services/translation/engine/pptxCharts
 */
import {
  REL_TYPES,
  descendants,
  firstChild,
  readRels,
  readXmlPart,
  resolveTarget,
  writeXmlPart
} from '../../documents/ooxml/opcPackage.js';
import { RESERVED_TEXT } from '../../../../shared/documentTranslation/markers.js';
import { openChartWorkbook } from './chartWorkbook.js';
import { paragraphTextsOf } from './paragraphs.js';

const LETTERS = /\p{L}/u;
/** Where a chart keeps texts it took from cells. */
const FROM_CELLS = ['strRef', 'multiLvlStrRef', 'datalabelsRange'];

/** The texts of the data, each once, with every place it stands in. */
export function dataTextsOf(doc) {
  const texts = new Map();
  const add = (node, formula) => {
    const text = node.textContent;
    if (!LETTERS.test(text)) return;
    if (!texts.has(text)) texts.set(text, { nodes: [], formulas: new Set() });
    texts.get(text).nodes.push(node);
    if (formula) texts.get(text).formulas.add(formula);
  };
  for (const name of FROM_CELLS) {
    for (const element of descendants(doc, name)) {
      const formula = firstChild(element, 'f')?.textContent || '?';
      for (const node of descendants(element, 'v')) add(node, formula);
    }
  }
  for (const literal of descendants(doc, 'strLit')) {
    for (const node of descendants(literal, 'v')) add(node);
  }
  // A name that was typed for a series, not taken from a cell.
  for (const title of descendants(doc, 'tx')) {
    const node = firstChild(title, 'v');
    if (node) add(node);
  }
  return texts;
}

/** The data texts as something to translate, or null when one of them cannot be changed in every copy. */
function changeable(texts, workbook, markWorkbook) {
  const out = [];
  for (const [source, { nodes, formulas }] of texts) {
    if (source.match(RESERVED_TEXT) || /[\r\n]/.test(source)) return null;
    const found = workbook ? [...formulas].map(formula => workbook.find(source, formula)) : [];
    if (found.some(cells => !cells.length)) return null;
    const cells = [...new Set(found.flat())];
    out.push({
      source: source.trim(),
      write(translation) {
        if (cells.length && !workbook.replace(cells, translation)) return false;
        if (cells.length) markWorkbook();
        for (const node of nodes) node.textContent = translation;
        return true;
      }
    });
  }
  return out;
}

/** The Excel files of a presentation. Charts can share one, so each is opened once. */
const openWorkbooks = new WeakMap();

function sharedWorkbook(zip, part) {
  if (!openWorkbooks.has(zip)) openWorkbooks.set(zip, new Map());
  const workbooks = openWorkbooks.get(zip);
  if (!workbooks.has(part)) {
    workbooks.set(part, zip.file(part).async('nodebuffer').then(openChartWorkbook));
  }
  return workbooks.get(part);
}

/**
 * @param {import('jszip')} zip
 * @param {string} part - The chart.
 * @returns {Promise<{ texts: Object[], leftOut: boolean, save: () => Promise<void> }>}
 *   `leftOut`: the names of series and categories stay as they are.
 */
export async function openChart(zip, part) {
  const doc = await readXmlPart(zip, part);
  if (!doc) return { texts: [], leftOut: false, save: async () => {} };
  const rels = await readRels(zip, part);
  const drawingRel = rels.find(rel => rel.type.endsWith('/chartUserShapes') && !rel.external);
  const drawingPart = drawingRel && resolveTarget(part, drawingRel.target);
  const drawing = drawingPart && (await readXmlPart(zip, drawingPart));

  const texts = [doc, drawing].filter(Boolean).flatMap(root => paragraphTextsOf(root));
  const dataTexts = dataTextsOf(doc);
  const link = firstChild(doc.documentElement, 'externalData');
  const rel = link && rels.find(({ id }) => id === link.getAttribute('r:id'));
  const workbookPart =
    rel?.type === REL_TYPES.package && !rel.external ? resolveTarget(part, rel.target) : null;
  const hasFile = workbookPart && zip.file(workbookPart);
  const workbook = hasFile && dataTexts.size ? await sharedWorkbook(zip, workbookPart) : null;
  let workbookChanged = false;

  // Without a link there is no data to edit: the chart holds the only copy.
  // A pivot chart takes its texts from the pivot table again.
  const data =
    (workbook || !link) && !firstChild(doc.documentElement, 'pivotSource')
      ? changeable(dataTexts, workbook, () => {
          workbookChanged = true;
        })
      : null;
  if (data) texts.push(...data);

  return {
    texts,
    leftOut: dataTexts.size > 0 && !data,
    async save() {
      writeXmlPart(zip, part, doc);
      if (drawing) writeXmlPart(zip, drawingPart, drawing);
      if (workbookChanged) zip.file(workbookPart, await workbook.save());
    }
  };
}
