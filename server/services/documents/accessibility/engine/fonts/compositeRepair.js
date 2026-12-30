// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repairs a composite font (Type 0): codes of several bytes, a map from codes
 * to glyph numbers (CIDs), and a font program that knows these numbers.
 *
 * @module services/documents/accessibility/engine/fonts/compositeRepair
 */
import { PDFArray, PDFHexString, PDFNumber, PDFStream, PDFString } from 'pdf-lib';
import { Cff } from './cff.js';
import { Sfnt, cffIn, isTrueType } from './sfnt.js';
import {
  bytesOfStream,
  codeMapOf,
  dictIn,
  name,
  nameIn,
  numberIn,
  putStream,
  streamIn
} from './pdfObjects.js';
import { writeCids } from './characterMaps.js';
import { textOfName } from './glyphNames.js';
import { TOLERANCE } from './repairContext.js';
import { charactersOf } from './trueTypeRepair.js';
import { symbolTableOf } from './symbolFonts.js';

const PREDEFINED =
  /^(Identity-[HV]|(GB|GBK|GBpc|GBKp|GBK2K|UniGB|B5|HKscs|ETen|ETenms|CNS|UniCNS|83pv|90ms|90msp|90pv|Add|EUC|Ext|UniJIS|KSC|KSCms|KSCpc|UniKS)\b.*-[HV]|H|V)$/;
const USUAL_WIDTH = 1000;
const HIGHEST = 0xffff;

/** The widths of a composite font: a list for some glyph numbers, one number for the others. */
export function readCompositeWidths(descendant) {
  const widths = new Map();
  const list = descendant.lookup(name('W'));
  if (list instanceof PDFArray) {
    let index = 0;
    while (index + 1 < list.size()) {
      const first = list.lookup(index);
      const next = list.lookup(index + 1);
      if (!(first instanceof PDFNumber)) break;
      if (next instanceof PDFArray) {
        for (let step = 0; step < next.size(); step += 1) {
          const width = next.lookup(step);
          if (width instanceof PDFNumber) widths.set(first.asNumber() + step, width.asNumber());
        }
        index += 2;
      } else {
        const width = list.lookup(index + 2);
        if (!(next instanceof PDFNumber) || !(width instanceof PDFNumber)) break;
        const last = Math.min(next.asNumber(), HIGHEST);
        for (let cid = first.asNumber(); cid <= last; cid += 1) widths.set(cid, width.asNumber());
        index += 3;
      }
    }
  }
  const usual = numberIn(descendant, 'DW') ?? USUAL_WIDTH;
  return { of: cid => widths.get(cid) ?? usual };
}

function systemInfoOf(dict) {
  const info = dictIn(dict, 'CIDSystemInfo');
  const text = key => {
    const value = info?.lookup(name(key));
    return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : null;
  };
  const found = {
    registry: text('Registry'),
    ordering: text('Ordering'),
    supplement: numberIn(info, 'Supplement')
  };
  return found.registry && found.ordering && found.supplement !== null ? found : null;
}

const IDENTITY = { registry: 'Adobe', ordering: 'Identity', supplement: 0 };
const writeInfo = (context, dict, { registry, ordering, supplement }) =>
  dict.set(
    name('CIDSystemInfo'),
    context.obj({
      Registry: PDFString.of(registry),
      Ordering: PDFString.of(ordering),
      Supplement: supplement
    })
  );

/** The map from codes and the font inside must speak of the same collection of glyphs. */
function repairSystemInfo(repair, font, descendant, map) {
  const encoding = streamIn(font, 'Encoding');
  const own = systemInfoOf(descendant);
  if (!encoding) {
    if (!own) {
      writeInfo(repair.context, descendant, IDENTITY);
      repair.fix('collection-of-glyphs');
    }
    return;
  }
  const other = systemInfoOf(encoding.dict);
  const isSame = own && other && own.registry === other.registry && own.ordering === other.ordering;
  if (!isSame || own.supplement > other.supplement) {
    const both = other ?? own ?? IDENTITY;
    writeInfo(repair.context, descendant, both);
    writeInfo(repair.context, encoding.dict, both);
    repair.fix('collection-of-glyphs');
  }
  if ((numberIn(encoding.dict, 'WMode') ?? 0) !== map.wide) {
    encoding.dict.set(name('WMode'), repair.context.obj(map.wide));
    repair.fix('direction-of-text');
  }
}

