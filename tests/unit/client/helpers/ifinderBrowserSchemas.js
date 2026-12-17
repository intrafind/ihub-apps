// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The response shapes of the iFinder browser routes (plan 4.3) and their
 * problem bodies (plan 4.4) as strict Zod schemas, written by hand from the
 * plan and not from the client code, so a fixture or a client change that
 * drifts from the plan fails a test.
 *
 * Used by `ifinder-browser-api.test.jsx` ("fixture shapes") and
 * `ifinder-browser-fixtures-contract.test.jsx` (which also proves that each
 * schema rejects a fixture with one field outside the contract).
 *
 * Strict means: an object with a member the plan does not list fails. The
 * one exception is a project item in a batch answer, which carries every
 * field the project routes serialise; the server's own `projectItemSchema`
 * checks it in the contract test.
 *
 * The closed value sets (facet kinds, sort ids, file types, hints, sources,
 * fallback reasons, the problem type prefix) are imported from the contract
 * module, so there is one list of each; the shapes around them are written
 * here by hand.
 */

import { z } from 'zod';
import {
  CONFIG_SOURCES,
  FACET_KINDS,
  FALLBACK_REASONS,
  FILE_TYPES,
  PROBLEM_TYPE_PREFIX,
  PROFILE_HINTS,
  PROFILE_SOURCES,
  SORT_IDS
} from '../../../../client/src/features/ifinder-browser/contract.js';

const id = z.string().min(1).max(200);
const label = z.string().min(1);
/** A facet or field id (backend.md 1.3 `FIELD`). */
const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,99}$/;
const facetId = z.string().regex(FIELD);
const count = z.number().int().nonnegative();
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
const facetKind = z.enum(FACET_KINDS);

