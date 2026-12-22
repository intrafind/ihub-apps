// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rules about project **items** (#1036) that the admin project editor and the
 * user project page share, kept out of the React components so they can be
 * unit tested on their own:
 *
 *  - item status helpers (is anything still being extracted, which actions an
 *    item offers);
 *  - the "Add item" dialog: which tabs exist and whether each is usable, the
 *    JSON body each tab sends, the reference a cloud pick becomes, and the
 *    checks a file goes through before it is uploaded;
 *  - small display helpers (kind icon, localized text).
 *
 * Every function is pure. Validation returns error *codes*; the components
 * turn them into translated messages.
 *
 * @module features/projects/utils/projectItems
 */

import { getLocalizedContent } from '../../../utils/localizeContent';

/** Item states in which the server is still working on the text. */
export const ACTIVE_ITEM_STATUSES = Object.freeze(['pending', 'extracting']);

/** Item states whose text can be read (a stale item keeps its old snapshot). */
export const READABLE_ITEM_STATUSES = Object.freeze(['ready', 'stale']);

/** How often a project page re-reads a project while an item is being extracted. */
export const ITEM_POLL_INTERVAL_MS = 2000;

/** How much of an item's text the "Preview text" dialog loads. */
export const ITEM_TEXT_PREVIEW_CHARS = 20000;

/** Cloud storage kinds: picked through the cloud file browsers. */
export const CLOUD_ITEM_KINDS = Object.freeze(['office365', 'google-drive', 'nextcloud']);

/** The kind of a document linked from another project. */
export const PROJECT_ITEM_KIND = 'project-item';

/**
 * The storage provider type (`cloudStorage.providers[].type` of
 * `/api/auth/status`) each cloud kind reads from; every installation of that
 * provider is offered (the kind's `picker.provider` says the same; this is the
 * fallback).
 */
export const CLOUD_PROVIDER_TYPE_BY_KIND = Object.freeze({
  office365: 'office365',
  'google-drive': 'googledrive',
  nextcloud: 'nextcloud'
});

/**
 * Tabs of the "Add item" dialog in display order. `kind` is the item kind the
 * tab creates; the text tab writes an `upload` item from pasted text.
 *
 * Two optional static flags shape the dialog around a tab
 * (`utils/itemDialogLayout.js`); the iFinder browser's tab sets both:
 * - `wide: true` — the dialog becomes the wide sheet (`itemDialogModalSizing`);
 * - `ownsUsage: true` — the tab shows the project's usage itself (in its
 *   footer, with what it has selected as the pending segment), so the dialog
 *   leaves out its own usage bar (`itemDialogTabOwnsUsage`).
 * Both apply only while the tab is usable; a disabled tab shows its notice in
 * the ordinary dialog.
 */
export const ITEM_DIALOG_TABS = Object.freeze([
  { id: 'upload', kind: 'upload' },
  { id: 'text', kind: 'upload' },
  { id: 'url', kind: 'url' },
  { id: 'page', kind: 'page' },
  // The iFinder browser (S6c): search, select and add documents, or keep the
  // search (S7). It replaced the two old tabs (one document, one saved
  // search); a saved search is also edited in it ("Edit search").
  // `kind` decides whether the tab is offered; `kinds` lists what it stands for.
  {
    id: 'ifinder',
    kind: 'ifinder-document',
    kinds: ['ifinder-document', 'ifinder-query'],
    wide: true,
    ownsUsage: true
  },
  ...CLOUD_ITEM_KINDS.map(kind => ({ id: kind, kind })),
  { id: PROJECT_ITEM_KIND, kind: PROJECT_ITEM_KIND }
]);

/** Icon of each item kind (names of the shared `Icon` component). */
const KIND_ICONS = Object.freeze({
  upload: 'upload',
  text: 'pencil',
  url: 'link',
  'web-file': 'document-text',
  page: 'document-text',
  ifinder: 'magnifying-glass',
  'ifinder-document': 'magnifying-glass',
  'ifinder-query': 'magnifying-glass',
  office365: 'cloud',
  'google-drive': 'cloud',
  nextcloud: 'cloud',
  [PROJECT_ITEM_KIND]: 'folder'
});

/**
 * The `Icon` name for an item kind or dialog tab.
 *
 * @param {string} kind
 * @returns {string}
 */
export function kindIcon(kind) {
  return KIND_ICONS[kind] || 'document';
}

