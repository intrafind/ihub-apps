// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Business rules of the admin projects pages (#1036): link normalization,
 * the project form, the "Add item" dialog requests and tabs, list filtering
 * and the dependency list of a refused delete.
 */
import {
  buildProjectPayload,
  dependenciesFromDeleteError,
  filterProjects,
  normalizeProjectLinks,
  parseTags,
  projectDependencyHref,
  projectFormFromProject,
  setProjectLinkMode,
  toggleProjectLink,
  uploadsAreUnscanned,
  validateProjectForm,
  validateProjectId
} from '../../../client/src/features/admin/utils/projectAdmin';
import {
  buildItemDialogTabs,
  buildItemRequest,
  hasActiveItems,
  summarizeItemKinds,
  textOf,
  validateUpload
} from '../../../client/src/features/projects/utils/projectItems';

describe('project links', () => {
  test('bare string ids become links without a mode of their own and without write access', () => {
    expect(normalizeProjectLinks(['handbook', { id: 'faq', mode: 'tools', write: true }])).toEqual([
      { id: 'handbook', write: false },
      { id: 'faq', mode: 'tools', write: true }
    ]);
  });

  test('drops empty and duplicate links and drops unknown modes', () => {
    expect(
      normalizeProjectLinks(['', null, { id: 'a', mode: 'everything' }, 'a', { mode: 'context' }])
    ).toEqual([{ id: 'a', write: false }]);
    expect(normalizeProjectLinks(undefined)).toEqual([]);
  });

  test('toggling adds a link without a mode and removes an existing one', () => {
    const added = toggleProjectLink(['a'], 'b');
    expect(added).toEqual([
      { id: 'a', write: false },
      { id: 'b', write: false }
    ]);
    expect(toggleProjectLink(added, 'a')).toEqual([{ id: 'b', write: false }]);
  });

  test('changing the mode keeps the other links and the write flag', () => {
    expect(setProjectLinkMode([{ id: 'a', write: true }, 'b'], 'a', 'context')).toEqual([
      { id: 'a', mode: 'context', write: true },
      { id: 'b', write: false }
    ]);
  });

  test('the new knowledge modes are links modes, and an empty mode goes back to the default', () => {
    expect(setProjectLinkMode(['a'], 'a', 'relevant')).toEqual([
      { id: 'a', mode: 'relevant', write: false }
    ]);
    expect(setProjectLinkMode(['a'], 'a', 'pinned')).toEqual([
      { id: 'a', mode: 'pinned', write: false }
    ]);
    // An explicit `auto` stays one: it overrides the project's own default.
    expect(setProjectLinkMode(['a'], 'a', 'auto')).toEqual([
      { id: 'a', mode: 'auto', write: false }
    ]);
    expect(setProjectLinkMode([{ id: 'a', mode: 'tools' }], 'a', '')).toEqual([
      { id: 'a', write: false }
    ]);
  });
});

describe('project form', () => {
  test('validates the id only when creating', () => {
    expect(validateProjectId('')).toBe('required');
    expect(validateProjectId('has space')).toBe('invalid');
    expect(validateProjectId('prj_mine')).toBe('reserved');
    expect(validateProjectId('ifc_00000000-0000-4000-8000-000000000001')).toBe('reserved');
    expect(validateProjectId('IFC_docs')).toBe('reserved');
    // The route of the create form.
    expect(validateProjectId('new')).toBe('reserved');
    expect(validateProjectId('New')).toBe('reserved');
    expect(validateProjectId('new-hires')).toBeNull();
    expect(validateProjectId('x'.repeat(51))).toBe('tooLong');
    expect(validateProjectId('employee-handbook.v2')).toBeNull();

    const form = { id: '', name: { en: '  ' } };
    expect(validateProjectForm(form, { isNew: true })).toEqual({
      id: 'required',
      name: 'required'
    });
    expect(validateProjectForm(form, { isNew: false })).toEqual({ name: 'required' });
  });

  test('builds a body without empty languages, description or category', () => {
    expect(
      buildProjectPayload({
        id: ' handbook ',
        name: { en: 'Handbook', de: '' },
        description: { en: ' ' },
        instructions: 'Answer in German.',
        enabled: false,
        category: '',
        tags: ['hr']
      })
    ).toEqual({
      id: 'handbook',
      name: { en: 'Handbook' },
      instructions: 'Answer in German.',
      enabled: false,
      published: false,
      tags: ['hr'],
      knowledgeMode: 'auto'
    });
  });

  test('reads a project with a plain-string description into the form', () => {
    expect(
      projectFormFromProject({ id: 'a', name: { en: 'A' }, description: '', tags: ['x'] })
    ).toEqual({
      id: 'a',
      name: { en: 'A' },
      description: { en: '' },
      instructions: '',
      enabled: true,
      published: false,
      category: '',
      tags: ['x'],
      defaultAppId: '',
      knowledgeMode: 'auto'
    });
  });

  test('parses comma-separated tags without duplicates', () => {
    expect(parseTags(' hr, policies ,, hr')).toEqual(['hr', 'policies']);
  });
});

