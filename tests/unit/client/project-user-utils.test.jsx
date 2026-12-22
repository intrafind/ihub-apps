// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pure rules of the user projects UI (#1036, slice 5): the shared item
 * helpers (cloud picks, dialog tabs, upload checks), the project page rules
 * (list filters, form, quotas, members, chats), the error messages of the
 * spec's codes, the provenance chip, and the text mode of the preview.
 */
import {
  buildCloudItemRequests,
  buildItemDialogTabs,
  buildUrlItemRequests,
  cloudItemRef,
  cloudProvidersForKind,
  comparableUrl,
  isItemReadable,
  projectUrls,
  remainingItemSlots,
  validateItemCount,
  validateUploads,
  visibleItemDialogTabs,
  linkSourceProjects,
  linkableItems
} from '../../../client/src/features/projects/utils/projectItems';
import {
  appsForProjectChats,
  buildCreateProjectBody,
  buildProjectChanges,
  chatPath,
  countProjectGroups,
  filterProjectList,
  isInMyProjects,
  membersToShares,
  membersWithout,
  ownMemberEntry,
  projectChatStartPath,
  projectCreation,
  projectFormFrom,
  projectListGroup,
  projectPickerSections,
  projectUsage,
  quotaState,
  reconcileProjectForm,
  resolveProjectChatApp,
  sharesToMembers,
  validateProjectForm
} from '../../../client/src/features/projects/utils/projectView';
import {
  itemErrorMessage,
  projectErrorDetails,
  projectErrorMessage
} from '../../../client/src/features/projects/utils/projectErrors';
import {
  formatSnapshotDate,
  provenanceView
} from '../../../client/src/features/projects/utils/projectProvenance';
import {
  downloadFormatFor,
  isOriginalDiscarded,
  previewFormatFor,
  splitByPassages
} from '../../../client/src/features/documentPreview/utils/textPreview';

const t = (key, defaultOrOptions, maybeOptions) => {
  const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions || {};
  const text = typeof defaultOrOptions === 'string' ? defaultOrOptions : key;
  return Object.entries(options).reduce(
    (out, [name, value]) => out.replaceAll(`{{${name}}}`, value),
    text
  );
};

/** An error as `handleApiResponse` throws it. */
const apiError = (status, data) =>
  Object.assign(new Error(data?.detail || 'failed'), {
    status,
    originalError: { response: { status, data } }
  });

describe('project items — cloud picks', () => {
  test('builds the ref each cloud kind expects', () => {
    const file = {
      id: 'f1',
      name: 'Contract.pdf',
      mimeType: 'application/pdf',
      size: 1200,
      lastModifiedDateTime: '2026-10-12T08:00:00Z',
      webUrl: 'https://sp/contract'
    };
    expect(cloudItemRef('office365', 'sp', file, { id: 'd1' })).toEqual({
      providerId: 'sp',
      fileId: 'f1',
      driveId: 'd1',
      name: 'Contract.pdf',
      mimeType: 'application/pdf',
      size: 1200,
      lastModified: '2026-10-12T08:00:00Z',
      url: 'https://sp/contract'
    });
    expect(cloudItemRef('google-drive', 'gd', { id: 'g1', name: 'a.docx' })).toEqual({
      providerId: 'gd',
      fileId: 'g1',
      name: 'a.docx'
    });
    expect(cloudItemRef('nextcloud', 'nc', { id: 'x', path: '/Docs/a.md', name: 'a.md' })).toEqual({
      providerId: 'nc',
      path: '/Docs/a.md',
      name: 'a.md'
    });
    expect(cloudItemRef('office365', '', file)).toBeNull();
    expect(cloudItemRef('jira', 'x', file)).toBeNull();
  });

  test('turns a multi-file pick into one request per file', () => {
    const requests = buildCloudItemRequests(
      'google-drive',
      'gd',
      [{ id: 'a', name: 'A.pdf' }, { id: 'b', name: 'B.pdf' }, null],
      null,
      { pinned: true }
    );
    expect(requests).toEqual([
      {
        kind: 'google-drive',
        ref: { providerId: 'gd', fileId: 'a', name: 'A.pdf' },
        name: 'A.pdf',
        pinned: true
      },
      {
        kind: 'google-drive',
        ref: { providerId: 'gd', fileId: 'b', name: 'B.pdf' },
        name: 'B.pdf',
        pinned: true
      }
    ]);
  });

  test('finds the providers of a kind by its picker descriptor or the default type', () => {
    const providers = [
      { id: 'sp', type: 'office365' },
      { id: 'gd', type: 'googledrive' }
    ];
    expect(cloudProvidersForKind(providers, 'google-drive')).toEqual([
      { id: 'gd', type: 'googledrive' }
    ]);
    expect(
      cloudProvidersForKind(providers, {
        id: 'office365',
        picker: { type: 'cloud', provider: 'office365' }
      })
    ).toEqual([{ id: 'sp', type: 'office365' }]);
    expect(cloudProvidersForKind(null, 'nextcloud')).toEqual([]);
  });
});

