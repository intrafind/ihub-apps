// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Artifact policy — what this installation is willing to store, and what an
 * artifact may be.
 *
 * Separate from the repository for the same reason `chatPersistence` is
 * separate from `ChatRepository`: several producers (a chat turn today, a
 * workflow report and an agent run next) have to agree on the answer, and a
 * policy re-derived per producer is a policy that eventually disagrees with
 * itself.
 *
 * Import-light on purpose — pure functions over configuration the caller has
 * already loaded, plus one live-config convenience.
 *
 * @module services/artifacts/artifactPolicy
 */
import configCache from '../../configCache.js';
import { TEXT_FILE_MEDIA_TYPES, ZIP_MEDIA_TYPE } from '../../../shared/generatedFiles.js';
import { WEB_SLIDES_MEDIA_TYPE } from '../../../shared/webSlides.js';
import { normalizeScriptHosts } from '../../../shared/artifactPreview.js';

/**
 * Largest single artifact stored, in bytes of base64, when
 * `platform.artifacts.maxBytes` says nothing.
 *
 * An artifact is the one thing a run produces that is measured in megabytes
 * rather than kilobytes. Ten megabytes of base64 is roughly a 7.5 MB file —
 * past anything the image models here return, so the cap only ever catches
 * the pathological case.
 */
export const DEFAULT_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;

/**
 * Artifacts one producer records in one go — one chat answer, one workflow
 * node — when `platform.artifacts.maxPerBatch` says nothing. A turn that
 * produced more than this asked for a contact sheet, not an answer.
 */
export const DEFAULT_MAX_ARTIFACTS_PER_BATCH = 8;

/**
 * Most files one ZIP archive holds — a download of a chat's artifacts, or an
 * archive `create_zip` builds — when `platform.artifacts.maxZipFiles` says
 * nothing.
 */
export const DEFAULT_MAX_ZIP_FILES = 200;

/**
 * Most bytes of content one ZIP archive packs, before compression, when
 * `platform.artifacts.maxZipBytes` says nothing.
 */
export const DEFAULT_MAX_ZIP_BYTES = 100 * 1024 * 1024;

/**
 * What an artifact may be, and the media types each kind may be served as.
 *
 * The type comes from whatever produced the artifact — a model response, a
 * tool — and it ends up in a `Content-Type` header on a same-origin URL. An
 * allowlist per kind is what keeps a producer from having the server hand a
 * browser `text/html`. Two deliberate absences:
 *
 * - `image/svg+xml` is not an image here. SVG is a document that can run
 *   script, and `nosniff` does not help when the type is honest.
 * - `text/html` is not a document here, for the same reason.
 *
 * `code` holds the text files a tool writes (source code, JSON, YAML, …).
 * Whatever type it is recorded under, it is served as `text/plain` (see
 * {@link servedMediaType}): `text/javascript` or `text/css` on a same-origin
 * URL would be a script or a stylesheet a page of this origin could load.
 *
 * Adding a kind is an entry here plus a renderer on the client; nothing in
 * the storage path is kind-specific.
 *
 * @type {ReadonlyMap<string, ReadonlySet<string>>}
 */
export const ARTIFACT_KINDS = new Map([
  [
    'image',
    new Set([
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'image/avif',
      'image/bmp',
      'image/heic',
      'image/heif'
    ])
  ],
  [
    'document',
    new Set([
      'text/markdown',
      'text/plain',
      'text/csv',
      'application/json',
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      WEB_SLIDES_MEDIA_TYPE
    ])
  ],
  ['code', new Set(TEXT_FILE_MEDIA_TYPES)],
  ['archive', new Set([ZIP_MEDIA_TYPE])]
]);

/** The kind an artifact is stored as when the producer names none. */
export const DEFAULT_ARTIFACT_KIND = 'image';

/**
 * Spellings producers use that are not the registered media type. A `Map`
 * rather than an object literal because the key comes from a model response,
 * and a plain lookup of `constructor` on an object answers with something.
 */
const MEDIA_TYPE_ALIASES = new Map([
  ['image/jpg', 'image/jpeg'],
  ['text/x-markdown', 'text/markdown'],
  ['application/markdown', 'text/markdown'],
  ['application/javascript', 'text/javascript'],
  ['application/x-javascript', 'text/javascript'],
  ['text/x-typescript', 'application/typescript'],
  ['text/yaml', 'application/yaml'],
  ['text/x-yaml', 'application/yaml'],
  ['application/x-yaml', 'application/yaml'],
  ['text/xml', 'application/xml'],
  ['text/x-sql', 'application/sql'],
  ['application/x-sh', 'text/x-sh'],
  ['application/x-zip-compressed', 'application/zip']
]);

/** Served instead of a type this server is not willing to name. */
export const OPAQUE_MEDIA_TYPE = 'application/octet-stream';

/**
 * The kind an artifact is filed under — one of {@link ARTIFACT_KINDS}.
 *
 * @param {unknown} kind - Kind as the producer named it.
 * @returns {string} A known kind, or the default one.
 */
export function artifactKind(kind) {
  return typeof kind === 'string' && ARTIFACT_KINDS.has(kind) ? kind : DEFAULT_ARTIFACT_KIND;
}

/**
 * The media type an artifact of this kind is written and served under.
 *
 * @param {unknown} kind - Artifact kind.
 * @param {unknown} mimeType - Type as the producer reported it.
 * @returns {string} An allowlisted type for the kind, or {@link OPAQUE_MEDIA_TYPE}.
 */
