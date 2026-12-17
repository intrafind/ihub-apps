// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Files an MCP App view saves (`ui/download-file`): what a file is stored as,
 * and that it lands on the answer that rendered the view, as that answer's
 * artifact (`services/mcp/mcpAppFiles.js`, `POST /api/chats/{chatId}/artifacts`).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FilesystemStorageProvider } from '../../storage/providers/filesystem/index.js';
import { ArtifactRepository } from '../../services/artifacts/ArtifactRepository.js';
import { ChatRepository } from '../../services/chat/ChatRepository.js';
import {
  DOWNLOAD_REFUSALS,
  downloadFileName,
  fileOfDownloadItem,
  saveViewFile
} from '../../services/mcp/mcpAppFiles.js';

const DRAWIO_XML = '<mxfile><diagram name="Page-1"><mxGraphModel/></diagram></mxfile>';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const drawioItem = (name = 'diagram') => ({
  type: 'resource',
  resource: {
    uri: `file:///${name}.drawio`,
    mimeType: 'application/vnd.jgraph.mxfile',
    text: DRAWIO_XML
  }
});

describe('downloadFileName', () => {
  it('takes the last segment of the URI', () => {
    assert.equal(downloadFileName('file:///diagram.drawio'), 'diagram.drawio');
    assert.equal(downloadFileName('file:///exports/q4%20report.pdf'), 'q4 report.pdf');
  });

  it('never keeps a path, a hidden-file dot or a control character', () => {
    assert.equal(downloadFileName('file:///../../etc/passwd'), 'passwd');
    assert.equal(downloadFileName('file:///..%2F..%2Fx.svg'), 'x.svg');
    assert.equal(downloadFileName('file:///.env'), 'env');
    assert.equal(downloadFileName('file:///a%0Ab.txt'), 'ab.txt');
    assert.equal(downloadFileName(''), 'file');
    assert.equal(downloadFileName('file:///'), 'file');
  });
});

describe('fileOfDownloadItem', () => {
  it('keeps a draw.io file as XML text', () => {
    const { file } = fileOfDownloadItem(drawioItem());
    assert.equal(file.name, 'diagram.drawio');
    assert.equal(file.kind, 'code');
    assert.equal(file.mimeType, 'application/xml');
    assert.equal(file.data.toString('utf8'), DRAWIO_XML);
  });

  it('keeps an Excalidraw file as JSON', () => {
    const { file } = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///sketch.excalidraw', mimeType: 'application/json', text: '{}' }
    });
    assert.equal(file.mimeType, 'application/json');
    assert.equal(file.kind, 'code');
  });

  it('keeps an SVG as plain text, never as something a browser runs', () => {
    const { file } = fileOfDownloadItem({
      type: 'resource',
      resource: {
        uri: 'file:///diagram.drawio.svg',
        mimeType: 'image/svg+xml',
        text: '<svg/>'
      }
    });
    assert.equal(file.kind, 'code');
    assert.equal(file.mimeType, 'text/plain');
  });

  it('keeps a PNG as a picture', () => {
    const { file } = fileOfDownloadItem({
      type: 'resource',
      resource: {
        uri: 'file:///diagram.drawio.png',
        mimeType: 'image/png',
        blob: PNG_BYTES.toString('base64')
      }
    });
    assert.equal(file.kind, 'image');
    assert.equal(file.mimeType, 'image/png');
    assert.deepEqual(file.data, PNG_BYTES);
  });

  it('keeps an SVG sent as binary as plain text', () => {
    const { file } = fileOfDownloadItem({
      type: 'resource',
      resource: {
        uri: 'file:///diagram.svg',
        mimeType: 'image/svg+xml',
        blob: Buffer.from('<svg/>').toString('base64')
      }
    });
    assert.equal(file.kind, 'code');
    assert.equal(file.mimeType, 'text/plain');
  });

  it('types a picture sent without a type by its name', () => {
    const { file } = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///diagram.png', blob: PNG_BYTES.toString('base64') }
    });
    assert.equal(file.kind, 'image');
    assert.equal(file.mimeType, 'image/png');
  });

  it('keeps a PDF as a document', () => {
    const { file } = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///r.pdf', mimeType: 'application/pdf', blob: 'JVBERi0=' }
    });
    assert.equal(file.kind, 'document');
  });

  it('refuses a link the host would have to fetch', () => {
    assert.deepEqual(
      fileOfDownloadItem({ type: 'resource_link', uri: 'https://example.com/x.pdf', name: 'x' }),
      { refused: DOWNLOAD_REFUSALS.LINK }
    );
  });

  it('refuses binary types the store has no place for', () => {
    const outcome = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///run.exe', mimeType: 'application/x-msdownload', blob: 'TVo=' }
    });
    assert.deepEqual(outcome, { refused: DOWNLOAD_REFUSALS.TYPE });
  });

  it('refuses HTML sent as binary under its own type', () => {
    const outcome = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///page', mimeType: 'text/html', blob: 'PGgxPg==' }
    });
    assert.deepEqual(outcome, { refused: DOWNLOAD_REFUSALS.TYPE });
  });

  it('checks base64 in linear time, line breaks allowed', () => {
    const wrapped = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///a.png', mimeType: 'image/png', blob: 'iVBO\r\nRw==\n' }
    });
    assert.equal(wrapped.file.kind, 'image');
    const started = performance.now();
    const outcome = fileOfDownloadItem({
      type: 'resource',
      resource: { uri: 'file:///a.png', mimeType: 'image/png', blob: '\n'.repeat(200_000) + '!' }
    });
    assert.deepEqual(outcome, { refused: DOWNLOAD_REFUSALS.INVALID });
    assert.ok(performance.now() - started < 200, 'no quadratic backtracking');
  });

  it('refuses an empty, a malformed and a too large file', () => {
    assert.deepEqual(
      fileOfDownloadItem({ type: 'resource', resource: { uri: 'file:///a.txt', text: '' } }),
      { refused: DOWNLOAD_REFUSALS.EMPTY }
    );
    assert.deepEqual(
      fileOfDownloadItem({
        type: 'resource',
        resource: { uri: 'file:///a.png', mimeType: 'image/png', blob: 'not base64!' }
      }),
      { refused: DOWNLOAD_REFUSALS.INVALID }
    );
    assert.deepEqual(fileOfDownloadItem({ type: 'resource', resource: { uri: 'file:///a' } }), {
      refused: DOWNLOAD_REFUSALS.INVALID
    });
    assert.deepEqual(fileOfDownloadItem(drawioItem(), { maxBytes: 10 }), {
      refused: DOWNLOAD_REFUSALS.SIZE
    });
  });
});

