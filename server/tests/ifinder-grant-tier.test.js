// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder grant on the smart-collection tier and on the listings of a
 * shared project (slice S1a, reviewer findings S1 and S2):
 *
 *   - a user whose groups do not grant iFinder is not offered the tier, sees
 *     no collection in the list and cannot open one, not even one read for
 *     them before the grant was withdrawn, and no iFinder call is made;
 *   - every write to a collection (create, rename, delete, add, remove) is
 *     refused with `INTEGRATION_NOT_GRANTED` before any iFinder call, and the
 *     refusal is counted once as the security event `integration_not_granted`;
 *   - reads record no security event (`mayUseIFinder`);
 *   - an iFinder item of a reader without the grant is listed by its id and
 *     kind only (`withheldDocOf`), while a granted reader sees its name;
 *   - the `project` source provider (a citation's Preview, Download and
 *     Details) refuses such an item with 403 `INTEGRATION_NOT_GRANTED` before
 *     any iFinder call and before naming it (security review #1);
 *   - a link to another project's item is named after its original: for a
 *     reader without the grant it is refused or listed unnamed when its
 *     original is an iFinder item (also one that is not ready: the grant is
 *     checked before readiness), and also when its original cannot be
 *     loaded (gone, or in a project the reader may not open), since the link
 *     does not record its original's kind (fail closed).
 *
 * Every outgoing iFinder request is recorded by the fake iFinder of the tier
 * harness, so "no iFinder call" is checked, not assumed.
 */
const { createHarness, collectionId } = await import('./helpers/ifinderTierHarness.js');

const ADA = { id: 'user-ada', name: 'ada', email: 'ada@example.com', groups: ['authenticated'] };
/** Ada again, after her groups lost the iFinder grant (same principal, same e-mail). */
const ADA_WITHDRAWN = { ...ADA, groups: ['noifinder'] };
/** A member of Ada's shared project whose groups do not grant iFinder. */
const NONE = { id: 'user-none', name: 'none', email: 'none@example.com', groups: ['noifinder'] };
/** A member of Ada's shared project whose groups grant iFinder (the control reader). */
const BEA = { id: 'user-bea', name: 'bea', email: 'bea@example.com', groups: ['authenticated'] };

const h = await createHarness({ users: [ADA, NONE, BEA] });
const { ifinder } = h;
const { initializeMetrics } = await import('../telemetry/metrics.js');
const tier = await import('../services/projects/ifinder/IFinderTier.js');
const writer = await import('../services/projects/ifinder/IFinderCollectionWriter.js');
const { LocalKnowledgeProvider } = await import('../services/knowledge/LocalKnowledgeProvider.js');
const { planKnowledgeScope } = await import('../services/knowledge/KnowledgeScopePlanner.js');
const { isIFinderItem, mayReadItemOf } = await import('../services/integrations/ifinderGrant.js');
const { ifinderProjectIdOf } = await import('../services/projects/projectConstants.js');
const { getProjectRepository } = await import('../services/projects/ProjectRepository.js');
const projectSource = await import('../services/sources/providers/project.js');
const { default: express } = await import('express');
const { default: request } = await import('supertest');
const { default: filesRoutes } = await import('../routes/integrations/files.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const securityEvents = [];
const noop = () => {};
initializeMetrics({
  getMeter: () => ({
    createCounter: name => ({
      add: (value, labels) => {
        if (name === 'ihub.security.events') securityEvents.push([value, labels]);
      }
    }),
    createHistogram: () => ({ record: noop }),
    createUpDownCounter: () => ({ add: noop }),
    createObservableGauge: () => ({ addCallback: noop })
  })
});
const refusals = () =>
  securityEvents.filter(([, labels]) => labels['security.event'] === 'integration_not_granted');

afterAll(() => h.close());
beforeEach(() => {
  h.reset();
  securityEvents.length = 0;
});

describe('Given a user whose groups do not grant iFinder, when the tier is asked about them, then it is hidden and iFinder is not called', () => {
  test('the tier is not offered, for the reason NOT_GRANTED', async () => {
    h.collection(1, ADA.email);
    const availability = await tier.availabilityFor(ADA_WITHDRAWN);
    expect(availability).toMatchObject({ offered: false, reason: tier.TIER_REASONS.NOT_GRANTED });
    expect(ifinder.requests).toEqual([]);
    expect(refusals()).toEqual([]);
  });

  test('the list of collections is empty and carries no warning', async () => {
    h.collection(1, ADA.email);
    const listed = await tier.listCollectionProjects(ADA_WITHDRAWN);
    expect(listed).toEqual({ offered: false, projects: [], warnings: [] });
    expect(ifinder.requests).toEqual([]);
  });

  test('a collection read for them before the grant was withdrawn does not open from the cache', async () => {
    h.collection(1, ADA.email, { documents: ['doc-a'] });
    ifinder.addDocument('doc-a', { title: 'Lease agreement' });
    const projectId = ifinderProjectIdOf(collectionId(1));
    const before = await tier.loadCollectionProject(ADA, projectId);
    expect(before.status).toBe('ok');
    ifinder.reset();

    const after = await tier.loadCollectionProject(ADA_WITHDRAWN, projectId);
    expect(after).toEqual({ status: 'hidden' });
    expect(ifinder.requests).toEqual([]);
    expect(refusals()).toEqual([]);
  });

  test('the control case: a granted user is offered the tier and lists the collection', async () => {
    h.collection(1, ADA.email);
    expect((await tier.availabilityFor(ADA)).offered).toBe(true);
    const listed = await tier.listCollectionProjects(ADA);
    expect(listed.offered).toBe(true);
    expect(listed.projects).toHaveLength(1);
  });
});

describe('Given a user whose groups do not grant iFinder, when they write to a collection, then INTEGRATION_NOT_GRANTED before any iFinder call, counted once', () => {
  const projectId = () => ifinderProjectIdOf(collectionId(1));
  const writes = {
    create: () => writer.createCollection(ADA_WITHDRAWN, { name: 'New' }),
    rename: () => writer.renameCollection(ADA_WITHDRAWN, projectId(), { name: 'Renamed' }),
    delete: () => writer.deleteCollection(ADA_WITHDRAWN, collectionId(1)),
    add: () =>
      writer.addDocuments(ADA_WITHDRAWN, projectId(), [
        { kind: 'ifinder-document', ref: { documentId: 'doc-a' } }
      ]),
    remove: () => writer.removeDocuments(ADA_WITHDRAWN, projectId(), ['itm_any'])
  };

  test.each(Object.keys(writes))('%s is refused', async name => {
    h.collection(1, ADA.email, { documents: ['doc-a'] });
    ifinder.reset();
    await expect(writes[name]()).rejects.toMatchObject({ code: 'INTEGRATION_NOT_GRANTED' });
    expect(ifinder.requests).toEqual([]);
    expect(refusals()).toEqual([[1, { 'security.event': 'integration_not_granted' }]]);
  });
});

describe('Given a shared project with iFinder items, when it is listed for a reader, then a reader without the grant sees ids and kinds only', () => {
  const project = {
    id: 'prj_shared',
    name: 'Shared',
    items: [
      {
        id: 'itm_doc',
        kind: 'ifinder-document',
        name: 'Abmahnung Mueller 2026',
        title: 'Abmahnung Mueller 2026',
        description: 'about the lease',
        ref: { documentId: 'doc-a', url: 'https://ifinder.example/doc-a' },
        status: 'ready',
        pinned: true,
        provenance: { origin: 'linked', source: { url: 'https://ifinder.example/doc-a' } }
      },
      { id: 'itm_note', kind: 'upload', name: 'notes.txt', status: 'ready', ref: {} }
    ]
  };
  const provider = new LocalKnowledgeProvider();

  test('the iFinder item keeps its id, kind, status and pinning; its name is the kind name', async () => {
    const { items } = await provider.list(project, { user: ADA_WITHDRAWN });
    const doc = items.find(entry => entry.id === 'itm_doc');
    expect(doc).toMatchObject({
      id: 'itm_doc',
      kind: 'ifinder-document',
      name: 'iFinder document',
      title: null,
      description: null,
      url: null,
      status: 'ready',
      pinned: true,
      provenance: { origin: 'linked' },
      unavailable: true
    });
    expect(JSON.stringify(items)).not.toMatch(/Abmahnung|lease|doc-a/);
    expect(items.find(entry => entry.id === 'itm_note').name).toBe('notes.txt');
    expect(refusals()).toEqual([]);
  });

  test('a granted reader sees the name', async () => {
    const { items } = await provider.list(project, { user: ADA });
    expect(items.find(entry => entry.id === 'itm_doc').name).toBe('Abmahnung Mueller 2026');
    expect(items.find(entry => entry.id === 'itm_doc').unavailable).toBeUndefined();
  });

  test('Given a withheld iFinder item, when the listing is sorted for a reader without the grant, then its place follows the name they are shown, not its own name', async () => {
    const withName = name => ({
      id: 'prj_sorted',
      name: 'Sorted',
      items: [
        { id: 'itm_m', kind: 'upload', name: 'Mmm.txt', status: 'ready', ref: {} },
        { ...project.items[0], name, title: name },
        { id: 'itm_b', kind: 'upload', name: 'Bbb.txt', status: 'ready', ref: {} }
      ]
    });
    const order = async (name, user) =>
      (await provider.list(withName(name), { user })).items.map(entry => entry.id);
    // `Bbb.txt` < `iFinder document` < `Mmm.txt`, whatever the item's own name is.
    for (const secret of ['Aaa Abmahnung', 'Zzz Abmahnung']) {
      expect(await order(secret, ADA_WITHDRAWN)).toEqual(['itm_b', 'itm_doc', 'itm_m']);
    }
    // A granted reader sees the names, and the list is sorted by them.
    expect(await order('Aaa Abmahnung', ADA)).toEqual(['itm_doc', 'itm_b', 'itm_m']);
    expect(await order('Zzz Abmahnung', ADA)).toEqual(['itm_b', 'itm_m', 'itm_doc']);
  });

  test('the planner catalog keeps the iFinder item for a granted reader only', async () => {
    const stored = {
      ...project,
      items: [project.items[1], { ...project.items[0], pinned: false }]
    };
    const plan = ctx =>
      planKnowledgeScope([{ project: stored, mode: 'tools', origin: 'chat' }], {
        model: { contextWindow: 128000, supportsTools: true },
        settings: {},
        ctx: { ...ctx, chatId: 'chat-x', language: 'en' }
      });
    const ids = async user => (await plan({ user })).projects[0].catalog.map(doc => doc.id);
    expect(await ids(ADA_WITHDRAWN)).toEqual(['itm_note']);
    expect((await ids(ADA)).sort()).toEqual(['itm_doc', 'itm_note']);
  });
});

describe('isIFinderItem and mayReadItemOf', () => {
  test('every ifinder-* kind is an iFinder item, and only those need the grant', () => {
    expect(isIFinderItem({ kind: 'ifinder-document' })).toBe(true);
    expect(isIFinderItem({ kind: 'ifinder-query' })).toBe(true);
    expect(isIFinderItem({ kind: 'upload' })).toBe(false);
    expect(isIFinderItem(null)).toBe(false);
    expect(mayReadItemOf({ kind: 'upload' }, ADA_WITHDRAWN)).toBe(true);
    expect(mayReadItemOf({ kind: 'ifinder-query' }, ADA_WITHDRAWN)).toBe(false);
    expect(mayReadItemOf({ kind: 'ifinder-query' }, ADA)).toBe(true);
  });
});

describe('Given a member without the iFinder grant, when a citation of an iFinder item of a shared project is opened, then 403 INTEGRATION_NOT_GRANTED with no iFinder call', () => {
  const SECRET_TITLE = 'Abmahnung Mueller 2026';
  const create = h.handlersFor('post', '/api/projects');

  async function sharedProject() {
    const created = await h.drive(create, { user: ADA, method: 'POST', body: { name: 'Shared' } });
    expect(created.statusCode).toBe(201);
    const repository = getProjectRepository();
    await repository.mutate(created.body.id, p => ({
      ...p,
      items: [
        {
          id: 'itm_doc',
          kind: 'ifinder-document',
          name: SECRET_TITLE,
          ref: { documentId: 'doc-a' },
          storage: 'link',
          pinned: false,
          status: 'ready',
          error: null,
          provenance: { origin: 'linked' }
        }
      ]
    }));
    await repository.setMembers(created.body.id, [{ type: 'user', id: NONE.id, role: 'user' }], {
      actor: ADA
    });
    ifinder.addDocument('doc-a', { title: SECRET_TITLE, content: 'lease terms' });
    ifinder.reset();
    return created.body.id;
  }

  test.each([
    ['the details', (ref, user) => projectSource.metadata({ ref, user })],
    ['the original', (ref, user) => projectSource.content({ ref, user, format: 'original' })],
    ['the PDF', (ref, user) => projectSource.content({ ref, user, format: 'pdf' })]
  ])('%s are refused', async (_label, call) => {
    const projectId = await sharedProject();
    const error = await call({ id: 'itm_doc', scope: projectId }, NONE).catch(caught => caught);
    expect(error).toMatchObject({ status: 403, code: 'INTEGRATION_NOT_GRANTED' });
    expect(JSON.stringify({ message: error.message })).not.toContain(SECRET_TITLE);
    expect(ifinder.requests).toEqual([]);
    expect(refusals()).toEqual([]);
  });

  test('the control case: the owner, whose groups grant iFinder, gets the details', async () => {
    const projectId = await sharedProject();
    const details = await projectSource.metadata({
      ref: { id: 'itm_doc', scope: projectId },
      user: ADA
    });
    expect(details.title).toBe(SECRET_TITLE);
  });
  /** A second project of Ada's, shared with NONE, holding a link to `itm_doc`, named after it. */
  async function linkingProject(sourceId) {
    const repository = getProjectRepository();
    const created = await h.drive(create, { user: ADA, method: 'POST', body: { name: 'Links' } });
    expect(created.statusCode).toBe(201);
    await repository.mutate(created.body.id, p => ({
      ...p,
      items: [
        {
          id: 'itm_link',
          kind: 'project-item',
          // `resolveProjectItemLink` names a link after its original.
          name: SECRET_TITLE,
          ref: { projectId: sourceId, itemId: 'itm_doc' },
          storage: 'link',
          pinned: false,
          status: 'ready',
          error: null,
          provenance: { origin: 'linked' }
        }
      ]
    }));
    await repository.setMembers(created.body.id, [{ type: 'user', id: NONE.id, role: 'user' }], {
      actor: ADA
    });
    return created.body.id;
  }

  test('Given a link to the iFinder item in another project, when a member without the grant opens its details, then 403 INTEGRATION_NOT_GRANTED, as for its text, and the name is not told', async () => {
    const linkId = await linkingProject(await sharedProject());
    const ref = { id: 'itm_link', scope: linkId };

    const details = await projectSource.metadata({ ref, user: NONE }).catch(caught => caught);
    expect(details).toMatchObject({ status: 403, code: 'INTEGRATION_NOT_GRANTED' });
    expect(JSON.stringify({ message: details.message })).not.toContain(SECRET_TITLE);

    const text = await projectSource
      .content({ ref, user: NONE, format: 'text' })
      .catch(caught => caught);
    expect(text).toMatchObject({ status: 403, code: 'INTEGRATION_NOT_GRANTED' });
    expect(JSON.stringify({ message: text.message })).not.toContain(SECRET_TITLE);

    expect(ifinder.requests).toEqual([]);
    expect(refusals()).toEqual([]);
  });

  test('Given the same link, when the owner, whose groups grant iFinder, opens its details, then they name the document', async () => {
    const linkId = await linkingProject(await sharedProject());
    const details = await projectSource.metadata({
      ref: { id: 'itm_link', scope: linkId },
      user: ADA
    });
    expect(details.title).toBe(SECRET_TITLE);
  });

  test('Given the same link, when a member without the grant reads its text through the files route, then the answer is 403 with the code INTEGRATION_NOT_GRANTED, as for the iFinder item itself', async () => {
    const linkId = await linkingProject(await sharedProject());

    const res = await request(filesAppFor(NONE))
      .get('/api/integrations/project/files/itm_link/content')
      .query({ scope: linkId, format: 'text' });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ status: 403, code: 'INTEGRATION_NOT_GRANTED' });
    expect(res.text).not.toContain(SECRET_TITLE);
    expect(ifinder.requests).toEqual([]);
  });
});

