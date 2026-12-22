// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The review step and the add of the iFinder browser (plan 5.2 S6c; UX
 * 4.9–4.12; frontend.md 1.7, 1.8, 1.11, 1.14):
 *
 * - `review/outcome.js`: the server's batch answer as the outcome the review
 *   shows ("9 of 12 added. 3 could not be added." with a reason per row);
 * - `review/checks.js`: room, documents the project holds already, sharing;
 *   the fast path (Ctrl+Enter for 1–3 documents without a warning);
 * - `destinations/projectDestination.js`: the project and the smart collection
 *   as a destination, for the project page (E5) and the admin editor (E6);
 * - the browser with a destination that adds: the review heading takes focus,
 *   groups by profile, shows "14 + 12 of 50" and "Add 12 documents"; a partial
 *   add offers "Retry failed (3)", which sends exactly those; a full add calls
 *   `onAdded` with the items Undo removes; Ctrl+Enter adds at once.
 *
 * The browser talks to the shared API mock (tests/unit/client/helpers), which
 * answers from the S6a fixtures; the batch add is E5 (`addProjectItems`).
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  openExternalUrl: jest.fn(() => true)
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const { loadFixture, problemError } = require('./helpers/ifinderBrowserApiMock');
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const IFinderReview =
  require('../../../client/src/features/ifinder-browser/components/review/IFinderReview').default;
const ProjectUsageBar =
  require('../../../client/src/features/projects/components/ProjectUsageBar').default;
const {
  REASON_KEYS,
  batchItemsOf,
  mergeOutcomes,
  outcomeOf,
  reasonOf
} = require('../../../client/src/features/ifinder-browser/review/outcome');
const {
  canAddWithoutReview,
  groupByProfile,
  reviewChecksOf
} = require('../../../client/src/features/ifinder-browser/review/checks');
const {
  addSkippingUnreadable,
  buildProjectDestination
} = require('../../../client/src/features/ifinder-browser/destinations/projectDestination');
const { noticeKindOf } = require('../../../client/src/features/ifinder-browser/errorStates');
const { selectionKey } = require('../../../client/src/features/ifinder-browser/selectionStorage');

const PAGE1 = loadFixture('search-page1');
/** The hits of page 1 that can be selected for `prj_1` (hit 0 is in the project). */
const SELECTABLE = PAGE1.items.slice(1);
const ids = hits => hits.map(hit => hit.documentId);

/** A selection entry as `useSelection` keeps one. */
const entryOf = (hit, profile = 'contracts') => ({
  documentId: hit.documentId,
  profile,
  title: hit.title,
  fileName: hit.fileName ?? null,
  fileType: hit.fileType,
  sizeBytes: hit.sizeBytes ?? null,
  path: hit.path ?? []
});

// --- outcome --------------------------------------------------------------------

