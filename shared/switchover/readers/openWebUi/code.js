// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, pointer } from '../../ledger.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import {
  baseName,
  cut,
  firstText,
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
  return [
    about && about !== sentence(value.name) ? `It says about itself: ${cut(about, 300)}` : '',
    specs.length > 0 ? `Functions: ${specs.join('; ')}.` : ''
  ]
    .filter(Boolean)
    .join(' ');
}

/** The names of the settings a Python tool declares; their values are not in its code. */
function settingsOf(source) {
  const names = [];
  let inside = null;
  for (const line of asText(source || '').split('\n')) {
    if (!line.trim()) continue;
    const depth = line.length - line.trimStart().length;
    if (inside !== null && depth <= inside) inside = null;
    if (/^\s*class (User)?Valves\b/.test(line)) inside = depth;
    else if (inside !== null) {
      const field = /^\s+([A-Za-z]\w*)\s*:\s*[A-Za-z]/.exec(line);
      if (field) names.push(field[1]);
    }
  }
  return [...new Set(names)];
}

export const REBUILD =
  'Rebuild it as an integration in iHub, or run it as an MCP server and connect that.';

/** A function in the words of the report. */
function describeFunction(value) {
  const source = asText(value.content || '');
  const about = describeCode(value);
  if (value.type === 'filter') {
    const parts = [
      /\bdef inlet\b/.test(source) && 'every question before the model saw it',
      /\bdef (outlet|stream)\b/.test(source) && 'every answer before people saw it'
    ].filter(Boolean);
    return {
      noun: 'Filter',
      why: [
        `Python code that could change ${parts.join(' and ') || 'questions and answers'}. Answers can differ without it.`,
        about,
        'iHub does not run it. Check what it protected or added before people switch.'
      ]
        .filter(Boolean)
        .join(' ')
    };
  }
  if (value.type === 'pipe') {
    return {
      noun: 'Pipe',
      why: [
        'Python code that answers in place of a model. iHub does not run it.',
        about,
        'An assistant built on it needs another model.'
      ]
        .filter(Boolean)
        .join(' ')
    };
  }
  return {
    noun: value.type === 'action' ? 'Button' : 'Function',
    why: [
      value.type === 'action'
        ? 'A button under each answer that ran Python code. iHub has no such buttons.'
        : 'Python code that runs only inside Open WebUI.',
      about
    ]
      .filter(Boolean)
      .join(' ')
  };
}

