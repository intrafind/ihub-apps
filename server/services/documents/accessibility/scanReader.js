// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `readScan` of `repairPdf` for the server: draws a scanned page and reads it
 * with the text recognition that ships with iHub. Nothing leaves the machine.
 *
 * A recognition reads all pages of a file, or a few of them share the pages. The
 * first starts with the first scan, so a file without scans pays nothing.
 *
 * @module services/documents/accessibility/scanReader
 */
import { MAX_WIDTH, OCR_DPI, startRecognition } from '../ocr/textRecognition.js';
import { usePdfium } from './engine/readDocument.js';
import { mainLanguage } from './engine/structure/language.js';
import { SQUARE, outside, squaresToSkip, withoutPictures } from './scanAreas.js';
import { LAW, checkLines, readWordAgain } from './scanCheck.js';
import { brokenNumbers, leftOut, unsureInHeadings } from './scanDoubts.js';
import { inkPieces, layOf, withoutGrain, withoutRules, withoutSquares } from './scanPicture.js';

/** Recognition is this sure of a word that is taken as it is, of 100. */
const SURE = 60;
/** Words a page that are read once more. More are a page nobody can read. */
const MOST_AGAIN = 80;
/** What looks like a word is better than a gap, on a line that is read well otherwise. */
const LIKELY = 20;
const LEAST_LETTERS = 20;
/** Share of the letters that must be in words worth keeping, or it is a picture, not a text. */
const LEAST_SHARE = 0.5;
const LONGEST_SIDE = 7000;
/** So many letters in sure words show which way up a page is, when the rest cannot be read yet. */
const LEAST_TURNED = 40;
const SURE_WORD = 80;
const FEW_LETTERS = 200;
const MANY_LETTERS = 600;
/** A page that is read as well as this lies the right way up. */
const WELL_READ = 85;
/**
 * So many pieces of ink, most of them not as large as a letter, are a map or a plan. Recognition
 * needs a minute or two for the thousands of scraps it finds there.
 */
const MAP_PIECES = 4000;
const MAP_LETTERS = 0.48;
/**
 * Milliseconds. A normal page takes three to five seconds, a large map that lies on its side up to
 * ninety.
 */
const LONGEST_PAGE = 120_000;

