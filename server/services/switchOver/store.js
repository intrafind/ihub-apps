// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where switch-overs are kept: one document each (names, counts and what was
 * imported), and its blobs, encrypted with one data key of the switch-over
 * that the key provider of project texts wraps: `<id>__content` (the converted
 * assistants and the report), `<id>__file-<n>` (the files) and
 * `<id>__comparison-<jobId>` (the questions and answers of a comparison). The
 * upload itself is not kept. Imports and comparisons are documents of their own,
 * `<switchOverId>__<jobId>`.
 *
 * No name and no ID of a person is stored: who uploaded, imported or compared is in the audit
 * log. A switch-over only keeps a mark ({@link creatorMark}) to recognise who uploaded it.
 *
 * @module services/switchOver/store
 */
import { createHash, randomBytes } from 'node:crypto';
import configCache from '../../configCache.js';
import { getKeyProvider } from '../../crypto/KeyProvider.js';
import { decrypt, encrypt, newDataKey } from '../../crypto/streamingAead.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { projectSettings } from '../projects/projectSettings.js';

const RUNS = RUNTIME_NAMESPACES.switchOvers;
const JOBS = RUNTIME_NAMESPACES.switchOverJobs;
const CONTENT = 'content';

const documents = () => readFacet(getStorage(), 'documents');
const blobs = () => readFacet(getStorage(), 'blobs');

/** An ID that sorts by creation time. */
function newId(prefix) {
  return `${prefix}_${Date.now().toString(36).padStart(9, '0')}${randomBytes(4).toString('hex')}`;
}
const isId = (prefix, value) =>
  typeof value === 'string' && new RegExp(`^${prefix}_[0-9a-z]{9}[0-9a-f]{8}$`).test(value);

export const newSwitchOverId = () => newId('swo');
export const newJobId = () => newId('job');

/** Recognises who uploaded a switch-over without naming them: it says nothing on its own. */
export const creatorMark = (switchOverId, userId) =>
  createHash('sha256').update(`${switchOverId}\n${userId}`).digest('hex');

export const isCreator = (run, user) =>
  Boolean(user?.id) && run.creator === creatorMark(run.id, user.id);

export const runNotFound = id =>
  new ServiceError('SWITCH_OVER_NOT_FOUND', 'No switch-over with this id', {
    details: { switchOverId: String(id).slice(0, 64) }
  });

async function listAll(namespace, options = {}) {
  const found = [];
  let cursor = null;
  do {
    const page = await documents().list(namespace, {
      includeData: true,
      limit: 200,
      ...options,
      ...(cursor ? { cursor } : {})
    });
    for (const doc of page.items || []) if (doc.data) found.push(doc.data);
    cursor = page.nextCursor;
  } while (cursor);
  return found.sort((a, b) => (a.id < b.id ? 1 : -1));
}

/** Change a document under a compare-and-set; `mutate` returns `null` to leave it as it is. */
async function update(namespace, key, mutate) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const current = await documents().get(namespace, key);
    if (!current?.data) return null;
    const next = mutate(current.data);
    if (!next) return current.data;
    try {
      await documents().put(namespace, key, next, { etag: current.etag });
      return next;
    } catch (error) {
      if (error?.name !== 'EtagMismatchError') throw error;
    }
  }
  throw new Error('The switch-over changed too often to update it');
}

/** The key of a switch-over: its bytes, and how the document keeps it. */
export async function newContentKey(id) {
  const provider = getKeyProvider(
    projectSettings(configCache.getPlatform?.() || {}).encryption.keyProvider
  );
  const dataKey = newDataKey();
  const { keyId, wrapped } = await provider.wrap(dataKey, `ihub/switch-overs/${id}`);
  return {
    dataKey,
    stored: { provider: provider.id, keyId, wrapped: wrapped.toString('base64') }
  };
}

function openKey(run) {
  return getKeyProvider(run.key.provider).unwrap(
    Buffer.from(run.key.wrapped, 'base64'),
    run.key.keyId,
    `ihub/switch-overs/${run.id}`
  );
}