describe('project items — dialog tabs and uploads', () => {
  const kinds = [{ id: 'upload' }, { id: 'url' }, { id: 'office365' }];

  test('offers the cloud kinds only where the dialog has a cloud picker', () => {
    const withCloud = buildItemDialogTabs(kinds, { upload: { available: true } }, { cloud: true });
    const byId = Object.fromEntries(withCloud.map(tab => [tab.id, tab]));
    expect(byId.office365).toMatchObject({ enabled: true, reason: null });
    expect(byId['google-drive']).toMatchObject({ enabled: false, reason: 'disabled' });
    const admin = buildItemDialogTabs(kinds, null);
    expect(admin.find(tab => tab.id === 'office365')).toMatchObject({
      enabled: false,
      reason: 'later'
    });
  });

  test('hides kinds the installation does not offer but keeps the storage notice', () => {
    const tabs = buildItemDialogTabs(kinds, { upload: { available: false } }, { cloud: true });
    expect(visibleItemDialogTabs(tabs).map(tab => tab.id)).toEqual([
      'upload',
      'text',
      'url',
      'office365'
    ]);
  });

  test('checks files against the per-file limit and the project quotas', () => {
    const config = { limits: { maxFileBytes: 100, maxFiles: 3, maxProjectBytes: 500 } };
    const small = { name: 'a', size: 50 };
    expect(validateUploads([], config, null)).toBe('fileRequired');
    expect(validateUploads([{ name: 'big', size: 101 }], config, null)).toBe('fileTooLarge');
    expect(validateUploads([small, small], config, { items: 2, weight: 2, bytes: 0 })).toBe(
      'quotaFiles'
    );
    expect(validateUploads([small], config, { items: 0, weight: 0, bytes: 480 })).toBe(
      'quotaProjectBytes'
    );
    expect(validateUploads([small], config, { items: 0, weight: 0, bytes: 0 })).toBeNull();
  });

  test('the upload pre-check measures the weight: one saved search of 20 fills a limit of 20 (D-4)', () => {
    const config = { limits: { maxFileBytes: 100, maxFiles: 20, maxProjectBytes: 500 } };
    const small = { name: 'a', size: 50 };
    // One item, as the cards count it, but 20 of 20 as the server's quota counts it.
    expect(validateUploads([small], config, { items: 1, weight: 20, bytes: 0 })).toBe('quotaFiles');
    expect(validateUploads([small], config, { items: 1, weight: 19, bytes: 0 })).toBeNull();
  });

  test('a stale item keeps its readable text', () => {
    expect(isItemReadable({ status: 'stale' })).toBe(true);
    expect(isItemReadable({ status: 'extracting' })).toBe(false);
  });
});

