// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../../exportFiles.js';
import { joined, say } from '../../messages.js';
import { foldersOf, listed, spoken } from '../support.js';
import { entriesOf, fieldOf, fieldsIn } from './fields.js';
import { readHeadings } from './headings.js';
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
const DOCUMENT =
  /\.(txt|md|markdown|pdf|docx?|pptx?|xlsx?|csv|tsv|html?|rtf|od[tsp]|png|jpe?g|gif|webp)$/i;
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
 *   empty?: string[], knowledge?: string[], problem?: Message|string}}
 *   `fields` say more about the GPT, `skipped` are about the folder.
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
  /** Fields in JSON, YAML or TOML beside the instructions, and nothing else. */
  const isMetadata = path => {
    const data = (DATA.test(path) || /\.toml$/i.test(path)) && dataOf(files, path);
    const fields = isObject(data) ? Object.keys(data) : [];
    return fields.length > 0 && fields.every(fieldOf);
  };
  const metadata = rest.filter(
    path => !named.includes(path) && !candidates.includes(path) && isMetadata(path)
  );
  const strange = rest.filter(
    path =>
      hasEnding(path) &&
      ![...named, ...metadata, ...candidates].includes(path) &&
      !DOCUMENT.test(path)
  );
  if (strange.length > 0) {
    return { problem: say`Nothing says what this file is: ${strange[0]}.` };
  }
  if (apis.length > 1) return { problem: say`There are ${apis.length} API descriptions.` };

  const readable = new Map(candidates.map(path => [path, readFields(files, path)]));
  const forms = candidates.filter(
    path => readable.get(path).hasHeadings || (DATA.test(path) && readable.get(path).isClear)
  );
  const byName = candidates.filter(path => isNamedSo(files.nameOf(path)));
  const [instructions, ...others] = [byName, forms, candidates].find(list => list.length > 0);
  const folders = new Set([instructions, ...others].map(path => foldersOf(path).join('/')));
  const areSeveral = byName.length > 1 ? folders.size > 1 : forms.length > 1;
  if (areSeveral) {
    return {
      problem: say`This upload seems to hold several GPTs: ${listed([instructions, ...others], 5)}.`
    };
  }
  if (others.length > 0) {
    return { problem: say`Each of these may be the instructions: ${instructions}, ${others[0]}.` };
  }
  const { isClear } = readable.get(instructions);
  const hasSign = isClear || byName.length > 0 || apis.length > 0 || named.length > 0;
  if (!hasSign) {
    return { problem: say`Nothing says that ${instructions} holds the instructions of a GPT.` };
  }
  const fields = [...named, ...metadata];
  const knowledge = rest.filter(path => path !== instructions && !fields.includes(path));
  const toml = knowledge.find(path => /\.toml$/i.test(path));
  if (toml) return { problem: say`Nothing says what this file is: ${toml}.` };
  return { instructions, api: apis[0], fields, knowledge, skipped, empty };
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