describe('review/outcome: the batch answer as the outcome the review shows', () => {
  test.each([
    ['QUOTA_FILES', 'QUOTA'],
    ['QUOTA_COLLECTION_DOCUMENTS', 'QUOTA'],
    ['NOT_FOUND', 'NOT_FOUND'],
    ['DOCUMENT_NOT_READABLE', 'FORBIDDEN'],
    ['IFINDER_FORBIDDEN', 'FORBIDDEN'],
    ['INTEGRATION_SCOPE_NOT_ALLOWED', 'PROFILE'],
    ['UPSTREAM_ERROR', 'UPSTREAM'],
    ['TIMEOUT', 'UPSTREAM'],
    ['IFINDER_WRITE_FAILED', 'UPSTREAM'],
    ['COLLECTION_BUSY', 'BUSY'],
    ['SOMETHING_NEW', 'other'],
    ['toString', 'other'],
    ['__proto__', 'other'],
    [undefined, 'other']
  ])('Given skipped code %p, then the reason is %s', (code, reason) => {
    expect(reasonOf(code)).toBe(reason);
    expect(REASON_KEYS[reasonOf(code)]).toBe(`ifinderBrowser.outcome.reason.${reason}`);
  });

  test('Given the batch-partial fixture for five sent documents, then 3 are in (2 added, 1 already a member) and 2 failed with their reasons', () => {
    const answer = loadFixture('batch-partial');
    const sent = [
      ...answer.added,
      ...answer.alreadyMember,
      ...answer.skipped.map(entry => entry.documentId)
    ].map(documentId => ({ documentId, profile: 'contracts' }));
    const outcome = outcomeOf(answer, sent);
    expect(outcome.total).toBe(5);
    expect(outcome.added).toEqual(answer.added);
    expect(outcome.succeeded).toEqual([...answer.added, ...answer.alreadyMember]);
    expect(outcome.failed).toEqual([
      { documentId: answer.skipped[0].documentId, reason: 'QUOTA' },
      { documentId: answer.skipped[1].documentId, reason: 'NOT_FOUND' }
    ]);
    // The answer lists the stored item of the member too (ProjectService.addItems);
    // the outcome keeps the items of `added` only, which are what Undo removes.
    expect(answer.items.map(item => item.ref.documentId)).toContain(answer.alreadyMember[0]);
    expect(outcome.items.map(item => item.ref.documentId)).toEqual(answer.added);
  });

  test('Given an answer whose items include a document the project held before, then that item is not in the outcome (Undo leaves it alone)', () => {
    const outcome = outcomeOf(
      {
        items: [
          { id: 'itm_new', ref: { documentId: 'a' } },
          { id: 'itm_old', ref: { documentId: 'b' } }
        ],
        added: ['a'],
        alreadyMember: ['b'],
        skipped: []
      },
      [{ documentId: 'a' }, { documentId: 'b' }]
    );
    expect(outcome.items).toEqual([{ id: 'itm_new', ref: { documentId: 'a' } }]);
    expect(outcome.succeeded).toEqual(['a', 'b']);
  });

  test('Given only documents the project held before, then nothing was created: no items, nothing to undo', () => {
    const outcome = outcomeOf(
      {
        items: [{ id: 'itm_old', ref: { documentId: 'b' } }],
        added: [],
        alreadyMember: ['b'],
        skipped: []
      },
      [{ documentId: 'b' }]
    );
    expect(outcome.items).toEqual([]);
    expect(outcome.failed).toEqual([]);
  });

  test('Given a sent document the answer names nowhere, then it failed for "other"', () => {
    const outcome = outcomeOf({ items: [], added: ['a'], alreadyMember: [], skipped: [] }, [
      { documentId: 'a' },
      { documentId: 'b' }
    ]);
    expect(outcome.failed).toEqual([{ documentId: 'b', reason: 'other' }]);
  });

  test('Given a retry, then the total stays the first one, successes add up and the failures are the latest', () => {
    const first = outcomeOf(
      {
        items: [{ id: 'i1', ref: { documentId: 'a' } }],
        added: ['a'],
        alreadyMember: [],
        skipped: [
          { documentId: 'b', code: 'UPSTREAM_ERROR' },
          { documentId: 'c', code: 'NOT_FOUND' }
        ]
      },
      [{ documentId: 'a' }, { documentId: 'b' }, { documentId: 'c' }]
    );
    const second = outcomeOf(
      {
        items: [{ id: 'i2', ref: { documentId: 'b' } }],
        added: ['b'],
        alreadyMember: [],
        skipped: [{ documentId: 'c', code: 'NOT_FOUND' }]
      },
      [{ documentId: 'b' }, { documentId: 'c' }]
    );
    const merged = mergeOutcomes(first, second);
    expect(merged.total).toBe(3);
    expect(merged.succeeded).toEqual(['a', 'b']);
    expect(merged.items.map(item => item.id)).toEqual(['i1', 'i2']);
    expect(merged.failed).toEqual([{ documentId: 'c', reason: 'NOT_FOUND' }]);
  });

  test('Given entries, then the batch items carry the profile for a project and none for a smart collection', () => {
    const entries = [
      { documentId: 'a', profile: 'contracts' },
      { documentId: 'b', profile: null }
    ];
    expect(batchItemsOf(entries)).toEqual([
      { kind: 'ifinder-document', ref: { documentId: 'a', searchProfile: 'contracts' } },
      { kind: 'ifinder-document', ref: { documentId: 'b' } }
    ]);
    expect(batchItemsOf(entries, { withProfile: false })).toEqual([
      { kind: 'ifinder-document', ref: { documentId: 'a' } },
      { kind: 'ifinder-document', ref: { documentId: 'b' } }
    ]);
  });

  test('Given selected ids with spaces and query syntax, then the batch items send each id as it is', () => {
    // iFinder ids may hold spaces (Confluence Data Center, custom ids of the Indexing API); an
    // id with a space cut off names another document. The server quotes and escapes the id.
    // (Until S6c this was pinned on the document picker's request builder.)
    const ids = [' doc 1 ', 'a"||*:*||"b', 'Page (draft)\\'];
    expect(batchItemsOf(ids.map(documentId => ({ documentId })))).toEqual(
      ids.map(documentId => ({ kind: 'ifinder-document', ref: { documentId } }))
    );
  });

  test('Given a collection that is full as a whole (413), then the review shows "no room"', () => {
    expect(noticeKindOf({ code: 'QUOTA_COLLECTION_DOCUMENTS', status: 413 })).toBe('noRoom');
    expect(noticeKindOf({ code: 'QUOTA_FILES', status: 413 })).toBe('noRoom');
  });
});

// --- checks ---------------------------------------------------------------------

describe('review/checks: what the review warns about, and the fast path', () => {
  const destination = (overrides = {}) => ({
    room: { used: 14, limit: 50, remaining: 36 },
    existingDocumentIds: new Set(),
    sharing: null,
    ...overrides
  });
  const entries = count => SELECTABLE.slice(0, count).map(hit => entryOf(hit));

  test('Given 12 entries and room for 36, then all are addable and nothing warns', () => {
    const checks = reviewChecksOf(entries(12), destination());
    expect(checks.addable).toHaveLength(12);
    expect(checks.over).toBe(0);
    expect(checks.warnings).toEqual([]);
  });

  test('Given 12 entries and room for 9, then 3 are over: "Remove last 3"', () => {
    const checks = reviewChecksOf(
      entries(12),
      destination({ room: { used: 41, limit: 50, remaining: 9 } })
    );
    expect(checks.roomLeft).toBe(9);
    expect(checks.over).toBe(3);
    expect(checks.warnings).toContain('over');
  });

  test('Given an entry the project links already, then it is left out and said so', () => {
    const list = entries(3);
    const checks = reviewChecksOf(
      list,
      destination({ existingDocumentIds: new Set([list[1].documentId]) })
    );
    expect(checks.duplicates.map(entry => entry.documentId)).toEqual([list[1].documentId]);
    expect(checks.addable).toHaveLength(2);
    expect(checks.warnings).toEqual(['duplicates']);
  });

  test('Given a shared project, then the sharing notice is a warning', () => {
    const checks = reviewChecksOf(entries(2), destination({ sharing: { members: 4 } }));
    expect(checks.sharingMembers).toBe(4);
    expect(checks.warnings).toEqual(['sharing']);
  });

  test('Given 1–3 entries without a warning, then they are added at once; 4, none or a warning open the review', () => {
    expect(canAddWithoutReview(entries(1), destination())).toBe(true);
    expect(canAddWithoutReview(entries(3), destination())).toBe(true);
    expect(canAddWithoutReview(entries(4), destination())).toBe(false);
    expect(canAddWithoutReview([], destination())).toBe(false);
    expect(canAddWithoutReview(entries(2), destination({ sharing: { members: 2 } }))).toBe(false);
    expect(
      canAddWithoutReview(entries(2), destination({ room: { used: 50, limit: 50, remaining: 1 } }))
    ).toBe(false);
  });

  test('Given entries from two profiles, then they are grouped by profile in the order first seen', () => {
    const groups = groupByProfile([
      entryOf(SELECTABLE[0], 'contracts'),
      entryOf(SELECTABLE[1], 'offers'),
      entryOf(SELECTABLE[2], 'contracts')
    ]);
    expect(groups.map(group => [group.profile, group.entries.length])).toEqual([
      ['contracts', 2],
      ['offers', 1]
    ]);
  });
});

