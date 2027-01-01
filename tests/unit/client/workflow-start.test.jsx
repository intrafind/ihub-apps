// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it, expect } from '@jest/globals';
import {
  invalidFieldsOf,
  missingFieldsOf,
  offersModelChoice,
  startDataOf,
  startFieldsOf,
  startValuesOf,
  stepCountOf,
  uploadFormatsOf
} from '../../../client/src/features/workflows/utils/workflowStart.js';

/**
 * The Workflows page reads a version 2 workflow (`schemaVersion: 2`, steps)
 * as it reads a legacy one (nodes): its number of steps, the fields of its
 * start dialog from the inputs of its Start step, and the start data it sends.
 */

const STEPS = {
  id: 'brief',
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        topic: { type: 'text', required: true, label: { en: 'Topic', de: 'Thema' } },
        tone: { type: 'select', options: ['short', 'long', 3], default: 'short', required: true },
        sources: { type: 'lines', default: ['a', 'b'] },
        files: { type: 'files', accept: ['pdf'], maxSizeMB: 5 },
        pages: { type: 'number' },
        note: { type: 'text', required: true, default: '' },
        draft: { type: 'boolean', default: true },
        strict: { type: 'boolean' }
      }
    },
    { id: 'each', kind: 'for-each', items: 'input.sources' },
    { id: 'inside', kind: 'write-result', parent: 'each', name: 'x.md', template: 'x' },
    { id: 'report', kind: 'write-result', name: 'r.md', template: 'r' }
  ]
};

const LEGACY = {
  id: 'old',
  nodes: [
    { id: 'start', type: 'start', config: { inputVariables: [{ name: 'q', type: 'text' }] } },
    { id: 'ask', type: 'prompt' },
    { id: 'end', type: 'end' }
  ]
};