const WORD = /^[(„"‚'»]*\p{L}[\p{L}\-/]+[)“"‘'«.,;:!?]*$/u;
const HAS_SENSE = /[\p{L}\p{N}]/u;
const SIGN = /^([-–—•&§+=%€$*/]|\.{2,})$/;
/** The dots of a table of contents. Recognition makes letters of them. */
const LEADERS = /[.…·]{4,}.*$/;

const lettersIn = words =>
  words.reduce((sum, { text }) => sum + (text.match(/[\p{L}\p{N}]/gu)?.length || 0), 0);

/** Letters in words that recognition is sure of. */
const wordLettersIn = lines =>
  lettersIn(
    lines
      .flatMap(({ words = [] }) => words)
      .filter(({ text, confidence }) => confidence >= SURE_WORD && /\p{L}{3}/u.test(text))
  );

/** A word without the dots behind it; its box ends with it. */
function withoutLeaders(word) {
  const text = word.text.replace(LEADERS, '');
  if (text === word.text) return word;
  const { x0, x1, y0, y1 } = word.bbox;
  // Dots take about half the room of a letter.
  const dots = (word.text.length - text.length) / 2;
  const right = x0 + ((x1 - x0) * text.length) / (text.length + dots);
  const isWord = WORD.test(text) && text.length > 3;
  return {
    text,
    confidence: isWord ? Math.max(word.confidence, SURE) : word.confidence,
    bbox: { x0, x1: right, y0, y1 }
  };
}

/** The box of a word without letters that a speck of dirt made higher than its line. */
function cleanBox({ bbox, symbols = [] }, { rowAttributes } = {}) {
  const most = 1.1 * (rowAttributes?.rowHeight || Infinity);
  if (bbox.y1 - bbox.y0 <= most) return bbox;
  const good = symbols.filter(({ bbox: own }) => own && own.y1 - own.y0 <= most);
  if (!good.length) return bbox;
  return {
    ...bbox,
    y0: Math.min(...good.map(({ bbox: own }) => own.y0)),
    y1: Math.max(...good.map(({ bbox: own }) => own.y1))
  };
}

const EIGHT = /^(\(?)(8|88)$/;
const NUMBER = /^\d+[a-z]?,?$/;

/**
 * The German data reads `§` as `8`. `8 100 Abs. 1` is no number anybody writes,
 * so there the sign is put back; anywhere else the 8 stays.
 */
function withParagraphSigns(words) {
  words.forEach((word, at) => {
    const [, open, eights] = EIGHT.exec(word.text) || [];
    if (!eights || !NUMBER.test(words[at + 1]?.text || '')) return;
    let next = at + 2;
    while (next < at + 7 && NUMBER.test(words[next]?.text || '')) next += 1;
    if (LAW.test(words[next]?.text || '')) word.text = open + '§'.repeat(eights.length);
  });
}

/**
 * The words worth keeping. Recognition finds letters in stamps, lines and
 * photos too, and is not sure of them.
 *
 * @param {Object[]} lines - From `startRecognition().read`.
 * @param {boolean} [isMap] - Scraps are no sign that the good words are chance.
 * @returns {{ lines: Object[], confidence: number, lost: { numbers: Object[], words: Object[] } }|null}
 *   `lost`: words of good lines nobody could read, `source`: as they came in. Null for a page that is no text.
 */
export function goodWords(lines, isMap = false) {
  let all = 0;
  const lost = { numbers: [], words: [] };
  const kept = [];
  for (const line of lines) {
    const words = (line.words || [])
      .filter(({ text }) => text?.trim())
      .map(word => ({
        ...withoutLeaders({ ...word, text: word.text.trim(), bbox: cleanBox(word, line) }),
        source: word
      }));
    all += lettersIn(words);
    const sure = words.filter(({ text, confidence }) => confidence >= SURE && HAS_SENSE.test(text));
    if (!sure.length && !words.some(({ isSure }) => isSure)) continue;
    const isGood = lettersIn(sure) > 0.6 * lettersIn(words) && lettersIn(sure) > 3;
    // Next to letters nobody can read, only what cannot be chance.
    const isPlain = ({ text, confidence }) =>
      text.length > 3 || (confidence >= 90 && /\d/.test(text));
    const own = words.filter(
      word =>
        word.isSure ||
        (sure.includes(word) && (isGood || isPlain(word))) ||
        (isGood &&
          (SIGN.test(word.text)
            ? word.confidence >= SURE
            : word.confidence >= LIKELY && WORD.test(word.text)))
    );
    if (!own.length) continue;
    if (isGood) {
      const gone = leftOut(words, own);
      lost.numbers.push(...gone.numbers);
      lost.words.push(...gone.words);
    }
    kept.push({ words: own.map(({ source: _, ...word }) => word) });
  }
  const words = kept.flatMap(line => line.words);
  withParagraphSigns(words);
  const letters = lettersIn(words);
  if (letters < LEAST_LETTERS || (!isMap && letters < LEAST_SHARE * all)) return null;
  // Single letters all over the page are the grain of a photo.
  if (lettersIn(words.filter(({ text }) => text.length > 2)) < 0.6 * letters) return null;
  const sum = words.reduce((total, word) => total + word.confidence * lettersIn([word]), 0);
  return { lines: kept, confidence: sum / letters, letters, lost };
}

/** A grey picture as a file recognition can read. */
const pictureFile = ({ width, height, data }) =>
  Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), data]);

