// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { pointer } from '../../ledger.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { attach, filesOf, locate, NO_DESCRIPTION, settleFileRecord } from './knowledgeFiles.js';
import { fileName, isCollection } from './knowledgeIndex.js';
import { isNoteEntry, readNoteEntry } from './notes.js';
import { inUnplacedList, isUnplaced, whyNoFile } from './otherFiles.js';
import { count, firstText, isObject, isText, listOf, lost, settleKeys } from './values.js';

/**
 * The knowledge of an assistant, and knowledge bases no assistant uses.
 *
 * @module shared/switchover/readers/openWebUi/knowledge
 */

export function readModelKnowledge(context, assistant, { path, model, at }) {
  const { ledger, bases } = context;
  const allInFull = listOf(model.meta?.knowledge).every(entry => entry?.context === 'full');
  listOf(model.meta?.knowledge).forEach((entry, index) => {
    if (!isObject(entry)) return;
    const here = `${at}/meta/knowledge/${index}`;
    const tell = fate => ({ assistant: assistant.key, ...fate });
    const nested = isObject(entry.file) ? entry.file : entry;
    const inPrompt = entry.context === 'full';
    const name = firstText(entry.name, entry.title, fileName(nested)) || say`without a name`;
    const nameAt =
      here + pointer(isText(entry.name) ? 'name' : isText(entry.title) ? 'title' : 'filename');

    if (isCollection(entry)) {
      const what = say`Knowledge base ${name}`;
      const base = bases.get(entry.id);
      if (base) {
        base.users += 1;
        base.described ||= isText(entry.description);
        base.told ||= ACCESS_KEYS.some(field => field in entry);
      }
      const found = filesOf(context, base) || filesOf(context, listedInEntry(entry, path, here));
      if (found) {
        for (const file of found) {
          attach(context, assistant, file, say`File ${file.name} of ${what}`, null, inPrompt);
        }
        ledger.settle(
          path,
          nameAt,
          tell({
            what,
            outcome: 'changed',
            why: say`The app gets its own copy of the files. A file that is changed later has to be changed for every app that uses it.`
          })
        );
        if (!base?.listed) {
          ledger.note({
            assistant: assistant.key,
            what: say`${what}, number of files`,
            outcome: 'manual',
            why: say`${found.length} ${found.length === 1 ? say`file` : say`files`} came with the export. Open WebUI leaves out files it could not read and does not say so. Compare the number.${
              context.unplaced.lists.length > 0
                ? say` These file lists do not say which knowledge base they belong to: ${unplacedNames(context, 'lists')}.`
                : ''
            }`
          });
        }
      } else {
        const missing = {
          name,
          missing: true,
          why: whyNoFiles(context)
        };
        attach(context, assistant, missing, what, { path, at: nameAt }, inPrompt);
      }
      settleAccess(context, assistant.key, path, here, entry, what);
      for (const file of ['files', 'data'])
        settleListed(ledger, path, `${here}/${file}`, assistant);
    } else if (isNoteEntry(entry)) {
      readNoteEntry(context, assistant, entry, { path, here, nameAt, name, inPrompt });
    } else {
      const fileId = entry.id || nested.id;
      const known = context.of('file').find(({ value }) => value.id === fileId);
      const content = nested.data?.content ? nested : known?.value;
      const found = locate(context, {
        id: fileId,
        name,
        // Its text can be in the ZIP of a knowledge base that has the same file.
        baseId: context.basesOfFile(fileId).find(({ id }) => context.folders.has(id))?.id,
        content: content?.data?.content,
        contentAt:
          content === nested
            ? { path, at: `${here}${entry.file ? '/file' : ''}/data/content` }
            : known && { path: known.path, at: `${known.at}/data/content` }
      });
      attach(context, assistant, found, say`File ${name}`, { path, at: nameAt }, inPrompt);
      if (entry.file) {
        settleFileRecord(ledger, path, `${here}/file`, assistant.key);
        settleKeys(
          ledger,
          path,
          `${here}/file`,
          assistant.key,
          say`Bookkeeping of a knowledge file`,
          ['filename']
        );
      }
      settleFileRecord(ledger, path, here, assistant.key);
    }
    if (inPrompt) {
      ledger.settle(
        path,
        `${here}/context`,
        tell({
          what: say`Whole text of ${name} in every question`,
          ...(allInFull
            ? { outcome: 'moved', why: say`The app puts the whole files into the prompt too.` }
            : {
                outcome: 'changed',
                why: say`Open WebUI gave the model the whole text of this one and searched the others. iHub treats all files of the app alike: the whole text when it is short enough, else the parts that fit the question.`
              })
        })
      );
    } else {
      settleKeys(ledger, path, here, assistant.key, say`Bookkeeping of the knowledge`, ['context']);
    }
    ledger.settle(
      path,
      `${here}/description`,
      tell({
        what: say`Description of ${name}`,
        ...lost(NO_DESCRIPTION)
      })
    );
    settleKeys(ledger, path, here, assistant.key, say`Bookkeeping of the knowledge`, [
      'id',
      'type',
      'user_id',
      'created_at',
      'updated_at',
      'write_access',
      'file_count',
      'collection_name',
      'collection_names',
      'legacy',
      'status',
      'user',
      'filename',
      'title',
      'name'
    ]);
  });
}

