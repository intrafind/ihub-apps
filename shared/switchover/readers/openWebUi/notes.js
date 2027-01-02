// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { plainText, pointer } from '../../ledger.js';
import { savedName } from '../support.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { attach } from './knowledgeFiles.js';
import {
  baseName,
  firstText,
  inFileName,
  isObject,
  isText,
  listOf,
  lost,
  settleKeys
} from './values.js';

/**
 * Notes. An assistant can use a note as knowledge, and names it by ID. The
 * text is in the answers of the API (`notes.json` or one file per note) or in
 * the `.md` or `.txt` file people download, which is named after the title.
 *
 * @module shared/switchover/readers/openWebUi/notes
 */

export const isNoteEntry = entry => entry?.type === 'note';

/** The text of a note and where it stands, or `null`. */
function textOf(note, { path, at }) {
  for (const [key, extension] of [
    ['md', '.md'],
    ['html', '.html']
  ]) {
    const text = note?.data?.content?.[key];
    if (isText(text)) {
      return { text, extension, textAt: { path, at: `${at}/data/content/${key}` } };
    }
  }
  return null;
}

/**
 * The download of a note: people get it under its title. Several assistants
 * can use one note, but two notes of one title have a file each.
 */
function downloadOf(context, id, title) {
  const { files, used } = context;
  if (!isText(title)) return undefined;
  context.noteFiles ??= new Map();
  const known = context.noteFiles.get(id);
  if (known) return known;
  const names = ['.md', '.txt'].map(ending => savedName(inFileName(title) + ending));
  const found = files.paths.find(
    path => !used.has(path) && names.includes(savedName(baseName(path)))
  );
  if (found) context.noteFiles.set(id, found);
  return found;
}

const plainOf = text => plainText(text).replace(/\r\n/g, '\n').trim();

/** A name for the file: a title can hold a slash, a file name cannot. */
const fileNameOf = (title, extension) => title.replace(/[\\/]+/g, '-') + extension;

export function readNoteEntry(context, assistant, entry, { path, here, nameAt, name, inPrompt }) {
  const { files } = context;
  const what = say`Note ${name}`;
  const record = context.of('note').find(({ value }) => value.id === entry.id);
  // The note itself first: the entry can hold the text of the day it was added.
  const inRecord = record && textOf(record.value, record);
  const inEntry = textOf(entry, { path, at: here });
  const title = firstText(record?.value.title, entry.title, entry.name);
  const download = downloadOf(context, entry.id, title);
  const best = inRecord || inEntry;
  const reference = { path, at: nameAt };
  const why = say`The app gets the text of the note as a file. Later changes of the note do not reach it.`;
  let used = '';
  if (best) {
    used = best.text;
    const { text, textAt, extension } = best;
    const found = { name: fileNameOf(title || plainText(entry.id), extension), text, textAt, why };
    attach(context, assistant, found, what, reference, inPrompt);
  } else if (download) {
    used = files.text(download);
    const found = { name: baseName(download), path: download, why };
    attach(context, assistant, found, what, reference, inPrompt);
  } else {
    const missing = record
      ? say`The note is in the upload, but without any text.`
      : say`The upload only names this note. The export buttons leave notes out. Open it under Notes in Open WebUI and download it as Markdown, or save the answer of /api/v1/notes/{id}. Add that file here, with its name unchanged, and import again.`;
    attach(context, assistant, { name, missing: true, why: missing }, what, reference, inPrompt);
  }
  if (best && download) settleDownload(context, download, what, best, assistant.key);
  if (record) {
    record.isUsed = true;
    settleNote(context, record.path, record.at, record.value, { assistant: null, what, used });
  }
  settleNote(context, path, here, entry, { assistant: assistant.key, what, used });
}

/** The download of a note whose text came from another file. */
function settleDownload({ files, ledger, used }, path, what, { text, textAt }, assistant) {
  if (used.has(path)) return;
  const same = plainOf(files.text(path)) === plainOf(text);
  ledger.addFile(path, files.bytes(path));
  used.add(path);
  ledger.settle(path, '', {
    assistant,
    what: say`${what}, second copy`,
    outcome: same ? 'info' : 'lost',
    why: same
      ? say`The same as in ${textAt.path}.`
      : say`Differs from the text in ${textAt.path}, which was used. Compare the two.`
  });
}

/** Everything about a note but the text that was used. */
function settleNote(context, path, at, note, { assistant, what, used }) {
  const { ledger } = context;
  const tell = (where, fate) => ledger.settle(path, at + where, { assistant, ...fate });
  const facts = (where, keys) =>
    settleKeys(ledger, path, at + where, assistant, say`Bookkeeping of the note`, keys);
  const isUsed = text => used !== '' && plainOf(used).includes(plainOf(text));
  /** The same text in the three forms the editor of Open WebUI keeps. */
  const settleText = (where, content, name) => {
    if (!isObject(content)) return;
    const [key] = ['md', 'html'].filter(form => isText(content[form]));
    if (key) {
      tell(`${where}/${key}`, {
        what: name,
        ...(isUsed(content[key])
          ? { outcome: 'info', why: say`The app has this text.` }
          : lost(say`Differs from the text of the note that was used. Compare the two.`))
      });
    }
    for (const form of ['html', 'json']) {
      tell(where + pointer(form), {
        what: name,
        outcome: 'info',
        why: say`The same text in another form.`
      });
    }
  };
  const settleFiles = (where, files) =>
    listOf(files).forEach((_file, index) =>
      tell(`${where}/files/${index}`, {
        what: say`${what}: attached files`,
        ...lost(say`Files inside a note are not moved. Add them to the project of the app.`)
      })
    );
  const data = isObject(note.data) ? note.data : {};
  settleText('/data/content', data.content, say`${what}: its text`);
  listOf(data.pages).forEach((page, index) => {
    if (!isObject(page)) return;
    const where = `/data/pages/${index}`;
    settleText(
      `${where}/content`,
      page.content,
      say`${what}: page ${firstText(page.title) || index + 1}`
    );
    settleFiles(where, page.files);
    facts(where, ['id', 'title', 'parent_id', 'inherit_note_title', 'revision', 'generation']);
  });
  settleFiles('/data', data.files);
  listOf(data.versions).forEach((_version, index) =>
    tell(`/data/versions/${index}`, {
      what: say`${what}: older versions`,
      ...lost(say`Only the current text is imported.`)
    })
  );
  facts('/data', ['search_text', 'pages_revision']);
  for (const key of ACCESS_KEYS) {
    tell(pointer(key), {
      what: say`Who could read ${what}`,
      outcome: 'manual',
      why: say`In iHub, everyone who may use the app can ask about its files. Before: ${describeAccess(context, note)}.`
    });
  }
  facts('', [
    'id',
    'type',
    'title',
    'name',
    'user_id',
    'user',
    'meta',
    'folder_id',
    'is_pinned',
    'tags',
    'write_access',
    'created_at',
    'updated_at'
  ]);
}

/** Notes no assistant uses. */
export function readNotes(context) {
  for (const { path, at, value, isUsed } of context.of('note')) {
    if (isUsed) continue;
    const fate = {
      what: say`Note ${value.title}`,
      ...lost(
        say`No assistant in this export uses it, so it is not moved. iHub has no notes. Copy the text if somebody still needs it.`
      )
    };
    context.ledger.settle(path, at, fate);
    const download = downloadOf(context, value.id, value.title);
    if (!download || context.used.has(download)) continue;
    context.ledger.addFile(download, context.files.bytes(download));
    context.used.add(download);
    context.ledger.settle(download, '', fate);
  }
}
