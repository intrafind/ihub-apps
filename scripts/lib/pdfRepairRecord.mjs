// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a repaired PDF says, as text that can be compared: words and roles in their order, the flags of
 * each page, and the properties of the document. Used by `accessibility-golden.test.js` and
 * `compare-pdf-repairs.mjs`. The engine can come from another tree than this file.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'server/package.json'));
const { PDFArray, PDFDict, PDFDocument, PDFName } = require('pdf-lib');
const pdfjs = await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);

/** The functions of the repair in a tree of this repository. */
export async function engineOf(root = ROOT) {
  const load = file =>
    import(pathToFileURL(path.join(root, 'server/services/documents/accessibility', file)).href);
  const [{ repairPdf }, { fontProgram }, { picturesOf }, { wordsOf }] = await Promise.all([
    load('repairPdf.js'),
    load('fontPrograms.js'),
    load('service/pagePictures.js'),
    load('service/pictureAnswer.js')
  ]);
  return { repairPdf, fontProgram, picturesOf, wordsOf };
}

const tidy = text =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** The blocks and lines a look was asked about, by their numbers. */
function numbersIn(text) {
  const blocks = [];
  for (const line of text.split('\n')) {
    const [, number, rest] = line.match(/^(\d+) {2}(.*)$/) || [];
    if (number) blocks.push({ number: Number(number), text: rest });
    else if (blocks.length) blocks.at(-1).text += ` ${line}`;
  }
  for (const block of blocks) block.text = tidy(block.text.replace(/#\d+ /g, ''));
  const lines = [...text.matchAll(/#(\d+) ([^#\n]*)/g)].map(([, number, words]) => ({
    number: Number(number),
    text: tidy(words)
  }));
  return { blocks, lines };
}

/** A number no block has: the engine refuses the step. */
const NOWHERE = 999999;

/**
 * Stored answers name blocks and lines by their words, `block: Costs` and `line: Rent`, since the
 * numbers change whenever a page is read in another way.
 */
function withNumbers(answer, text) {
  const known = numbersIn(text);
  const numberOf = (kind, words) => {
    const own = known[`${kind}s`];
    const found =
      (kind === 'line' && own.find(entry => entry.text.startsWith(words))) ||
      own.find(entry => entry.text.includes(words));
    return found?.number ?? NOWHERE;
  };
  return JSON.parse(JSON.stringify(answer), (_, value) => {
    const [, kind, words] =
      (typeof value === 'string' && value.match(/^(block|line): (.*)$/)) || [];
    return kind ? numberOf(kind, words) : value;
  });
}

const SURE = ['order', 'tables', 'pictures', 'fields', 'letters'];
/** What a stored look leaves out. The word `right` stands for a page without a fault or a doubt. */
const lookOf = answer => ({
  verdict: answer === 'right' ? 'right' : 'wrong',
  harm: answer === 'right' ? 'none' : 'misleads',
  doubts: answer === 'right' ? SURE.map(about => ({ about, found: 'right' })) : [],
  ...Object.fromEntries(
    ['problems', 'order', 'roles', 'join', 'split', 'tables', 'layTables', 'charts', 'misread'].map(
      name => [name, []]
    )
  ),
  ...(typeof answer === 'object' ? answer : {})
});

const areaOf = ([left, bottom, right, top]) =>
  Math.max(0, right - left) * Math.max(0, top - bottom);
const sharedBy = (one, other) =>
  areaOf([
    Math.max(one[0], other[0]),
    Math.max(one[1], other[1]),
    Math.min(one[2], other[2]),
    Math.min(one[3], other[3])
  ]) / Math.max(areaOf(one), areaOf(other), 1);
const pageOf = node =>
  node.content?.[0]?.page ?? node.children?.map(pageOf).find(page => page !== undefined);

/** The options of `repairPdf` that play stored answers of models and of text recognition. */
function playerOf(bytes, { pictures = [], looks = {}, scans = [] }, { picturesOf, wordsOf }) {
  const asked = new Map();
  return {
    ...(pictures.length && {
      describeFigures: async (figures, plan, pages) => {
        const words = new Map();
        for (const figure of figures) {
          const [best] = pictures
            .filter(({ page }) => page === pageOf(figure))
            .map(picture => ({
              picture,
              shared: sharedBy(picture.box, figure.box || [0, 0, 0, 0])
            }))
            .filter(({ shared }) => shared > 0.3)
            .sort((one, other) => other.shared - one.shared);
          if (!best) continue;
          const [shown] = best.picture.words ? [] : await picturesOf(bytes, [figure], plan, pages);
          const own =
            best.picture.words ||
            (shown && wordsOf(best.picture.answer, { ...shown, language: plan.language }));
          if (own) words.set(figure.id, own);
        }
        return words;
      }
    }),
    ...(Object.keys(looks).length && {
      reviewPages: async requests =>
        new Map(
          requests.flatMap(({ page, text }) => {
            const round = asked.get(page) || 0;
            asked.set(page, round + 1);
            const answer = looks[page]?.[round];
            return answer ? [[page, withNumbers(lookOf(answer), text)]] : [];
          })
        )
    }),
    ...(scans.length && {
      readScan: async ({ page, part }) =>
        structuredClone(
          scans.find(scan => scan.page === page && Boolean(scan.part) === Boolean(part))?.read ??
            null
        )
    })
  };
}

/** One entry of the reading as lines: `H1 Words`, or a table with a line for each row. */
function linesOf({ role, depth, text, alt, lang, rows }) {
  const more = [...(alt ? [`{alt: ${tidy(alt)}}`] : []), ...(lang ? [`{${lang}}`] : [])].join(' ');
  const cell = ({ role: kind, scope, colSpan, rowSpan, text: words }) =>
    [
      kind === 'TH' ? `*${scope === 'Row' ? 'row' : ''}` : '',
      colSpan ? `${colSpan}w` : '',
      rowSpan ? `${rowSpan}h` : ''
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/$/, kind === 'TH' || colSpan || rowSpan ? ' ' : '') + tidy(words);
  const name = `${role}${depth ? `+${depth}` : ''}`;
  if (!rows) return [tidy(`${name} ${tidy(text)} ${more}`)];
  return [
    tidy(`${name} ${more}`),
    ...rows.map(cells => `  | ${cells.map(cell).join(' | ')}`.trimEnd())
  ];
}

/** Every word that is heard, without roles. */
const wordsIn = entries =>
  entries
    .flatMap(({ text, alt, rows }) => [
      ...(rows ? rows.flat().map(cell => cell.text) : [text]),
      alt
    ])
    .flatMap(text => tidy(text).split(' '))
    .filter(Boolean);

/** How many pages a file has; 0 when nobody can tell before it is repaired. */
export const pageCountOf = bytes =>
  PDFDocument.load(bytes, { updateMetadata: false }).then(
    doc => doc.getPageCount(),
    () => 0
  );

/** What is said at a field or a comment. A link says its own words. */
function nameOf(annotation) {
  if (!(annotation instanceof PDFDict)) return [];
  const kind = String(annotation.get(PDFName.of('Subtype')));
  if (/^\/(Link|Popup)$/.test(kind)) return [];
  const textAt = (dict, key) => dict?.lookup(PDFName.of(key))?.decodeText?.();
  const parent = annotation.lookup(PDFName.of('Parent'));
  const name = ['TU', 'Contents'].flatMap(key => [annotation, parent].map(at => textAt(at, key)));
  return [tidy(name.find(Boolean)) || `${kind.slice(1)} without a name`];
}

/** The tags of the new file without the numbers of its objects, and its properties. */
async function writtenIn(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context, catalog } = doc;
  const shown = value => {
    const own = context.lookup(value);
    if (own instanceof PDFArray) return `[${own.asArray().map(shown).join(' ')}]`;
    if (own instanceof PDFDict) {
      return `<${own
        .entries()
        .map(([key, entry]) => `${key}${shown(entry)}`)
        .sort()
        .join(' ')}>`;
    }
    return own?.decodeText?.() ?? String(own);
  };
  const tags = [];
  const inCells = [];
  const visit = (value, isInCell = false) => {
    const own = context.lookup(value);
    if (own instanceof PDFArray) return own.asArray().forEach(part => visit(part, isInCell));
    if (!(own instanceof PDFDict)) return undefined;
    if (own.has(PDFName.of('S'))) {
      const facts = ['S', 'Alt', 'ActualText', 'Lang', 'A', 'ID', 'E']
        .map(key => own.get(PDFName.of(key)))
        .map(entry => (entry ? shown(entry) : ''));
      tags.push(facts.join('~'));
      if (isInCell && facts[1]) inCells.push(tidy(facts[1]));
    }
    const isCell = isInCell || /^\/T[HD]$/.test(String(own.get(PDFName.of('S'))));
    return own.has(PDFName.of('K')) ? visit(own.get(PDFName.of('K')), isCell) : undefined;
  };
  const root = catalog.lookup(PDFName.of('StructTreeRoot'));
  if (root) visit(root);
  const metadata = catalog.lookup(PDFName.of('Metadata'));
  const xmp = metadata ? Buffer.from(metadata.getContents()).toString('utf8') : '';
  return {
    tags,
    inCells,
    fields: doc
      .getPages()
      .flatMap(page =>
        (page.node.Annots()?.asArray() || []).map(value => context.lookup(value)).flatMap(nameOf)
      ),
    title: doc.getTitle() || '',
    language: catalog.lookup(PDFName.of('Lang'))?.decodeText?.() || '',
    isClaimed: /pdfuaid:part\D+1/.test(xmp),
    pageCount: doc.getPageCount()
  };
}

