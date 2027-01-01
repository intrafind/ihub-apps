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
/** So many drawn parts of a page can have marks inside. Those after them get one mark around each. */
const MOST_DRAWINGS = 20_000;
/** Entries of a form that say how it was packed. */
const PACKING = new Set(['Length', 'Filter', 'DecodeParms']);

/** What a name in the instructions draws: from the form itself, or else from the page around it. */
const drawingAt = (resources, pageResources, drawn) =>
  dictAt(resources, 'XObject')?.get(PDFName.of(drawn)) ||
  dictAt(pageResources, 'XObject')?.get(PDFName.of(drawn));

const kindsIn = (context, resources, pageResources) => drawn => {
  const object = context.lookup(drawingAt(resources, pageResources, drawn));
  if (!(object instanceof PDFStream)) return 'nothing';
  const isA = kind => isName(object.dict.lookup(name('Subtype')), kind);
  if (isA('Form')) return 'form';
  if (isA('Image')) return 'picture';
  // Instructions for a printer, which no viewer draws.
  return isA('PS') ? 'nothing' : null;
};

/**
 * The forms of a page, each read once however often it is drawn. Forms that draw each other many
 * times, or in a circle, cost no more than others that way.
 */
class SharedForms {
  constructor(context, pageResources) {
    this.context = context;
    this.pageResources = pageResources;
    /** Resources → tag of the form → the form. */
    this.known = new Map();
  }

  /** `{ stream, bytes, resources, drawing, inner }`; `inner`: key → form in it. */
  at(ref, resources) {
    const open = [];
    const found = this.#get(ref, resources, open);
    while (open.length) {
      const form = open.pop();
      for (const { kind, key, drawing } of form.drawing.atoms) {
        if (kind !== 'form') continue;
        const inner = drawingAt(form.resources, this.pageResources, drawing);
        form.inner.set(key, this.#get(inner, form.resources, open));
      }
    }
    return found;
  }

  #get(ref, resources, open) {
    const { context, pageResources, known } = this;
    const stream = context.lookup(ref);
    const own = dictAt(stream.dict, 'Resources') || resources;
    if (!known.has(own)) known.set(own, new Map());
    const forms = known.get(own);
    if (!forms.has(ref)) {
      const bytes = contentOf(stream);
      const drawing = readDrawing(bytes, kindsIn(context, own, pageResources));
      const form = { stream, bytes, resources: own, drawing, inner: new Map() };
      forms.set(ref, form);
      open.push(form);
    }
    return forms.get(ref);
  }
}

/**
 * Forms and pictures say by a number where they stood in the old structure. The number stays when
 * nothing in them is marked any more, and a checker takes a form that has one and is drawn twice for
 * content with two places.
 */
function forgetPlaces(context) {
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFStream)) continue;
    object.dict.delete(name('StructParents'));
    object.dict.delete(name('StructParent'));
    // A page of another file to be shown here. Viewers draw the form, and the standard forbids it.
    if (isName(object.dict.lookup(name('Subtype')), 'Form')) object.dict.delete(name('Ref'));
  }
}

/** These forms and all that are drawn in them. */
function formsBelow(forms) {
  const found = new Set(forms);
  for (const { inner } of found) for (const form of inner.values()) found.add(form);
  return found;
}

/** Whether a form has text so deep in it that the reading of the page does not see it. */
function hasTextBelow(form, levels) {
  let forms = new Set([form]);
  for (let level = 0; level < levels; level += 1) {
    forms = new Set([...forms].flatMap(({ inner }) => [...inner.values()]));
  }
  return [...formsBelow(forms)].some(({ drawing }) =>
    drawing.atoms.some(({ kind }) => kind === 'text')
  );
}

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
  run.shared ??= new SharedForms(context, pageResources);
  const kindOf = kindsIn(context, resources, pageResources);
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
  const closed = new Map();
  /** Form → whether there is text in it that is not in any plan. */
  const unseen = new Map();
  for (const atom of drawing.atoms) {
    if (atom.kind !== 'form') continue;
    const ref = drawingAt(resources, pageResources, atom.drawing);
    if (depth >= DEEPEST || run.left <= 0) {
      const form = run.shared.at(ref, resources);
      closed.set(atom.key, form);
      if (!unseen.has(form)) unseen.set(form, hasTextBelow(form, DEEPEST_READ - depth));
      if (unseen.get(form)) run.isPartial = true;
      continue;
    }
    run.left -= 1;
    const stream = context.lookup(ref);
    const own = dictAt(stream.dict, 'Resources') || resources;
    forms.set(atom.key, {
      ref,
      stream,
      ...readTree(context, contentOf(stream), own, run, `${prefix}${atom.key}`, depth + 1)
    });
  }
  return { bytes, resources, drawing, forms, closed };
}

