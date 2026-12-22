// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { parentPort } from 'node:worker_threads';
import { runChain } from './runChain.js';
import { maskMessages } from './pseudonymizer.js';
import { runCustomRegex } from './detectors/customRegex.js';
import { EntityLookup } from './detectors/entities/entityLookup.js';

/**
 * Worker thread entry of the guardrail check thread (`checkPool.js`).
 *
 * `{ id, payload: { guardrails, parts, unattended, exhaustive, secrets } }` →
 * `{ id, ok, result | error }`, where `result` is that of `runChain`. A job
 * with `kind: "mask"` and `messages` masks them instead (`maskMessages`) and
 * returns `{ messages, map, nonText }` with the map as plain data. The
 * thread reads no configuration: the guardrails and this installation's
 * secrets arrive with each job, and nothing is kept after it.
 */
parentPort.on('message', ({ id, payload }) => {
  try {
    const { guardrails, parts, unattended, exhaustive, secrets } = payload;
    // What entity models read before the job (#4434); texts they have not
    // read yet go back as `entityMissing`, and the job comes again.
    const lookup = payload.entities ? EntityLookup.fromJSON(payload.entities) : null;
    const entities = lookup?.find ?? null;
    const missing = () => (lookup?.missing.size ? { entityMissing: lookup.missingList() } : {});
    // Compiled word lists are built per thread; the sent `compiled` map is empty.
    const prepared = guardrails.map(guardrail => ({ ...guardrail, compiled: new Map() }));
    if (payload.kind === 'mask') {
      const toolResultGuardrails = (payload.toolResultGuardrails || []).map(guardrail => ({
        ...guardrail,
        compiled: new Map()
      }));
      const masked = maskMessages(
        payload.messages,
        prepared,
        { secrets: () => secrets, runRegex: runCustomRegex, entities },
        { toolResultGuardrails }
      );
      parentPort.postMessage({
        id,
        ok: true,
        result: {
          messages: masked.messages,
          map: masked.map.toJSON(),
          nonText: masked.nonText,
          nonTextGuardrailIds: masked.nonTextGuardrailIds,
          ...missing()
        }
      });
      return;
    }
    const result = runChain(prepared, parts, {
      unattended,
      exhaustive: exhaustive === true,
      secrets: () => secrets,
      entities
    });
    parentPort.postMessage({ id, ok: true, result: { ...result, ...missing() } });
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: { code: error?.code || error?.name } });
  }
});
