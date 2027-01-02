// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Brings a plan into the form PDF/UA asks for: what may stand in what, headings
 * without gaps, tables whose rows have the same width. Only the frame changes;
 * no content is lost and the order stays.
 *
 * @module services/documents/accessibility/engine/normalizePlan
 */

const PLAIN = new Set(['Document', 'Part', 'Art', 'Div', 'NonStruct', 'Private', 'Index']);
const INLINE = new Set(['Span', 'Link', 'Quote', 'Reference', 'Code', 'BibEntry', 'Annot', 'Form']);
const BLOCKS = new Set(
  'P H1 H2 H3 H4 H5 H6 L Table TOC Figure Formula Caption Note BlockQuote Sect Form Annot'.split(
    ' '
  )
);
const HEADING = /^H[1-6]$/;
const ROW_GROUPS = new Set(['THead', 'TBody', 'TFoot']);

const isEmpty = node => !node.content?.length && !node.children?.length;
const wordsOf = ({ text, children = [] }) => text || children.map(wordsOf).join(' ');
/** A node whose only sense is to hold others. */
const hasNoSense = node =>
  (!node.role || PLAIN.has(node.role)) && !node.alt && !node.actualText && !node.lang;

/** Rows of a table with nothing but one name in them, for the rows below. */
function groupLinesOf(lines, width) {
  const names = new Set();
  if (width < 3) return names;
  const isName = ({ cells }) => {
    const filled = cells.filter(cell => !isEmpty(cell));
    if (filled.length !== 1 || filled[0].role !== 'TH' || filled[0].rowSpan > 1) return false;
    const isWide = filled[0].colSpan === width;
    return isWide || (filled[0] === cells[0] && cells.every(({ role }) => role === 'TH'));
  };
  let isBelowHead = false;
  const inHead = lines.map(line => {
    isBelowHead ||= line.group
      ? line.group !== 'THead'
      : line.cells.some(cell => cell.role === 'TD');
    return !isBelowHead;
  });
  let hasRows = false;
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at];
    if (line.cells.some(cell => cell.role === 'TD' && !isEmpty(cell))) hasRows = true;
    // One line in the head can be the title or the unit of the whole table.
    else if (hasRows && isName(line) && (!inHead[at] || names.size)) names.add(line);
  }
  return names;
}

class Normalizer {
  constructor(plan) {
    this.id = 0;
    const visit = node => {
      this.id = Math.max(this.id, node.id || 0);
      node.children?.forEach(visit);
    };
    plan.children.forEach(visit);
    // What is taken from the tags of the author can have the number of a block of ours.
    const seen = new Set();
    const number = node => {
      if (seen.has(node.id)) node.id = this.id += 1;
      seen.add(node.id);
      node.children?.forEach(number);
    };
    plan.children.forEach(number);
    /** Tables that had to be changed, for a person to look at. */
    this.oddTables = [];
    this.isOfAuthor = Boolean(plan.isOldStructure);
    this.level = 0;
  }

  make(role, children) {
    return { id: (this.id += 1), role, children };
  }

  /** The parts of a node as nodes, its own content first. */
  partsOf(node) {
    return [
      ...(node.content?.length ? [{ id: (this.id += 1), role: null, content: node.content }] : []),
      ...(node.children || [])
    ];
  }

  /** Nodes that can stand beside each other in a document, a cell or a list entry. */
  blocks(nodes) {
    const out = [];
    let line = null;
    for (const node of nodes) {
      const isLoose = !node.role || (INLINE.has(node.role) && node.role !== 'Form');
      if (isLoose && !node.children?.some(child => BLOCKS.has(child.role))) {
        if (isEmpty(node)) continue;
        if (!line) out.push((line = this.make('P', [])));
        line.children.push(node);
        continue;
      }
      line = null;
      out.push(...this.block(node));
    }
    return out;
  }

  block(node) {
    if (hasNoSense(node)) return this.blocks(this.partsOf(node));
    // A part of the document that says something, such as its language.
    if (!node.role || PLAIN.has(node.role)) node.role = 'Sect';
    const { role } = node;
    if (role === 'Table') return this.table(node);
    if (role === 'L') return this.list(node);
    if (role === 'TOC') return this.contents(node);
    if (role === 'LI') return this.list(this.make('L', [node]));
    if (role === 'TOCI') return this.contents(this.make('TOC', [node]));
    if (role === 'TR' || ROW_GROUPS.has(role)) return this.table(this.make('Table', [node]));
    if (['Lbl', 'LBody', 'TD', 'TH'].includes(role)) return this.blocks(this.partsOf(node));
    if (role === 'H' || HEADING.test(role)) {
      if (isEmpty(node)) return [];
      const wanted = role === 'H' ? this.level || 1 : Number(role[1]);
      this.level = Math.min(wanted, this.level + 1);
      node.role = `H${this.level}`;
      return [this.inline(node)];
    }
    if (role === 'Sect' || role === 'BlockQuote' || role === 'Note') {
      const children = this.blocks(this.partsOf(node));
      return children.length ? [{ ...node, content: undefined, children }] : [];
    }
    if (role === 'Form') return this.field(node);
    if (role === 'Figure' || role === 'Formula') return [node];
    return isEmpty(node) ? [] : [this.inline(node)];
  }

