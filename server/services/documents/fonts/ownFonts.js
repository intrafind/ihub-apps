// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fonts an admin uploaded, such as the one of the company.
 *
 * What a file says about itself is a document, the file is a blob. So the
 * files are where all stored files are: on disk, or in S3.
 *
 * @module services/documents/fonts/ownFonts
 */
import { createHash } from 'node:crypto';
import * as fontkit from 'fontkit';
import { getStorage, readFacet } from '../../../storage/bootstrap.js';
import { BLOB_NAMESPACES, RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { walkDocuments } from '../../../storage/walk.js';
import logger from '../../../utils/logger.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import { ServiceError } from '../../../utils/ServiceError.js';
import { isOfFamily } from './fontNames.js';

export const MAX_FONT_BYTES = 20 * 1024 * 1024;
export const MAX_FONTS = 100;
const FONTS = RUNTIME_NAMESPACES.fonts;
const FILES = BLOB_NAMESPACES.fontFiles;
const LOCK = 'fonts';
/** The first bytes of the files that can be put into a PDF as they are: TrueType and OpenType. */
const KINDS = new Set(['00010000', '74727565', '4f54544f']);
/** From this weight on a font is the bold one of its family. */
const BOLD_FROM = 600;

const refused = message => new ServiceError('BAD_REQUEST', message);

/**
 * @typedef {Object} OwnFont
 * @property {string} id
 * @property {string} family - Such as `Frutiger LT Std`.
 * @property {string} style - Such as `Light Italic`.
 * @property {string} postscriptName - How a PDF names it, such as `FrutigerLTStd-LightItalic`.
 * @property {number} weight - 100 to 900.
 * @property {boolean} isBold
 * @property {boolean} isItalic
 * @property {number} size - In bytes.
 */

/** What a font file says about itself; refuses what cannot or must not go into a PDF. */
function describe(bytes) {
  let font;
  let records;
  let os2;
  try {
    font = fontkit.create(bytes);
    os2 = font['OS/2'];
    records = font.name.records;
    // Cut down and written once, as in every translated file.
    const subset = font.createSubset();
    for (const glyph of font.glyphsForString('Aa1')) subset.includeGlyph(glyph.id);
    if (!subset.encode().length) throw new Error('empty');
  } catch (error) {
    throw new ServiceError('BAD_REQUEST', 'The font could not be read. The file may be damaged.', {
      cause: error
    });
  }
  if (Object.keys(font.variationAxes || {}).length) {
    throw refused('This is a variable font. Upload one file for each style instead.');
  }
  const rights = os2?.fsType || {};
  if (rights.noEmbedding && !rights.viewOnly && !rights.editable) {
    throw refused('The maker of this font does not allow it to be put into documents.');
  }
  if (rights.noSubsetting || rights.bitmapOnly) {
    throw refused('The maker of this font allows it in documents only as a whole, not in parts.');
  }
  const nameOf = record => record?.en || Object.values(record || {})[0];
  const family = nameOf(records.preferredFamily) || font.familyName;
  if (typeof family !== 'string' || !family.trim() || !font.postscriptName) {
    throw refused('The font has no name, so it cannot be found in a document.');
  }
  const weight = os2?.usWeightClass || (font.head?.macStyle?.bold ? 700 : 400);
  return {
    family: family.trim(),
    style: nameOf(records.preferredSubfamily) || font.subfamilyName || 'Regular',
    postscriptName: font.postscriptName,
    weight,
    isBold: weight >= BOLD_FROM || Boolean(os2?.fsSelection?.bold),
    isItalic: Boolean(
      os2?.fsSelection?.italic || os2?.fsSelection?.oblique || font.head?.macStyle?.italic
    ),
    size: bytes.length
  };
}

function store() {
  const provider = getStorage();
  const documents = readFacet(provider, 'documents');
  const blobs = readFacet(provider, 'blobs');
  const locks = readFacet(provider, 'locks');
  return documents && blobs && locks ? { documents, blobs, locks } : null;
}

function neededStore() {
  const facets = store();
  if (!facets) throw new ServiceError('SERVICE_UNAVAILABLE', 'Fonts cannot be stored right now.');
  return facets;
}

/** @returns {Promise<OwnFont[]>} By family and weight. */
export async function listOwnFonts() {
  const facets = store();
  if (!facets) return [];
  const fonts = [];
  for await (const { data } of walkDocuments(facets.documents, FONTS, { includeData: true })) {
    fonts.push(data);
  }
  return fonts.sort(
    (a, b) =>
      a.family.localeCompare(b.family) ||
      a.weight - b.weight ||
      Number(a.isItalic) - Number(b.isItalic) ||
      a.postscriptName.localeCompare(b.postscriptName)
  );
}

/**
 * The uploaded fonts a document needs.
 *
 * @param {string[]} names - The fonts the document names.
 * @returns {Promise<Array<OwnFont & { bytes: Buffer }>>}
 */
export async function ownFontsFor(names) {
  if (!names.length) return [];
  const needed = (await listOwnFonts()).filter(font => names.some(name => isOfFamily(name, font)));
  const { blobs } = needed.length ? neededStore() : {};
  const files = await Promise.all(needed.map(({ id }) => blobs.get(FILES, id)));
  const missing = files.filter(file => !file).length;
  // Such as after a move to S3 without the stored files.
  if (missing) logger.warn('Files of uploaded fonts are missing', { component: 'Fonts', missing });
  return needed.flatMap((font, at) => (files[at] ? [{ ...font, bytes: files[at].data }] : []));
}

/**
 * @param {Buffer} bytes
 * @returns {Promise<OwnFont>}
 * @throws {ServiceError} `BAD_REQUEST`, `PAYLOAD_TOO_LARGE`, `CONFLICT` or `SERVICE_UNAVAILABLE`
 */
export async function addOwnFont(bytes) {
  if (bytes.length > MAX_FONT_BYTES) {
    throw new ServiceError('PAYLOAD_TOO_LARGE', 'The file is too large.');
  }
  if (!KINDS.has(bytes.subarray(0, 4).toString('hex'))) {
    throw refused('Upload a font file of the type .ttf or .otf.');
  }
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const font = { id, ...describe(bytes) };
  const { documents, blobs, locks } = neededStore();
  return locks.withLock(LOCK, async () => {
    const all = await listOwnFonts();
    if (all.some(({ postscriptName }) => postscriptName === font.postscriptName)) {
      throw new ServiceError(
        'CONFLICT',
        `"${font.family} ${font.style}" is already there. Delete it first to replace it.`
      );
    }
    if (all.length >= MAX_FONTS) throw refused(`At most ${MAX_FONTS} fonts can be kept.`);
    await blobs.put(FILES, id, bytes, { contentType: 'font/sfnt' });
    await documents.put(FONTS, id, font, { ownerId: 'system' });
    return font;
  });
}

/** @throws {ServiceError} `NOT_FOUND` */
export async function deleteOwnFont(id) {
  const { documents, blobs, locks } = neededStore();
  await locks.withLock(LOCK, async () => {
    if (!isValidId(id) || !(await documents.get(FONTS, id))) {
      throw new ServiceError('NOT_FOUND', 'Font not found.');
    }
    // The document goes last, so a delete that failed can be repeated.
    await blobs.delete(FILES, id);
    await documents.delete(FONTS, id);
  });
}
