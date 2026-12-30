// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { splitFrontMatter } from '../../exportFiles.js';
import { plainText } from '../../ledger.js';
import { joined, say } from '../../messages.js';
import { foldersOf, listed, spoken } from '../support.js';
import { chooseApi } from './apiFiles.js';
import { entriesOf, fieldOf, fieldsIn, startersIn, textsAround } from './fields.js';
import { fieldsNamed, readFieldLines, readHeadings } from './headings.js';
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
  const { data: front, body: whole } = splitFrontMatter(files, text);
  const body = withoutFence(whole);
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
    root: { ...front, [key]: whole },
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
  'publish publishing publication deploy deployment setup build building builder install installation configure configuration config apikey apikeys oauth authentication veröffentlichen veröffentlichung einrichten einrichtung konfiguration bereitstellung anmeldung configuração configuracao instalação instalacao publicação publicacao implantação implantacao configuración configuracion instalación instalacion publicación publicacion configurazione installazione pubblicazione paramétrage installation publication'.split(
    ' '
  )
);

/**
 * Whether a document tells how the GPT was made, not what it should know.
 *
 * @returns {{fields: string[], isAdvice: boolean, isAddition: boolean, isStarters: boolean,
 *   starters: {title?: string, text: string}[]}}
 *   `fields` are the settings it has headings for. `isAdvice`: it is about publishing,
 *   keys or building. `isAddition`: it is a text for the end or the start of the
 *   instructions. `isStarters`: it is called like the starters, and `starters` are those in
 *   it when its list is clear.
 */
export function aboutTheSetup(files, path, instructions = '') {
  const text = readableText(files, path);
  const named = text ? fieldsNamed(text) : [];
  const isForm =
    named.length > 2 && named.some(field => ['starters', 'capabilities'].includes(field));
  const words = wordsIn(stemOf(files.nameOf(path)));
  const isNamedForPart = /\b(actions?|knowledge files?)\b/.test(words.join(' '));
  const isNamedFor =
    isNamedForPart ||
    words.some(word => ABOUT_SETUP.has(word)) ||
    /\b(api keys?|release notes)\b/.test(words.join(' '));
  const headings = settingsInHeadings(text);
  const isSetup =
    (headings.length > 1 && headings.some(field => ['starters', 'capabilities'].includes(field))) ||
    (headings.includes('actions') && settingsIn(text).includes('signIn'));
  const stem = stemOf(files.nameOf(path));
  const isStarters =
    SAYS_STARTERS.test(wordsIn(stem).join(' ')) ||
    (inKnowledgeFolder(path) && fieldOf(stem) === 'starters');
  const isAdded = isAddition(text, instructions && files.nameOf(instructions));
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
    starters: isStarters ? startersIn(text) : []
  };
}

/** `Trips_Conversation_Starters.md`: words for the starters behind a name. */
const SAYS_STARTERS =
  /(?<!\p{L})(?:conversation ?(?:starters?|openers?)|gesprächs(?:starter|aufhänger|einstiege)|unterhaltungsstarter|einstiegsfragen|iniciadores de conversa\p{L}*|开场白)(?!\p{L})/u;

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
  if (isObject(data)) return { root: data, found: fieldsIn(data) };
  const field = fieldFile(files, path) ?? 'description';
  const text = files.text(path);
  const isList = field === 'starters' || field === 'capabilities';
  const form = isList || !TEXT.test(path) ? null : readHeadings(text, field)?.root;
  const own = form ?? (isList || data !== undefined ? null : readFieldLines(text, field));
  if (own) return { root: own, found: fieldsIn(own) };
  // The title of a file with a description is no part of it.
  const [, title, rest] = isList
    ? []
    : (/^\s*#{1,6}[ \t]+(\S[^\n]*)\n([^]*\S)\s*$/.exec(text) ?? []);
  const body = title ? rest.trim() : text.trim();
  const value = Array.isArray(data) ? data : isList ? entriesOf(text) : body;
  const around = Array.isArray(data)
    ? []
    : isList
      ? textsAround(text)
      : title
        ? [title.trim()]
        : [];
  return {
    root: { [field]: value, ...(around.length > 0 && { [HEADINGS]: around }) },
    found: { [field]: { at: `/${field}`, value } }
  };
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
 *   `isInstructionsLike`: a file called like instructions is there, also with a `problem`.
 *   `problem` is why the files cannot be read as one GPT, or `''` when
 *   nothing suggests that they are one.
 */
export function sortLooseFiles(files) {
  const skills = skillFiles(files);
  const all = files.paths.filter(path => !skills.includes(path));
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
  const named = rest.filter(
    path =>
      fieldFile(files, path) ||
      (isText(path) &&
        !inKnowledgeFolder(path) &&
        isDescriptionBeside(files, path, rest.filter(isText)))
  );
  const candidates = rest.filter(
    path =>
      !named.includes(path) &&
      !inKnowledgeFolder(path) &&
      (isText(path) || (DATA.test(path) && fieldsIn(dataOf(files, path)).instructions))
  );
  const isForm = path => isText(path) && readFields(files, path).hasHeadings;
  // One document can hold the whole GPT under its headings, in a folder for
  // documents or as the README, when no file looks like the instructions.
  if (!candidates.some(path => isNamedSo(files.nameOf(path)) || isForm(path))) {
    const inside = rest.filter(path => inKnowledgeFolder(path) && isForm(path));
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
  const byName = real.length > 0 ? real : called;
  let [instructions, ...rivals] = [byName, forms, candidates].find(list => list.length > 0);
  let versions = [];
  /** The version that its name or a note about the setup says to paste into ChatGPT. */
  const marked =
    rivals.length > 0 ? markedForPaste(files, [instructions, ...rivals], filled) : undefined;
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
  const folders = new Set([instructions, ...rivals].map(path => foldersOf(path).join('/')));
  const areSeveral =
    versions.length > 0 ? false : byName.length > 1 ? folders.size > 1 : forms.length > 1;
  if (areSeveral) {
    return {
      isInstructionsLike,
      problem: say`This upload seems to hold several GPTs: ${listed([instructions, ...rivals], 5)}.`
    };
  }
  if (rivals.length > 0) {
    return {
      isInstructionsLike,
      problem: say`Each of these may be the instructions: ${instructions}, ${rivals[0]}.`
    };
  }
  const { isClear } = readable.get(instructions);
  const hasSign = isClear || byName.length > 0 || apis.length > 0 || named.length > 0;
  if (!hasSign) {
    return { problem: say`Nothing says that ${instructions} holds the instructions of a GPT.` };
  }
  const spare = rest.filter(
    path => path !== instructions && !named.includes(path) && !versions.includes(path)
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
    skills,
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

const dirOf = path => path.slice(0, path.lastIndexOf('/') + 1);
/** The folders a skill keeps its own files in. */
const IN_SKILL = /^(references?|scripts|agents|assets|templates|examples)\//i;

/**
 * The files of skills in the upload. One at the top of it has only the
 * folders skills have: the rest may be the GPT.
 */
function skillFiles(files) {
  const skills = files.paths.filter(path => /(^|\/)SKILL\.md$/i.test(path));
  const isTop = folder => files.paths.every(path => path.startsWith(folder));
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
