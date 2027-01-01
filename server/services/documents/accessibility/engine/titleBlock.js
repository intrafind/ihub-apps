// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The title block of a drawn plan: the fields at its edge that say what the sheet is, its scale, and
 * who drew and checked it. Its short words look like names on the plan, and they are none.
 *
 * @module services/documents/accessibility/engine/titleBlock
 */
import { gapsOf, heightOf, join, widthOf } from './boxes.js';

/** The names of its fields, each as one word that is counted once. */
const FIELDS =
  /(?<!\p{L})(?:(Maßstab|Scale)|(Datum|Date)|(bearbeitet|Drawn by)|(gezeichnet)|(geprüft|Checked)|(genehmigt|Approved)|(Blatt(?:\s?-?Nr|größe|nummer)|Sheet)|(Projekt(?:\s?-?Nr|nummer)|Project)|(Plan(?:\s?-?Nr|nummer|inhalt|verfasser))|(Bauherr|Auftraggeber|Client)|(Anlage\s?-?Nr)|(Art der Änderung|Revision))(?!\p{L})/giu;
const FEWEST_FIELDS = 4;
/** Letters. The name of a field is no sentence that speaks of a plan. */
const LONGEST = 60;
/** Heights of a letter between two parts of it. */
const APART = 20;
/** The same, of what stands at its edge. */
const EDGE = 3;

const fieldsIn = text =>
  [...text.matchAll(FIELDS)].map(([, ...kinds]) => kinds.findIndex(kind => kind !== undefined));

/**
 * @param {Object[]} nodes - Of one page.
 * @param {(node: Object) => { text: string, box: number[], size: number }|null} look
 * @returns {number[][]} The boxes of its title blocks, mostly one or none.
 */
export function titleBlocksOf(nodes, look) {
  const blocks = [];
  for (const node of nodes) {
    if (node.role === 'Figure') continue;
    const seen = look(node);
    if (!seen || (!node.children?.length && seen.text.length > LONGEST)) continue;
    const fields = fieldsIn(seen.text);
    if (fields.length) blocks.push({ box: seen.box, size: seen.size, fields: new Set(fields) });
  }
  for (let at = 0; at < blocks.length; at += 1) {
    const next = blocks.findIndex(
      (other, index) =>
        index > at && Math.max(...gapsOf(blocks[at].box, other.box)) < APART * other.size
    );
    if (next < 0) continue;
    const [{ box, fields, size }] = blocks.splice(next, 1);
    blocks[at].size = Math.min(blocks[at].size, size);
    blocks[at].box = join(blocks[at].box, box);
    for (const field of fields) blocks[at].fields.add(field);
    // The larger block can reach one that was too far before.
    at = -1;
  }
  return blocks
    .filter(({ fields, box }) => fields.size >= FEWEST_FIELDS && widthOf(box) * heightOf(box) > 0)
    .map(({ box: [l, b, r, t], size }) => {
      const room = EDGE * size;
      return [l - room, b - room, r + room, t + room];
    });
}

const isIn = ([l, b, r, t], [left, low, right, high]) =>
  (l + r) / 2 > left && (l + r) / 2 < right && (b + t) / 2 > low && (b + t) / 2 < high;

/**
 * Takes the words of the title blocks out of a figure that reaches over the whole sheet.
 *
 * @param {Object} figure - Loses the letters in its `content`.
 * @param {number[][]} blocks - From `titleBlocksOf`.
 * @param {Object} page - The `Page` of `gatherCharts`.
 * @returns {Array<{ content: Object[], box: number[] }>} The words, each where it stands.
 */
export function freeTitleBlocks(figure, blocks, page) {
  const freed = [];
  for (const part of figure.content) {
    if (part.from !== undefined || part.annotation !== undefined) continue;
    const isFree = key => {
      const letters = (page.letters.get(key) || []).filter(({ code }) => code > 32);
      if (!letters.length) return false;
      const box = letters.map(own => own.box).reduce(join);
      if (!blocks.some(block => isIn(box, block))) return false;
      freed.push({ content: [{ page: page.index, keys: [key] }], box });
      return true;
    };
    part.keys = part.keys?.filter(key => !isFree(key));
  }
  figure.content = figure.content.filter(({ keys }) => keys?.length !== 0);
  return freed;
}