describe('project items — pages picked from a site crawl', () => {
  test('each page becomes a url item named after its title', () => {
    expect(
      buildUrlItemRequests(
        [
          { url: 'https://x.com/a', title: '  A page ' },
          { url: 'https://x.com/b', title: '' },
          { url: 'ftp://x.com/c', title: 'Not a web page' },
          { url: 'https://x.com/d', title: 'x'.repeat(400) }
        ],
        { pinned: true }
      )
    ).toEqual([
      { kind: 'url', ref: { url: 'https://x.com/a' }, name: 'A page', pinned: true },
      { kind: 'url', ref: { url: 'https://x.com/b' }, pinned: true },
      { kind: 'url', ref: { url: 'https://x.com/d' }, name: 'x'.repeat(300), pinned: true }
    ]);
  });

  test('a page names the crawl that read it, so the server does not fetch it again', () => {
    expect(
      buildUrlItemRequests([{ url: 'https://x.com/a', title: 'A', crawlId: 'mhw3k2l0a1b2c3d4' }])
    ).toEqual([
      {
        kind: 'url',
        ref: { url: 'https://x.com/a' },
        name: 'A',
        pinned: false,
        crawlId: 'mhw3k2l0a1b2c3d4'
      }
    ]);
  });

  test('the item quota counts the pages to add', () => {
    const config = { limits: { maxFiles: 10 } };
    expect(validateItemCount(3, config, { items: 7, weight: 7 })).toBeNull();
    expect(validateItemCount(4, config, { items: 7, weight: 7 })).toBe('quotaFiles');
    expect(validateItemCount(400, {}, null)).toBeNull();
  });

  test('the item quota measures the weight, not the count: five saved searches of 20 fill 100 (D-4)', () => {
    const config = { limits: { maxFiles: 100 } };
    const fiveSearches = { items: 5, weight: 100, bytes: 0 };
    expect(validateItemCount(1, config, fiveSearches)).toBe('quotaFiles');
    // One saved search of 20 beside 80 documents leaves no room either.
    expect(validateItemCount(1, config, { items: 81, weight: 100, bytes: 0 })).toBe('quotaFiles');
    expect(validateItemCount(1, config, { items: 4, weight: 80, bytes: 0 })).toBeNull();
    expect(validateItemCount(21, config, { items: 4, weight: 80, bytes: 0 })).toBe('quotaFiles');
  });

  test('the URLs a project links already', () => {
    const urls = projectUrls({
      items: [
        { kind: 'url', ref: { url: 'https://x.com/a' } },
        { kind: 'upload', ref: {} },
        { kind: 'page', ref: { pageId: 'faq' } }
      ]
    });
    expect([...urls]).toEqual(['https://x.com/a']);
    expect(projectUrls(null).size).toBe(0);
  });

  test('two ways of writing the same page compare equal', () => {
    const same = [
      'https://x.com',
      'https://X.com/',
      'https://x.com:443/#top',
      'https://user:pw@x.com/'
    ].map(comparableUrl);
    expect(new Set(same).size).toBe(1);
    expect(comparableUrl('https://x.com/docs/')).toBe(comparableUrl('https://x.com/docs'));
    expect(comparableUrl('https://x.com/a')).not.toBe(comparableUrl('https://x.com/b'));
    expect(comparableUrl('not a url ')).toBe('not a url');
    // The project's own items are compared in that form.
    const urls = projectUrls({ items: [{ kind: 'url', ref: { url: 'https://X.com/docs/' } }] });
    expect(urls.has(comparableUrl('https://x.com/docs#intro'))).toBe(true);
  });

  test('the items a project still takes', () => {
    expect(remainingItemSlots({ limits: { maxFiles: 10 } }, { items: 7, weight: 7 })).toBe(3);
    expect(remainingItemSlots({ limits: { maxFiles: 10 } }, { items: 12, weight: 12 })).toBe(0);
    expect(remainingItemSlots({ limits: { maxFiles: 10 } }, null)).toBe(10);
    expect(remainingItemSlots(null, { items: 7, weight: 7 })).toBe(Infinity);
  });

  test('the items a project still takes are counted by weight: a saved search of 20 takes 20 (D-4)', () => {
    const config = { limits: { maxFiles: 100 } };
    expect(remainingItemSlots(config, { items: 1, weight: 20, bytes: 0 })).toBe(80);
    expect(remainingItemSlots(config, { items: 5, weight: 100, bytes: 0 })).toBe(0);
  });
});

