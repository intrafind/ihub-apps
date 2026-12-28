// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Outlook mail through Microsoft Graph, as the signed-in user: list, search
 * and read messages, set categories, save drafts. With the calendar switched
 * on also the events of the person's own calendar, to read only. It never sends: no method
 * calls a send endpoint, and the sign-in never asks for `Mail.Send`.
 *
 * A mailbox is the person's own (`me`) or a shared mailbox the admin listed on
 * the installation. For a shared one Exchange decides: the person needs access
 * to it there.
 *
 * Log lines carry the HTTP status and Graph's error code only, never an
 * address, a message id, a query or Graph's message text.
 *
 * @module services/integrations/OutlookMailService
 */
import { httpFetch } from '../../utils/httpConfig.js';
import logger from '../../utils/logger.js';
import { EML_MIME, ExtractionError, extractText } from '../projects/extractText.js';
import { formatZonedIso } from '../scheduler/schedule.js';
import credentialService from '../CredentialService.js';
import { createFixedEndpointStrategy } from './auth/strategies/fixedEndpoint.js';
import { getIntegrationConnectionService } from './auth/IntegrationConnectionService.js';
import {
  INTEGRATION_AUTH_REASONS,
  IntegrationAuthRequiredError
} from './auth/integrationAuthRequired.js';
import {
  CALENDAR_SCOPE,
  OWN_MAILBOX,
  getOutlookMailInstallation,
  mailScopeOf,
  mailboxesOf,
  outlookMailConfigFromInstance,
  outlookMailScopes
} from './outlookMailConfig.js';
import {
  DEFAULT_EVENTS,
  EVENT_FIELDS,
  MAX_DAYS,
  MAX_EVENTS,
  eventOf,
  eventWindow,
  isInWindow,
  timeZoneOf
} from './outlookCalendar.js';
import { attachmentKey, keepText, keptText } from './outlookAttachmentTexts.js';
import { bodyTextOf, personOf } from './outlookGraphText.js';

const COMPONENT = 'OutlookMailService';
const LOGIN_BASE = 'https://login.microsoftonline.com';
const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const REQUEST_TIMEOUT_MS = 30_000;

export const MAX_MESSAGES = 50;
const DEFAULT_MESSAGES = 20;
/** The longest body text handed to a model or a workflow step. */
export const MAX_BODY_CHARS = 50_000;
/** The largest attachment iHub reads. */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_RECIPIENTS = 50;
const MAX_CATEGORIES = 25;
/** How often adding categories reads and writes again when the mail changed in between. */
const MAX_CATEGORY_TRIES = 3;

/** Well-known folder names Graph takes in a path. */
export const MAIL_FOLDERS = Object.freeze(['inbox', 'archive', 'sentitems', 'drafts']);

const LIST_FIELDS =
  'id,conversationId,subject,from,toRecipients,receivedDateTime,isRead,hasAttachments,categories,importance,bodyPreview,webLink';
const READ_FIELDS = `${LIST_FIELDS},ccRecipients,replyTo,body`;

/** Outlook item ids are base64 with `+` and `/` written as `-` and `_`, ending in `=`. */
const ITEM_ID = /^[A-Za-z0-9_\-+/=]{10,1024}$/;
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** One look for new mail reads at most this many pages of this size. */
const MAX_NEW_PAGES = 10;
const NEW_PAGE_SIZE = 100;
/** Events asked for beyond the limit. */
const EXTRA_EVENTS = 25;

/** The kinds of attachment Outlook has, by the last part of their Graph type. */
const ATTACHMENT_TYPES = {
  fileAttachment: 'file',
  itemAttachment: 'item',
  referenceAttachment: 'link'
};

const attachmentTypeOf = attachment =>
  ATTACHMENT_TYPES[
    String(attachment?.['@odata.type'] || '')
      .split('.')
      .pop()
  ] || 'file';

