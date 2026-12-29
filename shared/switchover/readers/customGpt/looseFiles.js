// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../../exportFiles.js';
import { joined, say } from '../../messages.js';
import { plainText } from '../../ledger.js';
import { foldersOf, spoken } from '../support.js';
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

const wordsIn = text => spoken(text).split(/[^\p{L}\p{N}]+/u);
/** Words that say "these are the instructions" in the name of a file. */
const SAYS_INSTRUCTIONS = new Set(
  'instruction instructions prompt prompts system systemprompt anweisung anweisungen instruktionen'.split(
    ' '
  )
);
/** Words that say the opposite. */
const SAYS_OTHER = new Set('readme license licence changelog notes note notizen'.split(' '));
/** What is left of a name such as `gpt-instructions.txt` is no name of a GPT. */
const SAYS_NOTHING = new Set('gpt custom my the of for text txt'.split(' '));
const KNOWLEDGE_FOLDER = /^(knowledge|files|documents|docs|wissen|dateien|dokumente)$/;

const stemOf = name => name.replace(/\.[^.]+$/, '');
const isInstructionWord = word => SAYS_INSTRUCTIONS.has(word.toLowerCase());
const isNamedSo = name => wordsIn(stemOf(name)).some(isInstructionWord);

/** The name of the GPT as its file says it, without the words for "instructions". */
function nameInFile(name) {
  const words = stemOf(name)
    .split(/[\s_.-]+/)
    .filter(word => word && !isInstructionWord(word));
  return words.every(word => SAYS_NOTHING.has(word.toLowerCase())) ? '' : words.join(' ');
}

const isApi = root =>
  root !== null &&
  typeof root === 'object' &&
  ('openapi' in root || 'swagger' in root) &&
  root.paths !== null &&
  typeof root.paths === 'object';

/**
 * Which file is what.
 *
 * @returns {{instructions?: string, api?: string, knowledge?: string[], problem?: Message|string}}
 *   `problem` is why the files cannot be read as one GPT, or `''` when
 *   nothing suggests that they are one.
 */
export function sortLooseFiles(files) {
  const { paths } = files;
  const data = paths.filter(path => DATA.test(path));
  const rootOf = path => (/\.json$/i.test(path) ? files.json(path) : files.yaml(path));
  const apis = data.filter(path => isApi(rootOf(path)));
  const texts = paths.filter(
    path =>
      TEXT.test(path) && !foldersOf(path).some(folder => KNOWLEDGE_FOLDER.test(spoken(folder)))
  );
  if (texts.length === 0) {
    return {
      problem:
        apis.length > 0 ? say`No text file with instructions lies beside the API description.` : ''
    };
  }
  const strange = paths.filter(
    path => !apis.includes(path) && !TEXT.test(path) && !DOCUMENT.test(path)
  );
  if (strange.length > 0) {
    return { problem: say`Nothing says what this file is: ${strange[0]}.` };
  }
  if (apis.length > 1) return { problem: say`There are ${apis.length} API descriptions.` };
  const named = texts.filter(path => isNamedSo(files.nameOf(path)));
  const [instructions, ...others] = named.length > 0 ? named : texts;
  if (others.length > 0) {
    return { problem: say`Each of these may be the instructions: ${instructions}, ${others[0]}.` };
  }
  const isOther =
    named.length === 0 && wordsIn(stemOf(files.nameOf(instructions))).some(w => SAYS_OTHER.has(w));
  if (isOther || (named.length === 0 && paths.length === 1)) {
    return { problem: say`Nothing says that ${instructions} holds the instructions of a GPT.` };
  }
  if (!files.text(instructions).trim()) return { problem: say`${instructions} is empty.` };
  const knowledge = paths.filter(path => path !== instructions && path !== apis[0]);
  const toml = knowledge.find(path => /\.toml$/i.test(path));
  if (toml) return { problem: say`Nothing says what this file is: ${toml}.` };
  return { instructions, api: apis[0], knowledge };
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
 * The text of the file and the fields it states beside it.
 *
 * @returns {{fields: object, textKey: string}} `fields[textKey]` holds the instructions.
 */
export function readInstructions(files, path) {
  const text = files.text(path);
  if (/\.toml$/i.test(path)) {
    const fields = readTomlTexts(text);
    const textKey = ['instructions', 'developer_instructions', 'system_prompt', 'prompt'].find(
      key => plainText(fields?.[key]).trim()
    );
    if (textKey) return { fields, textKey };
    return { fields: { '(text)': text }, textKey: '(text)', isWhole: true };
  }
  const { data, body } = splitFrontMatter(files, text);
  let textKey = '(text)';
  while (Object.hasOwn(data, textKey)) textKey = `(${textKey})`;
  return { fields: { ...data, [textKey]: body }, textKey };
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