  /** A field holds its place in the file and nothing else; words beside it go before it. */
  field(node) {
    const isField = part => part.content?.some(({ annotation }) => annotation !== undefined);
    const parts = this.partsOf(node).flatMap(part =>
      (part.content?.length || 0) > 1
        ? part.content.map(item => ({ ...part, id: (this.id += 1), content: [item] }))
        : [part]
    );
    const words = parts.filter(part => !isField(part));
    const fields = parts.filter(isField);
    return [
      ...this.blocks(words),
      ...fields.map(({ content }) => ({
        ...node,
        id: (this.id += 1),
        content,
        children: undefined
      }))
    ];
  }

  /** A paragraph: blocks in it, as some programs write them, go beside its words. */
  inline(node) {
    if (!node.children?.length) return node;
    node.children = node.children.flatMap(child => {
      if (!child.role || !hasNoSense(child)) {
        if (['Table', 'L', 'TOC', 'Sect'].includes(child.role)) return this.block(child);
        if (['P', 'LI', 'Lbl', 'LBody', 'TR', 'TD', 'TH', 'TOCI'].includes(child.role)) {
          return this.inline({ ...child, role: 'Span' });
        }
        if (HEADING.test(child.role) || child.role === 'H') {
          return this.inline({ ...child, role: 'Span' });
        }
        return child.children ? this.inline(child) : child;
      }
      return this.partsOf(this.inline(child));
    });
    return node;
  }

  list(node) {
    const caption = [];
    const children = [];
    for (const part of this.partsOf(node)) {
      if (part.role === 'Caption' && !caption.length) caption.push(this.inline(part));
      else if (part.role === 'LI') children.push(this.entry(part));
      else if (part.role === 'L') {
        // A list in a list belongs to the entry before it.
        const body = children.at(-1)?.children?.find(({ role }) => role === 'LBody');
        const inner = this.list(part);
        if (body) {
          body.children = [...this.partsOf(body), ...inner];
          delete body.content;
        } else children.push(...inner);
      } else if (hasNoSense(part) && part.role) {
        const inner = this.list({ ...node, content: undefined, children: this.partsOf(part) });
        children.push(...inner.flatMap(list => list.children));
      } else if (!isEmpty(part)) children.push(this.entry(this.make('LI', [part])));
    }
    const used = children.filter(entry => entry && !isEmpty(entry));
    if (!used.length) return caption;
    return [{ ...node, content: undefined, children: [...caption, ...used] }];
  }

  entry(node) {
    const label = [];
    const body = [];
    for (const part of this.partsOf(node)) {
      if (part.role === 'Lbl' && !label.length && !body.length) label.push(this.inline(part));
      else if (part.role === 'LBody') body.push(...this.partsOf(part));
      else body.push(part);
    }
    const isText = body.every(part => !BLOCKS.has(part.role) && !part.children?.length);
    const children = isText ? body.filter(part => !isEmpty(part)) : this.blocks(body);
    return {
      ...node,
      content: undefined,
      children: [...label, ...(children.length ? [this.make('LBody', children)] : [])]
    };
  }

  contents(node) {
    const children = [];
    for (const part of this.partsOf(node)) {
      if (part.role === 'TOC') children.push(...this.contents(part));
      else if (part.role === 'TOCI') children.push(this.inline(part));
      else if (part.role === 'Caption' && !children.length) children.push(this.inline(part));
      else if (!isEmpty(part)) children.push(this.inline(this.make('TOCI', [part])));
    }
    const used = children.filter(entry => !isEmpty(entry));
    return used.length ? [{ ...node, content: undefined, children: used }] : [];
  }

