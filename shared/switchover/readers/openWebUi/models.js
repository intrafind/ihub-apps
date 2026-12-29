// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, canonical, pointer } from '../../ledger.js';
import { ACCESS_KEYS, describeAccess } from './access.js';
import { readCapabilities, readParams, SAMPLING } from './settings.js';
import { firstText, isObject, isText, listOf, lost, settleKeys, SWITCHED_OFF } from './values.js';

/**
 * What an assistant and a base model have in common, and base models themselves.
 *
 * @module shared/switchover/readers/openWebUi/models
 */

/** The model itself: 2024 exports put it into `info`, with the model list around it. */
export function unwrapModel(context, { path, value, at }) {
  if (!isObject(value.info)) return { path, model: value, at };
  const { ledger } = context;
  const model = { ...value.info, id: firstText(value.info.id, value.id) };
  const what = 'Entry of the model list';
  settleKeys(ledger, path, at, null, what, ['id', 'preset']);
  if (value.name === model.name) settleKeys(ledger, path, at, null, what, ['name']);
  for (const key of ['actions', 'filters']) {
    listOf(value[key]).forEach((entry, index) =>
      ledger.settle(path, at + pointer(key, index), {
        assistant: model.base_model_id ? model.id : null,
        what: `${key === 'filters' ? 'Filter' : 'Button'} ${firstText(entry?.name, entry?.id)}`.trim(),
        outcome: 'lost',
        why: 'Python code that runs only inside Open WebUI.'
      })
    );
  }
  return { path, model, at: `${at}/info`, outer: at };
}

/**
 * A preset is an assistant. Settings an admin put on a base model are one
 * only when they make it behave like one; else they stay settings of a model.
 */
export function isAssistant({ model }) {
  if (model.base_model_id) return true;
  return (
    isText(model.params?.system) ||
    listOf(model.meta?.knowledge).length > 0 ||
    listOf(model.meta?.suggestion_prompts).length > 0
  );
}

/** What makes the settings of a base model worth an app, in words. */
export const ownContent = ({ params, meta }) =>
  [
    isText(params?.system) && 'instructions',
    listOf(meta?.knowledge).length > 0 && 'knowledge',
    listOf(meta?.suggestion_prompts).length > 0 && 'suggested questions'
  ]
    .filter(Boolean)
    .join(' and ');

const DEFAULT_PICTURE =
  /^\/?(static\/)?(favicon|user|logo)[^/]*\.(png|svg|ico)$|^\/static\/favicon/;

/**
 * Settle the fields assistants and base models have in common. For a base
 * model (`base` is its name) every loss gets the same reason: none of it was
 * part of an assistant.
 */
export function settler(context, { path, at }, assistant, base) {
  return (where, what, fate, more = {}) => {
    if (!base || fate.outcome === 'info') {
      return context.ledger.settle(path, at + where, {
        assistant,
        what: base ? `Base model ${base}: ${what}` : what,
        ...fate,
        ...more
      });
    }
    return context.ledger.settle(path, at + where, {
      what: `Base model ${base}: ${what}`,
      outcome: 'lost',
      why: 'Set on the base model itself, for people who chose it without an assistant. This tool moves assistants only. An admin sets up models in iHub.',
      ...more
    });
  };
}

export function readBaseModel(context, entry) {
  const { model } = entry;
  const settle = settler(context, entry, null, firstText(model.name, model.id));
  settle('/params/temperature', 'Temperature', SAMPLING);
  settle('/name', 'Name', { outcome: 'info', why: 'An admin names models in iHub.' });
  settle('/meta/description', 'Description', lost(''));
  readParams(model, settle);
  readCapabilities(model, settle, null);
  for (const [key, what] of [
    ['toolIds', 'Tool'],
    ['filterIds', 'Filter'],
    ['defaultFilterIds', 'Filter that is on from the start'],
    ['actionIds', 'Button'],
    ['skillIds', 'Skill'],
    ['defaultFeatureIds', 'Feature that is on from the start']
  ]) {
    listOf(model.meta?.[key]).forEach((id, index) =>
      settle(`/meta/${key}/${index}`, `${what} ${asText(id)}`, lost(''))
    );
  }
  for (const key of ACCESS_KEYS) {
    settle(`/${key}`, 'Who may use it', lost(''), {
      why: `Set on the base model itself: ${describeAccess(context, model)}. In iHub, an admin sets per group which models it may use.`
    });
  }
  readRest(context, entry, null, settle);
}

