// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Built-in connector of `com.intrafind/outlook-mail`: Outlook mail as actions
 * for chats, agents and workflows, every call as the signed-in user with the
 * Microsoft account they connected (`POST /api/integrations/<id>/_connect`).
 * No action sends mail. Two actions read the person's own calendar; the
 * definition offers them only when the admin switched the calendar on.
 *
 * The `mailbox` argument lists exactly the mailboxes the installation offers,
 * so a form shows them as a choice and a model cannot name another one (the
 * service refuses it too). With one mailbox, reading has no such argument. A
 * write always has it: an approval then names the mailbox, and the approved call
 * goes to that one, also when the admin changes the list meanwhile.
 */
import credentialService from '../../../../../CredentialService.js';
import { httpFetch } from '../../../../../../utils/httpConfig.js';
import outlookMail, {
  MAIL_FOLDERS,
  MAX_MESSAGES,
  OutlookMailError
} from '../../../../OutlookMailService.js';
import { DEFAULT_EVENTS, MAX_DAYS, MAX_EVENTS } from '../../../../outlookCalendar.js';
import {
  OUTLOOK_MAIL_CALLBACK_PATH,
  invalidMailboxesOf,
  isOutlookMailConfigured,
  mailboxesOf,
  outlookMailConfigFromInstance,
  outlookMailScopes,
  resolveOutlookMailRedirectUri
} from '../../../../outlookMailConfig.js';
import { getIntegrationConnectionService } from '../../../../auth/IntegrationConnectionService.js';
import {
  integrationAuthRequiredResult,
  isIntegrationAuthRequired
} from '../../../../auth/integrationAuthRequired.js';
import { isUnavailableError } from '../../../../oauthRefreshError.js';

const TEST_TIMEOUT_MS = 10_000;
const COUNT_REFRESH_MS = 30_000;

const MESSAGE_ID = {
  type: 'string',
  title: { en: 'Message id', de: 'Nachrichten-ID' },
  description: {
    en: 'The id of the message, as listing or searching returned it',
    de: 'Die ID der Nachricht, wie Auflisten oder Suchen sie geliefert hat'
  }
};

const LIMIT = {
  type: 'integer',
  title: { en: 'Maximum number', de: 'Höchstzahl' },
  minimum: 1,
  maximum: MAX_MESSAGES,
  default: 20,
  description: {
    en: 'The most messages to return',
    de: 'Wie viele Nachrichten höchstens geliefert werden'
  }
};

const TEXT = {
  type: 'string',
  title: { en: 'Text', de: 'Text' },
  description: {
    en: 'The text of the mail as plain text, without Markdown or HTML; a blank line starts a paragraph',
    de: 'Der Text der Mail als reiner Text, ohne Markdown oder HTML; eine Leerzeile beginnt einen Absatz'
  }
};

const TIME_ZONE = {
  type: 'string',
  title: { en: 'Time zone', de: 'Zeitzone' },
  description: {
    en: "IANA name such as Europe/Berlin. Leave it out in a chat: iHub then uses the person's time zone. Without one the times are in UTC",
    de: 'IANA-Name wie Europe/Berlin. Im Chat weglassen: iHub nutzt dann die Zeitzone der Person. Ohne Angabe gilt UTC'
  }
};

const ADDRESSES = {
  type: 'array',
  items: { type: 'string' }
};

/** The `mailbox` argument of an installation; a read has none when there is no choice. */
function mailboxParameter({ instance, values }, writes) {
  const offered = mailboxesOf(outlookMailConfigFromInstance(instance, values));
  if (offered.length < (writes ? 1 : 2)) return {};
  return {
    mailbox: {
      type: 'string',
      title: { en: 'Mailbox', de: 'Postfach' },
      enum: offered,
      default: offered[0],
      description: {
        en: 'The mailbox: "me" is the person\'s own, an address is a shared mailbox. A message id belongs to the mailbox it was read from',
        de: 'Das Postfach: „me“ ist das eigene, eine Adresse ein freigegebenes Postfach. Eine Nachrichten-ID gehört zu dem Postfach, aus dem sie gelesen wurde'
      }
    }
  };
}

