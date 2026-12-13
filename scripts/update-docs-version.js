#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = join(__dirname, '..');

async function updateDocsVersion() {
  try {
    // Read package.json to get the current version
    const packageJsonPath = join(rootDir, 'package.json');
    const packageJsonContent = await readFile(packageJsonPath, 'utf-8');
    const packageJson = JSON.parse(packageJsonContent);
    const version = packageJson.version;

    console.log(`Updating documentation version to: ${version}`);

    // Update docs/README.md
    const docsReadmePath = join(rootDir, 'docs', 'README.md');
    let docsReadmeContent = await readFile(docsReadmePath, 'utf-8');

    // Replace version line
    docsReadmeContent = docsReadmeContent.replace(/\*\*Version:.*?\*\*/, `**Version: ${version}**`);

    await writeFile(docsReadmePath, docsReadmeContent, 'utf-8');

    // The documentation site's page template carries the version in a meta tag.
    const themeIndexPath = join(rootDir, 'docs', 'theme', 'index.hbs');
    try {
      let themeIndexContent = await readFile(themeIndexPath, 'utf-8');

      // Replace version meta tag
      themeIndexContent = themeIndexContent.replace(
        /<meta name="version" content=".*?">/,
        `<meta name="version" content="${version}">`
      );

      await writeFile(themeIndexPath, themeIndexContent, 'utf-8');
      console.log('Theme index.hbs version updated!');
    } catch {
      console.log('Theme index.hbs not found, skipping');
    }

    console.log('Documentation version updated successfully!');
  } catch (error) {
    console.error('Error updating documentation version:', error);
    process.exit(1);
  }
}

void updateDocsVersion();
