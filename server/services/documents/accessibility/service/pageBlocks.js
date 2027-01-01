// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The blocks of a page for a person who corrects how it is read, and what
 * their correction makes of the plan. It takes the same way as the correction
 * of a model (`engine/applyReview.js`), so the same checks keep every text.
 *
 * @module services/documents/accessibility/service/pageBlocks
 */
import { MAX_ALT_LENGTH } from '../../../../../shared/pdfAccessibility/repair.js';
import { applyReview, isMixed } from '../engine/applyReview.js';
import { blocksOf, unitsOf } from '../engine/reviewBlocks.js';
import { picturesOf } from './pictures.js';

/** Letters of a cell that are shown: enough to know it again. */
const MOST_IN_CELL = 200;
/** Texts and pictures of one page that are not read. A drawing can have thousands. */
const MOST_HIDDEN = 60;

const cut = (text = '', most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/**
 * What is kept of each page beside the plan, so that a correction needs neither
 * the PDF nor a process of its own.
 *
 * @param {Object} plan - As it is kept.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {Object[]} `{ index, hasTextBefore, blocks, hidden }` per page.
 */
export function pageBlocksOf(plan, pages) {
  const mixed = new Set(
    unitsOf(plan.children).flatMap(({ node }) =>
      node.role !== 'Table' && isMixed(node) ? [node.id] : []
    )
  );
  return blocksOf(plan, pages).map(({ index, before, blocks, hidden }) => ({
    index,
    hasTextBefore: before.length > 0,
    blocks: blocks.map(
      ({ number, id, role, depth, box, text, isRunning, rows, headRows, headColumns }) => ({
        number,
        id,
        role,
        ...(depth ? { depth } : {}),
        box,
        isRunning,
        ...(mixed.has(id) ? { isMixed: true } : {}),
        ...(rows
          ? {
              headRows,
              headColumns,
              rows: rows.map(cells =>
                cells.map(cell => ({
                  role: cell.isHead ? 'TH' : 'TD',
                  text: cut(cell.text, MOST_IN_CELL),
                  ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {})
                }))
              )
            }
          : { text: cut(text, MAX_ALT_LENGTH) })
      })
    ),
    hidden: hidden.slice(0, MOST_HIDDEN).map(({ number, role, box, text, content }) => ({
      number,
      role,
      box,
      text: cut(text, MAX_ALT_LENGTH),
      content
    }))
  }));
}

const wordsOf = ({ descriptions = [] }) => new Map(descriptions);

function everyFigure(nodes, visit) {
  for (const node of nodes) {
    if (node.role === 'Figure') visit(node);
    if (node.children) everyFigure(node.children, visit);
  }
}

/**
 * A page as its corrector sees it. The `id` of a block is its number on the
 * page, as in a correction.
 *
 * @param {Object} kept - Of the page, from `pageBlocksOf`.
 * @param {Object} content - What is kept of the file.
 * @returns {{ page: number, hasTextBefore: boolean, blocks: Object[], notRead: Object[] }}
 */
export function pageViewOf({ index, hasTextBefore, blocks, hidden }, content) {
  const words = wordsOf(content);
  const own = new Map();
  everyFigure(content.plan.children, ({ id, alt }) => own.set(id, alt));
  const notRead = [];
  const read = [];
  for (const { number, id, isRunning: _, ...block } of blocks) {
    const { alt = own.get(id), decorative } = words.get(id) || {};
    const isPicture = block.role === 'Figure';
    (isPicture && decorative ? notRead : read).push({
      id: number,
      ...block,
      ...(isPicture && alt ? { alt } : {})
    });
  }
  for (const { number, content: _, ...entry } of hidden) notRead.push({ id: number, ...entry });
  return { page: index + 1, hasTextBefore, blocks: read, notRead };
}

/**
 * What a person said about a page, in the words of `applyReview`. A picture
 * that is not read stays in the plan as decoration, so that it can be taken back.
 */
function answerOf({ blocks }, { order, roles = [], join = [], tables = [] }, words) {
  const byNumber = new Map(blocks.map(block => [block.number, block]));
  const isPicture = id => byNumber.get(id)?.role === 'Figure';
  const steps = [];
  for (const step of roles) {
    const known = isPicture(step.id) && words.get(byNumber.get(step.id).id);
    if (isPicture(step.id) && step.role === 'Artifact') {
      words.set(byNumber.get(step.id).id, {
        ...known,
        decorative: true,
        confidence: 1,
        by: 'person'
      });
    } else if (known?.decorative && step.role === 'Figure') {
      const { decorative: _, ...rest } = known;
      words.set(byNumber.get(step.id).id, { ...rest, alt: rest.alt || '' });
    } else steps.push(step);
  }
  // Whoever corrects the page does not place its decoration: it stays behind what was before it.
  const placed = [...order];
  for (const { number, id } of blocks) {
    if (!isPicture(number) || !words.get(id)?.decorative || placed.includes(number)) continue;
    const before = blocks.findLast(block => block.number < number && placed.includes(block.number));
    placed.splice(before ? placed.indexOf(before.number) + 1 : 0, 0, number);
  }
  return {
    order: placed,
    roles: steps,
    join,
    tables: tables.map(table => ({ titleRows: 0, headRows: 0, headColumns: 0, ...table }))
  };
}

/** The report with a picture on this page that needs words. */
function withOpenPicture(report, page) {
  const others = report.needsPerson.filter(entry => entry.page !== page);
  const { reasons = [] } = report.needsPerson.find(entry => entry.page === page) || {};
  const own = { page, reasons: [...new Set([...reasons, 'picture-text'])] };
  return { ...report, needsPerson: [...others, own].sort((a, b) => a.page - b.page) };
}

/**
 * Apply the correction of a person: all of it, or nothing.
 *
 * @param {Object} content - What is kept of the file. Its plan is changed.
 * @param {Object} kept - Of the page, from `pageBlocksOf` for this very plan.
 * @param {Object} correction - `{ order, roles?, join?, tables? }`
 * @returns {{ refused: string[], content?: Object }} `refused`: codes of `applyReview`. With one of
 *   them there is no content, and the old one must not be used any more.
 */
export function correctPage(content, kept, correction) {
  const words = wordsOf(content);
  const { refused, isChanged } = applyReview(
    content.plan,
    [],
    kept,
    answerOf(kept, correction, words),
    { isPerson: true }
  );
  if (refused.length) return { refused };
  const page = kept.index + 1;
  const texts = new Map(kept.blocks.map(block => [block.number, block]));
  for (const { id, role } of correction.roles || []) {
    if (role !== 'Figure') continue;
    const block = texts.get(id);
    // The words of a text that is a picture now are said until somebody finds better ones.
    if (block?.text && block.role !== 'Figure')
      words.set(block.id, { alt: block.text, confidence: 1, by: 'person' });
  }
  const hasOpenPicture = picturesOf({ plan: content.plan, descriptions: [...words] }).some(
    picture => picture.page === page && picture.isOpen
  );
  const checked = new Set(content.checkedPages);
  // Somebody has looked at the page. A picture without words still needs them.
  if (hasOpenPicture) checked.delete(page);
  else checked.add(page);
  return {
    refused,
    content: {
      ...content,
      descriptions: [...words],
      checkedPages: [...checked],
      ...(hasOpenPicture ? { report: withOpenPicture(content.report, page) } : {}),
      ...(isChanged ? { structureVersion: (content.structureVersion || 0) + 1 } : {})
    }
  };
}