/**
 * A name or description in one language. Admin projects store localized
 * records; a plain string (user projects, hand-edited files) is returned as is.
 *
 * @param {string|Object<string, string>|null|undefined} value
 * @param {string} [language='en']
 * @returns {string}
 */
export function localizedText(value, language = 'en') {
  return getLocalizedContent(value, language) || '';
}

// --- status ---------------------------------------------------------------------

/**
 * Whether an item is outdated and waits for the refresh that using the
 * project starts (#3622): refreshed when used (on demand, or a project nobody
 * used lately), past its refresh time, not being refreshed yet. Opening the
 * project page is no use: the next chat or search starts the refresh.
 *
 * @param {{refresh?: Object, refreshingAt?: string}|null|undefined} item
 * @returns {boolean}
 */
export function isAwaitingRefresh(item) {
  return item?.refresh?.expired === true && item.refresh.background === false && !item.refreshingAt;
}

/**
 * Whether the server is still extracting the text of any item: a new item
 * (`pending` / `extracting`), or a picked document or web page being
 * refreshed — that one keeps its `ready` / `stale` status (the old snapshot
 * stays readable) and carries `refreshingAt` until the new snapshot is stored.
 *
 * @param {Array<{status: string, refreshingAt?: string}>|undefined} items
 * @returns {boolean}
 */
export function hasActiveItems(items) {
  return (items || []).some(
    item => ACTIVE_ITEM_STATUSES.includes(item?.status) || Boolean(item?.refreshingAt)
  );
}

/**
 * Whether an item's text can be previewed.
 *
 * @param {{status?: string}} item
 * @returns {boolean}
 */
export function isItemReadable(item) {
  return READABLE_ITEM_STATUSES.includes(item?.status);
}

/** The longest text the edit dialog loads and sends (the server's own cap). */
export const ITEM_TEXT_EDIT_CHARS = 10_000_000;

/** The origins whose stored text an editor may replace (mirrors the server). */
export const EDITABLE_TEXT_ORIGINS = Object.freeze(['written', 'uploaded', 'imported']);

/**
 * Whether the text of an item can be edited in place: a readable stored
 * text that came from the user (written, uploaded) or from the sources
 * migration. A link reads live, and a document picked from a cloud drive or
 * iFinder carries the source's text, so neither is editable.
 *
 * @param {Object} item
 * @returns {boolean}
 */
export function isItemTextEditable(item) {
  return (
    item?.storage === 'text' &&
    Boolean(item.text) &&
    isItemReadable(item) &&
    EDITABLE_TEXT_ORIGINS.includes(item.provenance?.origin) &&
    // An imported text can be longer than the editor loads: saving it would cut it.
    !(item.text.chars > ITEM_TEXT_EDIT_CHARS)
  );
}

/**
 * How many items of each kind a project holds, most frequent first.
 *
 * @param {Array<{kind: string}>|undefined} items
 * @returns {Array<{kind: string, count: number}>}
 */
