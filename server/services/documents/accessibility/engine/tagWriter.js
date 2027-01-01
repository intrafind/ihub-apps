// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Writes a plan into a PDF: marks in the drawings and the structure tree that
 * a screen reader follows.
 *
 * @module services/documents/accessibility/engine/tagWriter
 */
import { PDFDict, PDFHexString, PDFName, PDFStream } from 'pdf-lib';
import { RepairRefusal } from '../errors.js';
import { closeGaps, readDrawing, withoutMark, writeMarks } from './markContent.js';
import { readMark } from './oldMarks.js';
import { contentOf, dictAt, isName, listAt, name, pageContent } from './pdfObjects.js';
import { markSpaces } from './spaceCodes.js';
import { splitTexts } from './splitTexts.js';

/** The owner of everything that is not read out. */
const ARTIFACT = { node: null, rank: 0 };
const DEEPEST = 12;
/** The reading of the page goes no deeper; text below is not in any plan. */
const DEEPEST_READ = 8;
const MOST_DRAWINGS = 20_000;

/**
 * The page or a form, with what it draws; forms in it are read the same way.
 *
 * @param {Object} context - pdf-lib's.
 * @param {Uint8Array} bytes
 * @param {Object} resources
 * @param {Object} run - `{ pageResources, left, cuts, stats }`, the same for the whole page. `cuts`:
 *   key of a text → `{ cuts, letters }` for texts that are divided. `isPartial` says afterwards
 *   that there is more on the page than was read.
 * @param {string} [prefix]
 * @param {number} [depth]
 */
export function readTree(context, bytes, resources, run, prefix = '', depth = 0) {
  const { pageResources } = run;
  const objectAt = drawing =>
    dictAt(resources, 'XObject')?.get(PDFName.of(drawing)) ||
    dictAt(pageResources, 'XObject')?.get(PDFName.of(drawing));
  const kindOf = drawn => {
    const object = context.lookup(objectAt(drawn));
    if (!(object instanceof PDFStream)) return 'nothing';
    const isA = kind => isName(object.dict.lookup(name('Subtype')), kind);
    if (isA('Form')) return 'form';
    if (isA('Image')) return 'picture';
    // Instructions for a printer, which no viewer draws.
    return isA('PS') ? 'nothing' : null;
  };
  let drawing = readDrawing(bytes, kindOf);
  const wanted = new Map();
  if (run.cuts?.size) {
    for (const { kind, key } of drawing.atoms) {
      const request = kind === 'text' && run.cuts.get(`${prefix}${key}`);
      if (request) wanted.set(Number(key), request);
    }
  }
  if (wanted.size) {
    const split = splitTexts(context, bytes, resources, wanted);
    run.stats.unsplit += split.failed;
    bytes = split.bytes;
    drawing = readDrawing(bytes, kindOf);
    let before = 0;
    const texts = drawing.atoms.filter(({ kind }) => kind === 'text');
    for (let at = 0; at < texts.length; before += 1) {
      const pieces = split.pieces.get(before);
      if (!pieces) {
        // It was wanted but could not be cut: the first part gets the whole.
        texts[at].key = wanted.has(before) ? `${before}#whole` : String(before);
        at += 1;
        continue;
      }
      for (const piece of pieces) {
        texts[at].key = `${before}#${piece}`;
        at += 1;
      }
    }
  }
  if (depth > DEEPEST_READ && drawing.atoms.some(({ kind }) => kind === 'text')) {
    run.isPartial = true;
  }
  markSpaces(bytes, drawing.atoms, resources);
  const forms = new Map();
  for (const atom of drawing.atoms) {
    if (atom.kind !== 'form') continue;
    if (depth >= DEEPEST || run.left <= 0) {
      run.isPartial = true;
      continue;
    }
    run.left -= 1;
    const ref = objectAt(atom.drawing);
    const stream = context.lookup(ref);
    const own = dictAt(stream.dict, 'Resources') || resources;
    forms.set(atom.key, {
      ref,
      stream,
      ...readTree(context, contentOf(stream), own, run, `${prefix}${atom.key}`, depth + 1)
    });
  }
  return { bytes, resources, drawing, forms };
}

