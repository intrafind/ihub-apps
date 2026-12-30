// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { knowledgeProblem } from '../../toIhub.js';
import { fileName, namesOfExtract, STORED } from './knowledgeIndex.js';
import { baseName, inFileName, isText, settleKeys } from './values.js';

/**
 * The files of a knowledge base: the original, or the text Open WebUI read from it.
 *
 * @module shared/switchover/readers/openWebUi/knowledgeFiles
 */

const isSameText = (files, one, other) =>
  files.text(one).replace(/\r\n/g, '\n').trim() === files.text(other).replace(/\r\n/g, '\n').trim();

/** The original of a file: `<id>_<name>` as Open WebUI stores it, or a file of that name. */
function findOriginal(context, id, name, baseId) {
  const { files, used } = context;
  const free = files.paths.filter(path => !used.has(path) || context.knowledgeFiles?.has(path));
  const byId = isText(id) && id.length >= 8 && free.find(path => baseName(path).startsWith(id));
  if (byId) return byId;
  const elsewhere = new Set([...context.folders.values()].flat());
  const own = context.folders.get(baseId) || [];
  const named = free.filter(path => [name, inFileName(name)].includes(baseName(path)));
  const loose = named.filter(path => !elsewhere.has(path) && !inUnplacedZip(context, path));
  const mine = named.filter(path => own.includes(path));
  // `notes.txt` in a ZIP is the text Open WebUI read; the same name outside is the file itself.
  if (mine.length > 0 && !(loose.length === 1 && /\.zip\//i.test(mine[0]))) return mine[0];
  return loose.length === 1 ? loose[0] : undefined;
}

const inUnplacedZip = (context, path) =>
  context.unplaced.archives.some(({ paths }) => paths.includes(path));

/**
 * The original of a text from a ZIP when no list gives its ID: the one stored
 * file of that name. Of several, the one with the same text.
 */
function originalOfExtract(context, extract, baseId) {
  const { files } = context;
  const names = namesOfExtract(extract);
  const found = files.paths.filter(path => {
    const id = STORED.exec(baseName(path))?.[1];
    if (!id || !names.includes(baseName(path).slice(id.length + 1))) return false;
    const holders = context.basesOfFile(id);
    return holders.length === 0 || holders.some(base => base.id === baseId);
  });
  if (found.length < 2) return found[0];
  const same = found.filter(path => isSameText(files, path, extract));
  return same.length === 1 ? same[0] : undefined;
}

const TEXT_ONLY = say`Open WebUI exports the text it read from a file, not the file. Tables, layout and pictures can be missing. Replace it with the original where that matters.`;

/** A `.txt` that Open WebUI made: `guide.docx.txt`. */
const isExtract = path => /\.[a-z0-9]{2,5}\.txt$/i.test(path);

const asFile = path => ({
  name: baseName(path),
  path,
  ...(isExtract(path) && { why: TEXT_ONLY })
});

/** The original, or the text Open WebUI read from it when iHub cannot read the original. */
function best(context, original, name, text) {
  const problem =
    text && original !== text.path && knowledgeProblem(name, context.files.bytes(original));
  if (!problem) return { ...asFile(original), name };
  context.replaced ??= new Map();
  context.replaced.set(original, problem);
  return {
    ...text,
    why: say`This is the text Open WebUI read from the file, because iHub cannot use the original: ${problem}`
  };
}

/** One known file, from the best copy there is: original, text in a record, text in a ZIP. */
export function locate(context, { id, name, content, contentAt, baseId }) {
  const inZip = (context.folders.get(baseId) || []).find(path =>
    [`${name}.txt`, ...(/\.txt$/i.test(name) ? [name] : [])].includes(baseName(path))
  );
  let text;
  if (isText(content)) {
    text = {
      name: /\.txt$/i.test(name) ? name : `${name}.txt`,
      text: content,
      textAt: contentAt,
      why: TEXT_ONLY
    };
  } else if (inZip) text = asFile(inZip);
  const original =
    findOriginal(context, id, name, baseId) ||
    (inZip && !isText(id) && originalOfExtract(context, inZip, baseId));
  if (original) return best(context, original, name, text);
  if (text) return text;
  const elsewhere = context.unplaced.archives.filter(({ paths }) =>
    paths.some(path => namesOfExtract(path).includes(name))
  );
  if (elsewhere.length === 0) return { name, missing: true };
  return {
    name,
    missing: true,
    why: say`A file of this name is in ${elsewhere.map(({ path }) => path).join(', ')}, but nothing tells which knowledge base that ZIP file belongs to. ${NAME_IT}`
  };
}

export const NAME_IT = say`Give it the name of the knowledge base and import again.`;

/** The files of a knowledge base, or `null` when nothing says what is in it. */
export function filesOf(context, base) {
  if (!base) return null;
  const folder = context.folders.get(base.id) || [];
  const listed = (base.listed || []).map(entry =>
    locate(context, {
      id: entry.file.id,
      name: fileName(entry.file),
      content: entry.file.data?.content,
      contentAt: { path: entry.path, at: `${entry.at}/data/content` },
      baseId: base.id
    })
  );
  const names = new Set((base.listed || []).map(entry => fileName(entry.file)));
  const more = folder
    .filter(path => !namesOfExtract(path).some(name => names.has(name)))
    .map(path => {
      const original = originalOfExtract(context, path, base.id);
      if (!original) return asFile(path);
      const name = baseName(original).replace(STORED, '');
      return best(context, original, name, { ...asFile(path), why: TEXT_ONLY });
    });
  const all = [...listed, ...more];
  return all.length > 0 ? all : null;
}

/**
 * Hand a file to the assistant. Several assistants can use one file, and each
 * gets its own copy in iHub, so every copy after the first is entered under
 * the name of its assistant: its fate can differ.
 */
export function attach(context, assistant, found, what, reference, inPrompt) {
  const { files, ledger } = context;
  const index = assistant.files.length;
  const claim = { assistant: assistant.key, slot: `file:${index}`, what };
  const named = reference
    ? ledger.claim(reference.path, reference.at, { ...claim, reference: true })
    : null;
  if (found.missing) {
    const why = found.why || MISSING_FILE;
    assistant.files.push({ name: found.name, why, inPrompt });
    if (!named) ledger.note({ assistant: assistant.key, what, why });
    return;
  }
  const bytes = found.path ? files.bytes(found.path) : new TextEncoder().encode(found.text);
  assistant.files.push({ name: found.name, bytes, inPrompt, ...(found.why && { why: found.why }) });
  let entered = found.path || `${found.textAt.path}${found.textAt.at}`;
  if (found.path && !ledger.has(found.path)) {
    ledger.addFile(found.path, bytes);
    context.used.add(found.path);
    context.knowledgeFiles ??= new Set();
    context.knowledgeFiles.add(found.path);
    ledger.claim(found.path, '', claim);
    return;
  }
  if (!found.path && ledger.claim(found.textAt.path, found.textAt.at, claim)) return;
  entered = `${entered} (copy for ${assistant.key})`;
  for (let n = 2; ledger.has(entered); n += 1) entered = `${entered} ${n}`;
  ledger.addFile(entered, bytes);
  ledger.claim(entered, '', claim);
}

const MISSING_FILE = say`The export names this file but does not contain it. Download it in Open WebUI (Workspace → Knowledge) and add it to the project of this app.`;

export const NO_DESCRIPTION = say`The import does not take it over. If iHub now has a project with these files, you can add it there.`;

const FILE_FACTS = [
  'id',
  'user_id',
  'hash',
  'created_at',
  'updated_at',
  'has_original',
  'directory_id',
  'path',
  'user',
  'url',
  'itemId',
  'status',
  'size',
  'error',
  'type',
  'collection_name',
  'legacy',
  'access_control',
  'access_grants'
];

/** Bookkeeping of one uploaded file, wherever its record stands. */
export function settleFileRecord(ledger, path, at, assistant) {
  settleKeys(ledger, path, at, assistant, say`Bookkeeping of a knowledge file`, FILE_FACTS);
  settleKeys(ledger, path, `${at}/data`, assistant, say`Bookkeeping of a knowledge file`, [
    'status'
  ]);
  settleKeys(ledger, path, `${at}/meta`, assistant, say`Bookkeeping of a knowledge file`, [
    'name',
    'content_type',
    'size',
    'file_hash',
    'collection_name'
  ]);
}
