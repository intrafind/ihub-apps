// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, say } from '../../messages.js';
import { asText, pointer } from '../../ledger.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import {
  baseName,
  cut,
  firstText,
  hidesSetting,
  isObject,
  isText,
  listOf,
  lost,
  settleKeys,
  SWITCHED_OFF
} from './values.js';

/**
 * Python code: tools, filters, pipes and buttons. iHub runs none of it.
 *
 * @module shared/switchover/readers/openWebUi/code
 */

const sentence = text => {
  const line = asText(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return line && !/[.!?]$/.test(line) ? `${line}.` : line;
};

/** What a tool did, in the words of its author: never more than its texts say. */
export function describeCode(value) {
  const about = sentence(value.meta?.description || value.meta?.manifest?.description);
  const specs = listOf(value.specs)
    .filter(isObject)
    .map(({ name, description }) => {
      const text = sentence(description).replace(/\.$/, '');
      return text ? `${asText(name)} (${cut(text, 120)})` : asText(name);
    });
  return joined([
    about && about !== sentence(value.name) ? say`It says about itself: ${cut(about, 300)}` : '',
    specs.length > 0 ? say`Functions: ${specs.join('; ')}.` : ''
  ]);
}

/** A number, a switch or a text in Python code. */
const LITERAL = /^(-?\d[\d_.]{0,20}|True|False|"[^"\\]{0,60}"|'[^'\\]{0,60}')\s*(?:[,)#]|$)/;

/** The default of a setting as the code has it, or `''` when it is none to show. */
function defaultOf(name, lines, at) {
  const own = lines[at].slice(lines[at].indexOf('=') + 1).trim();
  if (!lines[at].includes('=')) return '';
  const [, first] = /^Field\(\s*(.*)$/.exec(own) ?? [];
  // The call can go on in the next lines.
  const places =
    first === undefined
      ? [own]
      : [first, ...lines.slice(at + 1, at + 6)].map(line => line.trim()).slice(0, first ? 1 : 6);
  for (const place of places) {
    const said = place.replace(/^default\s*=\s*/, '');
    const value = LITERAL.exec(said)?.[1];
    if (value === undefined) continue;
    const plain = value.replace(/^(["'])(.*)\1$/, '$2');
    if (plain === '') return '';
    const isHidden =
      plain === value ? hidesSetting(pointer(name), 0) : hidesSetting(pointer(name), plain);
    return isHidden ? '' : plain;
  }
  return '';
}

/**
 * The settings a Python tool declares, as `name (default 5)`. The values an
 * admin has set are not in its code.
 *
 * @param {RegExp} start - The line their class starts with.
 */
function settingsOf(source, start) {
  const names = new Map();
  let inside = null;
  const lines = asText(source || '').split('\n');
  for (const [at, line] of lines.entries()) {
    if (!line.trim()) continue;
    const depth = line.length - line.trimStart().length;
    if (inside !== null && depth <= inside) inside = null;
    if (start.test(line)) inside = depth;
    else if (inside !== null) {
      const field = /^\s+([A-Za-z]\w*)\s*:\s*[A-Za-z]/.exec(line);
      if (field && !names.has(field[1])) names.set(field[1], defaultOf(field[1], lines, at));
    }
  }
  return names;
}

/** `digits (default: 2)` */
const withPresets = (settings, names) =>
  [...names].map(name => {
    const preset = settings.get(name);
    return preset ? say`${name} (default: ${preset})` : name;
  });

const FOR_ADMINS = /^\s*class Valves\b/;
const FOR_PEOPLE = /^\s*class UserValves\b/;

export const REBUILD = say`Rebuild it as an integration in iHub, or run it as an MCP server and connect that.`;

/** A function in the words of the report. */
function describeFunction(value) {
  const source = asText(value.content || '');
  const about = describeCode(value);
  if (value.type === 'filter') {
    const parts = [
      /\bdef inlet\b/.test(source) && say`every question before the model saw it`,
      /\bdef (outlet|stream)\b/.test(source) && say`every answer before people saw it`
    ].filter(Boolean);
    return {
      noun: say`Filter`,
      why: joined([
        say`Python code that could change ${joined(parts, say` and `) || say`questions and answers`}. Answers can differ without it.`,
        about,
        say`iHub does not run it. Check what it protected or added before people switch.`
      ])
    };
  }
  if (value.type === 'pipe') {
    return {
      noun: say`Pipe`,
      why: joined([
        say`Python code that answers in place of a model. iHub does not run it.`,
        about,
        say`An assistant built on it needs another model.`
      ])
    };
  }
  return {
    noun: value.type === 'action' ? say`Button` : say`Function`,
    why: joined([
      value.type === 'action'
        ? say`A button under each answer that ran Python code. iHub has no such buttons.`
        : say`Python code that runs only inside Open WebUI.`,
      about
    ])
  };
}

export function readModelFunctions(context, assistant, { model }, settle) {
  const functions = new Map(context.of('function').map(({ value }) => [value.id, value]));
  const fate = (id, noun, missing) => {
    const value = functions.get(id);
    if (!value)
      return [say`${noun} ${asText(id)}`, lost(say`${missing} Its code is not in this export.`)];
    const told = describeFunction(value);
    return [
      say`${told.noun} ${firstText(value.name, value.id)}`,
      value.is_active === false ? SWITCHED_OFF : lost(told.why)
    ];
  };
  const byDefault = new Set(listOf(model.meta?.defaultFilterIds));
  const filters = new Set([...listOf(model.meta?.filterIds), ...byDefault]);
  for (const key of ['filterIds', 'defaultFilterIds']) {
    listOf(model.meta?.[key]).forEach((id, index) => {
      const [what, told] = fate(
        id,
        say`Filter`,
        say`Python code that could change every question and answer. Answers can differ without it.`
      );
      const why = byDefault.has(id)
        ? say`${told.why} It was on from the start of a chat.`
        : told.why;
      settle(`/meta/${key}/${index}`, what, { ...told, why }, { group: `filter:${asText(id)}` });
    });
  }
  listOf(model.meta?.actionIds).forEach((id, index) =>
    settle(
      `/meta/actionIds/${index}`,
      ...fate(id, say`Button`, say`A button under each answer. iHub has no such buttons.`)
    )
  );
  for (const { value } of context.of('function')) {
    if (value.type === 'filter' && value.is_global && value.is_active !== false) {
      if (filters.has(value.id)) continue;
      const { why } = describeFunction(value);
      context.ledger.note({
        assistant: assistant.key,
        what: say`Filter ${firstText(value.name, value.id)} (for all assistants)`,
        why
      });
    }
    const base = asText(model.base_model_id || '');
    if (value.type === 'pipe' && (base === value.id || base.startsWith(`${value.id}.`))) {
      context.ledger.note({
        assistant: assistant.key,
        what: say`Built on the pipe ${firstText(value.name, value.id)}`,
        why: say`This assistant did not talk to a model but to Python code inside Open WebUI, which iHub does not run. Its answers will differ.`
      });
    }
  }
}

/** Whose assistants use a tool or function, as a sentence. */
function usersOf(context, key, id) {
  const names = context
    .of('model')
    .map(({ value }) => value.info || value)
    .filter(model => listOf(model.meta?.[key]).includes(id))
    .map(model => firstText(model.name, model.id));
  return names.length > 0
    ? say`Used by ${names.join(', ')}.`
    : say`No assistant in this export has it switched on.`;
}

/** A record of code: one line in the report, however many fields it has. */
function settleCode(context, { path, value, at }, what, fate) {
  const { ledger } = context;
  const meta = isObject(value.meta) ? value.meta : {};
  const noCode = !isText(value.content) && fate.outcome === 'lost';
  const why = noCode ? say`${fate.why} The export names it but does not hold its code.` : fate.why;
  const settle = (where, more) => ledger.settle(path, at + where, { what, ...fate, why, ...more });
  settle('/name');
  settle('/type');
  settle('/meta');
  settle('/specs');
  for (const key of ACCESS_KEYS) {
    ledger.settle(path, at + pointer(key), {
      what: say`${what}, who could use it`,
      outcome: fate.outcome === 'info' ? 'info' : 'manual',
      why: say`Before: ${describeAccess(context, value)}. Keep it in mind if you rebuild it.`
    });
  }
  // The code can hold a password somebody typed into it.
  settle('/content', { secret: true });
  settle('/valves', { secret: hidesSetting });
  settle('/is_active');
  settle('/is_global');
  settleKeys(ledger, path, at, null, say`Bookkeeping of Open WebUI`, [
    'id',
    'user_id',
    'version_id',
    'updated_at',
    'created_at',
    'user',
    'write_access',
    'has_user_valves'
  ]);
  const settings = settingsOf(value.content, FOR_ADMINS);
  const own = settingsOf(value.content, FOR_PEOPLE);
  if (fate.outcome !== 'info' && (own.size > 0 || meta.has_user_valves)) {
    ledger.note({
      what: say`${what}, settings of each person`,
      outcome: 'manual',
      why: say`${own.size > 0 ? say`Each person could enter values of their own: ${joined(withPresets(own, own.keys()), ', ')}.` : say`Each person could enter values of their own.`} Exports do not hold them. Ask the people who use it to write them down before you switch Open WebUI off.`
    });
  }
  const given = Object.keys(isObject(value.valves) ? value.valves : {});
  const files = context
    .of('valves')
    .filter(record => baseName(record.path).includes(value.id))
    .flatMap(record => Object.keys(record.value));
  if (fate.outcome !== 'info' && (settings.size > 0 || given.length > 0)) {
    const named = withPresets(settings, new Set([...settings.keys(), ...given]));
    const held = given.length > 0 || files.length > 0;
    ledger.note({
      what: say`${what}, settings`,
      outcome: 'manual',
      why: say`It had these settings: ${joined(named, ', ')}. ${
        held
          ? say`Their values are in the export. This report hides those that may be a password.`
          : say`Exports do not hold the values an admin has set. Write them down in Open WebUI before you switch it off.`
      }`
    });
  }
}

export function readTool(context, record) {
  const { value } = record;
  settleCode(
    context,
    record,
    say`Tool ${firstText(value.name, value.id)} (code)`,
    value.is_active === false
      ? SWITCHED_OFF
      : lost(
          joined([
            say`Python code that runs only inside Open WebUI. It was not run or converted.`,
            describeCode(value),
            usersOf(context, 'toolIds', value.id),
            REBUILD
          ])
        )
  );
}

export function readFunction(context, record) {
  const { value } = record;
  const { noun, why } = describeFunction(value);
  let reach = '';
  if (value.type === 'filter' && value.is_global) reach = say`It worked for all assistants.`;
  else if (value.type === 'filter') reach = usersOf(context, 'filterIds', value.id);
  else if (value.type === 'action') {
    reach = value.is_global
      ? say`It was there for all assistants.`
      : usersOf(context, 'actionIds', value.id);
  }
  settleCode(
    context,
    record,
    say`${noun} ${firstText(value.name, value.id)} (code)`,
    value.is_active === false ? SWITCHED_OFF : lost(joined([why, reach]))
  );
}
