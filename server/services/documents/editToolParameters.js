// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The parameters the edit tools share (`edit_web_artifact`, `edit_docx`,
 * `edit_pptx`, `edit_xlsx`), as JSON Schema. Plain data, like the tool
 * definitions that use it; the checks live in `editableSource.js`.
 *
 * @module services/documents/editToolParameters
 */

/**
 * `filename`: the file of this chat to change.
 *
 * @param {string} example - A file name the tool makes, e.g. "report.docx".
 * @param {string} what - What the file is, e.g. "document".
 * @returns {Object}
 */
export function filenameParameter(example, what) {
  return {
    type: 'string',
    description: `The ${what} to change: its file name as created (e.g. "${example}") or its id.`
  };
}

/**
 * `edits`: exact text replacements, each `oldText` occurring once.
 *
 * @param {string} description - Where the replacements apply.
 * @returns {Object}
 */
export function textEditsParameter(description) {
  return {
    type: 'array',
    description,
    items: {
      type: 'object',
      properties: {
        oldText: { type: 'string', description: 'Text to replace, exactly as it is now.' },
        newText: {
          type: 'string',
          description: 'The replacement; an empty string deletes oldText.'
        }
      },
      required: ['oldText', 'newText']
    }
  };
}

/**
 * `changes`: a list of operations. Every field an operation may carry is
 * declared: some models (Gemini) send only declared fields, so an item that is
 * just `{ type: 'object' }` reaches the server with nothing but its `op`.
 * Nested content is passed as JSON text, as in the creating tools.
 *
 * @param {string} description - The operations, with an example of each.
 * @param {string[]} ops - The names of the operations.
 * @param {Object} fields - JSON Schema of each further field.
 * @returns {Object}
 */
export function changesParameter(description, ops, fields) {
  return {
    type: 'array',
    description,
    items: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ops, description: 'The operation.' },
        ...fields
      },
      required: ['op']
    }
  };
}

/**
 * `set`: settings of the creating tool to change, as JSON text: an object
 * without declared fields arrives empty from some models (see `changesParameter`).
 *
 * @param {string} description - Which settings, with an example.
 * @returns {Object}
 */
export function settingsParameter(description) {
  return { type: 'string', description: `JSON object. ${description}` };
}