/**
 * Where a key of a plan stands: `there`, `missing`, or the key of the form around it when that form
 * was not opened.
 */
function placeOf(tree, key) {
  let form = tree;
  let at = 0;
  for (let end = key.indexOf('/'); end >= 0; end = key.indexOf('/', at)) {
    const step = key.slice(at, end + 1);
    at = end + 1;
    if (form.closed.has(step)) return { closed: key.slice(0, at) };
    form = form.forms.get(step);
    if (!form) return { isMissing: true };
  }
  if (at === key.length) return {};
  form.keys ??= new Set(form.drawing.atoms.map(atom => atom.key));
  return { isMissing: !form.keys.has(key.slice(at)) };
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

/** Whether a property name of these resources is a layer. */
function layersIn(resources) {
  const properties = dictAt(resources, 'Properties');
  return property => {
    const type = property && dictAt(properties, property)?.lookup(name('Type'));
    return isName(type, 'OCG') || isName(type, 'OCMD');
  };
}

/** New names for the forms of one content, and the resources that have them. */
class NewDrawings {
  constructor(writer, old) {
    this.writer = writer;
    this.old = old;
    this.resources = null;
    /** Local key → new name. */
    this.renamed = new Map();
    this.names = new Map();
  }

  /** @param {Object|null} ref - Null leaves the form as it is. */
  replace(key, ref) {
    if (!ref) return;
    const { writer, old, names } = this;
    if (!this.resources) {
      this.resources = ownDict(writer.context, old);
      this.drawings = ownDict(writer.context, dictAt(old, 'XObject'));
      this.resources.set(name('XObject'), this.drawings);
    }
    if (!names.has(ref)) {
      names.set(ref, writer._newName(this.drawings));
      this.drawings.set(name(names.get(ref)), ref);
    }
    this.renamed.set(key, names.get(ref));
  }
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
    /** Form → its copy without old marks, and the forms that have none. */
    this.copies = new Map();
    this.clean = new Set();
  }

  /**
   * @param {Object} plan
   * @param {Object[]} pages - From `readDocument`; needed for texts that are divided.
   */
  write(plan, pages = []) {
    forgetPlaces(this.context);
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
    this.shared = run.shared;
    let missing = 0;
    const closed = new Map();
    for (const [key, owner] of owners) {
      const place = placeOf(tree, key);
      if (place.closed) {
        if (!closed.has(place.closed)) closed.set(place.closed, []);
        closed.get(place.closed).push({ key, owner });
      } else if (place.isMissing && !key.endsWith('/') && !key.includes('#')) missing += 1;
    }
    for (const [key, parts] of closed) {
      if (owners.has(key)) continue;
      // One mark goes around the whole form, so all of it goes to the element of its first text.
      const texts = parts.filter(part => /(^|\/)\d[^/]*$/.test(part.key));
      const { owner } = texts[0] ?? parts[0];
      owners.set(key, owner);
      if (texts.some(part => part.owner.node !== owner.node)) run.isPartial = true;
    }
    this.stats.missing += missing;
    if (missing && keysOf(tree, '').next().done) {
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
    const own = [];
    const drawings = new NewDrawings(this, resources);
    const { renamed } = drawings;
    const formOwners = new Map();
    for (const atom of drawing.atoms) {
      const ref =
        atom.kind === 'form' && drawingAt(resources, this.shared.pageResources, atom.drawing);
      const form = tree.forms.get(atom.key);
      const start = `${prefix}${atom.key}`;
      if (tree.closed.has(atom.key)) {
        drawings.replace(atom.key, this._cleaned(tree.closed.get(atom.key)));
      }
      if (!form) continue;
      const sole = this._soleOwner(form, start, owners);
      formOwners.set(atom.key, sole || null);
      if (sole) {
        // A form that goes to one element has no marks inside; the old ones must go.
        drawings.replace(atom.key, this._cleaned(this.shared.at(ref, resources)));
        continue;
      }
      const copy = context.nextRef();
      const inside = { ref: copy, number: this._number() };
      const result = this._mark(form, start, owners, pageRef, inside);
      this._copy(copy, form.stream, result);
      context.lookup(copy).dict.set(name('StructParents'), context.obj(result.number));
      drawings.replace(atom.key, copy);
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
      layerOf: layersIn(resources),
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
    return { bytes, changed: drawings.resources, number };
  }

  /** A form as it was, with other instructions. */
  _copy(ref, stream, { bytes, changed }) {
    const copy = this.context.flateStream(bytes);
    for (const [key, value] of stream.dict.entries()) {
      if (!PACKING.has(key.decodeText())) copy.dict.set(key, value);
    }
    if (changed) copy.dict.set(name('Resources'), changed);
    this.context.assign(ref, copy);
  }

  /**
   * A form without old marks, also in the forms it draws: one copy, however often it is drawn. Null
   * when there are no old marks.
   */
  _cleaned(form) {
    if (this.copies.has(form)) return this.copies.get(form);
    if (this.clean.has(form)) return null;
    const all = formsBelow([form]);
    if (![...all].some(({ drawing }) => drawing.marks.length)) {
      for (const one of all) this.clean.add(one);
      return null;
    }
    const open = [...all].filter(one => !this.clean.has(one) && !this.copies.has(one));
    for (const one of open) this.copies.set(one, this.context.nextRef());
    for (const one of open) {
      const { stream, bytes, resources, drawing, inner } = one;
      const drawings = new NewDrawings(this, resources);
      for (const [key, other] of inner) drawings.replace(key, this.copies.get(other));
      const written = writeMarks(bytes, drawing, () => null, {
        layerOf: layersIn(resources),
        renamed: drawings.renamed,
        open: () => ''
      });
      this._copy(this.copies.get(one), stream, { bytes: written, changed: drawings.resources });
    }
    return this.copies.get(form);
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
    const named = namedIn(plan);
    const ids = [];
    const setId = (element, text, ref) => {
      const id = PDFHexString.fromText(text);
      element.set(name('ID'), id);
      ids.push({ id, ref });
    };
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
      if (node.role === 'Note') setId(element, `note-${node.id}`, ref);
      if (named.has(node.id)) setId(element, `cell-${node.id}`, ref);
      const attributes = attributesOf(node, named);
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
        ParentTreeNextKey: this.parents.length,
        ...(ids.length ? { IDTree: context.register(context.obj(treeOf(ids))) } : {})
      })
    );
    doc.catalog.set(name('StructTreeRoot'), root);
    doc.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  }
}

