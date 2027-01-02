// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `The linked image cannot be displayed.`: an office program writes this in place of a picture it did
 * not find, and makes it as small as the place. In letters that nobody can see it is no text of the
 * page, and whoever hears it would think that a picture is missing.
 *
 * @module services/documents/accessibility/engine/missingPictures
 */
import { gathererOf } from './readingView.js';

/** Points: letters of this height are a dotted line to the eye. */
const UNSEEN = 2.5;
const MESSAGE =
  /^\W*(?:(?:das|dieses) (?:verknüpfte |angezeigte )?bild kann (?:momentan |derzeit |zurzeit )?nicht angezeigt werden|the (?:linked )?(?:image|picture) (?:cannot|can['’]?t) be displayed|(?:l['’]image (?:liée )?ne peut pas (?:être affichée|s['’]afficher))|image not found)/iu;

const sizeOf = ({ text: { fontSize, matrix } }) => fontSize * Math.hypot(matrix[2], matrix[3]);

/**
 * Takes these texts out of the plan, and notes their letters as ones that nobody sees.
 *
 * @param {Object} plan
 * @param {Object[]} pages - From `readDocument`.
 */
export function dropMissingPictures(plan, pages) {
  const gather = gathererOf(pages);
  const isMessage = node => {
    if (node.children?.length || !node.content?.length || node.role === 'Figure') return false;
    if (!MESSAGE.test(gather({ content: node.content }).text)) return false;
    return node.content.every(({ page, keys = [] }) => {
      const own = new Set(keys);
      const letters = pages[page]?.characters.filter(({ text }) => own.has(text.key)) || [];
      return letters.every(letter => sizeOf(letter) < UNSEEN);
    });
  };
  const without = nodes =>
    nodes.filter(node => {
      if (node.children) node.children = without(node.children);
      if (!isMessage(node)) return true;
      plan.unseen = [
        ...(plan.unseen || []),
        ...node.content.flatMap(({ page, keys = [] }) => keys.map(key => ({ page, key })))
      ];
      return false;
    });
  plan.children = without(plan.children);
}