/** What a failed call returns: "connect first", or a failure with a safe message. */
function failureResult(error, installationId) {
  if (isIntegrationAuthRequired(error)) {
    return integrationAuthRequiredResult({
      integration: error.integration || installationId,
      reason: error.reason,
      message: error.message,
      connectUrl: error.connectUrl || undefined,
      scopes: error.scopes || undefined
    });
  }
  if (error instanceof OutlookMailError) {
    return { error: true, code: error.code, message: error.message };
  }
  if (isUnavailableError(error)) {
    return {
      error: true,
      code: 'MAIL_UNREACHABLE',
      message: 'The Microsoft sign-in could not be renewed right now. Try again later.'
    };
  }
  throw error;
}

function action(method, properties, required = [], { writes = false, calendar = false } = {}) {
  return {
    parameters: ctx => ({
      type: 'object',
      properties: { ...(calendar ? {} : mailboxParameter(ctx, writes)), ...properties },
      required
    }),
    async run(args, ctx) {
      try {
        return await outlookMail[method]({
          ...args,
          installationId: ctx.instance.id,
          user: ctx.user ?? ctx.params?.user,
          signal: ctx.signal,
          ...(calendar ? { clientTimezone: ctx.params?.clientTimezone } : {})
        });
      } catch (error) {
        return failureResult(error, ctx.instance.id);
      }
    }
  };
}

const actions = {
  list_messages: action('listMessages', {
    folder: {
      type: 'string',
      title: { en: 'Folder', de: 'Ordner' },
      enum: [...MAIL_FOLDERS],
      default: 'inbox',
      description: { en: 'The folder to list', de: 'Der Ordner, der aufgelistet wird' }
    },
    unreadOnly: {
      type: 'boolean',
      title: { en: 'Only unread', de: 'Nur ungelesene' },
      default: false,
      description: { en: 'Leave out read messages', de: 'Gelesene Nachrichten weglassen' }
    },
    since: {
      type: 'string',
      title: { en: 'Received since', de: 'Empfangen seit' },
      description: {
        en: 'Only messages received at or after this time, in ISO 8601, e.g. 2026-12-01T08:00:00Z',
        de: 'Nur Nachrichten ab diesem Zeitpunkt, in ISO 8601, z. B. 2026-12-01T08:00:00Z'
      }
    },
    from: {
      type: 'string',
      title: { en: 'Sender', de: 'Absender' },
      description: {
        en: 'Only messages from exactly this e-mail address',
        de: 'Nur Nachrichten von genau dieser E-Mail-Adresse'
      }
    },
    limit: LIMIT
  }),
  search_messages: action(
    'searchMessages',
    {
      query: {
        type: 'string',
        title: { en: 'Search words', de: 'Suchwörter' },
        description: {
          en: 'Words to find in sender, subject and text; may use from:, subject: and received: as in Outlook',
          de: 'Wörter in Absender, Betreff und Text; from:, subject: und received: wie in Outlook möglich'
        }
      },
      limit: LIMIT
    },
    ['query']
  ),
  read_message: action('readMessage', { messageId: MESSAGE_ID }, ['messageId']),
  read_attachment: action(
    'readAttachment',
    {
      messageId: MESSAGE_ID,
      attachmentId: {
        type: 'string',
        title: { en: 'Attachment id', de: 'Anhang-ID' },
        description: {
          en: 'The id of the attachment, as reading the message returned it',
          de: 'Die ID des Anhangs, wie das Lesen der Nachricht sie geliefert hat'
        }
      },
      part: {
        type: 'integer',
        title: { en: 'Part', de: 'Teil' },
        minimum: 1,
        default: 1,
        description: {
          en: 'Which part of a long text; the result says how many there are',
          de: 'Welcher Teil eines langen Textes; das Ergebnis nennt die Anzahl'
        }
      }
    },
    ['messageId', 'attachmentId']
  ),
  list_events: action(
    'listEvents',
    {
      date: {
        type: 'string',
        title: { en: 'Day', de: 'Tag' },
        default: 'today',
        description: {
          en: '"today", "tomorrow" or a day as YYYY-MM-DD; with more than one day, the first of them',
          de: '„today“ (heute), „tomorrow“ (morgen) oder ein Tag als JJJJ-MM-TT; bei mehreren Tagen der erste'
        }
      },
      days: {
        type: 'integer',
        title: { en: 'Number of days', de: 'Anzahl Tage' },
        minimum: 1,
        maximum: MAX_DAYS,
        default: 1,
        description: { en: 'How many days to list', de: 'Wie viele Tage aufgelistet werden' }
      },
      upcomingOnly: {
        type: 'boolean',
        title: { en: 'Only running and upcoming', de: 'Nur laufende und kommende' },
        default: false,
        description: {
          en: 'Leave out events that are over',
          de: 'Termine weglassen, die schon vorbei sind'
        }
      },
      timeZone: TIME_ZONE,
      limit: {
        ...LIMIT,
        maximum: MAX_EVENTS,
        default: DEFAULT_EVENTS,
        description: {
          en: 'The most events to return',
          de: 'Wie viele Termine höchstens geliefert werden'
        }
      }
    },
    [],
    { calendar: true }
  ),
  read_event: action(
    'readEvent',
    {
      eventId: {
        type: 'string',
        title: { en: 'Event id', de: 'Termin-ID' },
        description: {
          en: 'The id of the event, as listing returned it',
          de: 'Die ID des Termins, wie Auflisten sie geliefert hat'
        }
      },
      timeZone: TIME_ZONE
    },
    ['eventId'],
    { calendar: true }
  ),
  set_categories: action(
    'setCategories',
    {
      messageId: MESSAGE_ID,
      categories: {
        ...ADDRESSES,
        title: { en: 'Categories', de: 'Kategorien' },
        description: {
          en: 'The Outlook categories to set, by name',
          de: 'Die Outlook-Kategorien, nach Namen'
        }
      },
      replace: {
        type: 'boolean',
        title: { en: 'Replace the existing ones', de: 'Vorhandene ersetzen' },
        default: false,
        description: {
          en: 'Remove the categories the message already has',
          de: 'Kategorien entfernen, die die Nachricht schon hat'
        }
      },
      markAsRead: {
        type: 'boolean',
        title: { en: 'Mark as read', de: 'Als gelesen markieren' },
        default: false,
        description: {
          en: 'Also mark the message as read',
          de: 'Die Nachricht auch als gelesen markieren'
        }
      }
    },
    ['messageId', 'categories'],
    { writes: true }
  ),
  create_reply_draft: action(
    'createReplyDraft',
    {
      messageId: MESSAGE_ID,
      text: TEXT,
      replyAll: {
        type: 'boolean',
        title: { en: 'Reply to all', de: 'Allen antworten' },
        default: false,
        description: {
          en: 'Address the draft to everyone on the mail, not only the sender',
          de: 'Den Entwurf an alle Beteiligten richten, nicht nur an den Absender'
        }
      }
    },
    ['messageId', 'text'],
    { writes: true }
  ),
  create_draft: action(
    'createDraft',
    {
      to: {
        ...ADDRESSES,
        title: { en: 'To', de: 'An' },
        description: { en: 'E-mail addresses', de: 'E-Mail-Adressen' }
      },
      cc: {
        ...ADDRESSES,
        title: { en: 'Cc', de: 'Cc' },
        description: { en: 'E-mail addresses', de: 'E-Mail-Adressen' }
      },
      subject: {
        type: 'string',
        title: { en: 'Subject', de: 'Betreff' },
        description: { en: 'The subject of the mail', de: 'Der Betreff der Mail' }
      },
      text: TEXT
    },
    ['subject', 'text'],
    { writes: true }
  )
};