/** The cells that others name as theirs. A reading may have made something else of some. */
function namedIn({ children }) {
  const [wanted, heads] = [new Set(), new Set()];
  const visit = node => {
    for (const id of node.headers || []) wanted.add(id);
    if (node.role === 'TH') heads.add(node.id);
    node.children?.forEach(visit);
  };
  children.forEach(visit);
  return new Set([...wanted].filter(id => heads.has(id)));
}

/** The names of elements and the elements, in the order of the names. */
function treeOf(ids) {
  const sorted = ids
    .map(({ id, ref }) => ({ id, ref, text: id.asString() }))
    .sort((a, b) => (a.text < b.text ? -1 : 1));
  return { Names: sorted.flatMap(({ id, ref }) => [id, ref]) };
}

function attributesOf({ role, scope, colSpan, rowSpan, numbering, box, headers = [] }, named) {
  if (role === 'TH' || role === 'TD') {
    const table = { O: 'Table' };
    if (role === 'TH') table.Scope = scope || 'Column';
    if (colSpan > 1) table.ColSpan = colSpan;
    if (rowSpan > 1) table.RowSpan = rowSpan;
    const own = headers.filter(id => named.has(id));
    if (own.length) table.Headers = own.map(id => PDFHexString.fromText(`cell-${id}`));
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
