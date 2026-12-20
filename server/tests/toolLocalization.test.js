// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every shipped tool reaches the model with plain-string texts: JSON Schema
 * wants `description` and `title` as strings, and Mistral rejects the whole
 * request otherwise (#3975).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { localizeTools, extractLanguageFromObject } from '../utils/toolLocalization.js';

const toolsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'defaults', 'tools');
const definitions = fs
  .readdirSync(toolsDir)
  .filter(file => file.endsWith('.json'))
  .map(file => JSON.parse(fs.readFileSync(path.join(toolsDir, file), 'utf8')));

/**
 * Paths of every `description`/`title` text that is not a string. Inside a
 * `properties` container the keys are parameter names (a parameter may be
 * called `title`), so its values are walked as schemas instead.
 */
function nonStringTexts(node, at = '', inProperties = false) {
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) => [
    ...(!inProperties && (key === 'description' || key === 'title') && typeof value !== 'string'
      ? [`${at}.${key}`]
      : []),
    ...nonStringTexts(value, `${at}.${key}`, !inProperties && key === 'properties')
  ]);
}

describe('tool localization', () => {
  for (const language of ['en', 'de']) {
    it(`leaves no localized object in a shipped tool (${language})`, () => {
      const bad = localizeTools(definitions, language).flatMap(tool =>
        nonStringTexts(tool, tool.id)
      );
      assert.deepEqual(bad, []);
    });
  }

  it('localizes the schema of a parameter named `id`', () => {
    const tool = extractLanguageFromObject(
      {
        id: 'read',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string', description: { en: 'The id', de: 'Die ID' } } }
        }
      },
      'de',
      'en'
    );

    assert.equal(tool.id, 'read');
    assert.equal(tool.parameters.properties.id.description, 'Die ID');
  });
});
