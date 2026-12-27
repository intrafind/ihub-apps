// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the server and the browser both know about a translation: its states,
 * its languages and what can be found in it.
 *
 * @module shared/documentTranslation/translation
 */

export const TRANSLATION_FEATURE = 'documentTranslation';
/** PDF files have a switch of their own: their translation looks similar, never the same. */
export const PDF_TRANSLATION_FEATURE = 'documentTranslationPdf';

/** The file types an app of the type `translation` can take. */
export const TRANSLATION_FORMATS = Object.freeze({
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf'
});

/** Their names for people; the same in every language. */
export const FORMAT_NAMES = Object.freeze({
  pptx: 'PowerPoint (.pptx)',
  docx: 'Word (.docx)',
  xlsx: 'Excel (.xlsx)',
  pdf: 'PDF (.pdf)'
});

/** What an app takes that names no file types of its own. */
export const DEFAULT_FORMATS = Object.freeze(['pptx', 'docx', 'xlsx', 'pdf']);

/** The file types of an app; PDF only where it is switched on. */
export const formatsOf = (config, isPdfEnabled) =>
  (config?.formats || DEFAULT_FORMATS).filter(format => format !== 'pdf' || isPdfEnabled);

/** Scripts the fonts have that the server sets new text in a PDF with. */
const SCRIPTS_IN_PDF = new Set(['Latn', 'Cyrl', 'Grek']);

/** Whether a file can be written in a language. An Office program has its own fonts for all of them. */
export function canWriteIn(format, language) {
  if (format !== 'pdf') return true;
  try {
    return SCRIPTS_IN_PDF.has(new Intl.Locale(language).maximize().script);
  } catch {
    return false;
  }
}

/** What the parts of a file are called: `part: 3` of a text in a presentation is slide 3. */
export const PART_NAMES = Object.freeze({
  pptx: 'slide',
  docx: 'section',
  xlsx: 'sheet',
  pdf: 'page'
});

/** Looked at as tables of cells, not as pictures of pages. */
export const isTableFormat = format => format === 'xlsx';

/** A text of an Excel file stands for every cell with its words, also on other sheets. */
export const isInPart = (text, part) => text.part === part || Boolean(text.alsoIn?.includes(part));

/** The heading a part of a file starts with; a slide goes by its number. */
export const headingOf = (texts, part) =>
  texts.find(text => text.part === part && text.kind === 'title') || null;

/** The largest file, in size and in words, an app takes that names no limit of its own. */
export const DEFAULT_MAX_FILE_SIZE_MB = 25;
/** The most an app can allow. */
export const HIGHEST_MAX_FILE_SIZE_MB = 100;
export const DEFAULT_MAX_WORDS = 50_000;

/** Offered when the app names no languages. */
export const DEFAULT_TARGET_LANGUAGES = Object.freeze([
  'en',
  'de',
  'fr',
  'es',
  'it',
  'nl',
  'pl',
  'pt'
]);

/**
 * `ready`: read, waiting for the person to start it. `paused`: a usage limit
 * was reached; what is translated is kept.
 */
export const TRANSLATION_STATUSES = Object.freeze([
  'ready',
  'queued',
  'running',
  'done',
  'paused',
  'failed',
  'cancelled'
]);

/** Whether the server works on it, or will soon. */
export const isActiveTranslation = status => status === 'queued' || status === 'running';

/** What a person should look at, the most harmful first. */
export const OPEN_FINDINGS = Object.freeze([
  'untranslated',
  'numbersDiffer',
  'addressDiffers',
  'sameAsAnother',
  'textDoesNotFit',
  'textNotSet',
  'textOffSlide',
  'textTooLong',
  'wordTooWide',
  'columnTooNarrow',
  'formattingLost',
  'unchanged'
]);

/** What was done and needs nobody. */
export const FACTS = Object.freeze(['textSmaller']);

export const isOpenFinding = code => OPEN_FINDINGS.includes(code);
