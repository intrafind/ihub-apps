#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Checks iHub's OpenSearch notification repository against iFinder's
 * Notification Center: iHub writes into iFinder's indexes, iFinder's own
 * library (from an iFinder checkout, see `ifinder-check/`) reads and marks,
 * and each side must see what the other did.
 *
 *   node scripts/notifications-opensearch/check.mjs [options]
 *
 *   --url <url>          OpenSearch (default $OPENSEARCH_URL or http://localhost:9200)
 *   --ifinder <dir>      build and use iFinder's library from this checkout
 *                        (default ../ifinder next to this repository, if it is there)
 *   --no-ifinder         check the documents only, without iFinder's library
 *   --create-indexes     create iFinder's indexes with a copy of their mapping when
 *                        they are missing (a bare OpenSearch without iFinder)
 *   --keep               leave the test data in place
 *
 * Basic auth: OPENSEARCH_USERNAME, OPENSEARCH_PASSWORD. The script writes only
 * notifications of made-up users (`ihub-check-…`) and removes them again, so
 * it can run against a deployed iFinder's OpenSearch too; it never changes an
 * index's settings or mapping, and creates indexes only with --create-indexes.
 *
 * Exit code 0 when every check passed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const server = path.join(repo, 'server');

const args = process.argv.slice(2);
const option = name => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const flag = name => args.includes(name);

const url = option('--url') || process.env.OPENSEARCH_URL || 'http://localhost:9200';
const siblingIFinder = path.resolve(repo, '../ifinder');
let ifinderDir = option('--ifinder') || (existsSync(siblingIFinder) ? siblingIFinder : null);
if (flag('--no-ifinder')) ifinderDir = null;

/**
 * The absolute path of a tool: `$<NAME>_BIN` if set, else the first match on
 * PATH. Spawning by absolute path keeps a later PATH change from swapping it.
 */
function tool(name) {
  const override = process.env[`${name.toUpperCase()}_BIN`];
  if (override) return override;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, name);
    if (dir && path.isAbsolute(dir) && existsSync(candidate)) return candidate;
  }
  console.error(`${name} is not installed (or set ${name.toUpperCase()}_BIN).`);
  process.exit(2);
}

// The repository reads platform config lazily; give it a scratch storage and
// keep the server quiet.
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const { bootstrapStorage, shutdownStorageBootstrap } = await import(
  path.join(server, 'storage/bootstrap.js')
);
const { NotificationStore, markIdsRead } = await import(
  path.join(server, 'services/notifications/NotificationStore.js')
);
const { buildNotificationFields } = await import(
  path.join(server, 'services/notifications/notify.js')
);
const { createOpenSearchClient } = await import(
  path.join(server, 'services/notifications/repositories/openSearchClient.js')
);
const { OpenSearchNotificationRepository } = await import(
  path.join(server, 'services/notifications/repositories/OpenSearchNotificationRepository.js')
);
const docs = await import(
  path.join(server, 'services/notifications/repositories/ifinderDocuments.js')
);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  (${detail})` : ''}`);
}

const client = createOpenSearchClient({
  url,
  username: process.env.OPENSEARCH_USERNAME,
  password: process.env.OPENSEARCH_PASSWORD,
  // A plain fetch: this script runs without the server's platform config.
  fetch: (target, options) => {
    const { timeout, dependency: _dependency, ...rest } = options;
    return fetch(target, { ...rest, signal: AbortSignal.timeout(timeout || 10_000) });
  }
});

// --- iFinder's library --------------------------------------------------------

