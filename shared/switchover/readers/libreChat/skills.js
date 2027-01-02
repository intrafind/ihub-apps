// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import {
  OFF,
  info,
  lost,
  manual,
  nobody,
  settle,
  settleByRules,
  settleMany,
  settleSame,
  whenOn
} from './fates.js';
import { baseName, isText, listNames, listOf, textOf } from './values.js';

/**
 * Skills. iHub has its own library for them, so the report says where each text is.
 *
 * @module shared/switchover/readers/libreChat/skills
 */

const SKILL_IN_IHUB = say`iHub has skills too. Create it in the library (New → New skill) or import it as .zip under Admin → Skills, and choose it in the app.`;

/** Skill files of an unpacked skill: folder → its paths, and the name in the header. */
function skillFolders(context) {
  context.skillFolders ??= context.contents
    .filter(path => baseName(path) === 'SKILL.md')
    .map(path => {
      const folder = path.slice(0, -'SKILL.md'.length);
      const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(context.files.text(path) || '')?.[1] || '';
      const name = /^name:\s*["']?([^"'\r\n]+)/m.exec(header)?.[1].trim();
      return {
        path,
        folder,
        name: name || folder.split('/').filter(Boolean).at(-1) || say`without a name`
      };
    });
  return context.skillFolders;
}

/** ID → `{ name, records, text }`; `text` says where the text of the skill is. */
function skillsOf(context) {
  if (context.skills) return context.skills;
  context.skills = new Map();
  for (const record of context.of.skill) {
    const id = isText(record.value._id) ? record.value._id : record.value.name;
    const skill = context.skills.get(id) || { name: record.value.name, records: [], users: [] };
    skill.records.push(record);
    context.skills.set(id, skill);
  }
  for (const skill of context.skills.values()) {
    // The record with the text first: the others only repeat it.
    skill.records.sort((a, b) => isText(b.value.body) - isText(a.value.body));
    const [{ path, value }] = skill.records;
    skill.text = isText(value.body)
      ? path
      : skillFolders(context).find(({ name }) => name === skill.name)?.path;
  }
  return context.skills;
}

/** The name of the skill a file belongs to, or `''`. */
export function skillOfFile(context, id) {
  const files = context.of.skillFile.filter(({ value }) =>
    [value.file_id, value.fileId].includes(id)
  );
  // The answer with the content does not say whose file it is; the list does.
  const file = files.find(({ value }) => isText(value.skillId)) ?? files[0];
  return file ? skillName(context, file.value.skillId) : '';
}
const skillName = (context, id) =>
  skillsOf(context).get(id)?.name || (isText(id) ? say`with the ID ${id}` : say`without a name`);

export function readSkills(context, assistant, main) {
  const agent = main.value;
  const skills = skillsOf(context);
  const ids = listOf(agent.skills);
  // Without the switch LibreChat uses none, and without a choice it uses all of them.
  const scope =
    agent.skills_enabled !== true
      ? 'none'
      : agent.skills_scope || (ids.some(isText) ? 'selected' : 'all');
  const on = { all: true, selected: true }[scope] === true;
  ids.forEach((id, index) => {
    if (!isText(id)) return;
    const skill = skills.get(id);
    const what = say`Skill ${skillName(context, id)}`;
    let fate;
    if (!on && !assistant.partial) {
      fate = info(
        what,
        say`It is on the list of the assistant, but skills were switched off for it.`
      );
    } else {
      skill?.users.push(assistant);
      if (!skill) {
        fate = lost(
          what,
          say`The export names this skill only by its ID. Add the skill (/api/skills/{id}, or the "skills" collection) and import again to see its text.`
        );
      } else if (!skill.text) {
        fate = lost(
          what,
          say`The export holds the name of this skill but not its text. Save /api/skills/${id} too to see it. ${SKILL_IN_IHUB}`
        );
      } else {
        fate = manual(
          what,
          say`The assistant used this skill. Its text is in ${skill.text}. ${SKILL_IN_IHUB}`
        );
      }
    }
    settle(context, assistant, main, `/skills/${index}`, fate);
  });
  if (scope === 'all') {
    for (const skill of skills.values()) skill.users.push(assistant);
  }
  const names = listNames([...skills.values()].map(({ name }) => name));
  settleMany(
    context,
    assistant,
    main,
    ['/skills_enabled', '/skills_scope'],
    on
      ? manual(
          say`Skills switched on (${{ all: say`all`, selected: say`selected` }[scope]})`,
          say`${
            scope === 'all'
              ? say`It could use every skill that the person in the chat could use. ${names ? say`In this export: ${names}.` : say`This export holds no skills: add the answers of /api/skills/{id}.`}`
              : say`It could use the chosen skills.`
          } Switch on Agent Skills under Admin → Features, then skills in the app editor.`
        )
      : info(say`Skills`, OFF)
  );
}

/** Skills an entry of the model menu names, by their name, or all of them. */
export function readNamedSkills(context, assistant, record, places, whose = '') {
  const { ledger } = context;
  const skills = [...skillsOf(context).values()];
  const titled = what => (whose ? say`${whose}: ${what}` : what);
  for (const at of places) {
    const value = ledger.valueAt(record.path, record.at + at);
    if (value === true) {
      if (assistant) for (const skill of skills) skill.users.push(assistant);
      const fate = manual(
        titled(say`Skills switched on (${say`all`})`),
        say`It could use every skill that the person in the chat could use. This file does not say which ones there are. Switch on Agent Skills under Admin → Features, then skills in the app editor.`
      );
      if (assistant) settle(context, assistant, record, at, fate);
      else ledger.note({ ...fate, file: record.path, record: whose });
    } else if (value === false && assistant) {
      settle(context, assistant, record, at, info(say`Skills`, OFF));
    }
    listOf(value).forEach((name, index) => {
      if (!isText(name)) return;
      const skill = skills.find(one => one.name === name);
      if (assistant) skill?.users.push(assistant);
      const what = titled(say`Skill ${name}`);
      const fate = skill?.text
        ? manual(
            what,
            say`The assistant used this skill. Its text is in ${skill.text}. ${SKILL_IN_IHUB}`
          )
        : lost(
            what,
            say`The upload only names this skill; its text is not here. Copy it from LibreChat, or add the answer of /api/skills/{id} and import again. ${SKILL_IN_IHUB}`
          );
      if (assistant) settle(context, assistant, record, `${at}/${index}`, fate);
      else ledger.note({ ...fate, file: record.path, record: whose });
    });
  }
}

const SKILL_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'author',
    'version',
    'fileCount',
    'tenantId',
    'createdAt',
    'updatedAt',
    'revisionAttempt',
    'deletionNeedsJournal',
    'deletionJournalAttemptAt',
    'invocationMode',
    'warnings'
  ].map(key => [key, () => info(say`Bookkeeping of the skill`)])
);

