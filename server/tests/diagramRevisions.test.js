// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Edit in draw.io: an edited diagram is saved as a new version next to the
 * original (`services/artifacts/diagramRevisions.js`,
 * `POST /api/chats/{chatId}/artifacts/{artifactId}/_revise`), and the helpers
 * client and server share (`shared/diagramFiles.js`).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { ArtifactRepository, artifactOrigin } from '../services/artifacts/ArtifactRepository.js';
import { ChatRepository } from '../services/chat/ChatRepository.js';
import { saveDiagramRevision } from '../services/artifacts/diagramRevisions.js';
import {
  artifactSettings,
  diagramEditorUrl,
  publicDiagramEditor
} from '../services/artifacts/artifactPolicy.js';
import { saveViewFile } from '../services/mcp/mcpAppFiles.js';
import {
  diagramEditorFrameUrl,
  isDiagramFile,
  isDiagramXml,
  nextDiagramVersionName
} from '../../shared/diagramFiles.js';

const ORIGINAL = '<mxfile><diagram name="Page-1"><mxGraphModel/></diagram></mxfile>';
const EDITED =
  '<mxfile><diagram name="Page-1"><mxGraphModel><root/></mxGraphModel></diagram></mxfile>';

function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

const VIEW = { callId: 'call-1', toolId: 'drawio__create_diagram' };
const POLICY = {
  enabled: true,
  maxBytes: 10 * 1024 * 1024,
  diagramEditor: { enabled: true, url: 'https://embed.diagrams.net/' }
};

