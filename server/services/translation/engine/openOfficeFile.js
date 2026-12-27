// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { TranslationError } from '../errors.js';
import { PackageError, openPackage, readRels } from '../../documents/ooxml/opcPackage.js';

/** First bytes of an OLE file: an old Office format, or a file with a password. */
const OLE_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const OFFICE_DOCUMENT =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STRICT_OFFICE_DOCUMENT =
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument'; // NOSONAR — a name, never requested

/**
 * Run work on an uploaded file. A part that cannot be read, wherever it is
 * noticed, means the file is damaged.
 *
 * @template T
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function onUploadedFile(work) {
  try {
    return await work();
  } catch (error) {
    // `ParseError`: the XML parser's own, for XML it cannot recover from.
    if (!(error instanceof PackageError) && error?.name !== 'ParseError') throw error;
    throw new TranslationError('TRANSLATION_FILE_DAMAGED', error.message, { cause: error });
  }
}

/**
 * Open an uploaded Office file, or say in a code why it cannot be
 * translated. Runs before any model is called.
 *
 * @param {Buffer|Uint8Array} bytes
 * @param {{ program: string, extension: string, mainPart: RegExp }} type - `mainPart`: the
 *   path of the part everything starts from.
 * @returns {Promise<{ zip: import('jszip'), mainPart: string }>}
 */
export async function openOfficeFile(bytes, { program, extension, mainPart: expected }) {
  const head = Buffer.from(bytes.subarray(0, OLE_HEADER.length));
  if (head.equals(OLE_HEADER)) {
    throw new TranslationError(
      'TRANSLATION_OLD_OR_PROTECTED',
      `The file is in the old ${program} format or protected with a password. Open it in ${program}, remove the password, save it as .${extension} and try again.`
    );
  }
  const zip = await openPackage(bytes);
  if (Object.keys(zip.files).some(name => /vbaProject\.bin$/i.test(name))) {
    throw new TranslationError(
      'TRANSLATION_MACROS',
      `The file contains macros. Save it as .${extension} without macros and try again.`
    );
  }
  const rels = await readRels(zip, '');
  // The parts of a "Strict" file have other namespaces: every text would be
  // missed without an error.
  if (rels.some(rel => rel.type === STRICT_OFFICE_DOCUMENT)) {
    throw new TranslationError(
      'TRANSLATION_STRICT_FORMAT',
      `The file is saved as "Strict Open XML". Save it as a normal .${extension} and try again.`
    );
  }
  const mainPart = rels.find(rel => rel.type === OFFICE_DOCUMENT)?.target.replace(/^\//, '');
  if (!mainPart || !zip.file(mainPart) || !expected.test(mainPart)) {
    throw new TranslationError(
      'TRANSLATION_FORMAT_UNSUPPORTED',
      `The file is not a ${program} file (.${extension}).`
    );
  }
  return { zip, mainPart };
}