/** Every key below a form, from the page's point of view. */
function* keysOf({ drawing, forms }, prefix) {
  for (const { key } of drawing.atoms) {
    if (!key) continue;
    if (forms.has(key)) yield* keysOf(forms.get(key), `${prefix}${key}`);
    else yield `${prefix}${key}`;
  }
}

/** A dictionary of its own for this user, so that a change does not reach the others. */
function ownDict(context, dict) {
  const copy = PDFDict.withContext(context);
  for (const [key, value] of dict?.entries() || []) copy.set(key, value);
  return copy;
}

export class TagWriter {
  constructor(doc) {
    this.doc = doc;
    this.context = doc.context;
    /** Node → its content in the file: `{ pageRef, mcid, stream }` or `{ pageRef, object }`. */
    this.contents = new Map();
    /** For the parent tree: number → list of nodes, or one node for an annotation. */
    this.parents = [];
    this.stats = { marked: 0, artifacts: 0, missing: 0, unsplit: 0 };
    /** Pages with text that no element could be given. */
    this.incomplete = new Set();
    /** Pages with something that was drawn without a mark at the end. */
    this.unmarked = new Set();
    /** Page → an element for its texts that no step before has seen. */
    this.leftovers = new Map();
    this.formNumber = 0;
  }

  /**
   * @param {Object} plan
   * @param {Object[]} pages - From `readDocument`; needed for texts that are divided.
   */
  write(plan, pages = []) {
    const owners = plan.pages.map(() => new Map());
    const annotations = plan.pages.map(() => new Map());
    const ranges = plan.pages.map(() => new Map());
    const eachItem = visitor => {
      const visit = node => {
        let rank = 0;
        for (const item of node.content || []) rank = visitor(item, node, rank);
        for (const child of node.children || []) visit(child);
      };
      plan.children.forEach(visit);
    };
    eachItem(({ page, keys = [], from, to }) => {
      if (from === undefined || !ranges[page]) return 0;
      if (!ranges[page].has(keys[0])) ranges[page].set(keys[0], new Set());
      ranges[page].get(keys[0]).add(from).add(to);
      return 0;
    });
    const cuts = ranges.map((ofPage, index) => {
      const requests = new Map();
      if (!ofPage.size) return requests;
      const letters = new Map();
      for (const letter of pages[index]?.characters || []) {
        const { key } = letter.text;
        if (!ofPage.has(key)) continue;
        if (!letters.has(key)) letters.set(key, []);
        letters.get(key).push(letter);
      }
      for (const [key, places] of ofPage) {
        const own = letters.get(key) || [];
        const inside = [...places].filter(at => at > 0 && at < own.length).sort((a, b) => a - b);
        if (inside.length) requests.set(key, { cuts: inside, letters: own });
      }
      return requests;
    });
    eachItem((item, node, rank) => {
      const { page, keys = [], annotation, from, to } = item;
      const own = owners[page];
      if (!own) return rank;
      const add = key => {
        if (own.has(key)) return;
        own.set(key, { node, rank });
        rank += 1;
      };
      if (annotation !== undefined) {
        annotations[page].set(annotation, { node, rank });
        return rank + 1;
      }
      const request = from === undefined ? null : cuts[page].get(keys[0]);
      if (request) {
        const partOf = at => request.cuts.filter(cut => cut <= at).length;
        for (let part = partOf(from); part <= partOf(to - 1); part += 1) add(`${keys[0]}#${part}`);
        add(`${keys[0]}#whole`);
      } else keys.forEach(add);
      return rank;
    });
    const seen = new Set();
    this.doc.getPages().forEach((page, index) => {
      // A file can show the same page twice. Marked again, the first marks would be gone.
      if (seen.has(page.node)) return;
      seen.add(page.node);
      this.pageIndex = index;
      if (!this._page(page, owners[index] || new Map(), cuts[index])) this.incomplete.add(index);
      this._annotations(page, annotations[index] || new Map());
    });
    this._tree({ ...plan, children: [...plan.children, ...this.leftovers.values()] });
    return {
      ...this.stats,
      incomplete: [...this.incomplete],
      unmarked: [...this.unmarked]
    };
  }

