// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { pointer } from '../../ledger.js';
import { spoken } from '../support.js';

/**
 * What people call the fields of a custom GPT when they write them down: as
 * headings, as keys of a TOML, JSON or YAML file, or as the name of a file.
 *
 * @module shared/switchover/readers/customGpt/fields
 */

const NAMES = {
  instructions:
    'instructions instruction developerinstructions systeminstructions systemprompt prompt anweisung anweisungen instruktionen hinweise instrucciones istruzioni'.split(
      ' '
    ),
  name: 'name title titel displayname botname assistantname anzeigename nom nombre nome'.split(' '),
  description:
    'description shortdescription displaydescription summary tagline subtitle beschreibung kurzbeschreibung untertitel descripción descrizione'.split(
      ' '
    ),
  starters:
    'conversationstarters conversationstarter starters promptstarters starterprompts starterquestions conversationopeners openers icebreakers exampleprompts sampleprompts examplequestions samplequestions suggestedprompts suggestedquestions beispielfragen beispielprompts gesprächsaufhänger gesprächseinstiege gesprächsstarter unterhaltungsstarter amorces'.split(
      ' '
    ),
  capabilities:
    'capabilities capability tools toolstoenable enabledtools enabledcapabilities capabilitiestoenable fähigkeiten funktionen werkzeuge'.split(
      ' '
    ),
  model: 'model recommendedmodel modell empfohlenesmodell'.split(' '),
  knowledge: 'knowledge knowledgefiles knowledgebase files wissen wissensdateien dateien'.split(
    ' '
  ),
  actions: 'actions action aktionen apis'.split(' '),
  privacy: 'privacypolicy privacypolicyurl datenschutz datenschutzerklärung'.split(' ')
};
const FIELD_OF = new Map(
  Object.entries(NAMES).flatMap(([field, names]) => names.map(name => [name, field]))
);
/** Words around such a name: `GPT Name`, `Name of the GPT`, `1. Name`. */
const AROUND = new Set(
  'gpt gpts custom the of for your my its des der dein ihr du step schritt'.split(' ')
);

/** The field a heading, a key or a file name stands for, or `undefined`. */
export function fieldOf(text) {
  if (text.length > 60) return undefined;
  // `Instructions / System prompt` says one thing twice.
  const names = text.split(/ [/|&] /);
  if (names.length === 1) return fieldNamed(text);
  const [first, ...others] = names.map(fieldNamed);
  return others.every(field => field === first) ? first : undefined;
}

function fieldNamed(text) {
  const words = spoken(text)
    .replace(/\([^()]*\)/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word && !AROUND.has(word) && !/^\d+$/.test(word));
  return FIELD_OF.get(words.join(''));
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';

/** Tables that hold the fields of the GPT itself. A `name` below `author` is another one. */
const OWN_TABLES =
  /^(gpt|customgpt|prompt|instructions?|system|meta|metadata|general|info|about|config|configuration|settings|interface|display|profile)$/;
/** The text of a table such as `[instructions]`. */
const TEXT_KEYS = new Set(['text', 'content', 'body', 'value']);

const FITS = {
  starters: value => isText(value) || (Array.isArray(value) && value.length > 0),
  capabilities: value =>
    isText(value) || isObject(value) || (Array.isArray(value) && value.length > 0)
};

/**
 * Where the fields of a GPT stand in a parsed file.
 *
 * @returns {Record<string, {at: string, value: unknown}>} By field, the first place of each.
 */
export function fieldsIn(root) {
  const found = {};
  const add = (field, at, value) => {
    if (field && !found[field] && (FITS[field] ?? isText)(value)) found[field] = { at, value };
  };
  const tables = [{ value: root, at: '', isInstructions: false, depth: 0 }];
  // The outer tables first: `name` at the top wins over one further inside.
  for (const { value, at, isInstructions, depth } of tables) {
    if (!isObject(value)) continue;
    for (const [key, child] of Object.entries(value)) {
      const field = fieldOf(key);
      add(field, at + pointer(key), child);
      if (isInstructions && TEXT_KEYS.has(key.toLowerCase())) {
        add('instructions', at + pointer(key), child);
      }
      const plain = key.toLowerCase().replace(/[^a-z]/g, '');
      if (depth < 3 && isObject(child) && OWN_TABLES.test(plain)) {
        const own = field === 'instructions';
        tables.push({ value: child, at: at + pointer(key), isInstructions: own, depth: depth + 1 });
      }
    }
  }
  return found;
}

const CAPABILITIES = [
  ['webSearch', /\b(web|brows\w*|internet|websuche|internetsuche)\b/i],
  ['codeInterpreter', /\b(code|python|data analysis|advanced data|datenanalyse)\b/i],
  ['imageGeneration', /\b(images?|dall\W?e|pictures?|bild\w*)\b/i],
  ['canvas', /\bcanvas\b/i]
];
const IS_OFF =
  /^\W*\[ ?\]|\u2610|[:=-]\s*(no|off|false|none|disabled|not enabled|nein|aus|deaktiviert)\W*$|^\W*(no|not|without|kein\w*|ohne)\b|\((off|disabled|aus)\)\W*$/i;

/** `Web search: off` as `{capability, isOn}`, or `null` when the words are none of ChatGPT's. */
export function capabilityIn(text) {
  const words = text.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  const known = CAPABILITIES.filter(([, pattern]) => pattern.test(words));
  // A sentence about two of them says something this cannot read.
  return known.length === 1 ? { capability: known[0][0], isOn: !IS_OFF.test(words) } : null;
}

/** "None", said where a list could stand. */
export const saysNone = text => /^\W*(none|n\/a|nothing|keine?|nichts)?\W*$/i.test(text);

/** `Prompt 1:` in front of a starter, also in bold. */
const ENTRY_LABEL =
  /^(?:\*\*|__)?(?:(?:conversation )?starter|(?:example |sample )?(?:prompt|question)|example|beispiel|(?:beispiel)?frage)[ \t]?\d{0,3}(?:(?:\*\*|__)[:.)]|[:.)](?:\*\*|__)?|[ \t]-)[ \t]{0,4}(?=\S)/i;
/** A line between the entries: a rule, or a heading. */
const NO_ENTRY = /^(?:([-*_=])(?:[ \t]*\1){2,}|#{1,6}[ \t].*)$/;

/** The headings between the entries of a list that are no name of the list itself. */
export const headingsAmong = text =>
  text
    .split(/\r?\n/)
    .map(line => /^#{1,6}[ \t]+(\S.*)$/.exec(line.trim())?.[1])
    .filter(title => title && !fieldOf(title));

/** The entries of a list as people write it: one on each line, with or without a sign before it. */
export function entriesOf(text) {
  return text
    .split(/\r?\n/)
    .filter(line => !/^\s*(```|~~~)/.test(line) && !NO_ENTRY.test(line.trim()))
    .map(line =>
      line
        .trim()
        .replace(/^>[ \t]*/, '')
        .replace(/^(?:[-*+\u2022]|\d{1,3}[.)])[ \t]+/, '')
        .replace(ENTRY_LABEL, '')
        .replace(/^\*\*([^*]+)\*\*$/, '$1')
        .replace(/^(["“„«])(.*)["”“»]$/, '$2')
        .trim()
    )
    .filter(Boolean);
}