describe('project items — documents linked from other projects', () => {
  test('offers the link tab only where the dialog can pick projects', () => {
    const kinds = [{ id: 'url' }, { id: 'project-item' }];
    expect(buildItemDialogTabs(kinds, {}).some(tab => tab.kind === 'project-item')).toBe(false);
    expect(
      buildItemDialogTabs(kinds, {}, { projectLinks: true }).find(
        tab => tab.kind === 'project-item'
      )
    ).toMatchObject({ enabled: true });
  });

  test('lists only own and published projects, each once, but this one', () => {
    const own = { canUse: true, isOwner: true };
    const uses = { canUse: true, isOwner: false };
    const projects = [
      { id: 'faq', ownership: 'admin', role: 'linked', permissions: uses },
      { id: 'docs', ownership: 'admin', role: 'catalog', published: true, permissions: uses },
      { id: 'prj_here', ownership: 'user', role: 'owner', permissions: own },
      { id: 'prj_mine', ownership: 'user', role: 'owner', permissions: own },
      { id: 'prj_shared', ownership: 'user', role: 'user', permissions: uses },
      {
        id: 'prj_public',
        ownership: 'user',
        role: 'catalog',
        audience: { catalog: true },
        permissions: uses
      },
      { id: 'prj_someone', ownership: 'user', role: 'admin', permissions: uses },
      // The catalog lists a project the list has already.
      { id: 'prj_mine', ownership: 'user', role: 'owner', permissions: own }
    ];
    expect(linkSourceProjects(projects, 'prj_here').map(project => project.id)).toEqual([
      'prj_mine',
      'prj_public',
      'docs'
    ]);
  });

  test('marks documents the target has already, also through a link of a link', () => {
    const source = {
      id: 'prj_src',
      items: [
        { id: 'itm_a', kind: 'upload' },
        { id: 'itm_b', kind: 'upload' },
        { id: 'itm_c', kind: 'project-item', ref: { projectId: 'prj_here', itemId: 'itm_own' } }
      ]
    };
    const target = {
      id: 'prj_here',
      items: [
        { id: 'itm_own', kind: 'upload' },
        { id: 'itm_link', kind: 'project-item', ref: { projectId: 'prj_src', itemId: 'itm_a' } }
      ]
    };
    expect(linkableItems(source, target).map(({ item, linked }) => [item.id, linked])).toEqual([
      ['itm_a', true],
      ['itm_b', false],
      ['itm_c', true]
    ]);

    // A link of the source whose original the viewer cannot read is not offered.
    const withBroken = {
      ...source,
      items: [{ id: 'itm_d', kind: 'project-item', ref: {}, link: { state: 'forbidden' } }]
    };
    expect(linkableItems(withBroken, target)[0]).toMatchObject({ unavailable: true });
    expect(linkableItems(source, target)[0]).toMatchObject({ unavailable: false });
  });
});