export function artifactMediaType(kind, mimeType) {
  const allowed = ARTIFACT_KINDS.get(artifactKind(kind));
  if (!allowed || typeof mimeType !== 'string') return OPAQUE_MEDIA_TYPE;
  const declared = mimeType.split(';')[0].trim().toLowerCase();
  const normalized = MEDIA_TYPE_ALIASES.get(declared) || declared;
  return allowed.has(normalized) ? normalized : OPAQUE_MEDIA_TYPE;
}

/**
 * The `Content-Type` an artifact of this media type is served with.
 *
 * Text other than Markdown, CSV and JSON goes out as `text/plain`: a source
 * file is something to read or download, and served under its own type it
 * would be a script (`text/javascript`), a stylesheet (`text/css`) or an XML
 * document a browser renders. Text is labelled UTF-8, which is how every
 * producer here writes it.
 *
 * @param {string} mimeType - The type the artifact is recorded under.
 * @returns {string}
 */
export function servedMediaType(mimeType) {
  if (!TEXT_FILE_MEDIA_TYPES.includes(mimeType)) return mimeType;
  const passive = ['text/plain', 'text/markdown', 'text/csv', 'application/json'];
  return `${passive.includes(mimeType) ? mimeType : 'text/plain'}; charset=utf-8`;
}

/**
 * Read a numeric setting, keeping zero and negative values — both are
 * meaningful ("disable this rule") and must survive as written.
 *
 * @param {unknown} value - Configured value.
 * @param {number} fallback - Default for a missing or unparseable value.
 * @returns {number}
 */
function readNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** The draw.io editor a `.drawio` file opens in when the setting names none. */
export const DEFAULT_DIAGRAM_EDITOR_URL = 'https://embed.diagrams.net/';

/**
 * The draw.io editor's address as configured, or null when it is not one a
 * browser can open in a frame: an absolute `http:` or `https:` URL without
 * credentials. Query and fragment are dropped; the client adds the embed
 * parameters itself.
 *
 * @param {unknown} value - Configured address.
 * @returns {string|null}
 */
export function diagramEditorUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  url.search = '';
  url.hash = '';
  return url.toString();
}

/**
 * How this installation stores artifacts.
 *
 * `enabled: false` turns the whole thing off for every producer — a chat
 * still stores its transcript, a workflow still runs, and what they produced
 * is exactly what it was before this store existed: visible while the client
 * is looking at it and gone afterwards. `maxBytes` and `maxPerBatch` of zero
 * or less remove their cap. `maxZipFiles` and `maxZipBytes` bound one ZIP
 * archive (a download of several artifacts, or one `create_zip` builds); zero
 * or less removes their cap too. `scriptHosts` are the CDN hosts an HTML
 * artifact's preview may load scripts and stylesheets from (see
 * `shared/artifactPreview.js`): absent means the defaults, `[]` none.
 * `libraryKit.enabled` says whether library markers in an HTML artifact are
 * replaced with the vetted libraries iHub ships (`shared/artifactLibraries.js`);
 * on unless switched off. `diagramEditor` is the draw.io editor a `.drawio`
 * file in a chat opens in (Edit in draw.io): on with the public editor unless
 * set otherwise, and off when its address is not a usable URL.
 *
 * @param {Object} [platformConfig] - Platform configuration.
 * @returns {{enabled: boolean, maxBytes: number, maxPerBatch: number,
 *   maxZipFiles: number, maxZipBytes: number, scriptHosts: string[],
 *   libraryKit: {enabled: boolean}, diagramEditor: {enabled: boolean, url: string}}}
 */
export function artifactSettings(platformConfig) {
  const artifacts = platformConfig?.artifacts || {};
  return {
    enabled: artifacts.enabled !== false,
    maxBytes: readNumber(artifacts.maxBytes, DEFAULT_MAX_ARTIFACT_BYTES),
    maxPerBatch: readNumber(artifacts.maxPerBatch, DEFAULT_MAX_ARTIFACTS_PER_BATCH),
    maxZipFiles: readNumber(artifacts.maxZipFiles, DEFAULT_MAX_ZIP_FILES),
    maxZipBytes: readNumber(artifacts.maxZipBytes, DEFAULT_MAX_ZIP_BYTES),
    scriptHosts: normalizeScriptHosts(artifacts.scriptHosts),
    libraryKit: { enabled: artifacts.libraryKit?.enabled !== false },
    diagramEditor: diagramEditorSettings(artifacts.diagramEditor)
  };
}

/**
 * The draw.io editor setting as the public platform config sends it: the
 * address only while the editor is on. An address the policy refused (one
 * with credentials, say) stays with the admin.
 *
 * @param {{enabled: boolean, url: string}} editor - `artifactSettings().diagramEditor`
 * @returns {{enabled: boolean, url: string}}
 */
export function publicDiagramEditor(editor) {
  return editor?.enabled ? { enabled: true, url: editor.url } : { enabled: false, url: '' };
}

/** `artifacts.diagramEditor` with its defaults; see {@link artifactSettings}. */
function diagramEditorSettings(editor) {
  const configured = editor?.url;
  const url =
    configured === undefined || configured === null || configured === ''
      ? DEFAULT_DIAGRAM_EDITOR_URL
      : diagramEditorUrl(configured);
  return {
    enabled: editor?.enabled !== false && url !== null,
    url: url ?? String(configured)
  };
}

/**
 * The policy in force right now, read from the live platform config.
 *
 * Resolved per write rather than captured, so an admin who switches artifact
 * storage off does not have to restart the server for the next run to honour
 * it.
 *
 * @returns {ReturnType<typeof artifactSettings>}
 */
export function artifactPolicy() {
  // `getPlatform()` returns the config itself, not a `{ data }` cache entry.
  return artifactSettings(configCache.getPlatform?.() || {});
}
