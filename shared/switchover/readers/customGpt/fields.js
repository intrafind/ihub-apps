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
    'instructions instruction developerinstructions systeminstructions systemprompt prompt anweisung anweisungen instruktionen hinweise instrucciones istruzioni instruções 指令'.split(
      ' '
    ),
  name: 'name title titel displayname botname assistantname anzeigename nom nombre nome navn namn 名称'.split(
    ' '
  ),
  description:
    'description shortdescription displaydescription summary tagline subtitle beschreibung kurzbeschreibung untertitel beskrivelse beskrivning descripción descrizione descrição 描述'.split(
      ' '
    ),
  starters:
    'conversationstarters conversationstarter starters promptstarters starterprompts starterquestions conversationopeners openers icebreakers exampleprompts sampleprompts examplequestions samplequestions suggestedprompts suggestedquestions beispielfragen beispielprompts gesprächsaufhänger gesprächseinstiege gesprächsstarter unterhaltungsstarter amorces einstiegsfragen exemplesdequestions preguntassugeridas preguntasdeejemplo iniciadoresdeconversación iniciadoresdeconversa samtalestartere samtalsstartare domandesuggerite domandediesempio perguntassugeridas exemplosdeperguntas 开场白 对话开场白'.split(
      ' '
    ),
  capabilities:
    'capabilities capability tools toolstoenable enabledtools enabledcapabilities capabilitiestoenable fähigkeiten funktionen werkzeuge capacités capacidades capacità 功能'.split(
      ' '
    ),
  model:
    'model recommendedmodel modell empfohlenesmodell modèle modelo modello modellen anbefaltmodell modelorecomendado 模型'.split(
      ' '
    ),
  knowledge:
    'knowledge knowledgefiles knowledgebase files wissen wissensdateien dateien connaissances conocimiento conocimientos conoscenze conhecimento 知识 知识库'.split(
      ' '
    ),
  actions: 'actions action aktionen apis acciones azioni ações'.split(' '),
  privacy:
    'privacypolicy privacypolicyurl datenschutz datenschutzerklärung personvern personvernadresse personvernerklæring 隐私政策'.split(
      ' '
    )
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
  // A remark such as `(copy this block into the Instructions field)` does not count.
  if (text.length > 200 || text.replace(/\([^()]*\)/g, '').length > 60) return undefined;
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
  /^(gpt|gizmo|customgpt|prompt|instructions?|system|meta|metadata|general|info|about|config|configuration|settings|interface|display|profile)$/;
/** The text of a table such as `[instructions]`. */
const TEXT_KEYS = new Set(['text', 'content', 'body', 'value']);

const FITS = {
  knowledge: value => isText(value) || Array.isArray(value),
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

const LIST_SIGN = /^[ \t]*(?:>[ \t]*)?(?:[-*+\u2022]|\d{1,3}[.)])[ \t]+/;

/**
 * The lines of a list as people write it. When some have a sign in front, only
 * those are entries: a line below one with more indent goes on with it, and any
 * other is a text around the list.
 *
 * @returns {{entries: string[], others: string[]}} `others` are the texts and
 *   headings that are no name of the list itself.
 */
