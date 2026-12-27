// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { skillFileTypeOf, workflowUsesSkills } from '../../../../../shared/workflowFiles.js';
import { ORIGINAL_FILE } from '../../chat/utils/chatFileUpload';

/**
 * The original files of a workflow's file inputs. A run reads the text of a
 * file, which the browser took out of it. A step with a skill works on the
 * file itself, so its Office files go along with the start.
 *
 * @module features/workflows/utils/workflowOriginals
 */

/** The bytes of a file as base64. */
function base64Of(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function withOriginal(entry) {
  const file = entry?.[ORIGINAL_FILE];
  if (!file || !skillFileTypeOf(entry.fileName || entry.name)) return entry;
  return { ...entry, original: await base64Of(file) };
}

/**
 * The start data with the originals a skill of the workflow can work on.
 *
 * @param {Object} workflow
 * @param {Object} data - From `startDataOf`.
 * @returns {Promise<Object>}
 */
export async function withOriginals(workflow, data) {
  if (!workflowUsesSkills(workflow)) return data;
  const entries = await Promise.all(
    Object.entries(data).map(async ([name, value]) => [
      name,
      Array.isArray(value) ? await Promise.all(value.map(withOriginal)) : await withOriginal(value)
    ])
  );
  return Object.fromEntries(entries);
}