/** The picture turned clockwise by quarters, at `1/step` of its size. */
export function turned({ width, height, data }, quarters, step = 1) {
  const [w, h] = [Math.floor(width / step), Math.floor(height / step)];
  const isLying = quarters % 2 === 1;
  const out = { width: isLying ? h : w, height: isLying ? w : h, data: Buffer.alloc(w * h) };
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [toX, toY] =
        quarters === 1
          ? [h - 1 - y, x]
          : quarters === 2
            ? [w - 1 - x, h - 1 - y]
            : quarters === 3
              ? [y, w - 1 - x]
              : [x, y];
      let sum = 0;
      for (let row = 0; row < step; row += 1) {
        for (let column = 0; column < step; column += 1) {
          sum += data[(y * step + row) * width + x * step + column];
        }
      }
      out.data[toY * out.width + toX] = sum / (step * step);
    }
  }
  return out;
}

/** A box of the turned picture in the picture as it was. */
export function turnedBack({ x0, y0, x1, y1 }, quarters, { width, height }) {
  if (quarters === 1) return { x0: y0, y0: height - x1, x1: y1, y1: height - x0 };
  if (quarters === 2) return { x0: width - x1, y0: height - y1, x1: width - x0, y1: height - y0 };
  if (quarters === 3) return { x0: width - y1, y0: x0, x1: width - y0, y1: x1 };
  return { x0, y0, x1, y1 };
}

/** @returns {(box: Object) => number[]} From pixels of the picture to points of the page. */
function placesOn(module, page, { width, height }) {
  return ({ x0, y0, x1, y1 }) => {
    const at = module.wasmExports.malloc(16);
    try {
      const point = (x, y) => {
        module._FPDF_DeviceToPage(
          page.pageIdx,
          0,
          0,
          width,
          height,
          0,
          Math.round(x),
          Math.round(y),
          at,
          at + 8
        );
        return new Float64Array(module.HEAPU8.slice(at, at + 16).buffer);
      };
      const [[left, top], [right, bottom]] = [point(x0, y0), point(x1, y1)];
      return [
        Math.min(left, right),
        Math.min(top, bottom),
        Math.max(left, right),
        Math.max(top, bottom)
      ];
    } finally {
      module.wasmExports.free(at);
    }
  };
}

/** The rows of a picture from `y0` to `y1`. */
const rowsOf = ({ width, data }, y0, y1) => ({
  width,
  height: y1 - y0,
  data: data.subarray(y0 * width, y1 * width)
});

/** The rows that show a strip of an upright page. */
function rowsBetween({ bottom, top }, { width, height }, placeOf) {
  const [, low, , high] = placeOf({ x0: 0, y0: 0, x1: width, y1: height });
  const rowAt = y => Math.round((height * (high - y)) / (high - low));
  return [Math.max(0, rowAt(top)), Math.min(height, rowAt(bottom))];
}

const isMapLike = ({ pieces, letters }) => pieces >= MAP_PIECES && letters < MAP_LETTERS * pieces;

const twice = ({ x0, y0, x1, y1 }) => ({ x0: 2 * x0, y0: 2 * y0, x1: 2 * x1, y1: 2 * y1 });

/** What a recognition reads. It ends with an error when the recognition was closed meanwhile. */
async function readWith(recognition, picture, options) {
  const found = await recognition?.read(pictureFile(picture), options);
  if (!found) throw new Error('Stopped');
  return found.lines;
}

/** One line of text, cut out of a page. */
async function lineIn(recognition, cut) {
  const lines = await readWith(recognition, cut, { isLine: true });
  const words = lines.flatMap(line => line.words || []);
  return {
    text: words.map(({ text }) => text).join(' '),
    confidence: words.length ? Math.min(...words.map(({ confidence }) => confidence)) : 0
  };
}

/**
 * Words that would be left out, and those of a heading nobody was sure of, are read once more. What
 * two readings agree on is said, and is no reason for a person to look.
 *
 * @param {Object} good - From `goodWords`.
 * @param {Object[]} texts - The lines it was made from.
 */
