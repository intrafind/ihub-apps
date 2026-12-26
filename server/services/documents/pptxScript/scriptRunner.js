// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconCommands, iconName } from '../pptx/icons.js';
import { DocumentGenerationError } from '../renderService.js';

/**
 * Run a PptxGenJS script a model wrote and return the presentation it builds.
 *
 * The script runs in a child process of its own (`scriptHost.cjs`), never in
 * the server's process: a fresh Node with the permission model on (read-only
 * access to the host's folder and the server's `node_modules`, no writes, no
 * child processes, no worker threads, no native addons; no network where the
 * Node version covers it, and the host cuts the network modules itself), an
 * empty environment, a memory cap and a time budget after which the process
 * is killed. At most {@link MAX_CONCURRENT} scripts run at once.
 *
 * This is not a sandbox in the sense of a container or a VM: Node's
 * permission model limits what well-behaved code can reach and is no
 * guarantee against code written to break out. That is why the tool is a
 * Preview feature an admin switches on.
 */

const require = createRequire(import.meta.url);
const HOST = fileURLToPath(new URL('./scriptHost.cjs', import.meta.url));

export const SCRIPT_LIMITS = Object.freeze({
  maxScriptChars: 200_000,
  timeoutMs: 60_000,
  memoryMb: 256,
  maxOutputBytes: 40 * 1024 * 1024
});

const MAX_CONCURRENT = 2;
const MAX_QUEUED = 10;

let running = 0;
const queue = [];

function acquire() {
  if (running < MAX_CONCURRENT) {
    running += 1;
    return Promise.resolve();
  }
  if (queue.length >= MAX_QUEUED) {
    return Promise.reject(
      new DocumentGenerationError(
        'Too many slide scripts are running. Try again in a moment.',
        'busy'
      )
    );
  }
  return new Promise(resolve => queue.push(resolve));
}

function release() {
  const next = queue.shift();
  if (next) next();
  else running -= 1;
}

/** The `node_modules` folder pptxgenjs is installed in. */
function modulesDir() {
  const main = require.resolve('pptxgenjs');
  const marker = `${path.sep}node_modules${path.sep}`;
  return main.slice(0, main.lastIndexOf(marker) + marker.length - 1);
}

/** Whether this Node knows the network permission (`--allow-net`, Node 25 and later). */
function hasNetPermission() {
  return Number(process.versions.node.split('.')[0]) >= 25;
}

/**
 * The flags of the child process.
 *
 * @returns {string[]}
 */
export function hostArguments() {
  const flags = [
    '--permission',
    `--allow-fs-read=${path.dirname(HOST)}`,
    `--allow-fs-read=${modulesDir()}`,
    `--max-old-space-size=${SCRIPT_LIMITS.memoryMb}`,
    '--disallow-code-generation-from-strings'
  ];
  // On Node 25+ the permission model denies the network unless `--allow-net` is given; it is not.
  if (!hasNetPermission()) flags.push('--no-experimental-fetch');
  return [...flags, HOST];
}

/**
 * The icons a script may use, by the name it writes: every quoted word of it
 * that is an icon. The child process cannot read the icon set itself.
 *
 * @param {string} script
 * @returns {Object<string, Array>}
 */
export function iconsIn(script) {
  const icons = {};
  for (const [, , word] of script.matchAll(/(['"`])([A-Za-z][\w-]{1,40})\1/g)) {
    const name = iconName(word);
    if (name && !Object.hasOwn(icons, word)) icons[word] = iconCommands(name);
  }
  return icons;
}

/**
 * Run a script.
 *
 * @param {Object} params
 * @param {string} params.script - The body of an async function; `pres` (a
 *   PptxGenJS presentation), `brand` and `kit` (`slideKit.cjs`) are in scope.
 * @param {Object} [params.brand] - Colours, fonts and tones of the template.
 * @param {{ width: number, height: number }} [params.size] - Slide size in inches.
 * @param {boolean} [params.onTemplate] - The slides are moved onto the template afterwards.
 * @param {number} [params.timeoutMs] - Time budget; the default is {@link SCRIPT_LIMITS}.
 * @returns {Promise<{ buffer: Buffer, slides: number, log: string[], warnings: string[] }>}
 * @throws {DocumentGenerationError} `invalid` when the script fails (with its
 *   message and line), `timeout`, `busy` or `failed`.
 */
export async function runSlideScript({
  script,
  brand = {},
  size = null,
  onTemplate = false,
  timeoutMs = SCRIPT_LIMITS.timeoutMs
}) {
  if (typeof script !== 'string' || !script.trim()) {
    throw new DocumentGenerationError(
      '"script" must be the JavaScript that builds the slides.',
      'invalid'
    );
  }
  if (script.length > SCRIPT_LIMITS.maxScriptChars) {
    throw new DocumentGenerationError(
      `The script is longer than ${SCRIPT_LIMITS.maxScriptChars} characters. Split the deck.`,
      'invalid'
    );
  }
  await acquire();
  try {
    return await runChild({ script, brand, size, onTemplate, icons: iconsIn(script) }, timeoutMs);
  } finally {
    release();
  }
}

function runChild(input, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, hostArguments(), {
      cwd: os.tmpdir(),
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    const out = [];
    let outBytes = 0;
    let errText = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        reject,
        new DocumentGenerationError(
          `The script ran longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`,
          'timeout'
        )
      );
    }, timeoutMs);
    child.stdout.on('data', chunk => {
      outBytes += chunk.length;
      if (outBytes > SCRIPT_LIMITS.maxOutputBytes) {
        child.kill('SIGKILL');
        finish(reject, new DocumentGenerationError('The presentation is too large.', 'invalid'));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if (errText.length < 4000) errText += chunk.toString('utf8');
    });
    child.on('error', error =>
      finish(reject, new DocumentGenerationError(error.message, 'failed'))
    );
    child.on('close', code => {
      if (settled) return;
      let result;
      try {
        result = JSON.parse(Buffer.concat(out).toString('utf8'));
      } catch {
        const memory = /heap out of memory|Allocation failed/i.test(errText);
        finish(
          reject,
          new DocumentGenerationError(
            memory
              ? `The script used more than ${SCRIPT_LIMITS.memoryMb} MB of memory and was stopped.`
              : `The script stopped without a result (exit code ${code}).`,
            memory ? 'invalid' : 'failed'
          )
        );
        return;
      }
      if (!result.ok) {
        finish(
          reject,
          new DocumentGenerationError(
            `The script failed${result.line ? ` at line ${result.line}` : ''}: ${String(result.error).slice(0, 500)}`,
            'invalid',
            result.log?.length ? { log: result.log } : undefined
          )
        );
        return;
      }
      finish(resolve, {
        buffer: Buffer.from(result.data, 'base64'),
        slides: result.slides,
        log: result.log || [],
        warnings: result.warnings || []
      });
    });
    child.stdin.on('error', () => {});
    // The host stops a script that hangs in its own code a little earlier, with the line.
    child.stdin.end(JSON.stringify({ ...input, timeoutMs: Math.max(500, timeoutMs - 2000) }));
  });
}
