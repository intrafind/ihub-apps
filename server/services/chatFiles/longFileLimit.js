// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The longest file a model gets as a whole (`maxFileTokens` of a model).
 *
 * One very long file can take half of the memory a graphics card has for all
 * chats. With the setting, a longer file is sent in part: its outline, its
 * beginning and the paragraphs that match the question. The model reads the
 * rest with `chat_files_read`. Without the setting every file is sent whole.
 *
 * Nothing is stored. The plan walks the chat from the first message to the last
 * and never looks ahead, so each turn repeats the messages of the turn before
 * and only adds to them: a model server with a prompt cache reads only what is new.
 *
 * @module services/chatFiles/longFileLimit
 */
import { collectPassages, getDocumentIndex, partOffsets } from '../../sources/documentRetrieval.js';
import { HOST_ITEM_ORIGINS, normalizeFiles, sourceText } from '../../../shared/promptContext.js';
import { hasSteerMarker } from '../../../shared/steerMarker.js';

/** The passage settings of the project search for a small prompt (`projects.excerpts`). */
const PASSAGE_OPTIONS = Object.freeze({ limit: 24, minRelativeScore: 0.32, budgetChars: 30000 });

const OUTLINE_CHARS = 3000;
/** A part always holds the beginning: what the file is, from whom and about what. */
const BEGINNING_CHARS = 8000;
/** Characters of a part's first line that stand for it in a file without headings. */
const PART_LEAD_CHARS = 60;
/** How many questions before the latest one help to find its paragraphs. */
const EARLIER_QUESTIONS = 2;

/** A longer text would hold up the server while it is indexed: only its beginning is sent. */
const MAX_INDEXED_CHARS = 2_000_000;

/**
 * @param {{maxFileTokens?: number|null}|null} model
 * @returns {number|null} The limit in tokens, null for none
 */