let ifinderCli = null;
if (ifinderDir) {
  const project = path.join(here, 'ifinder-check');
  console.log(`Building iFinder's notification library from ${ifinderDir} …`);
  const build = spawnSync(
    tool('mvn'),
    [
      '-q',
      '-B',
      `-Difinder.dir=${ifinderDir}`,
      'package',
      'dependency:build-classpath',
      '-Dmdep.outputFile=target/classpath.txt'
    ],
    {
      cwd: project,
      encoding: 'utf8'
    }
  );
  if (build.status !== 0) {
    console.error(build.stdout, build.stderr);
    console.error(
      "Could not build iFinder's library; run with --no-ifinder to check the documents only."
    );
    process.exit(2);
  }
  const java = tool('java');
  const jar = path.join(project, 'target/ifinder-notifications-check-1.0.0.jar');
  const classpath = `${jar}${path.delimiter}${readFileSync(path.join(project, 'target/classpath.txt'), 'utf8').trim()}`;
  const commit = execFileSync(tool('git'), ['-C', ifinderDir, 'log', '-1', '--format=%h %cs %s'], {
    encoding: 'utf8'
  }).trim();
  console.log(`iFinder: ${commit}`);
  ifinderCli = (...cliArgs) => {
    const out = execFileSync(
      java,
      ['-cp', classpath, 'com.intrafind.notifications.IFinderNotificationsCli', ...cliArgs],
      {
        encoding: 'utf8',
        env: { ...process.env, OPENSEARCH_URL: url },
        stdio: ['ignore', 'pipe', 'ignore']
      }
    );
    return JSON.parse(out.trim().split('\n').pop());
  };
}

// --- Indexes ------------------------------------------------------------------

async function indexExists(name) {
  const { status } = await client.request('HEAD', `/${name}`, { accept: [200, 404] });
  return status === 200;
}

if (ifinderCli) {
  // iFinder creates or migrates its indexes on start; so does its library here.
  check('iFinder creates or migrates its indexes', ifinderCli('ensure').ok === true);
} else if (flag('--create-indexes')) {
  for (const [name, mapping] of [
    [docs.IFINDER_NOTIFICATIONS_INDEX, docs.IFINDER_NOTIFICATIONS_MAPPING],
    [docs.IFINDER_STATES_INDEX, docs.IFINDER_STATES_MAPPING]
  ]) {
    if (!(await indexExists(name))) {
      await client.request('PUT', `/${name}`, {
        body: { settings: { number_of_shards: 1, number_of_replicas: 0 }, mappings: mapping }
      });
    }
  }
}
for (const name of [docs.IFINDER_NOTIFICATIONS_INDEX, docs.IFINDER_STATES_INDEX]) {
  if (!(await indexExists(name))) {
    console.error(`Index ${name} is missing. Start iFinder once, or pass --create-indexes.`);
    process.exit(2);
  }
}
const { body: mappings } = await client.request(
  'GET',
  `/${docs.IFINDER_NOTIFICATIONS_INDEX}/_mapping`
);
const version = mappings?.[docs.IFINDER_NOTIFICATIONS_INDEX]?.mappings?._meta?.data_model_version;
check(
  `Notification index is at the data model version iHub was written for (${docs.IFINDER_NOTIFICATIONS_VERSION})`,
  version === String(docs.IFINDER_NOTIFICATIONS_VERSION),
  `found ${version}`
);

// --- iHub's side ----------------------------------------------------------------

const scratch = mkdtempSync(path.join(os.tmpdir(), 'ihub-notifications-check-'));
const provider = await bootstrapStorage({
  storage: { provider: 'filesystem', filesystem: { baseDir: scratch, flushIntervalMs: 25 } }
});
const local = new NotificationStore({ documents: provider.documents });
let clock = Date.now();
const repository = new OpenSearchNotificationRepository({
  client,
  local,
  maxPerOwner: 3,
  now: () => clock
});

const run = randomUUID().slice(0, 8);
const alice = `ihub-check-${run}-alice`;
const bob = `ihub-check-${run}-bob`;

const fieldsFor = (ownerId, n, extra = {}) =>
  buildNotificationFields({
    ownerId,
    kind: 'run.finished',
    textKey: 'notifications.taskRun.finished',
    params: { taskName: `Weekly report ${n}` },
    fallback: `"Weekly report ${n}" finished`,
    link: `/tasks/t${n}`,
    source: { type: 'task', id: `t${n}` },
    dedupeKey: `run.finished:${run}-${n}`,
    ...extra
  });