  table(node) {
    const captions = [];
    const rows = [];
    const around = [];
    const take = (part, group) => {
      if (part.role === 'TR') rows.push({ row: part, group });
      else if (ROW_GROUPS.has(part.role)) this.partsOf(part).forEach(row => take(row, part.role));
      else if (part.role === 'Caption') captions.push(part);
      else if (part.role === 'TD' || part.role === 'TH') {
        rows.push({ row: this.make('TR', [part]), group });
      } else if (hasNoSense(part) && part.role) this.partsOf(part).forEach(row => take(row, group));
      else if (!isEmpty(part)) around.push(part);
    };
    this.partsOf(node).forEach(part => take(part, null));
    const lines = rows
      .map(({ row, group }) => ({ group, cells: this.cellsOf(row), row }))
      .filter(({ cells }) => cells.length);
    const beside = this.blocks(around);
    const caption = captions.slice(0, 1).map(part => this.inline(part));
    beside.push(...this.blocks(captions.slice(1)));
    if (!lines.length) return [...caption, ...beside];
    // One cell, or one column without a head: a frame around text.
    if (
      lines.every(({ cells }) => cells.length === 1) &&
      !lines.some(({ cells }) => cells[0].role === 'TH')
    ) {
      return [
        ...caption,
        ...lines.flatMap(({ cells }) => this.blocks(this.partsOf(cells[0]))),
        ...beside
      ];
    }
    const width = this.squareUp(lines, node);
    this.addHead(lines, width, node);
    const groups = this.groupsOf(lines);
    return [{ ...node, content: undefined, children: [...caption, ...groups] }, ...beside];
  }

  cellsOf(row) {
    const cells = [];
    for (const part of this.partsOf(row)) {
      if (part.role === 'TD' || part.role === 'TH') cells.push(this.cell(part));
      else if (hasNoSense(part) && part.role) {
        cells.push(...this.cellsOf({ children: this.partsOf(part) }));
      } else if (!isEmpty(part)) cells.push(this.cell(this.make('TD', [part])));
    }
    return cells;
  }

  cell(node) {
    const parts = this.partsOf(node);
    const isText = parts.every(
      part => !BLOCKS.has(part.role) && !hasNoSense({ ...part, role: part.role || 'x' })
    );
    return {
      ...node,
      content: undefined,
      children: isText ? parts : this.blocks(parts)
    };
  }

  /** Rows of the same width, without cells over each other. */
  squareUp(lines, table) {
    const lay = () => {
      const taken = lines.map(() => []);
      let width = 0;
      let isOdd = false;
      lines.forEach(({ cells }, at) => {
        let column = 0;
        for (const cell of cells) {
          while (taken[at][column]) column += 1;
          const [colSpan, rowSpan] = [cell.colSpan || 1, cell.rowSpan || 1];
          if (at + rowSpan > lines.length) isOdd = true;
          for (let down = 0; down < rowSpan && at + down < lines.length; down += 1) {
            for (let right = 0; right < colSpan; right += 1) {
              if (taken[at + down][column + right]) isOdd = true;
              taken[at + down][column + right] = cell;
            }
          }
          column += colSpan;
        }
      });
      for (const row of taken) width = Math.max(width, row.length);
      return { taken, width, isOdd };
    };
    let grid = lay();
    if (grid.isOdd) {
      this.oddTables.push(table);
      for (const { cells } of lines) for (const cell of cells) delete cell.rowSpan;
      grid = lay();
    }
    let isShort = false;
    lines.forEach(({ cells }, at) => {
      for (let column = 0; column < grid.width; column += 1) {
        if (grid.taken[at][column]) continue;
        isShort = true;
        cells.push(this.make('TD', []));
      }
    });
    if (isShort) this.oddTables.push(table);
    return grid.width;
  }

  /**
   * The cells that stand in as heads where nothing says which ones are. A row of values is no
   * head: a screen reader would say it with every value of the table. The first text of each row
   * is said with that row alone. Only an author can have left out to mark a real head.
   */
  addNames(lines, width, { hasNoHead }) {
    const first = lines[0].cells;
    const isValue = cell => {
      const text = wordsOf(cell).trim();
      return /^[^\p{L}]*\d[^\p{L}]*(?:\p{L}{1,4}\.?)?$/u.test(text) || text.length > 80;
    };
    const isNamed = first.every(cell => !isEmpty(cell));
    const names = lines.flatMap(({ cells }) => cells.filter(cell => !isEmpty(cell)).slice(0, 1));
    const isHead = this.isOfAuthor && !hasNoHead && isNamed && !first.slice(1).some(isValue);
    if (width < 2 || isHead || !names.length) {
      for (const cell of first) cell.role = 'TH';
      return;
    }
    for (const cell of names) Object.assign(cell, { role: 'TH', scope: 'Row' });
  }