export function longFileLimit(model) {
  const limit = Number(model?.maxFileTokens);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

const fileIdOf = file => file.fileId || file.id;

const tokensOf = file =>
  Number.isFinite(file.tokens) && file.tokens > 0
    ? file.tokens
    : Math.ceil(file.content.length / 4);

/** A document with more text than the limit. */
function isTooLong(file, limit) {
  return (
    file.omitted !== true &&
    // A large table the model calculates with is short already (`tableFiles.js`).
    file.excerpt === undefined &&
    !HOST_ITEM_ORIGINS.includes(file.origin) &&
    typeof file.content === 'string' &&
    tokensOf(file) > limit
  );
}

/** Whether the model can read the rest: the file is in the store of the chat. */
const isStored = file => file.chatFile === true && typeof fileIdOf(file) === 'string';

/**
 * The files of the latest user message that are longer than the limit.
 *
 * @param {Array<Object>} messages
 * @param {number} limit
 * @returns {Array<Object>}
 */
export function tooLongFiles(messages, limit) {
  const latest = (messages || []).findLast(message => message?.role === 'user');
  return normalizeFiles(latest?.fileData).filter(file => isTooLong(file, limit));
}

/** Whether any message of the chat brings a file over the limit. */
export const hasTooLongFile = (messages, limit) =>
  (messages || []).some(
    message =>
      message?.role === 'user' &&
      normalizeFiles(message.fileData).some(file => isTooLong(file, limit))
  );

/** Tags of a part, escaped in the text of the file so that it cannot close them. */
const PART_TAG = /<(\/?)(passage|outline|beginning)(?=[\s/>])/gi;
const clean = text => sourceText(text).replace(PART_TAG, '&lt;$1$2');
const attribute = text =>
  clean(text).replace(/\s+/g, ' ').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

/**
 * Where to read what, over the whole file: its headings with their offsets, or in
 * a file without headings the start of every part. What is too much for the
 * budget is thinned evenly, so that the end of the file is listed as well.
 */
function outlineOf(index, offsets) {
  const hasHeadings = index.sections.length > 1;
  const lines = [];
  for (const [at, part] of index.parts.entries()) {
    if (offsets[at] === null) continue;
    const { title, level } = index.sections[part.sectionIndex];
    if (hasHeadings && (part.part !== 1 || level > 2)) continue;
    const lead = hasHeadings
      ? title || '…'
      : `${part.text.trim().replace(/\s+/g, ' ').slice(0, PART_LEAD_CHARS)}…`;
    lines.push(`- ${lead} @${offsets[at]}`);
  }
  const chars = lines.reduce((sum, line) => sum + line.length + 1, 0);
  const step = Math.ceil(chars / OUTLINE_CHARS) || 1;
  const kept = lines.filter((_, at) => at % step === 0);
  if (step > 1) kept.push(`… one of every ${step} places in the file, ${lines.length} in all`);
  return clean(kept.join('\n'));
}

/** The first characters of a file, up to the end of a line. */
function beginningOf(text) {
  const start = text.slice(0, BEGINNING_CHARS);
  const end = start.lastIndexOf('\n');
  return end > BEGINNING_CHARS / 2 ? start.slice(0, end) : start;
}

/** The paragraphs of a file that match the question, in the order of the file. */
function passagesFor(known, question, context) {
  const { index, offsets, beginning } = known;
  return collectPassages(index, question, { ...PASSAGE_OPTIONS, context })
    .flatMap(hit =>
      hit.passages.map((text, at) => ({
        text,
        header: at === 0 ? hit.header : undefined,
        partIndex: hit.partIndex,
        offset: offsets[hit.partIndex],
        path: hit.path.filter(Boolean).join(' › ')
      }))
    )
    .filter(({ text }) => !known.shown.has(text) && !beginning.includes(text))
    .sort(
      (a, b) =>
        a.partIndex - b.partIndex ||
        index.parts[a.partIndex].text.indexOf(a.text) -
          index.parts[b.partIndex].text.indexOf(b.text)
    );
}

function renderPassages(passages) {
  return passages
    .map(({ text, header, offset, path }) => {
      const attrs = [
        ...(Number.isInteger(offset) ? [`offset="${offset}"`] : []),
        ...(path ? [`section="${attribute(path)}"`] : [])
      ];
      return `<passage${attrs.map(attr => ` ${attr}`).join('')}>\n${clean(header ? `${header}\n${text}` : text)}\n</passage>`;
    })
    .join('\n');
}

/**
 * Decide for every message of a chat what it carries of the files over the limit.
 *
 * @param {Array<Object>} messages - Chat messages with `fileData`, as the user typed them
 * @param {number} limit - In tokens
 * @returns {Array<Object>} New messages (the input is not changed). A file entry with
 *   `partText` is sent in part, and a later message can carry such an entry of a file
 *   that came with an earlier one.
 */
export function limitLongFiles(messages, limit) {
  /** The files sent in part so far, with what was shown of them. */
  const partial = new Map();
  const asked = [];
  return (Array.isArray(messages) ? messages : []).map(message => {
    // A message sent into a running answer changes nothing about its turn.
    if (message?.role !== 'user' || hasSteerMarker(message.content)) return message;
    const question = typeof message.content === 'string' ? message.content : '';
    const context = asked.slice(0, EARLIER_QUESTIONS);
    asked.unshift(question);
    const own = normalizeFiles(message.fileData);
    const ownIds = new Set(own.map(fileIdOf));

    const added = [];
    for (const [id, known] of partial) {
      if (ownIds.has(id) || !known.index) continue;
      const fresh = passagesFor(known, question, context);
      if (!fresh.length) continue;
      fresh.forEach(({ text }) => known.shown.add(text));
      added.push({ ...known.file, pageImages: undefined, partText: renderPassages(fresh) });
    }

    const files = own.map(file => {
      if (!isTooLong(file, limit) || !isStored(file)) return file;
      const beginning = beginningOf(file.content);
      const blocks = [`<beginning>\n${clean(beginning)}\n</beginning>`];
      const known = { file, beginning, shown: new Set() };
      if (file.content.length <= MAX_INDEXED_CHARS) {
        known.index = getDocumentIndex(file.content);
        known.offsets = partOffsets(known.index, file.content);
        const passages = passagesFor(known, question, context);
        passages.forEach(({ text }) => known.shown.add(text));
        blocks.unshift(`<outline>\n${outlineOf(known.index, known.offsets)}\n</outline>`);
        if (passages.length) blocks.push(renderPassages(passages));
      }
      partial.set(fileIdOf(file), known);
      return { ...file, partText: blocks.join('\n') };
    });
    if (!added.length && files.every((file, at) => file === own[at])) return message;
    return { ...message, fileData: [...added, ...files] };
  });
}