/** Why an attachment gave no text, per code of the text extraction. */
const EXTRACTION_FAILURES = {
  UNSUPPORTED_TYPE: 'iHub cannot read this type of file',
  NO_TEXT: 'The file holds no text; it may be a scan or an image',
  EXTRACTION_TIMEOUT: 'Reading the file took too long'
};

/** A failure the person or the model can act on; the message is safe to show. */
export class OutlookMailError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OutlookMailError';
    this.code = code;
  }
}

const invalid = message => new OutlookMailError('INVALID_ARGUMENT', message);

const peopleOf = list => (Array.isArray(list) ? list.map(personOf).filter(Boolean) : []);

/** A message as the list and the search return it. */
function summaryOf(message) {
  return {
    id: message.id,
    conversationId: message.conversationId,
    subject: message.subject || '',
    from: personOf(message.from),
    to: peopleOf(message.toRecipients),
    receivedAt: message.receivedDateTime,
    isRead: message.isRead === true,
    hasAttachments: message.hasAttachments === true,
    importance: message.importance,
    categories: message.categories || [],
    preview: message.bodyPreview || '',
    webLink: message.webLink
  };
}

/**
 * Plain text as the HTML of a mail: escaped, blank lines become paragraphs.
 *
 * @param {string} text
 * @returns {string}
 *
 * @example
 * htmlOfText('Hello\n\nA < B'); // '<p>Hello</p><p>A &lt; B</p>'
 */
export function htmlOfText(text) {
  const escaped = String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return escaped
    .split(/\n{2,}/)
    .map(paragraph => paragraph.trim())
    .filter(Boolean)
    .map(paragraph => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * The body of a reply draft: the answer above the quoted mail that Outlook put
 * into the draft.
 *
 * @param {{contentType?: string, content?: string}|undefined} quoted
 * @param {string} answer - Plain text
 * @returns {{contentType: string, content: string}}
 */
export function replyBody(quoted, answer) {
  const content = String(quoted?.content || '');
  if (String(quoted?.contentType).toLowerCase() === 'text') {
    return { contentType: 'text', content: `${answer}\n\n${content}` };
  }
  const html = htmlOfText(answer);
  const bodyTag = /<body\b[^>]*>/i.exec(content);
  const at = bodyTag ? bodyTag.index + bodyTag[0].length : 0;
  return { contentType: 'html', content: `${content.slice(0, at)}${html}${content.slice(at)}` };
}

/** A granted or required scope in one spelling: without Graph's URL prefix, in lower case. */
const normalScope = scope =>
  String(scope)
    .toLowerCase()
    .replace(/^https:\/\/graph\.microsoft\.com\//, '');

/**
 * Whether the granted scopes cover the one that is needed: writing covers
 * reading, shared covers the own mailbox.
 *
 * @param {string[]} granted
 * @param {string} required
 * @returns {boolean}
 */
export function coversGraphScope(granted, required) {
  const have = new Set(granted.map(normalScope));
  const [area, access, shared] = normalScope(required).split('.');
  const accesses = access === 'read' ? ['read', 'readwrite'] : ['readwrite'];
  const suffixes = shared ? ['.shared'] : ['', '.shared'];
  return accesses.some(a => suffixes.some(s => have.has(`${area}.${a}${s}`)));
}

function countOf(value, name, { fallback, max }) {
  if (value === undefined || value === null || value === '') return fallback;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1) throw invalid(`${name} must be a whole number from 1`);
  return Math.min(count, max);
}

const limitOf = value => countOf(value, 'limit', { fallback: DEFAULT_MESSAGES, max: MAX_MESSAGES });

function itemIdOf(value, message) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!ITEM_ID.test(id)) throw invalid(message);
  return encodeURIComponent(id);
}

const messageIdOf = value => itemIdOf(value, 'messageId is not the id of a message');

function requiredTimeZone(wanted, own) {
  const timeZone = timeZoneOf(wanted, own);
  if (!timeZone) throw invalid('timeZone is no IANA time zone such as Europe/Berlin');
  return timeZone;
}