export function summarizeItemKinds(items) {
  const counts = new Map();
  for (const item of items || []) {
    if (!item?.kind) continue;
    counts.set(item.kind, (counts.get(item.kind) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/**
 * Sum of the extracted tokens of a project's items.
 *
 * @param {Array<{text?: {tokens?: number}}>|undefined} items
 * @returns {number}
 */
export function sumItemTokens(items) {
  return (items || []).reduce((sum, item) => sum + (item?.text?.tokens || 0), 0);
}

// --- the "Add item" dialog ---------------------------------------------------------

/**
 * Whether a kind is offered: listed, and not explicitly disabled. The admin
 * `_kinds` list carries `enabled` per kind; the user `_config.kinds` list
 * only holds the enabled ones and has no such flag.
 */
function enabledKindIds(kinds) {
  return new Set((kinds || []).filter(kind => kind && kind.enabled !== false).map(kind => kind.id));
}

/**
 * The tabs of the "Add item" dialog and whether each can be used.
 *
 * @param {Array<{id: string, enabled?: boolean}>} kinds - Admin `GET /_kinds` or
 *   user `GET /api/projects/_config` `kinds`.
 * @param {{upload?: {available?: boolean}}|null} config - The `_config` answer.
 * @param {{cloud?: boolean, projectLinks?: boolean}} [options] - `cloud: true`
 *   offers the cloud kinds (the dialog has a cloud picker); otherwise they are
 *   shown as coming later. `projectLinks: true` offers linking documents of
 *   other projects; otherwise that tab is left out.
 * @returns {Array<{id: string, kind: string, enabled: boolean,
 *   reason: null|'later'|'disabled'|'storageUnavailable', wide?: boolean,
 *   ownsUsage?: boolean}>}
 *   `reason` explains a disabled tab; `wide` and `ownsUsage` are the tab's
 *   static flags from {@link ITEM_DIALOG_TABS}.
 */
export function buildItemDialogTabs(kinds, config, { cloud = false, projectLinks = false } = {}) {
  const enabledKinds = enabledKindIds(kinds);
  const uploadAvailable = config?.upload?.available !== false;
  const offered = projectLinks
    ? ITEM_DIALOG_TABS
    : ITEM_DIALOG_TABS.filter(tab => tab.kind !== PROJECT_ITEM_KIND);
  return offered.map(tab => {
    if (CLOUD_ITEM_KINDS.includes(tab.kind) && !cloud) {
      return { ...tab, enabled: false, reason: 'later' };
    }
    if (!enabledKinds.has(tab.kind)) return { ...tab, enabled: false, reason: 'disabled' };
    if (tab.kind === 'upload' && !uploadAvailable) {
      return { ...tab, enabled: false, reason: 'storageUnavailable' };
    }
    return { ...tab, enabled: true, reason: null };
  });
}

/**
 * The tabs a user sees: usable tabs, plus disabled ones only when they
 * explain something (storage down). Kinds the installation does not offer
 * are hidden rather than shown greyed out (spec 3 §9: "the kind's tab is
 * hidden").
 *
 * @param {ReturnType<typeof buildItemDialogTabs>} tabs
 * @returns {ReturnType<typeof buildItemDialogTabs>}
 */
export function visibleItemDialogTabs(tabs) {
  return (tabs || []).filter(tab => tab.enabled || tab.reason === 'storageUnavailable');
}

/**
 * Whether a string is an absolute http(s) URL.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function isHttpUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * A field of a search hit or a draft as one string: the first non-empty value
 * of a list (iFinder keeps a field with several values, a document with two
 * titles, as a list), a number as its digits, anything else as `''`.
 *
 * @param {*} value
 * @returns {string}
 *
 * @example
 * textOf(['', 'Lease agreement', 'Lease']) // => 'Lease agreement'
 */
export function textOf(value) {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const text = textOf(entry);
      if (text.trim()) return text;
    }
    return '';
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/**
 * The JSON body `POST …/projects/:id/items` gets from a dialog tab (every
 * tab but the file upload, which sends multipart, and the cloud tabs, which
 * send {@link buildCloudItemRequest}).
 *
 * @param {string} tabId - One of {@link ITEM_DIALOG_TABS}.
 * @param {{name?: string, pinned?: boolean, text?: string, url?: string,
 *   pageId?: string, language?: string, query?: string, searchProfile?: string}} draft
 * @returns {{body: Object|null, error: null|string}} The body, or an error code
 *   (`textRequired`, `urlInvalid`, `pageRequired`, `queryRequired`, `unsupported`).
 *   iFinder documents are not built here: the iFinder browser sends them as one
 *   batch (`addProjectItems`).
 *
 * @example
 * buildItemRequest('url', { url: 'https://example.com' })
 * // => { body: { kind: 'url', ref: { url: 'https://example.com' }, pinned: false }, error: null }
 */
export function buildItemRequest(tabId, draft = {}) {
  const name = textOf(draft.name).trim();
  const common = { ...(name ? { name } : {}), pinned: draft.pinned === true };
  const fail = error => ({ body: null, error });
  switch (tabId) {
    case 'text': {
      const text = draft.text || '';
      if (!text.trim()) return fail('textRequired');
      return { body: { kind: 'upload', ref: {}, ...common, text }, error: null };
    }
    case 'url': {
      const url = (draft.url || '').trim();
      if (!isHttpUrl(url)) return fail('urlInvalid');
      return { body: { kind: 'url', ref: { url }, ...common }, error: null };
    }
    case 'page': {
      const pageId = (draft.pageId || '').trim();
      if (!pageId) return fail('pageRequired');
      const ref = { pageId, ...(draft.language ? { language: draft.language } : {}) };
      return { body: { kind: 'page', ref, ...common }, error: null };
    }
    case 'ifinder-query': {
      const query = (draft.query || '').trim();
      if (!query) return fail('queryRequired');
      const searchProfile = (draft.searchProfile || '').trim();
      return {
        body: {
          kind: 'ifinder-query',
          ref: { query, ...(searchProfile ? { searchProfile } : {}) },
          ...common
        },
        error: null
      };
    }
    default:
      return fail('unsupported');
  }
}

/**
 * The kinds of item whose reference the edit dialog changes: a URL and an
 * iHub page, whose content stays where it is. An uploaded or written document
 * has no reference to change, a cloud document and a document linked from
 * another project are picked again instead, a linked iFinder document is added
 * again through the iFinder browser (S6c), and a saved iFinder search is
 * edited in the iFinder browser ("Edit search", S7; {@link SAVED_SEARCH_KIND}).
 * Every item can still be edited for its name and its "For the AI" setting.
 */
export const EDITABLE_ITEM_KINDS = Object.freeze(['url', 'page']);

/** The kind of a saved iFinder search, whose reference the iFinder browser edits (S7). */
export const SAVED_SEARCH_KIND = 'ifinder-query';

/**
 * Whether an item's reference can be changed in the edit dialog, not only its
 * name and its "For the AI" setting.
 *
 * @param {{kind?: string}|null|undefined} item
 * @returns {boolean}
 */
export function isEditableItem(item) {
  return EDITABLE_ITEM_KINDS.includes(item?.kind);
}

/**
 * Whether an item is a saved iFinder search, edited in the iFinder browser.
 *
 * @param {{kind?: string}|null|undefined} item
 * @returns {boolean}
 */
export function isSavedSearchItem(item) {
  return item?.kind === SAVED_SEARCH_KIND;
}

/**
 * Whether two values of a reference are the same: scalars by value, lists
 * and objects member by member, whatever the order of an object's keys (a
 * saved search's `filters` are a list of objects, which `===` never finds
 * equal).
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 *
 * @example
 * sameRefValue([{ facet: 'a', values: ['x'] }], [{ values: ['x'], facet: 'a' }]); // true
 */
export function sameRefValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((entry, index) => sameRefValue(entry, b[index]))
    );
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a).filter(key => a[key] !== undefined);
    const other = Object.keys(b).filter(key => b[key] !== undefined);
    return keys.length === other.length && keys.every(key => sameRefValue(a[key], b[key]));
  }
  return false;
}

