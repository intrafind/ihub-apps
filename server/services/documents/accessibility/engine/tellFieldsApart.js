// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Two tables of a form can ask the same: `Bins now` and `Bins wanted`, each
 * with a column `240` and a row `every week`. Somebody who goes from field to
 * field hears no title, so the name of the field has to say it.
 *
 * @module services/documents/accessibility/engine/tellFieldsApart
 */
import { hasOwnName, isBareAnswer } from './annotationNodes.js';
import { HEADING, tidy } from './letters.js';
import { gathererOf } from './readingView.js';

/** A longer text explains something and is no title. */
const LONGEST = 100;
const LONGEST_QUESTION = 160;
const BLOCK = /^(?:P|H\d?|LBody|T[DH]|Caption)$/;

/** The fields of the plan in the order they are read, each with what stands as a title over it. */
function fieldsOf(plan, pages) {
  const gather = gathererOf(pages);
  const wordsOf = node => gather(node).text?.replace(/\s+/g, ' ').trim() || '';
  const fields = [];
  let title = '';
  let before = null;
  const visit = (node, own) => {
    const isTitle = HEADING.test(node.role);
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

/**
 * A box that is called `yes` does not say what is asked. It gets the question: the text that is
 * read before the first box of its group.
 */
function nameAnswers(plan, pages) {
  const gather = gathererOf(pages);
  let question = '';
  let text = '';
  let before = '';
  const keep = () => {
    const words = text.split(' ');
    // `yes [ ] no [ ]`: the word before a box is its own, and so is the one after the box before.
    while (words.length && isBareAnswer(words.at(-1))) words.pop();
    while (words.length && isBareAnswer(words[0])) words.shift();
    const own = words.join(' ');
    // What only says how to answer: `(kind)`, `from (date)`.
    if (!/\p{L}{3}/u.test(own.replace(/\([^)]*\)/g, ''))) return;
    const end = own.length > LONGEST_QUESTION ? own.split(/(?<=[.!?])\s+/).at(-1) : own;
    // The words behind another box are its answer, and one word is no question.
    const isOther = before && own.startsWith(before.slice(0, 12));
    const isAsking = (end.match(/\p{L}{3,}/gu) || []).length > 1;
    const isQuestion = !isOther && isAsking && end.length <= LONGEST_QUESTION;
    question = isQuestion ? end.replace(/\s*:$/, '') : '';
  };
  const visit = node => {
    if (node.role === 'Form') {
      keep();
      const { label = '' } = node;
      // `yes, (kind)` is still an answer without its question.
      const [first, ...rest] = label.split(/[\s,]+/);
      const more = rest.join(' ').replace(/\([^)]*\)/g, '');
      const isBare = isBareAnswer(first) && !/\p{L}{3}/u.test(more);
      if (isBare && question) node.label = `${label}, ${question}`;
      if (!isBare) question = '';
      before = isBare ? '' : label;
      text = '';
      return;
    }
    if (BLOCK.test(node.role)) {
      keep();
      text = '';
    }
    if (node.content?.length) {
      const own = gather({ content: node.content, children: [] }).text || '';
      text = tidy(`${text} ${own}`);
    }
    node.children?.forEach(visit);
  };
  plan.children.forEach(visit);
}

/** Fields of a page with the same name get the title over them, where that tells them apart. */
export function tellFieldsApart(plan, pages) {
  nameAnswers(plan, pages);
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
