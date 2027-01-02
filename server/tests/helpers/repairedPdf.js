// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Pages drawn for the tests of the PDF repair, and what is heard of them afterwards. */
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { repairPdf } from '../../services/documents/accessibility/repairPdf.js';

/** One grey dot, to be drawn as large as a picture. */
export const DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqAcAAIUAgUW0RjgAAAAASUVORK5CYII=';

/**
 * A file. `draw` gets a function that adds a page and returns the tools to draw on it: each place is
 * counted from the lower left corner, and a look is `{ size, isBold, color }`.
 *
 * @param {(addPage: (size?: number[]) => Object) => void|Promise<void>} draw
 * @param {{ picture?: string|Uint8Array }} [options] - The PNG that `picture` draws.
 */
export async function fileOf(draw, { picture = DOT } = {}) {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const image = await doc.embedPng(picture);
  let fields = 0;
  await draw((pageSize = [595, 842]) => {
    const page = doc.addPage(pageSize);
    const widthOf = (text, { size = 10, isBold = false } = {}) =>
      (isBold ? bold : plain).widthOfTextAtSize(String(text), size);
    const left = (text, x, y, { size = 10, isBold = false, color } = {}) =>
      page.drawText(String(text), { x, y, size, color, font: isBold ? bold : plain });
    const place = (kind, x, y, width, height) =>
      doc
        .getForm()
        [kind](`Field${(fields += 1)}`)
        .addToPage(page, { x, y, width, height, borderWidth: 0 });
    return {
      doc,
      plain,
      page,
      widthOf,
      left,
      right: (text, x, y, look) => left(text, x - widthOf(text, look), y, look),
      middle: (text, x, y, look) => left(text, x - widthOf(text, look) / 2, y, look),
      lines: (texts, x, y, step = 12) => texts.forEach((text, at) => left(text, x, y - at * step)),
      line: (x0, y0, x1, y1, { thickness = 0.7, color = rgb(0, 0, 0) } = {}) =>
        page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color }),
      box: (x, y, width, height, borderWidth = 0.7) =>
        page.drawRectangle({ x, y, width, height, borderWidth, borderColor: rgb(0, 0, 0) }),
      area: (x, y, width, height, color = rgb(0.8, 0.8, 0.8)) =>
        page.drawRectangle({ x, y, width, height, color }),
      curve: (path, x, y, color = rgb(0.1, 0.3, 0.6)) => page.drawSvgPath(path, { x, y, color }),
      picture: (x, y, width, height) => page.drawImage(image, { x, y, width, height }),
      /** A field to write in, and one to tick. */
      field: (x, y, width = 220, height = 16) => place('createTextField', x, y, width, height),
      tick: (x, y) => place('createCheckBox', x, y, 10, 10)
    };
  });
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

const flat = text => text.replace(/\s+/g, ' ').trim();

/** A node and all nodes in it. */
export const allIn = node => [node, ...(node.children || []).flatMap(allIn)];
/** The words of a node, with the description of a picture in its place. */
export const textIn = node =>
  node.alt || flat(node.text ?? (node.children || []).map(textIn).join(' '));

export const figuresOf = ({ plan }) =>
  plan.children.flatMap(allIn).filter(({ role }) => role === 'Figure');
export const reasonsOf = ({ report }) => report.needsPerson.flatMap(({ reasons }) => reasons);
/** Each table as its rows, each row as its cells; `cellOf` says what is shown of a cell. */
export const tablesOf = ({ plan }, cellOf) =>
  plan.children
    .flatMap(allIn)
    .filter(({ role }) => role === 'Table')
    .map(table =>
      allIn(table)
        .filter(({ role }) => role === 'TR')
        .map(({ children }) => children.map(cellOf))
    );

/** A cell as `Words`, the head of a column as `*Words`, and `<2>` before it where it spans two. */
export const starred = (cell, wordsOf = textIn) =>
  `${cell.role === 'TH' ? '*' : ''}${wordsOf(cell)}`;

/**
 * Draws one page for each of `draws`, repairs the file and returns what the repair says, with the
 * usual questions answered: `nodes`, `words` as they are heard, `text` of the plan, `tables`,
 * `reasons` for a person to look.
 */
export async function repaired(
  draws,
  { cellOf = cell => starred(cell), picture, ...options } = {}
) {
  const file = await fileOf(
    async addPage => {
      for (const [no, draw] of [draws].flat().entries()) await draw({ ...addPage(), no });
    },
    { picture }
  );
  return heardOf(file, { cellOf, ...options });
}

/** The same for a file that is there already. */
export async function heardOf(file, { cellOf = cell => starred(cell), ...options } = {}) {
  const result = await repairPdf(file, { fileName: 'test.pdf', ...options });
  return {
    ...result,
    nodes: result.plan.children.flatMap(allIn),
    words: flat(result.reading.map(({ text }) => text).join(' ')),
    text: flat(result.plan.children.map(textIn).join(' ')),
    tables: tablesOf(result, cellOf),
    reasons: reasonsOf(result)
  };
}

/** A page with two lines of prose and what `draw` adds to it; `write` sets small letters. */
export const pictureBelowProse = draw =>
  fileOf(addPage => {
    const tools = addPage();
    const write = (text, x, y, size = 9) => tools.left(text, x, y, { size });
    write('The office is open on every working day from eight in the morning', 60, 780, 11);
    write('and nobody has to wait for longer than a few minutes at the counter.', 60, 766, 11);
    return draw({ ...tools, write });
  });

/** Fails unless the parts come one after the other. */
export function assertOrder(text, parts) {
  const places = parts.map(part => text.indexOf(part));
  assert.ok(
    places.every((place, at) => place >= 0 && (!at || place > places[at - 1])),
    `${parts.map((part, at) => `${part}: ${places[at]}`).join(', ')}\n${text}`
  );
}
