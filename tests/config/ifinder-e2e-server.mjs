// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Starts the stack of the real-server iFinder browser suite (`webServer.command`
 * of `playwright.ifinder.config.js`) and stays as its helper:
 *
 * 1. a fresh `contents-e2e-ifinder/` seeded like every e2e run (`e2e-contents.mjs`:
 *    raised rate limits, no remote marketplace, the stub models), plus
 *    - the features `projects` and `userProjects`;
 *    - `platform.projects.limits.maxFiles` set to {@link MAX_FILES}, and local
 *      sign-in without a lockout;
 *    - the regular users Ada and Bob (group `users`, which grants iFinder);
 *    - the iFinder installation (`integrations.json`, id `ifinder`), pointing at
 *      the stand-in, with `contracts` as its default profile and the e-mail
 *      address as the token's subject;
 * 2. the iFinder stand-in of the golden tests
 *    (`server/tests/golden/surfaces/ifinderStandIn.js`), on a free loopback port
 *    over real HTTP, answering from the suite's index (`ifinder-e2e-corpus.mjs`).
 *    It checks every token against the public half of a key pair made here,
 *    whose private half the iHub server signs with (`IFINDER_PRIVATE_KEY`), and
 *    answers each caller by the token's `sub`: different users see different
 *    documents;
 * 3. the iHub server in production mode, serving the production build of the
 *    client (`client/dist`, build it first: `cd client && npm run build`), on
 *    {@link SERVER_PORT};
 * 4. two proxies, one port per deployment of the same server: the root on
 *    {@link PUBLIC_PORT} (`/…` passed on as it is), and the one under
 *    {@link SUBPATH} on {@link SUBPATH_PORT} (`/ihub/…`: the prefix stripped
 *    and `X-Forwarded-Prefix` set, as docs/production-reverse-proxy-guide.md
 *    describes; every other path 404s, as `subpath-server.mjs` does, so a
 *    request that drops the prefix fails);
 * 5. a control endpoint on {@link CONTROL_PORT}, for the specs:
 *    - `GET /__ifinder/requests` answers the requests the stand-in got since the
 *      last reset: `[{ method, path, query, body, bearer, answered }]`, `bearer`
 *      being `{ claims, expires, signedWithInstallationKey }`;
 *    - `POST /__ifinder/documents` with `{ documentId, title?, readers? }` changes
 *      one document of the index, as an iFinder user renaming it or an
 *      administrator changing its rights would (`readers: null` makes it
 *      readable by everyone);
 *    - `POST /__ifinder/reset` puts the index back as seeded and forgets the
 *      recorded requests.
 *
 * Nothing in the browser and nothing in the iHub server is replaced: the server
 * builds its requests, signs its tokens and sends them through `httpFetch`
 * exactly as it does to a real iFinder.
 *
 * Environment: see `ifinder-e2e-scenario.mjs` (`E2E_IFINDER_*_PORT`).
 */

import './demo-credentials.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareE2eContents } from './e2e-contents.mjs';
import { e2eContentsDir, removeDisposableContents } from './e2e-fresh-contents.mjs';
import { startIFinderStandIn } from '../../server/tests/golden/surfaces/ifinderStandIn.js';
import { suiteCorpus } from './ifinder-e2e-corpus.mjs';
import {
  ADA,
  BOB,
  CONTENTS_DIR,
  CONTROL_PORT,
  LLM_PORT,
  MAX_FILES,
  PROFILE,
  PUBLIC_PORT,
  SERVER_PORT,
  SUBPATH,
  SUBPATH_PORT
} from './ifinder-e2e-scenario.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Refuses anything but a `contents-e2e*` directory inside the repository.
const contentsDir = e2eContentsDir(root, { E2E_CONTENTS_DIR: CONTENTS_DIR });
const contents = (...parts) => path.resolve(root, contentsDir, ...parts);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

const built = path.join(root, 'client', 'dist');
if (!fs.existsSync(path.join(built, 'index.html'))) {
  console.error(
    'client/dist is missing: run `cd client && NODE_ENV=production npm run build` first.'
  );
  process.exit(1);
}

process.chdir(root);
// Before any server module is imported: they read it once.
process.env.CONTENTS_DIR = contentsDir;
removeDisposableContents(root, contentsDir);
await prepareE2eContents({ root, contentsDir, llmPort: LLM_PORT });

