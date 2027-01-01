// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fields to write in that stand in a line of their own, above or below a text, and were read in the
 * middle of it: the last line for an address in the next question. They go before or after the text.
 *
 * @module services/documents/accessibility/engine/fieldsApart
 */

/** Points a field may reach into a line of the text. */
const ROOM = 1;

const bare = text => text.replace(/[^\p{L}\p{N}]/gu, '');

/**
 * @param {Object} plan - Is changed.
 * @param {Object[]} pages - From `readDocument`.
 */
export function moveFieldsApart(plan, pages) {
  if (
    !pages.some(({ annotations = [] }) => annotations.some(({ fieldType }) => fieldType === 'Tx'))
  )
    return;
  let last = 0;
  const count = node => {
    last = Math.max(last, node.id || 0);
    node.children?.forEach(count);
  };
  plan.children.forEach(count);
  const index = new Map();
  const lettersOn = page => {
    if (!index.has(page)) {
      const own = new Map();
      for (const letter of pages[page]?.characters || []) {
        const { key } = letter.text;
        if (!own.has(key)) own.set(key, []);
        own.get(key).push(letter);
      }
      index.set(page, own);
    }
    return index.get(page);
  };
  const boxesIn = node => [
    ...(node.content || []).flatMap(({ page, keys = [], from = 0, to = Infinity }) =>
      keys.flatMap(key =>
        (lettersOn(page).get(key) || [])
          .slice(from, to)
          .filter(({ code, box }) => code > 32 && box)
          .map(({ box }) => box)
      )
    ),
    ...(node.children || []).flatMap(boxesIn)
  ];
  const wordsIn = node =>
    [
      ...(node.content || []).flatMap(({ page, keys = [], from = 0, to = Infinity }) =>
        keys.flatMap(key =>
          (lettersOn(page).get(key) || [])
            .slice(from, to)
            .map(({ code }) => String.fromCodePoint(code || 32))
        )
      ),
      ...(node.children || []).map(wordsIn)
    ].join('');
  const pagesIn = node => [
    ...(node.content || []).map(({ page }) => page),
    ...(node.children || []).flatMap(pagesIn)
  ];
  const fieldOf = ({ role, content = [] }) => {
    if (role !== 'Form' || content.length !== 1 || content[0].annotation === undefined) return null;
    const [{ page, annotation }] = content;
    const field = pages[page]?.annotations.find(({ index: at }) => at === annotation);
    return field?.fieldType === 'Tx' ? field : null;
  };
  const part = node => {
    if (node.role !== 'P' || !node.children?.some(fieldOf)) return [node];
    if (new Set(pagesIn(node)).size > 1) return [node];
    const boxes = boxesIn(node);
    if (!boxes.length) return [node];
    const top = Math.max(...boxes.map(box => box[3]));
    const bottom = Math.min(...boxes.map(box => box[1]));
    const words = bare(wordsIn(node));
    const sides = { above: [], below: [] };
    const rest = node.children.filter(child => {
      // The text that names a field stays beside it, also below the line to write on.
      const isNamedHere = child.label && words.includes(bare(child.label));
      const box = !isNamedHere && fieldOf(child)?.box;
      const side = box && (box[1] > top - ROOM ? 'above' : box[3] < bottom + ROOM && 'below');
      if (side) sides[side].push(child);
      return !side;
    });
    // Without a field of its own, the text is the name of these.
    if (!rest.some(({ role }) => role === 'Form')) return [node];
    const own = fields =>
      fields.map(field => ({
        id: (last += 1),
        role: 'P',
        box: fieldOf(field).box,
        children: [field]
      }));
    return [...own(sides.above), { ...node, children: rest }, ...own(sides.below)];
  };
  const visit = nodes =>
    nodes.flatMap(node => {
      if (node.role === 'Sect' && node.children) node.children = visit(node.children);
      return part(node);
    });
  plan.children = visit(plan.children);
}
