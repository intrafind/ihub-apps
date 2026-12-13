// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Every skill iHub ships in `server/defaults/skills/` must pass the loader's
 * own validation: one that fails it is skipped at startup with only a log
 * line, so the skill silently disappears from every installation.
 */

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSkillDirectory } from '../services/skillLoader.js';

const DEFAULT_SKILLS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'defaults',
  'skills'
);

const skillDirs = readdirSync(DEFAULT_SKILLS, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name);

describe('the skills iHub ships', () => {
  test('there are default skills to check', () => {
    expect(skillDirs.length).toBeGreaterThan(0);
  });

  test.each(skillDirs)(
    'Given the shipped skill %s, when the loader validates it, then it is valid and loads at startup',
    async name => {
      const result = await validateSkillDirectory(path.join(DEFAULT_SKILLS, name));
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
    }
  );
});