/** The documentId rule of plan 4.5: ≤ 1024, no whitespace, ", \, (, ), | or control characters. */
const documentIdSchema = z
  .string()
  .min(1)
  .max(1024)
  // \s already holds U+0009–U+000D, so the control range leaves them out (same set as before).
  .regex(/^[^\s"\\()|\u0000-\u0008\u000e-\u001f\u007f]+$/);

const sortId = z.enum(SORT_IDS);

/**
 * E3 `documentIds` (backend.md E3, plan 4.2): a restore of a stored selection
 * names 1–200 ids of the plan 4.5 rule. The body never also carries a
 * `cursor`; {@link e3RestoreBodySchema} checks that.
 */
export const restoreDocumentIdsSchema = z.array(documentIdSchema).min(1).max(200);

/**
 * An E3 restore body as the server takes it (`restoreConflicts` in
 * `server/validators/ifinderBrowserSchema.js`): `documentIds` as above; `q`
 * empty or blank; `filters` absent, `null` or `[]`; no `sort` at all; `cursor`
 * absent or `null`. The server refuses anything else beside `documentIds` with
 * `NOT_WITH_DOCUMENT_IDS` at that member. `limit` and `facets` may be sent and
 * are ignored; the other members (`profileId`, `projectId`, `lang`) apply.
 */
export const e3RestoreBodySchema = z
  .object({
    documentIds: restoreDocumentIdsSchema,
    q: z
      .string()
      .refine(q => q.trim() === '', 'a restore takes no search terms')
      .optional(),
    filters: z.array(z.never()).nullable().optional(),
    sort: z.never().optional(),
    cursor: z.null().optional()
  })
  .loose();

/**
 * Decode a cursor as plan 4.3 defines it: `base64url(JSON)`, no padding, no
 * `+` or `/`. Returns `null` when it is not one.
 *
 * @param {string} cursor
 * @returns {Object|null}
 */
export function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * The decoded cursor of the fixtures: exactly `{ v: 1, o, h }`, as the server
 * (S3b, `searchCursor.js`) reads it: `o` an integer from 1 to 999, `h` exactly
 * 32 lower-case hex digits, the first 32 of a plain SHA-256 over the search and
 * the user (backend.md 1.3, security.md S-D8). The cursor is opaque to the
 * client; the fixtures' `h` values are made up, so only the form is checked.
 */
const cursorPayloadSchema = z.strictObject({
  v: z.literal(1),
  o: z.number().int().min(1).max(999),
  h: z.string().regex(/^[0-9a-f]{32}$/)
});

/** A fixture `nextCursor`: ≤ 200 characters, `base64url({ v: 1, o, h })`. */
const cursorSchema = z
  .string()
  .max(200)
  .refine(cursor => cursorPayloadSchema.safeParse(decodeCursor(cursor)).success, {
    message: 'cursor is not base64url({ v: 1, o, h })'
  });

const segment = z.strictObject({ text: z.string().min(1), match: z.boolean() });
const snippet = z
  .array(segment)
  .min(1)
  .refine(parts => parts.map(part => part.text).join('').length <= 300, 'snippet over 300 chars')
  .refine(
    parts => parts.every(part => !/<\/?em\b/i.test(part.text)),
    'iFinder markup left in a snippet'
  )
  .refine(
    parts => parts.every(part => !/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/i.test(part.text)),
    'HTML entity left in a snippet'
  );

export const e1Schema = z.strictObject({
  items: z.array(z.strictObject({ id, name: label, isDefault: z.boolean() })),
  defaultProfile: id.nullable(),
  fixed: z.boolean(),
  hint: z.enum(PROFILE_HINTS).nullable(),
  capabilities: z.strictObject({ tree: z.boolean() }),
  source: z.enum(PROFILE_SOURCES)
});

const facetConfig = z.strictObject({
  id: facetId,
  label,
  kind: facetKind,
  expanded: z.boolean().optional(),
  presets: z.array(z.string().regex(/^\d+[dm]$/)).optional()
});
const e2Base = {
  id,
  name: label,
  facets: z.array(facetConfig).max(10),
  sortOptions: z.array(z.strictObject({ id: sortId, label })).min(1)
};
const [IFINDER_CONFIG, FALLBACK_CONFIG] = CONFIG_SOURCES;
export const e2Schema = z.union([
  z.strictObject({ ...e2Base, source: z.literal(IFINDER_CONFIG) }),
  z.strictObject({
    ...e2Base,
    source: z.literal(FALLBACK_CONFIG),
    fallbackReason: z.enum(FALLBACK_REASONS)
  })
]);

const inProject = z.strictObject({ itemId: z.string().regex(/^itm_[A-Za-z0-9_-]+$/) }).optional();
/**
 * A hit (E3 `items[]`): every hit is one the caller may open, so it carries no
 * access mark. `selectable: false` is present exactly when the `documentId`
 * breaks the one document id rule (S3b, `toHitView`); every other hit has a
 * valid id and no `selectable` member.
 */
export const hitSchema = z
  .strictObject({
    documentId: z.string().min(1),
    title: label,
    fileName: z.string().min(1),
    mediaType: z.string().regex(/^[a-z]+\/[\w.+-]+$/),
    fileType: z.enum(FILE_TYPES),
    sizeBytes: count,
    modifiedAt: isoDateTime,
    creators: z.array(label),
    source: label,
    path: z.array(label),
    deepLink: z.url({ protocol: /^https?$/ }),
    snippets: z.array(snippet).max(3),
    selectable: z.literal(false).optional(),
    inProject
  })
  .refine(
    hit => documentIdSchema.safeParse(hit.documentId).success === (hit.selectable !== false),
    'selectable: false exactly when the documentId breaks the id rule'
  );
const facetBlock = z.strictObject({
  id: facetId,
  label,
  kind: facetKind,
  values: z.array(z.strictObject({ value: label, label, count, selected: z.boolean() })),
  hasMore: z.boolean()
});
export const e3Schema = z.strictObject({
  items: z.array(hitSchema).max(50),
  nextCursor: cursorSchema.nullable(),
  total: count,
  truncated: z.boolean(),
  facets: z.array(facetBlock).max(10).nullable(),
  profileId: id
});

const termsValueSchema = z.strictObject({ value: label, label, count });
/** A tree value: one folder level; its path is the request's `node` plus `value` (no `node` member). */
const treeValueSchema = z.strictObject({
  value: z.string().min(1).max(500),
  label,
  count,
  hasChildren: z.boolean()
});
const e4Schema = items =>
  z.strictObject({
    items: z.array(items).max(1000),
    nextCursor: z.null(),
    complete: z.boolean(),
    filtered: z.boolean()
  });

/**
 * E8 `GET …/profiles/{profileId}/fields` (plan S14): the fields "+ Add filter"
 * offers, at most 300, each a terms or a date field.
 */
export const e8Schema = z.strictObject({
  items: z.array(z.strictObject({ id: facetId, label, kind: z.enum(['terms', 'date']) })).max(300)
});

const projectItem = z.object({
  id: z.string().regex(/^itm_[A-Za-z0-9_-]+$/),
  kind: z.literal('ifinder-document'),
  name: label,
  ref: z.strictObject({ documentId: documentIdSchema, searchProfile: id.optional() }),
  status: z.string(),
  cache: z.strictObject({ ttlSeconds: z.literal(7200) })
});
export const e5Schema = z.strictObject({
  items: z.array(projectItem),
  added: z.array(documentIdSchema),
  alreadyMember: z.array(documentIdSchema),
  skipped: z.array(
    z.strictObject({ documentId: documentIdSchema, code: z.string().regex(/^[A-Z][A-Z0-9_]+$/) })
  )
});

export const problemSchema = z.strictObject({
  type: z
    .string()
    .refine(
      type =>
        type.startsWith(PROBLEM_TYPE_PREFIX) &&
        /^[A-Z][A-Z0-9_]+$/.test(type.slice(PROBLEM_TYPE_PREFIX.length)),
      'type is not urn:ihub:problem:<CODE>'
    ),
  title: label,
  status: z.number().int().min(400).max(599),
  detail: label,
  code: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
  details: z.record(z.string(), z.unknown()).optional(),
  errors: z
    .array(
      z.strictObject({ pointer: z.string().regex(/^(\/[^/]+)+$/), code: label, message: label })
    )
    .min(1)
    .optional()
});

/** Each response fixture (file name without `.json`) and the schema it must match. */
export const RESPONSE_SCHEMAS = {
  profiles: e1Schema,
  'profiles-fixed': e1Schema,
  'profiles-single': e1Schema,
  'profiles-hint-forbidden': e1Schema,
  'profiles-no-tree': e1Schema,
  'profile-config': e2Schema,
  'profile-config-fallback': e2Schema,
  'search-page1': e3Schema,
  'search-page2': e3Schema,
  'search-empty': e3Schema,
  'facet-values': e4Schema(termsValueSchema),
  'facet-values-document-type': e4Schema(termsValueSchema),
  fields: e8Schema,
  'tree-root': e4Schema(treeValueSchema),
  'tree-child': e4Schema(treeValueSchema),
  'batch-partial': e5Schema
};
