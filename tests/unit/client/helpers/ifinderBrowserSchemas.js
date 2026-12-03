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
 */

import { createHash } from 'crypto';
import { z } from 'zod';

/** File types of a hit, frontend.md 1.4 (closed set, decided by the server). */
export const HIT_FILE_TYPES = [
  'pdf',
  'word',
  'excel',
  'powerpoint',
  'email',
  'web',
  'image',
  'other'
];

const id = z.string().min(1).max(200);
const label = z.string().min(1);
/** A facet or field id (backend.md 1.3 `FIELD`). */
export const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,99}$/;
const facetId = z.string().regex(FIELD);
const count = z.number().int().nonnegative();
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);

/** The documentId rule of plan 4.5: ≤ 1024, no whitespace, ", \, (, ), | or control characters. */
export const documentIdSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\s"\\()|\u0000-\u001f\u007f]+$/);

const sortId = z.enum(['relevance', '-modificationDate', 'modificationDate']);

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

/** The decoded cursor: exactly `{ v: 1, o, h }`, `o` a non-negative integer ≤ 1000, `h` 16 hex digits. */
export const cursorPayloadSchema = z.strictObject({
  v: z.literal(1),
  o: z.number().int().min(0).max(1000),
  h: z.string().regex(/^[0-9a-f]{16}$/)
});

/** A `nextCursor`: opaque, ≤ 200 characters, `base64url({ v: 1, o, h })`. */
export const cursorSchema = z
  .string()
  .max(200)
  .refine(cursor => cursorPayloadSchema.safeParse(decodeCursor(cursor)).success, {
    message: 'cursor is not base64url({ v: 1, o, h })'
  });

/**
 * The `h` of a cursor: the first 16 hex digits of the SHA-256 of the
 * canonical search (backend.md 1.3), as the fixture README states it.
 *
 * @param {{profileId: string, q: string, filters: Array, sort: string, userId: string}} search
 * @returns {string}
 */
export function cursorHashOf({ profileId, q, filters, sort, userId }) {
  return createHash('sha256')
    .update(JSON.stringify({ profileId, q, filters, sort, userId }))
    .digest('hex')
    .slice(0, 16);
}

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
  hint: z.enum(['forbidden', 'unavailable', 'no-profiles']).nullable(),
  capabilities: z.strictObject({ tree: z.boolean() }),
  source: z.enum(['ifinder', 'configured-default'])
});

const facetConfig = z.strictObject({
  id: facetId,
  label,
  kind: z.enum(['terms', 'tree', 'date']),
  expanded: z.boolean().optional(),
  presets: z.array(z.string().regex(/^\d+[dm]$/)).optional()
});
const e2Base = {
  id,
  name: label,
  facets: z.array(facetConfig).max(10),
  sortOptions: z.array(z.strictObject({ id: sortId, label })).min(1)
};
export const e2Schema = z.union([
  z.strictObject({ ...e2Base, source: z.literal('ifinder') }),
  z.strictObject({
    ...e2Base,
    source: z.literal('fallback'),
    fallbackReason: z.enum(['forbidden', 'unavailable', 'unreadable', 'legacy_facets'])
  })
]);

const inProject = z.strictObject({ itemId: z.string().regex(/^itm_[A-Za-z0-9_-]+$/) }).optional();
export const grantedHitSchema = z.strictObject({
  documentId: documentIdSchema,
  access: z.literal('granted').optional(),
  title: label,
  fileName: z.string().min(1),
  mediaType: z.string().regex(/^[a-z]+\/[\w.+-]+$/),
  fileType: z.enum(HIT_FILE_TYPES),
  sizeBytes: count,
  modifiedAt: isoDateTime,
  creators: z.array(label),
  source: label,
  path: z.array(label),
  deepLink: z.url(),
  snippets: z.array(snippet).max(3),
  inProject
});
export const deniedHitSchema = z.strictObject({
  documentId: documentIdSchema,
  access: z.literal('denied'),
  title: z.null(),
  fileName: z.null(),
  mediaType: z.null(),
  fileType: z.null(),
  sizeBytes: z.null(),
  modifiedAt: z.null(),
  creators: z.array(z.never()),
  source: z.null(),
  path: z.array(z.never()),
  deepLink: z.null(),
  snippets: z.array(z.never()),
  inProject
});
const facetBlock = z.strictObject({
  id: facetId,
  label,
  kind: z.enum(['terms', 'tree', 'date']),
  values: z.array(z.strictObject({ value: label, label, count, selected: z.boolean() })),
  hasMore: z.boolean()
});
export const e3Schema = z.strictObject({
  items: z.array(z.union([grantedHitSchema, deniedHitSchema])).max(50),
  nextCursor: cursorSchema.nullable(),
  total: count,
  truncated: z.boolean(),
  facets: z.array(facetBlock).max(10).nullable(),
  profileId: id
});

export const termsValueSchema = z.strictObject({ value: label, label, count });
export const treeValueSchema = z.strictObject({
  value: label,
  label,
  count,
  hasChildren: z.boolean(),
  node: z.array(z.string().min(1).max(500)).min(1).max(32)
});
export const e4Schema = items =>
  z.strictObject({
    items: z.array(items).max(1000),
    nextCursor: z.null(),
    complete: z.boolean(),
    filtered: z.boolean()
  });

const projectItem = z.object({
  id: z.string().regex(/^itm_[A-Za-z0-9_-]+$/),
  kind: z.literal('ifinder-document'),
  name: label,
  ref: z.strictObject({ documentId: documentIdSchema, searchProfile: id.optional() }),
  status: z.string()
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
  type: z.string().regex(/^urn:ihub:problem:[A-Z][A-Z0-9_]+$/),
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
  'profile-config': e2Schema,
  'profile-config-fallback': e2Schema,
  'search-page1': e3Schema,
  'search-page2': e3Schema,
  'search-empty': e3Schema,
  'facet-values': e4Schema(termsValueSchema),
  'tree-root': e4Schema(treeValueSchema),
  'tree-child': e4Schema(treeValueSchema),
  'batch-partial': e5Schema
};
