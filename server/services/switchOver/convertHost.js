// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { convertUpload } from './convert.js';
import { receive, send } from './convertPipe.js';

/**
 * The process that reads one export (`convertProcess.js`): the files come in,
 * the assistants and the report go out. It reaches nothing outside; every
 * limit and every ID in use arrives with the files.
 */
const { head, files } = await receive(process.stdin);
let answer;
try {
  const uploads = head.names.map((name, index) => ({ name, bytes: files[index] }));
  const { content, files: kept, ...result } = await convertUpload(uploads, head.options);
  answer = [{ ok: true, result, blobs: [...kept.keys()] }, [content, ...kept.values()]];
} catch (error) {
  // Out of the size of a string, a map or the stack: too much for one upload as well.
  const code = error instanceof RangeError ? 'memory' : error?.code;
  answer = [{ ok: false, error: { name: error?.name, code, message: String(error?.message) } }, []];
}
await send(process.stdout, ...answer);