// --- destination adapters ---------------------------------------------------------

describe('destinations/projectDestination', () => {
  const PROJECT = {
    id: 'prj_1',
    name: { en: 'Contracts', de: 'Verträge' },
    usage: { items: 14, weight: 14 },
    members: [{ id: 'u1' }, { id: 'u2' }],
    items: [
      { id: 'i1', kind: 'ifinder-document', ref: { documentId: 'doc-1' } },
      { id: 'i2', kind: 'url', ref: { url: 'https://example.com' } }
    ]
  };
  const CONFIG = { limits: { maxFiles: 50 } };

  test('Given a project on the project page, then it adds through E5 with the profile and stores the selection under project:<id>', async () => {
    const addItems = jest
      .fn()
      .mockResolvedValue({ items: [], added: [], alreadyMember: [], skipped: [] });
    const destination = buildProjectDestination({
      project: PROJECT,
      config: CONFIG,
      addItems,
      language: 'de'
    });
    expect(destination).toMatchObject({
      kind: 'project',
      key: 'project:prj_1',
      projectId: 'prj_1',
      room: { used: 14, limit: 50, remaining: 36 },
      modes: ['documents'],
      name: 'Verträge',
      sharing: { members: 2 }
    });
    expect([...destination.existingDocumentIds]).toEqual(['doc-1']);
    const signal = new AbortController().signal;
    await destination.add([{ documentId: 'doc-9', profile: 'contracts' }], { signal });
    expect(addItems).toHaveBeenCalledWith(
      'prj_1',
      [{ kind: 'ifinder-document', ref: { documentId: 'doc-9', searchProfile: 'contracts' } }],
      { signal }
    );
  });

  test('Given the admin editor, then the selection is stored under adminProject:<id>, apart from the project page', () => {
    const destination = buildProjectDestination({
      project: PROJECT,
      config: CONFIG,
      addItems: jest.fn(),
      admin: true
    });
    expect(destination.key).toBe('adminProject:prj_1');
  });

  test("Given a smart collection, then it is a collection with iFinder's cap and adds ids without a profile", async () => {
    const addItems = jest.fn().mockResolvedValue({});
    const collection = {
      id: 'ifc_00000000-0000-4000-8000-000000000001',
      tier: 'ifinder',
      source: { type: 'smart-collection' },
      name: 'Leases',
      usage: { items: 2, weight: 2 },
      items: []
    };
    const destination = buildProjectDestination({
      project: collection,
      config: { ifinder: { maxDocuments: 200 } },
      addItems
    });
    expect(destination).toMatchObject({
      kind: 'collection',
      modes: ['collection'],
      room: { used: 2, limit: 200, remaining: 198 },
      sharing: null
    });
    await destination.add([{ documentId: 'doc-9', profile: 'offers' }]);
    expect(addItems.mock.calls[0][1]).toEqual([
      { kind: 'ifinder-document', ref: { documentId: 'doc-9' } }
    ]);
  });

  describe('a smart collection refuses a batch with a document the user cannot read (403 DOCUMENT_NOT_READABLE)', () => {
    const unreadable = 'sharepoint-vertrieb:ae3677d2-dbd9-20b1-92f8-6748906172be';
    const readable = 'sharepoint-einkauf:8798f082-5bac-dd3c-d061-14840e95b866';
    const COLLECTION = {
      id: 'ifc_00000000-0000-4000-8000-000000000001',
      tier: 'ifinder',
      source: { type: 'smart-collection' },
      name: 'Leases',
      usage: { items: 0, weight: 0 },
      items: []
    };
    const build = (addItems, project = COLLECTION) =>
      buildProjectDestination({ project, config: { ifinder: { maxDocuments: 200 } }, addItems });

    test('Given 2 sent and 1 unreadable, then the other is sent again and the answer skips the unreadable one with that code', async () => {
      const item = { id: 'itm_ok', ref: { documentId: readable } };
      const addItems = jest
        .fn()
        .mockRejectedValueOnce(problemError('document-not-readable'))
        .mockResolvedValueOnce({
          items: [item],
          added: [readable],
          alreadyMember: [],
          skipped: []
        });
      const answer = await build(addItems).add([
        { documentId: readable },
        { documentId: unreadable }
      ]);
      expect(addItems).toHaveBeenCalledTimes(2);
      expect(addItems.mock.calls[1][1]).toEqual([
        { kind: 'ifinder-document', ref: { documentId: readable } }
      ]);
      expect(answer).toEqual({
        items: [item],
        added: [readable],
        alreadyMember: [],
        skipped: [{ documentId: unreadable, code: 'DOCUMENT_NOT_READABLE' }]
      });
      const outcome = outcomeOf(answer, [{ documentId: readable }, { documentId: unreadable }]);
      expect(outcome.failed).toEqual([{ documentId: unreadable, reason: 'FORBIDDEN' }]);
    });

    test('Given only unreadable documents, then nothing is sent again and every one is skipped', async () => {
      const addItems = jest.fn().mockRejectedValueOnce(problemError('document-not-readable'));
      const answer = await build(addItems).add([{ documentId: unreadable }]);
      expect(addItems).toHaveBeenCalledTimes(1);
      expect(answer).toEqual({
        items: [],
        added: [],
        alreadyMember: [],
        skipped: [{ documentId: unreadable, code: 'DOCUMENT_NOT_READABLE' }]
      });
    });

    test('Given a refusal that names none of the documents sent, then it is thrown as it came', async () => {
      const refusal = problemError('document-not-readable');
      const addItems = jest.fn().mockRejectedValueOnce(refusal);
      await expect(build(addItems).add([{ documentId: readable }])).rejects.toBe(refusal);
      expect(addItems).toHaveBeenCalledTimes(1);
    });

    test('Given a refusal on every round, then it stops after a few rounds and throws', async () => {
      const send = jest.fn(list =>
        Promise.reject({
          response: {
            status: 403,
            data: {
              type: 'urn:ihub:problem:DOCUMENT_NOT_READABLE',
              title: 'The document cannot be read.',
              status: 403,
              detail: 'x',
              code: 'DOCUMENT_NOT_READABLE',
              details: { documentIds: [list[0].documentId] }
            }
          }
        })
      );
      const entries = Array.from({ length: 10 }, (_, index) => ({ documentId: `doc-${index}` }));
      await expect(addSkippingUnreadable(send, entries)).rejects.toBeDefined();
      expect(send).toHaveBeenCalledTimes(4);
    });

    test('Given a project (not a collection), then a 403 is not taken apart: it is thrown', async () => {
      const refusal = problemError('document-not-readable');
      const addItems = jest.fn().mockRejectedValueOnce(refusal);
      const project = { id: 'prj_1', name: 'P', usage: { items: 0, weight: 0 }, items: [] };
      await expect(
        build(addItems, project).add([{ documentId: unreadable, profile: 'contracts' }])
      ).rejects.toBe(refusal);
      expect(addItems).toHaveBeenCalledTimes(1);
    });

    test.each([
      ['collection-busy', 'collectionBusy', true],
      ['document-not-readable', 'notReadable', false],
      ['ifinder-write-failed', 'unavailable', true]
    ])(
      'Given %s as a whole-batch failure, then the notice is %s (Try again: %s)',
      (name, kind, retry) => {
        const { NOTICES } = require('../../../client/src/features/ifinder-browser/errorStates');
        const { browserErrorOf } = require('../../../client/src/features/ifinder-browser/contract');
        const error = browserErrorOf(problemError(name));
        expect(noticeKindOf(error)).toBe(kind);
        expect(Boolean(NOTICES[kind].retry)).toBe(retry);
      }
    );

    test('Given the refusal, then browserErrorOf keeps its documentIds', () => {
      const { browserErrorOf } = require('../../../client/src/features/ifinder-browser/contract');
      expect(browserErrorOf(problemError('document-not-readable')).details).toEqual({
        documentIds: [unreadable]
      });
    });
  });

  test('Given no limit, then the room is what a project takes from iFinder; given no batch call, then it refuses to build', () => {
    const destination = buildProjectDestination({
      project: { ...PROJECT, members: [] },
      config: {},
      addItems: jest.fn()
    });
    expect(destination.room).toMatchObject({ limit: 200, used: 1, remaining: 199 });
    expect(destination.sharing).toBeNull();
    expect(() => buildProjectDestination({ project: PROJECT, config: CONFIG })).toThrow(TypeError);
  });
});

