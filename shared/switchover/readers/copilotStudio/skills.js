// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { pointer } from '../../ledger.js';
import { slugifyAppId } from '../../../appId.js';
import { attempt, savedName } from '../support.js';
import { fate, info } from './agent.js';
import { enter, inPieces, isObject, textOf } from './load.js';

/**
 * Skills of an agent (`InlineAgentSkill`). The text of one stands in the
 * component itself or in a file `SKILL.md` that belongs to it. An app gets it
 * as a file of its project, named like the skill: skills of iHub are installed
 * by an administrator, not by an import.
 *
 * @module shared/switchover/readers/copilotStudio/skills
 */

const SKILL_WHY = say`Its text is a file of the project now. The app can find it by search, but does not follow it like a skill. To have a skill again, save the text as SKILL.md in a folder named like the skill, and pack the folder as a ZIP file. Import it under Admin → Skills and add it to the app. Agent Skills has to be on (Admin → Features).`;

/** All there is in `content` when the text is a file component of its own. */
const BUNDLE = /<!--\s*bic:bundle=([^\s<>]+)\s*-->/i;

/** The schema name of the file that holds the text of a skill, or `''` when the skill holds it. */
export function bundleOf(value) {
  const text = typeof value?.content === 'string' ? value.content : '';
  const [comment, file] = BUNDLE.exec(text) ?? [];
  if (!file) return '';
  const rest = text.replace(comment, '').replace(/^\s*---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/, '');
  return rest.trim() === '' ? file : '';
}

const isSkillFile = name => /^skill\.md$/i.test(name);

/** A file name nobody else in the app has. */
function freeName(assistant, name) {
  const taken = new Set(assistant.files.map(file => file.name.toLowerCase()));
  const dot = name.lastIndexOf('.');
  const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n += 1) free = `${stem} (${n})${ending}`;
  return free;
}

/** What a file of a skill is called in the project, and what the report says of it. */
export function skillFile(assistant, skillName, fileName) {
  const safe = skillName.replace(/[/\\]/g, '-');
  const isMain = isSkillFile(fileName);
  return {
    isMain,
    name: freeName(assistant, isMain ? `${safe}.md` : `${safe} - ${fileName}`),
    what: isMain ? say`Skill "${skillName}"` : say`Skill "${skillName}": file ${fileName}`,
    todo: true,
    why: isMain
      ? SKILL_WHY
      : say`The skill used this file. It is in the project now, where the app can find it by search. If you import the skill under Admin → Skills, put this file into its folder.`
  };
}

/** Whether a component is the file a skill names as its text. */
export const isBundle = ({ schema }, bundle) =>
  bundle !== '' && schema.toLowerCase() === bundle.toLowerCase();

/** The text of a skill as a `SKILL.md` that iHub's import takes. */
function asSkillFile(name, description, content) {
  if (/^---\r?\n/.test(content)) return content;
  const id =
    slugifyAppId(name)
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 64)
      .replace(/^-+|(?<!-)-+$/g, '') || 'skill';
  return `---\nname: ${id}\ndescription: ${JSON.stringify(description || name)}\n---\n${content}`;
}

/** Skill files that lie in a workspace folder of their own: `behaviors/<name>/…`, `skills/<name>/…`. */
export const skillFolderOf = path => /(?:^|\/)(?:behaviors|skills)\/([^/]+)\/(.+)$/i.exec(path);

/**
 * @param {object[]} files - The file components that belong to the skill.
 * @param {(part: object) => object|null} readFile - Hands one over and returns its claim.
 */
