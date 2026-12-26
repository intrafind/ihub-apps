// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Conditional text in the instructions of a system skill.
 *
 * A skill that sends the model to another skill must do so only in an app that
 * has that skill: a pointer to a skill the model cannot activate sends it to a
 * tool it does not have. A system skill's `SKILL.md` marks such text with HTML
 * comments, which Markdown formatters leave alone:
 *
 *     <!-- if-skill dashboard -->
 *     Activate the dashboard skill.
 *     <!-- else -->
 *     Write the HTML yourself.
 *     <!-- /if-skill -->
 *
 * The first part stays when the skill is among the skills the app offers, the
 * `<!-- else -->` part (optional) when it is not. The kept text is trimmed and
 * takes the place of the whole block; blank lines the block leaves behind are
 * collapsed. Blocks do not nest.
 *
 * Two skills that share rules keep them in one place: a system skill takes whole
 * `##` sections over from another one, named by their headings:
 *
 *     <!-- include-sections pptx | Slides | Design rules -->
 *
 * @module utils/skillText
 */

const BLOCK_RE =
  /<!--\s*if-skill\s+([a-z0-9-]+)\s*-->([\s\S]*?)(?:<!--\s*else\s*-->([\s\S]*?))?<!--\s*\/if-skill\s*-->/g;

/**
 * The text with each `if-skill` block resolved.
 *
 * @param {string} text - Skill instructions
 * @param {Iterable<string>} [available] - Names of the skills the app offers;
 *   none when omitted (the text a reader without an app sees)
 * @returns {string}
 */
export function resolveSkillText(text, available) {
  const names = available instanceof Set ? available : new Set(available || []);
  const source = String(text ?? '');
  let resolved = false;
  const result = source.replace(BLOCK_RE, (_, name, present, absent) => {
    resolved = true;
    return (names.has(name) ? present : (absent ?? '')).trim();
  });
  return resolved ? result.replace(/\n{3,}/g, '\n\n') : source;
}

const INCLUDE_RE = /<!--\s*include-sections\s+([a-z0-9-]+)\s*\|([^\n]*?)-->/g;

/** The `##` sections of a Markdown text by heading, each with its heading line. */
function sectionsOf(text) {
  const sections = new Map();
  for (const part of text.split(/^(?=## )/m)) {
    const heading = /^## (.+)$/m.exec(part)?.[1].trim();
    if (part.startsWith('## ') && heading) sections.set(heading, part.trim());
  }
  return sections;
}

/**
 * The text with each `include-sections` comment replaced by the sections it names.
 *
 * @param {string} text - Skill instructions
 * @param {(skill: string) => Promise<string|null>} read - The instructions of a system skill
 * @returns {Promise<string>}
 * @throws {Error} when the skill or a heading does not exist: a mistake in the skill's own text
 */
export async function includeSkillSections(text, read) {
  let result = '';
  let from = 0;
  for (const match of text.matchAll(INCLUDE_RE)) {
    const [comment, skill, names] = match;
    const sections = sectionsOf((await read(skill)) || '');
    const parts = names.split('|').map(name => {
      const section = sections.get(name.trim());
      if (!section) throw new Error(`Skill "${skill}" has no section "${name.trim()}"`);
      return section;
    });
    result += text.slice(from, match.index) + parts.join('\n\n');
    from = match.index + comment.length;
  }
  return result + text.slice(from);
}
