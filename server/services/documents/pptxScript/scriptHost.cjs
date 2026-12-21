// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
'use strict';

/**
 * The child process that runs a PptxGenJS script a model wrote
 * (`create_pptx_script`). Started by `scriptRunner.js` under Node's permission
 * model: it may read only its own folder and the server's `node_modules`, and
 * may not write files, start processes or threads, or load native addons
 * (on Node 26 and later also no network access). It gets no environment.
 *
 * Network access is cut here as well, before anything else runs, for Node
 * versions whose permission model does not cover it: the HTTP, TLS, socket
 * and fetch entry points throw.
 *
 * Input (stdin, JSON): `{ script, brand, size, timeoutMs }` (`size` in inches).
 * Output (stdout, JSON): `{ ok: true, data: <base64>, slides, log }` or
 * `{ ok: false, error, line?, log }`.
 */

const blocked = () => {
  throw new Error('Network access is not available to slide scripts.');
};
for (const name of ['http', 'https', 'http2', 'net', 'tls', 'dgram']) {
  const mod = require(`node:${name}`);
  for (const key of ['request', 'get', 'connect', 'createConnection', 'createSocket']) {
    if (typeof mod[key] === 'function') mod[key] = blocked;
  }
}
globalThis.fetch = blocked;
globalThis.WebSocket = undefined;

const vm = require('node:vm');

/** Globals whose memory lies outside the V8 heap, removed from the script's context. */
const OFF_HEAP_GLOBALS = [
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float16Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'WebAssembly',
  'Atomics'
];

/** The fixed script that removes {@link OFF_HEAP_GLOBALS} from a context. */
const REMOVE_OFF_HEAP_GLOBALS = `for (const name of ${JSON.stringify(OFF_HEAP_GLOBALS)}) delete globalThis[name];`;

const MAX_LOG_LINES = 50;

function readInput() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', chunk => chunks.push(chunk));
    process.stdin.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
    });
    process.stdin.on('error', reject);
  });
}

function reply(payload) {
  process.stdout.write(JSON.stringify(payload));
}

/** Image and media options that read a file or a URL: only `data` is allowed. */
function checkMediaOptions(options) {
  if (options && typeof options === 'object' && options.path) {
    throw new Error(
      'Images and media need "data" (a "image/png;base64,…" string); "path" (files and URLs) is not available.'
    );
  }
}

/** Wrap a slide so `addImage` / `addMedia` cannot read files or URLs. */
function guardSlide(slide) {
  for (const method of ['addImage', 'addMedia']) {
    const original = slide[method].bind(slide);
    slide[method] = options => {
      checkMediaOptions(options);
      return original(options);
    };
  }
  return slide;
}

async function main() {
  const input = await readInput();
  const PptxGenJS = require('pptxgenjs');
  const pres = new PptxGenJS();
  if (input.size?.width && input.size?.height) {
    // The slide size of the company template.
    pres.defineLayout({ name: 'TEMPLATE', width: input.size.width, height: input.size.height });
    pres.layout = 'TEMPLATE';
  } else pres.layout = 'LAYOUT_WIDE';
  if (input.brand?.fonts) {
    pres.theme = {
      headFontFace: input.brand.fonts.heading || undefined,
      bodyFontFace: input.brand.fonts.body || undefined
    };
  }
  const addSlide = pres.addSlide.bind(pres);
  pres.addSlide = options => guardSlide(addSlide(options));
  const defineSlideMaster = pres.defineSlideMaster.bind(pres);
  pres.defineSlideMaster = props => {
    for (const object of props?.objects || []) {
      if (object?.image) checkMediaOptions(object.image);
    }
    if (props?.background) checkMediaOptions(props.background);
    return defineSlideMaster(props);
  };
  // Writing is the host's job: the script builds the deck, nothing else.
  for (const method of ['writeFile', 'write', 'stream']) {
    pres[method] = () => {
      throw new Error(`Do not call pres.${method}(): the deck is saved for you.`);
    };
  }
  const log = [];
  const sandboxConsole = {};
  for (const level of ['log', 'info', 'warn', 'error']) {
    sandboxConsole[level] = (...args) => {
      if (log.length < MAX_LOG_LINES) log.push(args.map(String).join(' ').slice(0, 300));
    };
  }
  const context = vm.createContext(
    {
      pres,
      brand: Object.freeze(input.brand || {}),
      console: sandboxConsole
    },
    { codeGeneration: { strings: false, wasm: false } }
  );
  // --max-old-space-size caps only the V8 heap: the backing stores of buffers
  // and WebAssembly memories live outside it. The script needs none of them
  // (PptxGenJS uses this host's own), so its context does not get them.
  // A fixed script of this file, no input.
  vm.runInContext(REMOVE_OFF_HEAP_GLOBALS, context); // NOSONAR
  const source = `(async () => {\n${input.script}\n})()`;
  let compiled;
  try {
    // Running the model's script is this Preview feature's purpose: it runs in this process under
    // Node's permission model, in a context that holds only pres, brand and console (see
    // server/tests/architecture/dynamicCodeAllowList.json).
    compiled = new vm.Script(source, { filename: 'slides.js', lineOffset: -1 }); // NOSONAR
  } catch (error) {
    reply({ ok: false, error: `Syntax error: ${error.message}`, line: lineOf(error), log });
    return;
  }
  try {
    await compiled.runInContext(context, { timeout: input.timeoutMs || 20000 });
  } catch (error) {
    reply({ ok: false, error: String(error?.message || error), line: lineOf(error), log });
    return;
  }
  const slides = pres.slides?.length || 0;
  if (!slides) {
    reply({ ok: false, error: 'The script added no slides (pres.addSlide()).', log });
    return;
  }
  const original = PptxGenJS.prototype.write;
  const data = await original.call(pres, { outputType: 'base64' });
  reply({ ok: true, data, slides, log });
}

/** The line of the script an error points at, when its stack names it. */
function lineOf(error) {
  const match = /slides\.js:(\d+)/.exec(String(error?.stack || ''));
  return match ? Number(match[1]) : undefined;
}

main().catch(error => {
  reply({ ok: false, error: String(error?.message || error) });
});
