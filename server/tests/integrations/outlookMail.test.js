// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Outlook mail (`com.intrafind/outlook-mail`) against a stand-in for Microsoft
 * Graph: which permission is asked for, which mailboxes may be opened, the
 * requests each action sends, and what comes back when a call fails. No action
 * ever calls a send endpoint.
 */
import { readFileSync } from 'node:fs';
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const httpFetch = jest.fn();
jest.unstable_mockModule('../../utils/httpConfig.js', () => ({ httpFetch }));
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('../../utils/logger.js', () => ({ default: logger }));

const installed = [];
jest.unstable_mockModule('../../configCache.js', () => ({
  default: { getIntegrations: () => ({ data: { installed } }) }
}));
jest.unstable_mockModule('../../services/CredentialService.js', () => ({
  default: { resolveSecret: () => 'shh', tryResolveSecret: ref => (ref === 'cred' ? 'shh' : '') }
}));

const connections = {
  resolve: jest.fn(),
  getUserTokens: jest.fn(),
  listUserConnections: jest.fn(async () => []),
  disconnect: jest.fn()
};
jest.unstable_mockModule(
  '../../services/integrations/auth/IntegrationConnectionService.js',
  () => ({ getIntegrationConnectionService: () => connections })
);

const {
  default: service,
  coversMailScope,
  htmlOfText,
  replyBody
} = await import('../../services/integrations/OutlookMailService.js');
const { mailScopeOf, outlookMailConfigFromInstance, resolveOutlookMailRedirectUri } =
  await import('../../services/integrations/outlookMailConfig.js');
const { default: connector } =
  await import('../../services/integrations/protocols/native/connectors/outlookMail/index.js');

const ID = 'AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0A_x=';
const SHARED = 'support@example.com';
const USER = { id: 'erin' };

function install(values = {}) {
  const instance = {
    id: 'mail',
    definition: 'com.intrafind/outlook-mail',
    enabled: true,
    values: { tenantId: 'tenant', clientId: 'client-1234', clientSecretRef: 'cred', ...values }
  };
  installed.splice(0, installed.length, instance);
  return instance;
}

const answer = (status, body) => ({
  ok: status < 400,
  status,
  json: async () => {
    if (body === undefined) throw new Error('no body');
    return body;
  }
});

/** The requests sent: `METHOD url`, decoded. */
const sent = () =>
  httpFetch.mock.calls.map(([url, options]) => ({
    method: options.method,
    url: decodeURIComponent(url.replace(/\+/g, ' ')).replace(
      'https://graph.microsoft.com/v1.0',
      ''
    ),
    rawUrl: url,
    body: options.body ? JSON.parse(options.body) : undefined,
    headers: options.headers
  }));

const run = (name, args, instance = installed[0]) =>
  connector.actions[name].run(args, { instance, values: instance.values, user: USER, params: {} });

beforeEach(() => {
  httpFetch.mockReset();
  Object.values(logger).forEach(fn => fn.mockClear());
  connections.resolve.mockReset().mockResolvedValue({
    ok: true,
    connection: { scopesGranted: ['Mail.ReadWrite.Shared', 'User.Read'] }
  });
  connections.getUserTokens.mockReset().mockResolvedValue({ accessToken: 'token-1' });
  install({ sharedMailboxes: [SHARED] });
});

describe('the shipped definition', () => {
  const definition = JSON.parse(
    readFileSync(
      new URL(
        '../../defaults/integration-definitions/com.intrafind__outlook-mail/integration.json',
        import.meta.url
      ),
      'utf8'
    )
  );

  it('is valid and names this connector and its actions', async () => {
    const { validateIntegrationDefinition } =
      await import('../../validators/integrationDefinitionSchema.js');
    expect(validateIntegrationDefinition(definition).success).toBe(true);
    expect(definition.protocol.module).toBe(connector.id);
    expect(Object.keys(connector.actions).sort()).toEqual(
      definition.actions.map(action => action.name).sort()
    );
  });
});