describe('project page rules', () => {
  const mine = { id: 'prj_a', ownership: 'user', name: 'Case 114', permissions: { isOwner: true } };
  const shared = {
    id: 'prj_b',
    ownership: 'user',
    name: 'Team wiki',
    description: 'Shared notes',
    owner: { name: 'Dana' },
    permissions: { isOwner: false, canUse: true }
  };
  const admin = { id: 'faq', ownership: 'admin', name: { en: 'FAQ', de: 'FAQ' }, permissions: {} };

  test('groups and filters the list', () => {
    expect(projectListGroup(admin)).toBe('apps');
    expect(countProjectGroups([mine, shared, admin])).toEqual({
      all: 3,
      mine: 1,
      shared: 1,
      apps: 1
    });
    expect(filterProjectList([mine, shared, admin], { filter: 'shared' })).toEqual([shared]);
    expect(filterProjectList([mine, shared, admin], { search: 'dana' })).toEqual([shared]);
    expect(filterProjectList([mine, shared, admin], { search: 'faq' })).toEqual([admin]);
  });

  test('lists an admin project in my projects once I added it from the catalog', () => {
    const added = { ...admin, id: 'policies', subscribed: true };
    expect([mine, shared, admin, added].filter(isInMyProjects)).toEqual([mine, shared, added]);
    // Added from the catalog counts as shared with me, like a user project from there.
    expect(projectListGroup(added)).toBe('shared');
    expect(projectListGroup({ ...admin, subscribed: false })).toBe('apps');
  });

  test('puts the picker list in sections and searches it', () => {
    const later = { ...mine, id: 'prj_c', name: 'Case 200' };
    expect(projectPickerSections([admin, shared, mine, later])).toEqual([
      // Each section keeps the order it was given.
      { id: 'mine', projects: [mine, later] },
      { id: 'shared', projects: [shared] },
      { id: 'admin', projects: [admin] }
    ]);
    // Name, description and owner are searched; empty sections are left out.
    expect(projectPickerSections([admin, shared, mine], { search: ' DANA ' })).toEqual([
      { id: 'shared', projects: [shared] }
    ]);
    expect(projectPickerSections([admin, shared, mine], { search: 'faq', language: 'de' })).toEqual(
      [{ id: 'admin', projects: [admin] }]
    );
    expect(projectPickerSections([mine], { search: 'nothing' })).toEqual([]);
    expect(projectPickerSections(null)).toEqual([]);
  });

  test('validates the form and sends only what changed', () => {
    expect(validateProjectForm({ name: ' ' })).toEqual({ name: 'required' });
    expect(validateProjectForm({ name: 'x'.repeat(201) })).toEqual({ name: 'tooLong' });
    expect(buildCreateProjectBody({ name: ' Case ', description: '', instructions: '  ' })).toEqual(
      {
        name: 'Case'
      }
    );
    const project = { name: 'Case', description: 'd', instructions: 'Be brief.' };
    expect(
      buildProjectChanges({ name: 'Case', description: 'd', instructions: 'Be brief.' }, project)
    ).toBeNull();
    expect(
      buildProjectChanges({ name: 'Case 2', description: 'd', instructions: 'Be brief.' }, project)
    ).toEqual({
      name: 'Case 2'
    });
  });

  test('sets, changes and clears the default app of a project', () => {
    expect(buildCreateProjectBody({ name: 'Case', defaultAppId: 'summarizer' })).toEqual({
      name: 'Case',
      defaultAppId: 'summarizer'
    });
    expect(buildCreateProjectBody({ name: 'Case', defaultAppId: '' })).toEqual({ name: 'Case' });
    const project = { name: 'Case', description: '', instructions: '', defaultAppId: 'chat' };
    const form = projectFormFrom(project);
    expect(form.defaultAppId).toBe('chat');
    expect(buildProjectChanges(form, project)).toBeNull();
    expect(buildProjectChanges({ ...form, defaultAppId: 'summarizer' }, project)).toEqual({
      defaultAppId: 'summarizer'
    });
    // Choosing "no default" is sent as null, the server's way to clear it.
    expect(buildProjectChanges({ ...form, defaultAppId: '' }, project)).toEqual({
      defaultAppId: null
    });
    // A project that never had one is unchanged by an untouched form.
    expect(buildProjectChanges(projectFormFrom({ name: 'Case' }), { name: 'Case' })).toBeNull();
  });

  test('takes another editor’s update into untouched fields only', () => {
    const base = { name: 'Case', description: 'd', instructions: 'Be brief.' };
    const form = { ...base, name: 'Case 2' };
    const polled = {
      id: 'prj_a',
      name: 'Case',
      description: 'd',
      instructions: 'Answer in German.'
    };
    const next = reconcileProjectForm(form, base, polled);
    expect(next.form).toEqual({
      name: 'Case 2',
      description: 'd',
      instructions: 'Answer in German.',
      defaultAppId: '',
      knowledgeMode: ''
    });
    // Only the user's own edit goes out; the other editor's text is kept.
    expect(buildProjectChanges(next.form, next.base)).toEqual({ name: 'Case 2' });
    // A field both changed keeps the user's text and still counts as a change.
    const both = reconcileProjectForm({ ...base, instructions: 'Mine.' }, base, polled);
    expect(both.form.instructions).toBe('Mine.');
    expect(buildProjectChanges(both.form, both.base)).toEqual({ instructions: 'Mine.' });
  });

  test('computes quotas and whether a project may be created', () => {
    expect(quotaState(4, 5)).toMatchObject({ level: 'warn', limit: 5 });
    expect(quotaState(5, 5)).toMatchObject({ level: 'full' });
    expect(quotaState(1, undefined)).toMatchObject({ level: 'ok', limit: null });
    expect(
      projectUsage({ usage: { items: 2, weight: 2, bytes: 10 } }, { limits: { maxFiles: 25 } })
        .items
    ).toMatchObject({
      used: 2,
      limit: 25
    });
    const config = { userProjects: { enabled: true, canCreate: true, maxProjects: 2, used: 2 } };
    expect(projectCreation(config)).toMatchObject({ allowed: false, reason: 'quota' });
    expect(projectCreation({ userProjects: { enabled: true, canCreate: false } }).reason).toBe(
      'permission'
    );
    expect(projectCreation(null).reason).toBe('disabled');
  });

  test('the usage bar measures a saved search by its hits: five of 20 read 100 of 100 (D-4)', () => {
    const config = {
      limits: { maxFiles: 100, maxProjectBytes: 1000 },
      ifinder: { maxDocuments: 200 }
    };
    const project = {
      id: 'prj_a',
      tier: 'ihub',
      usage: { items: 5, weight: 100, bytes: 0 },
      items: Array.from({ length: 5 }, (_, n) => ({
        kind: 'ifinder-query',
        ref: { query: `q${n}`, maxResults: 20 }
      }))
    };
    expect(projectUsage(project, config).items).toEqual({
      used: 100,
      limit: 100,
      ratio: 1,
      level: 'full'
    });
    expect(
      projectUsage({ ...project, usage: { items: 1, weight: 20, bytes: 0 } }, config).items
    ).toMatchObject({ used: 20, limit: 100, level: 'ok' });
    // An admin project is measured the same way.
    expect(projectUsage({ ...project, id: 'faq', ownership: 'admin' }, config).items).toMatchObject(
      { used: 100, level: 'full' }
    );
    // A smart collection keeps counting its documents against iFinder's cap.
    expect(
      projectUsage(
        { id: 'ifc_x', tier: 'ifinder', usage: { items: 7, weight: 7, bytes: 0 } },
        config
      ).items
    ).toMatchObject({ used: 7, limit: 200 });
  });

  test('maps members to shares and back, and finds the caller for "leave"', () => {
    const members = [
      { type: 'user', id: 'u1', name: 'Ann', role: 'editor' },
      { type: 'group', id: 'legal', role: 'user' },
      { type: 'everyone', id: null, role: 'user' }
    ];
    const shares = membersToShares(members);
    expect(shares[0]).toEqual({ type: 'user', id: 'u1', name: 'Ann', permission: 'edit' });
    expect(sharesToMembers(shares)).toEqual([
      { type: 'user', id: 'u1', role: 'editor' },
      { type: 'group', id: 'legal', role: 'user' },
      { type: 'everyone', role: 'user' }
    ]);
    const project = { members };
    expect(ownMemberEntry(project, 'u1')).toBe(members[0]);
    expect(ownMemberEntry(project, 'legal')).toBeNull();
    expect(membersWithout(project, 'u1')).toHaveLength(2);
  });

  test('links chats and starts project chats', () => {
    expect(chatPath({ id: 'c1', appId: 'chat' })).toBe('/apps/chat/c/c1');
    expect(chatPath({ id: 'c1' })).toBe('/chats');
    const agentId = 'agt_' + 'a'.repeat(32);
    expect(chatPath({ id: 'c1', appId: agentId })).toBe(`/agents/${agentId}/chats/c1`);
    expect(projectChatStartPath('chat', 'prj_a')).toBe('/apps/chat?project=prj_a');
    // Someone from the catalog starts a chat with the project attached.
    expect(projectChatStartPath('chat', 'prj_a', { attach: true })).toBe(
      '/apps/chat?attachProject=prj_a'
    );
    expect(
      appsForProjectChats([
        { id: 'a' },
        { id: 'b', features: { userProjects: false } },
        { id: 'c', features: { projects: false } }
      ])
    ).toEqual([{ id: 'a' }]);
    // Only chat apps start a chat; an omitted type is a chat app.
    expect(
      appsForProjectChats([
        { id: 'a' },
        { id: 'c', type: 'chat' },
        { id: 'frame', type: 'iframe' },
        { id: 'away', type: 'redirect' }
      ]).map(app => app.id)
    ).toEqual(['a', 'c']);
    // With a first message the chat sends it at once.
    expect(projectChatStartPath('chat', 'prj_a', { message: '  Summarize the lease  ' })).toBe(
      '/apps/chat?project=prj_a&prefill=Summarize+the+lease&send=true'
    );
    expect(projectChatStartPath('chat', 'prj_a', { message: '   ' })).toBe(
      '/apps/chat?project=prj_a'
    );
    // Someone from the catalog sends the first message with the project attached.
    expect(projectChatStartPath('chat', 'prj_a', { attach: true, message: 'Hi' })).toBe(
      '/apps/chat?attachProject=prj_a&prefill=Hi&send=true'
    );
  });

  test('starts in the default app while it is usable, else the first app', () => {
    const apps = [{ id: 'chat' }, { id: 'summarizer' }];
    expect(resolveProjectChatApp(apps, 'summarizer')).toBe('summarizer');
    expect(resolveProjectChatApp(apps, 'removed')).toBe('chat');
    expect(resolveProjectChatApp(apps, null)).toBe('chat');
    expect(resolveProjectChatApp([], 'chat')).toBeNull();
  });

  test('falls back to the default app the administrator set, then to the first', () => {
    const apps = [{ id: 'chat' }, { id: 'summarizer' }];
    expect(resolveProjectChatApp(apps, null, 'summarizer')).toBe('summarizer');
    expect(resolveProjectChatApp(apps, 'chat', 'summarizer')).toBe('chat');
    expect(resolveProjectChatApp(apps, 'removed', 'summarizer')).toBe('summarizer');
    expect(resolveProjectChatApp(apps, null, 'removed')).toBe('chat');
  });

  test("falls back to the start page's default app when project chats name none", () => {
    const apps = [{ id: 'chat' }, { id: 'summarizer' }, { id: 'translator' }];
    // resolveProjectChatApp(apps, project, platform.projects, ui.startPage)
    expect(resolveProjectChatApp(apps, null, '', 'translator')).toBe('translator');
    expect(resolveProjectChatApp(apps, null, undefined, 'translator')).toBe('translator');
    expect(resolveProjectChatApp(apps, null, 'summarizer', 'translator')).toBe('summarizer');
    expect(resolveProjectChatApp(apps, 'chat', 'summarizer', 'translator')).toBe('chat');
    expect(resolveProjectChatApp(apps, null, 'removed', 'translator')).toBe('translator');
    expect(resolveProjectChatApp(apps, null, '', 'removed')).toBe('chat');
  });
});