function requiredText(value, name) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid(`${name} is empty`);
  return text;
}

/** Recipients as Graph takes them; refuses what is no address. */
function recipientsOf(value, name) {
  const list = value === undefined || value === null ? [] : [].concat(value);
  if (list.length > MAX_RECIPIENTS)
    throw invalid(`${name} has more than ${MAX_RECIPIENTS} entries`);
  return list.map(entry => {
    const address = typeof entry === 'string' ? entry.trim() : '';
    if (!EMAIL.test(address)) throw invalid(`${name} holds an entry that is no e-mail address`);
    return { emailAddress: { address } };
  });
}

/** What a failed Graph answer means to the caller. */
function graphFailure(status, { shared, calendar }) {
  if (calendar && status === 403) {
    return new OutlookMailError(
      'CALENDAR_ACCESS_DENIED',
      'Microsoft does not allow this account to read the calendar'
    );
  }
  if (calendar && status === 404) {
    return new OutlookMailError(
      'EVENT_NOT_FOUND',
      'The event was not found; it may have been deleted'
    );
  }
  if (status === 401) {
    return new OutlookMailError('SIGN_IN_REFUSED', 'Microsoft refused the sign-in');
  }
  if (status === 403 || (status === 404 && shared)) {
    return new OutlookMailError(
      'MAIL_ACCESS_DENIED',
      shared
        ? 'The mail or the shared mailbox was not found, or this account has no access to the mailbox in Exchange'
        : 'Microsoft does not allow this account to do this in the mailbox'
    );
  }
  if (status === 404) {
    return new OutlookMailError(
      'MAIL_NOT_FOUND',
      'The mail was not found; it may have been deleted'
    );
  }
  if (status === 412) {
    return new OutlookMailError('MAIL_CHANGED', 'The mail was changed by someone else meanwhile');
  }
  if (status === 429) {
    return new OutlookMailError('MAIL_BUSY', 'Microsoft asks to wait before the next request');
  }
  return new OutlookMailError('MAIL_REQUEST_FAILED', `Outlook could not do this (HTTP ${status})`);
}

class OutlookMailService {
  _config(installationId) {
    const cfg = outlookMailConfigFromInstance(getOutlookMailInstallation(installationId));
    if (!cfg?.enabled) {
      throw new OutlookMailError('MAIL_NOT_AVAILABLE', 'This mail integration is not available');
    }
    return cfg;
  }

  /**
   * The tenant's Microsoft identity platform for the shared OAuth client. The
   * scopes go along on every refresh, so a token never carries more than the
   * installation allows now.
   *
   * @param {string} installationId
   * @returns {import('./auth/OAuthUserClient.js').OAuthStrategy}
   */
  oauthStrategy(installationId) {
    const cfg = this._config(installationId);
    const scopes = outlookMailScopes(cfg);
    const tenant = encodeURIComponent(cfg.tenantId);
    const base = `${LOGIN_BASE}/${tenant}/oauth2/v2.0`;
    return createFixedEndpointStrategy({
      id: `fixed:outlook-mail:${installationId}`,
      issuer: `${LOGIN_BASE}/${tenant}/v2.0`,
      authorizationEndpoint: `${base}/authorize`,
      tokenEndpoint: `${base}/token`,
      clientId: cfg.clientId,
      clientSecret: () => credentialService.resolveSecret(cfg.clientSecretRef),
      scopes,
      extraAuthorizationParams: { response_mode: 'query', prompt: 'select_account' },
      extraRefreshParams: { scope: scopes.join(' ') }
    });
  }