const unplacedNames = (context, kind) =>
  [...new Set(context.unplaced[kind].map(({ path }) => path))].join(', ');

/** Why an assistant gets no files of a knowledge base it uses. */
function whyNoFiles(context) {
  const unplaced = [unplacedNames(context, 'lists'), unplacedNames(context, 'archives')]
    .filter(Boolean)
    .join(', ');
  if (unplaced) {
    return say`No file in this upload says that it belongs to this knowledge base. It can be one of these, which name none: ${unplaced}. If so, give that file the name of the knowledge base and import again.`;
  }
  return say`The upload only names this knowledge base. An admin can export it in Open WebUI (Workspace → Knowledge). Add that ZIP file here, with its name unchanged, and import again.`;
}

/** Older versions keep the list of files inside the entry of the assistant. */
function listedInEntry(entry, path, at) {
  const listed = listOf(entry.files)
    .map((file, index) => ({ path, at: `${at}/files/${index}`, file }))
    .filter(({ file }) => isObject(file) && typeof file.id === 'string');
  return listed.length > 0 ? { id: entry.id, listed } : null;
}

function settleListed(ledger, path, at, assistant) {
  const list = ledger.valueAt(path, at);
  if (Array.isArray(list)) {
    list.forEach((file, index) => {
      if (!isObject(file)) return;
      settleFileRecord(ledger, path, `${at}/${index}`, assistant.key);
      settleKeys(ledger, path, `${at}/${index}`, assistant.key, say`Name of a knowledge file`, [
        'filename',
        'name'
      ]);
    });
  } else if (isObject(list)) {
    settleKeys(ledger, path, at, assistant.key, say`IDs of the knowledge files`, ['file_ids']);
  }
}

function settleAccess(context, assistant, path, at, value, what) {
  const before = describeAccess(context, value);
  for (const key of ACCESS_KEYS) {
    context.ledger.settle(path, at + pointer(key), {
      assistant,
      what: say`Who could read ${what}`,
      outcome: 'manual',
      why: say`In iHub, everyone who may use the app can ask about its files. Before: ${before}.`
    });
  }
}

