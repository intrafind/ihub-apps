// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import { INVESTIGATION_REVIEW_LIMITS } from '../../../shared/investigationReview.js';
import InvestigationWorkspace from '../../../client/src/features/investigation/InvestigationWorkspace';
import {
  citedSpans,
  emptyReview,
  filterEvents,
  findQuote,
  groupByDay,
  pageSegments,
  reviewProgress,
  reviewReducer,
  sectionLines
} from '../../../client/src/features/investigation/logic';
import { BOX, layoutLinks } from '../../../client/src/features/investigation/linkLayout';
import { reportHtml } from '../../../client/src/features/investigation/reportHtml';

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));
beforeAll(async () => {
  global.CSS ||= {};
  global.CSS.escape ||= String;
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    parseMissingKeyHandler: key => `MISSING:${key}`
  });
});

const text = 'Heading\nThe van left at 21:40.\nIt was white.\n';
const documents = [
  {
    id: 'D01',
    title: 'Interview A',
    pages: [
      { page: 1, text },
      { page: 2, text: 'Second page' }
    ]
  },
  { id: 'D02', title: 'Interview B', pages: [{ page: 1, text: 'The van left at 22:10.' }] }
];
const s1 = { docId: 'D01', page: 1, quote: 'The van left at 21:40.', spans: [[8, 30]] };
const s2 = { docId: 'D02', page: 1, quote: 'The van left at 22:10.', spans: [[0, 22]] };
const conflict = {
  id: 'W01',
  topic: 'Departure',
  kind: 'time',
  text: 'c',
  sides: [
    { text: 'a', source: s1 },
    { text: 'b', source: s2 }
  ]
};
const result = {
  documents: [
    { id: 'D01', person: 'Ann Reed', role: 'Witness', date: '2025-01-02' },
    { id: 'D02', person: 'Ben Cole', role: 'Suspect', date: '2025-01-05' }
  ],
  events: [
    {
      id: 'E1',
      date: '2025-01-01',
      time: '21:40',
      kind: 'event',
      text: 'The van of Ann Reed left.',
      sources: [s1],
      accounts: []
    },
    {
      id: 'E2',
      date: '2025-01',
      kind: 'measure',
      text: 'A search of Mr Readman.',
      sources: [s2],
      accounts: []
    }
  ],
  contradictions: [conflict],
  entities: [{ id: 'P1', type: 'person', value: 'Ann Reed' }],
  links: [
    {
      id: 'L1',
      a: { type: 'person', value: 'Ann Reed' },
      b: { type: 'phone', value: '0171 1' },
      relation: 'uses',
      sources: [s1]
    },
    {
      id: 'L2',
      a: { type: 'person', value: 'Ms Reed' },
      b: { type: 'company', value: 'Van Ltd' },
      relation: 'owns',
      sources: [s1]
    }
  ],
  report: {
    sections: [
      {
        id: 'course',
        title: 'Course',
        sentences: [
          { id: 'R1', text: 'The van left at 21:40.', sources: [s1] },
          { id: 'R2', text: 'Two times are given.', sources: [s1, s2], conflict: 'W01' }
        ]
      },
      { id: 'conclusion', title: 'Conclusion', human: true, sentences: [] }
    ]
  }
};
const run = (...actions) =>
  actions.reduce((r, a) => reviewReducer(r, a, result, () => 'NOW'), emptyReview());