  /**
   * The user's usable connection, or the "connect first" error: not connected,
   * expired, or connected before the installation needed more rights.
   */
  async _requireConnection(cfg, user, required = mailScopeOf(cfg)) {
    const service = getIntegrationConnectionService();
    const principal = { type: 'user', id: user?.id ? String(user.id) : 'anonymous' };
    const resolved = await service.resolve(principal, cfg.id);
    if (!resolved.ok) throw resolved.error;
    const granted = resolved.connection?.scopesGranted || [];
    if (granted.length > 0 && !coversGraphScope(granted, required)) {
      throw new IntegrationAuthRequiredError({
        integration: cfg.id,
        reason: INTEGRATION_AUTH_REASONS.INSUFFICIENT_SCOPE,
        message: 'Outlook needs more permissions. Please reconnect your account.',
        scopes: outlookMailScopes(cfg)
      });
    }
    return principal.id;
  }

  /**
   * One Graph call as the user. A 401 refreshes the token and tries once more.
   * A stop ends a read at once. A write is not started after a stop, but one
   * that is on its way is waited for: ended halfway, nobody would know whether
   * the mailbox has the draft.
   *
   * @returns {Promise<Object|Buffer|null>} the JSON answer, the bytes with `bytes`, null without content
   */
  async _graph(
    installationId,
    userId,
    path,
    { method = 'GET', body, ifMatch, shared, calendar, bytes = false, signal } = {}
  ) {
    const stopped = () => new OutlookMailError('CANCELLED', 'The call was stopped');
    const reads = method === 'GET';
    const connections = getIntegrationConnectionService();
    let tokens = await connections.getUserTokens({ installationId, userId });
    for (let attempt = 0; ; attempt += 1) {
      if (signal?.aborted) throw stopped();
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let response;
      try {
        response = await httpFetch(`${GRAPH_BASE}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${tokens.accessToken}`,
            Accept: bytes ? '*/*' : 'application/json',
            // Ids that survive a move to another folder.
            Prefer: reads
              ? 'IdType="ImmutableId", outlook.body-content-type="text"'
              : 'IdType="ImmutableId"',
            ...(ifMatch ? { 'If-Match': ifMatch } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {})
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: signal && reads ? AbortSignal.any([signal, timeout]) : timeout
        });
        if (response.ok) {
          if (response.status === 204) return null;
          return bytes ? Buffer.from(await response.arrayBuffer()) : await response.json();
        }
      } catch {
        if (signal?.aborted && reads) throw stopped();
        logger.warn('Outlook mail request got no answer', { component: COMPONENT, installationId });
        throw new OutlookMailError('MAIL_UNREACHABLE', 'Microsoft Graph could not be reached');
      }
      if (response.status === 401 && attempt === 0) {
        tokens = await connections.getUserTokens({
          installationId,
          userId,
          forceRefresh: true,
          usedAccessToken: tokens.accessToken
        });
        continue;
      }
      const answer = await response.json().catch(() => ({}));
      const graphCode = answer?.error?.code;
      logger.warn('Outlook mail request failed', {
        component: COMPONENT,
        installationId,
        status: response.status,
        code: /^[A-Za-z]{1,64}$/.test(graphCode) ? graphCode : undefined
      });
      if (response.status === 401) {
        throw new IntegrationAuthRequiredError({
          integration: installationId,
          reason: INTEGRATION_AUTH_REASONS.EXPIRED,
          message: 'Outlook mail authentication expired. Please reconnect your account.'
        });
      }
      throw graphFailure(response.status, { shared, calendar });
    }
  }

  /**
   * The caller for one mailbox: checks the mailbox against the installation's
   * list and the user's connection, once per action.
   *
   * @param {Object} params
   * @param {string} params.installationId
   * @param {Object} params.user
   * @param {string} [params.mailbox] - `me` or a listed address; the first offered one by default
   * @param {boolean} [params.write]
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<{mailbox: string, call: (path: string, options?: Object) => Promise<Object|null>}>}
   */
  async _open({ installationId, user, mailbox, write = false, signal }) {
    const cfg = this._config(installationId);
    const offered = mailboxesOf(cfg);
    const wanted = (typeof mailbox === 'string' && mailbox.trim().toLowerCase()) || offered[0];
    if (!wanted || !offered.includes(wanted)) {
      throw new OutlookMailError(
        'MAILBOX_NOT_ALLOWED',
        'This mailbox is not one the administrator allows for this integration'
      );
    }
    if (write && !cfg.write) {
      throw new OutlookMailError(
        'MAIL_READ_ONLY',
        'The administrator allows reading mail only, no categories and no drafts'
      );
    }
    const userId = await this._requireConnection(cfg, user);
    const shared = wanted !== OWN_MAILBOX;
    const root = shared ? `/users/${encodeURIComponent(wanted)}` : '/me';
    return {
      mailbox: wanted,
      call: (path, options = {}) =>
        this._graph(installationId, userId, `${root}${path}`, { signal, ...options, shared })
    };
  }

  /** The newest messages of a folder. */
  async listMessages({ folder = 'inbox', unreadOnly = false, since, from, limit, ...where }) {
    if (!MAIL_FOLDERS.includes(folder)) {
      throw invalid(`folder must be one of ${MAIL_FOLDERS.join(', ')}`);
    }
    const start = since ? new Date(since) : new Date(0);
    if (Number.isNaN(start.getTime())) throw invalid('since is not a date');
    // Graph wants the sorted property first in the filter.
    const filters = [`receivedDateTime ge ${start.toISOString()}`];
    if (unreadOnly === true) filters.push('isRead eq false');
    if (from) {
      const address = String(from).trim();
      if (!EMAIL.test(address)) throw invalid('from is not an e-mail address');
      filters.push(`from/emailAddress/address eq '${address.replace(/'/g, "''")}'`);
    }
    const query = new URLSearchParams({
      $filter: filters.join(' and '),
      $orderby: 'receivedDateTime desc',
      $select: LIST_FIELDS,
      $top: String(limitOf(limit))
    });
    const { mailbox, call } = await this._open(where);
    const answer = await call(`/mailFolders/${folder}/messages?${query}`);
    const messages = (answer?.value || []).map(summaryOf);
    return { mailbox, messages, more: Boolean(answer?.['@odata.nextLink']) };
  }

  /**
   * Messages of the inbox that arrived since a time and are not known yet, the
   * oldest first: ids and times only.
   *
   * @param {Object} params
   * @param {number} params.since - Milliseconds
   * @param {Set<string>} params.known
   * @param {number} params.limit
   * @returns {Promise<Array<{id: string, receivedAt: string}>>}
   */
  async newMessages({ since, known, limit, ...where }) {
    const { call } = await this._open(where);
    const found = [];
    for (let page = 0; page < MAX_NEW_PAGES && found.length < limit; page += 1) {
      const query = new URLSearchParams({
        $filter: `receivedDateTime ge ${new Date(since).toISOString()}`,
        $orderby: 'receivedDateTime asc',
        $select: 'id,receivedDateTime',
        $top: String(NEW_PAGE_SIZE),
        $skip: String(page * NEW_PAGE_SIZE)
      });
      const answer = await call(`/mailFolders/inbox/messages?${query}`);
      const messages = answer?.value || [];
      found.push(...messages.filter(message => !known.has(message.id)));
      if (messages.length < NEW_PAGE_SIZE) break;
    }
    return found
      .slice(0, limit)
      .map(message => ({ id: message.id, receivedAt: message.receivedDateTime }));
  }

  /** Messages that match words, in the whole mailbox; Graph sorts them by date. */
  async searchMessages({ query: words, limit, ...where }) {
    const search = requiredText(words, 'query').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const query = new URLSearchParams({
      $search: `"${search}"`,
      $select: LIST_FIELDS,
      $top: String(limitOf(limit))
    });
    const { mailbox, call } = await this._open(where);
    const answer = await call(`/messages?${query}`);
    const messages = (answer?.value || []).map(summaryOf);
    return { mailbox, messages, more: Boolean(answer?.['@odata.nextLink']) };
  }

  /** One message with its text and what is attached to it. */
  async readMessage({ messageId, ...where }) {
    const id = messageIdOf(messageId);
    const { mailbox, call } = await this._open(where);
    const message = await call(`/messages/${id}?$select=${READ_FIELDS}`);
    const text = bodyTextOf(message.body);
    let attachments = [];
    if (message.hasAttachments) {
      const answer = await call(
        `/messages/${id}/attachments?$select=id,name,contentType,size,isInline`
      );
      attachments = (answer?.value || [])
        .filter(file => !file.isInline)

        .map(file => ({
          id: file.id,
          name: file.name,
          type: attachmentTypeOf(file),
          contentType: file.contentType,
          size: file.size
        }));
    }
    const { preview: _preview, ...summary } = summaryOf(message);
    return {
      mailbox,
      ...summary,
      cc: peopleOf(message.ccRecipients),
      replyTo: peopleOf(message.replyTo),
      text: text.slice(0, MAX_BODY_CHARS),
      ...(text.length > MAX_BODY_CHARS ? { textCut: true } : {}),
      attachments
    };
  }

  /** Load an attachment and extract its text. */
  async _attachmentText(attachment, type, load) {
    const tooLarge = () =>
      new OutlookMailError(
        'ATTACHMENT_TOO_LARGE',
        `The attachment is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB. Open it in Outlook`
      );
    if (attachment.size > MAX_ATTACHMENT_BYTES) throw tooLarge();
    const bytes = await load();
    if (bytes?.length > MAX_ATTACHMENT_BYTES) throw tooLarge();
    // An attached mail comes as MIME, like an .eml file.
    const file =
      type === 'item'
        ? { bytes, name: 'mail.eml', contentType: EML_MIME }
        : { bytes, name: attachment.name, contentType: attachment.contentType };
    try {
      return await extractText(file, { transferBytes: true });
    } catch (error) {
      if (!(error instanceof ExtractionError)) throw error;
      throw new OutlookMailError(
        'ATTACHMENT_NOT_READABLE',
        EXTRACTION_FAILURES[error.code] || 'The file could not be read; it may be damaged or locked'
      );
    }
  }

  /**
   * The text of one attachment: a file, or a mail attached to the mail. A long
   * text comes in parts.
   */
  async readAttachment({ messageId, attachmentId, part, ...where }) {
    const message = messageIdOf(messageId);
    const id = itemIdOf(attachmentId, 'attachmentId is not the id of an attachment');
    const wanted = countOf(part, 'part', { fallback: 1, max: Number.MAX_SAFE_INTEGER });
    const { mailbox, call } = await this._open(where);
    const path = `/messages/${message}/attachments/${id}`;
    const attachment = await call(`${path}?$select=id,name,contentType,size,isInline`);
    const type = attachmentTypeOf(attachment);
    if (type === 'link') {
      throw new OutlookMailError(
        'ATTACHMENT_NOT_READABLE',
        'This attachment is a link to a file in the cloud, not a file. Open it in Outlook'
      );
    }
    const key = attachmentKey([where.installationId, where.user.id, mailbox, message, id]);
    let found = keptText(key);
    if (!found) {
      found = await this._attachmentText(attachment, type, () =>
        call(`${path}/$value`, { bytes: true })
      );
      if (found.text.length > MAX_BODY_CHARS) keepText(key, found);
    }
    const parts = Math.max(1, Math.ceil(found.text.length / MAX_BODY_CHARS));
    if (wanted > parts) throw invalid(`part is larger than ${parts}, the number of parts`);
    return {
      mailbox,
      name: attachment.name,
      type,
      contentType: attachment.contentType,
      size: attachment.size,
      ...(found.pages ? { pages: found.pages } : {}),
      part: wanted,
      parts,
      text: found.text.slice((wanted - 1) * MAX_BODY_CHARS, wanted * MAX_BODY_CHARS),
      // The file is so long that iHub left out its end, whatever the part.
      ...(found.truncated ? { textCut: true } : {})
    };
  }

  /**
   * Set a message's categories: added to those it has, or in their place.
   * Adding writes only when the message is still the one that was read, so a
   * category someone sets meanwhile stays. The last try writes in any case.
   */
  async setCategories({ messageId, categories, replace = false, markAsRead = false, ...where }) {
    const id = messageIdOf(messageId);
    const wanted = [
      ...new Set([].concat(categories ?? []).map(c => (typeof c === 'string' ? c.trim() : '')))
    ].filter(Boolean);
    if (wanted.length === 0 && replace !== true) throw invalid('categories is empty');
    if (wanted.length > MAX_CATEGORIES || wanted.some(c => c.length > 255)) {
      throw invalid(`At most ${MAX_CATEGORIES} categories of 255 characters`);
    }
    const { mailbox, call } = await this._open({ ...where, write: true });
    let next = wanted;
    let message;
    for (let tryNo = 1; ; tryNo += 1) {
      let ifMatch;
      if (replace !== true) {
        const current = await call(`/messages/${id}?$select=categories`);
        next = [...new Set([...(current?.categories || []), ...wanted])];
        if (tryNo < MAX_CATEGORY_TRIES) ifMatch = current?.['@odata.etag'];
      }
      try {
        message = await call(`/messages/${id}`, {
          method: 'PATCH',
          ifMatch,
          body: { categories: next, ...(markAsRead === true ? { isRead: true } : {}) }
        });
        break;
      } catch (error) {
        if (error.code !== 'MAIL_CHANGED' || !ifMatch) throw error;
      }
    }
    return {
      mailbox,
      id: message?.id ?? messageId,
      categories: message?.categories ?? next,
      isRead: message?.isRead
    };
  }

  /**
   * Save an answer to a message as a draft in the mailbox of that message.
   * Outlook creates the draft with the quoted mail; the answer goes above it.
   * When the answer cannot be written, the empty draft is deleted again, also
   * after a stop; one that cannot be deleted is named in the failure.
   */
  async createReplyDraft({ messageId, text, replyAll = false, ...where }) {
    const id = messageIdOf(messageId);
    const answer = requiredText(text, 'text');
    const { mailbox, call } = await this._open({ ...where, write: true });
    const draft = await call(
      `/messages/${id}/${replyAll === true ? 'createReplyAll' : 'createReply'}`,
      { method: 'POST' }
    );
    const draftPath = `/messages/${encodeURIComponent(draft.id)}`;
    let saved;
    try {
      saved = await call(draftPath, {
        method: 'PATCH',
        body: { body: replyBody(draft.body, answer) }
      });
    } catch (error) {
      const removed = await call(draftPath, { method: 'DELETE', signal: undefined }).then(
        () => true,
        () => false
      );
      if (!removed && error instanceof OutlookMailError) {
        throw new OutlookMailError(
          error.code,
          `${error.message}. A reply draft without the answer stayed in the mailbox (draft id ${draft.id}); delete it in Outlook`
        );
      }
      throw error;
    }
    return draftResult(mailbox, { ...draft, ...saved });
  }

  /** Save a new mail as a draft. */
  async createDraft({ to, cc, subject, text, ...where }) {
    const message = {
      subject: requiredText(subject, 'subject'),
      body: { contentType: 'html', content: htmlOfText(requiredText(text, 'text')) },
      toRecipients: recipientsOf(to, 'to'),
      ccRecipients: recipientsOf(cc, 'cc')
    };
    const { mailbox, call } = await this._open({ ...where, write: true });
    return draftResult(mailbox, await call('/messages', { method: 'POST', body: message }));
  }

  /** The caller for the person's own calendar, the only one iHub reads. */
  async _openCalendar({ installationId, user, signal }) {
    const cfg = this._config(installationId);
    if (!cfg.calendar) {
      throw new OutlookMailError(
        'CALENDAR_OFF',
        'The administrator does not allow reading calendars with this integration'
      );
    }
    const userId = await this._requireConnection(cfg, user, CALENDAR_SCOPE);
    return path => this._graph(installationId, userId, `/me${path}`, { signal, calendar: true });
  }

  /**
   * The events of the person's calendar on one or more days, each occurrence of
   * a series by itself. Cancelled ones are left out.
   *
   * @param {Object} params
   * @param {string} [params.date] - `today`, `tomorrow` or `YYYY-MM-DD`
   * @param {number} [params.days]
   * @param {boolean} [params.upcomingOnly] - Leave out what is over
   * @param {string} [params.timeZone] - IANA; the person's by default
   * @param {string} [params.clientTimezone] - The person's, when known
   * @param {number} [params.limit]
   * @returns {Promise<{timeZone: string, from: string, to: string, events: Object[], more: boolean}>}
   */
  async listEvents({ date, days, upcomingOnly, limit, timeZone, clientTimezone, ...where }) {
    const zone = requiredTimeZone(timeZone, clientTimezone);
    const window = eventWindow({
      date,
      days: countOf(days, 'days', { fallback: 1, max: MAX_DAYS }),
      upcomingOnly: upcomingOnly === true,
      timeZone: zone
    });
    if (!window) throw invalid('date must be today, tomorrow or a day such as 2026-12-01');
    const max = countOf(limit, 'limit', { fallback: DEFAULT_EVENTS, max: MAX_EVENTS });
    const from = formatZonedIso(window.start, zone);
    const to = formatZonedIso(window.end, zone);
    const call = await this._openCalendar(where);
    if (window.start >= window.end) return { timeZone: zone, from, to, events: [], more: false };
    const query = new URLSearchParams({
      startDateTime: window.opens.toISOString(),
      endDateTime: window.end.toISOString(),
      $orderby: 'start/dateTime',
      $select: EVENT_FIELDS,
      // One more tells whether there are more; the rest makes up for the
      // events that are left out: cancelled, over, or on a neighbouring day.
      $top: String(max + EXTRA_EVENTS)
    });
    const answer = await call(`/calendarView?${query}`);
    const events = (answer?.value || [])
      .map(event => eventOf(event, zone))
      .filter(event => !event.cancelled && isInWindow(event, window));
    return {
      timeZone: zone,
      from,
      to,
      events: events.slice(0, max),
      more: events.length > max || Boolean(answer?.['@odata.nextLink'])
    };
  }

  /** One event with the text of its invitation. */
  async readEvent({ eventId, timeZone, clientTimezone, ...where }) {
    const id = itemIdOf(eventId, 'eventId is not the id of an event');
    const zone = requiredTimeZone(timeZone, clientTimezone);
    const call = await this._openCalendar(where);
    const event = await call(`/events/${id}?$select=${EVENT_FIELDS},body`);
    const { preview: _preview, ...summary } = eventOf(event, zone);
    const text = bodyTextOf(event.body);
    return {
      timeZone: zone,
      ...summary,
      text: text.slice(0, MAX_BODY_CHARS),
      ...(text.length > MAX_BODY_CHARS ? { textCut: true } : {})
    };
  }

  /** The Microsoft account a connection belongs to, for "Connected as …". */
  async getAccountLabel(userId, installationId) {
    const me = await this._graph(
      installationId,
      userId,
      '/me?$select=displayName,mail,userPrincipalName'
    );
    return me?.mail || me?.userPrincipalName || me?.displayName || null;
  }
}

/** What a saved draft returns: where it is and whom it is addressed to. */
function draftResult(mailbox, draft) {
  return {
    mailbox,
    draftId: draft.id,
    subject: draft.subject || '',
    to: peopleOf(draft.toRecipients),
    cc: peopleOf(draft.ccRecipients),
    webLink: draft.webLink,
    sent: false
  };
}

export default new OutlookMailService();