describe('what the sign-in asks for', () => {
  const scope = values => mailScopeOf(outlookMailConfigFromInstance(install(values)));

  it('asks for the least the settings need, and never for sending', async () => {
    expect(scope({ write: false })).toBe('Mail.Read');
    expect(scope({})).toBe('Mail.ReadWrite');
    expect(scope({ write: false, sharedMailboxes: [SHARED] })).toBe('Mail.Read.Shared');
    expect(scope({ sharedMailboxes: [SHARED] })).toBe('Mail.ReadWrite.Shared');
    const strategy = await service.oauthStrategy('mail').resolve({ purpose: 'authorize' });
    expect(strategy.scopes).toEqual(['User.Read', 'offline_access', 'Mail.ReadWrite.Shared']);
    expect(strategy.scopes.join(' ')).not.toMatch(/send/i);
  });

  it('accepts what covers the need, in either spelling Microsoft uses', () => {
    expect(coversMailScope(['https://graph.microsoft.com/mail.readwrite'], 'Mail.Read')).toBe(true);
    expect(coversMailScope(['Mail.ReadWrite.Shared'], 'Mail.ReadWrite')).toBe(true);
    expect(coversMailScope(['Mail.ReadWrite'], 'Mail.ReadWrite.Shared')).toBe(false);
    expect(coversMailScope(['Mail.Read'], 'Mail.ReadWrite')).toBe(false);
  });

  it('derives the redirect URI from the request, below the base path', () => {
    const req = {
      protocol: 'https',
      headers: {},
      get: name => (name.toLowerCase() === 'host' ? 'ihub.example.com' : undefined)
    };
    expect(resolveOutlookMailRedirectUri(req, { redirectUri: '' })).toMatch(
      /^https:\/\/ihub\.example\.com.*\/api\/integrations\/oauth\/callback$/
    );
    expect(() => resolveOutlookMailRedirectUri(null, { redirectUri: '' })).toThrow(/redirect URI/);
  });
});

describe('which mailboxes', () => {
  const parametersOf = instance =>
    connector.actions.list_messages.parameters({ instance, values: instance.values }).properties;

  it('offers the allowed ones as a choice, and no argument when there is only one', () => {
    expect(parametersOf(installed[0]).mailbox.enum).toEqual(['me', SHARED]);
    expect(parametersOf(install({}))).not.toHaveProperty('mailbox');
    expect(
      parametersOf(install({ ownMailbox: false, sharedMailboxes: [SHARED] }))
    ).not.toHaveProperty('mailbox');
  });

  it('names the mailbox of every write, so an approval covers that one only', async () => {
    const instance = install({ ownMailbox: false, sharedMailboxes: [SHARED] });
    for (const name of ['set_categories', 'create_reply_draft', 'create_draft']) {
      const { mailbox } = connector.actions[name].parameters({
        instance,
        values: instance.values
      }).properties;
      expect(mailbox).toMatchObject({ enum: [SHARED], default: SHARED });
    }
    install({ ownMailbox: false, sharedMailboxes: ['other@example.com'] });
    const approved = { mailbox: SHARED, subject: 'S', text: 'T' };
    expect(await run('create_draft', approved)).toMatchObject({ code: 'MAILBOX_NOT_ALLOWED' });
    expect(httpFetch).not.toHaveBeenCalled();
  });

  it('opens the own mailbox by default and a shared one by its address', async () => {
    httpFetch.mockImplementation(async () => answer(200, { value: [] }));
    await run('list_messages', {});
    await run('list_messages', { mailbox: ' Support@Example.com ' });
    expect(sent()[0].url).toMatch(/^\/me\/mailFolders\/inbox\/messages\?/);
    expect(sent()[1].url).toMatch(/^\/users\/support@example\.com\/mailFolders\/inbox/);
  });

  it('opens the shared mailbox by default when the own one is switched off', async () => {
    install({ ownMailbox: false, sharedMailboxes: [SHARED] });
    httpFetch.mockResolvedValue(answer(200, { value: [] }));
    expect((await run('list_messages', {})).mailbox).toBe(SHARED);
    expect(await run('list_messages', { mailbox: 'me' })).toMatchObject({
      error: true,
      code: 'MAILBOX_NOT_ALLOWED'
    });
  });

  it('refuses a mailbox the admin did not list, before anything is sent', async () => {
    for (const mailbox of ['boss@example.com', '../users/boss@example.com']) {
      expect(await run('read_message', { mailbox, messageId: ID })).toMatchObject({
        error: true,
        code: 'MAILBOX_NOT_ALLOWED'
      });
    }
    expect(httpFetch).not.toHaveBeenCalled();
  });
});