/**
 * The draft of the edit dialog for an item: its name, its "For the AI" setting
 * and the fields of its reference, in the shape the pickers of the add dialog
 * work on.
 *
 * @param {{kind: string, name?: string, ref?: Object}} item
 * @returns {Object}
 */
export function draftFromItem(item) {
  const ref = item?.ref || {};
  return {
    name: item?.name || '',
    pinned: false,
    aiAccess: aiAccessOf(item),
    url: ref.url || '',
    selectedUrls: [],
    pageId: ref.pageId || '',
    language: ref.language || '',
    documentId: ref.documentId || '',
    documentTitle: item?.name || ''
  };
}

/**
 * What to send for an edited item: the name when it changed, the "For the AI"
 * setting when it changed, and the reference when it did. The reference
 * comes from the edit dialog's pickers for a URL or an iHub page, and from
 * the iFinder browser for a saved search (`draft.searchRef`, the whole
 * reference `savedSearchRefOf` built). The server replaces the reference as
 * sent, so the fields the pickers do not show (a content limit) are carried
 * over from the stored reference. References are compared member by member
 * ({@link sameRefValue}): an unchanged saved search with filters sends nothing.
 *
 * @param {{kind: string, name?: string, ref?: Object}} item
 * @param {Object} draft - The edit dialog's draft, or `{ name, searchRef }` of the browser.
 * @returns {{changes: Object|null, error: string|null}} `changes` is `null` when
 *   nothing differs; `error` is a validation code (see `buildItemRequest`).
 *
 * @example
 * buildItemChanges({ kind: 'url', name: 'Docs', ref: { url: 'https://a.example' } },
 *   { ...draftFromItem(item), url: 'https://b.example' })
 * // => { changes: { ref: { url: 'https://b.example' } }, error: null }
 */
export function buildItemChanges(item, draft) {
  const changes = {};
  const name = textOf(draft.name).trim();
  if (name && name !== item.name) changes.name = name;
  const aiAccess = draft.aiAccess || aiAccessOf(item);
  if (aiAccess !== aiAccessOf(item)) Object.assign(changes, aiAccessChange(aiAccess));

  let ref = null;
  if (isSavedSearchItem(item) && draft.searchRef && typeof draft.searchRef === 'object') {
    ref = draft.searchRef;
  } else if (isEditableItem(item)) {
    const { body, error } = buildItemRequest(item.kind, { ...draft, name: '' });
    if (error) return { changes: null, error };
    // The language is optional: an emptied one is dropped.
    const kept = { ...item.ref };
    delete kept.language;
    ref = { ...kept, ...body.ref };
  }
  if (ref && !sameRefValue(ref, item.ref || {})) changes.ref = ref;
  return { changes: Object.keys(changes).length > 0 ? changes : null, error: null };
}