// --- The key pair of the installation: iHub signs with the private half, the
// stand-in checks with the public half.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

// --- The iFinder stand-in, over real HTTP on a free loopback port.
/** The index the stand-in answers from now; the control endpoint changes it. */
let corpus = suiteCorpus();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(publicKey)
});

// --- Features: projects, admin and user.
const featuresPath = contents('config', 'features.json');
writeJson(featuresPath, {
  ...(fs.existsSync(featuresPath) ? readJson(featuresPath) : {}),
  projects: true,
  userProjects: true
});

// --- Platform: a low item quota, local sign-in without a lockout (many sign-ins
// of one user from 127.0.0.1).
const platformPath = contents('config', 'platform.json');
const platform = readJson(platformPath);
platform.localAuth = {
  ...platform.localAuth,
  enabled: true,
  lockout: { ...platform.localAuth?.lockout, enabled: false }
};
platform.projects = {
  ...platform.projects,
  limits: { ...platform.projects?.limits, maxFiles: MAX_FILES }
};
writeJson(platformPath, platform);

// --- Users, hashed the way localAuth.js does (`<userId>:<password>`).
const bcrypt = createRequire(path.join(root, 'server', 'package.json'))('bcryptjs');
const usersPath = contents('config', 'users.json');
const users = readJson(usersPath);
for (const user of [ADA, BOB]) {
  users.users[user.id] = {
    id: user.id,
    username: user.username,
    email: user.email,
    name: user.name,
    active: true,
    passwordHash: bcrypt.hashSync(`${user.id}:${user.password}`, 4),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    internalGroups: ['users']
  };
}
writeJson(usersPath, users);

// --- The iFinder installation, as Admin > Integrations saves it.
const integrationsPath = contents('config', 'integrations.json');
const integrations = readJson(integrationsPath);
const now = new Date().toISOString();
integrations.installed = [
  ...(integrations.installed || []).filter(instance => instance.id !== 'ifinder'),
  {
    id: 'ifinder',
    definition: 'com.intrafind/ifinder',
    definitionVersion: '1.0.0',
    enabled: true,
    values: {
      baseUrl: standIn.baseUrl,
      defaultSearchProfile: PROFILE,
      jwtSubjectField: 'email',
      timeout: 5000
    },
    auth: { mode: 'none' },
    actions: { enabled: ['*'], disabled: [], overrides: {} },
    allowedGroups: [],
    installedAt: now,
    updatedAt: now
  }
];
writeJson(integrationsPath, integrations);

// --- The production server serves `<root>/public`; with APP_ROOT_DIR it takes
// another root, so the repository gets no extra directory (the rest of it is
// linked in), as subpath-server.mjs does.
const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-ifinder-e2e-'));
fs.cpSync(built, path.join(appRoot, 'public'), { recursive: true });
for (const entry of fs.readdirSync(root)) {
  if (entry.startsWith('.') || entry === 'public' || entry.startsWith('contents')) continue;
  fs.symlinkSync(path.join(root, entry), path.join(appRoot, entry));
}
process.on('exit', () => fs.rmSync(appRoot, { recursive: true, force: true }));

/**
 * The server's environment: the helper's, without any iFinder setting a
 * developer's shell or `.env` may carry, and with the installation's key and
 * the stand-in's address (the environment wins over a `.env` file and over the
 * installation, `ifinderConfig.js`).
 */
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith('IFINDER_') && !key.startsWith('IHUB_TEST_KILLPOINT')
  )
);
const server = spawn(process.execPath, ['server/server.js'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...inherited,
    NODE_ENV: 'production',
    WORKERS: '1',
    HOST: '127.0.0.1',
    PORT: String(SERVER_PORT),
    // Absolute: a relative one would be read against APP_ROOT_DIR, which has no contents.
    CONTENTS_DIR: contents(),
    APP_ROOT_DIR: appRoot,
    TELEMETRY_ENABLED: 'false',
    IFINDER_API_URL: standIn.baseUrl,
    IFINDER_PRIVATE_KEY: privateKey
  }
});

