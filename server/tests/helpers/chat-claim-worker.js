// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Child process for chatRunClaim.test.js: one worker posting messages to one
 * chat through its own `ChatRunClaims` and `JobStore` over the shared
 * filesystem document store, as a cluster worker would. argv: <baseDir>
 * <sealKeyHex> <workerId>
 *
 * Waits for `{ chatId, runIds }`, posts once per run id, all at once: a post
 * claims the chat, and only the creator of the claim creates the job head.
 * Answers `{ won: [runId, …], busy: count }`.
 */
import { FilesystemDocumentStore } from '../../storage/providers/filesystem/FilesystemDocumentStore.js';
import { ChatRunClaims } from '../../services/chat/chatRunClaim.js';
import { JobStore } from '../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../services/run/jobs/jobSeal.js';

const [baseDir, key, workerId] = process.argv.slice(2);
const documents = new FilesystemDocumentStore({ baseDir });
const jobs = new JobStore({ documents, seal: createJobSeal({ keySource: () => key }) });
const claims = new ChatRunClaims({
  documents,
  workerId,
  readJob: runId => jobs.read(runId),
  // Both workers are alive: neither proves the other ended.
  groundOf: async () => null
});

async function post(chatId, runId) {
  const claimed = await claims.claim({ chatId, runId, ownerId: 'ada' });
  if (!claimed.ok) return false;
  await jobs.create({
    runId,
    kind: 'chat',
    origin: 'person',
    recipe: { source: 'app', appId: 'desk', chatId },
    principal: { id: 'ada', groups: ['users'], authMode: 'local' },
    chatId
  });
  return true;
}

async function postAll({ chatId, runIds }) {
  const outcomes = await Promise.all(runIds.map(runId => post(chatId, runId)));
  const won = runIds.filter((_, index) => outcomes[index]);
  process.send({ won, busy: outcomes.filter(ok => !ok).length }, () => process.exit(0));
}

process.on('message', message => {
  postAll(message).catch(error => {
    console.error(error);
    process.exit(1);
  });
});
process.send({ ready: true });
