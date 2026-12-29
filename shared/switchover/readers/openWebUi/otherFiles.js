// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { STORED } from './knowledgeIndex.js';
import { SKILL_WHY } from './skills.js';
import { baseName, listOf, lost } from './values.js';

/**
 * Files of the upload that no assistant took.
 *
 * @module shared/switchover/readers/openWebUi/otherFiles
 */

const UNPLACED = 'Nothing in the upload tells which knowledge base this file list belongs to.';

/** Whether a file record stands in a list that belongs to no known knowledge base. */
export const isUnplaced = ({ unplaced }, record) =>
  unplaced.lists.some(({ records }) => records.includes(record)) && !record.placed;

/** The files of a list or a ZIP that has a line of its own, which says what to do. */
export const inUnplaced = holder => ({
  what: `Files in the ${holder}`,
  outcome: 'info',
  why: `No assistant got them. The line "${holder[0].toUpperCase()}${holder.slice(1)}" says why and what to do.`,
  group: holder
});

/** Why no assistant got the file of a record, or `''` when one did. */
export function whyNoFile(context, path, value) {
  const { assistants, bases, foreignLists, unplaced } = context;
  const holders = [...bases.values()].filter(({ listed }) =>
    listed?.some(({ file }) => file.id === value.id)
  );
  const direct = context
    .of('model')
    .some(({ value: model }) =>
      listOf((model.info || model).meta?.knowledge).some(
        entry => entry?.id === value.id || entry?.file?.id === value.id
      )
    );
  if (direct || holders.some(({ users }) => users > 0)) return '';
  if (holders.length > 0) {
    return `No assistant in this export uses its knowledge base ${holders.map(({ name }) => name).join(', ')}, so it is not moved.`;
  }
  if (foreignLists.some(list => list.path === path)) {
    return 'No assistant in this export uses its knowledge base, which the upload names only by ID. So it is not moved.';
  }
  if (assistants.some(({ files }) => files.some(file => file.name === value.filename))) return '';
  if (unplaced.lists.some(list => list.path === path)) return UNPLACED;
  return 'No assistant in this export uses it, as far as the export tells, so it is not moved.';
}

/** Files that belong to nothing. A file that is no known part of an export stays unrecognised. */
export function readOtherFiles(context) {
  const { files, ledger, used } = context;
  const skillFolders = files.paths
    .filter(path => /(^|\/)SKILL\.md$/i.test(path) && !used.has(path))
    .map(path => path.slice(0, path.lastIndexOf('/') + 1))
    .filter(Boolean);
  for (const path of files.paths) {
    if (used.has(path)) continue;
    const name = baseName(path);
    const skill = skillFolders.find(folder => path.startsWith(folder));
    if (skill !== undefined) {
      const folder = skill.split('/').slice(-2, -1)[0] || name;
      ledger.addFile(path, files.bytes(path));
      ledger.settle(path, '', { what: `Skill ${folder}`, outcome: 'manual', why: SKILL_WHY });
      continue;
    }
    ledger.addFile(path, files.bytes(path));
    const fate = fateOfFile(context, path);
    if (fate) ledger.settle(path, '', { what: `File ${name}`, ...fate });
  }
}

/** Why a file of the upload went to no assistant, or `undefined` when it is no part of an export. */
function fateOfFile(context, path) {
  const problem = context.replaced?.get(path);
  if (problem) {
    return {
      outcome: 'changed',
      why: `The text Open WebUI read from it was used instead, because iHub cannot use the file itself: ${problem}`
    };
  }
  const known = [...context.folders].find(([, list]) => list.includes(path));
  if (known) {
    const base = context.bases.get(known[0]);
    return base.users > 0
      ? {
          what: `File ${baseName(path)}, second copy`,
          outcome: 'info',
          why: 'A better copy of the same file was used.'
        }
      : lost(`No assistant in this export uses its knowledge base ${base.name}.`);
  }
  const archive = context.unplaced.archives.find(({ paths }) => paths.includes(path));
  if (archive) return inUnplaced(`ZIP file ${archive.path}`);
  const id = STORED.exec(baseName(path))?.[1];
  if (!id) return undefined;
  const [base] = context.basesOfFile(id);
  if (base) {
    return lost(
      base.users > 0
        ? `It belongs to the knowledge base ${base.name}, but another file was used in its place.`
        : `No assistant in this export uses its knowledge base ${base.name}.`
    );
  }
  const lists = context.unplaced.lists.filter(({ records }) =>
    records.some(({ value }) => value.id === id)
  );
  if (lists.length > 0) return inUnplaced(`file list ${lists[0].path}`);
  const open = [...context.bases.values()].filter(({ users, listed }) => users > 0 && !listed);
  return lost(
    open.length > 0
      ? `Nothing in the upload tells which knowledge base it belongs to. It can be ${open.map(({ name: title }) => title).join(' or ')}. Add the file list of that knowledge base (/api/v1/knowledge/{id}/files), named like the knowledge base, and import again.`
      : 'No assistant in this export uses this file, as far as the export tells.'
  );
}
