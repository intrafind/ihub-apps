// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every place that walks the stored chats asks `isListableChat`
 * (`services/chat/chatKinds.js`), so a sub-agent chat or a temporary chat
 * never shows up in a list, a count or a quota (#3196).
 *
 * The test reads the server's source: a file that names the `chats` namespace
 * and lists, scans or walks documents is a call site. Each one must import
 * the predicate, and the set of call sites is pinned, so a new one fails here
 * until it is checked and added. The behaviour of each is tested in
 * `chat-sub-agent-chats.test.js`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The call sites, relative to `server/`, and what each lists. */
const CALL_SITES = {
  'services/chat/ChatRepository.js': 'the chat list, the project pages, a user deletion',
  'services/chat/chatRetention.js': 'the count rule (maxChatsPerUser) and its eviction',
  'services/chat/chatAdminStats.js': 'the statistics of Admin → Chat History'
};

/**
 * Walks every chat on purpose, also sub-agent and temporary chats: an export for Governance is
 * the record of what people wrote, not a list a person sees (`docs/chat-export.md`).
 */
const EVERY_CHAT = ['services/chatExport/chatSelection.js'];

const SKIPPED_DIRS = new Set(['node_modules', 'tests', 'defaults', 'migrations']);

async function sourceFiles(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name))
        out.push(...(await sourceFiles(path.join(dir, entry.name))));
    } else if (entry.name.endsWith('.js')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

// `(?<![A-Z_])`: the chats namespace, not `PROJECT_CHATS_NAMESPACE` and the like.
const NAMES_CHATS = /(?<![A-Z_])CHATS_NAMESPACE\b|RUNTIME_NAMESPACES\.chats\b/;
const WALKS =
  /\.list\(\s*CHATS_NAMESPACE|\.scan\(\s*CHATS_NAMESPACE|walkDocuments\([^)]*(?<![A-Z_])CHATS_NAMESPACE/;

describe('chat listing call sites', () => {
  it('are exactly the known ones, and each asks isListableChat', async () => {
    const found = [];
    for (const file of await sourceFiles(serverDir)) {
      const source = await fs.readFile(file, 'utf8');
      if (!NAMES_CHATS.test(source) || !WALKS.test(source)) continue;
      found.push(path.relative(serverDir, file).split(path.sep).join('/'));
    }
    assert.deepEqual(found.sort(), [...Object.keys(CALL_SITES), ...EVERY_CHAT].sort());

    for (const file of Object.keys(CALL_SITES)) {
      const source = await fs.readFile(path.join(serverDir, file), 'utf8');
      assert.match(source, /isListableChat/, `${file} (${CALL_SITES[file]}) asks isListableChat`);
    }
  });
});