describe('review', () => {
  test('counts decisions and stamps the time once everything is checked', () => {
    const one = run({ type: 'sentence', id: 'R1', state: 'kept' });
    expect(reviewProgress(result, one)).toEqual({ done: 1, total: 2 });
    expect(one.checkedAt).toBeNull();
    const all = reviewReducer(
      one,
      { type: 'conflict', id: 'W01', state: 'notAConflict' },
      result,
      () => 'NOW'
    );
    expect(all.checkedAt).toBe('NOW');
    expect(
      reviewReducer(all, { type: 'sentence', id: 'R1', state: null }, result).checkedAt
    ).toBeNull();
  });

  test('an empty edit changes nothing', () => {
    expect(run({ type: 'sentence', id: 'R1', state: 'edited', text: '  ' }).sentences).toEqual({});
  });

  test('a removed own sentence hands its place to the one after it, and none is lost', () => {
    const add = (id, afterId) => ({ type: 'add', id, sectionId: 'course', afterId, text: id });
    const review = run(add('H1', 'R1'), add('H2', 'H1'), add('H3', 'gone'), {
      type: 'removeAdded',
      id: 'H1'
    });
    expect(sectionLines(result.report.sections[0], review).map(l => l.id)).toEqual([
      'R1',
      'H2',
      'R2',
      'H3'
    ]);
    expect(review.added.every(a => a.author === 'human')).toBe(true);
  });
});

it('lists thousands of sentences that each stand behind the last one', () => {
  const added = Array.from({ length: 5000 }, (_, i) => ({
    id: `H${i}`,
    sectionId: 'a',
    afterId: i ? `H${i - 1}` : null,
    text: 'x'
  }));
  const lines = sectionLines({ id: 'a', sentences: [] }, { added });
  expect(lines.map(l => l.id)).toEqual(added.map(a => a.id));
});

describe('places on a page', () => {
  test('finds a quote across line breaks and hyphens', () => {
    const page = 'x The ware-\nhouse was\nclosed (today).';
    const [[a, b]] = findQuote(page, 'The warehouse was closed (today).');
    expect(page.slice(a, b)).toBe('The ware-\nhouse was\nclosed (today).');
    expect(findQuote(page, 'not there')).toEqual([]);
    expect(citedSpans({ quote: 'x', spans: [[1, 2]] }, page)).toEqual([[1, 2]]);
  });

  test('joins neighbouring lines and never carries masked text', () => {
    expect(
      pageSegments('one\ntwo end', [
        [0, 3],
        [4, 7]
      ])
    ).toEqual([
      { kind: 'cited', text: 'one\ntwo' },
      { kind: 'text', text: ' end' }
    ]);
    expect(JSON.stringify(pageSegments('a secret b', [[0, 10]], [[2, 8]]))).not.toContain('secret');
  });
});

test('groups by day, marks different times and filters by whole surname', () => {
  const days = groupByDay(result.events, result.contradictions);
  expect(days.map(d => [d.date, d.timeConflicts.length])).toEqual([
    ['2025-01', 1],
    ['2025-01-01', 1]
  ]);
  expect(filterEvents(result.events, { person: 'Ann Reed' }).map(e => e.id)).toEqual(['E1']);
  expect(filterEvents(result.events, { kind: 'measure', query: 'SEARCH' }).map(e => e.id)).toEqual([
    'E2'
  ]);
});

test('the link layout is stable, merges short names and never overlaps boxes', () => {
  const g = layoutLinks(result.entities, result.links);
  expect(g).toEqual(layoutLinks(result.entities, result.links));
  expect(g.nodes.filter(n => n.type === 'person')).toHaveLength(1);
  for (const a of g.nodes)
    for (const b of g.nodes)
      if (a !== b && a.x === b.x) expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(BOX.height);
});

test('the export escapes text, leaves out removed sentences and marks unchecked ones', () => {
  const review = run(
    { type: 'sentence', id: 'R2', state: 'removed' },
    { type: 'add', id: 'H1', sectionId: 'course', text: '<b>mine</b>' }
  );
  const html = reportHtml({
    caseInfo: { title: 'T' },
    documents,
    result,
    review,
    t: mockI18n.t,
    language: 'en'
  });
  expect(html).toContain('&lt;b&gt;mine&lt;/b&gt;');
  expect(html).not.toContain('Two times are given.');
  expect(html).toContain('(not checked)');
  expect(html).toContain('Not written yet.');
  expect(html).not.toContain('MISSING');
});

