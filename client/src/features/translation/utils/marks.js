// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Formatting in a text field.
 *
 * A text carries its formatting as markers: `The launch is in <g1>March</g1>`
 * (`shared/documentTranslation/markers.js`). A person who edits it sees short
 * signs instead: `The launch is in ⟨1⟩March⟨/1⟩`. A line break or a page
 * number is one sign, `⟨•2⟩`.
 */
import { sameMarkers } from '../../../../../shared/documentTranslation/markers.js';

/** The text as it stands in the field. */
export const toField = text =>
  text.replace(/<(\/?)g(\d+)>/g, '⟨$1$2⟩').replace(/<x(\d+)\/>/g, '⟨•$1⟩');

/** The text of the field with its markers. */
export const fromField = value =>
  value.replace(/⟨(\/?)(\d+)⟩/g, '<$1g$2>').replace(/⟨•(\d+)⟩/g, '<x$1/>');

/** Whether a text carries formatting that has to be kept. */
export const hasMarks = text => toField(text) !== text;

/** Whether the field still holds every sign of the original, once and in pairs. */
export const keepsMarks = (source, value) => sameMarkers(source, fromField(value));