/** The longest item name the server takes. */
const MAX_ITEM_NAME_CHARS = 300;

/**
 * The JSON bodies of the pages picked from a site crawl: one `url` item per
 * page, named after the page's title (the server names it after the URL
 * when there is none). A page a site crawl read carries the crawl's id, so the
 * server stores that read instead of fetching the page again.
 *
 * @param {Array<{url: string, title?: string, crawlId?: string}>} pages
 * @param {{pinned?: boolean}} [options]
 * @returns {Array<{kind: 'url', ref: {url: string}, name?: string, pinned: boolean,
 *   crawlId?: string}>}
 *
 * @example
 * buildUrlItemRequests([{ url: 'https://x.com/a', title: 'A' }])
 * // => [{ kind: 'url', ref: { url: 'https://x.com/a' }, name: 'A', pinned: false }]
 */
export function buildUrlItemRequests(pages, { pinned = false } = {}) {
  return (pages || [])
    .filter(page => isHttpUrl(page?.url))
    .map(page => {
      const name = String(page.title || '')
        .trim()
        .slice(0, MAX_ITEM_NAME_CHARS);
      return {
        kind: 'url',
        ref: { url: page.url.trim() },
        ...(name ? { name } : {}),
        pinned: pinned === true,
        ...(typeof page.crawlId === 'string' && page.crawlId ? { crawlId: page.crawlId } : {})
      };
    });
}

/**
 * The share of `limits.maxFiles` a project's usage takes: `usage.weight` as
 * the server reports it (a saved iFinder search weighs its `maxResults` hits,
 * every other item one), 0 without one. `usage.items` is the plain count the
 * cards show and is never compared with the limit.
 *
 * @param {{weight?: number}|null|undefined} usage - The project's `usage`.
 * @returns {number}
 *
 * @example
 * usedItemWeight({ items: 5, weight: 100, bytes: 0 }); // 100
 */
export function usedItemWeight(usage) {
  return Number.isFinite(usage?.weight) ? usage.weight : 0;
}

/**
 * Most iFinder documents a project may hold, saved searches by their hits
 * (`MAX_IFINDER_ITEMS` of the server), whatever its item limit is.
 */
export const MAX_IFINDER_ITEMS = 200;

/** What a saved iFinder search reads, and weighs, when it names no `maxResults` (D-4). */
export const DEFAULT_SAVED_SEARCH_WEIGHT = 10;

/**
 * The share of the item quota one item takes, as the server counts it
 * (`itemQuotaWeight`, D-4): a saved iFinder search weighs the documents it
 * reads (`ref.maxResults`, 10 without one), every other item one.
 *
 * @param {{kind?: string, ref?: {maxResults?: number}}|null|undefined} item
 * @returns {number}
 *
 * @example
 * itemWeightOf({ kind: 'ifinder-query', ref: { maxResults: 20 } }); // 20
 * itemWeightOf({ kind: 'url', ref: { url: 'https://a.example' } }); // 1
 */
export function itemWeightOf(item) {
  if (item?.kind !== SAVED_SEARCH_KIND) return 1;
  const maxResults = item.ref?.maxResults;
  return Number.isInteger(maxResults) && maxResults > 0 ? maxResults : DEFAULT_SAVED_SEARCH_WEIGHT;
}

/**
 * Whether `count` more items, of one each, fit the project's item quota.
 *
 * @param {number} count
 * @param {{limits?: {maxFiles?: number}}|null} config
 * @param {{weight?: number}|null} usage - The project's usage; its `weight` is measured.
 * @returns {null|'quotaFiles'}
 */
export function validateItemCount(count, config, usage) {
  const maxFiles = config?.limits?.maxFiles;
  if (Number.isFinite(maxFiles) && usedItemWeight(usage) + count > maxFiles) return 'quotaFiles';
  return null;
}

/**
 * How many more items of one each the project takes: `Infinity` without a limit.
 *
 * @param {{limits?: {maxFiles?: number}}|null} config
 * @param {{weight?: number}|null} usage - The project's usage; its `weight` is measured.
 * @returns {number}
 */
export function remainingItemSlots(config, usage) {
  const maxFiles = config?.limits?.maxFiles;
  if (!Number.isFinite(maxFiles)) return Infinity;
  return Math.max(0, maxFiles - usedItemWeight(usage));
}