/** Knowledge bases and file lists of their own files (API only). */
export function readKnowledgeRecords(context) {
  const { ledger, bases } = context;
  for (const { path, value, at } of context.of('knowledge')) {
    const what = say`Knowledge base ${value.name}`;
    const { users, described } = bases.get(value.id);
    const unused = lost(say`No assistant in this export uses it, so its files are not moved.`);
    ledger.settle(path, `${at}/name`, {
      what,
      ...(users > 0 ? { outcome: 'info', why: say`See the assistants that use it.` } : unused)
    });
    ledger.settle(path, `${at}/description`, {
      what: say`${what}, description`,
      ...(described
        ? { outcome: 'info', why: say`See the assistants that use it.` }
        : users > 0
          ? lost(NO_DESCRIPTION)
          : unused)
    });
    settleAccess(context, null, path, at, value, what);
    settleListed(ledger, path, `${at}/files`, { key: null });
    settleListed(ledger, path, `${at}/data`, { key: null });
    settleKeys(ledger, path, at, null, say`Bookkeeping of the knowledge`, [
      'id',
      'user_id',
      'created_at',
      'updated_at',
      'write_access',
      'file_count',
      'user'
    ]);
    if (users > 0 && !bases.get(value.id).listed && count(value.file_count) > 0) {
      const held = filesOf(context, bases.get(value.id))?.length || 0;
      if (held > 0 && held < value.file_count) {
        ledger.note({
          what: say`${what}, missing files`,
          why: say`Files in Open WebUI: ${value.file_count}, in the export: ${held}. Open WebUI leaves out files it could not read.`
        });
      }
    }
  }
  const folderNames = readFolders(context);
  for (const record of context.of('file')) {
    const { path, value, at } = record;
    const why = whyNoFile(context, path, value);
    if (why && isUnplaced(context, record)) {
      // The line of the list names every file and says what to do.
      const fate = inUnplacedList(path);
      for (const key of ['/filename', '/data/content', '/directory_path', '/directory_id']) {
        if (value.directory_path || value.directory_id || !key.startsWith('/directory'))
          ledger.settle(path, at + key, fate);
      }
      settleFileRecord(ledger, path, at, null);
      continue;
    }
    const fate =
      why === '' ? { outcome: 'info', why: say`See the assistants that use it.` } : lost(why);
    ledger.settle(path, `${at}/filename`, { what: say`File ${value.filename}`, ...fate });
    ledger.settle(path, `${at}/data/content`, {
      what: say`Text of ${value.filename}`,
      ...(why === '' ? { outcome: 'info', why: say`The original file was used instead.` } : fate)
    });
    const folder = firstText(value.directory_path, folderNames.get(value.directory_id));
    for (const key of ['directory_path', 'directory_id']) {
      if (!value[key]) continue;
      ledger.settle(path, at + pointer(key), {
        what: say`Folder of ${value.filename}`,
        ...lost(
          folder
            ? say`It was in the folder ${folder}. ${NO_FOLDERS}`
            : say`It was in a folder that the upload names only by this ID. ${NO_FOLDERS}`
        )
      });
    }
    settleFileRecord(ledger, path, at, null);
  }
}

const NO_FOLDERS = say`The files of an iHub project are in one list, without folders.`;

/** The folders of knowledge bases. Returns folder ID → its name with the folders above it. */
function readFolders(context) {
  const { ledger, bases } = context;
  const folders = new Map(context.of('folder').map(({ value }) => [value.id, value]));
  const names = new Map();
  for (const [id] of folders) {
    const parts = [];
    const seen = new Set();
    for (let folder = folders.get(id); folder && !seen.has(folder);) {
      seen.add(folder);
      parts.unshift(folder.name);
      folder = folders.get(folder.parent_id);
    }
    names.set(id, parts.join('/'));
  }
  for (const { path, value, at } of context.of('folder')) {
    const base = bases.get(value.knowledge_id)?.name;
    ledger.settle(path, `${at}/name`, {
      what: say`Folder ${names.get(value.id)} of ${base ? say`the knowledge base ${base}` : say`a knowledge base this upload does not name`}`,
      ...lost(NO_FOLDERS)
    });
    settleKeys(ledger, path, at, null, say`Bookkeeping of the folder ${names.get(value.id)}`, [
      'id',
      'knowledge_id',
      'parent_id',
      'user_id',
      'created_at',
      'updated_at'
    ]);
  }
  return names;
}