  /** Every cell needs a head that says what it is. */
  addHead(lines, width, table) {
    const heads = lines.flatMap(({ cells }) => cells.filter(({ role }) => role === 'TH'));
    // A list of numbers and entries needs no names of its columns.
    if (table.hasNoHead ? width > 2 : !heads.length) this.oddTables.push(table);
    if (!heads.length) {
      this.addNames(lines, width, table);
    }
    const names = groupLinesOf(lines, width);
    lines.forEach((line, at) => {
      const { cells } = line;
      // The name of a group of rows ends with its group, see `structure/nodes.js`.
      line.isGroup = names.has(line);
      if (line.isGroup) {
        const name = cells.find(cell => !isEmpty(cell));
        for (const cell of cells) if (cell !== name && cell.role === 'TH') cell.role = 'TD';
        for (const cell of cells) delete cell.scope;
        name.scope = 'Row';
        return;
      }
      const isHeadRow = cells.every(({ role }) => role === 'TH') && width > 1;
      cells.forEach(cell => {
        if (cell.role === 'TH') cell.scope ||= isHeadRow || at === 0 ? 'Column' : 'Row';
      });
    });
  }

  groupsOf(lines) {
    let heads = 0;
    while (
      heads < lines.length - 1 &&
      !(heads && lines[heads].isGroup) &&
      (lines[heads].group === 'THead' ||
        (!lines[heads].group && lines[heads].cells.every(({ role }) => role === 'TH')))
    ) {
      heads += 1;
    }
    const rowsOf = part =>
      part.map(({ row, cells }) => ({ ...row, content: undefined, children: cells }));
    const bodies = [[]];
    lines.slice(heads).forEach((line, at, body) => {
      if (at && line.isGroup && !body[at - 1].isGroup) bodies.push([]);
      bodies.at(-1).push(line);
    });
    return [
      ...(heads ? [this.make('THead', rowsOf(lines.slice(0, heads)))] : []),
      ...bodies.map(part => this.make('TBody', rowsOf(part)))
    ];
  }
}

/** A field, a link or a comment stands in an element of its own kind. */
function wrapAnnotations(plan, pages, make) {
  const subtypeOf = ({ page, annotation }) =>
    pages[page]?.annotations.find(({ index }) => index === annotation)?.subtype;
  const visit = (node, above) => {
    const others = [];
    // The words of a link and the link itself in plain parts side by side: both are in it already.
    const own = node.role || (above?.role === 'Form' ? null : above?.role);
    if (node.content) {
      let widgets = 0;
      node.content = node.content.filter(item => {
        if (item.annotation === undefined) return true;
        const subtype = subtypeOf(item);
        // The marks of a printer are no part of the document.
        if (subtype === 'PrinterMark') return false;
        const wanted = subtype === 'Widget' ? 'Form' : subtype === 'Link' ? 'Link' : 'Annot';
        if (wanted === 'Form' && node.role === 'Form') widgets += 1;
        if (wanted === own && widgets < 2) return true;
        others.push({ ...make(wanted), content: [item] });
        return false;
      });
      if (!node.content.length) delete node.content;
    }
    node.children = node.children?.flatMap(child => visit(child, node));
    if (!others.length) return [node];
    // In a plain part the new element goes beside it, else into it.
    if (!node.role || node.role === 'Form') return node.content ? [node, ...others] : others;
    node.children = [...(node.children || []), ...others];
    return [node];
  };
  plan.children = plan.children.flatMap(node => visit(node));
}

/**
 * An element for a field may hold that one field and nothing else, also in a
 * picture or a line, where the parts were left as they are.
 */
function singleFields(node, make) {
  if (!node.children) return;
  node.children = node.children.flatMap(child => {
    singleFields(child, make);
    if (child.role !== 'Form') return [child];
    const items = child.content || [];
    const isField = ({ annotation }) => annotation !== undefined;
    if (items.length === 1 && isField(items[0]) && !child.children?.length) return [child];
    const { id: _, content: __, children = [], ...rest } = child;
    const words = items.filter(item => !isField(item));
    return [
      ...(words.length ? [{ ...make('Span'), content: words }] : []),
      ...children,
      ...items.filter(isField).map(item => ({ ...rest, ...make('Form'), content: [item] }))
    ];
  });
}

/**
 * @param {Object} plan - Changed in place.
 * @param {Object[]} pages - From `readDocument`.
 */
export function normalizePlan(plan, pages) {
  const normalizer = new Normalizer(plan);
  wrapAnnotations(plan, pages, role => normalizer.make(role));
  plan.children = normalizer.blocks(plan.children);
  plan.children.forEach(node =>
    singleFields(node, role => {
      const { id } = normalizer.make(role);
      return { id, role };
    })
  );
  const pageOf = node =>
    node.content?.[0]?.page ?? node.children?.map(pageOf).find(page => page !== undefined);
  for (const table of new Set(normalizer.oddTables)) {
    const page = plan.pages[pageOf(table)];
    // Somebody who sees the page has said that it is right.
    if (page && !page.isConfirmed && !page.reasons?.includes('unsure-table')) {
      page.reasons = [...(page.reasons || []), 'unsure-table'];
    }
  }
  return plan;
}