test('an explanation is in the report only while the conflict is explained', () => {
  const htmlOf = state =>
    reportHtml({
      caseInfo: { title: 'T' },
      documents,
      result,
      review: run({ type: 'conflict', id: 'W01', state, note: 'Two clocks' }),
      t: mockI18n.t,
      language: 'en'
    });
  expect(htmlOf('explained')).toContain('Two clocks');
  expect(htmlOf('open')).not.toContain('Two clocks');
});

function Host({ initialView, onReview }) {
  const [review, setReview] = useState(null);
  return (
    <InvestigationWorkspace
      caseInfo={{ caseId: 'c', title: 'Case', language: 'en' }}
      {...{ documents, result, review, initialView }}
      onReviewChange={r => {
        setReview(r);
        onReview?.(r);
      }}
    />
  );
}

test('the report is checked with the keyboard and the source follows', async () => {
  const user = userEvent.setup();
  let review;
  const { container } = render(<Host initialView="report" onReview={r => (review = r)} />);
  const line = id => container.querySelector(`[data-line="${id}"]`);
  act(() => line('R1').focus());
  expect(container.querySelector('mark')).toHaveTextContent('The van left at 21:40.');
  await user.keyboard('{Enter}');
  expect(line('R2')).toHaveFocus();
  await user.keyboard('{Backspace}');
  expect(review.sentences).toEqual({ R1: { state: 'kept' }, R2: { state: 'removed' } });
  await user.keyboard('{ArrowUp}');
  expect(line('R1')).toHaveFocus();
  await user.keyboard('e');
  const field = screen.getByLabelText('Edit sentence');
  await user.clear(field);
  await user.type(field, 'New words{Control>}{Enter}{/Control}');
  expect(review.sentences.R1).toEqual({ state: 'edited', text: 'New words' });
  expect(line('R1')).toHaveFocus();
});

test('Keep leaves the words of a person, and the first wording can be typed again', async () => {
  const user = userEvent.setup();
  let review;
  const { container } = render(<Host initialView="report" onReview={r => (review = r)} />);
  const row = id => container.querySelector(`[data-line="${id}"]`).closest('li');
  const first = result.report.sections[0].sentences.find(s => s.id === 'R1').text;
  const write = async words => {
    await user.click(within(row('R1')).getByRole('button', { name: 'Edit' }));
    const field = screen.getByLabelText('Edit sentence');
    await user.clear(field);
    await user.type(field, `${words}{Control>}{Enter}{/Control}`);
  };
  await write('New words');
  await user.click(within(row('R1')).getByRole('button', { name: 'Keep' }));
  expect(review.sentences.R1).toEqual({ state: 'edited', text: 'New words' });
  await write(first);
  expect(review.sentences.R1).toEqual({ state: 'kept' });
});

test('the focus goes back to what opened the source', async () => {
  const user = userEvent.setup();
  const { container } = render(<Host initialView="report" />);
  const line = container.querySelector('[data-line="R1"]');
  await user.click(line);
  await user.click(screen.getByRole('button', { name: 'Close source' }));
  expect(line).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Close source' })).not.toBeInTheDocument();
});

test('a compound name finds its events, and email addresses stay apart', () => {
  const events = ['Anna Müller-Schmidt called.', 'Anna Müller met Mr Schmidt.'].map((words, i) => ({
    id: `E${i}`,
    text: words,
    sources: []
  }));
  expect(filterEvents(events, { person: 'Anna Müller-Schmidt' }).map(e => e.id)).toEqual(['E0']);
  const cars = ["Ann Reed's car arrived.", 'Reed’s van left.', 'Reeds grow there.'].map(
    (words, i) => ({ id: `E${i}`, text: words, sources: [] })
  );
  expect(filterEvents(cars, { person: 'Ann Reed' }).map(e => e.id)).toEqual(['E0', 'E1']);
  const email = value => ({ type: 'email', value });
  const [a, b] = [email('mr.smith@example.com'), email('smith@example.com')];
  const { edges } = layoutLinks([{ id: 'M1', ...a }], [{ id: 'L1', a, b, sources: [] }]);
  expect(edges).toHaveLength(1);
});

