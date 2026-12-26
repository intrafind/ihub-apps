// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The texts of a SmartArt diagram. They stand in the file twice: as data, and
 * as a drawing PowerPoint shows until somebody edits the diagram. Both are
 * changed, or none.
 *
 * @module services/translation/engine/pptxDiagrams
 */
import {
  childElements,
  descendants,
  firstChild,
  readXmlPart,
  resolveTarget,
  writeXmlPart
} from '../../documents/ooxml/opcPackage.js';
import { readParagraph, writeParagraph } from './paragraphs.js';

export const DIAGRAM_DATA =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData';

const readAll = paragraphs =>
  paragraphs
    .map(paragraph => ({ paragraph, read: readParagraph(paragraph) }))
    .filter(({ read }) => read);

/**
 * @param {import('jszip')} zip
 * @param {string} slidePart
 * @param {Object[]} rels - Of the slide.
 * @param {Object} dataRel - The one of these that names the data of the diagram.
 * @returns {Promise<{ texts: Object[], shapes: Array<{ shape: Element, text: Object }>,
 *   leftOut: boolean, save: () => void }>}
 *   `shapes`: the drawn boxes, each with its first text.
 */
export async function openDiagram(zip, slidePart, rels, dataRel) {
  const nothing = { texts: [], shapes: [], leftOut: false, save: () => {} };
  const dataPart = resolveTarget(slidePart, dataRel.target);
  const data = await readXmlPart(zip, dataPart);
  if (!data) return nothing;
  const points = descendants(data, 'pt').map(point => firstChild(point, 't'));
  const inData = readAll(points.flatMap(text => childElements(text, 'p')));
  if (!inData.length) return nothing;

  const drawingId = descendants(data, 'dataModelExt')[0]?.getAttribute('relId');
  const drawingRel = drawingId && rels.find(rel => rel.id === drawingId && !rel.external);
  const drawingPart = drawingRel && resolveTarget(slidePart, drawingRel.target);
  const drawing = drawingPart && (await readXmlPart(zip, drawingPart));
  // Named but not found: the drawing may be somewhere else, with the old text.
  if (drawingId && !drawing) return { ...nothing, leftOut: true };

  const shapes = descendants(drawing, 'sp').filter(shape => firstChild(shape, 'txBody'));
  const inDrawing = shapes.flatMap(shape =>
    readAll(childElements(firstChild(shape, 'txBody'), 'p')).map(item => ({ ...item, shape }))
  );
  const bySource = new Map();
  for (const item of inData) {
    const { source } = item.read;
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source).push(item);
  }
  for (const item of inDrawing) {
    if (!bySource.has(item.read.source)) return { ...nothing, leftOut: true };
    bySource.get(item.read.source).push(item);
  }
  const texts = new Map(
    [...bySource].map(([source, places]) => [
      source,
      {
        source,
        write(translation, options) {
          for (const { paragraph, read } of places) {
            writeParagraph(paragraph, read, translation, options);
          }
          return true;
        }
      }
    ])
  );
  return {
    texts: [...texts.values()],
    shapes: inDrawing.flatMap(({ shape, read }, index) =>
      inDrawing[index - 1]?.shape === shape ? [] : [{ shape, text: texts.get(read.source) }]
    ),
    leftOut: false,
    save() {
      writeXmlPart(zip, dataPart, data);
      if (drawing) writeXmlPart(zip, drawingPart, drawing);
    }
  };
}