try {
  // 1. Publish, dedupe, raw shape.
  const first = await repository.create(fieldsFor(alice, 1));
  check('iHub publishes a notification into index-notifications', first.created);
  const again = await repository.create(fieldsFor(alice, 1));
  check(
    'The same event published twice is stored once',
    again.created === false && again.reason === 'duplicate'
  );
  const id1 = first.record.id;
  const raw = (await repository.getNotification(id1))?.source;
  check(
    'The document has the fields iFinder reads (scope, recipients, activeFrom, title)',
    raw?.scope === 'TARGETED' &&
      raw.recipientUserIds?.length === 1 &&
      raw.recipientUserIds[0] === alice &&
      raw.activeFrom === raw.createdAt &&
      typeof raw.title?.en === 'string' &&
      raw.title.en.length > 0 &&
      raw.type === 'IHUB_RUN_FINISHED' &&
      raw.context === 'ihub:task:t1'
  );

  if (ifinderCli) {
    // 2. iFinder reads what iHub wrote.
    const mine = ifinderCli('list-mine', alice, 'en');
    const item = mine.items?.find(n => n.id === id1);
    check('iFinder lists it for the recipient', Boolean(item));
    check('iFinder counts it unread', mine.unreadCount === 1, `unreadCount ${mine.unreadCount}`);
    check(
      'iFinder shows the English title',
      item?.title === '„Weekly report 1“ is done' || item?.title?.includes('Weekly report 1'),
      item?.title
    );
    const german = ifinderCli('list-mine', alice, 'de');
    check(
      'iFinder shows the German title for a German browser',
      german.items?.find(n => n.id === id1)?.title?.includes('ist fertig'),
      german.items?.find(n => n.id === id1)?.title
    );
    check(
      'iFinder does not list it for anyone else',
      !ifinderCli('list-mine', bob).items?.some(n => n.id === id1)
    );

    // 3. Read in iFinder, seen in iHub.
    const marked = ifinderCli('mark-read', alice, id1);
    check('iFinder marks it read', Boolean(marked.readAt));
    let state = await repository.getState(alice);
    check('iHub sees the read mark iFinder wrote', NotificationStore.isRead(first.record, state));

    // 4. Unread in iHub, seen in iFinder.
    await repository.updateState(alice, s => ({ ...s, read: s.read.filter(id => id !== id1) }));
    check(
      'iHub marks it unread again, and iFinder sees it unread',
      !ifinderCli('list-mine', alice).items?.find(n => n.id === id1)?.readAt
    );

    // 5. Mark all read in iHub.
    clock += 1000;
    const second = await repository.create(fieldsFor(alice, 2));
    clock += 1000;
    await repository.updateState(alice, s => ({
      ...s,
      readUpTo: new Date(clock).toISOString(),
      unread: []
    }));
    const afterAll = ifinderCli('list-mine', alice);
    check(
      '"Mark all as read" in iHub reaches iFinder as one read mark per notification',
      afterAll.unreadCount === 0 &&
        afterAll.items.filter(n => n.id === id1 || n.id === second.record.id).every(n => n.readAt),
      `unreadCount ${afterAll.unreadCount}`
    );

    // 6. iFinder's own notifications stay out of iHub's list, and their marks survive iHub's writes.
    const foreign = ifinderCli('publish', alice, 'A document you follow changed');
    const foreignRead = ifinderCli('mark-read', alice, foreign.id);
    const listed = await repository.listAll(alice);
    check(
      "iHub's list leaves iFinder's own notifications out",
      !listed.some(r => r.id === foreign.id)
    );
    await repository.updateState(alice, s => ({ ...s, mutes: { 'task:t9': 'never' } }));
    state = await repository.getState(alice);
    check('Mutes stay in iHub (iFinder has no field for them)', state.mutes['task:t9'] === 'never');
    const remote = await repository.getRemoteState(alice);
    check(
      "iHub's writes keep iFinder's own read marks",
      remote.states.get(foreign.id)?.readAt === foreignRead.readAt
    );
    check(
      'iFinder still reads the state document after iHub wrote it',
      Array.isArray(ifinderCli('list-mine', alice).items)
    );

    // 7. Dismiss in iHub: the last recipient's dismissal deletes it, as in iFinder.
    await repository.updateState(alice, s => ({ ...s, removed: [...s.removed, id1] }));
    check(
      'Removed in iHub: iFinder no longer lists it',
      !ifinderCli('list-mine', alice).items?.some(n => n.id === id1)
    );
    check(
      'Removed by its only recipient: the notification is deleted, as iFinder does',
      ifinderCli('get', id1).found === false
    );

    // 8. Dismiss in iFinder.
    const id2 = second.record.id;
    ifinderCli('dismiss', alice, id2);
    check(
      'Dismissed in iFinder: iHub no longer lists it',
      !(await repository.listAll(alice)).some(r => r.id === id2)
    );
    check(
      'Dismissed in iFinder: iFinder deleted it',
      (await repository.getNotification(id2)) === null
    );

    // 9. Read by opening the task in iHub.
    const third = await repository.create(fieldsFor(alice, 3));
    const opened = await repository.markSourceRead(alice, { type: 'task', id: 't3' });
    check(
      'Opening the task in iHub marks it read in iFinder',
      opened.length === 1 &&
        Boolean(ifinderCli('list-mine', alice).items.find(n => n.id === third.record.id)?.readAt)
    );

    // 10. Expiry: iFinder's cleanup removes iHub's expired ones too.
    clock = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const old = await repository.create(fieldsFor(bob, 4));
    clock = Date.now();
    check(
      'An expired notification is not listed in iHub',
      !(await repository.listAll(bob)).some(r => r.id === old.record.id)
    );
    check(
      'An expired notification is not listed in iFinder',
      !ifinderCli('list-mine', bob).items.some(n => n.id === old.record.id)
    );
    const cleaned = ifinderCli('delete-expired', '0');
    check(
      "iFinder's cleanup job deletes iHub's expired notifications",
      cleaned.deleted >= 1 && (await repository.getNotification(old.record.id)) === null
    );
  }

  // 11. Cap per person (3 here, 200 in iHub).
  for (let n = 10; n < 15; n += 1) {
    clock += 1000;
    await repository.create(fieldsFor(bob, n));
  }
  const kept = await repository.listAll(bob);
  check(
    'iHub keeps at most its cap of notifications per person, newest first',
    kept.length === 3 && kept[0].params.taskName === 'Weekly report 14',
    `kept ${kept.length}`
  );

  // 12. Pruning of a large state document.
  const stale = new Map();
  for (let n = 0; n < docs.PRUNE_THRESHOLD + 5; n += 1) {
    stale.set(`gone-${n}`, { readAt: new Date().toISOString(), dismissedAt: null });
  }
  const before = await repository.getRemoteState(bob);
  for (const [id, s] of before.states) stale.set(id, s);
  await repository.writeRemoteState(bob, stale, before.version);
  await repository.updateState(bob, s => markIdsRead(s, [kept[0].id]));
  const pruned = await repository.getRemoteState(bob);
  check(
    `A state document over ${docs.PRUNE_THRESHOLD} marks drops those of deleted notifications, as iFinder does`,
    pruned.states.size <= 3 && pruned.states.has(kept[0].id),
    `size ${pruned.states.size}`
  );
  if (ifinderCli) {
    check(
      'iFinder reads the pruned state document',
      ifinderCli('list-mine', bob).items.find(n => n.id === kept[0].id)?.readAt
    );
  }
} catch (error) {
  check('The check ran to the end', false, error.stack || error.message);
} finally {
  if (!flag('--keep')) {
    for (const user of [alice, bob]) await repository.forgetOwner(user).catch(() => {});
    await client
      .request('POST', `/${docs.IFINDER_NOTIFICATIONS_INDEX}/_delete_by_query`, {
        query: { refresh: 'true', conflicts: 'proceed' },
        body: { query: { terms: { recipientUserIds: [alice, bob] } } }
      })
      .catch(() => {});
  }
  await shutdownStorageBootstrap();
  rmSync(scratch, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
process.exit(failed.length ? 1 : 0);
