// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../../exportFiles.js';
import { leavesOf, plainText, pointer } from '../../ledger.js';
import { joined, say } from '../../messages.js';
import { foldersOf, listed, spoken } from '../support.js';
import { chooseApi } from './apiFiles.js';
import { capabilityIn, fieldOf, fieldsIn, startersIn } from './fields.js';
import { SAYS_COPY, fieldsNamed, listOf, readFieldLines, readHeadings } from './headings.js';
import { isAddition, listsAsKnowledge, settingsIn, settingsInHeadings, titleOf } from './places.js';
import { isSignInField } from './signIn.js';
import { readTomlTexts } from './toml.js';

/**
 * A custom GPT somebody keeps as files: a text with the instructions, at most
 * one API description, and documents. Nothing in them says that they are a
 * GPT, so they are read only when there is one way to do it.
 *
 * @module shared/switchover/readers/customGpt/looseFiles
 */

const TEXT = /\.(txt|md|markdown|toml)$/i;
const DATA = /\.(json|ya?ml)$/i;
/** What people give a GPT to read. ChatGPT takes code and data too. */
const DOCUMENTS = new Set(
  'txt text log md markdown rst tex pdf doc docx ppt pptx xls xlsx csv tsv htm html xhtml rtf odt ods odp epub eml msg png jpg jpeg gif webp svg json jsonl ndjson yml yaml toml xml ini cfg conf properties ipynb parquet py js mjs cjs ts tsx jsx java kt go rs rb php c h cc cpp hpp cs swift scala r m sh bash ps1 sql css scss'.split(
    ' '
  )
);
const isDocument = path => DOCUMENTS.has(/\.([a-z\d]+)$/i.exec(path)?.[1].toLowerCase());
const ENDING = /\.[a-z0-9]{1,8}$/i;
/** A longer text is no configuration of a GPT: its instructions have 8,000 characters at most. */
const MAX_TEXT = 1_000_000;

export const dirOf = path => path.slice(0, path.lastIndexOf('/') + 1);
export const isSkill = path => /(^|\/)SKILL\.md$/i.test(path);

/** The deepest of the folders a path lies in. */
export const nearest = (folders, path) =>
  folders.filter(folder => path.startsWith(folder)).sort((a, b) => b.length - a.length)[0];

/** The folder of the plugin a manifest describes. */
export const rootOf = path => dirOf(path).replace(/\.(codex|claude)-plugin\/$/, '');

/** The manifests of plugins; a `plugin.json` among the files of a skill is a file like any other. */
export function manifestPaths(files) {
  const skills = files.paths.filter(isSkill).map(dirOf).filter(Boolean);
  return files.paths.filter(path => {
    if (!/(^|\/)plugin\.json$/.test(path)) return false;
    const skill = nearest(skills, path);
    return skill === undefined || skill === rootOf(path);
  });
}

const wordsIn = text => spoken(text).split(/[^\p{L}\p{N}]+/u);
/** Words that say "these are the instructions" in the name of a file. */
const SAYS_INSTRUCTIONS = new Set(
  'instruction instructions prompt prompts system systemprompt anweisung anweisungen instruktionen'.split(
    ' '
  )
);
/** Files that describe a collection, not what is in it. */
const ABOUT_THE_FOLDER =
  /^(readme|licen[sc]e|copying|copyright|notice|changelog|changes|contributing|contributors|authors|code[_-]of[_-]conduct|security)([._-][\w-]+)?(\.(txt|md|markdown|rst))?$/i;
/** What is left of a name such as `gpt-instructions.txt` is no name of a GPT. */
const SAYS_NOTHING = new Set('gpt gpts customgpt chatgpt custom my the of for text txt'.split(' '));
/** Folders of a project that are called the same everywhere. */
const TECHNICAL_FOLDER =
  /^(src|source|app|main|master|root|repo|project|config|configs?|configuration|settings|chatgpt|openai|gpts?|custom[-_ ]?gpts?|prompts?|instructions?|docs?|documents|data|files|assets|resources|export|exports|import|build|dist|public|content|knowledge|new[-_ ]folder|neuer[-_ ]ordner)$/i;
/** Words that tell one version of a text from another one of the same GPT. */
const SAYS_LENGTH = new Set(
  'full complete long extended detailed original short shortened compact condensed concise compressed lite light mini small trimmed 8k 8000 chars characters limit version variant paste pasted copy live deploy deployed to voll vollständig lang ausführlich kurz gekürzt kompakt kurzfassung langfassung kurzversion langversion'.split(
    ' '
  )
);
/** Words that say which version of a text goes into ChatGPT. */
const SAYS_PASTE = new Set('paste pasted copy live deploy deployed einfügen kopieren'.split(' '));
/** What the field for the instructions of a GPT holds. */
const FIELD_LENGTH = 8000;
/** A collection of prompts for people, not the text to a model. */
const IS_LIBRARY =
  /(librar|collection|bibliothek|sammlung|examples?|beispiele?|templates?|vorlagen?|catalog|katalog|cheat ?sheet|user prompts|starter)/;
const SAYS_DESCRIPTION = new Set(
  'description descriptions beschreibung kurzbeschreibung'.split(' ')
);
const KNOWLEDGE_FOLDER =
  /^((gpt[-_ ]?)?knowledge([-_ ]?(files?|base|sources?|docs))?|files|documents|docs|wissen(s?[-_ ]?(dateien|basis))?|dateien|dokumente)$/;
/** How a text to a model starts, and hardly any other. */
const TO_A_MODEL =
  /^\W*(you are|act as|du bist|sie sind|your (role|task|job) is|deine (rolle|aufgabe) ist) (an?|the|my|our|ein|eine|der|die|das|to|es)\b/i;

const stemOf = name => name.replace(ENDING, '');
const isLengthWord = word => SAYS_LENGTH.has(word.toLowerCase());
const isInstructionWord = word => SAYS_INSTRUCTIONS.has(word.toLowerCase());
const isNamedSo = name => wordsIn(stemOf(name)).some(isInstructionWord);

/** A path without the words that only say which version of the instructions a file holds. */
const withoutLength = path =>
  path
    .split('/')
    .map(part =>
      wordsIn(stemOf(part))
        .filter(word => word && !isLengthWord(word) && !isInstructionWord(word))
        .filter(word => !SAYS_NOTHING.has(word))
        .join(' ')
    )
    .filter(Boolean)
    .join('/');