/**
 * A URL in the form two links to the same page share, to tell whether a page
 * is in a project already: parsed (lower-case host, `/` for an empty path,
 * default port dropped), without fragment or credentials, and without the
 * trailing slash of a path. The address as typed when it does not parse.
 *
 * @param {string} value
 * @returns {string}
 *
 * @example
 * comparableUrl('HTTPS://Example.com#top') === comparableUrl('https://example.com/') // true
 */
export function comparableUrl(value) {
  const text = String(value || '').trim();
  try {
    const url = new URL(text);
    url.hash = '';
    url.username = '';
    url.password = '';
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.href;
  } catch {
    return text;
  }
}

/**
 * The URLs a project links already, to mark them in a crawl result; compare
 * with `comparableUrl`.
 *
 * @param {{items?: Array<{kind: string, ref?: {url?: string}}>}|null} project
 * @returns {Set<string>} `comparableUrl` forms
 */
export function projectUrls(project) {
  return new Set(
    (project?.items || [])
      .filter(item => item?.kind === 'url' && item.ref?.url)
      .map(item => comparableUrl(item.ref.url))
  );
}

/** Drop `undefined`, `null` and empty strings from a flat object. */
function compact(object) {
  return Object.fromEntries(
    Object.entries(object).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  );
}

/**
 * The `ref` of a cloud item, from what the cloud file browser holds for the
 * picked file (`useCloudStorageBrowser`: Graph / Drive / WebDAV listings).
 * The shapes follow the kinds' `refSchema` (`server/services/projects/kinds/
 * cloudKinds.js`): Office 365 needs the drive, Nextcloud a path.
 *
 * @param {string} kind - `office365`, `google-drive` or `nextcloud`.
 * @param {string} providerId - The cloud storage provider the file came from.
 * @param {{id: string, name?: string, path?: string, mimeType?: string, size?: number,
 *   lastModifiedDateTime?: string, webUrl?: string, webViewLink?: string}} file
 * @param {{id?: string}|null} [drive] - The drive the file sits in (Office 365).
 * @returns {Object|null} `null` when the file lacks what the kind needs.
 *
 * @example
 * cloudItemRef('office365', 'sp', { id: 'f1', name: 'a.pdf' }, { id: 'd1' })
 * // => { providerId: 'sp', fileId: 'f1', driveId: 'd1', name: 'a.pdf' }
 */
export function cloudItemRef(kind, providerId, file, drive = null) {
  if (!providerId || !file) return null;
  const meta = compact({
    name: file.name,
    mimeType: file.mimeType,
    size: Number.isFinite(file.size) ? file.size : undefined,
    lastModified: file.lastModifiedDateTime || file.lastModified,
    url: file.webUrl || file.webViewLink
  });
  switch (kind) {
    case 'office365':
      if (!file.id) return null;
      return compact({ providerId, fileId: file.id, driveId: drive?.id, ...meta });
    case 'google-drive':
      if (!file.id) return null;
      return { providerId, fileId: file.id, ...meta };
    case 'nextcloud': {
      const path = file.path || file.id;
      if (!path) return null;
      return { providerId, path, ...meta };
    }
    default:
      return null;
  }
}

/**
 * The JSON bodies of a cloud pick: one item per picked file.
 *
 * @param {string} kind
 * @param {string} providerId
 * @param {Array<Object>} files - Picked files (see {@link cloudItemRef}).
 * @param {Object|null} drive
 * @param {{pinned?: boolean}} [options]
 * @returns {Array<{kind: string, ref: Object, name?: string, pinned: boolean}>}
 */
export function buildCloudItemRequests(kind, providerId, files, drive, { pinned = false } = {}) {
  return (files || [])
    .map(file => cloudItemRef(kind, providerId, file, drive))
    .filter(Boolean)
    .map(ref => ({ kind, ref, ...(ref.name ? { name: ref.name } : {}), pinned }));
}

/**
 * The cloud providers that serve one cloud kind.
 *
 * @param {Array<{id: string, type: string, displayName?: string}>} providers -
 *   From `GET /api/projects/pickers/cloud`.
 * @param {{id: string, picker?: {provider?: string}}|string} kind - A kind
 *   entry of `_config.kinds`, or its id.
 * @returns {Array<{id: string, type: string, displayName?: string}>}
 */
