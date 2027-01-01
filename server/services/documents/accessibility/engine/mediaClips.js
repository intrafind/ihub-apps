// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Videos and sounds that play on a page: what kind of file each one is, and words for somebody who
 * cannot see or hear it.
 *
 * @module services/documents/accessibility/engine/mediaClips
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { dictAt, isName, listAt, name, textAt } from './pdfObjects.js';

const TYPES = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  avi: 'video/avi',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  webm: 'video/webm',
  ogv: 'video/ogg',
  swf: 'application/x-shockwave-flash',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  ogg: 'audio/ogg',
  mid: 'audio/midi'
};
const UNKNOWN = 'application/octet-stream';
/** An action can hold another, and a rendition a list of others. */
const DEEPEST = 12;

const isClip = dict =>
  dict.has(name('D')) && ['MCD', 'MCS'].some(kind => isName(dict.lookup(name('S')), kind));

/** The clips that an annotation or an action plays. */
function clipsIn(object, found, depth = 0) {
  if (depth > DEEPEST || found.has(object)) return found;
  if (object instanceof PDFArray) {
    for (const item of object.asArray()) {
      clipsIn(object.context.lookup(item), found, depth + 1);
    }
  } else if (object instanceof PDFDict) {
    if (isClip(object)) found.add(object);
    for (const key of ['A', 'AA', 'PV', 'PO', 'PC', 'PI', 'D', 'U', 'E', 'Next', 'R', 'C']) {
      const value = object.lookup(name(key));
      if (value instanceof PDFDict || value instanceof PDFArray) clipsIn(value, found, depth + 1);
    }
  }
  return found;
}

/** What the file says its type is, else what the ending of its name says. */
function typeOf(clip) {
  const file = dictAt(clip, 'D');
  const inside = dictAt(file, 'EF');
  const stream = inside?.lookup(name('UF')) ?? inside?.lookup(name('F'));
  const own = stream?.dict?.lookup(name('Subtype'));
  if (own instanceof PDFName && own.decodeText().includes('/')) return own.decodeText();
  const title = textAt(file, 'UF') || textAt(file, 'F') || textAt(clip, 'D') || textAt(clip, 'N');
  return TYPES[/\.(\w+)\s*$/.exec(title)?.[1].toLowerCase()] ?? UNKNOWN;
}

/** Pairs of a language and words, none of them empty. */
function hasWords(clip) {
  const pairs =
    listAt(clip, 'Alt')
      ?.asArray()
      .map(item => clip.context.lookup(item)) ?? [];
  const isText = item => item instanceof PDFString || item instanceof PDFHexString;
  return (
    pairs.length > 0 &&
    pairs.length % 2 === 0 &&
    pairs.every((item, at) => isText(item) && (at % 2 === 0 || item.decodeText().trim()))
  );
}

function complete(clip, words) {
  if (isName(clip.lookup(name('S')), 'MCD') && !textAt(clip, 'CT')) {
    clip.set(name('CT'), PDFString.of(typeOf(clip)));
  }
  if (hasWords(clip)) return;
  // The empty language is the one of the document.
  clip.set(name('Alt'), clip.context.obj([PDFString.of(''), PDFHexString.fromText(words)]));
}

/**
 * Gives the clips of each annotation its words.
 *
 * @param {import('pdf-lib').PDFDocument} doc - Its annotations have their words already.
 */
export function describePlayed(doc) {
  for (const page of doc.getPages()) {
    for (const ref of listAt(page.node, 'Annots')?.asArray() || []) {
      const annotation = doc.context.lookup(ref);
      const words = annotation instanceof PDFDict ? textAt(annotation, 'Contents').trim() : '';
      if (words) for (const clip of clipsIn(annotation, new Set())) complete(clip, words);
    }
  }
}

/** The same for a clip that no annotation plays itself, such as one of a script. */
export function describeClip(dict, language) {
  if (isClip(dict)) complete(dict, /^de\b/i.test(language) ? 'Video oder Ton' : 'Video or sound');
}