export function readModelFunctions(context, assistant, { model }, settle) {
  const functions = new Map(context.of('function').map(({ value }) => [value.id, value]));
  const fate = (id, noun, missing) => {
    const value = functions.get(id);
    if (!value)
      return [`${noun} ${asText(id)}`, lost(`${missing} Its code is not in this export.`)];
    const told = describeFunction(value);
    return [
      `${told.noun} ${firstText(value.name, value.id)}`,
      value.is_active === false ? SWITCHED_OFF : lost(told.why)
    ];
  };
  const byDefault = new Set(listOf(model.meta?.defaultFilterIds));
  const filters = new Set([...listOf(model.meta?.filterIds), ...byDefault]);
  for (const key of ['filterIds', 'defaultFilterIds']) {
    listOf(model.meta?.[key]).forEach((id, index) => {
      const [what, told] = fate(
        id,
        'Filter',
        'Python code that could change every question and answer. Answers can differ without it.'
      );
      const why = byDefault.has(id) ? `${told.why} It was on from the start of a chat.` : told.why;
      settle(`/meta/${key}/${index}`, what, { ...told, why }, { group: `filter ${asText(id)}` });
    });
  }
  listOf(model.meta?.actionIds).forEach((id, index) =>
    settle(
      `/meta/actionIds/${index}`,
      ...fate(id, 'Button', 'A button under each answer. iHub has no such buttons.')
    )
  );
  for (const { value } of context.of('function')) {
    if (value.type === 'filter' && value.is_global && value.is_active !== false) {
      if (filters.has(value.id)) continue;
      const { why } = describeFunction(value);
      context.ledger.note({
        assistant: assistant.key,
        what: `Filter ${firstText(value.name, value.id)} (for all assistants)`,
        why
      });
    }
    const base = asText(model.base_model_id || '');
    if (value.type === 'pipe' && (base === value.id || base.startsWith(`${value.id}.`))) {
      context.ledger.note({
        assistant: assistant.key,
        what: `Built on the pipe ${firstText(value.name, value.id)}`,
        why: 'This assistant did not talk to a model but to Python code inside Open WebUI, which iHub does not run. Its answers will differ.'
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
    ? `Used by ${names.join(', ')}.`
    : 'No assistant in this export has it switched on.';
}

/** A record of code: one line in the report, however many fields it has. */
function settleCode(context, { path, value, at }, what, fate) {
  const { ledger } = context;
  const meta = isObject(value.meta) ? value.meta : {};
  const noCode = !isText(value.content) && fate.outcome === 'lost';
  const why = noCode ? `${fate.why} The export names it but does not hold its code.` : fate.why;
  const settle = (where, more) => ledger.settle(path, at + where, { what, ...fate, why, ...more });
  settle('/name');
  settle('/type');
  settle('/meta');
  settle('/specs');
  for (const key of ACCESS_KEYS) {
    ledger.settle(path, at + pointer(key), {
      what: `${what}, who could use it`,
      outcome: fate.outcome === 'info' ? 'info' : 'manual',
      why: `Before: ${describeAccess(context, value)}. Keep it in mind if you rebuild it.`
    });
  }
  // The code can hold a password somebody typed into it.
  settle('/content', { secret: true });
  settle('/valves', { secret: true });
  settle('/is_active');
  settle('/is_global');
  settleKeys(ledger, path, at, null, 'Bookkeeping of Open WebUI', [
    'id',
    'user_id',
    'version_id',
    'updated_at',
    'created_at',
    'user',
    'write_access',
    'has_user_valves'
  ]);
  const settings = settingsOf(value.content);
  const given = Object.keys(isObject(value.valves) ? value.valves : {});
  const files = context
    .of('valves')
    .filter(record => baseName(record.path).includes(value.id))
    .flatMap(record => Object.keys(record.value));
  if (fate.outcome !== 'info' && (settings.length > 0 || given.length > 0)) {
    const held = given.length > 0 || files.length > 0;
    ledger.note({
      what: `${what}, settings`,
      outcome: 'manual',
      why: `It had these settings: ${[...new Set([...settings, ...given])].join(', ')}. ${
        held
          ? 'Their values are in the export but not shown here, because they can hold passwords.'
          : 'Exports do not hold their values. Write them down in Open WebUI before you switch it off.'
      }${meta.has_user_valves ? ' People could also have settings of their own.' : ''}`
    });
  }
}

export function readTool(context, record) {
  const { value } = record;
  settleCode(
    context,
    record,
    `Tool ${firstText(value.name, value.id)} (code)`,
    value.is_active === false
      ? SWITCHED_OFF
      : lost(
          [
            'Python code that runs only inside Open WebUI. It was not run or converted.',
            describeCode(value),
            usersOf(context, 'toolIds', value.id),
            REBUILD
          ]
            .filter(Boolean)
            .join(' ')
        )
  );
}

export function readFunction(context, record) {
  const { value } = record;
  const { noun, why } = describeFunction(value);
  let reach = '';
  if (value.type === 'filter' && value.is_global) reach = 'It worked for all assistants.';
  else if (value.type === 'filter') reach = usersOf(context, 'filterIds', value.id);
  else if (value.type === 'action') {
    reach = value.is_global
      ? 'It was there for all assistants.'
      : usersOf(context, 'actionIds', value.id);
  }
  settleCode(
    context,
    record,
    `${noun} ${firstText(value.name, value.id)} (code)`,
    value.is_active === false ? SWITCHED_OFF : lost([why, reach].filter(Boolean).join(' '))
  );
}