describe('items', () => {
  test('knows when an item is still being extracted', () => {
    expect(hasActiveItems([{ status: 'ready' }, { status: 'pending' }])).toBe(true);
    expect(hasActiveItems([{ status: 'extracting' }])).toBe(true);
    expect(hasActiveItems([{ status: 'ready' }, { status: 'failed' }])).toBe(false);
    // A refresh keeps the old status until the new snapshot is stored.
    expect(hasActiveItems([{ status: 'ready', refreshingAt: '2026-10-22T08:00:00Z' }])).toBe(true);
    expect(hasActiveItems([{ status: 'stale', refreshingAt: '2026-10-22T08:00:00Z' }])).toBe(true);
    expect(hasActiveItems([{ status: 'ready', refreshingAt: null }])).toBe(false);
  });

  test('summarizes the kinds, most frequent first', () => {
    expect(summarizeItemKinds([{ kind: 'url' }, { kind: 'upload' }, { kind: 'upload' }])).toEqual([
      { kind: 'upload', count: 2 },
      { kind: 'url', count: 1 }
    ]);
  });

  test('builds the JSON body of every non-upload tab', () => {
    expect(buildItemRequest('text', { name: 'Note', text: 'Hello' })).toEqual({
      body: { kind: 'upload', ref: {}, name: 'Note', pinned: false, text: 'Hello' },
      error: null
    });
    expect(buildItemRequest('url', { url: 'https://example.com/a', pinned: true }).body).toEqual({
      kind: 'url',
      ref: { url: 'https://example.com/a' },
      pinned: true
    });
    expect(buildItemRequest('page', { pageId: 'faq', language: 'de' }).body.ref).toEqual({
      pageId: 'faq',
      language: 'de'
    });
    expect(buildItemRequest('ifinder-query', { query: 'manual' }).body.ref).toEqual({
      query: 'manual'
    });
    // S6c: iFinder documents are added in one batch by the iFinder browser, not built here.
    expect(buildItemRequest('ifinder-document', { documentId: 'doc-1' })).toEqual({
      body: null,
      error: 'unsupported'
    });
  });

  test('Given a picked iFinder id with spaces and query syntax, when the request is built, then the id is sent as it is', () => {
    // iFinder ids may hold spaces (Confluence Data Center, custom ids of the Indexing API); an
    // id with a space cut off names another document. The server quotes and escapes the id.
    for (const documentId of [' doc 1 ', 'a"||*:*||"b', 'Page (draft)\\']) {
      expect(buildItemRequest('ifinder-document', { documentId }).body.ref).toEqual({
        documentId
      });
    }
    expect(buildItemRequest('ifinder-document', { documentId: '   ' }).error).toBe(
      'documentRequired'
    );
  });

  test('names an item after a title iFinder returned with several values', () => {
    // #3532: the name of a picked iFinder item was a list and `.trim()` threw. The
    // document picker is gone (S6c); a saved search takes its name the same way.
    expect(
      buildItemRequest('ifinder-query', { query: 'lease', name: ['', ' Lease ', 'Alt'] }).body
    ).toEqual({
      kind: 'ifinder-query',
      ref: { query: 'lease' },
      name: 'Lease',
      pinned: false
    });
    expect(buildItemRequest('ifinder-query', { query: 'lease', name: { a: 1 } }).body).toEqual({
      kind: 'ifinder-query',
      ref: { query: 'lease' },
      pinned: false
    });
  });

  test('textOf turns a hit field into one string', () => {
    expect(textOf('Lease')).toBe('Lease');
    expect(textOf(['', null, 'Lease', 'Alt'])).toBe('Lease');
    expect(textOf([])).toBe('');
    expect(textOf(42)).toBe('42');
    expect(textOf(null)).toBe('');
    expect(textOf(undefined)).toBe('');
    expect(textOf({ title: 'x' })).toBe('');
  });

  test('reports what is missing instead of building a body', () => {
    expect(buildItemRequest('text', { text: '  ' }).error).toBe('textRequired');
    expect(buildItemRequest('url', { url: 'ftp://example.com' }).error).toBe('urlInvalid');
    expect(buildItemRequest('page', {}).error).toBe('pageRequired');
    expect(buildItemRequest('ifinder-document', {}).error).toBe('unsupported');
    expect(buildItemRequest('ifinder-query', {}).error).toBe('queryRequired');
    expect(buildItemRequest('office365', {}).error).toBe('unsupported');
  });

  test('checks the upload size against the configured limit', () => {
    expect(validateUpload(null, null)).toBe('fileRequired');
    expect(validateUpload({ size: 20 }, { limits: { maxFileBytes: 10 } })).toBe('fileTooLarge');
    expect(validateUpload({ size: 5 }, { limits: { maxFileBytes: 10 } })).toBeNull();
  });

  test('offers enabled kinds and shows cloud kinds as coming later', () => {
    const tabs = buildItemDialogTabs(
      [
        { id: 'upload', enabled: true },
        { id: 'url', enabled: true },
        { id: 'page', enabled: false },
        { id: 'office365', enabled: true }
      ],
      { upload: { available: false } }
    );
    const byId = Object.fromEntries(tabs.map(tab => [tab.id, tab]));
    expect(byId.upload).toMatchObject({ enabled: false, reason: 'storageUnavailable' });
    expect(byId.text).toMatchObject({
      enabled: false,
      kind: 'upload',
      reason: 'storageUnavailable'
    });
    expect(byId.url).toMatchObject({ enabled: true });
    expect(byId.page).toMatchObject({ enabled: false, reason: 'disabled' });
    expect(byId.office365).toMatchObject({ enabled: false, reason: 'later' });
    expect(byId.nextcloud).toMatchObject({ enabled: false, reason: 'later' });
  });

  test('warns only when uploads are possible but not scanned', () => {
    expect(uploadsAreUnscanned({ upload: { available: true }, scan: { provider: 'none' } })).toBe(
      true
    );
    expect(uploadsAreUnscanned({ upload: { available: true }, scan: { provider: 'clamav' } })).toBe(
      false
    );
    expect(uploadsAreUnscanned({ upload: { available: false }, scan: { provider: 'none' } })).toBe(
      false
    );
  });
});

