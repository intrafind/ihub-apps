// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A project as a workflow input (#3774): a Start input of type `project` that
 * the start checks with the rights of the person starting, and a Find
 * documents step that searches the project.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveInputSources } from '../services/workflow/v2/inputSources.js';
import { runStartStep } from '../services/workflow/v2/steps/StartStep.js';
import {
  createFindDocumentsStep,
  projectContent,
  projectDocumentsOf
} from '../services/workflow/v2/steps/FindDocumentsStep.js';
import {
  chatStartData,
  chatToolParameters,
  takesChatProject
} from '../services/workflow/v2/chatInputs.js';
import { readChatContext } from '../services/workflow/v2/chatContext.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { searchInputsReadByFindDocuments } from '../../shared/workflowSearchInputs.js';
import { KnowledgeError } from '../services/knowledge/types.js';

const ADA = { id: 'user-ada', groups: ['authenticated'] };

const WORKFLOW = {
  id: 'project-notes',
  name: { en: 'Notes from a project' },
  description: { en: 'Finds documents of a project and sums them up.' },
  version: '1.0.0',
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { project: { type: 'project' } } },
    { id: 'find', kind: 'find-documents', source: 'project', project: { ref: 'input.project' } }
  ]
};

/** Readers whose project answers for Ada and refuses everyone else. */
function projectReaders(calls = []) {
  return {
    project: async (projectId, user) => {
      calls.push({ projectId, user: user.id });
      if (projectId === 'gone') throw new KnowledgeError('SOURCE_GONE', 'The project is gone');
      if (user.id !== ADA.id) {
        throw new KnowledgeError('SOURCE_FORBIDDEN', 'The reader may not use this project');
      }
      return { id: projectId, name: 'Rivers research', items: [] };
    }
  };
}