describe('project errors', () => {
  test('finds the code in details or at the top level', () => {
    expect(
      projectErrorDetails(
        apiError(413, { detail: 'x', details: { code: 'QUOTA_FILES', limit: 25 } })
      )
    ).toMatchObject({
      code: 'QUOTA_FILES',
      status: 413,
      details: { limit: 25 }
    });
    expect(projectErrorDetails(apiError(409, { detail: 'x', code: 'PROJECT_MISMATCH' })).code).toBe(
      'PROJECT_MISMATCH'
    );
  });

  test('turns the spec codes into messages and keeps the server text otherwise', () => {
    expect(
      projectErrorMessage(apiError(413, { details: { code: 'QUOTA_FILES', limit: 25 } }), t)
    ).toBe('This project already holds 25 items, the most it may hold.');
    expect(
      projectErrorMessage(
        apiError(413, { details: { code: 'QUOTA_FILE_BYTES', limit: 20971520 } }),
        t
      )
    ).toBe('A file may be at most 20.0 MB.');
    expect(
      projectErrorMessage(
        apiError(415, {
          details: { code: 'UNSUPPORTED_TYPE', accepted: { summary: 'PDF, Word' } }
        }),
        t
      )
    ).toBe('This file type is not supported. Supported: PDF, Word.');
    expect(
      projectErrorMessage(apiError(503, { details: { code: 'STORAGE_UNAVAILABLE' } }), t)
    ).toBe('Projects are not available on this installation.');
    expect(projectErrorMessage(apiError(400, { detail: 'Odd input' }), t)).toBe('Odd input');
  });

  test('explains failed items by their code', () => {
    expect(itemErrorMessage({ error: { code: 'NO_TEXT', message: 'raw' } }, t)).toMatch(/OCR/);
    expect(
      itemErrorMessage({ error: { code: 'EXTRACTION_FAILED', message: 'encrypted' } }, t)
    ).toBe('encrypted');
    expect(itemErrorMessage({ error: null }, t)).toBeNull();
  });
});