/** The files route (`/api/integrations/:integration/files/...`) as `user` calls it. */
function filesAppFor(user) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { ...user, groups: [...user.groups] };
    next();
  });
  app.use('/api/integrations', filesRoutes);
  app.use(errorHandler);
  return app;
}

describe('Given a link whose original cannot be loaded for the reader, when a reader without the iFinder grant meets it, then its stored name is withheld (fail closed); a granted reader sees it as before', () => {
  const SECRET_TITLE = 'Abmahnung Mueller 2026';
  const create = h.handlersFor('post', '/api/projects');
  const provider = new LocalKnowledgeProvider();
  /** The kind name a withheld link is listed under (`projectItemKind`). */
  const LINK_KIND_NAME = 'From another project';

  /** A project of `owner` holding `items`, shared with `members`. */
  async function projectOf(owner, name, items, members = []) {
    const repository = getProjectRepository();
    const created = await h.drive(create, { user: owner, method: 'POST', body: { name } });
    expect(created.statusCode).toBe(201);
    await repository.mutate(created.body.id, p => ({ ...p, items }));
    if (members.length) {
      await repository.setMembers(
        created.body.id,
        members.map(member => ({ type: 'user', id: member.id, role: 'user' })),
        { actor: owner }
      );
    }
    return created.body.id;
  }

  const ifinderItem = {
    id: 'itm_doc',
    kind: 'ifinder-document',
    name: SECRET_TITLE,
    ref: { documentId: 'doc-a' },
    storage: 'link',
    pinned: false,
    status: 'ready',
    error: null,
    provenance: { origin: 'linked' }
  };

  /** A link to `itm_doc` of `sourceId`, named after it as `resolveProjectItemLink` names it. */
  const linkTo = (sourceId, extra = {}) => ({
    id: 'itm_link',
    kind: 'project-item',
    name: SECRET_TITLE,
    ref: { projectId: sourceId, itemId: 'itm_doc' },
    storage: 'link',
    pinned: false,
    status: 'ready',
    error: null,
    provenance: { origin: 'linked' },
    ...extra
  });

  /**
   * Ada's project with the iFinder document, which no other member may open,
   * and Ada's project with a link to it, shared with NONE and BEA. `gone`
   * deletes the source project after the link was made.
   *
   * @returns {Promise<Object>} the linking project as stored
   */
  async function linkWhoseOriginal(state) {
    const sourceId = await projectOf(ADA, 'Source', [ifinderItem]);
    const linkId = await projectOf(ADA, 'Links', [linkTo(sourceId)], [NONE, BEA]);
    if (state === 'gone') await getProjectRepository().delete(sourceId);
    ifinder.reset();
    return getProjectRepository().get(linkId);
  }

  const cases = [
    ["whose original's project was deleted", 'gone'],
    ['whose original sits in a project the reader cannot open', 'not theirs']
  ];

  test.each(cases)(
    'Given a link %s, when a reader without the grant opens its details, then 403 INTEGRATION_NOT_GRANTED and the name is not told',
    async (_label, state) => {
      const project = await linkWhoseOriginal(state);

      const details = await projectSource
        .metadata({ ref: { id: 'itm_link', scope: project.id }, user: NONE })
        .catch(caught => caught);

      expect(details).toMatchObject({ status: 403, code: 'INTEGRATION_NOT_GRANTED' });
      expect(JSON.stringify({ message: details.message, title: details.title })).not.toContain(
        SECRET_TITLE
      );
      expect(ifinder.requests).toEqual([]);
      expect(refusals()).toEqual([]);
    }
  );

  test.each(cases)(
    'Given a link %s, when a reader without the grant lists the project in a chat, then the link is listed by its kind, unnamed, and left out of the catalog',
    async (_label, state) => {
      const project = await linkWhoseOriginal(state);

      const { items } = await provider.list(project, { user: NONE });
      const { unavailable } = await provider.loadAll(project, { user: NONE });
      const plan = await planKnowledgeScope([{ project, mode: 'tools', origin: 'chat' }], {
        model: { contextWindow: 128000, supportsTools: true },
        settings: {},
        ctx: { user: NONE, chatId: 'chat-x', language: 'en' }
      });

      expect(items).toEqual([
        expect.objectContaining({
          id: 'itm_link',
          kind: 'project-item',
          name: LINK_KIND_NAME,
          title: null,
          url: null,
          unavailable: true
        })
      ]);
      expect(unavailable).toEqual([expect.objectContaining({ document: 'itm_link' })]);
      expect(unavailable[0].name).toBeUndefined();
      expect(plan.projects[0].catalog).toEqual([]);
      expect(JSON.stringify({ items, unavailable, plan })).not.toContain(SECRET_TITLE);
      expect(ifinder.requests).toEqual([]);
    }
  );

  test.each(cases)(
    'Given a link %s, when a reader whose groups grant iFinder opens its details and lists it, then both name it as before (control)',
    async (_label, state) => {
      const project = await linkWhoseOriginal(state);

      const details = await projectSource.metadata({
        ref: { id: 'itm_link', scope: project.id },
        user: BEA
      });
      const { items } = await provider.list(project, { user: BEA });
      const { unavailable } = await provider.loadAll(project, { user: BEA });

      expect(details.title).toBe(SECRET_TITLE);
      expect(items[0]).toMatchObject({ id: 'itm_link', name: SECRET_TITLE });
      expect(items[0].unavailable).toBeUndefined();
      expect(unavailable).toEqual([
        expect.objectContaining({ document: 'itm_link', name: SECRET_TITLE })
      ]);
    }
  );

  test('Given a link that is not ready, when a reader without the grant lists what could not be read, then it is unnamed, as its original is not loaded; a granted reader sees the name', async () => {
    const sourceId = await projectOf(ADA, 'Source', [ifinderItem], [NONE, BEA]);
    const linkId = await projectOf(
      ADA,
      'Links',
      [linkTo(sourceId, { status: 'failed' })],
      [NONE, BEA]
    );
    const project = await getProjectRepository().get(linkId);

    const ungranted = (await provider.loadAll(project, { user: NONE })).unavailable;
    const granted = (await provider.loadAll(project, { user: BEA })).unavailable;

    expect(ungranted).toEqual([{ document: 'itm_link', reason: 'failed' }]);
    expect(granted).toEqual([{ document: 'itm_link', name: SECRET_TITLE, reason: 'failed' }]);
  });

  test('Given a ready link whose iFinder original is not ready, when a reader without the grant lists what could not be read, then the link is refused for the grant and unnamed; a granted reader still sees it not ready, by name', async () => {
    const sourceId = await projectOf(
      ADA,
      'Source',
      [{ ...ifinderItem, status: 'failed' }],
      [NONE, BEA]
    );
    const linkId = await projectOf(ADA, 'Links', [linkTo(sourceId)], [NONE, BEA]);
    const project = await getProjectRepository().get(linkId);
    ifinder.reset();

    const ungranted = (await provider.loadAll(project, { user: NONE })).unavailable;
    const granted = (await provider.loadAll(project, { user: BEA })).unavailable;

    expect(ungranted).toEqual([
      expect.objectContaining({ document: 'itm_link', reason: 'SOURCE_FORBIDDEN' })
    ]);
    expect(ungranted[0].name).toBeUndefined();
    expect(JSON.stringify(ungranted)).not.toContain(SECRET_TITLE);
    expect(granted).toEqual([
      expect.objectContaining({
        document: 'itm_link',
        name: SECRET_TITLE,
        reason: 'ITEM_NOT_READY'
      })
    ]);
    expect(ifinder.requests).toEqual([]);
  });

  test('Given a ready link whose uploaded original is not ready, when a reader without the grant lists what could not be read, then the link keeps its name (control)', async () => {
    const upload = { id: 'itm_doc', kind: 'upload', name: 'notes.txt', status: 'failed', ref: {} };
    const sourceId = await projectOf(ADA, 'Source', [upload], [NONE, BEA]);
    const linkId = await projectOf(
      ADA,
      'Links',
      [linkTo(sourceId, { name: 'notes.txt' })],
      [NONE, BEA]
    );
    const project = await getProjectRepository().get(linkId);

    const { unavailable } = await provider.loadAll(project, { user: NONE });

    expect(unavailable).toEqual([
      expect.objectContaining({ document: 'itm_link', name: 'notes.txt', reason: 'ITEM_NOT_READY' })
    ]);
  });

  test('Given a link to the iFinder item of a project the reader may open, when a reader without the grant lists the project, then the link is unnamed and out of the catalog', async () => {
    const sourceId = await projectOf(ADA, 'Source', [ifinderItem], [NONE, BEA]);
    const linkId = await projectOf(ADA, 'Links', [linkTo(sourceId)], [NONE, BEA]);
    const project = await getProjectRepository().get(linkId);
    ifinder.reset();

    const { items } = await provider.list(project, { user: NONE });
    const plan = await planKnowledgeScope([{ project, mode: 'tools', origin: 'chat' }], {
      model: { contextWindow: 128000, supportsTools: true },
      settings: {},
      ctx: { user: NONE, chatId: 'chat-x', language: 'en' }
    });

    expect(items[0]).toMatchObject({ id: 'itm_link', name: LINK_KIND_NAME, unavailable: true });
    expect(plan.projects[0].catalog).toEqual([]);
    expect(JSON.stringify({ items, plan })).not.toContain(SECRET_TITLE);
    expect(ifinder.requests).toEqual([]);
  });

  test('Given a link to an uploaded document of a project the reader may open, when a reader without the grant lists the project, then the link keeps its name (control: only iFinder and unknown originals are withheld)', async () => {
    const upload = { id: 'itm_doc', kind: 'upload', name: 'notes.txt', status: 'ready', ref: {} };
    const sourceId = await projectOf(ADA, 'Source', [upload], [NONE, BEA]);
    const linkId = await projectOf(
      ADA,
      'Links',
      [linkTo(sourceId, { name: 'notes.txt' })],
      [NONE, BEA]
    );
    const project = await getProjectRepository().get(linkId);

    const { items } = await provider.list(project, { user: NONE });

    expect(items[0]).toMatchObject({ id: 'itm_link', name: 'notes.txt' });
    expect(items[0].unavailable).toBeUndefined();
  });

  test('Given a link whose original is gone, when a reader without the grant asks for its details through the files route, then the answer is 403 with the code INTEGRATION_NOT_GRANTED and no name', async () => {
    const project = await linkWhoseOriginal('gone');

    const res = await request(filesAppFor(NONE))
      .get('/api/integrations/project/files/itm_link')
      .query({ scope: project.id });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'INTEGRATION_NOT_GRANTED' });
    expect(res.text).not.toContain(SECRET_TITLE);
  });
});