test('each conflict passage shows who said it in which role', () => {
  render(<Host initialView="conflicts" />);
  const list = screen.getByRole('tabpanel');
  expect(within(list).getByText(/Suspect/)).toBeInTheDocument();
  fireEvent.click(within(list).getByText('Ben Cole'));
  expect(document.querySelector('mark')).toHaveTextContent('22:10');
});

test('an explanation stays on screen when the conflict is no longer explained', async () => {
  const user = userEvent.setup();
  let review;
  render(<Host initialView="conflicts" onReview={r => (review = r)} />);
  const press = name => user.click(screen.getByRole('button', { name }));
  await press('Explained');
  await user.type(screen.getByLabelText('Your explanation'), 'Two clocks');
  // Pressed again, the decision is taken back; the text is not.
  for (const [name, state] of [
    ['Stays open', 'open'],
    ['Explained', 'explained'],
    ['Explained', null]
  ]) {
    await press(name);
    expect(review.conflicts.W01).toEqual({ state, note: 'Two clocks' });
    const isExplained = state === 'explained';
    expect(Boolean(screen.queryByText(en.investigation.conflicts.noteKept))).toBe(!isExplained);
    if (!isExplained) expect(screen.getByText('Two clocks')).toBeVisible();
  }
  expect(screen.getByText('0 of 1 decided')).toBeInTheDocument();
  await press('Explained');
  expect(screen.getByLabelText('Your explanation')).toHaveValue('Two clocks');
});

test('own sentences that were removed come back to their place, also after another tab', async () => {
  const user = userEvent.setup();
  let review;
  const { container } = render(<Host initialView="report" onReview={r => (review = r)} />);
  const line = id => container.querySelector(`[data-line="${id}"]`);
  const order = () => [...container.querySelectorAll('[data-line]')].map(l => l.textContent);
  const addAfter = async (id, words) => {
    await user.click(
      within(line(id).closest('li')).getByRole('button', { name: /after this one/ })
    );
    await user.type(screen.getByLabelText('Your sentence'), `${words}{Control>}{Enter}{/Control}`);
    return review.added.at(-1).id;
  };
  const first = await addAfter('R1', 'Mine one');
  const second = await addAfter(first, 'Mine two');
  const before = { order: order(), added: review.added };

  act(() => line(first).focus());
  await user.keyboard('{Backspace}');
  expect(line(second)).toHaveFocus();
  await user.keyboard('{Backspace}');
  expect(review.added).toEqual([]);
  expect(screen.getByText('Removed: Mine two')).toBeInTheDocument();

  await user.keyboard('u');
  expect(line(second)).toHaveFocus();
  await user.click(screen.getByRole('tab', { name: 'File' }));
  await user.click(screen.getByRole('tab', { name: 'Report' }));
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(line(first)).toHaveFocus();
  expect(order()).toEqual(before.order);
  expect(review.added).toEqual(before.added);
  expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
});

test('no field takes more than the server accepts, and a full one says so', async () => {
  const user = userEvent.setup();
  const { sentence, note, conclusion } = INVESTIGATION_REVIEW_LIMITS;
  const { container } = render(<Host initialView="report" />);
  const field = screen.getByRole('textbox', { name: 'Conclusion' });
  expect(field).toHaveAttribute('maxlength', String(conclusion));
  expect(screen.queryByText(/longest text/)).not.toBeInTheDocument();
  fireEvent.change(field, { target: { value: 'x'.repeat(conclusion) } });
  expect(screen.getByText(/longest text that can be saved: 100,000/)).toBeInTheDocument();
  act(() => container.querySelector('[data-line="R1"]').focus());
  await user.keyboard('e');
  expect(screen.getByLabelText('Edit sentence')).toHaveAttribute('maxlength', String(sentence));
  await user.click(screen.getByRole('tab', { name: 'Conflicts' }));
  await user.click(screen.getByRole('button', { name: 'Explained' }));
  expect(screen.getByLabelText('Your explanation')).toHaveAttribute('maxlength', String(note));
});
