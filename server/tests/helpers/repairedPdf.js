// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Pages drawn for the tests and the golden cases of the PDF repair. */
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { repairPdf } from '../../services/documents/accessibility/repairPdf.js';

/** One grey dot, to be drawn as large as a picture. */
const DOT =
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
/** Draws one page, and returns what the repair says: `text` of the plan and `reasons` for a person. */
export async function repaired(draw) {
  const result = await repairPdf(await fileOf(addPage => draw(addPage())), {
    fileName: 'test.pdf'
  });
  return { ...result, text: textIn(result.plan), reasons: reasonsOf(result) };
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