function settleSkill(context, skill) {
  const { ledger } = context;
  const users = [...new Set(skill.users)];
  const owner = users.length === 1 ? users[0] : null;
  const names = joined(
    users.map(({ name }) => name || say`an assistant without a name`),
    ', '
  );
  const used = users.length > 0 ? say`Used by ${names}.` : nobody(context, say`uses this skill`);
  const what = say`Skill ${skill.name}`;
  const [first, ...copies] = skill.records;
  const goesWith = say`${used} It goes with the skill: add it there.`;
  const rules = {
    ...SKILL_RULES,
    name: () => manual(say`${what}: name`, goesWith),
    displayTitle: () => manual(say`${what}: title`, goesWith),
    description: () =>
      manual(
        say`${what}: description`,
        say`${goesWith} The model reads it to decide when to use the skill.`
      ),
    body: () =>
      manual(
        say`${what}: instructions`,
        say`${used} The full text is in the field "body" of this file. ${SKILL_IN_IHUB}`
      ),
    frontmatter: () =>
      manual(say`${what}: header`, say`${used} Write these settings at the top of SKILL.md.`),
    disableModelInvocation: value =>
      value === true
        ? manual(
            say`${what}: only people start it`,
            say`${used} Write "disable-model-invocation: true" at the top of SKILL.md.`
          )
        : info(say`${what}: the model may start it`, say`The same in iHub.`),
    userInvocable: value =>
      value === false
        ? lost(
            say`${what}: people cannot start it`,
            say`${used} In iHub people can start every skill of the app by name.`
          )
        : info(say`${what}: people may start it`, say`The same in iHub.`),
    allowedTools: value =>
      manual(
        say`${what}: its tools`,
        say`${used} The skill brought these tools with it: ${listNames(listOf(value))}. In iHub, give them to the app.`
      ),
    alwaysApply: value =>
      value === true
        ? manual(
            say`${what}: used in every chat`,
            say`${used} In the app editor, let the app start its skills by itself, or add the text to the instructions.`
          )
        : info(say`${what}: used in every chat`, OFF),
    learning: whenOn(
      say`${what}: agents may change it`,
      say`iHub skills are changed by people only.`
    ),
    category: () => lost(say`${what}: category`, say`${used} It is not imported.`),
    authorName: () => lost(say`${what}: author`, say`${used} It is not imported.`),
    isPublic: value =>
      value === true
        ? manual(
            say`${what}: shared with everyone`,
            say`${used} Set in iHub which groups may use it.`
          )
        : info(
            say`${what}: not shared with everyone`,
            say`A new skill in iHub is private at first too.`
          ),
    source: () =>
      info(say`${what}: origin`, say`Where LibreChat got it from. iHub does not follow it.`),
    sourceMetadata: () =>
      info(say`${what}: origin`, say`Where LibreChat got it from. iHub does not follow it.`),
    marketplace: () =>
      info(say`${what}: origin`, say`Where LibreChat got it from. iHub does not follow it.`),
    deletingAt: () => lost(say`${what}: being deleted`, say`Someone was deleting it in LibreChat.`)
  };
  for (const record of skill.records) if (owner) record.owner = owner;
  settleByRules(context, first, rules, owner);
  for (const copy of copies) {
    settleSame(context, owner, copy, first, say`${what}: second copy`);
    settleByRules(context, copy, rules, owner);
  }
  if (!skill.text) {
    ledger.note({
      assistant: owner?.key ?? null,
      what: say`${what}: instructions`,
      file: first.path,
      why: say`${used} LibreChat leaves the text out of its list of skills. Save /api/skills/${textOf(first.value._id) || '{id}'} too, or copy the text from LibreChat.`
    });
  }
}