describe('a Start input of type project', () => {
  it('is a valid input, and Find documents in a project needs the project, not a query', () => {
    const verdict = workflowConfigSchema.safeParse(WORKFLOW);
    assert.equal(verdict.success, true, JSON.stringify(verdict.error?.issues));
    const withoutProject = structuredClone(WORKFLOW);
    delete withoutProject.steps[1].project;
    const refused = workflowConfigSchema.safeParse(withoutProject);
    assert.equal(refused.success, false);
    assert.match(JSON.stringify(refused.error.issues), /needs the project to search/);
    const unknown = structuredClone(WORKFLOW);
    unknown.steps[1].project = { ref: 'input.other' };
    assert.equal(workflowConfigSchema.safeParse(unknown).success, false);
  });

  it('is checked at the start with the rights of the person starting, and keeps its name', async () => {
    const calls = [];
    const data = await resolveInputSources(WORKFLOW, { project: 'p-1' }, ADA, {
      readers: projectReaders(calls)
    });
    assert.deepEqual(data.project, { id: 'p-1', name: 'Rivers research' });
    assert.deepEqual(calls, [{ projectId: 'p-1', user: ADA.id }]);
  });

  it('refuses a project the person may not use, or one that is gone, with a readable message', async () => {
    await assert.rejects(
      resolveInputSources(
        WORKFLOW,
        { project: 'p-1' },
        { id: 'eve' },
        { readers: projectReaders() }
      ),
      error =>
        error.code === 'SOURCE_FORBIDDEN' &&
        error.message === 'The project of the input "project" cannot be used: you may not use it'
    );
    await assert.rejects(
      resolveInputSources(WORKFLOW, { project: 'gone' }, ADA, { readers: projectReaders() }),
      error => error.code === 'SOURCE_GONE' && /it is gone/.test(error.message)
    );
    await assert.rejects(
      resolveInputSources(
        WORKFLOW,
        { project: 'p-1' },
        { id: 'anonymous' },
        {
          readers: projectReaders()
        }
      ),
      error => error.code === 'SOURCE_FORBIDDEN'
    );
  });

  it('is needed when Find documents searches it, and keeps its id and name', async () => {
    assert.deepEqual([...searchInputsReadByFindDocuments(WORKFLOW)], ['project']);
    await assert.rejects(
      runStartStep({ step: WORKFLOW.steps[0], startData: {}, definition: WORKFLOW }),
      error => error.code === 'STEP_INPUT_MISSING'
    );
    const { output } = await runStartStep({
      step: WORKFLOW.steps[0],
      startData: { project: { id: 'p-1', name: 'Rivers research', extra: true } },
      definition: WORKFLOW
    });
    assert.deepEqual(output.project, { id: 'p-1', name: 'Rivers research' });
    await assert.rejects(
      runStartStep({ step: WORKFLOW.steps[0], startData: { project: 42 }, definition: WORKFLOW }),
      error => error.code === 'STEP_INPUT_INVALID'
    );
  });

  it("takes the chat's project when started from a chat and nothing else filled it", () => {
    assert.deepEqual(chatStartData({ workflow: WORKFLOW, input: 'x', project: 'p-chat' }), {
      project: 'p-chat'
    });
    assert.deepEqual(
      chatStartData({ workflow: WORKFLOW, values: { project: 'p-own' }, project: 'p-chat' }),
      { project: 'p-own' }
    );
  });

  it("reads the chat's project, or the first one attached to it", async () => {
    const readersOf = chat => ({
      readableChat: async () => ({
        chat,
        repository: { getMessages: async () => ({ messages: [] }) }
      }),
      listArtifacts: async () => ({ files: [] }),
      readArtifact: async () => ({})
    });
    const inside = await readChatContext({
      chatId: 'chat-1',
      user: ADA,
      readers: readersOf({ projectId: 'p-in', attachedProjectIds: ['p-att'] })
    });
    assert.equal(inside.projectId, 'p-in');
    const attached = await readChatContext({
      chatId: 'chat-1',
      user: ADA,
      readers: readersOf({ attachedProjectIds: ['p-att'] })
    });
    assert.equal(attached.projectId, 'p-att');
    const none = await readChatContext({ chatId: 'chat-1', user: ADA, readers: readersOf({}) });
    assert.equal(none.projectId, undefined);
    const collection = await readChatContext({
      chatId: 'chat-1',
      user: ADA,
      readers: readersOf({
        attachedProjectIds: ['ifc_0b1c2d3e-0000-4000-8000-000000000001', 'p-att']
      })
    });
    assert.equal(collection.projectId, 'p-att');
  });

  it('is never offered to the model in a chat: only the chat fills it', () => {
    const params = chatToolParameters(WORKFLOW);
    assert.equal(Object.hasOwn(params.properties, 'project'), false);
    assert.equal(params.required.includes('project'), false);
    assert.equal(takesChatProject(WORKFLOW), true);
  });
});