  /** @returns {boolean} False when something on the page has no owner although it should. */
  _page(page, owners, cuts) {
    const { context } = this;
    const resources = page.node.Resources();
    const run = { pageResources: resources, left: MOST_DRAWINGS, cuts, stats: this.stats };
    const tree = readTree(context, pageContent(page), resources, run);
    const known = new Set(keysOf(tree, ''));
    let missing = 0;
    for (const key of owners.keys()) {
      if (!known.has(key) && !key.endsWith('/') && !key.includes('#')) missing += 1;
    }
    this.stats.missing += missing;
    if (missing && !known.size) {
      // Written back, the page would be empty.
      throw new RepairRefusal('damaged', 'The drawing of a page cannot be read');
    }
    const { bytes, changed } = this._mark(tree, '', owners, page.ref, null);
    if (changed) page.node.set(name('Resources'), changed);
    page.node.set(name('Contents'), context.register(context.flateStream(bytes)));
    return !missing && !run.isPartial;
  }

  /** The owner of everything a form draws, or undefined when there are several. */
  _soleOwner(form, prefix, owners) {
    const whole = owners.get(prefix);
    if (whole) return whole;
    let sole;
    for (const key of keysOf(form, prefix)) {
      const owner = owners.get(key) || ARTIFACT;
      if (sole && sole.node !== owner.node) return undefined;
      // Read in another order than drawn: every part needs its own mark.
      if (sole && owner.rank < sole.rank) return undefined;
      sole = owner;
    }
    return sole || ARTIFACT;
  }

  /**
   * Mark one content stream. `stream` is the reference of the form it belongs
   * to, null for a page.
   */
  _mark(tree, prefix, owners, pageRef, stream) {
    const { context } = this;
    const { drawing, resources } = tree;
    const properties = dictAt(resources, 'Properties');
    const layerOf = property => {
      const type = property && dictAt(properties, property)?.lookup(name('Type'));
      return isName(type, 'OCG') || isName(type, 'OCMD');
    };
    const own = [];
    const renamed = new Map();
    let changed = null;
    const formOwners = new Map();
    for (const atom of drawing.atoms) {
      const form = tree.forms.get(atom.key);
      if (!form) continue;
      const start = `${prefix}${atom.key}`;
      const sole = this._soleOwner(form, start, owners);
      formOwners.set(atom.key, sole || null);
      const ref = context.nextRef();
      // A form that goes to one element has no marks inside; the old ones must go.
      const inner = sole ? new Map() : owners;
      if (sole && !form.hasMarks && !hasMarks(form)) continue;
      const result = sole
        ? this._strip(form)
        : this._mark(form, start, inner, pageRef, { ref, number: this._number() });
      const copy = context.flateStream(result.bytes);
      for (const [key, value] of form.stream.dict.entries()) {
        const text = key.decodeText();
        if (!['Length', 'Filter', 'DecodeParms', 'StructParents', 'StructParent'].includes(text)) {
          copy.dict.set(key, value);
        }
      }
      if (result.changed) copy.dict.set(name('Resources'), result.changed);
      if (result.number !== undefined) {
        copy.dict.set(name('StructParents'), context.obj(result.number));
      }
      context.assign(ref, copy);
      changed ??= ownDict(context, resources);
      const drawings = ownDict(context, dictAt(changed, 'XObject') || dictAt(resources, 'XObject'));
      const newName = this._newName(drawings);
      drawings.set(name(newName), ref);
      changed.set(name('XObject'), drawings);
      renamed.set(atom.key, newName);
    }
    const number = stream ? stream.number : this._number();
    let last = ARTIFACT;
    const ownerOf = atom => {
      if (atom.kind === 'form') {
        const owner = formOwners.has(atom.key)
          ? formOwners.get(atom.key)
          : owners.get(`${prefix}${atom.key}`) || ARTIFACT;
        return owner;
      }
      const owner = atom.key === null ? null : owners.get(`${prefix}${atom.key}`);
      // A space between two words belongs to the words.
      if (!owner && atom.isBlank) return last;
      if (atom.kind === 'text') last = owner || ARTIFACT;
      return owner || ARTIFACT;
    };
    const open = owner => {
      if (!owner.node) {
        this.stats.artifacts += 1;
        return '/Artifact BMC';
      }
      const mcid = own.length;
      const { node, rank } = owner;
      own.push(node);
      this.stats.marked += 1;
      if (!this.contents.has(node)) this.contents.set(node, []);
      this.contents.get(node).push({ pageRef, mcid, rank, stream: stream?.ref });
      return `/${node.role || 'Span'} <</MCID ${mcid}>> BDC`;
    };
    const written = writeMarks(tree.bytes, drawing, ownerOf, {
      layerOf,
      renamed,
      wordsOf: (content, operands) => readMark(content, operands, resources).words,
      open
    });
    const marked = new Set(
      drawing.atoms
        .filter(({ kind, key }) => kind === 'form' && formOwners.get(key) === null)
        .map(({ key, drawing: drawn }) => renamed.get(key) || drawn)
    );
    const bytes = this._checked(written, drawn => marked.has(drawn), open);
    this.parents[number] = own;
    if (!stream) {
      const page = this.context.lookup(pageRef);
      page.set(name('StructParents'), context.obj(number));
    }
    return { bytes, changed, number };
  }