async function withDiagram(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-diagram-revisions-'));
  const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
  await provider.initialize();
  const artifacts = new ArtifactRepository({
    documents: provider.documents,
    blobs: provider.blobs,
    logger: quietLogger(),
    policy: () => POLICY
  });
  const repository = new ChatRepository({
    documents: provider.documents,
    locks: provider.locks,
    logger: quietLogger(),
    artifacts
  });
  await repository.ensureChat({ chatId: 'chat-1', ownerId: 'alice', appId: 'drawio-diagrams' });
  await repository.appendMessage('chat-1', { role: 'user', content: 'Draw the login flow' });
  await repository.appendMessage('chat-1', {
    role: 'assistant',
    content: 'Here is the login flow.',
    mcpApps: [
      {
        callId: VIEW.callId,
        toolId: VIEW.toolId,
        serverId: 'drawio',
        toolName: 'create_diagram',
        resourceUri: 'ui://drawio/view.html',
        args: {}
      }
    ]
  });
  const saveView = name =>
    saveViewFile({
      repository,
      chatId: 'chat-1',
      view: VIEW,
      tool: { serverId: 'drawio', toolName: 'create_diagram' },
      content: {
        type: 'resource',
        resource: { uri: `file:///${name}`, mimeType: 'application/xml', text: ORIGINAL }
      },
      policy: POLICY
    });
  const original = await saveView('login.drawio');
  const counted = [];
  const revise = (overrides = {}) =>
    saveDiagramRevision({
      repository,
      chatId: 'chat-1',
      artifactId: original.id,
      text: EDITED,
      policy: POLICY,
      count: outcome => counted.push(outcome),
      ...overrides
    });
  const fileNames = async () =>
    (await repository.getMessages('chat-1')).messages[1].artifacts.map(a => a.name);
  try {
    await fn({ repository, artifacts, original, revise, counted, saveView, fileNames });
  } finally {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

describe('saveDiagramRevision', () => {
  it('saves the edit as a new version next to the original, which stays', async () => {
    await withDiagram(async ({ artifacts, original, revise, counted, fileNames }) => {
      const descriptor = await revise();
      assert.equal(descriptor.name, 'login v2.drawio');
      assert.equal(descriptor.kind, 'code');
      assert.equal(descriptor.mimeType, 'application/xml');
      assert.deepEqual(descriptor.origin, { type: 'edited', from: original.id });
      assert.deepEqual(counted, ['accepted']);
      assert.deepEqual(await fileNames(), ['login.drawio', 'login v2.drawio']);

      const scope = { type: 'chat', id: 'chat-1' };
      assert.equal((await artifacts.get(scope, original.id)).data.toString('utf8'), ORIGINAL);
      assert.equal((await artifacts.get(scope, descriptor.id)).data.toString('utf8'), EDITED);
    });
  });

  it('numbers later versions from the first, whichever version was opened', async () => {
    await withDiagram(async ({ original, revise, saveView, fileNames }) => {
      const second = await revise();
      // Another diagram on the same answer, saved after the first edit.
      await saveView('other.drawio');
      const third = await revise({ artifactId: second.id });
      assert.equal(third.name, 'login v3.drawio');
      assert.deepEqual(third.origin, { type: 'edited', from: original.id });
      // The versions stay together, ahead of the other diagram.
      assert.deepEqual(await fileNames(), [
        'login.drawio',
        'login v2.drawio',
        'login v3.drawio',
        'other.drawio'
      ]);
    });
  });

  it('refuses text that is not a draw.io diagram, and stores nothing', async () => {
    await withDiagram(async ({ artifacts, revise, counted }) => {
      await assert.rejects(revise({ text: '<html><script>x</script></html>' }), error => {
        assert.equal(error.code, 'BAD_REQUEST');
        return true;
      });
      await assert.rejects(revise({ text: '   ' }), error => error.code === 'BAD_REQUEST');
      await assert.rejects(
        revise({ policy: { ...POLICY, maxBytes: 10 } }),
        error => error.code === 'PAYLOAD_TOO_LARGE'
      );
      assert.equal((await artifacts.list({ type: 'chat', id: 'chat-1' })).length, 1);
      assert.deepEqual(counted, ['rejected_mime', 'rejected_empty', 'rejected_size']);
    });
  });

  it('refuses a file that is not a diagram, or not on the chat', async () => {
    await withDiagram(async ({ saveView, revise }) => {
      const notes = await saveView('notes.txt');
      await assert.rejects(
        revise({ artifactId: notes.id }),
        error => error.code === 'UNSUPPORTED_MEDIA_TYPE'
      );
      await assert.rejects(
        revise({ artifactId: 'a'.repeat(32) }),
        error => error.code === 'NOT_FOUND'
      );
    });
  });

  it('stores nothing while artifacts or the editor are turned off', async () => {
    await withDiagram(async ({ revise }) => {
      await assert.rejects(
        revise({ policy: { ...POLICY, enabled: false } }),
        error => error.code === 'FORBIDDEN'
      );
      await assert.rejects(
        revise({ policy: { ...POLICY, diagramEditor: { enabled: false } } }),
        error => error.code === 'FORBIDDEN'
      );
    });
  });

  it('gives two saves at once two numbers, never one name twice', async () => {
    await withDiagram(async ({ revise, fileNames }) => {
      const [first, second] = await Promise.all([revise(), revise()]);
      assert.deepEqual([first.name, second.name].sort(), ['login v2.drawio', 'login v3.drawio']);
      assert.deepEqual(await fileNames(), ['login.drawio', 'login v2.drawio', 'login v3.drawio']);
    });
  });

  it('keeps at most the limit of edited files on one answer', async () => {
    await withDiagram(async ({ repository, artifacts, original, revise }) => {
      const second = await revise();
      const refused = await repository.attachEditedArtifact('chat-1', original.id, second, {
        maxPerMessage: 1
      });
      assert.deepEqual(refused, { attached: false, reason: 'limit' });
      assert.equal((await artifacts.list({ type: 'chat', id: 'chat-1' })).length, 2);
    });
  });
});

describe('diagram helpers', () => {
  it('knows a diagram file and diagram text', () => {
    assert.equal(isDiagramFile({ kind: 'code', name: 'a.drawio' }), true);
    assert.equal(isDiagramFile({ kind: 'code', name: 'A.DRAWIO' }), true);
    assert.equal(isDiagramFile({ kind: 'code', name: 'a.xml' }), false);
    assert.equal(isDiagramFile({ kind: 'image', name: 'a.drawio' }), false);
    assert.equal(isDiagramFile({ name: 'a.drawio' }), true);
    assert.equal(isDiagramXml(ORIGINAL), true);
    assert.equal(isDiagramXml('\uFEFF<?xml version="1.0"?>\n<mxGraphModel/>'), true);
    assert.equal(isDiagramXml('<svg/>'), false);
    assert.equal(isDiagramXml('<mxfileX>'), false);
  });

  it('names versions after the first one, skipping names taken', () => {
    assert.equal(nextDiagramVersionName('plan.drawio', ['plan.drawio']), 'plan v2.drawio');
    assert.equal(
      nextDiagramVersionName('plan.drawio', ['plan.drawio', 'plan v2.drawio']),
      'plan v3.drawio'
    );
    assert.equal(
      nextDiagramVersionName('plan.drawio', ['plan.drawio', 'plan v3.drawio']),
      'plan v4.drawio'
    );
  });

  it('opens the editor in embed mode with the JSON protocol', () => {
    const url = new URL(diagramEditorFrameUrl('https://drawio.example.com/', { lang: 'de-DE' }));
    assert.equal(url.origin, 'https://drawio.example.com');
    assert.equal(url.searchParams.get('embed'), '1');
    assert.equal(url.searchParams.get('proto'), 'json');
    assert.equal(url.searchParams.get('noSaveBtn'), '1');
    assert.equal(url.searchParams.get('lang'), 'de');
  });

  it('records where an edited file came from, ids only', () => {
    const from = 'b'.repeat(32);
    assert.deepEqual(artifactOrigin({ type: 'edited', from, name: 'x' }), {
      type: 'edited',
      from
    });
    assert.equal(artifactOrigin({ type: 'edited', from: '../x' }), null);
  });
});

describe('diagram editor setting', () => {
  it('is on with the public editor unless set otherwise', () => {
    assert.deepEqual(artifactSettings({}).diagramEditor, {
      enabled: true,
      url: 'https://embed.diagrams.net/'
    });
    assert.deepEqual(
      artifactSettings({
        artifacts: { diagramEditor: { enabled: true, url: 'https://drawio.example.com/' } }
      }).diagramEditor,
      { enabled: true, url: 'https://drawio.example.com/' }
    );
    assert.equal(
      artifactSettings({ artifacts: { diagramEditor: { enabled: false } } }).diagramEditor.enabled,
      false
    );
  });

  it('is off when the address is not a web address', () => {
    const settings = artifactSettings({
      artifacts: { diagramEditor: { url: 'javascript:alert(1)' } }
    });
    assert.equal(settings.diagramEditor.enabled, false);
    // The public platform config does not carry a refused address.
    const withSecret = artifactSettings({
      artifacts: { diagramEditor: { url: 'https://u:secret@drawio.example.com/' } }
    }).diagramEditor;
    assert.deepEqual(publicDiagramEditor(withSecret), { enabled: false, url: '' });
    assert.deepEqual(publicDiagramEditor(artifactSettings({}).diagramEditor), {
      enabled: true,
      url: 'https://embed.diagrams.net/'
    });
    assert.equal(diagramEditorUrl('ftp://x'), null);
    assert.equal(diagramEditorUrl('https://u:p@drawio.example.com/'), null);
    assert.equal(
      diagramEditorUrl('http://drawio.intern:8080/?x=1#y'),
      'http://drawio.intern:8080/'
    );
  });
});
