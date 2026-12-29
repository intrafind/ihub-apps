// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { asText, canonical, pointer } from '../../ledger.js';
import { isSecretName, maskValue } from '../../secrets.js';
import { isObject, listOf, lost, SWITCHED_OFF } from './values.js';

/**
 * The parameters and abilities of a model, and what iHub has in their place.
 *
 * @module shared/switchover/readers/openWebUi/settings
 */

export const SAMPLING = lost(
  'In iHub this is a setting of the model, for all apps that use it. An app cannot change it.'
);

const RUNTIME = lost(
  'A setting for running the model itself. Whoever runs the model for iHub has to set it there.'
);

const LENGTH = lost(
  'In iHub the length of answers and of the conversation is a setting of the model, for all apps that use it.'
);

const zero = value => Number(asText(value)) === 0;

const minusOne = value => Number(asText(value)) === -1;

const one = value => Number(asText(value)) === 1;

/** `[what, fate, is it at its default?]` */
const PARAMS = {
  top_p: ['Top P', SAMPLING, one],
  top_k: ['Top K', SAMPLING],
  min_p: ['Min P', SAMPLING, zero],
  tfs_z: ['Tail-free sampling', SAMPLING, one],
  frequency_penalty: ['Frequency penalty', SAMPLING, zero],
  presence_penalty: ['Presence penalty', SAMPLING, zero],
  repeat_penalty: ['Repeat penalty', SAMPLING, one],
  repeat_last_n: ['Repeat penalty window', SAMPLING],
  mirostat: ['Mirostat', SAMPLING, zero],
  mirostat_eta: ['Mirostat learning rate', SAMPLING],
  mirostat_tau: ['Mirostat target', SAMPLING],
  logit_bias: ['Preferred and banned words', SAMPLING],
  seed: ['Seed', lost('iHub does not fix the seed. The same question can get another wording.')],
  stop: [
    'Stop words',
    lost('iHub has no stop words. An answer goes on where Open WebUI cut it off.')
  ],
  max_tokens: ['Longest answer', LENGTH, minusOne],
  num_predict: ['Longest answer', LENGTH, minusOne],
  num_ctx: ['Context length', LENGTH],
  num_keep: ['Tokens kept', RUNTIME],
  num_batch: ['Batch size', RUNTIME],
  num_thread: ['Threads', RUNTIME],
  num_gpu: ['GPU layers', RUNTIME],
  use_mmap: ['Memory mapping', RUNTIME],
  use_mlock: ['Memory locking', RUNTIME],
  keep_alive: ['Time the model stays loaded', RUNTIME],
  format: [
    'Answer format',
    lost('A fixed answer format is not taken over. Set the output schema of the app in iHub.')
  ],
  response_format: [
    'Answer format',
    lost('A fixed answer format is not taken over. Set the output schema of the app in iHub.')
  ],
  reasoning_effort: [
    'Reasoning effort',
    {
      outcome: 'manual',
      why: 'iHub has this per app, but it is not set by this import. Choose the thinking level in the app.'
    }
  ],
  verbosity: [
    'Length of the answers',
    lost(
      'iHub has no setting for it. Say in the instructions of the app how long an answer should be.'
    )
  ],
  thinking: [
    'Thinking',
    {
      outcome: 'manual',
      why: 'iHub has this per app, but it is not set by this import. Choose the thinking level in the app.'
    }
  ],
  think: [
    'Thinking',
    {
      outcome: 'manual',
      why: 'iHub has this per app, but it is not set by this import. Choose the thinking level in the app.'
    }
  ],
  function_calling: [
    'How the model calls tools',
    {
      outcome: 'changed',
      why: 'Open WebUI described the tools in the prompt. iHub always uses the tool calls of the model, so pick a model that supports them.'
    },
    value => value === 'native'
  ],
  stream_response: [
    'Answer shown while it is written',
    {
      outcome: 'changed',
      why: 'It was switched off. iHub shows an answer while it is written.'
    },
    value => value === true
  ],
  stream_delta_chunk_size: [
    'Size of the pieces of an answer',
    { outcome: 'info', why: 'How often the screen is updated. iHub decides that itself.' }
  ],
  reasoning_tags: [
    'Marks around the reasoning',
    lost('iHub finds the reasoning of a model by the settings of that model.')
  ],
  compact_token_threshold: [
    'When long chats are shortened',
    lost('iHub decides by the context length of the model when a long chat is shortened.')
  ],
  tool_approval_mode: [
    'Approval before tools run',
    lost('In iHub each action of an integration says whether it asks first. Set it there.'),
    value => value === 'full'
  ],
  note_id: [
    'Linked note',
    lost('Open WebUI notes are in no export. Copy the text into the instructions if it matters.')
  ]
};

export const CAPABILITY = {
  web_search: ['webSearch', 'Web search'],
  image_generation: ['imageGeneration', 'Image generation'],
  code_interpreter: ['codeInterpreter', 'Code interpreter']
};

const OPTIONAL_CAPABILITY = {
  web_search: {
    outcome: 'manual',
    why: 'People could switch it on in a chat if the server offered it. It is off in iHub; switch it on in the app if you want it.'
  },
  image_generation: {
    outcome: 'manual',
    why: 'People could switch it on in a chat if the server offered it. In iHub, pictures come from the model: pick one that creates images.'
  },
  code_interpreter: lost(
    'People could switch it on in a chat if the server offered it. iHub runs no Python for an app.'
  )
};