  /** A form without its old marks. Forms in it are cleaned as well. */
  _strip(form) {
    const writer = new TagWriter(this.doc);
    writer.formNumber = this.formNumber + 1000;
    const none = {
      ...form,
      drawing: { ...form.drawing }
    };
    const { bytes, changed } = writer._clean(none);
    this.formNumber = writer.formNumber;
    return { bytes, changed };
  }

  _clean(form) {
    const { context } = this;
    const properties = dictAt(form.resources, 'Properties');
    const layerOf = property => {
      const type = property && dictAt(properties, property)?.lookup(name('Type'));
      return isName(type, 'OCG') || isName(type, 'OCMD');
    };
    let changed = null;
    const renamed = new Map();
    for (const [key, inner] of form.forms) {
      if (!hasMarks(inner)) continue;
      const result = this._clean(inner);
      const copy = context.flateStream(result.bytes);
      for (const [entry, value] of inner.stream.dict.entries()) {
        if (!['Length', 'Filter', 'DecodeParms', 'StructParents'].includes(entry.decodeText())) {
          copy.dict.set(entry, value);
        }
      }
      if (result.changed) copy.dict.set(name('Resources'), result.changed);
      changed ??= ownDict(context, form.resources);
      const drawings = ownDict(context, dictAt(changed, 'XObject'));
      const newName = this._newName(drawings);
      drawings.set(name(newName), context.register(copy));
      changed.set(name('XObject'), drawings);
      renamed.set(key, newName);
    }
    const bytes = writeMarks(form.bytes, form.drawing, () => null, {
      layerOf,
      renamed,
      wordsOf: (content, operands) => readMark(content, operands, form.resources).words,
      open: () => ''
    });
    return { bytes, changed };
  }

  /** A file that was repaired before has such names already. */
  _newName(drawings) {
    do this.formNumber += 1;
    while (drawings.has(name(`IHubTag${this.formNumber}`)));
    return `IHubTag${this.formNumber}`;
  }

  /** The element for texts of the page being written that nobody has seen. */
  _leftover() {
    if (!this.leftovers.has(this.pageIndex)) {
      this.leftovers.set(this.pageIndex, { role: 'P', content: [], children: [] });
    }
    return this.leftovers.get(this.pageIndex);
  }

  /** Looks at the finished instructions once more: nothing may be drawn without a mark. */
  _checked(bytes, hasOwnMarks, open) {
    const gaps = withoutMark(bytes, hasOwnMarks);
    if (!gaps.length) return bytes;
    this.unmarked.add(this.pageIndex);
    return closeGaps(bytes, gaps, isText =>
      open(isText ? { node: this._leftover(), rank: this.stats.marked } : ARTIFACT)
    );
  }

  _number() {
    this.parents.push([]);
    return this.parents.length - 1;
  }

  _annotations(page, owned) {
    const { context } = this;
    const annotations = listAt(page.node, 'Annots');
    if (!annotations) return;
    annotations.asArray().forEach((ref, index) => {
      const annotation = context.lookup(ref);
      if (!(annotation instanceof PDFDict)) return;
      annotation.delete(name('StructParent'));
      const owner = owned.get(index);
      if (!owner) return;
      let target = ref;
      if (ref === annotation) {
        target = context.register(annotation);
        annotations.set(index, target);
      }
      const number = this._number();
      const { node, rank } = owner;
      this.parents[number] = node;
      annotation.set(name('StructParent'), context.obj(number));
      if (!this.contents.has(node)) this.contents.set(node, []);
      this.contents.get(node).push({ pageRef: page.ref, rank, object: target });
    });
    page.node.set(name('Tabs'), name('S'));
  }