/** Per installation: how many users are connected, re-counted at most every 30 s. */
const counts = new Map();

function refreshCount(installationId) {
  const entry = counts.get(installationId);
  if (entry && Date.now() - entry.at < COUNT_REFRESH_MS) return;
  counts.set(installationId, { value: entry?.value ?? 0, at: Date.now() });
  getIntegrationConnectionService()
    .listUserConnections(installationId)
    .then(list => setCount(installationId, list))
    .catch(() => {});
}

function setCount(installationId, connections) {
  counts.set(installationId, {
    value: connections.filter(c => !c.expired).length,
    at: Date.now()
  });
}

function clientStep(cfg) {
  const step = { id: 'client', label: 'App registration' };
  const fail = message => ({ ...step, status: 'fail', message });
  if (!cfg.tenantId) return fail('No tenant id');
  if (!cfg.clientId) return fail('No client id');
  if (!cfg.clientSecretRef) return fail('No client secret credential');
  if (!credentialService.tryResolveSecret(cfg.clientSecretRef)) {
    return fail(`Credential "${cfg.clientSecretRef}" has no value or does not exist`);
  }
  return {
    ...step,
    status: 'ok',
    message: `Tenant ${cfg.tenantId}, client ${cfg.clientId.slice(0, 8)}… with secret`
  };
}

