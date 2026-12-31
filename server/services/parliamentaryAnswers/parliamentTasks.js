// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The two slow parts of the parliament actions: splitting an inquiry and
 * checking a draft. They run in a thread (`parliamentThread.js`), so nothing
 * here reads configuration or reaches out.
 *
 * @module services/parliamentaryAnswers/parliamentTasks
 */
import { checkDraft } from './checkDraft.js';
import { parseDraft } from './draftText.js';
import { queriesOf } from './searchQueries.js';
import { splitInquiry } from './splitInquiry.js';

/** The longest inquiry that is split. */
const MAX_INQUIRY_CHARS = 600_000;

/** The most questions of one inquiry; the workflow goes through as many. */
export const MAX_QUESTIONS = 200;

/** The longest question that is drafted; a longer one is an annex the split took along. */
const MAX_QUESTION_CHARS = 8000;

export function actionError(code, message) {
  return Object.assign(new Error(message), { code });
}

const today = () => new Date().toISOString().slice(0, 10);

/** The text of the uploaded files, or of a pasted inquiry. */
function inquiryText(value) {
  const list = Array.isArray(value) ? value : [value];
  return list
    .map(entry => (typeof entry === 'string' ? entry : (entry?.text ?? entry?.content)))
    .filter(text => typeof text === 'string' && text.trim())
    .join('\n');
}

function split({ files, text }) {
  const raw = [inquiryText(files), inquiryText(text)].filter(Boolean).join('\n');
  if (!raw) {
    throw actionError('STEP_INPUT_MISSING', 'The inquiry has no readable text');
  }
  if (raw.length > MAX_INQUIRY_CHARS) {
    throw actionError(
      'STEP_INPUT_INVALID',
      'The inquiry is too long. Upload one inquiry at a time'
    );
  }
  const inquiry = splitInquiry(raw);
  if (inquiry.questions.length === 0) {
    throw actionError('STEP_INPUT_INVALID', 'No question was found in the inquiry');
  }
  if (inquiry.questions.length > MAX_QUESTIONS) {
    throw actionError(
      'STEP_INPUT_INVALID',
      `The inquiry has ${inquiry.questions.length} questions, at most ${MAX_QUESTIONS} can be drafted at once`
    );
  }
  const cut = inquiry.questions.filter(({ text }) => text.length > MAX_QUESTION_CHARS);
  return {
    title: inquiry.title || '',
    intro: (inquiry.intro || '').slice(0, 1500),
    warnings: [
      ...inquiry.warnings,
      ...cut.map(
        ({ n }) =>
          `Frage ${n} ist sehr lang. Nur die ersten ${MAX_QUESTION_CHARS} Zeichen wurden berücksichtigt.`
      )
    ],
    today: today(),
    questions: inquiry.questions.map(({ n, text }, index) => {
      const question = text.slice(0, MAX_QUESTION_CHARS);
      return { key: index + 1, n, text: question, queries: queriesOf(question, inquiry.title) };
    })
  };
}

/** The sentences the check refused, as the model reads them for its second try. */
function objectionsOf(checked) {
  return checked.sentences.flatMap((sentence, index) =>
    sentence.problems
      .filter(problem => problem.level === 'error')
      .map(problem => `- Satz ${index + 1} („${sentence.text.slice(0, 90)}“): ${problem.msg}`)
  );
}

function check({ draft, prepared, inquiry, before }) {
  const { question, sources, unreadable } = prepared;
  let checked;
  try {
    checked = checkDraft(parseDraft(draft), sources, {
      question,
      today: inquiry.today,
      title: inquiry.title,
      intro: inquiry.intro
    });
  } catch (error) {
    if (error.code !== 'DRAFT_UNREADABLE') throw error;
    if (before) return { ...before, done: true };
    throw actionError('STEP_OUTPUT_INVALID', 'The model did not answer with a readable draft');
  }
  const { stats, status, sentences, ministry, conflicts } = checked;
  const result = {
    key: question.key,
    checked: { status, sentences, ministry, conflicts },
    sources: sources.map(({ araw: _araw, q: _q, ...source }) => source),
    unreadable,
    score: stats.score,
    draft: String(draft),
    objections: objectionsOf(checked).join('\n'),
    done: !stats.repairable
  };
  // The second try counts only when it is better than the first.
  return before && before.score >= result.score ? { ...before, done: true } : result;
}

export const PARLIAMENT_TASKS = Object.freeze({ split, check });
