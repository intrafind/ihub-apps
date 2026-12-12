// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Regression (was a high defect): a POST through `httpFetch` whose signal fired before the
 * request started throws an uncaught exception.
 *
 * node-fetch 3.3.2 (`node_modules/node-fetch/src/index.js`, `abort`) calls
 * `request.body.destroy(error)` on the request's body stream when the signal
 * is already aborted; no one listens for that stream's `error` event, so it
 * becomes an uncaught exception, and `server.js` exits the worker on one.
 *
 * Slice S1b made this reachable from the old picker routes: the request's
 * signal (`interactiveSignal`: client gone or deadline passed) is handed to
 * `iFinderService.search`, which POSTs a JSON body, after steps that swallow
 * the abort (the profile read in `iFinderScopes.listScopes`), and the
 * throttler can hold a request in its queue until after the signal fired.
 * `s1b-qa-picker-abort-profile-read.test.js` shows the route-level crash.
 *
 * Each case runs in a child process, so the crash is observed without taking
 * the test runner down: the child reports `UNCAUGHT <name>` when an uncaught
 * exception happens, `NO_CRASH` when it does not.
 *
 * How to run: `cd server && node --experimental-vm-modules
 * node_modules/jest/bin/jest.js tests/s1b-qa-aborted-post-crash.test.js`
 */
import { jest } from '@jest/globals';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const HTTP_CONFIG_URL = pathToFileURL(path.join(here, '..', 'utils', 'httpConfig.js')).href;

/**
 * Run one `httpFetch` call in a child process and report what happened.
 *
 * @param {string} options - JS expression for the fetch options; `signal` is in scope.
 * @param {string} prepare - JS statements that create `signal`.
 * @returns {Promise<string>} the child's report lines
 */
function runChild(prepare, options) {
  const script = `
    process.on('uncaughtException', error => {
      console.log('UNCAUGHT ' + error.name);
      process.exit(0);
    });
    const { httpFetch } = await import(${JSON.stringify(HTTP_CONFIG_URL)});
    ${prepare}
    try {
      await httpFetch('http://127.0.0.1:9/never', ${options});
      console.log('RESOLVED');
    } catch (error) {
      console.log('REJECTED ' + error.name);
    }
    await new Promise(resolve => setTimeout(resolve, 200));
    console.log('NO_CRASH');
  `;
  return new Promise(resolve => {
    execFile(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: path.join(here, '..'), timeout: 30000, env: { ...process.env, NODE_ENV: 'test' } },
      (_error, stdout) => resolve(String(stdout))
    );
  });
}

describe('Given a GET whose signal already fired, then it is refused without a crash (control)', () => {
  test('Given an aborted signal, when httpFetch sends a GET, then it rejects with AbortError and the process keeps running', async () => {
    const report = await runChild(
      'const controller = new AbortController(); controller.abort(); const signal = controller.signal;',
      "{ method: 'GET', signal, dependency: 'ifinder' }"
    );
    expect(report).toContain('REJECTED AbortError');
    expect(report).toContain('NO_CRASH');
    expect(report).not.toContain('UNCAUGHT');
  });
});

describe('a POST whose signal already fired is refused without crashing the process', () => {
  test('Given a client that left (aborted signal), when httpFetch sends a POST with a JSON body, then it rejects and the process keeps running', async () => {
    const report = await runChild(
      'const controller = new AbortController(); controller.abort(); const signal = controller.signal;',
      "{ method: 'POST', body: JSON.stringify({ query: { query: 'lease' } }), headers: { 'Content-Type': 'application/json' }, signal, dependency: 'ifinder' }"
    );
    expect(report).not.toContain('UNCAUGHT');
    expect(report).toContain('NO_CRASH');
  });

  test('Given an interactive deadline that ran out (timed-out signal), when httpFetch sends a POST with a JSON body, then it rejects and the process keeps running', async () => {
    const report = await runChild(
      'const signal = AbortSignal.timeout(1); await new Promise(resolve => setTimeout(resolve, 20));',
      "{ method: 'POST', body: '{}', signal, timeout: 30000, dependency: 'ifinder' }"
    );
    expect(report).not.toContain('UNCAUGHT');
    expect(report).toContain('NO_CRASH');
  });
});

jest.setTimeout(60000);