describe('reading', () => {
  const MESSAGE = {
    id: ID,
    subject: 'Offer',
    from: { emailAddress: { name: 'Ada', address: 'ada@example.org' } },
    toRecipients: [{ emailAddress: { address: 'me@example.com' } }],
    receivedDateTime: '2026-12-22T10:00:00Z',
    hasAttachments: true,
    bodyPreview: 'Hello'
  };

  it('lists with the sorted property first in the filter', async () => {
    httpFetch.mockResolvedValue(answer(200, { value: [MESSAGE], '@odata.nextLink': 'x' }));
    const result = await run('list_messages', {
      unreadOnly: true,
      since: '2026-12-22',
      from: "o'neil@example.org",
      limit: 500
    });
    const url = new URL(sent()[0].rawUrl);
    expect(url.searchParams.get('$filter')).toBe(
      "receivedDateTime ge 2026-12-22T00:00:00.000Z and isRead eq false and from/emailAddress/address eq 'o''neil@example.org'"
    );
    expect(url.searchParams.get('$top')).toBe('50');
    expect(result.messages[0]).toMatchObject({ id: ID, from: 'Ada <ada@example.org>' });
    expect(result.more).toBe(true);
  });

  it('keeps search words inside the quotes', async () => {
    httpFetch.mockResolvedValue(answer(200, { value: [] }));
    await run('search_messages', { query: 'subject:"big offer"' });
    const params = new URL(sent()[0].rawUrl).searchParams;
    expect(params.get('$search')).toBe('"subject:\\"big offer\\""');
    expect(params.has('$orderby')).toBe(false);
  });

  it('reads the text and names the attachments that are not inline', async () => {
    httpFetch
      .mockResolvedValueOnce(
        answer(200, {
          ...MESSAGE,
          body: { contentType: 'html', content: '<p>Hi<img src="x"></p>' }
        })
      )
      .mockResolvedValueOnce(
        answer(200, {
          value: [
            { name: 'offer.pdf', contentType: 'application/pdf', size: 5, isInline: false },
            { name: 'logo.png', isInline: true }
          ]
        })
      );
    const result = await run('read_message', { messageId: ID });
    expect(result.text).toBe('Hi');
    expect(result.attachments).toEqual([
      { name: 'offer.pdf', contentType: 'application/pdf', size: 5 }
    ]);
  });

  it('refuses an id that would change the path', async () => {
    for (const messageId of ['../../../users/x', 'a?b', '', undefined, 'aaaaaaaaaaaa/send?x']) {
      expect(await run('read_message', { messageId })).toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(httpFetch).not.toHaveBeenCalled();
  });
});

describe('looking for new mail', () => {
  const look = (extra = {}) =>
    service.newMessages({
      since: Date.parse('2026-12-23T08:00:00Z'),
      known: new Set(['seen']),
      limit: 2,
      installationId: 'mail',
      user: USER,
      mailbox: SHARED,
      ...extra
    });
  const message = id => ({ id, receivedDateTime: '2026-12-23T08:01:00Z' });

  it('reads ids and times of the inbox, the oldest first, and leaves out known ones', async () => {
    httpFetch.mockResolvedValue(answer(200, { value: ['seen', 'a', 'b', 'c'].map(message) }));
    expect(await look()).toEqual([
      { id: 'a', receivedAt: '2026-12-23T08:01:00Z' },
      { id: 'b', receivedAt: '2026-12-23T08:01:00Z' }
    ]);
    const [{ url }] = sent();
    expect(url).toContain(`/users/${SHARED}/mailFolders/inbox/messages?`);
    expect(url).toContain('$filter=receivedDateTime ge 2026-12-23T08:00:00.000Z');
    expect(url).toContain('$orderby=receivedDateTime asc');
    expect(url).toContain('$select=id,receivedDateTime');
  });

  it('reads on while a page holds known mail only', async () => {
    httpFetch
      .mockResolvedValueOnce(answer(200, { value: Array(100).fill(message('seen')) }))
      .mockResolvedValueOnce(answer(200, { value: [message('a')] }));
    expect((await look()).map(({ id }) => id)).toEqual(['a']);
    expect(sent()[1].url).toContain('$skip=100');
  });
});

describe('the mailboxes offered for a workflow', () => {
  const allowed = () => true;

  it('names them and whether the person is connected', async () => {
    const { listMailSources } = await import('../../services/workflow/triggers/mailSources.js');
    expect(await listMailSources(USER, { mayUse: allowed })).toEqual([
      expect.objectContaining({ id: 'mail', mailboxes: ['me', SHARED], connected: true })
    ]);
    connections.resolve.mockResolvedValue({ ok: false });
    expect((await listMailSources(USER, { mayUse: allowed }))[0].connected).toBe(false);
  });

  it('offers none without access, sign-in or a working installation', async () => {
    const { listMailSources } = await import('../../services/workflow/triggers/mailSources.js');
    expect(await listMailSources(USER, { mayUse: () => false })).toEqual([]);
    expect(await listMailSources({ id: 'anonymous' }, { mayUse: allowed })).toEqual([]);
    install().enabled = false;
    expect(await listMailSources(USER, { mayUse: allowed })).toEqual([]);
  });
});

describe('writing', () => {
  it('adds categories to the ones that are there, or replaces them', async () => {
    httpFetch
      .mockResolvedValueOnce(answer(200, { categories: ['Red'] }))
      .mockResolvedValueOnce(answer(200, { id: ID, categories: ['Red', 'Invoice'], isRead: true }))
      .mockResolvedValueOnce(answer(200, { id: ID, categories: ['Invoice'] }));
    await run('set_categories', { messageId: ID, categories: ['Invoice'], markAsRead: true });
    await run('set_categories', { messageId: ID, categories: ['Invoice'], replace: true });
    expect(sent()[1]).toMatchObject({
      method: 'PATCH',
      body: { categories: ['Red', 'Invoice'], isRead: true }
    });
    expect(sent()[2].body).toEqual({ categories: ['Invoice'] });
  });

  it('keeps a category someone adds meanwhile, and writes in any case on the last try', async () => {
    const read = (etag, ...categories) => answer(200, { '@odata.etag': etag, categories });
    httpFetch
      .mockResolvedValueOnce(read('e1', 'Red'))
      .mockResolvedValueOnce(answer(412, {}))
      .mockResolvedValueOnce(read('e2', 'Red', 'Urgent'))
      .mockResolvedValueOnce(answer(412, {}))
      .mockResolvedValueOnce(read('e3', 'Red', 'Urgent'))
      .mockResolvedValueOnce(answer(200, { id: ID, categories: ['Red', 'Urgent', 'Invoice'] }));
    const result = await run('set_categories', { messageId: ID, categories: ['Invoice'] });
    expect(result.categories).toEqual(['Red', 'Urgent', 'Invoice']);
    expect(
      sent()
        .filter(({ method }) => method === 'PATCH')
        .map(({ headers }) => headers['If-Match'])
    ).toEqual(['e1', 'e2', undefined]);
    expect(sent()[5].body.categories).toEqual(['Red', 'Urgent', 'Invoice']);
  });

  it('saves a reply above the quoted mail, in the mailbox of the message, and sends nothing', async () => {
    httpFetch
      .mockResolvedValueOnce(
        answer(201, {
          id: 'DRAFT-0000000001',
          subject: 'RE: Offer',
          webLink: 'https://outlook/x',
          body: { contentType: 'html', content: '<html><body lang="en"><hr>old</body></html>' }
        })
      )
      .mockResolvedValueOnce(answer(200, { id: 'DRAFT-0000000001' }));
    const result = await run('create_reply_draft', {
      mailbox: SHARED,
      messageId: ID,
      text: 'Hello <Ada>\n\nBye'
    });
    expect(sent()[0]).toMatchObject({
      method: 'POST',
      url: `/users/${SHARED}/messages/${ID}/createReply`
    });
    expect(sent()[1]).toMatchObject({
      method: 'PATCH',
      url: `/users/${SHARED}/messages/DRAFT-0000000001`
    });
    expect(sent()[1].body.body.content).toBe(
      '<html><body lang="en"><p>Hello &lt;Ada&gt;</p><p>Bye</p><hr>old</body></html>'
    );
    expect(result).toMatchObject({ sent: false, webLink: 'https://outlook/x', mailbox: SHARED });
    expect(sent().some(({ url }) => /\/send/i.test(url))).toBe(false);
  });

  it('removes the empty draft when the answer cannot be written into it', async () => {
    httpFetch
      .mockResolvedValueOnce(answer(201, { id: 'DRAFT-0000000001', body: {} }))
      .mockResolvedValueOnce(answer(500, {}))
      .mockResolvedValueOnce(answer(204));
    expect(await run('create_reply_draft', { messageId: ID, text: 'Hi' })).toMatchObject({
      error: true,
      code: 'MAIL_REQUEST_FAILED'
    });
    expect(sent()[2]).toMatchObject({ method: 'DELETE', url: '/me/messages/DRAFT-0000000001' });
  });

  it('names the draft that could not be removed', async () => {
    httpFetch
      .mockResolvedValueOnce(answer(201, { id: 'DRAFT-0000000001', body: {} }))
      .mockResolvedValue(answer(503, {}));
    const result = await run('create_reply_draft', { messageId: ID, text: 'Hi' });
    expect(result.code).toBe('MAIL_REQUEST_FAILED');
    expect(result.message).toContain('DRAFT-0000000001');
  });

  it('starts no write after a stop, and cleans up a draft it had begun', async () => {
    const stop = new AbortController();
    httpFetch.mockImplementationOnce(async () => {
      stop.abort();
      return answer(201, { id: 'DRAFT-0000000001', body: {} });
    });
    httpFetch.mockResolvedValue(answer(204));
    const call = () =>
      connector.actions.create_reply_draft.run(
        { messageId: ID, text: 'Hi' },
        { instance: installed[0], user: USER, params: {}, signal: stop.signal }
      );
    expect(await call()).toMatchObject({ error: true, code: 'CANCELLED' });
    expect(sent().map(({ method }) => method)).toEqual(['POST', 'DELETE']);
    expect(await call()).toMatchObject({ code: 'CANCELLED' });
    expect(httpFetch).toHaveBeenCalledTimes(2);
  });

  it('saves a new draft and refuses what is no address', async () => {
    httpFetch.mockResolvedValue(answer(201, { id: 'd', subject: 'S' }));
    await run('create_draft', { to: ['ada@example.org'], subject: 'S', text: 'T' });
    expect(sent()[0]).toMatchObject({
      method: 'POST',
      url: '/me/messages',
      body: { toRecipients: [{ emailAddress: { address: 'ada@example.org' } }] }
    });
    expect(await run('create_draft', { to: ['Ada'], subject: 'S', text: 'T' })).toMatchObject({
      code: 'INVALID_ARGUMENT'
    });
  });

  it('refuses every write when the admin allows reading only', async () => {
    install({ write: false });
    for (const [name, args] of [
      ['set_categories', { messageId: ID, categories: ['A'] }],
      ['create_reply_draft', { messageId: ID, text: 'x' }],
      ['create_draft', { subject: 'x', text: 'x' }]
    ]) {
      expect(await run(name, args)).toMatchObject({ error: true, code: 'MAIL_READ_ONLY' });
    }
    expect(httpFetch).not.toHaveBeenCalled();
  });

  it('writes plain text as escaped HTML, and keeps a text draft text', () => {
    expect(htmlOfText('a\nb\r\n\r\n<c> & "d"')).toBe(
      '<p>a<br>b</p><p>&lt;c&gt; &amp; &quot;d&quot;</p>'
    );
    expect(replyBody({ contentType: 'text', content: 'old' }, 'new')).toEqual({
      contentType: 'text',
      content: 'new\n\nold'
    });
  });
});

describe('when a call cannot be made', () => {
  it('asks to connect, before Microsoft is asked', async () => {
    connections.resolve.mockResolvedValue({
      ok: false,
      error: {
        code: 'INTEGRATION_AUTH_REQUIRED',
        integration: 'mail',
        reason: 'not_connected',
        message: 'Connect Outlook Mail to continue'
      }
    });
    expect(await run('list_messages', {})).toMatchObject({
      error: 'INTEGRATION_AUTH_REQUIRED',
      integration: 'mail',
      reason: 'not_connected'
    });
    expect(httpFetch).not.toHaveBeenCalled();
  });

  it('asks to reconnect when a shared mailbox was added after the sign-in', async () => {
    connections.resolve.mockResolvedValue({
      ok: true,
      connection: { scopesGranted: ['Mail.ReadWrite'] }
    });
    expect(await run('list_messages', {})).toMatchObject({
      error: 'INTEGRATION_AUTH_REQUIRED',
      reason: 'insufficient_scope',
      scopes: ['User.Read', 'offline_access', 'Mail.ReadWrite.Shared']
    });
  });

  it('renews the token once after a 401, then asks to reconnect', async () => {
    httpFetch.mockImplementation(async () => answer(401, {}));
    expect(await run('list_messages', {})).toMatchObject({ reason: 'expired' });
    expect(httpFetch).toHaveBeenCalledTimes(2);
    expect(connections.getUserTokens).toHaveBeenLastCalledWith(
      expect.objectContaining({ forceRefresh: true, usedAccessToken: 'token-1' })
    );
  });

  it('says that Exchange gives no access, and logs no address and no text of Graph', async () => {
    httpFetch.mockResolvedValue(
      answer(403, { error: { code: 'ErrorAccessDenied', message: `no access to ${SHARED}` } })
    );
    const result = await run('read_message', { mailbox: SHARED, messageId: ID });
    expect(result).toMatchObject({ error: true, code: 'MAIL_ACCESS_DENIED' });
    expect(result.message).toMatch(/Exchange/);
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain('ErrorAccessDenied');
    expect(logged).not.toContain(SHARED);
    expect(logged).not.toContain(ID);
  });

  it('reports a network failure without its details', async () => {
    httpFetch.mockRejectedValue(new Error(`connect failed for /users/${SHARED}`));
    expect(await run('list_messages', {})).toEqual({
      error: true,
      code: 'MAIL_UNREACHABLE',
      message: 'Microsoft Graph could not be reached'
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(SHARED);
  });
});

describe('the installation test', () => {
  it('names the permissions to add and the mailboxes', async () => {
    httpFetch.mockResolvedValue(answer(200, {}));
    const steps = await connector.test({ instance: installed[0], values: installed[0].values });
    const by = Object.fromEntries(steps.map(step => [step.id, step]));
    expect(by.client.status).toBe('ok');
    expect(by.permissions.message).toContain('Mail.ReadWrite.Shared');
    expect(by.mailboxes.message).toContain(SHARED);
    expect(by.reachability.status).toBe('ok');
  });

  it('fails on an entry that is no address, and when no mailbox is left', async () => {
    httpFetch.mockResolvedValue(answer(200, {}));
    const check = async values =>
      (await connector.test({ instance: installed[0], values })).find(s => s.id === 'mailboxes');
    expect((await check({ sharedMailboxes: ['support'] })).status).toBe('fail');
    expect((await check({ ownMailbox: false })).status).toBe('fail');
  });
});