  _tree(plan) {
    const { context, doc } = this;
    const refs = new Map();
    const root = context.nextRef();
    const document = context.nextRef();
    const isUsed = node =>
      this.contents.has(node) ||
      ['TD', 'TH'].includes(node.role) ||
      (node.children || []).some(isUsed);
    /** Marks of a part without a role, or of a plain Span, stand in the element around it. */
    const isInline = node =>
      !node.children?.length &&
      (!node.role || (node.role === 'Span' && !node.alt && !node.lang && !node.actualText));
    const write = (node, parent) => {
      const ref = context.nextRef();
      refs.set(node, ref);
      const kids = [];
      let first = null;
      const addMarks = owner => {
        const own = (this.contents.get(owner) || []).sort((a, b) => a.rank - b.rank);
        first ??= own[0]?.pageRef;
        for (const { pageRef, mcid, stream, object } of own) {
          if (object) kids.push(context.obj({ Type: 'OBJR', Obj: object, Pg: pageRef }));
          else if (stream) {
            kids.push(context.obj({ Type: 'MCR', MCID: mcid, Pg: pageRef, Stm: stream }));
          } else if (pageRef === first) kids.push(context.obj(mcid));
          else kids.push(context.obj({ Type: 'MCR', MCID: mcid, Pg: pageRef }));
        }
      };
      addMarks(node);
      for (const child of node.children || []) {
        if (!isUsed(child)) continue;
        if (isInline(child)) {
          refs.set(child, ref);
          addMarks(child);
        } else kids.push(write(child, ref));
      }
      // Old tags may have a part with a type nobody knows around parts with good ones.
      const role = node.role || 'Span';
      const element = context.obj({ Type: 'StructElem', S: role, P: parent, K: kids });
      if (first) element.set(name('Pg'), first);
      if (node.alt) element.set(name('Alt'), PDFHexString.fromText(node.alt));
      if (node.actualText) {
        element.set(name('ActualText'), PDFHexString.fromText(node.actualText));
      }
      if (node.lang) element.set(name('Lang'), PDFHexString.fromText(node.lang));
      if (node.role === 'Note') element.set(name('ID'), PDFHexString.fromText(`note-${node.id}`));
      const attributes = attributesOf(node);
      if (attributes) element.set(name('A'), context.obj(attributes));
      context.assign(ref, element);
      return ref;
    };
    const kids = plan.children.filter(isUsed).map(node => write(node, document));
    context.assign(document, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: kids }));
    const numbers = context.obj([]);
    this.parents.forEach((entry, number) => {
      numbers.push(context.obj(number));
      numbers.push(
        Array.isArray(entry)
          ? context.register(context.obj(entry.map(node => refs.get(node) || null)))
          : refs.get(entry)
      );
    });
    context.assign(
      root,
      context.obj({
        Type: 'StructTreeRoot',
        K: document,
        ParentTree: context.register(context.obj({ Nums: numbers })),
        ParentTreeNextKey: this.parents.length
      })
    );
    doc.catalog.set(name('StructTreeRoot'), root);
    doc.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  }
}

const hasMarks = ({ drawing, forms }) =>
  drawing.marks.length > 0 || [...forms.values()].some(hasMarks);

function attributesOf({ role, scope, colSpan, rowSpan, numbering, box }) {
  if (role === 'TH' || role === 'TD') {
    const table = { O: 'Table' };
    if (role === 'TH') table.Scope = scope || 'Column';
    if (colSpan > 1) table.ColSpan = colSpan;
    if (rowSpan > 1) table.RowSpan = rowSpan;
    return Object.keys(table).length > 1 ? table : null;
  }
  if (role === 'L') return { O: 'List', ListNumbering: numbering || 'None' };
  if (role === 'Figure' && box) return { O: 'Layout', BBox: box, Placement: 'Block' };
  return null;
}

/**
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {Object} plan - See `concepts/pdf-accessibility/README.md`.
 * @param {Object[]} pages - From `readDocument`.
 * @returns {{ marked: number, artifacts: number, missing: number }} `missing`: keys of the plan
 *   that the file does not have.
 */
export const writeTags = (doc, plan, pages) => new TagWriter(doc).write(plan, pages);