async function withSecondLook(good, texts, picture, readers) {
  let left = MOST_AGAIN;
  const again = async word => (left-- > 0 ? readWordAgain(word, picture, readers) : null);
  const found = new Map();
  for (const word of good.lost.words) {
    const right = await again(word);
    if (right) found.set(word.source, { ...word.source, ...right, isSure: true });
  }
  const better = found.size
    ? goodWords(texts.map(line => ({ ...line, words: line.words.map(w => found.get(w) || w) })))
    : good;
  for (const word of unsureInHeadings((better || good).lines)) {
    Object.assign(word, await again(word));
  }
  return better || good;
}

/** One recognition, which reads one page after the other in one language at a time. */
function createRecogniser({ start, languageDir, checkers }) {
  let recognition = null;
  let language = null;
  let isStopped = false;
  /** How the last sheet that lay on its side was turned. The next one mostly lies the same way. */
  let turnBefore = 0;

  async function use(wanted) {
    if (language === wanted) return;
    await recognition?.close();
    recognition = null;
    language = null;
    // With two languages at once "ü" and "ö" come out as "ii" and "d".
    const started = await start({ languages: [wanted], languageDir });
    if (isStopped) {
      await started.close();
      throw new Error('Stopped');
    }
    recognition = started;
    language = wanted;
  }

  const linesIn = picture => readWith(recognition, picture);

  /**
   * A map is looked at in half its size first, which takes a quarter of the time. What is a picture
   * then is not read again; the rest of the sheet is, with all its pixels.
   */
  async function readMap(picture, ink, look) {
    const small = look || (await linesIn(turned(picture, 0, 2)));
    const isUpright = wordLettersIn(small) >= LEAST_TURNED;
    const lines = small.map(line => ({
      ...line,
      words: (line.words || []).map(word => ({ ...word, bbox: twice(word.bbox) }))
    }));
    const { groups, pictures, lines: texts } = withoutPictures(lines, picture);
    if (!groups) return { lines: await linesIn(picture), pictures, isUpright };
    const keep = texts.flatMap(({ words }) => words.map(({ bbox }) => bbox));
    const rest = withoutSquares(picture, squaresToSkip(groups, ink.squares), SQUARE, keep);
    return { lines: outside(await linesIn(rest), groups), pictures, isUpright };
  }

  /**
   * The words of a page, with a second look at what is often wrong.
   *
   * @param {Object} picture
   * @param {boolean} isMap
   * @param {Object} [options]
   * @param {Object[]} [options.look] - The lines in half the size, when they were read already.
   * @param {(isUpright: boolean) => void} [options.tell] - Whether the first look at a map found words.
   */
  async function readPicture(picture, isMap, { look, tell = () => {} } = {}) {
    const {
      lines,
      pictures: known,
      isUpright = false
    } = isMap
      ? await readMap(picture, inkPieces(picture, SQUARE), look)
      : { lines: await linesIn(picture), pictures: [] };
    tell(isUpright);
    const other = language === 'eng' ? 'deu' : 'eng';
    const readers = {
      own: cut => lineIn(recognition, cut),
      other: async cut => lineIn(await checkers(other), cut),
      // Only the English data know this sign.
      signs: language === 'eng' ? null : async cut => lineIn(await checkers('eng'), cut)
    };
    const checked = await checkLines(lines, picture, readers);
    const { lines: texts, pictures: found } = withoutPictures(checked, picture);
    const pictures = [...known, ...found];
    // The numbers on a map are part of its picture.
    const first = goodWords(texts, known.length > 0);
    if (!first) return null;
    const good = isMap ? first : await withSecondLook(first, texts, picture, readers);
    const { lost, lines: own } = good;
    const unsureNumbers =
      texts.flatMap(({ words }) => words.filter(word => word.isUnsure)).length +
      (isMap ? 0 : lost.numbers.length + brokenNumbers(own));
    const isTextUnsure = !isMap && (lost.words.length > 0 || unsureInHeadings(own).length > 0);
    return { ...good, pictures, unsureNumbers, isTextUnsure };
  }

  /**
   * A sheet that was laid on the scanner sideways or upside down. The small numbers of a large table
   * cannot be read in the small picture, but its headings show which way it lies.
   */
  async function readTurned(picture, isMap, ways = [1, 3, 2]) {
    const tried = [];
    let best = null;
    for (const quarters of ways) {
      const lines = await linesIn(turned(picture, quarters, 2));
      const words = wordLettersIn(lines);
      tried.push({ quarters, lines, words });
      const good = goodWords(lines);
      if (good && good.letters > (best?.letters || 0))
        best = { quarters, lines, letters: good.letters };
      if (good?.confidence > WELL_READ) break;
      // A page that lies the wrong way has hardly a sure word.
      if (words >= MANY_LETTERS) {
        best = { quarters, lines };
        break;
      }
    }
    if (!best) {
      const [first, second] = tried.sort((one, other) => other.words - one.words);
      if (first.words >= LEAST_TURNED && first.words >= 3 * (second?.words ?? 0)) best = first;
    }
    if (!best) return null;
    const good = await readPicture(turned(picture, best.quarters), isMap, { look: best.lines });
    return good && { ...good, quarters: best.quarters };
  }

  /** A sheet whose lines run up or down. It is not read as it lies first: that takes the longest. */
  async function readLying(picture) {
    const isRead = good => good?.letters >= FEW_LETTERS && good.confidence > WELL_READ;
    if (turnBefore) {
      const good = await readPicture(turned(picture, turnBefore), false);
      if (isRead(good)) return { ...good, quarters: turnBefore };
    }
    const good = await readTurned(picture, false, [1, 3]);
    if (!isRead(good)) return null;
    turnBefore = good.quarters;
    return good;
  }

  /** Whether a photo has words at all. In half the size that takes a quarter of the time. */
  const hasWords = async picture =>
    wordLettersIn(await linesIn(turned(picture, 0, 2))) >= LEAST_LETTERS;

  return {
    /** @returns {Promise<{ good: Object|null, language: string }>} `language`: the one it was read in. */
    async read(drawn, wanted, isStrip) {
      await use(wanted);
      const picture = withoutRules(withoutGrain(drawn));
      const isMap = !isStrip && isMapLike(inkPieces(picture, SQUARE));
      const { lines: way, isPhoto } = isStrip || isMap ? {} : layOf(picture);
      if (isPhoto && !(await hasWords(picture))) return { good: null, language };
      const look = isMap ? await linesIn(turned(picture, 0, 2)) : undefined;
      // A map without words in the first look can lie on its side. The other ways are looked at before
      // all of it is read as it lies, which takes the longest.
      const lying =
        isMap && wordLettersIn(look) < LEAST_TURNED ? await readTurned(picture, true) : undefined;
      if (lying?.letters >= FEW_LETTERS) return { good: lying, language };
      let isUpright = false;
      const readUpright = async () =>
        isStrip
          ? goodWords(await linesIn(picture))
          : readPicture(picture, isMap, { look, tell: found => (isUpright = found) });
      let isLying = way === 'lying';
      let good = isLying ? await readLying(picture) : null;
      if (!good) {
        isLying = false;
        good = await readUpright();
      }
      if (good) {
        const found = mainLanguage(
          good.lines.map(({ words }) => words.map(({ text }) => text).join(' ')).join('\n')
        );
        const better = { en: 'eng', de: 'deu' }[found];
        // The names on a map are the same in every language.
        if (better && better !== language && !isMap) {
          await use(better);
          good = (await (isLying ? readLying(picture) : readUpright())) || good;
        }
      }
      // The scraps of a sheet that lies on its side look like a picture with a few words.
      if (
        !isStrip &&
        !isLying &&
        !isUpright &&
        (!good || (good.pictures?.length && good.letters < FEW_LETTERS))
      ) {
        // Lines that run from side to side can only be upside down.
        const other =
          lying === undefined
            ? await readTurned(picture, isMap, way === 'upright' ? [2] : undefined)
            : lying;
        if (other && other.letters > 2 * (good?.letters ?? 0)) good = other;
      }
      return { good, language };
    },
    /** Ends a page that is being read, too: what waits for its recognition gets no answer. */
    async close() {
      isStopped = true;
      const last = recognition;
      recognition = null;
      language = null;
      await last?.close();
    }
  };
}