function mailboxStep(cfg, values) {
  const step = { id: 'mailboxes', label: 'Mailboxes' };
  const wrong = invalidMailboxesOf(values?.sharedMailboxes);
  if (wrong.length > 0) {
    return { ...step, status: 'fail', message: `Not an e-mail address: ${wrong.join(', ')}` };
  }
  if (mailboxesOf(cfg).length === 0) {
    return {
      ...step,
      status: 'fail',
      message: 'No mailbox: allow people their own mailbox or list a shared one'
    };
  }
  const parts = [
    ...(cfg.ownMailbox ? ["each person's own mailbox"] : []),
    ...(cfg.sharedMailboxes.length > 0 ? [`shared: ${cfg.sharedMailboxes.join(', ')}`] : [])
  ];
  return { ...step, status: 'ok', message: parts.join('; ') };
}

function redirectStep(cfg, req) {
  const step = { id: 'redirect', label: 'Redirect URI' };
  try {
    const uri = resolveOutlookMailRedirectUri(req, cfg);
    const ok = new URL(uri).pathname.endsWith(OUTLOOK_MAIL_CALLBACK_PATH);
    return {
      ...step,
      status: ok ? 'ok' : 'warn',
      message: ok
        ? `Register ${uri} in the app registration`
        : `${uri} should end in ${OUTLOOK_MAIL_CALLBACK_PATH}`
    };
  } catch {
    return {
      ...step,
      status: 'warn',
      message: `Register <scheme>://<host><base path>${OUTLOOK_MAIL_CALLBACK_PATH} in the app registration`
    };
  }
}

async function reachabilityStep(cfg) {
  const step = { id: 'reachability', label: 'login.microsoftonline.com' };
  const started = Date.now();
  try {
    const response = await httpFetch(
      `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/v2.0/.well-known/openid-configuration`,
      { redirect: 'manual', signal: AbortSignal.timeout(TEST_TIMEOUT_MS) }
    );
    return {
      ...step,
      status: response.ok ? 'ok' : 'fail',
      message: response.ok
        ? `Tenant found in ${Date.now() - started} ms`
        : `HTTP ${response.status}: check the tenant id`
    };
  } catch {
    return {
      ...step,
      status: 'fail',
      message: 'No answer',
      hints: [
        'Check the outbound proxy and firewall rules for login.microsoftonline.com and graph.microsoft.com'
      ]
    };
  }
}

/** The installation test. The sign-in itself needs a browser, so it is not run. */
async function test({ instance, values, req }) {
  const cfg = outlookMailConfigFromInstance({ ...instance, enabled: true }, values);
  const steps = [clientStep(cfg), mailboxStep(cfg, values), redirectStep(cfg, req)];
  steps.push({
    id: 'permissions',
    label: 'Microsoft Graph permissions',
    status: 'ok',
    message: `Add these delegated permissions: ${outlookMailScopes(cfg).join(', ')}`
  });
  if (steps[0].status !== 'fail') steps.push(await reachabilityStep(cfg));
  if (instance?.id) {
    const connections = await getIntegrationConnectionService().listUserConnections(instance.id);
    setCount(instance.id, connections);
    steps.push({
      id: 'connections',
      label: 'Connected users',
      status: 'ok',
      message: `${connections.filter(c => !c.expired).length} user(s) connected`
    });
  }
  return steps;
}

export default {
  id: 'outlookMail',
  actions,
  /** Searching mail is a search of the connected system, never of the web. */
  activity: { search_messages: { kind: 'search', origin: 'integration' } },
  test,
  status(instance) {
    if (instance?.id) refreshCount(instance.id);
    return {
      connected: isOutlookMailConfigured(outlookMailConfigFromInstance(instance)),
      perUser: true,
      userConnections: counts.get(instance?.id)?.value ?? 0
    };
  },
  async listConnections(instance) {
    const connections = await getIntegrationConnectionService().listUserConnections(instance.id);
    setCount(instance.id, connections);
    return connections;
  },
  async disconnectUser(instance, userId, { req } = {}) {
    const { removed } = await getIntegrationConnectionService().disconnect({
      installationId: instance.id,
      userId,
      req
    });
    return { removed: Boolean(removed) };
  },
  invalidate() {},
  onChanged() {}
};