/** The program inside a composite font, and the glyph of each number. */
export function openComposite(descendant, bytes) {
  const compact = isTrueType(bytes) ? null : (cffIn(bytes) ?? bytes);
  if (compact) {
    const program = new Cff(compact);
    const isWrapped = compact !== bytes;
    const glyphOf = cid => (program.isCid ? program.glyphOfCid(cid) || -1 : cid);
    return { program, isWrapped, compact, glyphOf, isOutline: false };
  }
  const program = new Sfnt(bytes);
  const stream = streamIn(descendant, 'CIDToGIDMap');
  const table = stream ? bytesOfStream(stream) : null;
  const glyphOf = cid => (table ? ((table[cid * 2] ?? 0) << 8) | (table[cid * 2 + 1] ?? 0) : cid);
  return { program, glyphOf, table, isOutline: true };
}

/** The numbers the check expects in the list of glyphs of a subset. */
function checkedCids({ program, table, isOutline }) {
  const cids = new Set();
  if (!isOutline) {
    if (program.isCid) for (const cid of program.ids) cids.add(cid);
  } else {
    const count = table ? table.length >> 1 : program.count;
    for (let cid = 0; cid < count; cid += 1) cids.add(cid);
  }
  cids.delete(0);
  return cids;
}

/** A list of the glyphs is not needed, and a wrong one is an error. */
function repairGlyphList(repair, descriptor, opened, isChanged) {
  const stream = streamIn(descriptor, 'CIDSet');
  if (!stream) return;
  if (!isChanged) {
    const bits = bytesOfStream(stream);
    const cids = checkedCids(opened);
    let listed = 0;
    let isRight = true;
    for (let cid = 1; cid < bits.length * 8 && isRight; cid += 1) {
      if (!(bits[cid >> 3] & (128 >> (cid & 7)))) continue;
      listed += 1;
      isRight = cids.has(cid);
    }
    if (isRight && listed === cids.size) return;
  }
  descriptor.delete(name('CIDSet'));
  repair.fix('list-of-glyphs');
}

