// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Child process for jobStore.forked.test.js: one worker claiming jobs through
 * its own `JobStore` over the shared filesystem document store, as a cluster
 * worker would. argv: <baseDir> <sealKeyHex> <workerId>
 *
 * Waits for `{ runIds, repeat }` from the parent, claims every run id
 * `repeat` times (default once), all at once, and answers
 * `{ won: [runId, …], lost: { code: count } }`.
 */
import { FilesystemDocumentStore } from '../../storage/providers/filesystem/FilesystemDocumentStore.js';
import { JobStore } from '../../services/run/jobs/JobStore.js';
import { createJobSeal } from '../../services/run/jobs/jobSeal.js';

const [baseDir, key, workerId] = process.argv.slice(2);
const documents = new FilesystemDocumentStore({ baseDir });
const store = new JobStore({ documents, seal: createJobSeal({ keySource: () => key }) });

async function claimAll({ runIds, repeat = 1 }) {
  const attempts = runIds.flatMap(runId => Array.from({ length: repeat }, () => runId));
  const outcomes = await Promise.all(
    attempts.map(runId => store.claimNext(runId, { reason: 'start', workerId }))
  );
  const won = [];
  const lost = {};
  outcomes.forEach((outcome, index) => {
    if (outcome.ok) won.push(attempts[index]);
    else lost[outcome.code] = (lost[outcome.code] || 0) + 1;
  });
  process.send({ won, lost }, () => process.exit(0));
}

process.on('message', message => {
  claimAll(message).catch(error => {
    console.error(error);
    process.exit(1);
  });
});
process.send({ ready: true });