function quietLogger() {
  const noop = () => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

const VIEW = { callId: 'call-1', toolId: 'drawio__create_diagram' };
const TOOL = { serverId: 'drawio', toolName: 'create_diagram' };
const POLICY = { enabled: true, maxBytes: 10 * 1024 * 1024 };

async function withChat(fn) {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-mcp-app-files-'));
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
  const counted = [];
  const save = (overrides = {}) =>
    saveViewFile({
      repository,
      chatId: 'chat-1',
      view: VIEW,
      tool: TOOL,
      content: drawioItem(),
      policy: POLICY,
      count: outcome => counted.push(outcome),
      ...overrides
    });
  try {
    await fn({ repository, artifacts, save, counted });
  } finally {
    await provider.shutdown();
    await fs.rm(baseDir, { recursive: true, force: true });
  }
}

describe('saveViewFile', () => {
  it('stores the file on the answer that rendered the view, with where it came from', async () => {
    await withChat(async ({ repository, artifacts, save, counted }) => {
      const descriptor = await save();
      assert.equal(descriptor.name, 'diagram.drawio');
      assert.equal(descriptor.mimeType, 'application/xml');
      assert.deepEqual(descriptor.origin, {
        type: 'mcp-app',
        integration: 'drawio',
        tool: 'create_diagram'
      });
      assert.deepEqual(counted, ['accepted']);

      const { messages } = await repository.getMessages('chat-1');
      assert.deepEqual(
        messages[1].artifacts.map(a => a.id),
        [descriptor.id]
      );
      assert.equal(messages[0].artifacts, undefined);

      const stored = await artifacts.get({ type: 'chat', id: 'chat-1' }, descriptor.id);
      assert.equal(stored.data.toString('utf8'), DRAWIO_XML);
      const listed = await artifacts.list({ type: 'chat', id: 'chat-1' });
      assert.equal(listed[0].origin.integration, 'drawio');
    });
  });

  it('refuses a view no stored answer rendered, and stores nothing', async () => {
    await withChat(async ({ artifacts, save, counted }) => {
      await assert.rejects(
        save({ view: { callId: 'call-unknown', toolId: VIEW.toolId } }),
        error => error.code === 'CONFLICT'
      );
      // The same call id under another tool is not that view either.
      await assert.rejects(
        save({ view: { callId: VIEW.callId, toolId: 'excalidraw__create_view' } }),
        error => error.code === 'CONFLICT'
      );
      assert.deepEqual(await artifacts.list({ type: 'chat', id: 'chat-1' }), []);
      assert.deepEqual(counted, ['rejected_other', 'rejected_other']);
    });
  });

  it('answers a refused file with its reason and stores nothing', async () => {
    await withChat(async ({ artifacts, save }) => {
      await assert.rejects(
        save({ content: { type: 'resource_link', uri: 'https://example.com/a.pdf' } }),
        error => error.code === 'BAD_REQUEST'
      );
      await assert.rejects(
        save({ policy: { ...POLICY, maxBytes: 5 } }),
        error => error.code === 'PAYLOAD_TOO_LARGE'
      );
      assert.deepEqual(await artifacts.list({ type: 'chat', id: 'chat-1' }), []);
    });
  });

  it('stores nothing while artifacts are turned off', async () => {
    await withChat(async ({ save }) => {
      await assert.rejects(
        save({ policy: { ...POLICY, enabled: false } }),
        error => error.code === 'FORBIDDEN'
      );
    });
  });

  it('keeps at most the limit of view files on one answer', async () => {
    await withChat(async ({ repository, artifacts, save }) => {
      await save();
      const attached = await repository.attachViewArtifacts('chat-1', VIEW, [], {
        maxPerMessage: 1
      });
      assert.equal(attached.attached, true);
      const refused = await repository.attachViewArtifacts(
        'chat-1',
        VIEW,
        [{ id: 'x', origin: { type: 'mcp-app' } }],
        { maxPerMessage: 1 }
      );
      assert.deepEqual(refused, { attached: false, reason: 'limit' });
      assert.equal((await artifacts.list({ type: 'chat', id: 'chat-1' })).length, 1);
    });
  });

  it('deletes the file with the answer', async () => {
    await withChat(async ({ repository, artifacts, save }) => {
      await save();
      const { messages } = await repository.getMessages('chat-1');
      await repository.deleteMessage('chat-1', messages[1].id);
      assert.deepEqual(await artifacts.list({ type: 'chat', id: 'chat-1' }), []);
    });
  });
});