/** Whether these are versions of one text: their names differ only in how long it is. */
const areVersions = paths =>
  new Set(paths.map(withoutLength)).size === 1 &&
  paths.some(path => path.split('/').some(part => wordsIn(stemOf(part)).some(isLengthWord)));

/** The name of the GPT as its file says it, without the words for "instructions". */
function nameInFile(name) {
  const words = stemOf(name)
    .split(/[\s_.-]+/)
    .filter(word => word && !isInstructionWord(word));
  if (words.length > 1 && isLengthWord(words.at(-1))) words.pop();
  const saysNothing = word => SAYS_NOTHING.has(word.toLowerCase()) || isLengthWord(word);
  return words.every(saysNothing) || fieldOf(words.join(' ')) ? '' : words.join(' ');
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A record of ChatGPT without a `display`: only its ID tells it from a file somebody wrote. */
export const isFlatRecord = root => {
  const own = isObject(root?.gizmo) ? root.gizmo : root;
  return (
    isObject(own) &&
    !isObject(own.display) &&
    /^g-(?!p-)/.test(plainText(root.id) || plainText(own.id)) &&
    plainText(own.instructions).trim() !== ''
  );
};
const isApi = root =>
  isObject(root) && ('openapi' in root || 'swagger' in root) && isObject(root.paths);

/** An API description that is cut off, or has nothing to call. */
const isBrokenApi = (files, path) =>
  DATA.test(path) &&
  !isApi(dataOf(files, path)) &&
  /^\s*(\{\s*)?["']?(openapi|swagger)["']?\s*:/.test(shortText(files, path));

const inKnowledgeFolder = path =>
  foldersOf(path).some(folder => KNOWLEDGE_FOLDER.test(spoken(folder)));

/** The text of a file, or `''` when it is none or too long to be a configuration. */
function shortText(files, path) {
  if (files.bytes(path).length > MAX_TEXT) return '';
  const text = files.text(path);
  return /[\u0000\uFFFD]/.test(text) ? '' : text;
}

/** The parsed form of a file, whatever its ending says; `undefined` when it has none. */
function dataOf(files, path) {
  if (/\.json$/i.test(path)) return files.json(path);
  if (/\.ya?ml$/i.test(path)) return files.yaml(path);
  const text = shortText(files, path);
  if (/\.toml$/i.test(path)) return readTomlTexts(text) ?? undefined;
  // Without an ending, only what can be nothing else.
  const isData = !ENDING.test(files.nameOf(path)) && /^[ \t]*\{|^(openapi|swagger):/m.test(text);
  return isData ? files.yaml(path) : undefined;
}

/** A text without the ``` marks around the whole of it. */
function withoutFence(text) {
  const [first, ...lines] = text.trim().split(/\r?\n/);
  const [, mark] = /^(`{3,}|~{3,})[\w-]*$/.exec(first) ?? [];
  if (!mark || lines.at(-1) !== mark) return text;
  const inside = lines.slice(0, -1);
  return inside.some(line => line.startsWith(mark)) ? text : inside.join('\n');
}

/** Where the lines of a file stand that became no field and no named part. */
export const NOT_READ = '(rest)';
/** The report shows this much of one value. */
const PART_LENGTH = 1900;

const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Lines as values the report can show whole. */
export function inParts(lines) {
  const parts = [];
  for (const line of lines) {
    if (parts.length > 0 && parts.at(-1).length + line.length < PART_LENGTH) {
      parts[parts.length - 1] += `\n${line}`;
      continue;
    }
    for (let at = 0; at < line.length;) {
      const end = at + PART_LENGTH;
      const space = end < line.length ? line.lastIndexOf(' ', end) : -1;
      const next = space > at ? space : end;
      parts.push(line.slice(at, next));
      at = next;
    }
  }
  return parts;
}

/**
 * Holds what was taken from a text against the text itself, whoever cut it up:
 * a line that stands in no value goes into {@link NOT_READ}.
 *
 * @param {string[]} [titles] - Texts of it that are used elsewhere.
 * @returns {{root: object, rest: {all: number, left: number, first: string}}} `rest`: the
 *   characters of the text, those that are in no field of the GPT, and the first of them.
 */
function withRest(text, root, found, titles = []) {
  // What names files, actions, a policy or a model has its own line and is not in the app.
  const places = Object.entries(found)
    .filter(([field]) => !['knowledge', 'actions', 'privacy', 'model'].includes(field))
    .map(([, { at }]) => at);
  const isUsed = at => places.some(place => at === place || place.startsWith(`${at}/`));
  const used = new Set(titles.map(lettersOf));
  const other = new Set();
  const names = new Set();
  /** Names the report shows. */
  const shownNames = new Set();
  const entries = [];
  const shown = {};
  for (const [key, value] of Object.entries(root)) {
    const known = isUsed(pointer(key)) ? used : other;
    const name = lettersOf(key.replace(/ \((?:\d+|around the block)\)$/, ''));
    names.add(lettersOf(key.split(/[(:：–—]| - /, 1)[0]));
    if (known === other && !fieldOf(key)) shownNames.add(name);
    for (const [, leaf] of leavesOf(value)) {
      const one = plainText(leaf);
      // A line among the capabilities that names none sets nothing in the app.
      const isIdle = fieldOf(key) === 'capabilities' && !capabilityIn(one);
      const set = isIdle ? other : known;
      if (Array.isArray(value)) entries.push({ known: set, letters: lettersOf(one) });
      for (const line of one.split(/\r?\n/)) set.add(lettersOf(line));
    }
    const isLong = one => typeof one === 'string' && one.length > PART_LENGTH;
    const parts = one => (isLong(one) ? inParts(one.split(/\r?\n/)) : one);
    const isKept =
      known === used || !(isLong(value) || (Array.isArray(value) && value.some(isLong)));
    Object.defineProperty(shown, key, {
      value: isKept ? value : [value].flat().flatMap(parts),
      enumerable: true
    });
  }
  // An entry lost its label or its marks, or was several lines.
  const few = entries.length <= 200 ? entries.filter(({ letters }) => letters) : [];
  const inEntry = (letters, line) =>
    few.find(
      one =>
        (letters.length > 11 && one.letters.includes(letters)) ||
        (letters.endsWith(one.letters) &&
          // `Prompt 1:` in front of it.
          (letters.length - one.letters.length < 4 ||
            /starter|prompt|question|example|beispiel|frage/i.test(line.slice(0, 60))))
    )?.known;
  const missing = [];
  const rest = { all: 0, left: 0, first: '' };
  for (const line of text.split(/\r?\n/)) {
    const letters = lettersOf(line);
    if (!letters || /^[ \t>]*(?:```|~~~)[\w-]*[ \t]*$/.test(line)) continue;
    const size = line.trim().length;
    rest.all += size;
    const isName = line.length <= 120 && names.has(lettersOf(line.split(/[(:：–—]| - /, 1)[0]));
    const value = lettersOf(line.slice(line.search(/[:：]/) + 1));
    const known =
      [used, other].find(set => set.has(letters)) ??
      (isName ? [used, other].find(set => set.has(value)) : undefined) ??
      inEntry(lettersOf(line.replace(/^[ \t]*\d{1,3}[.)][ \t]/, '')), line);
    if (known === used) continue;
    // The name of a part, also `INSTRUCTIONS (copy this)`.
    const isBare =
      names.has(letters) ||
      (!line.includes('(') && Object.hasOwn(found, fieldOf(line) ?? '')) ||
      (SAYS_COPY.test(line) && line.trim().length <= 60);
    if (!known && (shownNames.has(letters) || ((isName || fieldOf(line)) && isBare))) continue;
    rest.left += size;
    rest.first ||= line.trim().slice(0, 80);
    if (!known) missing.push(line.trim());
  }
  if (missing.length > 0) shown[NOT_READ] = inParts(missing);
  return { root: shown, rest };
}

/** The comments of a YAML or TOML file: its values do not hold them. */
const commentsOf = (path, text) =>
  /\.json$/i.test(path)
    ? ''
    : text
        .split(/\r?\n/)
        .filter(line => /^[ \t]*#/.test(line))
        .join('\n');

/**
 * What one file says of a GPT.
 *
 * @returns {{root: unknown, found: object, isClear: boolean, isWhole?: boolean, title?: string}}
 *   `root` is what goes into the ledger, `found` where the fields stand in it,
 *   `isClear` whether nothing but a GPT is written like this, `rest` what {@link withRest} says.
 */
export function readFields(files, path) {
  const data = dataOf(files, path);
  if (isObject(data)) {
    const found = fieldsIn(data);
    const isClear = Boolean(found.instructions);
    const hasFields = Object.keys(found).length > 0 && !isNamedSo(files.nameOf(path));
    if (isClear || DATA.test(path) || hasFields) {
      const { root } = withRest(commentsOf(path, files.text(path)), data, found);
      return { root, found, isClear };
    }
  }
  const text = files.text(path);
  if (/\.toml$/i.test(path)) {
    const at = '/(text)';
    return {
      root: { '(text)': text },
      found: { instructions: { at, value: text } },
      isClear: false,
      isWhole: true
    };
  }
  const { data: front, body: whole } = splitFrontMatter(files, text);
  const body = withoutFence(whole);
  const form = readHeadings(body);
  if (form) {
    const root = { ...front, ...form.root };
    // A field that stands in both places keeps both.
    const twice = Object.keys(front).filter(key => Object.hasOwn(form.root, key));
    for (const key of twice) root[`${key} (front matter)`] = front[key];
    const found = fieldsIn(root);
    const comments = commentsOf(path, text.slice(0, text.length - whole.length));
    return {
      ...withRest(`${comments}\n${body}`, root, found, [form.title]),
      found,
      isClear: true,
      title: form.title,
      hasHeadings: true
    };
  }
  let key = '(text)';
  while (Object.hasOwn(front, key)) key = `(${key})`;
  const { instructions: _other, ...found } = fieldsIn(front);
  const comments = commentsOf(path, text.slice(0, text.length - whole.length));
  const places = { ...found, instructions: { at: `/${key}`, value: body } };
  return {
    root: withRest(comments, { ...front, [key]: whole }, places).root,
    found: places,
    isClear: TO_A_MODEL.test(body)
  };
}

/** Files called like this say how the GPT is set up, also when they say nothing else. */
const IS_SETUP =
  /^(gpt|config|configuration|konfiguration|settings|einstellungen|meta|metadata|profile)$/;

/** A JSON, YAML or TOML file beside the instructions that says more about the GPT. */
function isAboutTheGpt(files, path) {
  if (inKnowledgeFolder(path) || !(DATA.test(path) || /\.toml$/i.test(path))) return false;
  const data = dataOf(files, path);
  if (!isObject(data) || isApi(data)) return false;
  const keys = Object.keys(data);
  const isKnown = key => fieldOf(key) || isSignInField(key);
  if (keys.length > 0 && keys.every(isKnown)) return true;
  const fields = Object.keys(fieldsIn(data));
  const stem = spoken(stemOf(files.nameOf(path))).replace(/[^\p{L}]+/gu, '');
  return (
    (IS_SETUP.test(stem) && fields.length > 0) ||
    (fields.length > 1 && fields.some(field => ['starters', 'capabilities'].includes(field))) ||
    // A name, a description and what only a GPT has beside them.
    (fields.includes('name') &&
      keys.filter(isKnown).length > 3 &&
      keys.some(key => ['actions', 'knowledge'].includes(fieldOf(key))))
  );
}

/** The text of a document that is one, whatever its folder. */
const readableText = (files, path) => (TEXT.test(path) ? shortText(files, path) : '');

/** Words that tell of the setup of a GPT, not of what it should know. */
const ABOUT_SETUP = new Set(
  'publish publishing publication deploy deployment setup build building builder install installation configure configuration config apikey apikeys oauth authentication veröffentlichen veröffentlichung einrichten einrichtung konfiguration bereitstellung anmeldung checklist checkliste guide guia guía anleitung listing submission launch walkthrough howto configuração configuracao instalação instalacao publicação publicacao implantação implantacao configuración configuracion instalación instalacion publicación publicacion configurazione installazione pubblicazione paramétrage installation publication'.split(
    ' '
  )
);

/** Among them those that name many other documents too. */
const SAYS_LITTLE = new Set(
  'checklist checkliste guide guia guía anleitung listing submission launch walkthrough howto'.split(
    ' '
  )
);
/** What only somebody who sets a GPT up does. */
const BUILDS = /(?<![\p{L}\d])(?:builder|paste|upload|einfügen|hochladen)(?![\p{L}\d])/iu;
const SAYS_PRIVACY =
  /(?<!\p{L})(?:privacy ?(?:policy|notice|statement)|datenschutz(?:erklärung|hinweise?)?|política de privacidade?|politique de confidentialité|informativa (?:sulla )?privacy)(?!\p{L})/u;
/** A folder that is there for the knowledge alone; `docs` can hold anything. */
const ONLY_KNOWLEDGE = /knowledge|wissen/;
const inOwnFolder = path => foldersOf(path).some(folder => ONLY_KNOWLEDGE.test(spoken(folder)));
/** `knowledge-hotels.md`, not `knowledge-files.md`, which can be about them. */
const isCalledKnowledge = name =>
  /^(?:knowledge|wissen)[-_ ](?!files?|base|list|setup|upload)/i.test(name);

/**
 * Whether a document tells how the GPT was made, not what it should know.
 *
 * @returns {{fields: string[], isAdvice: boolean, isAddition: boolean, isStarters: boolean,
 *   starters: {title?: string, text: string}[], isPrivacy: boolean}}
 *   `fields` are the settings it has headings for. `isAdvice`: it is about publishing,
 *   keys or building. `isAddition`: it is a text for the end or the start of the
 *   instructions. `isStarters`: it is called like the starters, and `starters` are those in
 *   it when its list is clear. `isPrivacy`: it is called like the privacy policy.
 * @param {boolean} [isRead] - The instructions or a list name the file, so it is knowledge
 *   unless its headings are those of a setup.
 */
export function aboutTheSetup(files, path, instructions = '', isRead = false) {
  const isKnowledge = inOwnFolder(path) || isCalledKnowledge(files.nameOf(path));
  const text = isKnowledge ? '' : readableText(files, path);
  const named = text ? fieldsNamed(text) : [];
  const isForm =
    !isRead &&
    named.length > 2 &&
    named.some(field => ['starters', 'capabilities'].includes(field));
  const words = wordsIn(stemOf(files.nameOf(path)));
  const isNamedForPart = /\b(actions?|knowledge files?)\b/.test(words.join(' '));
  const headings = settingsInHeadings(text);
  const told = /(?<![\p{L}\d])(?:custom |chat)?gpts?(?![\p{L}\d])/iu.test(text)
    ? settingsIn(text, true)
    : [];
  const isNamedFor =
    !isRead &&
    (isNamedForPart ||
      words.some(word => ABOUT_SETUP.has(word) && !SAYS_LITTLE.has(word)) ||
      (words.some(word => SAYS_LITTLE.has(word)) &&
        (told.length > 1 || BUILDS.test(text.slice(0, 100_000)))) ||
      /\b(api keys?|release notes)\b/.test(words.join(' ')));
  const isSetup =
    told.length > 3 ||
    (headings.length > 1 && headings.some(field => ['starters', 'capabilities'].includes(field))) ||
    (headings.includes('actions') && settingsIn(text).includes('signIn'));
  const stem = stemOf(files.nameOf(path));
  const isStarters =
    SAYS_STARTERS.test(wordsIn(stem).join(' ')) ||
    (inKnowledgeFolder(path) && fieldOf(stem) === 'starters');
  const isAdded = !isRead && isAddition(text, instructions && files.nameOf(instructions));
  return {
    fields: isForm ? named : [],
    isAdvice:
      !isForm &&
      !isStarters &&
      !isAdded &&
      (isNamedFor || isSetup) &&
      (/(?<![\p{L}\d])(custom |chat)?gpts?(?![\p{L}\d])/iu.test(text) ||
        // What a GPT has actions and knowledge files in.
        (isNamedForPart &&
          /(?<![\p{L}\d])(openapi|authentication|auth type|knowledge files?|instructions)(?![\p{L}\d])/iu.test(
            text
          ))),
    isAddition: isAdded,
    isStarters,
    starters: isStarters ? startersIn(readableText(files, path)) : [],
    isPrivacy: !isRead && !isKnowledge && SAYS_PRIVACY.test(words.join(' '))
  };
}

/** `Trips_Conversation_Starters.md`: words for the starters behind a name. */
const SAYS_STARTERS =
  /(?<!\p{L})(?:conversation ?(?:starters?|openers?)|gesprächs(?:starter|aufhänger|einstiege)|unterhaltungsstarter|einstiegsfragen|iniciadores de conversa\p{L}*|开场白)(?!\p{L})/u;

/** A text on the work is no description: that one is short, and has no headings but its title. */
const isReport = text =>
  !readHeadings(text, 'description') &&
  (text.length > 3000 ||
    (text.length > 400 && (text.match(/^#{1,6}[ \t]/gm) ?? []).length > 2) ||
    (text.length > 200 &&
      (text.match(/^#{1,6}[ \t]/gm) ?? []).length > 1 &&
      /(?<![\p{L}\d])(?:completed|implemented|milestones?|next steps|project summary|deliverables|abgeschlossen|umgesetzt|nächste schritte|concluído|completado)(?![\p{L}\d])/iu.test(
        text
      )));

/** A file that holds one field and is called like it, such as `Conversation Starters`. */
function fieldFile(files, path) {
  const name = files.nameOf(path);
  if (inKnowledgeFolder(path) || (ENDING.test(name) && !TEXT.test(name) && !DATA.test(name))) {
    return undefined;
  }
  // `prompt-description-short.md` tells about the prompt.
  const words = wordsIn(stemOf(name)).filter(word => word && !isLengthWord(word));
  const others = words.filter(word => !isInstructionWord(word));
  const field =
    fieldOf(stemOf(name)) ??
    fieldOf(words.join(' ')) ??
    (fieldOf(others.join(' ')) === 'description' ? 'description' : undefined);
  if (field === 'description' && TEXT.test(name) && isReport(shortText(files, path)))
    return undefined;
  return ['name', 'description', 'starters', 'capabilities', 'model'].includes(field)
    ? field
    : undefined;
}

/** Whether a text is called like another one, only that it is the description: `trips-description.md`. */
function isDescriptionBeside(files, path, others) {
  const plain = file =>
    wordsIn(stemOf(files.nameOf(file)))
      .filter(word => word && !isLengthWord(word) && !isInstructionWord(word))
      .filter(word => !SAYS_DESCRIPTION.has(word))
      .join(' ');
  return (
    wordsIn(stemOf(files.nameOf(path))).some(word => SAYS_DESCRIPTION.has(word)) &&
    others.some(
      other =>
        plain(other) === plain(path) &&
        !wordsIn(stemOf(files.nameOf(other))).some(word => SAYS_DESCRIPTION.has(word))
    )
  );
}

/** Where the title of a text and what stands around the entries of a list are in what {@link readFieldFile} returns. */
export const HEADINGS = '(headings)';

/** The fields of a file that stands beside the instructions, as {@link readFields} has them. */
export function readFieldFile(files, path) {
  const data = dataOf(files, path);
  if (isObject(data)) {
    const found = fieldsIn(data);
    return { root: withRest(commentsOf(path, files.text(path)), data, found).root, found };
  }
  const field = fieldFile(files, path) ?? 'description';
  const text = files.text(path);
  const isList = field === 'starters' || field === 'capabilities';
  const form = isList || !TEXT.test(path) ? null : readHeadings(text, field);
  const own = form?.root ?? (isList || data !== undefined ? null : readFieldLines(text, field));
  if (own) {
    const found = fieldsIn(own);
    return { ...withRest(text, own, found, [form?.title ?? '']), found };
  }
  // The title of a file with a description is no part of it.
  const [, title, rest] = isList
    ? []
    : (/^\s*#{1,6}[ \t]+(\S[^\n]*)\n([^]*\S)\s*$/.exec(text) ?? []);
  const body = title ? rest.trim() : text.trim();
  const list = isList && !Array.isArray(data) ? listOf(text, field) : undefined;
  const value = Array.isArray(data) ? data : (list?.entries ?? body);
  const around = Array.isArray(data) ? [] : (list?.around ?? (title ? [title.trim()] : []));
  const found = { [field]: { at: `/${field}`, value } };
  const root = { [field]: value, ...(around.length > 0 && { [HEADINGS]: around }) };
  return { ...(Array.isArray(data) ? { root } : withRest(text, root, found)), found };
}

/**
 * Which file is what.
 *
 * @returns {{instructions?: string, api?: string, fields?: string[], skipped?: string[],
 *   empty?: string[], knowledge?: string[], brokenApis?: string[], unknown?: string[],
 *   versions?: string[], listedAsKnowledge?: Map<string, string>, isMarked?: boolean, apiParts?: string[], isNamedApi?: boolean, skills?: string[],
 *   isInstructionsLike?: boolean, problem?: Message|string}}
 *   `fields` say more about the GPT, `skipped` are about the folder, `brokenApis` are API
 *   descriptions nobody can read, `unknown` are files of a kind ChatGPT does not take.
 *   `versions` are longer or shorter texts of the same instructions; one that a list names
 *   as knowledge is among the `knowledge`, with the list in `listedAsKnowledge`. `apiParts`: the API
 *   descriptions that were not chosen, `skills` the files of skills beside the GPT.
 *   `isGuess`: the `versions` are other texts that may be the instructions, `copies` hold the
 *   same text. `plugins`: those beside the GPT, `isOfGpt`: more than a text says that it is one.
 *   `isInstructionsLike`: a file called like instructions is there, also with a `problem`;
 *   then `texts` are the files that may be the instructions.
 *   `problem` is why the files cannot be read as one GPT, or `''` when
 *   nothing suggests that they are one.
 */
export function sortLooseFiles(files) {
  const skills = skillFiles(files);
  const plugins = pluginsIn(files, skills);
  const inPlugins = new Set(plugins.flatMap(plugin => plugin.files));
  const all = files.paths.filter(path => !skills.includes(path) && !inPlugins.has(path));
  const empty = all.filter(
    path => files.bytes(path).length < 100 && /^\s*$/.test(files.text(path))
  );
  const filled = all.filter(path => !empty.includes(path));
  const isAbout = path =>
    !inKnowledgeFolder(path) &&
    (ABOUT_THE_FOLDER.test(files.nameOf(path)) || files.nameOf(path).startsWith('.')) &&
    // `instructions/security.md` is a part of the instructions.
    !(/^security/i.test(files.nameOf(path)) && isNamedSo(foldersOf(path).at(-1) ?? ''));
  const skipped = filled.filter(isAbout);
  const paths = filled.filter(path => !skipped.includes(path));

  const hasEnding = path => ENDING.test(files.nameOf(path));
  const isData = path => DATA.test(path) || /\.toml$/i.test(path) || !hasEnding(path);
  const apis = paths.filter(path => isData(path) && isApi(dataOf(files, path)));
  const rest = paths.filter(path => !apis.includes(path));
  const isText = path => TEXT.test(path) || (!hasEnding(path) && shortText(files, path) !== '');
  const named = rest.filter(
    path =>
      fieldFile(files, path) ||
      (isText(path) &&
        !inKnowledgeFolder(path) &&
        isDescriptionBeside(files, path, rest.filter(isText)) &&
        !isReport(shortText(files, path)))
  );
  const candidates = rest.filter(
    path =>
      !named.includes(path) &&
      !inKnowledgeFolder(path) &&
      (isText(path) || (DATA.test(path) && fieldsIn(dataOf(files, path)).instructions))
  );
  const isForm = path => isText(path) && readFields(files, path).hasHeadings;
  /** A configuration with the instructions in it: a README beside it only tells about it. */
  const isConfig = path => DATA.test(path) && !isText(path) && candidates.includes(path);
  // One document can hold the whole GPT under its headings, in a folder for
  // documents or as the README, when no file looks like the instructions.
  if (!candidates.some(path => isNamedSo(files.nameOf(path)) || isForm(path) || isConfig(path))) {
    const inside = rest.filter(path => inKnowledgeFolder(path) && isNamedForGpt(files, path));
    const readmes = skipped.filter(isForm);
    const [form, ...more] = inside.length > 0 ? inside : readmes;
    if (form && more.length === 0) {
      candidates.push(form);
      if (skipped.includes(form)) skipped.splice(skipped.indexOf(form), 1);
    }
  }
  if (candidates.length === 0) {
    const [blank] = empty.filter(path => isNamedSo(files.nameOf(path)));
    if (blank) return { problem: say`${blank} is empty.` };
    const [about] = skipped;
    const [section] = filled.filter(
      path => isText(path) && fieldsNamed(readableText(files, path)).includes('instructions')
    );
    if (section) {
      return {
        problem: say`${section} has a heading for the instructions, but this importer cannot tell which text belongs to it. Copy the instructions into a file of their own.`
      };
    }
    if (about && apis.length === 0) {
      return { problem: say`Nothing says that ${about} holds the instructions of a GPT.` };
    }
    return {
      problem:
        apis.length > 0 ? say`No text file with instructions lies beside the API description.` : ''
    };
  }
  const isInstructionsLike = candidates.some(path => isNamedSo(files.nameOf(path)));
  const configs = rest.filter(path => DATA.test(path) || /\.toml$/i.test(path));
  const chosen =
    apis.length > 1
      ? chooseApi(
          apis.map(path => ({ path, root: dataOf(files, path) })),
          configs.map(path => dataOf(files, path))
        )
      : { path: apis[0], others: [], isNamed: false };
  if (!chosen) {
    return {
      isInstructionsLike,
      problem: say`There are ${apis.length} API descriptions: ${listed(apis, 5)}. Leave only the one of the GPT, or one that holds the operations of all.`
    };
  }

  const readable = new Map(candidates.map(path => [path, readFields(files, path)]));
  const forms = candidates.filter(
    path => readable.get(path).hasHeadings || (DATA.test(path) && readable.get(path).isClear)
  );
  const called = candidates.filter(path => isNamedSo(files.nameOf(path)));
  const isLibrary = path =>
    IS_LIBRARY.test(wordsIn(stemOf(files.nameOf(path))).join(' ')) ||
    (stemOf(files.nameOf(path)).toLowerCase() === 'prompts' && called.length > 1);
  const real = called.filter(path => !isLibrary(path));
  // `custom-gpt.md` says so too, when no file is called like instructions.
  const ofGpt = candidates.filter(path => isNamedForGpt(files, path));
  // The record of a GPT, or the text its configuration names, is one, whatever lies beside it.
  const records = candidates.filter(path => isFlatRecord(dataOf(files, path)));
  const stated = namedByConfig(files, candidates, configs);
  const byName =
    records.length === 1
      ? records
      : stated
        ? [stated, ...called.filter(path => path !== stated)]
        : ([real, called, ofGpt].find(list => list.length > 0) ?? []);
  const [first, ...more] = [byName, forms, candidates].find(list => list.length > 0);
  const textOf = path => plainText(readable.get(path)?.found.instructions?.value).trim();
  const plainOf = path => textOf(path).replace(/[\s#*_`]+/g, '');
  const isSame = (a, b) => plainOf(a) === plainOf(b);
  // The same text as `.md` and `.txt`.
  const copies = more.filter(
    (path, at) =>
      !readable.get(path).hasHeadings &&
      [first, ...more.slice(0, at)].some(one => isSame(one, path))
  );
  let instructions = first;
  let rivals = more.filter(path => !copies.includes(path));
  let versions = [];
  let isGuess = false;
  /** The version that its name or a note about the setup says to paste into ChatGPT. */
  const marked =
    rivals.length > 0
      ? (stated ?? markedForPaste(files, [instructions, ...rivals], filled))
      : undefined;
  if (marked) {
    versions = [instructions, ...rivals].filter(path => path !== marked);
    instructions = marked;
    rivals = [];
  }
  if (rivals.length > 0 && areVersions([instructions, ...rivals])) {
    [instructions, ...versions] = byFit(
      [instructions, ...rivals],
      path => plainText(readable.get(path).found.instructions?.value).trim().length
    );
    rivals = [];
  }
  const texts = [instructions, ...rivals];
  if (rivals.length > 0 && areSeveralGpts(files, texts, readable)) {
    return {
      isInstructionsLike,
      texts,
      problem: say`This upload seems to hold several GPTs: ${listed([instructions, ...rivals], 5)}.`
    };
  }
  if (rivals.length > 0) {
    const likely = mostLikely(files, texts, readable);
    if (!likely) {
      return {
        isInstructionsLike,
        texts,
        problem: texts.every(path => forms.includes(path))
          ? say`This upload seems to hold several GPTs: ${listed(texts, 5)}.`
          : say`Each of these may be the instructions: ${listed(texts, 5)}. If they are parts of one text, put them into one file. If one of them is the right one, leave the others out.`
      };
    }
    isGuess = true;
    versions = texts.filter(path => path !== likely);
    instructions = likely;
  }
  const { isClear } = readable.get(instructions);
  const hasSign = isClear || byName.length > 0 || apis.length > 0 || named.length > 0;
  if (!hasSign) {
    return { problem: say`Nothing says that ${instructions} holds the instructions of a GPT.` };
  }
  const spare = rest.filter(
    path => path !== instructions && ![named, versions, copies].some(list => list.includes(path))
  );
  /** Versions of the instructions that a list in the upload names as knowledge, and that list. */
  const asKnowledge = new Map(
    versions.flatMap(path => {
      const list = listOfKnowledge(files, path, [instructions, ...versions], filled);
      return list ? [[path, list]] : [];
    })
  );
  const metadata = spare.filter(path => isAboutTheGpt(files, path));
  const others = spare.filter(path => !metadata.includes(path));
  const brokenApis = others.filter(path => isBrokenApi(files, path));
  const unknown = others.filter(path => hasEnding(path) && !isDocument(path));
  const left = [...brokenApis, ...unknown];
  return {
    instructions,
    versions: versions.filter(path => !asKnowledge.has(path)),
    listedAsKnowledge: asKnowledge,
    isMarked: Boolean(marked),
    isGuess,
    copies,
    plugins,
    skills,
    /** Beside a plugin, a text to a model can be a part of it. More has to say that it is a GPT. */
    isOfGpt:
      Boolean(chosen.path || readable.get(instructions).hasHeadings) ||
      /(?<![a-z])(?:custom[-_ ]?)?(?:chat)?gpts?(?![a-z])/i.test(instructions) ||
      wordsIn(stemOf(files.nameOf(instructions))).some(word =>
        /^(?:instructions?|anweisung(?:en)?|instruktionen)$/.test(word)
      ),
    isSure: isClear || byName.length > 0,
    isInstructionsLike,
    api: chosen.path,
    apiParts: chosen.others,
    isNamedApi: chosen.isNamed,
    fields: [...named, ...metadata],
    knowledge: [...others.filter(path => !left.includes(path)), ...asKnowledge.keys()],
    brokenApis,
    unknown,
    skipped,
    empty
  };
}

/** Whether a line names a file. Two of one name are told apart by their folder only. */
function namesFile(files, line, path, others) {
  const nameOf = one => files.nameOf(one).toLowerCase();
  const isAlone = others.every(one => one === path || nameOf(one) !== nameOf(path));
  const name = isAlone ? nameOf(path) : path.split('/').slice(-2).join('/').toLowerCase();
  return line.toLowerCase().includes(name);
}

/** The file that names a version of the instructions among the knowledge files. */
function listOfKnowledge(files, path, versions, all) {
  const isNamed = line => namesFile(files, line, path, versions);
  return all
    .filter(file => !versions.includes(file))
    .find(file => {
      if (listsAsKnowledge(readableText(files, file), isNamed)) return true;
      const data = DATA.test(file) ? dataOf(files, file) : undefined;
      const list = isObject(data) ? fieldsIn(data).knowledge?.value : undefined;
      return [list ?? []]
        .flat()
        .some(entry => isNamed(plainText(isObject(entry) ? (entry.name ?? entry.file) : entry)));
    });
}

/**
 * Of several texts the only one that is meant to go into ChatGPT: by a word in
 * its name or its folder, or by a line in another file such as "Paste `short.md`".
 */
function markedForPaste(files, paths, all) {
  if (
    !paths.every(
      path => isNamedSo(files.nameOf(path)) || withoutLength(path) === withoutLength(paths[0])
    )
  )
    return undefined;
  const byWord = paths.filter(path =>
    path.split('/').some(part => wordsIn(stemOf(part)).some(word => SAYS_PASTE.has(word)))
  );
  if (byWord.length === 1 && areVersions(paths)) return byWord[0];
  const lines = all
    .filter(path => !paths.includes(path))
    .flatMap(path => readableText(files, path).split('\n'))
    .filter(line => PASTE.test(line.slice(0, 400)))
    .map(line => line.slice(0, 400).toLowerCase());
  const byNote = paths.filter(path => lines.some(line => namesFile(files, line, path, paths)));
  return byNote.length === 1 ? byNote[0] : undefined;
}
const PASTE = /(?<![\p{L}\d])(paste|copy|einfügen|kopier\p{L}*|füge)(?![\p{L}\d])/iu;

/** The text that fits the field for the instructions first: the longest that does, else the shortest. */
function byFit(paths, lengthOf) {
  const fits = path => lengthOf(path) <= FIELD_LENGTH;
  return [...paths].sort((a, b) => {
    if (fits(a) !== fits(b)) return fits(a) ? -1 : 1;
    return fits(a) ? lengthOf(b) - lengthOf(a) : lengthOf(a) - lengthOf(b);
  });
}

/** The folders a skill keeps its own files in. */
const IN_SKILL = /^(references?|scripts|agents|assets|templates|examples)\//i;

/** `gpt-instructions.md`, or a document with the headings of a GPT. */
function isNamedForGpt(files, path) {
  if (!TEXT.test(path)) return false;
  const words = wordsIn(stemOf(files.nameOf(path)));
  return (
    (words.some(word => /^(?:custom|chat)?gpts?$/.test(word)) &&
      // `custom-gpt.md` has no other word.
      (words.some(isInstructionWord) || words.every(word => SAYS_NOTHING.has(word)))) ||
    Boolean(shortText(files, path) && readFields(files, path).hasHeadings)
  );
}

/** What a plugin keeps in its folder. */
const IN_PLUGIN =
  /^(?:(?:\.(?:codex|claude)-plugin|skills|hooks|assets|agents|commands|scripts)\/|\.?mcp\.json$|\.app\.json$|plugin\.json$)/i;

/** The plugins in the upload with their own files; the `skills` in them are listed apart. */
function pluginsIn(files, skills) {
  const roots = new Map();
  for (const path of manifestPaths(files)) {
    roots.set(rootOf(path), [...(roots.get(rootOf(path)) ?? []), path]);
  }
  return [...roots].map(([root, manifests]) => ({
    manifests,
    name:
      manifests.map(path => plainText(files.json(path)?.name).trim()).find(Boolean) || manifests[0],
    files: files.paths.filter(
      path =>
        nearest([...roots.keys()], path) === root &&
        !skills.includes(path) &&
        IN_PLUGIN.test(path.slice(root.length)) &&
        !isNamedForGpt(files, path)
    )
  }));
}

/** Words of a text that is not the current one, or not the one of the GPT. */
const SAYS_OTHER = new Set(
  'old older alt archive archived archiv backup bak draft entwurf deprecated legacy previous former test tests example examples beispiel sample template vorlage mega master user bonus alternative alternate'.split(
    ' '
  )
);
const PART = /(?:^|[^a-z])(?:part|teil|section|parte|partie)?[-_ ]?\d{1,2}(?!\d)/i;

/** The names people gave the GPTs, one for each text, or `''`. */
const gptNames = (files, paths, readable) =>
  paths.map(path => {
    const name = readable.get(path)?.found.name?.value ?? nameInFile(files.nameOf(path));
    const words = wordsIn(plainText(name)).filter(
      word => word && !SAYS_OTHER.has(word) && !isLengthWord(word) && !/^v?\d+$/.test(word)
    );
    return words.join(' ');
  });

/** Whether texts belong to GPTs of their own: by their names, or by one file name in folders side by side. */
function areSeveralGpts(files, paths, readable) {
  const forms = paths.filter(path => readable.get(path)?.found.name);
  if (new Set(gptNames(files, forms, readable)).size > 1) return true;
  const isOld = path =>
    path.split('/').some(part => wordsIn(stemOf(part)).some(word => SAYS_OTHER.has(word)));
  const current = paths.filter(path => !isOld(path));
  const stems = current.map(path => stemOf(files.nameOf(path)).toLowerCase());
  const dirs = current.map(dirOf);
  /** What the folder is about, or `''` for `docs`, `prompts` or `v2`. */
  const topicOf = dir => {
    const folder = dir.split('/').at(-2) ?? '';
    return TECHNICAL_FOLDER.test(folder) || /^v?\d/i.test(folder) ? '' : nameInFile(`${folder}.`);
  };
  const topics = dirs.map(topicOf);
  return stems.some((stem, at) =>
    stems.some(
      (other, index) =>
        index > at &&
        (other === stem || (topics[at] && topics[index] && topics[at] !== topics[index])) &&
        !dirs[at].startsWith(dirs[index]) &&
        !dirs[index].startsWith(dirs[at])
    )
  );
}

/**
 * Of texts that may all be the instructions of one GPT the one whose name and
 * form say it best, or `undefined` when two are as good or they are parts.
 */
function mostLikely(files, paths, readable) {
  const names = gptNames(files, paths, readable);
  if (new Set(names.filter(Boolean)).size > 1) return undefined;
  const stems = paths.map(path => stemOf(files.nameOf(path)));
  const isVersion = stem => /(?:^|[^a-z])v(?:ersion)?[-_ ]?\d/i.test(stem);
  if (stems.filter(stem => PART.test(stem) && !isVersion(stem)).length > 1) return undefined;
  const score = path => {
    const words = wordsIn(path.replace(/\.[a-z\d]{1,8}$/i, ''));
    const own = wordsIn(stemOf(files.nameOf(path)));
    const has = pattern => own.some(word => pattern.test(word));
    const { hasHeadings, isClear } = readable.get(path) ?? {};
    const [, number = 0] = /(?:^|[^a-z])v(?:ersion)?[-_ ]?(\d{1,3})/i.exec(own.join(' ')) ?? [];
    return (
      (has(/^(?:instructions?|anweisung(?:en)?|instruktionen)$/) ? 3 : 0) +
      (has(/^system/) ? 1 : 0) +
      (has(/^(?:system)?prompts?$/) ? 1 : 0) +
      (words.some(word => /^(?:custom|chat)?gpts?$/.test(word)) ? 1 : 0) +
      (hasHeadings ? 2 : isClear ? 1 : 0) +
      Number(number) / 1000 -
      (words.some(word => SAYS_OTHER.has(word)) ? 5 : 0)
    );
  };
  const [best, second] = paths
    .map(path => ({ path, points: score(path) }))
    .sort((a, b) => b.points - a.points);
  return best.points > second.points ? best.path : undefined;
}

/** `instructions_file` in a configuration. */
export const NAMES_INSTRUCTIONS =
  /^(?:system[-_ ]?)?(?:instructions?|prompt)(?:[-_ ]?(?:file|path|source|ref))?$/i;

/** The text a configuration names: `"instructions_file": "prompts/desk.md"`. */
function namedByConfig(files, paths, configs) {
  const values = configs.flatMap(path => {
    const data = dataOf(files, path);
    const tables = [data, ...(isObject(data) ? Object.values(data) : [])].filter(isObject);
    return tables.flatMap(table =>
      Object.entries(table)
        .filter(([key, value]) => typeof value === 'string' && NAMES_INSTRUCTIONS.test(key))
        .map(([, value]) => value.trim().replace(/^\.\//, '').toLowerCase())
    );
  });
  const ends = value => path => `/${path.toLowerCase()}`.endsWith(`/${value}`);
  const names = values.filter(value => value && value.length < 300);
  const found = paths.filter(path => names.some(value => ends(value)(path)));
  // The file can lie in another folder than the configuration says.
  const alike = paths.filter(path => names.some(value => ends(value.split('/').at(-1))(path)));
  return [found, alike].find(list => list.length === 1)?.[0];
}

/**
 * The files of skills in the upload. One at the top of it has only the
 * folders skills have: the rest may be the GPT.
 */
function skillFiles(files) {
  const skills = files.paths.filter(isSkill);
  const folders = skills.map(dirOf);
  // Beside the instructions of a GPT, only the folders of a skill are its own.
  const holdsGpt = folder =>
    files.paths.some(
      path =>
        path.startsWith(folder) &&
        !isSkill(path) &&
        nearest(folders, path) === folder &&
        !IN_SKILL.test(path.slice(folder.length)) &&
        isNamedForGpt(files, path)
    );
  const isTop = folder => files.paths.every(path => path.startsWith(folder)) || holdsGpt(folder);
  return files.paths.filter(path =>
    skills.some(skill => {
      const folder = dirOf(skill);
      if (path === skill) return true;
      if (!path.startsWith(folder)) return false;
      return !isTop(folder) || IN_SKILL.test(path.slice(folder.length));
    })
  );
}

/** What to do with a GPT that exists only as files, for the message of a refused upload. */
export function howToUploadLooseFiles(files) {
  const { problem } = sortLooseFiles(files);
  return joined([
    say`A custom GPT can be uploaded as the JSON answers of the Compliance API, as the plugin ZIP that OpenAI creates, or as the GPT record of the ChatGPT web app.`,
    say`If it exists only as files, put its instructions into one text file called "instructions.txt" (.md and .toml work too), add at most one OpenAPI file (.json or .yaml) and its documents, and upload one GPT at a time.`,
    problem,
    say`What no file holds, such as the description, the conversation starters, the capabilities, the sign-in of an action or the sharing, you find in the product the files come from, such as ChatGPT.`
  ]);
}

/**
 * A knowledge file under a name iHub can read. A text without an ending gets
 * one: iHub tells by it how to read a file.
 */
export function knowledgeName(files, path) {
  const name = files.nameOf(path);
  return !ENDING.test(name) && shortText(files, path) !== '' ? `${name}.txt` : name;
}

/** `{name, from}`: the name of the GPT, and where it was found: `file`, `folder`, `readme` or nowhere. */
export function nameOfLooseFiles(files, path) {
  const inFile = nameInFile(files.nameOf(path));
  if (inFile) return { name: inFile, from: 'file' };
  const folder = foldersOf(path)
    .map(part => part.replace(/\.zip$/i, ''))
    .reverse()
    .find(part => nameInFile(`${part}.`) && !TECHNICAL_FOLDER.test(part));
  if (folder) return { name: folder, from: 'folder' };
  const [title] = files.paths
    .filter(file => /^readme(\.\w+)?$/i.test(files.nameOf(file)))
    .sort((a, b) => a.length - b.length)
    .map(file => titleOf(shortText(files, file)))
    .filter(Boolean);
  return title && title.length <= 80 && !fieldOf(title)
    ? { name: title, from: 'readme' }
    : { name: 'Imported GPT', from: '' };
}