const SKILL_FILE_RULES = Object.fromEntries(
  [
    '_id',
    '__v',
    'skillId',
    'file_id',
    'fileId',
    'filename',
    'filepath',
    'storageKey',
    'storageRegion',
    'source',
    'sourceMetadata',
    'mimeType',
    'bytes',
    'category',
    'author',
    'tenantId',
    'isBinary',
    'codeEnvRef',
    'codeEnvRefs',
    'createdAt',
    'updatedAt'
  ].map(key => [key, () => info(say`Bookkeeping of the file of a skill`)])
);

/** The other records of the same file: by ID, else by the path when only one skill has it. */
function twinsOf(context, { value }) {
  const id = value.file_id || value.fileId;
  const others = context.of.skillFile.filter(
    other => other.value !== value && other.value.relativePath === value.relativePath
  );
  const byId = others.filter(
    other => isText(id) && [other.value.file_id, other.value.fileId].includes(id)
  );
  if (byId.length > 0) return byId;
  const isOpen = ({ file_id: one, fileId: other, skillId }) => !isText(skillId) && !one && !other;
  const owners = new Set(others.map(other => other.value.skillId).filter(isText));
  if (isOpen(value)) return owners.size === 1 ? others : [];
  const open = others.filter(other => isOpen(other.value));
  return owners.size === 0 || (owners.size === 1 && owners.has(value.skillId)) ? open : [];
}

function settleSkillFile(context, record) {
  const { files, ledger, contents } = context;
  const { value } = record;
  const id = value.file_id || value.fileId;
  const twins = twinsOf(context, record);
  const skillId = [record, ...twins].map(one => one.value.skillId).find(isText);
  const known = skillsOf(context).get(skillId);
  const path =
    (isText(id) && contents.find(entry => baseName(entry).startsWith(id))) ||
    contents.find(entry => known && entry.endsWith(`${known.name}/${value.relativePath}`));
  const holder = [record, ...twins].find(one => isText(one.value.content));
  const skill = skillName(context, skillId);
  const what = say`File ${value.relativePath} of the skill ${skill}`;
  const add = say`Add it to the skill in iHub by hand. iHub takes text files and never runs scripts.`;
  const place = holder ? say`the field "content" of ${holder.path}` : path;
  const fate = {
    ...(place
      ? manual(what, say`Its content is in ${place}. ${add}`)
      : lost(
          what,
          say`The export names this file but does not contain it. Download it from the skill in LibreChat. ${add}`
        )),
    // The list and the answer with the content are two records of one file.
    group: `file ${skillId ?? ''} ${value.relativePath}`
  };
  settle(context, null, record, '/content', fate);
  settle(context, null, record, '/relativePath', fate);
  settle(
    context,
    null,
    record,
    '/isExecutable',
    value.isExecutable === true
      ? lost(say`${what}: may run`, say`iHub never runs the scripts of a skill.`)
      : info(say`${what}: does not run`, say`The same in iHub.`)
  );
  settleByRules(context, record, SKILL_FILE_RULES, null);
  if (path && !ledger.has(path)) {
    ledger.addFile(path, files.bytes(path));
    ledger.settle(path, '', manual(what, say`This file belongs to the skill. ${add}`));
  }
}

export function settleSkills(context) {
  const { files, ledger, of, contents } = context;
  const skills = [...skillsOf(context).values()];
  for (const skill of skills) settleSkill(context, skill);
  for (const record of of.skillFile) settleSkillFile(context, record);
  for (const { path, at, value } of of.skillVersion) {
    ledger.settle(
      path,
      at,
      lost(
        say`Skill ${skillName(context, value.skillId)}: older versions`,
        say`Only the current version is of interest for iHub. Keep the export if you may need an older text.`
      )
    );
  }
  for (const { path, folder, name } of skillFolders(context)) {
    for (const entry of contents) {
      if (ledger.has(entry) || (entry !== path && !(folder && entry.startsWith(folder)))) continue;
      ledger.addFile(entry, files.bytes(entry));
      ledger.settle(
        entry,
        '',
        manual(
          say`Skill ${name}: ${entry.slice(folder.length)}`,
          say`A file of a skill. ${SKILL_IN_IHUB}`
        )
      );
    }
  }
}
