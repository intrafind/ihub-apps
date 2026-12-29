// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, canonical, pointer } from '../../ledger.js';
import { isSecretName, maskValue } from '../../secrets.js';
import { isObject, listOf, lost, SWITCHED_OFF } from './values.js';

/**
 * The parameters and abilities of a model, and what iHub has in their place.
 *
 * @module shared/switchover/readers/openWebUi/settings
 */

export const SAMPLING = lost(
  say`In iHub this is a setting of the model, for all apps that use it. An app cannot change it.`
);

const RUNTIME = lost(
  say`A setting for running the model itself. Whoever runs the model for iHub has to set it there.`
);

const LENGTH = lost(
  say`In iHub the length of answers and of the conversation is a setting of the model, for all apps that use it.`
);

const zero = value => Number(asText(value)) === 0;

const minusOne = value => Number(asText(value)) === -1;

const one = value => Number(asText(value)) === 1;

/** `[what, fate, is it at its default?]` */
const PARAMS = {
  top_p: [say`Top P`, SAMPLING, one],
  top_k: [say`Top K`, SAMPLING],
  min_p: [say`Min P`, SAMPLING, zero],
  tfs_z: [say`Tail-free sampling`, SAMPLING, one],
  frequency_penalty: [say`Frequency penalty`, SAMPLING, zero],
  presence_penalty: [say`Presence penalty`, SAMPLING, zero],
  repeat_penalty: [say`Repeat penalty`, SAMPLING, one],
  repeat_last_n: [say`Repeat penalty window`, SAMPLING],
  mirostat: [say`Mirostat`, SAMPLING, zero],
  mirostat_eta: [say`Mirostat learning rate`, SAMPLING],
  mirostat_tau: [say`Mirostat target`, SAMPLING],
  logit_bias: [say`Preferred and banned words`, SAMPLING],
  seed: [
    say`Seed`,
    lost(say`iHub does not fix the seed. The same question can get another wording.`)
  ],
  stop: [
    say`Stop words`,
    lost(say`iHub has no stop words. An answer goes on where Open WebUI cut it off.`)
  ],
  max_tokens: [say`Longest answer`, LENGTH, minusOne],
  num_predict: [say`Longest answer`, LENGTH, minusOne],
  num_ctx: [say`Context length`, LENGTH],
  num_keep: [say`Tokens kept`, RUNTIME],
  num_batch: [say`Batch size`, RUNTIME],
  num_thread: [say`Threads`, RUNTIME],
  num_gpu: [say`GPU layers`, RUNTIME],
  use_mmap: [say`Memory mapping`, RUNTIME],
  use_mlock: [say`Memory locking`, RUNTIME],
  keep_alive: [say`Time the model stays loaded`, RUNTIME],
  format: [
    say`Answer format`,
    lost(say`A fixed answer format is not taken over. Set the output schema of the app in iHub.`)
  ],
  response_format: [
    say`Answer format`,
    lost(say`A fixed answer format is not taken over. Set the output schema of the app in iHub.`)
  ],
  reasoning_effort: [
    say`Reasoning effort`,
    {
      outcome: 'manual',
      why: say`iHub has this per app, but it is not set by this import. Choose the thinking level in the app.`
    }
  ],
  verbosity: [
    say`Length of the answers`,
    lost(
      say`iHub has no setting for it. Say in the instructions of the app how long an answer should be.`
    )
  ],
  thinking: [
    say`Thinking`,
    {
      outcome: 'manual',
      why: say`iHub has this per app, but it is not set by this import. Choose the thinking level in the app.`
    }
  ],
  think: [
    say`Thinking`,
    {
      outcome: 'manual',
      why: say`iHub has this per app, but it is not set by this import. Choose the thinking level in the app.`
    }
  ],
  function_calling: [
    say`How the model calls tools`,
    {
      outcome: 'changed',
      why: say`Open WebUI described the tools in the prompt. iHub always uses the tool calls of the model, so pick a model that supports them.`
    },
    value => value === 'native'
  ],
  stream_response: [
    say`Answer shown while it is written`,
    {
      outcome: 'changed',
      why: say`It was switched off. iHub shows an answer while it is written.`
    },
    value => value === true
  ],
  stream_delta_chunk_size: [
    say`Size of the pieces of an answer`,
    { outcome: 'info', why: say`How often the screen is updated. iHub decides that itself.` }
  ],
  reasoning_tags: [
    say`Marks around the reasoning`,
    lost(say`iHub finds the reasoning of a model by the settings of that model.`)
  ],
  compact_token_threshold: [
    say`When long chats are shortened`,
    lost(say`iHub decides by the context length of the model when a long chat is shortened.`)
  ],
  tool_approval_mode: [
    say`Approval before tools run`,
    lost(say`In iHub each action of an integration says whether it asks first. Set it there.`),
    value => value === 'full'
  ],
  note_id: [
    say`Linked note`,
    lost(
      say`The export of the models leaves the text of a note out. Copy it from Open WebUI into the instructions if it matters.`
    )
  ]
};