/** The words behind each tag, as a program that knows nothing of our engine finds them. */
async function heardIn(bytes) {
  const document = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const heard = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const words = new Map();
    const open = [];
    for (const item of (await page.getTextContent({ includeMarkedContent: true })).items) {
      if (item.type?.startsWith('beginMarkedContent')) open.push(item.id);
      else if (item.type === 'endMarkedContent') open.pop();
      else {
        const id = open.findLast(Boolean);
        words.set(id, (words.get(id) || '') + item.str);
      }
    }
    const visit = node => {
      if (node.type) heard.push(words.get(node.id) || node.type);
      else {
        heard.push(node.role);
        node.children?.forEach(visit);
      }
    };
    const tree = await page.getStructTree();
    if (tree) visit(tree);
  }
  await document.loadingTask.destroy();
  return heard;
}

/**
 * @param {Uint8Array} bytes
 * @param {Object} engine - From `engineOf`.
 * @param {Object} [answers] - What models and text recognition said: `{ pictures, looks, scans }`.
 * @returns {Promise<{ about: string, pages: Array<{ flags: string[], lines: string[],
 *   words: string[] }>, names: string[], written: string }>} `names`: of fields, comments and of
 *   pictures in cells, which the pages do not show.
 */
export async function recordOf(bytes, engine, answers = {}) {
  const {
    bytes: made,
    reading,
    report
  } = await engine.repairPdf(new Uint8Array(bytes), {
    fontProgram: engine.fontProgram,
    fileName: 'case.pdf',
    ...playerOf(bytes, answers, engine)
  });
  if (!made)
    return { about: `refused: ${report.refused}`, pages: [], names: [], written: 'nothing' };
  const { tags, inCells, fields, title, language, isClaimed, pageCount } = await writtenIn(made);
  const fixes = [...new Set(report.fixes.map(({ code }) => code))].sort();
  const heard = await heardIn(made);
  return {
    about: [
      `"${tidy(title)}"`,
      language,
      isClaimed ? 'PDF/UA-1' : 'no claim',
      ...(report.old?.isKept ? ['tags of the author'] : []),
      ...fixes
    ].join(', '),
    pages: Array.from({ length: pageCount }, (_, index) => {
      const entries = reading.filter(({ page }) => page === index);
      return {
        flags: [
          ...(report.needsPerson.find(({ page }) => page === index + 1)?.reasons || [])
        ].sort(),
        lines: entries.flatMap(linesOf),
        words: wordsIn(entries)
      };
    }),
    names: [
      ...(fields.length ? [`fields: ${fields.join(' | ')}`] : []),
      ...(inCells.length ? [`pictures in cells: ${inCells.join(' | ')}`] : [])
    ],
    written: `${tags.length} tags ${createHash('sha256')
      .update(JSON.stringify([tags, heard]))
      .digest('hex')
      .slice(0, 10)}`
  };
}

/** A record as text. The last line changes with any tag or attribute of the new file. */
export const textOf = ({ about, pages, names, written }) =>
  [
    about,
    ...pages.flatMap(({ flags, lines }, at) => [
      `page ${at + 1}: ${flags.join(', ') || 'no flag'}`,
      ...lines.map(line => `  ${line}`)
    ]),
    ...names,
    `written: ${written}`
  ].join('\n');

/** The lines that differ, as `- old` and `+ new`, in their order. */
export function differenceOf(before, after) {
  const [old, now] = [before, after].map(text => text.split('\n'));
  while (old.length && now.length && old[0] === now[0]) [old, now].forEach(list => list.shift());
  while (old.length && now.length && old.at(-1) === now.at(-1)) [old, now].forEach(l => l.pop());
  const common = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = now.length - 1; j >= 0; j -= 1) {
      common[i][j] =
        old[i] === now[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const changes = [];
  let [i, j] = [0, 0];
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) [i, j] = [i + 1, j + 1];
    else if (i < old.length && (j === now.length || common[i + 1][j] >= common[i][j + 1]))
      changes.push(`- ${old[i++]}`);
    else changes.push(`+ ${now[j++]}`);
  }
  return changes;
}