function linesOfList(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim() && !/^\s*(```|~~~)/.test(line));
  const hasSigns = lines.some(line => LIST_SIGN.test(line) && !NO_ENTRY.test(line.trim()));
  const entries = [];
  const others = [];
  let isOpen = false;
  let isForBuilder = false;
  for (const line of lines) {
    const plain = line.trim();
    const [, heading] = /^(?:#{1,6}[ \t]+|\*\*)([^*]+)/.exec(plain) ?? [];
    const isEntry = LIST_SIGN.test(line) || ENTRY_LABEL.test(plain.replace(/^>[ \t]*/, ''));
    if (entries.length > 0 && !isEntry && FOR_BUILDER.test(plain)) isForBuilder = true;
    else if (heading && !isEntry) isForBuilder = false;
    if (isForBuilder) {
      others.push(plain.replace(/^#{1,6}[ \t]+/, ''));
      isOpen = false;
    } else if (NO_ENTRY.test(plain)) {
      const [, title] = /^#{1,6}[ \t]+(\S.*)$/.exec(plain) ?? [];
      if (title && !fieldOf(title)) others.push(title);
      isOpen = false;
    } else if (
      !hasSigns ||
      LIST_SIGN.test(line) ||
      ENTRY_LABEL.test(plain.replace(/^>[ \t]*/, ''))
    ) {
      entries.push(plain);
      isOpen = true;
    } else if (isOpen && /^(?: {2}|\t)/.test(line)) {
      entries[entries.length - 1] += ` ${plain}`;
    } else {
      others.push(plain);
      isOpen = false;
    }
  }
  return { entries, others };
}

/** A heading or a line that ends the list: what follows is for the builder. */
const FOR_BUILDER =
  /^(?=[ \t]*(?:#|\*\*)|.*[:：][ \t*_]*$)[^\p{L}]{0,8}(?:(?:builder|setup|usage|important|implementation|publishing)[ \t]+)?(?:notes?|tips?|hints?|reminders?|instructions? for|hinweise?|anmerkung(?:en)?|tipps?|notas?|dicas?|consejos?|conseils?|remarques?)(?![\p{L}\d])[^.?!]{0,60}$/iu;

/** What stands around the entries of a list: headings and sentences. */
export const textsAround = text => linesOfList(text).others;

/** The entries of a list, without their signs, labels and quotation marks. */
export function entriesOf(text) {
  return linesOfList(text)
    .entries.map(line =>
      line
        .replace(/^>[ \t]*/, '')
        .replace(/^(?:[-*+\u2022]|\d{1,3}[.)])[ \t]+/, '')
        .replace(ENTRY_LABEL, '')
        .replace(/^\*\*([^*]+)\*\*$/, '$1')
        .replace(/^(["“„«])(.*)["”“»]$/, '$2')
        .trim()
    )
    .filter(Boolean);
}

/** A text in quotation marks. */
const QUOTED = /["“”„«]([^"“”„«»\n]{4,600})["“”»]/;
/** `**Trip**: where to go` */
const TITLED = /^\*\*([^*\n]{1,120}?)[:.]?\*\*[ \t]*[:–—-]?[ \t]*(\S.*)$/;
/** More entries are a collection of questions, not the starters of a GPT. */
const MOST_STARTERS = 50;

const withoutSigns = text =>
  text
    .replace(/^>[ \t]*/, '')
    .replace(LIST_SIGN, '')
    .replace(ENTRY_LABEL, '')
    .trim();

/**
 * The starters of a document about them, or `[]` when it is not clear which of
 * its texts they are. An entry can have a title and its text in quotation marks,
 * on its own line or below it.
 *
 * @returns {{title?: string, text: string}[]}
 */
export function startersIn(text) {
  const lines = text
    .normalize('NFC')
    .split(/\r?\n/)
    .map(line => line.replace(/\\([#*_>-])/g, '$1'));
  if (lines.some(line => /^\s*(```|~~~)/.test(line))) return [];
  const items = [];
  let isOpen = false;
  let top = Infinity;
  for (const line of lines) {
    const indent = line.search(/\S/);
    if (indent < 0) continue;
    const isEntry = LIST_SIGN.test(line) && !NO_ENTRY.test(line.trim());
    if (isEntry && indent <= Math.min(top, 3)) {
      top = indent;
      items.push([withoutSigns(line)]);
      isOpen = true;
    } else if (NO_ENTRY.test(line.trim())) isOpen = false;
    else if (isOpen && (isEntry || indent > top || QUOTED.test(line))) {
      items.at(-1).push(withoutSigns(line));
    } else isOpen = false;
  }
  if (items.length === 0 || items.length > MOST_STARTERS) return [];
  const quoted = items.map(parts => parts.map(part => QUOTED.exec(part)?.[1]).find(Boolean));
  if (quoted.every(Boolean)) {
    return items.map(([first], at) => {
      const [, title] = /^\*\*([^*\n]{1,120}?)[:.]?\*\*/.exec(first) ?? [];
      const isTitle = title && !title.includes(quoted[at]);
      return { ...(isTitle && { title: title.trim() }), text: quoted[at].trim() };
    });
  }
  // Without quotation marks, only entries of one line each say what they are.
  if (quoted.some(Boolean) || items.some(parts => parts.length > 1)) return [];
  const found = items.map(([line]) => {
    const [, title, rest] = TITLED.exec(line) ?? [];
    return title
      ? { title: title.trim(), text: rest.trim() }
      : { text: line.replace(/^\*\*([^*]+)\*\*$/, '$1') };
  });
  const isMixed = new Set(found.map(({ title }) => Boolean(title))).size > 1;
  return isMixed || found.some(one => one.text.length < 4 || one.text.length > 600) ? [] : found;
}
