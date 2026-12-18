// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A version 2 workflow started from a chat (#3774): the tool the model gets
 * lists the Start inputs, and the message, the model's values and the files
 * attached to the message fill them, so the Start step runs.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chatStartData,
  chatToolParameters,
  startInputsOf,
  takesChatFiles
} from '../services/workflow/v2/chatInputs.js';
import { runStartStep } from '../services/workflow/v2/steps/StartStep.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultWorkflow = id =>
  JSON.parse(fs.readFileSync(path.join(here, '..', 'defaults', 'workflows', `${id}.json`), 'utf8'));

const workflow = inputs => ({
  schemaVersion: 2,
  steps: [{ id: 'start', kind: 'start', inputs }]
});

const startOf = definition => definition.steps.find(step => step.kind === 'start');

describe('chatToolParameters', () => {
  it('lists every Start input but files, typed as declared', () => {
    const params = chatToolParameters(
      workflow({
        topic: { type: 'text', label: { en: 'Topic', de: 'Thema' }, required: true },
        count: { type: 'number', required: true },
        strict: { type: 'boolean' },
        tone: { type: 'select', options: ['short', 'long'] },
        names: { type: 'lines' },
        documents: { type: 'files' }
      }),
      'de'
    );
    assert.deepEqual(Object.keys(params.properties), [
      'input',
      'topic',
      'count',
      'strict',
      'tone',
      'names'
    ]);
    assert.equal(params.properties.topic.description, 'Thema');
    assert.equal(params.properties.count.type, 'number');
    assert.deepEqual(params.properties.tone.enum, ['short', 'long']);
    assert.deepEqual(params.properties.names, {
      type: 'array',
      items: { type: 'string' },
      description: 'names'
    });
    // A required text input is filled by the message; a required number is not.
    assert.deepEqual(params.required, ['input', 'count']);
  });

  it('gives a legacy workflow nothing but the message', () => {
    const legacy = { nodes: [{ id: 'start', type: 'start' }], steps: undefined };
    assert.deepEqual(startInputsOf(legacy), {});
    assert.deepEqual(Object.keys(chatToolParameters(legacy).properties), ['input']);
  });
});

describe('chatStartData', () => {
  it('puts the message into the first required text input the model left empty', () => {
    const definition = workflow({
      note: { type: 'text' },
      focus: { type: 'text', required: true }
    });
    assert.deepEqual(chatStartData({ workflow: definition, input: 'Krankengeld' }), {
      focus: 'Krankengeld'
    });
    assert.deepEqual(
      chatStartData({ workflow: definition, input: 'Krankengeld', values: { focus: '§ 48' } }),
      { focus: '§ 48', note: 'Krankengeld' }
    );
  });

  it('puts the message into a list input, one entry a line, when there is no text input', () => {
    const definition = {
      schemaVersion: 2,
      steps: [{ id: 'start', kind: 'start', inputs: { topics: { type: 'lines', required: true } } }]
    };
    assert.deepEqual(chatStartData({ workflow: definition, input: 'Rivers\n Mountains \n\n' }), {
      topics: ['Rivers', 'Mountains']
    });
  });

  it('leaves a list input alone when the model filled every text input', () => {
    const definition = {
      schemaVersion: 2,
      steps: [
        {
          id: 'start',
          kind: 'start',
          inputs: { focus: { type: 'text' }, topics: { type: 'lines' } }
        }
      ]
    };
    assert.deepEqual(
      chatStartData({
        workflow: definition,
        input: 'Rivers and more',
        values: { focus: 'Rivers' }
      }),
      { focus: 'Rivers' }
    );
  });

  it('splits only what was typed into list entries, not the host item', () => {
    const definition = {
      schemaVersion: 2,
      steps: [{ id: 'start', kind: 'start', inputs: { topics: { type: 'lines' } } }]
    };
    const data = chatStartData({
      workflow: definition,
      input: 'Rivers\nMountains\n<email>\nSubject: Hello\nBody\n</email>',
      typed: 'Rivers\nMountains'
    });
    assert.deepEqual(data, { topics: ['Rivers', 'Mountains'] });
  });

  it('keeps only declared inputs and puts the attached files into the files input', () => {
    const files = [{ fileName: 'a.pdf', content: 'A' }];
    const data = chatStartData({
      workflow: workflow({ documents: { type: 'files' }, focus: { type: 'text' } }),
      input: 'Look at these',
      values: { other: 'dropped', focus: '' },
      files
    });
    assert.deepEqual(data, { documents: files, focus: 'Look at these' });
  });

  it('runs the rebuilt law consultation from a plain mention', async () => {
    const definition = defaultWorkflow('law-consultation-ifinder');
    assert.equal(takesChatFiles(definition), false);
    const startData = chatStartData({ workflow: definition, input: 'Krankengeld, § 48 SGB V' });
    const { output } = await runStartStep({ step: startOf(definition), startData });
    assert.equal(output.focus, 'Krankengeld, § 48 SGB V');
    assert.equal(output.profile, 'searchprofile-standard');
  });

  it('keeps the default of a text input when the model fills the other one itself', async () => {
    const definition = defaultWorkflow('law-consultation-ifinder');
    const startData = chatStartData({
      workflow: definition,
      input: 'Was gilt beim Krankengeld?',
      values: { focus: 'Krankengeld, § 48 SGB V' }
    });
    assert.equal(startData.profile, undefined);
    const { output } = await runStartStep({ step: startOf(definition), startData });
    assert.equal(output.focus, 'Krankengeld, § 48 SGB V');
    assert.equal(output.profile, 'searchprofile-standard');
  });

  it('gives the upload law consultation the files of the message', async () => {
    const definition = defaultWorkflow('law-consultation-upload');
    assert.equal(takesChatFiles(definition), true);
    const files = [{ fileName: 'statement.txt', content: 'We object.' }];
    const startData = chatStartData({ workflow: definition, input: 'Fristen', files });
    const { output } = await runStartStep({ step: startOf(definition), startData });
    assert.deepEqual(output.documents, files);
    assert.equal(output.focus, 'Fristen');
  });
});