describe('provenance', () => {
  test('maps origins onto the three markers', () => {
    expect(provenanceView({ origin: 'written' })).toEqual({
      marker: 'uploaded',
      site: null,
      at: null
    });
    expect(provenanceView({ origin: 'migrated' }).marker).toBe('linked');
    expect(
      provenanceView({ origin: 'picked', kind: 'office365', at: '2026-10-12T08:00:00Z' })
    ).toEqual({
      marker: 'picked',
      site: 'OneDrive / SharePoint',
      at: '2026-10-12T08:00:00Z'
    });
    expect(
      provenanceView(
        { origin: 'picked', source: { site: 'Nextcloud' } },
        { snapshotAt: '2026-01-01T00:00:00Z' }
      )
    ).toMatchObject({ site: 'Nextcloud', at: '2026-01-01T00:00:00Z' });
    expect(provenanceView(null)).toBeNull();
    expect(provenanceView({ origin: 'web' })).toBeNull();
  });

  test('formats the snapshot date and ignores garbage', () => {
    expect(formatSnapshotDate('2026-10-12T08:00:00Z', 'en-GB')).toBe('12 Oct 2026');
    expect(formatSnapshotDate('not a date', 'en')).toBeNull();
  });
});

describe('text preview', () => {
  test('previews and downloads text-only project documents as text', () => {
    const upload = { provider: 'project', provenance: { origin: 'uploaded', kind: 'upload' } };
    const webPage = { provider: 'project', provenance: { origin: 'linked', kind: 'url' } };
    const ifinderDoc = {
      provider: 'project',
      provenance: { origin: 'linked', kind: 'ifinder-document' }
    };
    expect(previewFormatFor(upload)).toBe('text');
    expect(previewFormatFor(webPage)).toBe('text');
    expect(downloadFormatFor(upload)).toBe('text');
    // An iFinder document has a rendition; an unknown kind asks and falls back on 410.
    expect(previewFormatFor(ifinderDoc)).toBe('pdf');
    expect(previewFormatFor({ provider: 'project' })).toBe('pdf');
    expect(previewFormatFor({ provider: 'ifinder' })).toBe('pdf');
    expect(downloadFormatFor({ provider: 'ifinder' })).toBe('original');
  });

  test('recognizes "original discarded"', () => {
    expect(isOriginalDiscarded({ response: { status: 410 } })).toBe(true);
    expect(isOriginalDiscarded({ response: { status: 404 } })).toBe(false);
  });

  test('highlights passages and merges overlapping ones', () => {
    const text = 'The rent is due monthly. Notice period is three months.';
    expect(splitByPassages(text, ['Notice period is three months.'])).toEqual({
      segments: [
        { at: 0, text: 'The rent is due monthly. ', match: null },
        { at: 25, text: 'Notice period is three months.', match: 0 }
      ],
      matches: 1
    });
    const overlapping = splitByPassages(text, ['rent is due', 'is due monthly']);
    expect(overlapping.matches).toBe(1);
    expect(overlapping.segments[1]).toEqual({ at: 4, text: 'rent is due monthly', match: 0 });
    expect(splitByPassages(text, ['not in there'])).toEqual({
      segments: [{ at: 0, text, match: null }],
      matches: 0
    });
  });
});