describe('Find documents in a project', () => {
  /** A project source over three documents, noting what it was asked. */
  function projectSource() {
    const calls = [];
    const docs = [
      { id: 'a', title: 'Rivers.md', teasers: ['Rivers carry sediment.'] },
      { id: 'b', title: 'Lakes.md', teasers: [] },
      { id: 'c', title: 'Seas.md', teasers: [] }
    ];
    return {
      calls,
      source: {
        open: async ({ project, user }) => {
          calls.push({ open: project, user: user.id });
          if (project?.id !== 'p-1') {
            const error = new Error('You may not use the project to search');
            error.code = 'STEP_SOURCE_FORBIDDEN';
            throw error;
          }
          return { id: 'p-1' };
        },
        search: async ({ query, opened, from, size }) => {
          calls.push({ query, opened: opened.id });
          const found = query === '*' ? docs : docs.filter(doc => doc.title.includes(query));
          return { results: found.slice(from, from + size), totalFound: found.length };
        },
        content: async ({ documentId }) => ({ text: `Text of ${documentId}` })
      }
    };
  }

  const scope = { input: { project: { id: 'p-1', name: 'Rivers research' } } };

  it('goes through every document of the project without a query', async () => {
    const { source, calls } = projectSource();
    const run = createFindDocumentsStep({ sources: { project: source } });
    const { output } = await run({
      step: WORKFLOW.steps[1],
      scope,
      user: ADA,
      executionId: 'wf-exec-1'
    });
    assert.deepEqual(
      output.documents.map(doc => doc.id),
      ['a', 'b', 'c']
    );
    assert.deepEqual(calls[0], { open: scope.input.project, user: ADA.id });
    assert.deepEqual(calls[1], { query: '*', opened: 'p-1' });
  });

  it('runs its queries in the project and reads the text of what it found', async () => {
    const { source } = projectSource();
    const run = createFindDocumentsStep({ sources: { project: source } });
    const { output } = await run({
      step: { ...WORKFLOW.steps[1], queries: ['Rivers'], content: 'full' },
      scope,
      user: ADA,
      executionId: 'wf-exec-1'
    });
    assert.deepEqual(output.documents, [
      { id: 'a', title: 'Rivers.md', query: 'Rivers', text: 'Text of a' }
    ]);
  });

  it('fails with a readable message for a project the person may not use', async () => {
    const { source } = projectSource();
    const run = createFindDocumentsStep({ sources: { project: source } });
    await assert.rejects(
      run({
        step: WORKFLOW.steps[1],
        scope: { input: { project: { id: 'p-2' } } },
        user: ADA,
        executionId: 'wf-exec-1'
      }),
      error => error.code === 'STEP_SOURCE_FORBIDDEN'
    );
  });

  it('turns ranked passages into documents, best first, each once', () => {
    assert.deepEqual(
      projectDocumentsOf([
        { docId: 'b', name: 'Lakes.md', text: 'Lakes are still.' },
        { docId: 'a', name: 'Rivers.md', text: 'Rivers flow.' },
        { docId: 'b', name: 'Lakes.md', text: 'Lakes freeze.' },
        { text: 'no document' }
      ]),
      [
        { id: 'b', title: 'Lakes.md', teasers: ['Lakes are still.', 'Lakes freeze.'] },
        { id: 'a', title: 'Rivers.md', teasers: ['Rivers flow.'] }
      ]
    );
  });
});

describe('the text of a project document', () => {
  const opened = { id: 'p-1', items: [{ id: 'long', kind: 'file', status: 'ready' }] };
  const long = `# Rivers\n${'Rivers carry sediment. '.repeat(4000)}`;

  it('reads the whole text of a long document from its start, and says how long it is', async () => {
    const asked = [];
    const read = await projectContent(
      { documentId: 'long', query: '*', opened, user: ADA, chatId: 'wf-1' },
      {
        itemText: async (project, item, ctx) => {
          asked.push({
            project: project.id,
            item: item.id,
            user: ctx.user.id,
            maxLength: ctx.maxLength
          });
          return { text: long };
        },
        provider: async () => assert.fail('no outline read')
      }
    );
    assert.equal(read.text.length, 50000);
    assert.equal(read.length, long.length);
    assert.ok(read.text.startsWith('# Rivers'));
    assert.deepEqual(asked, [{ project: 'p-1', item: 'long', user: ADA.id, maxLength: 50000 }]);
    const more = await projectContent(
      { documentId: 'long', query: '*', opened, user: ADA, maxChars: 60_000 },
      { itemText: async () => ({ text: long }) }
    );
    assert.equal(more.text.length, 60_000);
  });

  it('reads the parts that answer the query of a document a search found', async () => {
    const options = [];
    const read = await projectContent(
      { documentId: 'long', query: 'sediment', opened, user: ADA },
      {
        itemText: async () => assert.fail('a found document is read for its query'),
        provider: async () => ({
          read: async (project, ctx, ref, opts) => {
            options.push({ ref, ...opts });
            return { text: 'Rivers carry sediment.' };
          }
        })
      }
    );
    assert.equal(read.text, 'Rivers carry sediment.');
    assert.deepEqual(options, [{ ref: { itemId: 'long' }, budgetChars: 50000, focus: 'sediment' }]);
    const small = await projectContent(
      { documentId: 'long', query: 'sediment', opened, user: ADA, maxChars: 10 },
      { provider: async () => ({ read: async () => ({ text: 'Rivers carry sediment.' }) }) }
    );
    assert.equal(small.text, 'Rivers car');
  });
});