describe('a workflow on the Workflows page', () => {
  it('counts the top-level steps of a version 2 workflow and the nodes of a legacy one', () => {
    expect(stepCountOf(STEPS)).toBe(3);
    expect(stepCountOf(LEGACY)).toBe(3);
    expect(stepCountOf({})).toBe(0);
  });

  it('asks for the inputs of the Start step', () => {
    const fields = startFieldsOf(STEPS);
    expect(fields.map(field => [field.name, field.type, field.required])).toEqual([
      ['topic', 'text', true],
      // A required input with a default can be left empty: the step takes the default.
      ['tone', 'select', false],
      ['sources', 'textarea', false],
      ['files', 'file', false],
      ['pages', 'number', false],
      // An empty default leaves a required input required: the step would refuse it.
      ['note', 'text', true],
      ['draft', 'boolean', false],
      ['strict', 'boolean', false]
    ]);
    expect(fields[0].label).toEqual({ en: 'Topic', de: 'Thema' });
    expect(fields[1].options).toEqual([
      { value: 'short', label: 'short' },
      { value: 'long', label: 'long' },
      { value: '3', label: '3' }
    ]);
    expect(fields[1].placeholder).toBe('short');
    expect(fields[2].placeholder).toBe('a\nb');
    // The uploader matches a file by MIME type or extension, not by a bare kind
    expect(fields[3]).toMatchObject({
      multiple: true,
      accept: ['application/pdf', '.pdf'],
      maxSizeMB: 5
    });
  });

  it('keeps the input variables of a legacy start node', () => {
    expect(startFieldsOf(LEGACY)).toEqual([{ name: 'q', type: 'text' }]);
  });

  it('sends lines as a list and a select choice with its own type', () => {
    expect(
      startDataOf(STEPS, { topic: 'Rivers', sources: ' a \n\n b\n', tone: '3', pages: 4 })
    ).toEqual({ topic: 'Rivers', sources: ['a', 'b'], tone: 3, pages: 4 });
    const legacyValues = { q: 'x\ny' };
    expect(startDataOf(LEGACY, legacyValues)).toBe(legacyValues);
  });

  it('turns file kinds into the formats the uploader matches', () => {
    expect(uploadFormatsOf(['pdf', '.DOCX', 'text/plain', 'xyz'])).toEqual([
      'application/pdf',
      '.pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.docx',
      'text/plain',
      '.xyz'
    ]);
  });

  it('starts a checkbox as the run would take it', () => {
    expect(startValuesOf(STEPS)).toEqual({ draft: true, strict: false });
    expect(startValuesOf(LEGACY)).toEqual({});
  });

  test('start data that is edited goes back into the texts of its fields', () => {
    const workflow = {
      schemaVersion: 2,
      steps: [
        {
          id: 'start',
          kind: 'start',
          inputs: {
            links: { type: 'lines' },
            depth: { type: 'select', options: [1, 2] },
            data: { type: 'data' },
            strict: { type: 'boolean', default: true },
            count: { type: 'number' }
          }
        }
      ]
    };
    const data = { links: ['a', 'b'], depth: 2, data: { a: 1 }, strict: false, count: 0 };
    const values = startValuesOf(workflow, data);
    expect(values).toMatchObject({ links: 'a\nb', depth: '2', strict: false, count: 0 });
    expect(startDataOf(workflow, values)).toEqual(data);
  });

  it('finds a required field missing after its value is put in shape', () => {
    const fields = startFieldsOf(STEPS);
    const missing = values =>
      missingFieldsOf(fields, startDataOf(STEPS, values)).map(field => field.name);
    expect(missing({ topic: '   ', note: 'x' })).toEqual(['topic']);
    expect(missing({ topic: 'Rivers' })).toEqual(['note']);
    expect(missing({ topic: 'Rivers', note: 'x', draft: false })).toEqual([]);
    // A required lines input of blank lines is an empty list: missing
    const lines = {
      schemaVersion: 2,
      steps: [{ id: 'start', kind: 'start', inputs: { q: { type: 'lines', required: true } } }]
    };
    expect(
      missingFieldsOf(startFieldsOf(lines), startDataOf(lines, { q: ' \n \n' })).map(f => f.name)
    ).toEqual(['q']);
  });

  it('asks for a search that Find documents runs in, even when it is not marked required', () => {
    const workflow = {
      schemaVersion: 2,
      steps: [
        {
          id: 'start',
          kind: 'start',
          inputs: { scope: { type: 'search' }, note: { type: 'text' } }
        },
        { id: 'find', kind: 'find-documents', source: 'ifinder', search: { ref: 'input.scope' } }
      ]
    };
    const fields = startFieldsOf(workflow);
    expect(fields.find(field => field.name === 'scope').required).toBe(true);
    expect(fields.find(field => field.name === 'note').required).toBe(false);
  });

  it('asks for a project that Find documents searches, with the project picker', () => {
    const workflow = {
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start', inputs: { where: { type: 'project' } } },
        { id: 'find', kind: 'find-documents', source: 'project', project: { ref: 'input.where' } }
      ]
    };
    const [field] = startFieldsOf(workflow);
    expect(field).toMatchObject({ name: 'where', type: 'project', required: true });
  });

  it('offers a choice of model only for a legacy workflow with a prompt node', () => {
    expect(offersModelChoice(LEGACY)).toBe(true);
    expect(offersModelChoice(STEPS)).toBe(false);
  });

  it('reads structured data as JSON, and names a field that is not JSON', () => {
    const workflow = {
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start', inputs: { event: { type: 'data', example: '{"a":1}' } } }
      ]
    };
    const fields = startFieldsOf(workflow);
    expect(fields[0]).toMatchObject({ type: 'textarea', placeholder: '{"a":1}' });
    const good = startDataOf(workflow, { event: '{"a": [1]}' });
    expect(good).toEqual({ event: { a: [1] } });
    expect(invalidFieldsOf(fields, good)).toEqual([]);
    const names = text =>
      invalidFieldsOf(fields, startDataOf(workflow, { event: text })).map(field => field.name);
    expect(names('{"a":')).toEqual(['event']);
    expect(names('7')).toEqual(['event']);
    expect(names('')).toEqual([]);
  });
});
