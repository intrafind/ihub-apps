// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Child process for admission.test.js: one worker admitting runs through its
 * own `Admission` over the shared filesystem document store, as a cluster
 * worker would. argv: <baseDir>
 *
 * Waits for `{ op, principalId, runIds, maxQueued, pool, maxConcurrent }`,
 * runs every operation at once, and answers `{ admitted: [runId, …],
 * refused: { code: count } }`. `op` is `reserve` (a submit's first step) or
 * `slot` (a claim taking the last slot of a pool).
 */
import { FilesystemDocumentStore } from '../../storage/providers/filesystem/FilesystemDocumentStore.js';
import { Admission, AdmissionStore } from '../../services/run/jobs/admission.js';

const [baseDir] = process.argv.slice(2);
const documents = new FilesystemDocumentStore({ baseDir });
const admission = new Admission({ store: new AdmissionStore({ documents }) });

async function run({ op, principalId, runIds, maxQueued, pool, maxConcurrent }) {
  const outcomes = await Promise.all(
    runIds.map(runId =>
      op === 'slot'
        ? admission.takeSlot(pool, { runId, epoch: 1, model: 'm' }, { maxConcurrent })
        : admission.reserve(
            principalId,
            { runId, kind: 'scheduled', origin: 'schedule', pool: 'unattended', model: 'm' },
            { maxQueued }
          )
    )
  );
  const admitted = [];
  const refused = {};
  outcomes.forEach((outcome, index) => {
    if (outcome.ok) admitted.push(runIds[index]);
    else refused[outcome.code] = (refused[outcome.code] || 0) + 1;
  });
  process.send({ admitted, refused }, () => process.exit(0));
}

process.on('message', message => {
  run(message).catch(error => {
    console.error(error);
    process.exit(1);
  });
});
process.send({ ready: true });
