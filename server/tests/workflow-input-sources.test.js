// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A workflow's file input takes files from other places than an upload: a
 * connected storage, a document of a project or a whole project, an iFinder
 * document or an iFinder search. The run reads them once, when it starts, with
 * the rights of the person who starts it, and keeps their text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { INPUT_SOURCE_KINDS, resolveInputSources } from '../services/workflow/v2/inputSources.js';
import { ServiceError } from '../utils/ServiceError.js';

const WORKFLOW = {
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { statements: { type: 'files' }, focus: { type: 'text' } }
    }
  ]
};
const ADA = { id: 'user-ada', groups: ['authenticated'] };

/** Readers that answer from a table and note whose rights they read with. */
function fakeReaders(calls = []) {
  return {
    itemText: async (_project, item, ctx) => {
      calls.push({ kind: item.kind, ref: item.ref, user: ctx.user.id });
      if (item.ref.itemId === 'closed') {
        throw new ServiceError('SOURCE_FORBIDDEN', 'Not for this reader (secret title)');
      }
      return { text: `text of ${item.kind} ${JSON.stringify(item.ref)}` };
    },
    sourceFile: async ({ source, user }) => {
      calls.push({ kind: source.kind, ref: source.ref, user: user.id });
      return { bytes: Buffer.from('raw'), contentType: 'application/pdf', name: 'Plan.pdf' };
    },
    extract: async file => ({ text: `extracted ${file.name}` }),
    project: async (projectId, user) => {
      calls.push({ kind: 'project', ref: { projectId }, user: user.id });
      return {
        id: projectId,
        items: [
          { id: 'a', name: 'First.docx', status: 'ready' },
          { id: 'b', name: 'Still reading.pdf', status: 'pending' },
          { id: 'c', name: 'Second.md', status: 'stale' }
        ]
      };
    }
  };
}

describe('the file sources of a workflow input', () => {
  it('reads every kind with the rights of the person starting, and keeps uploads', async () => {
    const calls = [];
    const upload = { name: 'Upload.txt', text: 'typed in the browser' };
    const data = {
      focus: 'Section 12',
      statements: [
        upload,
        { source: { kind: 'nextcloud', ref: { providerId: 'nc', path: '/Plan.pdf' } } },
        { source: { kind: 'ifinder-document', ref: { documentId: 'doc-1' } }, name: 'Memo' },
        { source: { kind: 'project-item', ref: { projectId: 'p1', itemId: 'i1' } }, name: 'Note' },
        { source: { kind: 'project', ref: { projectId: 'p2' } } }
      ]
    };
    const resolved = await resolveInputSources(WORKFLOW, data, ADA, {
      readers: fakeReaders(calls)
    });

    assert.equal(resolved.focus, 'Section 12');
    assert.deepEqual(
      resolved.statements.map(file => [file.name, file.source?.kind ?? 'upload']),
      [
        ['Upload.txt', 'upload'],
        ['Plan.pdf', 'nextcloud'],
        ['Memo', 'ifinder-document'],
        ['Note', 'project-item'],
        ['First.docx', 'project'],
        ['Second.md', 'project']
      ]
    );
    assert.equal(resolved.statements[0], upload);
    assert.equal(resolved.statements[1].text, 'extracted Plan.pdf');
    // A whole project is read through a link to each of its documents.
    assert.deepEqual(
      calls.filter(call => call.ref.itemId === 'a' || call.ref.itemId === 'c').map(c => c.kind),
      ['project-item', 'project-item']
    );
    assert.ok(calls.every(call => call.user === ADA.id));
    // The start data the caller passed in is not changed.
    assert.equal(data.statements.length, 5);
  });

  it('leaves start data without references untouched, and reads nothing', async () => {
    const calls = [];
    const data = { statements: [{ name: 'a.txt', text: 'A' }] };
    const resolved = await resolveInputSources(WORKFLOW, data, ADA, {
      readers: fakeReaders(calls)
    });
    assert.equal(resolved, data);
    assert.equal(calls.length, 0);
  });

  it('refuses a reference without a signed-in person, and a kind it does not read', async () => {
    const data = {
      statements: [{ source: { kind: 'ifinder-document', ref: { documentId: 'x' } } }]
    };
    await assert.rejects(
      resolveInputSources(WORKFLOW, data, { id: 'anonymous' }, { readers: fakeReaders() }),
      { code: 'SOURCE_FORBIDDEN', status: 403 }
    );
    // A search is no file: it is an input of its own, which Find documents runs.
    const odd = { statements: [{ source: { kind: 'ifinder-query', ref: { query: 'x' } } }] };
    await assert.rejects(resolveInputSources(WORKFLOW, odd, ADA, { readers: fakeReaders() }), {
      code: 'SOURCE_INVALID',
      status: 400
    });
    assert.ok(!INPUT_SOURCE_KINDS.includes('upload'));
  });

  it('names the input but never the document when a source refuses the reader', async () => {
    const data = {
      statements: [{ source: { kind: 'project-item', ref: { projectId: 'p', itemId: 'closed' } } }]
    };
    await assert.rejects(
      resolveInputSources(WORKFLOW, data, ADA, { readers: fakeReaders() }),
      error => {
        assert.equal(error.code, 'SOURCE_FORBIDDEN');
        assert.equal(error.status, 403);
        assert.deepEqual(error.details, { input: 'statements' });
        assert.doesNotMatch(error.message, /secret title|closed/);
        return true;
      }
    );
  });
});