export function cloudProvidersForKind(providers, kind) {
  const kindId = typeof kind === 'string' ? kind : kind?.id;
  const type =
    (typeof kind === 'object' && kind?.picker?.provider) || CLOUD_PROVIDER_TYPE_BY_KIND[kindId];
  return (providers || []).filter(provider => provider?.type === type);
}

/**
 * The `uploadConfig` the shared cloud file browsers expect, from the project
 * limits: the browser greys out files above `maxFileSizeMB` (and falls back
 * to its own 10 MB default when it is not set). The server checks the size
 * again when it fetches the file.
 *
 * @param {{limits?: {maxFileBytes?: number}}|null} config - `_config`.
 * @returns {{maxFileSizeMB?: number}}
 *
 * @example
 * cloudBrowserUploadConfig({ limits: { maxFileBytes: 20971520 } }); // { maxFileSizeMB: 20 }
 */
export function cloudBrowserUploadConfig(config) {
  const maxBytes = config?.limits?.maxFileBytes;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return {};
  return { maxFileSizeMB: maxBytes / (1024 * 1024) };
}

/**
 * Which cloud files the project can take, for the shared cloud file browser
 * (`isFileSupported`): the formats the project extraction pipeline accepts
 * (`_config.upload`, by MIME type — `text/*` style wildcards included — or by
 * extension), rather than the chat uploader's list, which leaves out Excel,
 * PowerPoint and OpenDocument files the project reads. The server checks the
 * type again when it fetches the file.
 *
 * @param {{upload?: {mimeTypes?: string[], accept?: string[]}}|null} config - `_config`.
 * @returns {((mimeType: string, fileName: string) => boolean)|null} Null
 *   without an upload block: the browser keeps its own rule.
 *
 * @example
 * const supported = projectFileSupported({ upload: { mimeTypes: ['text/*'], accept: ['.xlsx'] } });
 * supported('text/csv', 'a.csv'); // true
 * supported('application/octet-stream', 'Budget.XLSX'); // true
 */
export function projectFileSupported(config) {
  const upload = config?.upload;
  const mimeTypes = Array.isArray(upload?.mimeTypes) ? upload.mimeTypes : [];
  const extensions = Array.isArray(upload?.accept) ? upload.accept : [];
  if (mimeTypes.length === 0 && extensions.length === 0) return null;
  const exact = new Set(mimeTypes.filter(type => !type.endsWith('/*')).map(lower));
  const prefixes = mimeTypes
    .filter(type => type.endsWith('/*'))
    .map(type => lower(type.slice(0, -1)));
  const accepted = new Set(extensions.map(lower));
  return (mimeType, fileName) => {
    const type = lower(String(mimeType || '').split(';')[0]);
    if (type && (exact.has(type) || prefixes.some(prefix => type.startsWith(prefix)))) {
      return true;
    }
    const name = String(fileName || '');
    const dot = name.lastIndexOf('.');
    return dot > 0 && accepted.has(lower(name.slice(dot)));
  };
}

function lower(value) {
  return String(value).trim().toLowerCase();
}

/**
 * Validate a file upload before it is sent.
 *
 * @param {File|null|undefined} file
 * @param {{limits?: {maxFileBytes?: number}}|null} config
 * @returns {null|'fileRequired'|'fileTooLarge'}
 */
export function validateUpload(file, config) {
  if (!file) return 'fileRequired';
  const maxBytes = config?.limits?.maxFileBytes;
  if (Number.isFinite(maxBytes) && maxBytes > 0 && file.size > maxBytes) return 'fileTooLarge';
  return null;
}

/**
 * Check several files against the per-file limit and the project quotas
 * before any is sent (the server checks again; this saves a doomed upload).
 *
 * @param {Array<File>} files
 * @param {{limits?: {maxFileBytes?: number, maxFiles?: number, maxProjectBytes?: number}}|null} config
 * @param {{weight?: number, bytes?: number}|null} usage - The project's current usage;
 *   its `weight` is measured against `maxFiles`, each file adds one.
 * @returns {null|'fileRequired'|'fileTooLarge'|'quotaFiles'|'quotaProjectBytes'}
 */
export function validateUploads(files, config, usage) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  if (list.length === 0) return 'fileRequired';
  for (const file of list) {
    const error = validateUpload(file, config);
    if (error) return error;
  }
  const limits = config?.limits || {};
  const usedItems = usedItemWeight(usage);
  if (Number.isFinite(limits.maxFiles) && usedItems + list.length > limits.maxFiles) {
    return 'quotaFiles';
  }
  const usedBytes = usage?.bytes || 0;
  const adding = list.reduce((sum, file) => sum + (file.size || 0), 0);
  if (Number.isFinite(limits.maxProjectBytes) && usedBytes + adding > limits.maxProjectBytes) {
    return 'quotaProjectBytes';
  }
  return null;
}

