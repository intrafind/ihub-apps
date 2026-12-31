// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two tables of a form can ask the same: `Bins now` and `Bins wanted`, each
 * with a column `240` and a row `every week`. Somebody who goes from field to
 * field hears no title, so the name of the field has to say it.
 *
 * @module services/documents/accessibility/engine/tellFieldsApart
 */
import { hasOwnName } from './annotationNodes.js';
import { gathererOf } from './readingView.js';

/** A longer text explains something and is no title. */
const LONGEST = 100;

/** The fields of the plan in the order they are read, each with what stands as a title over it. */
function fieldsOf(plan, pages) {
  const gather = gathererOf(pages);
  const wordsOf = node => gather(node).text?.replace(/\s+/g, ' ').trim() || '';
  const fields = [];
  let title = '';
  let before = null;
  const visit = (node, own) => {
    const isTitle = /^H\d?$/.test(node.role);
    if (isTitle) title = wordsOf(node);
    if (node.role === 'Form') {
      for (const { page, annotation } of node.content || [])
        if (annotation !== undefined) fields.push({ node, page, annotation, title: own || title });
    }
    for (const child of node.children || []) visit(child, own);
  };
  for (const node of plan.children) {
    // The name of a table says more than the title of the section.
    const caption = node.role === 'Table' && node.children?.find(({ role }) => role === 'Caption');
    const above = before?.role === 'Caption' ? before : null;
    visit(node, caption || above ? wordsOf(caption || above) : '');
    before = node;
  }
  return fields;
}

/** Fields of a page with the same name get the title over them, where that tells them apart. */
export function tellFieldsApart(plan, pages) {
  const isNamed = ({ page, annotation }) =>
    hasOwnName(pages[page].annotations.find(({ index }) => index === annotation) || {});
  const groups = new Map();
  for (const field of fieldsOf(plan, pages)) {
    const { label, person } = field.node;
    if (!label || person || isNamed(field)) continue;
    const key = `${field.page} ${label}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(field);
  }
  for (const fields of groups.values()) {
    if (new Set(fields.map(({ title }) => title)).size < 2) continue;
    for (const { node, title } of fields) {
      const name = title.replace(/\s*:$/, '');
      if (name && name.length <= LONGEST && !node.label.startsWith(name))
        node.label = `${name}, ${node.label}`;
    }
  }
}
