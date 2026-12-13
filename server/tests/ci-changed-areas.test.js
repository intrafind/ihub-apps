// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `scripts/ci-changed-areas.js`: which pull request jobs a set of changed paths
 * needs (.github/workflows/changed-areas.yml). A wrong `false` skips a job that
 * should have run, so the cases below pin the paths that must run everything.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AREAS,
  IFINDER_BROWSER_PATHS,
  MAX_LISTED_FILES,
  classify,
  parseFileList
} from '../../scripts/ci-changed-areas.js';

const SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../scripts/ci-changed-areas.js'
);

const everything = Object.fromEntries(AREAS.map(area => [area, true]));
const nothing = Object.fromEntries(AREAS.map(area => [area, false]));

test('concepts and Markdown outside the code need no job', () => {
  assert.deepEqual(
    classify([
      'concepts/2026-12-01 iFinder browser.md',
      'README.md',
      'CLAUDE.md',
      '.github/workflows/CLAUDE.md',
      '.claude/skills/a11y-audit/SKILL.md',
      '.sonarcloud.properties',
      'LICENSES/MIT.txt'
    ]),
    nothing
  );
});

test('a docs page needs the docs checks and the build, nothing that starts the app', () => {
  assert.deepEqual(classify(['docs/projects.md', 'docs/SUMMARY.md']), {
    ...nothing,
    docs: true,
    build: true
  });
});

test('a client change needs the UI and app jobs, not the server ones', () => {
  assert.deepEqual(classify(['client/src/App.jsx']), {
    ...nothing,
    client: true,
    ui: true,
    app: true,
    build: true,
    code: true
  });
});

test('a server change needs no accessibility scan, unless it changes the defaults', () => {
  assert.deepEqual(classify(['server/routes/auth.js']), {
    ...nothing,
    server: true,
    app: true,
    build: true,
    code: true
  });
  assert.equal(classify(['server/defaults/config/ui.json']).ui, true);
});

test('Markdown inside the code directories is code', () => {
  assert.equal(classify(['server/defaults/pages/en/faq.md']).server, true);
  assert.equal(classify(['client/README.md']).client, true);
});

test('shared code counts for client and server', () => {
  const areas = classify(['shared/apiErrors.js']);
  assert.equal(areas.client, true);
  assert.equal(areas.server, true);
});

test('the iFinder browser, projects and the iFinder integration start the real-server iFinder suite', () => {
  for (const file of [
    'client/src/features/ifinder-browser/components/IFinderBrowser.jsx',
    'client/src/features/projects/components/item-dialog/IFinderItemTab.jsx',
    'client/src/features/admin/pages/AdminProjectEditPage.jsx',
    'client/index.html',
    'server/routes/integrations/ifinderBrowser.js',
    'server/routes/projectBatchAdd.js',
    'server/routes/admin/projects.js',
    'server/services/projects/batchAdd.js',
    'server/services/integrations/iFinderService.js',
    'server/services/integrations/ifinderConfig.js',
    'server/utils/iFinderJwt.js',
    'server/utils/httpConfig.js',
    'server/defaults/integration-definitions/com.intrafind__ifinder/integration.json',
    'server/defaults/integration-definitions/com.intrafind__ifinder/releases/1.2.0/features.md',
    'server/middleware/requestOrigin.js',
    'server/tests/golden/surfaces/ifinderStandIn.js',
    'shared/i18n/en.json'
  ]) {
    assert.equal(classify([file]).ifinder, true, file);
  }
});

test('every path the iFinder suite is started by names something that exists', () => {
  // A renamed file or folder would otherwise drop out of the list without a sound.
  const root = path.resolve(path.dirname(SCRIPT), '..');
  for (const prefix of IFINDER_BROWSER_PATHS) {
    const parent = prefix.endsWith('/') ? prefix.slice(0, -1) : path.posix.dirname(prefix);
    const start = prefix.endsWith('/') ? '' : path.posix.basename(prefix).toLowerCase();
    const entries = fs.existsSync(path.join(root, parent))
      ? fs.readdirSync(path.join(root, parent))
      : [];
    assert.ok(
      entries.some(entry => entry.toLowerCase().startsWith(start)),
      `${prefix} matches no file`
    );
  }
});

test('the iFinder suite is not started by an unrelated change', () => {
  for (const file of [
    'client/src/App.jsx',
    'client/src/features/chat/components/ChatInput.jsx',
    'server/routes/auth.js',
    'server/services/integrations/jiraConfig.js',
    'server/utils/httpConfigValidation.js',
    'server/defaults/integration-definitions/com.intrafind__ifinder-ocr/integration.json',
    'shared/apiErrors.js',
    'docs/projects.md',
    'concepts/ifinder-project-browser/README.md'
  ]) {
    assert.equal(classify([file]).ifinder, false, file);
  }
});

test('what every job depends on runs everything', () => {
  for (const file of [
    'package.json',
    'package-lock.json',
    'tests/e2e/accessibility.spec.js',
    'tests/config/playwright.config.js',
    'scripts/run-server-tests.js',
    '.github/workflows/accessibility.yml',
    'eslint.config.js',
    'a-new-top-level-file'
  ]) {
    assert.deepEqual(classify([file]), everything, file);
  }
});

test('a rename counts for both of its paths', () => {
  const { files, count } = parseFileList('docs/Budget.js\tserver/services/loop/Budget.js\n');
  assert.equal(count, 1);
  assert.equal(classify(files).server, true);
});

test('a list GitHub may have cut off runs everything', () => {
  assert.deepEqual(classify(['docs/a.md'], { truncated: true }), everything);
});

test('the script writes one output per area', () => {
  const result = spawnSync(process.execPath, [SCRIPT], {
    input: 'concepts/a.md\ndocs/b.md\n',
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' }
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split('\n').filter(line => line.includes('='));
  assert.deepEqual(
    lines,
    AREAS.map(area => `${area}=${area === 'docs' || area === 'build'}`)
  );
});

test('the limit is the one GitHub documents for the files of a pull request', () => {
  assert.equal(MAX_LISTED_FILES, 3000);
});