function sealBlob(id, name, bytes, dataKey) {
  const sealed = encrypt(bytes, dataKey, `ihub/switch-overs/${id}/${name}`);
  return blobs().put(RUNS, `${id}__${name}`, sealed, { contentType: 'application/octet-stream' });
}

async function openBlob(run, name) {
  const blob = await blobs().get(RUNS, `${run.id}__${name}`);
  if (!blob) throw new Error(`The ${name} of a switch-over is missing`);
  return decrypt(blob.data, await openKey(run), `ihub/switch-overs/${run.id}/${name}`);
}

const toBytes = content =>
  Buffer.from(content instanceof Uint8Array ? content : JSON.stringify(content));

export const switchOverStore = {
  list: () => listAll(RUNS),

  async get(id) {
    const doc = isId('swo', id) ? await documents().get(RUNS, id) : null;
    if (!doc?.data) throw runNotFound(id);
    return doc.data;
  },

  /**
   * @param {object} run - The document
   * @param {{content: object|Uint8Array, files: Map<string, Uint8Array>}} data
   */
  async create(run, { content, files }) {
    const { dataKey, stored } = await newContentKey(run.id);
    try {
      for (const [name, bytes] of files) await sealBlob(run.id, name, Buffer.from(bytes), dataKey);
      await sealBlob(run.id, CONTENT, toBytes(content), dataKey);
      const doc = { ...run, key: stored, blobs: [CONTENT, ...files.keys()] };
      await documents().put(RUNS, run.id, doc, { etag: null });
      return doc;
    } catch (error) {
      await this.removeBlobs(run.id, [CONTENT, ...files.keys()]);
      throw error;
    }
  },

  update: (id, mutate) => update(RUNS, id, mutate),

  /** The converted assistants and the report: `{ assistants, report }`. */
  content: async run => JSON.parse((await openBlob(run, CONTENT)).toString('utf8')),

  async putContent(run, content) {
    await sealBlob(run.id, CONTENT, toBytes(content), await openKey(run));
  },

  file: (run, name) => openBlob(run, name),

  comparisonTexts: async (run, jobId) =>
    JSON.parse((await openBlob(run, `comparison-${jobId}`)).toString('utf8')),

  async putComparisonTexts(run, jobId, texts) {
    await sealBlob(run.id, `comparison-${jobId}`, toBytes(texts), await openKey(run));
  },

  removeComparisonTexts(run, jobId) {
    return this.removeBlobs(run.id, [`comparison-${jobId}`]);
  },

  async removeBlobs(id, names) {
    // A blob left behind cannot be read without the key of the document.
    for (const name of names) {
      await blobs()
        .delete(RUNS, `${id}__${name}`)
        .catch(() => {});
    }
  },

  async remove(run) {
    // The document first: one whose content is gone is never listed.
    await documents().delete(RUNS, run.id);
    const jobs = await jobStore.list(run.id);
    for (const job of jobs) await jobStore.remove(job);
    await this.removeBlobs(run.id, [
      ...run.blobs,
      ...jobs.filter(job => job.kind === 'comparison').map(job => `comparison-${job.id}`)
    ]);
  }
};

const jobKey = job => `${job.switchOverId}__${job.id}`;

export const jobStore = {
  /** Newest first; of every switch-over without an ID. */
  list: switchOverId => listAll(JOBS, switchOverId ? { prefix: `${switchOverId}__` } : undefined),

  async get(switchOverId, kind, id) {
    const doc =
      isId('swo', switchOverId) && isId('job', id)
        ? await documents().get(JOBS, `${switchOverId}__${id}`)
        : null;
    if (!doc?.data || doc.data.kind !== kind) {
      throw new ServiceError('SWITCH_OVER_JOB_NOT_FOUND', `No ${kind} with this id`, {
        details: { jobId: String(id).slice(0, 64) }
      });
    }
    return doc.data;
  },

  create: job => documents().put(JOBS, jobKey(job), job, { etag: null }),
  update: (job, mutate) => update(JOBS, jobKey(job), mutate),
  remove: job => documents().delete(JOBS, jobKey(job))
};