export const CAPABILITY = {
  web_search: ['webSearch', say`Web search`],
  image_generation: ['imageGeneration', say`Image generation`],
  code_interpreter: ['codeInterpreter', say`Code interpreter`]
};

const OPTIONAL_CAPABILITY = {
  web_search: {
    outcome: 'manual',
    why: say`People could switch it on in a chat if the server offered it. It is off in iHub; switch it on in the app if you want it.`
  },
  image_generation: {
    outcome: 'manual',
    why: say`People could switch it on in a chat if the server offered it. In iHub, pictures come from the model: pick one that creates images.`
  },
  code_interpreter: lost(
    say`People could switch it on in a chat if the server offered it. iHub runs no Python for an app.`
  )
};

/** Capabilities that decide nothing iHub leaves open: `[what, fate when on, fate when off]`. */
const DISPLAY = {
  citations: [
    say`Sources under an answer`,
    { outcome: 'changed', why: say`iHub shows the sources of an answer in its own way.` },
    { outcome: 'changed', why: say`They were hidden. iHub shows them when an answer uses files.` }
  ],
  status_updates: [
    say`Progress messages`,
    { outcome: 'info', why: say`Display only. iHub shows progress in its own way.` },
    { outcome: 'changed', why: say`They were hidden. iHub shows what an app is doing.` }
  ],
  usage: [
    say`Token counts under an answer`,
    lost(say`An app cannot show token counts to people.`),
    SWITCHED_OFF
  ],
  file_context: [
    say`Attached files are put into the prompt`,
    { outcome: 'info', why: say`iHub reads attached files too.` },
    { outcome: 'changed', why: say`It was switched off. iHub gives attached files to the model.` }
  ],
  builtin_tools: [
    say`Built-in tools`,
    lost(
      say`The model could look up the time, earlier chats, notes and similar things by itself. The app starts without these tools.`
    ),
    SWITCHED_OFF
  ],
  memory: [
    say`Memory`,
    lost(
      say`What Open WebUI remembered about people is in no export, and the app starts without it.`
    ),
    SWITCHED_OFF
  ],
  terminal: [say`Terminal`, lost(say`An app has no terminal to run commands in.`), SWITCHED_OFF]
};

export function readParams(model, settle) {
  const params = isObject(model.params) ? model.params : {};
  for (const [key, [what, fate, isDefault]] of Object.entries(PARAMS)) {
    if (!(key in params) || params[key] === null || params[key] === '') continue;
    settle(
      `/params/${key}`,
      what,
      isDefault?.(params[key]) ? { outcome: 'info', why: say`Same as in iHub without it.` } : fate
    );
  }
  for (const [key, value] of Object.entries(params.custom_params || {})) {
    const secret = /key|token|secret|password|auth/i.test(key) || isObject(value);
    const holdsKey = canonical(maskValue(value, isSecretName(key))) !== canonical(value);
    settle(
      `/params/custom_params${pointer(key)}`,
      say`Own parameter ${key}`,
      holdsKey
        ? {
            outcome: 'manual',
            why: say`It held a key or a password, so its value is not shown in full. iHub sends no parameters of an app to a model: if the model needs the key, an admin has to enter it again with the model in iHub.`
          }
        : lost(say`Sent to the model as it is. iHub sends no parameters of an app to a model.`),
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
  if (!claim) settle('/meta/capabilities/file_upload', say`File upload`, SWITCHED_OFF);
  if (!claim) {
    // On a base model these describe the model and change no assistant.
    for (const [key, what] of [
      ['vision', say`Pictures in a question`],
      ['citations', DISPLAY.citations[0]],
      ['file_context', DISPLAY.file_context[0]],
      ['status_updates', DISPLAY.status_updates[0]]
    ]) {
      if (typeof capabilities[key] !== 'boolean') continue;
      settle(`/meta/capabilities/${key}`, what, {
        outcome: 'info',
        why: say`Describes the model. An admin sets up models in iHub.`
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
    const what = say`Built-in tool ${key.replace(/_/g, ' ')}`;
    let fate = lost(say`The model could use this by itself. The app starts without it.`);
    if (!on || capabilities.builtin_tools === false) fate = SWITCHED_OFF;
    else if (Object.hasOwn(CAPABILITY, key) && key in capabilities) {
      fate = { outcome: 'info', why: say`See "${CAPABILITY[key][1]}".` };
    } else if (key === 'knowledge') {
      fate = {
        outcome: 'changed',
        why: say`The app searches the files of its own project. It cannot search other knowledge bases a person has access to.`
      };
    }
    settle(`/meta/builtinTools${pointer(key)}`, what, fate);
  }
}