// --- the review component ---------------------------------------------------------

describe('IFinderReview', () => {
  const PROFILE_NAMES = {
    contracts: 'Verträge (SharePoint)',
    offers: 'Angebote & Ausschreibungen'
  };
  const project = { id: 'prj_1', usage: { items: 14, weight: 14 }, items: [] };
  const config = { limits: { maxFiles: 50 } };

  function renderReview(props = {}) {
    const destination = {
      kind: 'project',
      room: { used: 14, limit: 50, remaining: 36 },
      existingDocumentIds: new Set(),
      sharing: null,
      ...props.destination
    };
    const entries = props.entries ?? [
      ...SELECTABLE.slice(0, 8).map(hit => entryOf(hit, 'contracts')),
      ...SELECTABLE.slice(8, 12).map(hit => entryOf(hit, 'offers'))
    ];
    const handlers = {
      onBack: jest.fn(),
      onSubmit: jest.fn(),
      onRetry: jest.fn(),
      onRemove: jest.fn(),
      onRemoveMany: jest.fn(),
      onRetryFailed: jest.fn(),
      onRemoveFailed: jest.fn(),
      onDone: jest.fn()
    };
    render(
      <IFinderReview
        destination={destination}
        entries={entries}
        profileNameOf={id => PROFILE_NAMES[id] ?? id}
        adding={{ busy: false, outcome: null, error: null, ...props.adding }}
        renderUsage={pending => (
          <ProjectUsageBar project={project} config={config} pending={pending} />
        )}
        {...handlers}
      />
    );
    return { handlers, entries };
  }

  test('Given 12 documents from two profiles, then the heading has focus, they are grouped by profile, the meter says "14 + 12 of 50" and the button "Add 12 documents"', () => {
    const { handlers, entries } = renderReview();
    const heading = screen.getByRole('heading', { name: '12 documents selected' });
    expect(heading).toHaveFocus();
    expect(
      screen.getByText('From 2 profiles: Verträge (SharePoint), Angebote & Ausschreibungen')
    ).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 4 }).map(group => group.textContent)).toEqual([
      expect.stringContaining('Verträge (SharePoint)'),
      expect.stringContaining('Angebote')
    ]);
    expect(screen.getByTestId('ifinder-review-usage')).toHaveTextContent('14 + 12 of 50');
    fireEvent.click(screen.getByRole('button', { name: 'Add 12 documents' }));
    expect(handlers.onSubmit).toHaveBeenCalledWith(entries);
  });

  test('Given more documents than fit, then "Only 9 more fit" and "Remove last 3" removes exactly the last three; adding waits', () => {
    const { handlers, entries } = renderReview({
      destination: { room: { used: 41, limit: 50, remaining: 9 } }
    });
    expect(
      screen.getByText('Only 9 more fit in this project. You selected 12.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add 12 documents' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove last 3' }));
    expect(handlers.onRemoveMany).toHaveBeenCalledWith(ids(entries.slice(9)));
  });

  test("Given a shared project, then the review says iFinder checks every member's rights", () => {
    renderReview({ destination: { sharing: { members: 4 } } });
    expect(screen.getByText(/^Shared with 4 members\. iFinder checks access/)).toBeInTheDocument();
  });

  test('Given a smart collection, then only "Add to this collection" is offered', () => {
    const { handlers, entries } = renderReview({
      destination: { kind: 'collection', name: 'Leases' }
    });
    expect(screen.getByText('Add to this collection')).toBeInTheDocument();
    expect(screen.getByText(/smart collection "Leases"/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add 12 documents$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add to this collection (12)' }));
    expect(handlers.onSubmit).toHaveBeenCalledWith(entries);
  });

  test('Given a partial outcome, then "9 of 12 added. 3 could not be added." has focus, each row says why, and the actions are offered', () => {
    const failed = SELECTABLE.slice(9, 12).map(hit => entryOf(hit));
    const { handlers } = renderReview({
      entries: failed,
      adding: {
        outcome: {
          total: 12,
          added: ids(SELECTABLE.slice(0, 9)),
          succeeded: ids(SELECTABLE.slice(0, 9)),
          items: [],
          failed: [
            { documentId: failed[0].documentId, reason: 'QUOTA' },
            { documentId: failed[1].documentId, reason: 'NOT_FOUND' },
            { documentId: failed[2].documentId, reason: 'FORBIDDEN' }
          ]
        }
      }
    });
    const summary = screen.getByRole('heading', {
      name: '9 of 12 added. 3 could not be added.'
    });
    expect(summary).toHaveFocus();
    const rows = within(screen.getByTestId('ifinder-add-outcome')).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    [
      'The project is full.',
      'This document no longer exists in iFinder.',
      'You can no longer open this document.'
    ].forEach((reason, index) => {
      expect(rows[index]).toHaveTextContent(failed[index].title);
      expect(rows[index]).toHaveTextContent(reason);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed (3)' }));
    expect(handlers.onRetryFailed).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove failed from selection' }));
    expect(handlers.onRemoveFailed).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
  });

  test('Given the whole add failed, then the notice offers Try again and the selection stays listed', () => {
    const { handlers } = renderReview({
      adding: { error: { code: 'SERVICE_UNAVAILABLE', status: 503 } }
    });
    expect(screen.getByText("iFinder can't be reached right now")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Add 12 documents' })).toBeEnabled();
  });

  test('Given a selected document the project holds already, when the add is pressed, then it leaves the selection and only the others are sent', () => {
    const entries = SELECTABLE.slice(0, 3).map(hit => entryOf(hit));
    const { handlers } = renderReview({
      entries,
      destination: { existingDocumentIds: new Set([entries[1].documentId]) }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 documents' }));
    expect(handlers.onRemoveMany).toHaveBeenCalledWith([entries[1].documentId]);
    expect(handlers.onSubmit).toHaveBeenCalledWith([entries[0], entries[2]]);
  });

  test('Given "Retry failed" failed as a whole, then its notice shows above the outcome and Try again is offered', () => {
    const failed = SELECTABLE.slice(9, 12).map(hit => entryOf(hit));
    const { handlers } = renderReview({
      entries: failed,
      adding: {
        error: { code: 'SERVICE_UNAVAILABLE', status: 503 },
        outcome: {
          total: 12,
          added: ids(SELECTABLE.slice(0, 9)),
          succeeded: ids(SELECTABLE.slice(0, 9)),
          items: [],
          failed: failed.map(entry => ({ documentId: entry.documentId, reason: 'UPSTREAM' }))
        }
      }
    });
    expect(screen.getByText("iFinder can't be reached right now")).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '9 of 12 added. 3 could not be added.' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });

  test('Given Escape, then the review goes back to the search', () => {
    const { handlers } = renderReview();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });

  test('Given an add that runs, then Escape and "Back to search" do nothing and the add button waits', () => {
    const { handlers } = renderReview({ adding: { busy: true } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(handlers.onBack).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Back to search' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add 12 documents' })).toBeDisabled();
  });
});

// --- the browser with a destination that adds -----------------------------------------

describe('the browser adds to its destination (S6c)', () => {
  const PROJECT = { id: 'prj_1', name: 'Contracts', usage: { items: 14, weight: 14 }, items: [] };
  const CONFIG = { limits: { maxFiles: 50 } };

  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };
  const options = () =>
    screen.getAllByRole('option').filter(option => option.closest('[aria-multiselectable]'));
  const resultList = () =>
    screen.getAllByRole('listbox').find(list => list.getAttribute('aria-multiselectable'));
  const spoken = () => mockAnnounce.mock.calls.map(([text]) => text);

  async function renderAdding(props = {}) {
    const onAdded = jest.fn();
    const onBusyChange = jest.fn();
    const destination = buildProjectDestination({
      project: props.project ?? PROJECT,
      config: CONFIG,
      addItems: api.addProjectItems
    });
    const { unmount } = render(
      <IFinderBrowser
        destination={destination}
        userId="user-a"
        onAdded={onAdded}
        announceAdded={props.announceAdded}
        onBusyChange={onBusyChange}
        renderUsage={pending => (
          <ProjectUsageBar project={props.project ?? PROJECT} config={CONFIG} pending={pending} />
        )}
      />
    );
    await flush();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'rahmenvertrag' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    return { onAdded, onBusyChange, unmount };
  }

  /**
   * The next batch add adds every one of these documents (the mock's default
   * answer skips hit 3 of page 1 for QUOTA_FILES, as `batch-partial.json` does).
   */
  function allAddedNext(documentIds) {
    api.__control.resolveNext('addProjectItems', {
      items: documentIds.map((documentId, index) => ({
        id: `itm_all${index}`,
        ref: { documentId }
      })),
      added: documentIds,
      alreadyMember: [],
      skipped: []
    });
  }

  /** Tick hits 1..count of page 1 (hit 0 is in the project). */
  function select(count) {
    for (let index = 1; index <= count; index += 1) fireEvent.click(options()[index]);
  }

  beforeEach(() => {
    api.__control.reset();
    mockAnnounce.mockReset();
    sessionStorage.clear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('Given 12 selected, when "Review and add (12)" is pressed, then the review shows "14 + 12 of 50"; "Back to search" returns focus to "Review and add"', async () => {
    await renderAdding();
    select(12);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (12)' }));
    expect(screen.getByRole('heading', { name: '12 documents selected' })).toHaveFocus();
    expect(screen.getByTestId('ifinder-review-usage')).toHaveTextContent('14 + 12 of 50');
    expect(screen.getByRole('button', { name: 'Add 12 documents' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
    expect(screen.getByRole('button', { name: 'Review and add (12)' })).toHaveFocus();
    expect(screen.queryByTestId('ifinder-review')).toBeNull();
  });

  test('Given a partial add, then "9 of 12 added. 3 could not be added." with reasons; "Retry failed (3)" sends exactly those three, and a full retry ends the add', async () => {
    const { onAdded, onBusyChange } = await renderAdding();
    select(12);
    const chosen = SELECTABLE.slice(0, 12);
    const okIds = ids(chosen.slice(0, 9));
    const failedIds = ids(chosen.slice(9));
    api.__control.resolveNext('addProjectItems', {
      items: okIds.map((documentId, index) => ({ id: `itm_${index}`, ref: { documentId } })),
      added: okIds,
      alreadyMember: [],
      skipped: [
        { documentId: failedIds[0], code: 'UPSTREAM_ERROR' },
        { documentId: failedIds[1], code: 'NOT_FOUND' },
        { documentId: failedIds[2], code: 'TIMEOUT' }
      ]
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (12)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 12 documents' }));
    await flush();
    expect(api.addProjectItems).toHaveBeenCalledTimes(1);
    expect(api.addProjectItems.mock.calls[0][1].map(item => item.ref)).toEqual(
      chosen.map(hit => ({ documentId: hit.documentId, searchProfile: 'contracts' }))
    );
    expect(onBusyChange.mock.calls.map(([busy]) => busy)).toEqual([true, false]);
    expect(
      screen.getByRole('heading', { name: '9 of 12 added. 3 could not be added.' })
    ).toHaveFocus();
    expect(screen.getAllByText('iFinder did not answer.')).toHaveLength(2);
    expect(screen.getByText('This document no longer exists in iFinder.')).toBeInTheDocument();
    // The nine that are in left the selection; the three failed ones stay.
    expect(onAdded).not.toHaveBeenCalled();

    api.__control.resolveNext('addProjectItems', {
      items: failedIds.map((documentId, index) => ({ id: `itm_r${index}`, ref: { documentId } })),
      added: failedIds,
      alreadyMember: [],
      skipped: []
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed (3)' }));
    await flush();
    expect(api.addProjectItems.mock.calls[1][1].map(item => item.ref.documentId)).toEqual(
      failedIds
    );
    expect(onAdded).toHaveBeenCalledTimes(1);
    const outcome = onAdded.mock.calls[0][0];
    expect(outcome.total).toBe(12);
    expect(outcome.items.map(item => item.id)).toEqual([
      ...okIds.map((_, index) => `itm_${index}`),
      'itm_r0',
      'itm_r1',
      'itm_r2'
    ]);
    expect(spoken()).toContain('12 documents added.');
    // The selection is gone, in memory and in storage.
    expect(sessionStorage.getItem(selectionKey('user-a', 'project:prj_1'))).toBeNull();
    expect(screen.queryByTestId('ifinder-review')).toBeNull();
  });

  test('Given a partial add, when "Remove failed from selection" is pressed, then the add ends with what was added and the failed ones are no longer selected', async () => {
    const { onAdded } = await renderAdding();
    select(2);
    const [ok, failed] = ids(SELECTABLE.slice(0, 2));
    api.__control.resolveNext('addProjectItems', {
      items: [{ id: 'itm_ok', ref: { documentId: ok } }],
      added: [ok],
      alreadyMember: [],
      skipped: [{ documentId: failed, code: 'NOT_FOUND' }]
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 documents' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Remove failed from selection' }));
    expect(onAdded).toHaveBeenCalledWith(
      expect.objectContaining({ items: [{ id: 'itm_ok', ref: { documentId: ok } }] })
    );
    expect(screen.getByText('0 selected')).toBeInTheDocument();
  });

  test('Given the whole add fails, then the review stays with the notice, the selection is kept, and Try again sends the same documents', async () => {
    const { onAdded } = await renderAdding();
    select(4);
    api.__control.rejectNext('addProjectItems', 'service-unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (4)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 4 documents' }));
    await flush();
    expect(screen.getByText("iFinder can't be reached right now")).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '4 documents selected' })).toBeInTheDocument();
    allAddedNext(ids(SELECTABLE.slice(0, 4)));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(api.addProjectItems).toHaveBeenCalledTimes(2);
    expect(api.addProjectItems.mock.calls[1][1]).toEqual(api.addProjectItems.mock.calls[0][1]);
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  test('Given 3 selected and nothing to warn about, when Ctrl+Enter is pressed in the list, then they are added at once without the review (fast path)', async () => {
    const { onAdded } = await renderAdding();
    select(3);
    expect(screen.getByRole('button', { name: 'Add now' })).toBeInTheDocument();
    allAddedNext(ids(SELECTABLE.slice(0, 3)));
    fireEvent.keyDown(resultList(), { key: 'Enter', ctrlKey: true });
    await flush();
    expect(api.addProjectItems).toHaveBeenCalledTimes(1);
    expect(api.addProjectItems.mock.calls[0][1]).toHaveLength(3);
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ifinder-review')).toBeNull();
    // Enter with Ctrl did not open the preview as well.
    expect(screen.queryByRole('button', { name: 'Close preview' })).toBeNull();
  });

  test('Given 4 selected, when Ctrl+Enter is pressed, then the review opens instead; "Add now" is not offered', async () => {
    await renderAdding();
    select(4);
    expect(screen.queryByRole('button', { name: 'Add now' })).toBeNull();
    fireEvent.keyDown(resultList(), { key: 'Enter', metaKey: true });
    await flush();
    expect(api.addProjectItems).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '4 documents selected' })).toHaveFocus();
  });

  test('Given 2 selected in a shared project, when "Add now" is pressed, then the review opens for the sharing notice', async () => {
    await renderAdding({ project: { ...PROJECT, members: [{ id: 'u1' }, { id: 'u2' }] } });
    select(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add now' }));
    await flush();
    expect(api.addProjectItems).not.toHaveBeenCalled();
    expect(screen.getByText(/^Shared with 2 members\./)).toBeInTheDocument();
  });

  test('Given a fast add that only partly succeeds, then the review opens with the outcome', async () => {
    await renderAdding();
    select(2);
    const [ok, failed] = ids(SELECTABLE.slice(0, 2));
    api.__control.resolveNext('addProjectItems', {
      items: [{ id: 'itm_ok', ref: { documentId: ok } }],
      added: [ok],
      alreadyMember: [],
      skipped: [{ documentId: failed, code: 'IFINDER_FORBIDDEN' }]
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add now' }));
    await flush();
    expect(
      screen.getByRole('heading', { name: '1 of 2 added. 1 could not be added.' })
    ).toHaveFocus();
    expect(screen.getByText('You can no longer open this document.')).toBeInTheDocument();
  });
  /** A partial add of hits 1 and 2: the first is added, the second failed (NOT_FOUND). */
  async function partialAddOfTwo() {
    const [ok, failed] = ids(SELECTABLE.slice(0, 2));
    api.__control.resolveNext('addProjectItems', {
      items: [{ id: 'itm_ok', ref: { documentId: ok } }],
      added: [ok],
      alreadyMember: [],
      skipped: [{ documentId: failed, code: 'NOT_FOUND' }]
    });
    select(2);
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 documents' }));
    await flush();
    expect(
      screen.getByRole('heading', { name: '1 of 2 added. 1 could not be added.' })
    ).toBeInTheDocument();
    return { ok, failed };
  }

  test('Given a partial add, when "Back to search" is pressed without "Done", then what was added is reported (leaving) and the failed one stays selected', async () => {
    const { onAdded } = await renderAdding();
    const { ok } = await partialAddOfTwo();
    expect(onAdded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
    expect(onAdded).toHaveBeenCalledTimes(1);
    const [outcome, details] = onAdded.mock.calls[0];
    expect(details).toEqual({ leaving: true });
    expect(outcome.items).toEqual([{ id: 'itm_ok', ref: { documentId: ok } }]);
    expect(screen.queryByTestId('ifinder-review')).toBeNull();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    // Reported once: the review opened again starts without the old outcome.
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  test('Given a partial add, when Escape leaves the review, then what was added is reported (leaving)', async () => {
    const { onAdded } = await renderAdding();
    await partialAddOfTwo();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onAdded.mock.calls[0][1]).toEqual({ leaving: true });
  });

  test('Given a partial add, when the browser closes (another tab, the dialog), then what was added is reported (leaving)', async () => {
    const { onAdded, unmount } = await renderAdding();
    await partialAddOfTwo();
    unmount();
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onAdded.mock.calls[0][1]).toEqual({ leaving: true });
    expect(onAdded.mock.calls[0][0].added).toHaveLength(1);
  });

  test('Given a whole add that failed, when the review is left, then nothing is reported', async () => {
    const { onAdded, unmount } = await renderAdding();
    select(2);
    api.__control.rejectNext('addProjectItems', 'service-unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Review and add (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 documents' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
    unmount();
    expect(onAdded).not.toHaveBeenCalled();
  });

  test('Given "Retry failed" fails as a whole, then its notice shows above the outcome, and Try again sends the failed ones again and ends the add', async () => {
    const { onAdded } = await renderAdding();
    const { failed } = await partialAddOfTwo();
    api.__control.rejectNext('addProjectItems', 'service-unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed (1)' }));
    await flush();
    expect(screen.getByText("iFinder can't be reached right now")).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '1 of 2 added. 1 could not be added.' })
    ).toBeInTheDocument();
    allAddedNext([failed]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(api.addProjectItems.mock.calls[2][1].map(item => item.ref.documentId)).toEqual([failed]);
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onAdded.mock.calls[0]).toHaveLength(1);
    expect(onAdded.mock.calls[0][0]).toMatchObject({ total: 2, failed: [] });
    expect(onAdded.mock.calls[0][0].items).toHaveLength(2);
  });

  test('Given announceAdded is false (the page announces the add), then the browser says nothing about it', async () => {
    const { onAdded } = await renderAdding({ announceAdded: false });
    select(2);
    allAddedNext(ids(SELECTABLE.slice(0, 2)));
    fireEvent.click(screen.getByRole('button', { name: 'Add now' }));
    await flush();
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(spoken()).not.toContain('2 documents added.');
  });

  describe('a smart collection', () => {
    const COLLECTION = {
      id: 'ifc_00000000-0000-4000-8000-000000000001',
      tier: 'ifinder',
      source: { type: 'smart-collection' },
      name: 'Leases',
      usage: { items: 0, weight: 0 },
      items: []
    };

    test('Given one document the user cannot read (403), then the other is added and the row says why', async () => {
      const { onAdded } = await renderAdding({ project: COLLECTION });
      select(2);
      const [ok, unreadable] = ids(SELECTABLE.slice(0, 2));
      api.__control.rejectNext('addProjectItems', 'document-not-readable');
      allAddedNext([ok]);
      fireEvent.click(screen.getByRole('button', { name: 'Review and add (2)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add to this collection (2)' }));
      await flush();
      expect(api.addProjectItems).toHaveBeenCalledTimes(2);
      expect(api.addProjectItems.mock.calls[1][1]).toEqual([
        { kind: 'ifinder-document', ref: { documentId: ok } }
      ]);
      expect(
        screen.getByRole('heading', { name: '1 of 2 added. 1 could not be added.' })
      ).toHaveFocus();
      const rows = within(screen.getByTestId('ifinder-add-outcome')).getAllByRole('listitem');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveTextContent(SELECTABLE[1].title);
      expect(rows[0]).toHaveTextContent('You can no longer open this document.');
      expect(onAdded).not.toHaveBeenCalled();
      expect(unreadable).toBe(SELECTABLE[1].documentId);
    });

    test('Given the collection is busy (409), then the notice says so and Try again sends the same documents', async () => {
      const { onAdded } = await renderAdding({ project: COLLECTION });
      select(2);
      api.__control.rejectNext('addProjectItems', 'collection-busy');
      fireEvent.click(screen.getByRole('button', { name: 'Review and add (2)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add to this collection (2)' }));
      await flush();
      expect(
        screen.getByText('Another change to this collection is running. Try again in a moment.')
      ).toBeInTheDocument();
      allAddedNext(ids(SELECTABLE.slice(0, 2)));
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await flush();
      expect(api.addProjectItems.mock.calls[1][1]).toEqual(api.addProjectItems.mock.calls[0][1]);
      expect(onAdded).toHaveBeenCalledTimes(1);
    });
  });
});

// --- the phone filter sheet --------------------------------------------------------

describe('the filters on a phone: a bottom sheet (S6c, UX 4.13)', () => {
  const originalMatchMedia = window.matchMedia;
  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };

  beforeEach(() => {
    api.__control.reset();
    sessionStorage.clear();
    // Every width query matches: 390 px is narrow and a phone.
    window.matchMedia = query => ({
      matches: /max-width/.test(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    });
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    window.matchMedia = originalMatchMedia;
  });

  test('Given a phone, when "Filters" is pressed, then a modal sheet opens with its heading focused, and "Show N results" closes it and returns focus', async () => {
    render(
      <IFinderBrowser
        destination={buildProjectDestination({
          project: { id: 'prj_1', usage: { items: 0, weight: 0 }, items: [] },
          config: { limits: { maxFiles: 50 } },
          addItems: api.addProjectItems
        })}
        userId="user-a"
      />
    );
    await flush();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'rahmenvertrag' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    const filters = screen.getByRole('button', { name: /^Filters/ });
    expect(filters).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.queryByTestId('ifinder-filter-sheet')).toBeNull();
    fireEvent.click(filters);
    await flush();
    const sheet = screen.getByTestId('ifinder-filter-sheet');
    expect(sheet).toHaveAttribute('role', 'dialog');
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    expect(within(sheet).getByRole('heading', { name: 'Filters' })).toHaveFocus();
    // The results behind the sheet are inert while it is open.
    expect(
      screen.getByRole('searchbox', { name: 'Search documents in iFinder' }).closest('[inert]')
    ).not.toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: /^Show \d+ results?$/ }));
    expect(screen.queryByTestId('ifinder-filter-sheet')).toBeNull();
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    await flush();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('ifinder-filter-sheet')).toBeNull();
  });

  test('Given the sheet closes (Escape or "Show N results"), then "Filters" is focused only after the sheet is gone and its container is no longer inert', async () => {
    render(
      <IFinderBrowser
        destination={buildProjectDestination({
          project: { id: 'prj_1', usage: { items: 0, weight: 0 }, items: [] },
          config: { limits: { maxFiles: 50 } },
          addItems: api.addProjectItems
        })}
        userId="user-a"
      />
    );
    await flush();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'rahmenvertrag' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
    const filters = screen.getByRole('button', { name: /^Filters/ });
    // jsdom does not ignore focus() on an inert element as browsers do, so the
    // test records what the page looked like at the moment of the focus.
    const focusedWhile = [];
    filters.addEventListener('focus', () =>
      focusedWhile.push({
        sheetOpen: screen.queryByTestId('ifinder-filter-sheet') !== null,
        inert: filters.closest('[inert]') !== null
      })
    );

    for (const close of [
      () => fireEvent.keyDown(window, { key: 'Escape' }),
      sheet => fireEvent.click(within(sheet).getByRole('button', { name: /^Show \d+ results?$/ }))
    ]) {
      fireEvent.click(filters);
      await flush();
      const sheet = screen.getByTestId('ifinder-filter-sheet');
      expect(filters.closest('[inert]')).not.toBeNull();
      focusedWhile.length = 0;
      close(sheet);
      await flush();
      expect(screen.queryByTestId('ifinder-filter-sheet')).toBeNull();
      expect(filters).toHaveFocus();
      expect(focusedWhile).toEqual([{ sheetOpen: false, inert: false }]);
    }
  });
});