/** The answer of `work`, or `late` when it takes longer. */
async function within(ms, work, late) {
  if (!Number.isFinite(ms)) return work;
  let timer;
  const end = new Promise(resolve => (timer = setTimeout(resolve, Math.max(0, ms), late)));
  try {
    return await Promise.race([work, end]);
  } finally {
    clearTimeout(timer);
  }
}

const LATE = Symbol('late');

/**
 * @param {Object} [options]
 * @param {number} [options.budgetMs] - Time for all pages of the file. Pages after it are not read
 *   and stay on the list of a person; the file is repaired all the same.
 * @param {number} [options.pageMs] - Time for one page. It is not read when it takes longer.
 * @param {string} [options.languageDir] - Where the language files are put together.
 * @param {number} [options.atOnce] - So many pages are read side by side when `readScan` is asked for
 *   the next before the last is done. Each takes a processor and some hundred MB. The words found are
 *   the same as one after the other.
 * @param {() => boolean} [options.hasRoom] - Asked before a further recognition starts.
 * @param {Function} [options.start] - Tests
 * @returns {{ readScan: Function, close: () => Promise<void>, stats: { read: number, empty: number,
 *   skipped: number, stopped: number, failed: number, error: string|null } }} `close` it when the file is done.
 */
export function createScanReader({
  budgetMs = Infinity,
  pageMs = LONGEST_PAGE,
  languageDir,
  atOnce = 1,
  hasRoom = () => true,
  start = startRecognition
} = {}) {
  const stats = { read: 0, empty: 0, skipped: 0, stopped: 0, failed: 0, error: null };
  /** Pages of which a strip was read. When the rest follows, it is still one page. */
  const inPart = new Set();
  const recognisers = [];
  /** For second looks: one for each language, shared by all. */
  const checking = new Map();
  const free = [];
  const waiting = [];
  let opened = null;
  let spent = 0;
  let busy = 0;
  let since = 0;
  /** The language of the page before, once it is read. The next page starts with it. */
  let languageBefore = null;
  let languageOfFirst = null;
  let lastLanguage = null;

  /** A page that was given up may still ask for one. */
  let isClosed = false;
  async function checkers(language) {
    if (isClosed) throw new Error('Stopped');
    if (!checking.has(language))
      checking.set(language, start({ languages: [language], languageDir }));
    return checking.get(language);
  }

  function addRecogniser() {
    const recogniser = createRecogniser({ start, languageDir, checkers });
    recognisers.push(recogniser);
    return recogniser;
  }

  async function take() {
    if (free.length) return free.pop();
    if (!recognisers.length || (recognisers.length < atOnce && hasRoom())) return addRecogniser();
    return new Promise(resolve => waiting.push(resolve));
  }

  function giveBack(recogniser) {
    const next = waiting.shift();
    if (next) next(recogniser);
    else free.push(recogniser);
  }

  const spentUntilNow = () => spent + (busy ? performance.now() - since : 0);

  /** Nothing else ends a recognition than to end its thread. */
  async function replace(recogniser) {
    recognisers.splice(recognisers.indexOf(recogniser), 1);
    await recogniser.close().catch(() => {});
    return addRecogniser();
  }

  function documentOf(bytes) {
    if (opened?.bytes !== bytes) {
      const last = opened?.loaded;
      const loaded = (async () => {
        (await last?.catch(() => null))?.document.destroy();
        const library = await usePdfium();
        const document = await library.loadDocument(new Uint8Array(bytes));
        return { document, module: library.module };
      })();
      opened = { bytes, loaded };
    }
    return opened.loaded;
  }

  async function draw(page) {
    const { originalWidth, originalHeight } = page.getOriginalSize();
    return page.render({
      scale: Math.min(
        OCR_DPI / 72,
        MAX_WIDTH / originalWidth,
        LONGEST_SIDE / Math.max(originalWidth, originalHeight)
      ),
      colorSpace: 'Gray',
      render: 'bitmap'
    });
  }

  async function readIn({ page: index, bytes, part }, language) {
    let recogniser = await take();
    let page = null;
    try {
      const { document, module } = await documentOf(bytes);
      page = document.getPage(index);
      const picture = await draw(page);
      const placeOf = placesOn(module, page, picture);
      const [from, to] = part ? rowsBetween(part, picture, placeOf) : [0, picture.height];
      const reading = recogniser.read(
        part ? rowsOf(picture, from, to) : picture,
        language,
        Boolean(part)
      );
      reading.catch(() => {});
      const answer = await within(Math.min(pageMs, budgetMs - spentUntilNow()), reading, LATE);
      if (answer === LATE) {
        recogniser = await replace(recogniser);
        return { found: null, language, isLate: true };
      }
      const { good, language: used } = answer;
      if (!good) return { found: null, language: used };
      const { quarters = 0 } = good;
      const rotation = module._FPDFPage_GetRotation(page.pageIdx);
      const boxOf = bbox => {
        const { x0, y0, x1, y1 } = turnedBack(bbox, quarters, picture);
        return placeOf({ x0, y0: y0 + from, x1, y1: y1 + from });
      };
      const found = {
        turn: (rotation + quarters) % 4,
        confidence: Math.round(good.confidence),
        ...(good.pictures?.length ? { pictures: good.pictures.map(boxOf) } : {}),
        ...(good.unsureNumbers ? { unsureNumbers: good.unsureNumbers } : {}),
        ...(good.isTextUnsure ? { isTextUnsure: true } : {}),
        lines: good.lines.map(({ words }) => ({
          words: words.map(({ text, confidence, bbox }) => ({
            text,
            confidence: Math.round(confidence),
            box: boxOf(bbox)
          }))
        }))
      };
      return { found, language: used };
    } finally {
      // An open page keeps its picture unpacked: 26 MB for a coloured A4 scan.
      page?.close();
      giveBack(recogniser);
    }
  }

  /**
   * Pages follow each other in one language, so a page starts with that of the page before. While
   * that is still read, the last language that is known is a guess; where it was wrong, the page is
   * read again.
   */
  async function read(request, before) {
    const first = /^en/i.test(request.language || '') ? 'eng' : 'deu';
    await languageOfFirst;
    const guess = lastLanguage ?? first;
    const result = await readIn(request, guess);
    const right = (await before) ?? first;
    return right === guess || result.isLate ? result : readIn(request, right);
  }

  return {
    stats,
    /**
     * @param {Object} request - `{ page, bytes, language }`, and `part: { bottom, top }` in points to
     *   read only a strip of an upright page.
     */
    async readScan(request) {
      const { page, part } = request;
      if (spentUntilNow() >= budgetMs || stats.failed) {
        if (!part) stats.skipped += 1;
        return null;
      }
      if (!busy) since = performance.now();
      busy += 1;
      const before = languageBefore;
      let tell;
      languageBefore = new Promise(resolve => (tell = resolve));
      try {
        const reading = read(request, before);
        languageOfFirst ??= languageBefore;
        const { found, language, isLate } = await reading;
        lastLanguage = language;
        tell(language);
        if (found) {
          if (!inPart.delete(page)) stats.read += 1;
          if (part) inPart.add(page);
        } else if (isLate) stats.stopped += 1;
        else if (!part) stats.empty += 1;
        return found;
      } catch (error) {
        // Without recognition the file is still repaired; its scans wait for a person.
        tell(before);
        stats.failed += 1;
        stats.error = error?.name || 'Error';
        return null;
      } finally {
        busy -= 1;
        if (!busy) spent += performance.now() - since;
      }
    },
    async close() {
      isClosed = true;
      const last = opened?.loaded;
      opened = null;
      (await last?.catch(() => null))?.document.destroy();
      const used = [...checking.values()].map(async started => (await started).close());
      checking.clear();
      await Promise.allSettled(used);
      await Promise.all(recognisers.splice(0).map(recogniser => recogniser.close()));
      free.length = 0;
    }
  };
}