/**
 * The `accept` attribute of the upload input.
 *
 * @param {{upload?: {accept?: string[]}}|null} config
 * @returns {string|undefined}
 */
export function uploadAccept(config) {
  const accept = config?.upload?.accept;
  return Array.isArray(accept) && accept.length > 0 ? accept.join(',') : undefined;
}

// --- documents linked from other projects --------------------------------------

/**
 * Whether a project is published: a user project in the catalog (while the
 * catalog is on), an admin project switched to published.
 *
 * @param {Object} project - A `GET /api/projects` item.
 * @returns {boolean}
 */
export function isPublishedProject(project) {
  return project?.ownership === 'admin'
    ? project.published === true
    : project?.audience?.catalog === true;
}

/**
 * The projects whose documents the viewer may link into `projectId`: their
 * own projects and published ones, but that one. A project shared with them,
 * an admin project of one of their apps or a full admin's compliance view
 * does not count; the server refuses those links too.
 *
 * @param {Array<Object>} projects - `GET /api/projects` and catalog items; a
 *   project listed twice counts once.
 * @param {string} projectId - The project the links go into.
 * @param {{shared?: boolean}} [options] - `shared: true` also offers the projects shared with
 *   the viewer and those of their apps: a scheduled task reads them as the viewer, and nobody
 *   else sees them through it.
 * @returns {Array<Object>} User projects first, then admin projects.
 */
export function linkSourceProjects(projects, projectId, { shared = false } = {}) {
  const seen = new Set();
  return (projects || [])
    .filter(project => {
      if (!project || project.id === projectId || seen.has(project.id)) return false;
      if (project.permissions?.canUse === false) return false;
      if (!shared && !project.permissions?.isOwner && !isPublishedProject(project)) return false;
      seen.add(project.id);
      return true;
    })
    .sort((a, b) => (a.ownership === b.ownership ? 0 : a.ownership === 'user' ? -1 : 1));
}

/** The original a document stands for: itself, or the one it links. */
function originalKey(projectId, item) {
  return item.kind === PROJECT_ITEM_KIND && item.ref?.projectId
    ? `${item.ref.projectId}/${item.ref.itemId}`
    : `${projectId}/${item.id}`;
}

/**
 * The documents of `source` with whether `target` has each already (it links
 * the same original, or the original is one of its own documents) and
 * whether it can be linked at all: a link of `source` whose original the
 * viewer cannot read (`link.state` forbidden or gone) cannot.
 *
 * @param {Object} source - A project with its items.
 * @param {Object|null} target - The project the links go into.
 * @returns {Array<{item: Object, linked: boolean, unavailable: boolean}>}
 */
export function linkableItems(source, target) {
  const present = new Set((target?.items || []).map(item => originalKey(target.id, item)));
  return (source?.items || []).map(item => ({
    item,
    linked: present.has(originalKey(source.id, item)),
    unavailable: Boolean(item.link) && item.link.state !== 'ok'
  }));
}

/** The item kinds whose original lives in another system and opens there. */
export const DOCUMENT_ACTION_KINDS = Object.freeze(['ifinder-document']);

/**
 * Whether an item offers the document actions of a chat's sources (a preview
 * of the original, download, details, open where it lives): an iFinder
 * document that did not fail.
 *
 * @param {Object} item
 * @returns {boolean}
 */
export function hasDocumentActions(item) {
  return DOCUMENT_ACTION_KINDS.includes(item?.kind) && item?.status !== 'failed';
}

// --- pinned, normal, "Not for AI" (#3538) ------------------------------------------

/**
 * The state of an item for the AI: pinned (always in the prompt), "Not for AI"
 * (never given to the model) or normal.
 *
 * @param {{pinned?: boolean, excludedFromAi?: boolean}} item
 * @returns {'normal'|'pinned'|'excluded'}
 */
export function aiAccessOf(item) {
  if (item?.excludedFromAi === true) return 'excluded';
  return item?.pinned === true ? 'pinned' : 'normal';
}

/**
 * The item update that puts an item in a state.
 *
 * @param {'normal'|'pinned'|'excluded'} state
 * @returns {{pinned: boolean, excludedFromAi: boolean}}
 */
export function aiAccessChange(state) {
  return { pinned: state === 'pinned', excludedFromAi: state === 'excluded' };
}