describe('list and delete', () => {
  const projects = [
    {
      id: 'hr',
      name: { en: 'HR handbook', de: 'Personalhandbuch' },
      enabled: true,
      tags: ['policy'],
      items: [{ kind: 'upload' }]
    },
    { id: 'web', name: { en: 'Website' }, enabled: false, items: [{ kind: 'url' }] }
  ];

  test('filters by text in any language, tag, status and kind', () => {
    const ids = filters => filterProjects(projects, { language: 'en', ...filters }).map(p => p.id);
    expect(ids({ search: 'personal' })).toEqual(['hr']);
    expect(ids({ search: 'policy' })).toEqual(['hr']);
    expect(ids({ status: 'disabled' })).toEqual(['web']);
    expect(ids({ kind: 'upload' })).toEqual(['hr']);
    expect(ids({})).toEqual(['hr', 'web']);
  });

  test('reads the dependencies of a refused delete', () => {
    const dependencies = [{ type: 'app', id: 'chat', name: 'Chat' }];
    expect(
      dependenciesFromDeleteError({
        response: { data: { code: 'PROJECT_IN_USE', details: { dependencies } } }
      })
    ).toEqual(dependencies);
    expect(dependenciesFromDeleteError(new Error('boom'))).toBeNull();
  });
});

describe('availability', () => {
  const {
    availabilityFlags,
    projectAvailability,
    projectIdFromName
  } = require('../../../client/src/features/admin/utils/projectAdmin');

  test('folds enabled and published into one choice; a disabled project is off', () => {
    expect(projectAvailability({})).toBe('apps');
    expect(projectAvailability({ enabled: true, published: true })).toBe('everyone');
    expect(projectAvailability({ enabled: false, published: true })).toBe('off');
    expect(projectAvailability({ enabled: false })).toBe('off');
  });

  test('maps a choice back to the stored flags', () => {
    expect(availabilityFlags('apps')).toEqual({ enabled: true, published: false });
    expect(availabilityFlags('everyone')).toEqual({ enabled: true, published: true });
    expect(availabilityFlags('off')).toEqual({ enabled: false, published: false });
  });

  test('derives a valid id from the English name, else the first filled one', () => {
    expect(projectIdFromName({ en: 'Employee Handbook 2026' })).toBe('employee-handbook-2026');
    expect(projectIdFromName({ en: '', de: 'Über uns' })).toBe('ber-uns');
    expect(projectIdFromName({ en: '' })).toBe('');
    expect(projectIdFromName({ en: 'x'.repeat(80) })).toHaveLength(50);
  });
});

describe('project dependency links', () => {
  const flags = enabled => ({ isEnabled: feature => enabled.includes(feature) });

  test('links apps, and workflows and agents only while their feature is on', () => {
    const on = flags(['workflows', 'agentFactory']);
    expect(projectDependencyHref({ type: 'app', id: 'faq bot' }, on)).toBe('/admin/apps/faq%20bot');
    expect(projectDependencyHref({ type: 'workflow', id: 'knowledge-qa' }, on)).toBe(
      '/admin/workflows/knowledge-qa'
    );
    expect(projectDependencyHref({ type: 'agent', id: 'a1' }, on)).toBe('/admin/agents/a1');

    const off = flags([]);
    expect(projectDependencyHref({ type: 'app', id: 'faq' }, off)).toBe('/admin/apps/faq');
    expect(projectDependencyHref({ type: 'workflow', id: 'knowledge-qa' }, off)).toBeNull();
    expect(projectDependencyHref({ type: 'agent', id: 'a1' }, off)).toBeNull();
    expect(projectDependencyHref({ type: 'unknown', id: 'x' }, on)).toBeNull();
  });
});