/** What is left of a model: pictures, voices, dates. */
export function readRest(context, entry, assistant, settle) {
  const { ledger } = context;
  const { path, model, at, outer } = entry;
  const meta = isObject(model.meta) ? model.meta : {};
  const picture = lost('iHub apps use an icon and a colour. Choose them in the app editor.');
  if (isText(meta.profile_image_url)) {
    settle(
      '/meta/profile_image_url',
      'Picture',
      DEFAULT_PICTURE.test(meta.profile_image_url)
        ? { outcome: 'info', why: 'The standard picture of Open WebUI.' }
        : picture
    );
  }
  for (const where of ['/meta/background_image_url', '/background_image_data']) {
    const value = where.startsWith('/meta')
      ? meta.background_image_url
      : model.background_image_data;
    if (value) settle(where, 'Background picture', lost('An iHub app has no background picture.'));
  }
  const tags = { outcome: 'manual', why: 'iHub sorts apps by category. Choose one for the app.' };
  listOf(meta.tags).forEach((_tag, index) => settle(`/meta/tags/${index}`, 'Tags', tags));
  for (const [key, what] of [
    ['voice', 'Voice'],
    ['tts', 'Voice'],
    ['voice_avatar', 'Speaking figure']
  ]) {
    if (!meta[key] || canonical(meta[key]) === '{}') continue;
    settle(
      `/meta/${key}`,
      what,
      key === 'voice_avatar'
        ? lost('iHub has no speaking figure.')
        : {
            outcome: 'manual',
            why: 'iHub has other voices. Choose one in the voice settings of the app.'
          }
    );
  }
  for (const [key, what] of [
    ['imageModelId', 'Model for pictures'],
    ['videoModelId', 'Model for videos'],
    ['machineId', 'Computer the code runs on']
  ]) {
    if (meta[key]) settle(`/meta/${key}`, what, lost('An iHub app has no field for it.'));
  }
  if (isObject(meta.i18n)) {
    for (const [language, texts] of Object.entries(meta.i18n)) {
      for (const key of Object.keys(isObject(texts) ? texts : {})) {
        settle(`/meta/i18n${pointer(language, key)}`, `Translation into ${language} (${key})`, {
          outcome: 'manual',
          why: 'iHub can hold it, but this import writes one language. Add it in the app editor.'
        });
      }
    }
  }
  if (meta.hidden === true) {
    settle('/meta/hidden', 'Hidden in the list', {
      outcome: 'manual',
      why: 'It was hidden from people. The imported app is visible to everyone who may use it.'
    });
  } else if (meta.hidden === false) settle('/meta/hidden', 'Hidden in the list', SWITCHED_OFF);
  if (assistant === null) {
    settle('/is_active', model.is_active ? 'Switched on' : 'Switched off', {
      outcome: 'info',
      why: 'An admin switches models on in iHub.'
    });
  } else if (model.is_active === false) {
    settle('/is_active', 'Switched off', {
      outcome: 'moved',
      why: 'It was switched off in Open WebUI, and the app is switched off too.'
    });
  } else if ('is_active' in model) {
    settle('/is_active', 'Switched on', {
      outcome: 'info',
      why: 'Every imported app starts switched off. Switch it on when you have checked it.'
    });
  }
  const facts = [
    'id',
    'user_id',
    'version_id',
    'updated_at',
    'created_at',
    'write_access',
    'object',
    'created',
    'owned_by',
    'connection_type',
    'urlIdx'
  ];
  for (const where of outer === undefined ? [at] : [at, outer]) {
    settleKeys(ledger, path, where, assistant, 'Bookkeeping of Open WebUI', facts);
    settleKeys(ledger, path, where, assistant, 'Details of the base model', ['ollama', 'openai']);
    if (listOf(ledger.valueAt(path, `${where}/tags`)).length > 0) {
      ledger.settle(path, `${where}/tags`, { assistant, what: 'Tags', ...tags });
    }
    if (Object.values(ledger.valueAt(path, `${where}/user`) || {}).some(isText)) {
      ledger.settle(path, `${where}/user`, {
        assistant,
        what: 'Owner',
        outcome: 'lost',
        why: 'An iHub app has no owner. The administrators look after it.'
      });
    }
  }
  settle('/base_model_id', 'Base model', { outcome: 'info', why: '' });
}