// --- The public proxies, one port per deployment of the same server: the root
// on PUBLIC_PORT (every path passed on as it is), and the one under SUBPATH on
// SUBPATH_PORT. That one answers only under the prefix (stripped, with
// `X-Forwarded-Prefix` set) and 404s everything else, as subpath-server.mjs
// does: the session cookie has path `/`, so on a shared port a request that
// drops the prefix would reach the root deployment and still succeed.

/**
 * Pass a request on to the iHub server.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {{path: string, prefix: string|null}} target - The path upstream, and
 *   the `X-Forwarded-Prefix` to set (`null`: none).
 */
function forward(req, res, target) {
  const headers = { ...req.headers };
  if (target.prefix) headers['x-forwarded-prefix'] = target.prefix;
  else delete headers['x-forwarded-prefix'];
  const upstream = http.request(
    {
      host: '127.0.0.1',
      port: SERVER_PORT,
      method: req.method,
      path: target.path,
      headers
    },
    upstreamRes => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    }
  );
  upstream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'content-type': 'text/plain' });
    return res.end('upstream not ready');
  });
  req.pipe(upstream);
}

const rootProxy = http.createServer((req, res) =>
  forward(req, res, { path: req.url || '/', prefix: null })
);
const subpathProxy = http.createServer((req, res) => {
  const url = req.url || '/';
  const underPrefix =
    url === SUBPATH || url.startsWith(`${SUBPATH}/`) || url.startsWith(`${SUBPATH}?`);
  if (!underPrefix) {
    // Drain the body first, so the client reads the 404 rather than a reset.
    req.resume();
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end(`Not found: only ${SUBPATH}/ is served on this port`);
    return;
  }
  forward(req, res, { path: url.slice(SUBPATH.length) || '/', prefix: SUBPATH });
});
const proxies = [rootProxy, subpathProxy];
rootProxy.listen(PUBLIC_PORT, '127.0.0.1');
subpathProxy.listen(SUBPATH_PORT, '127.0.0.1', () => {
  console.log(
    `[ifinder-e2e] http://127.0.0.1:${PUBLIC_PORT}/ and http://127.0.0.1:${SUBPATH_PORT}${SUBPATH}/ -> :${SERVER_PORT}; iFinder stand-in ${standIn.baseUrl}`
  );
});

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

// --- The control endpoint of the specs.
const control = http.createServer(async (req, res) => {
  const answer = (status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  try {
    if (req.method === 'GET' && req.url === '/__ifinder/requests') {
      return answer(200, standIn.requests);
    }
    if (req.method === 'POST' && req.url === '/__ifinder/reset') {
      corpus = suiteCorpus();
      standIn.useResultSet(corpus);
      standIn.reset();
      return answer(200, { reset: true });
    }
    if (req.method === 'POST' && req.url === '/__ifinder/documents') {
      const { documentId, title, readers } = await readJsonBody(req);
      const document = corpus.documents.find(entry => entry.id === documentId);
      if (!document) return answer(404, { error: 'no such document' });
      if (typeof title === 'string') document.title = title;
      if (readers === null) delete document.readers;
      else if (Array.isArray(readers)) document.readers = readers;
      return answer(200, { documentId, title: document.title, readers: document.readers ?? null });
    }
    return answer(404, { error: 'not found' });
  } catch (error) {
    return answer(500, { error: error.message });
  }
});
control.listen(CONTROL_PORT, '127.0.0.1');

/** How long the server may take to stop before the helper exits anyway (Playwright waits 10 s). */
const STOP_TIMEOUT_MS = 8_000;

let shuttingDown = false;
let serverRunning = true;
/**
 * Stop everything this helper started and exit once the server is gone (the
 * `exit` handler then removes the temporary app root). The model stub and
 * keep-alive sockets would hold the process, so it exits without waiting for them.
 */
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = code;
  for (const proxy of proxies) proxy.close();
  control.close();
  void standIn.close();
  if (!serverRunning) process.exit(code);
  server.once('exit', () => process.exit(code));
  server.kill('SIGTERM');
  setTimeout(() => process.exit(code), STOP_TIMEOUT_MS).unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(0));
server.on('exit', code => {
  serverRunning = false;
  if (!shuttingDown) {
    console.error(`[ifinder-e2e] the iHub server exited with code ${code}`);
    shutdown(code || 1);
  }
});
