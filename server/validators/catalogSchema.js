// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Catalog Schema
 *
 * Validates the structure of a marketplace catalog.json file fetched from a registry.
 * A catalog describes the content items (apps, models, prompts, skills, workflows, agents) that
 * a registry exposes for discovery and installation.
 *
 * @module validators/catalogSchema
 */

import { z } from 'zod';
import { definitionMigrationSchema } from './integrationDefinitionSchema.js';

/**
 * Describes where the actual content file for a catalog item lives.
 * Three source types are supported:
 * - relative: path relative to the catalog's base URL
 * - github:   GitHub repository file via the GitHub Contents API
 * - url:      absolute URL to the content file
 */
const catalogSourceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('relative'),
    path: z.string(),
    /** Relative paths of companion files next to the main file (skills, integrations) */
    companions: z.array(z.string()).optional(),
    /** `path → "sha256-<base64>"` (or hex) of companion files; required for code files */
    integrity: z.record(z.string(), z.string()).optional()
  }),
  z.object({
    type: z.literal('github'),
    owner: z.string(),
    repo: z.string(),
    path: z.string(),
    ref: z.string().optional().prefault('main')
  }),
  z.object({
    type: z.literal('url'),
    url: z.string().url(),
    /** Relative paths of companion files alongside SKILL.md (e.g. "references/phase-1.md") */
    companions: z.array(z.string()).optional(),
    /** Raw content base URL used to construct companion file URLs during installation */
    rawBase: z.string().optional(),
    /** `path → "sha256-<base64>"` (or hex) of companion files; required for code files */
    integrity: z.record(z.string(), z.string()).optional()
  })
]);

/**
 * Describes a single installable item listed in a registry catalog.
 */
const catalogItemSchema = z.object({
  /** Discriminator for which iHub content type this item represents */
  type: z.enum(['app', 'model', 'prompt', 'skill', 'workflow', 'agent', 'integration']),
  /** Unique machine-readable name used as the file/directory identifier on disk */
  name: z.string().min(1).max(100),
  /** Human-readable localized display names keyed by language code */
  displayName: z.record(z.string()).optional(),
  /** Localized descriptions keyed by language code */
  description: z.record(z.string()).optional(),
  /** Semver-compatible version string */
  version: z.string().optional(),
  /** Author name or handle */
  author: z.string().optional(),
  /** Freeform category label used for UI filtering */
  category: z.string().optional(),
  /** Arbitrary tags for discovery and filtering */
  tags: z.array(z.string()).optional().prefault([]),
  /** How to fetch the actual content file */
  source: catalogSourceSchema,
  /** Icon identifier (e.g. emoji, icon name, or URL) */
  icon: z.string().optional(),
  /** SPDX license identifier (e.g. "MIT", "Apache-2.0") or the name of a custom license */
  license: z.string().optional(),
  /** Link to the full license text; the admin marketplace shows `license` as a link to it */
  licenseUrl: z.string().url().optional(),
  /** Minimum iHub server version required to use this item (short form of `compatibility.ihub`: `>=minVersion`) */
  minVersion: z.string().optional(),
  /**
   * What the item needs to run (integrations: copied from the definition's
   * `compatibility`): `ihub` is a semver range the server version must
   * satisfy, `schema` the definition-format revision.
   */
  compatibility: z
    .object({
      ihub: z.string().optional(),
      schema: z.number().int().optional()
    })
    .passthrough()
    .optional(),
  /**
   * Release history (integrations), newest first: version, date, a localized
   * one-line summary and the paths of the Markdown note files per category,
   * which are companion files of the item.
   */
  releases: z
    .array(
      z
        .object({
          version: z.string(),
          date: z.string().optional(),
          summary: z.union([z.record(z.string()), z.string()]).optional(),
          notes: z.record(z.string(), z.string()).optional(),
          migration: z.string().optional()
        })
        .passthrough()
    )
    .optional(),
  /**
   * The definition migrations the listed releases name (integrations; the
   * generator copies them from `integration.json`), so the update dialog can
   * plan what an update changes without downloading the item. Parsed with
   * the definition's own migration schema; a list that does not pass is
   * kept as it came, so one bad item never drops the catalog, and the update
   * preview reports it (`validateDefinitionMigrations`).
   */
  migrations: z.union([z.array(definitionMigrationSchema), z.array(z.unknown())]).optional(),
  /**
   * The versions the registry can still serve besides the current one,
   * newest first (integrations; the marketplace generator emits them from the
   * git tags `integrations/<id>@<version>`). `ref` locates the version
   * descriptor: a catalog item of that version (its own `source`, with the
   * companions and integrity of that version), as a path relative to the
   * catalog or an absolute URL. Without `ref`, the registry answers
   * `<catalog URL>?type=<type>&name=<name>&version=<version>` with the
   * descriptor. A pinned install or update fetches it
   * (`RegistryService.fetchItemVersion`).
   */
  versions: z
    .array(
      z
        .object({
          version: z.string().min(1).max(64),
          ref: z.string().min(1).max(2048).optional()
        })
        .passthrough()
    )
    .max(200)
    .optional()
});

/**
 * A version descriptor (`versions[].ref`): a catalog item of one version.
 * Validated like an item of the catalog itself.
 */
export const catalogItemVersionSchema = catalogItemSchema;

/**
 * Top-level catalog document fetched from a registry's catalog.json endpoint.
 */
export const catalogSchema = z.object({
  /** Human-readable name for the registry catalog */
  name: z.string().optional(),
  /** Description of the registry catalog */
  description: z.string().optional(),
  /** Catalog schema version */
  version: z.string().optional(),
  /** Category names used in this catalog (informational) */
  categories: z.array(z.string()).optional().prefault([]),
  /** List of installable content items */
  items: z.array(catalogItemSchema).prefault([])
});

/**
 * Validate raw catalog data against the catalog schema.
 *
 * @param {unknown} data - Raw data to validate (parsed JSON from catalog.json)
 * @returns {{ success: true, data: object } | { success: false, errors: string[] }}
 *
 * @example
 * const result = validateCatalog(parsedJson);
 * if (!result.success) {
 *   console.error(result.errors);
 * }
 */
export function validateCatalog(data) {
  const result = catalogSchema.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return {
    success: false,
    errors: result.error.issues.map(e => `${e.path.join('.')}: ${e.message}`)
  };
}