/** Capabilities that decide nothing iHub leaves open: `[what, fate when on, fate when off]`. */
const DISPLAY = {
  citations: [
    'Sources under an answer',
    { outcome: 'changed', why: 'iHub shows the sources of an answer in its own way.' },
    { outcome: 'changed', why: 'They were hidden. iHub shows them when an answer uses files.' }
  ],
  status_updates: [
    'Progress messages',
    { outcome: 'info', why: 'Display only. iHub shows progress in its own way.' },
    { outcome: 'changed', why: 'They were hidden. iHub shows what an app is doing.' }
  ],
  usage: [
    'Token counts under an answer',
    lost('An app cannot show token counts to people.'),
    SWITCHED_OFF
  ],
  file_context: [
    'Attached files are put into the prompt',
    { outcome: 'info', why: 'iHub reads attached files too.' },
    { outcome: 'changed', why: 'It was switched off. iHub gives attached files to the model.' }
  ],
  builtin_tools: [
    'Built-in tools',
    lost(
      'The model could look up the time, earlier chats, notes and similar things by itself. The app starts without these tools.'
    ),
    SWITCHED_OFF
  ],
  memory: [
    'Memory',
    lost('What Open WebUI remembered about people is in no export, and the app starts without it.'),
    SWITCHED_OFF
  ],
  terminal: ['Terminal', lost('An app has no terminal to run commands in.'), SWITCHED_OFF]
};

export function readParams(model, settle) {
  const params = isObject(model.params) ? model.params : {};
  for (const [key, [what, fate, isDefault]] of Object.entries(PARAMS)) {
    if (!(key in params) || params[key] === null || params[key] === '') continue;
    settle(
      `/params/${key}`,
      what,
      isDefault?.(params[key]) ? { outcome: 'info', why: 'Same as in iHub without it.' } : fate
    );
  }
  for (const [key, value] of Object.entries(params.custom_params || {})) {
    const secret = /key|token|secret|password|auth/i.test(key) || isObject(value);
    const holdsKey = canonical(maskValue(value, isSecretName(key))) !== canonical(value);
    settle(
      `/params/custom_params${pointer(key)}`,
      `Own parameter ${key}`,
      holdsKey
        ? {
            outcome: 'manual',
            why: 'It held a key or a password, so its value is not shown in full. iHub sends no parameters of an app to a model: if the model needs the key, an admin has to enter it again with the model in iHub.'
          }
        : lost('Sent to the model as it is. iHub sends no parameters of an app to a model.'),
      { secret }
    );
  }
}

/** Capabilities of the model form. `assistant` is `null` for a base model. */
export function readCapabilities(model, settle, claim) {
  const capabilities = isObject(model.meta?.capabilities) ? model.meta.capabilities : {};
  const atStart = listOf(model.meta?.defaultFeatureIds);
  for (const [key, [, what]] of Object.entries(CAPABILITY)) {
    if (!(key in capabilities)) continue;
    if (claim && (!capabilities[key] || atStart.includes(key))) claim(key);
    else {
      settle(
        `/meta/capabilities/${key}`,
        what,
        capabilities[key] ? OPTIONAL_CAPABILITY[key] : SWITCHED_OFF
      );
    }
  }
  if (!claim) settle('/meta/capabilities/file_upload', 'File upload', SWITCHED_OFF);
  if (!claim) {
    // On a base model these describe the model and change no assistant.
    for (const [key, what] of [
      ['vision', 'Pictures in a question'],
      ['citations', DISPLAY.citations[0]],
      ['file_context', DISPLAY.file_context[0]],
      ['status_updates', DISPLAY.status_updates[0]]
    ]) {
      if (typeof capabilities[key] !== 'boolean') continue;
      settle(`/meta/capabilities/${key}`, what, {
        outcome: 'info',
        why: 'Describes the model. An admin sets up models in iHub.'
      });
    }
  }
  for (const [key, [what, on, off]] of Object.entries(DISPLAY)) {
    if (typeof capabilities[key] !== 'boolean') continue;
    settle(`/meta/capabilities/${key}`, what, capabilities[key] ? on : off);
  }
  const builtin = isObject(model.meta?.builtinTools) ? model.meta.builtinTools : {};
  for (const [key, on] of Object.entries(builtin)) {
    if (typeof on !== 'boolean') continue;
    const what = `Built-in tool ${key.replace(/_/g, ' ')}`;
    let fate = lost('The model could use this by itself. The app starts without it.');
    if (!on || capabilities.builtin_tools === false) fate = SWITCHED_OFF;
    else if (Object.hasOwn(CAPABILITY, key) && key in capabilities) {
      fate = { outcome: 'info', why: `See "${CAPABILITY[key][1]}".` };
    } else if (key === 'knowledge') {
      fate = {
        outcome: 'changed',
        why: 'The app searches the files of its own project. It cannot search other knowledge bases a person has access to.'
      };
    }
    settle(`/meta/builtinTools${pointer(key)}`, what, fate);
  }
}