export function readSkill(context, root, assistant, part, files, readFile) {
  const { ledger } = context;
  const { file, value } = part.data;
  const name = part.name || part.schema;
  const what = say`Skill "${name}"`;
  const whole = [file, ''];
  const claims = files.map(readFile);
  if (part.off) {
    info(context, assistant, whole, what, say`Switched off.`);
    return;
  }
  const bundle = bundleOf(value);
  if (!bundle && typeof value.content === 'string' && value.content.trim()) {
    const { isMain: _isMain, what: _what, ...entry } = skillFile(assistant, name, 'SKILL.md');
    const slot = `file:${assistant.files.length}`;
    const text = asSkillFile(name, value.description || part.description, value.content);
    assistant.files.push({ ...entry, bytes: new TextEncoder().encode(text) });
    ledger.claim(...whole, { assistant: assistant.key, slot, what, reference: true });
    return;
  }
  const main = files.findIndex(one => isBundle(one, bundle) || isSkillFile(one.name));
  const claim = claims[Math.max(main, 0)];
  if (claim) {
    ledger.claim(...whole, { ...claim, reference: true });
    return;
  }
  const isInFolder = context.files.paths.some(path => {
    const [, folder] = (root.workspace && skillFolderOf(path)) || [];
    if (!folder || path === file || /\.mcs\.ya?ml$/i.test(path)) return false;
    const isBeside = skillFolderOf(file) && path.startsWith(root.prefix + part.folder);
    return isBeside || [name, part.base].some(own => own && savedName(own) === savedName(folder));
  });
  if (isInFolder) {
    info(context, assistant, whole, what, say`Its files have lines of their own.`);
    return;
  }
  fate(
    context,
    assistant,
    whole,
    what,
    'lost',
    bundle
      ? say`The text of this skill is the file ${bundle}, which is not in the export. Download the skill in Copilot Studio, import it under Admin → Skills and add it to the app.`
      : say`The export names this skill but does not hold its text. Download it in Copilot Studio, import it under Admin → Skills and add it to the app.`
  );
}

const TEXT_FILE = /\.(md|markdown|txt|html?)$|(^|\/)[^./]+$/i;

/**
 * Skills of Dataverse, which a solution holds in `skills/<ID>/skill.xml` with
 * their files beside it. No agent of the export names them.
 */
export function readDataverseSkills(context, root) {
  const { files, ledger } = context;
  for (const path of root.paths) {
    const [, folder] = /^((?:.*\/)?skills\/[^/]+\/)skill\.xml$/i.exec(path) ?? [];
    if (!folder) continue;
    const beside = root.paths.filter(other => other !== path && other.startsWith(folder));
    const part = { places: [path, ...beside].map(file => [file, '']), what: say`Skill` };
    attempt(context, part, () => {
      const value = enter(context, path);
      const [holder, skill] = Object.entries(value ?? {}).find(([, one]) => isObject(one)) ?? [
        '',
        {}
      ];
      const name = textOf(skill.name) || textOf(skill.uniquename) || folder.split('/').at(-2);
      const what = say`Skill "${name}"`;
      const lost = say`No agent of this export uses it, so no app got it. If you need it in iHub, write it again as a skill and add it to an app.`;
      const why = say`No agent of this export uses it, so no app got it. Its text stands in the details of this line. To have it in iHub, save the text as SKILL.md in a folder named like the skill, and pack the folder as a ZIP file. Import it under Admin → Skills and add it to an app.`;
      const hasText = textOf(skill.body).trim() !== '';
      if (value !== undefined) {
        for (const key of ['name', 'description', 'body']) {
          const place = [path, `${pointer(holder)}/${key}`];
          fate(context, null, place, what, 'lost', hasText ? why : lost, { group: folder });
        }
        info(context, null, [path, ''], say`${what}: ID and bookkeeping`);
      }
      for (const file of beside) {
        if (ledger.has(file)) continue;
        const text = TEXT_FILE.test(file) ? files.text(file) : '\0';
        const isText = !/[\0\uFFFD]/.test(text);
        if (isText) ledger.addDocument(file, inPieces(text));
        else ledger.addFile(file, files.bytes(file));
        const own = say`${what}: file ${file.slice(folder.length)}`;
        fate(
          context,
          null,
          [file, ''],
          own,
          'lost',
          isText && text.trim()
            ? why
            : say`A file of a skill that no agent of this export uses, so no app got it.`
        );
      }
    });
  }
}