export function repairComposite(repair, { font, fontName, use, embedded, reader }) {
  const encoding = nameIn(font, 'Encoding');
  if (encoding !== null && !PREDEFINED.test(encoding)) {
    font.set(name('Encoding'), name('Identity-H'));
    repair.fix('map-of-codes');
  }
  const map = codeMapOf(font.get(name('Encoding')), repair.context);
  const descendant = repair.ownDescendant(font);
  if (!descendant) throw new Error('A composite font without a font inside');
  repairSystemInfo(repair, font, descendant, map);
  if (nameIn(descendant, 'Subtype') === 'CIDFontType2') {
    const toGlyph = descendant.lookup(name('CIDToGIDMap'));
    if (!(toGlyph instanceof PDFStream) && nameIn(descendant, 'CIDToGIDMap') !== 'Identity') {
      descendant.set(name('CIDToGIDMap'), name('Identity'));
      repair.fix('numbers-of-glyphs');
    }
  }
  // The numbers behind the maps for Chinese, Japanese and Korean are not in the file.
  if (!map.isKnown) return;

  const opened = openComposite(descendant, embedded.bytes);
  const { program, glyphOf, isOutline } = opened;
  const isNamed = !isOutline && !program.isCid;
  const widths = readCompositeWidths(descendant);
  const table = symbolTableOf(fontName);
  const original = program.count;

  const cids = new Map();
  const glyphs = new Map();
  /** What a reader draws for each code, at the width the font had for it. */
  const drawn = [];
  /** New places in the table from glyph numbers to glyphs. */
  const placed = new Map();
  const newWidths = new Map();
  const wanted = new Map();
  const wrongWidths = new Map();
  let isRecoded = false;
  let corrected = 0;
  const missing = [];
  const sorted = [...use.codes].sort((a, b) => a - b);
  let fresh = Math.max(
    original,
    (opened.table?.length ?? 0) >> 1,
    isNamed || isOutline ? 0 : Math.max(...program.ids) + 1,
    ...sorted.map(code => (map.cidOf(code) ?? 0) + 1)
  );

  for (const code of sorted) {
    const cid = map.cidOf(code);
    let place = cid ?? 0;
    const width = widths.of(place);
    let glyph = place ? glyphOf(place) : 0;
    if (!place || glyph < 0 || glyph >= original) {
      // Number 0 draws the sign for a missing glyph, a number that is not there draws nothing.
      const from = place || program.isBlank(0) ? null : 0;
      if (from !== null && use.visible.has(code)) missing.push(code);
      if (isNamed) {
        glyph = program.addGlyph({ from, width, name: `cid${program.count}` });
        place = glyph;
      } else {
        if (!place) {
          place = fresh;
          fresh += 1;
        }
        glyph = program.addGlyph({ from, width, cid: place });
        placed.set(place, glyph);
      }
      if (place !== cid) {
        isRecoded = true;
        newWidths.set(place, width);
      }
    } else {
      drawn.push({ code, glyph, width: program.widthOf(glyph), numbers: [place, glyph] });
      const known = wanted.get(glyph);
      const isWrong = Math.abs(program.widthOf(glyph) - width) > TOLERANCE;
      if (isWrong) corrected += 1;
      if (known !== undefined && Math.abs(known - width) > TOLERANCE && isOutline) {
        glyph = program.addGlyph({ from: glyph, width });
        placed.set(place, glyph);
      } else {
        if (known === undefined) wanted.set(glyph, width);
        if (isWrong) wrongWidths.set(glyph, width);
      }
    }
    cids.set(code, place);
    glyphs.set(code, glyph);
  }
  for (const [glyph, width] of wrongWidths) program.setWidth(glyph, width);
  repair.fix('width-of-glyph', corrected);
  if (missing.length) repair.problem('missing-glyph', fontName, use, { font, codes: missing });

  if (placed.size && isOutline) {
    const size = Math.max((opened.table?.length ?? 0) >> 1, ...placed.keys(), original - 1) + 1;
    const numbers = new Uint8Array(size * 2);
    for (let cid = 0; cid < size; cid += 1) {
      const glyph = placed.get(cid) ?? (glyphOf(cid) < original ? glyphOf(cid) : 0);
      numbers.set([glyph >> 8, glyph & 255], cid * 2);
    }
    opened.table = numbers;
    putStream(repair.doc, descendant, 'CIDToGIDMap', numbers);
    repair.fix('numbers-of-glyphs');
  }
  if (newWidths.size) {
    const old = descendant.lookup(name('W'));
    const list = old instanceof PDFArray ? old.asArray() : [];
    const added = [...newWidths].flatMap(([cid, width]) => [cid, [width]]);
    const all = repair.context.obj(added);
    list.forEach((value, index) => all.insert(index, value));
    descendant.set(name('W'), all);
  }
  if (isRecoded) {
    const info = systemInfoOf(descendant) ?? IDENTITY;
    putStream(repair.doc, font, 'Encoding', writeCids(cids, map), {
      Type: 'CMap',
      CMapName: 'Adobe-Identity-Repaired',
      WMode: map.wide
    });
    writeInfo(repair.context, streamIn(font, 'Encoding').dict, info);
    repair.fix('map-of-codes');
  }

  const symbols = isOutline ? new Map() : null;
  if (table && symbols) {
    for (const [code, glyph] of program.mapping(3, 0)?.map ?? []) symbols.set(glyph, code & 255);
  }
  const reading = reader?.read({ program, shown: drawn, isEncoded: false });
  repair.repairTexts({
    font,
    fontName,
    use,
    map,
    reading,
    about: code => {
      const glyph = glyphs.get(code);
      return {
        *guesses() {
          if (symbols?.has(glyph)) yield table.get(symbols.get(glyph));
          if (isOutline) {
            yield charactersOf(program).get(glyph);
            yield textOfName(program.names[glyph]);
          } else if (isNamed) yield textOfName(program.nameOf(glyph));
        },
        isBlank: program.isBlank(glyph),
        width: widths.of(cids.get(code)),
        key: program.outlineKey(glyph),
        glyph,
        program
      };
    }
  });

  const isChanged = isOutline ? program.changed.size > 0 : program.isChanged;
  const needsDescriptor =
    isChanged || dictIn(descendant, 'FontDescriptor').has(name('CIDSet')) || !isOutline;
  if (!needsDescriptor) return;
  const descriptor = repair.ownDict(descendant, 'FontDescriptor');
  if (isOutline) {
    if (isChanged) {
      const saved = program.save();
      repair.writeProgram(descriptor, 'FontFile2', saved, { Length1: saved.length });
    }
  } else {
    const wantedKind = 'CIDFontType0C';
    const isKind =
      embedded.key === 'FontFile3' &&
      (embedded.kind === wantedKind || embedded.kind === 'OpenType');
    if (isChanged || !isKind) {
      const saved = isChanged ? program.save() : opened.compact;
      repair.writeProgram(descriptor, 'FontFile3', saved, { Subtype: wantedKind });
    }
  }
  repairGlyphList(repair, descriptor, opened, isChanged);
}
