// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../../exportFiles.js';
import { joined, say } from '../../messages.js';
import { foldersOf, listed, spoken } from '../support.js';
import { entriesOf, fieldOf, fieldsIn } from './fields.js';
import { fieldsNamed, readHeadings } from './headings.js';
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
const SAYS_NOTHING = new Set('gpt custom my the of for text txt'.split(' '));
const KNOWLEDGE_FOLDER = /^(knowledge|files|documents|docs|wissen|dateien|dokumente)$/;
/** How a text to a model starts, and hardly any other. */
const TO_A_MODEL =
  /^\W*(you are|act as|du bist|sie sind|your (role|task|job) is|deine (rolle|aufgabe) ist) (an?|the|my|our|ein|eine|der|die|das|to|es)\b/i;

const stemOf = name => name.replace(ENDING, '');
const isInstructionWord = word => SAYS_INSTRUCTIONS.has(word.toLowerCase());
const isNamedSo = name => wordsIn(stemOf(name)).some(isInstructionWord);

/** The name of the GPT as its file says it, without the words for "instructions". */
function nameInFile(name) {
  const words = stemOf(name)
    .split(/[\s_.-]+/)
    .filter(word => word && !isInstructionWord(word));
  return words.every(word => SAYS_NOTHING.has(word.toLowerCase())) || fieldOf(words.join(' '))
    ? ''
    : words.join(' ');
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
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

/**
 * What one file says of a GPT.
 *
 * @returns {{root: unknown, found: object, isClear: boolean, isWhole?: boolean, title?: string}}
 *   `root` is what goes into the ledger, `found` where the fields stand in it,
 *   `isClear` whether nothing but a GPT is written like this.
 */
export function readFields(files, path) {
  const data = dataOf(files, path);
  if (isObject(data)) {
    const found = fieldsIn(data);
    const isClear = Boolean(found.instructions);
    if (isClear || DATA.test(path)) return { root: data, found, isClear };
    if (Object.keys(found).length > 0 && !isNamedSo(files.nameOf(path))) {
      return { root: data, found, isClear };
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
  const { data: front, body } = splitFrontMatter(files, text);
  const form = readHeadings(body);
  if (form) {
    const root = { ...front, ...form.root };
    // A field that stands in both places keeps both.
    const twice = Object.keys(front).filter(key => Object.hasOwn(form.root, key));
    for (const key of twice) root[`${key} (front matter)`] = front[key];
    return { root, found: fieldsIn(root), isClear: true, title: form.title, hasHeadings: true };
  }
  let key = '(text)';
  while (Object.hasOwn(front, key)) key = `(${key})`;
  const { instructions: _other, ...found } = fieldsIn(front);
  return {
    root: { ...front, [key]: body },
    found: { ...found, instructions: { at: `/${key}`, value: body } },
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
  if (keys.length > 0 && keys.every(fieldOf)) return true;
  const fields = Object.keys(fieldsIn(data));
  const stem = spoken(stemOf(files.nameOf(path))).replace(/[^\p{L}]+/gu, '');
  return (
    (IS_SETUP.test(stem) && fields.length > 0) ||
    (fields.length > 1 && fields.some(field => ['starters', 'capabilities'].includes(field)))
  );
}

/** The text of a document that is one, whatever its folder. */
const readableText = (files, path) => (TEXT.test(path) ? shortText(files, path) : '');

/** Words that tell of the setup of a GPT, not of what it should know. */
const ABOUT_SETUP = new Set(
  'publish publishing publication deploy deployment setup build building builder install installation configure configuration config apikey apikeys oauth authentication veröffentlichen veröffentlichung einrichten einrichtung konfiguration bereitstellung anmeldung'.split(
    ' '
  )
);

/**
 * Whether a document tells how the GPT was made, not what it should know.
 *
 * @returns {{fields: string[], isAdvice: boolean}} `fields` are the settings it
 *   has headings for. `isAdvice`: it is about publishing, keys or building.
 */
export function aboutTheSetup(files, path) {
  const text = readableText(files, path);
  const named = text ? fieldsNamed(text) : [];
  const isForm =
    named.length > 2 && named.some(field => ['starters', 'capabilities'].includes(field));
  const words = wordsIn(stemOf(files.nameOf(path)));
  const isNamedFor =
    words.some(word => ABOUT_SETUP.has(word)) || /\bapi keys?\b/.test(words.join(' '));
  return {
    fields: isForm ? named : [],
    isAdvice:
      !isForm && isNamedFor && /\b(custom gpts?|chatgpt|gpt (editor|builder|store))\b/i.test(text)
  };
}

/** A file that holds one field and is called like it, such as `Conversation Starters`. */
function fieldFile(files, path) {
  const name = files.nameOf(path);
  if (inKnowledgeFolder(path) || (ENDING.test(name) && !TEXT.test(name) && !DATA.test(name))) {
    return undefined;
  }
  const field = fieldOf(stemOf(name));
  return ['name', 'description', 'starters', 'capabilities', 'model'].includes(field)
    ? field
    : undefined;
}

/** The fields of a file that stands beside the instructions, as {@link readFields} has them. */
export function readFieldFile(files, path) {
  const data = dataOf(files, path);
  if (isObject(data)) return { root: data, found: fieldsIn(data) };
  const field = fieldFile(files, path);
  const text = files.text(path);
  const isList = field === 'starters' || field === 'capabilities';
  const value = Array.isArray(data) ? data : isList ? entriesOf(text) : text.trim();
  return { root: { [field]: value }, found: { [field]: { at: `/${field}`, value } } };
}

/**
 * Which file is what.
 *
 * @returns {{instructions?: string, api?: string, fields?: string[], skipped?: string[],
 *   empty?: string[], knowledge?: string[], brokenApis?: string[], unknown?: string[],
 *   problem?: Message|string}}
 *   `fields` say more about the GPT, `skipped` are about the folder, `brokenApis` are API
 *   descriptions nobody can read, `unknown` are files of a kind ChatGPT does not take.
 *   `problem` is why the files cannot be read as one GPT, or `''` when
 *   nothing suggests that they are one.
 */
export function sortLooseFiles(files) {
  const all = files.paths;
  const empty = all.filter(
    path => files.bytes(path).length < 100 && /^\s*$/.test(files.text(path))
  );
  const filled = all.filter(path => !empty.includes(path));
  const isAbout = path =>
    !inKnowledgeFolder(path) &&
    (ABOUT_THE_FOLDER.test(files.nameOf(path)) || files.nameOf(path).startsWith('.'));
  const skipped = filled.filter(isAbout);
  const paths = filled.filter(path => !skipped.includes(path));

  const hasEnding = path => ENDING.test(files.nameOf(path));
  const isData = path => DATA.test(path) || /\.toml$/i.test(path) || !hasEnding(path);
  const apis = paths.filter(path => isData(path) && isApi(dataOf(files, path)));
  const rest = paths.filter(path => !apis.includes(path));
  const isText = path => TEXT.test(path) || (!hasEnding(path) && shortText(files, path) !== '');
  const named = rest.filter(path => fieldFile(files, path));
  const candidates = rest.filter(
    path =>
      !named.includes(path) &&
      !inKnowledgeFolder(path) &&
      (isText(path) || (DATA.test(path) && fieldsIn(dataOf(files, path)).instructions))
  );
  // A README can be the GPT itself, when it is all there is.
  if (candidates.length === 0) {
    const [readme] = skipped.filter(path => isText(path) && readFields(files, path).hasHeadings);
    if (readme) {
      candidates.push(readme);
      skipped.splice(skipped.indexOf(readme), 1);
    }
  }
  if (candidates.length === 0) {
    const [blank] = empty.filter(path => isNamedSo(files.nameOf(path)));
    if (blank) return { problem: say`${blank} is empty.` };
    const [about] = skipped;
    if (about && apis.length === 0) {
      return { problem: say`Nothing says that ${about} holds the instructions of a GPT.` };
    }
    return {
      problem:
        apis.length > 0 ? say`No text file with instructions lies beside the API description.` : ''
    };
  }
  if (apis.length > 1) return { problem: say`There are ${apis.length} API descriptions.` };

  const readable = new Map(candidates.map(path => [path, readFields(files, path)]));
  const forms = candidates.filter(
    path => readable.get(path).hasHeadings || (DATA.test(path) && readable.get(path).isClear)
  );
  const byName = candidates.filter(path => isNamedSo(files.nameOf(path)));
  const [instructions, ...rivals] = [byName, forms, candidates].find(list => list.length > 0);
  const folders = new Set([instructions, ...rivals].map(path => foldersOf(path).join('/')));
  const areSeveral = byName.length > 1 ? folders.size > 1 : forms.length > 1;
  if (areSeveral) {
    return {
      problem: say`This upload seems to hold several GPTs: ${listed([instructions, ...rivals], 5)}.`
    };
  }
  if (rivals.length > 0) {
    return { problem: say`Each of these may be the instructions: ${instructions}, ${rivals[0]}.` };
  }
  const { isClear } = readable.get(instructions);
  const hasSign = isClear || byName.length > 0 || apis.length > 0 || named.length > 0;
  if (!hasSign) {
    return { problem: say`Nothing says that ${instructions} holds the instructions of a GPT.` };
  }
  const spare = rest.filter(path => path !== instructions && !named.includes(path));
  const metadata = spare.filter(path => isAboutTheGpt(files, path));
  const others = spare.filter(path => !metadata.includes(path));
  const brokenApis = others.filter(path => isBrokenApi(files, path));
  const unknown = others.filter(path => hasEnding(path) && !isDocument(path));
  const left = [...brokenApis, ...unknown];
  return {
    instructions,
    api: apis[0],
    fields: [...named, ...metadata],
    knowledge: others.filter(path => !left.includes(path)),
    brokenApis,
    unknown,
    skipped,
    empty
  };
}

/** What to do with a GPT that exists only as files, for the message of a refused upload. */
export function howToUploadLooseFiles(files) {
  const { problem } = sortLooseFiles(files);
  return joined([
    say`A custom GPT can be uploaded as the JSON answers of the Compliance API, as the plugin ZIP that OpenAI creates, or as the GPT record of the ChatGPT web app.`,
    say`If it exists only as files, put its instructions into one text file called "instructions.txt" (.md and .toml work too), add at most one OpenAPI file (.json or .yaml) and its documents, and upload one GPT at a time.`,
    problem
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

/** `{name, from}`: the name of the GPT, and where it was found: `file`, `folder` or nowhere. */
export function nameOfLooseFiles(files, path) {
  const inFile = nameInFile(files.nameOf(path));
  if (inFile) return { name: inFile, from: 'file' };
  const folder = foldersOf(path)
    .map(part => part.replace(/\.zip$/i, ''))
    .reverse()
    .find(part => nameInFile(`${part}.`));
  return folder ? { name: folder, from: 'folder' } : { name: 'Imported GPT', from: '' };
}
