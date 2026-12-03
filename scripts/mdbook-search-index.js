#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shrinks the search index of the documentation site after `mdbook build` (npm run docs:build).
 *
 * mdBook builds the index with elasticlunr-rs 3.0.2, whose `add_doc` keeps one word count across
 * all fields of a document. Each field therefore also indexes the words of the fields before it,
 * and `breadcrumbs`, the last one, holds the title, the whole text and the breadcrumbs of every
 * section: about 40% of the file, and every body match counted twice.
 *
 * This script rebuilds the `breadcrumbs` field from the breadcrumbs text that the index stores for
 * each section, with the elasticlunr.js copy the site ships (the same pipeline that processes a
 * query in the browser). The `title` and `body` fields stay as mdBook wrote them.
 *
 * Usage: node scripts/mdbook-search-index.js <mdBook output directory>
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const FIELD = 'breadcrumbs';
/** mdBook drops longer words from the index (MAX_WORD_LENGTH_TO_INDEX). */
const MAX_WORD_LENGTH = 80;
const PREFIX = "window.search = Object.assign(window.search, JSON.parse('";
const SUFFIX = "'));";

/** mdBook's tokenizer: split on white space and hyphens, lower case, no overlong words. */
export function tokenize(text) {
  return String(text ?? '')
    .split(/[\s-]+/u)
    .filter(word => word.length > 0 && word.length <= MAX_WORD_LENGTH)
    .map(word => word.toLowerCase());
}

/** The `window.search` data of a searchindex-*.js file. */
export function parseSearchIndexJs(source) {
  if (!source.startsWith(PREFIX) || !source.trimEnd().endsWith(SUFFIX)) {
    throw new Error('Unexpected search index format: is this an mdBook 0.5 searchindex.js?');
  }
  const literal = source.slice(PREFIX.length, source.trimEnd().length - SUFFIX.length);
  // mdBook escapes only `\` and `'` for the single-quoted string.
  return JSON.parse(literal.replace(/\\(.)/gs, '$1'));
}

/** The searchindex-*.js text for `search`, written as mdBook writes it. */
export function formatSearchIndexJs(search) {
  const json = JSON.stringify(search).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `${PREFIX}${json}${SUFFIX}`;
}

/** Load the elasticlunr.js copy of a built site. */
export function loadElasticlunr(outputDir) {
  const file = readdirSync(outputDir).find(name =>
    /^elasticlunr(?:-[0-9a-f]+)?\.min\.js$/.test(name)
  );
  if (!file) throw new Error(`No elasticlunr.min.js in ${outputDir}`);
  const sandbox = { module: { exports: {} } };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(readFileSync(join(outputDir, file), 'utf8'), sandbox);
  return sandbox.module.exports;
}

/**
 * Replace the breadcrumbs field of the index with one built from the breadcrumbs alone.
 *
 * @param {object} search the parsed `window.search` data; changed in place
 * @param {object} elasticlunr the elasticlunr.js module
 * @returns {object} `search`
 */
export function rebuildBreadcrumbsField(search, elasticlunr) {
  const index = search.index;
  if (!index?.index?.[FIELD] || !index.documentStore?.save) return search;
  const pipeline = elasticlunr.Pipeline.load(index.pipeline);
  const inverted = new elasticlunr.InvertedIndex();

  for (const [ref, doc] of Object.entries(index.documentStore.docs)) {
    const counts = new Map();
    for (const token of pipeline.run(tokenize(doc[FIELD]))) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    for (const [token, count] of counts) inverted.addToken(token, { ref, tf: Math.sqrt(count) });
  }
  index.index[FIELD] = inverted.toJSON();
  return search;
}

/** The searchindex-*.js file of an mdBook output directory (or its `html/` subdirectory). */
export function findSearchIndex(dir) {
  for (const candidate of [dir, join(dir, 'html')]) {
    if (!existsSync(candidate)) continue;
    const file = readdirSync(candidate).find(name => /^searchindex(?:-[0-9a-f]+)?\.js$/.test(name));
    if (file) return { outputDir: candidate, file: join(candidate, file) };
  }
  return null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node scripts/mdbook-search-index.js <mdBook output directory>');
    process.exit(2);
  }
  const found = findSearchIndex(dir);
  if (!found) {
    console.log(`No search index in ${dir}; nothing to do.`);
    process.exit(0);
  }
  const before = readFileSync(found.file, 'utf8');
  const search = rebuildBreadcrumbsField(
    parseSearchIndexJs(before),
    loadElasticlunr(found.outputDir)
  );
  const after = formatSearchIndexJs(search);
  writeFileSync(found.file, after);
  const mb = text => (Buffer.byteLength(text) / 1e6).toFixed(1);
  console.log(`Search index: ${mb(before)} MB → ${mb(after)} MB (${found.file})`);
}
