// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import { PROMPT_ID_PATTERN } from '../../shared/validationPatterns.js';

// Localized string schema - matches client pattern for language codes
const localizedStringSchema = z.record(
  z
    .string()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Invalid language code format (e.g., "en", "de", "en-US")'),
  z.string().min(1, 'Localized string cannot be empty')
);

// Predefined value schema for select-type variables
const predefinedValueSchema = z
  .object({
    label: localizedStringSchema,
    value: z.union([z.string(), z.number(), z.boolean()])
  })
  .strict();

// Variable configuration schema
const variableSchema = z
  .object({
    name: z
      .string()
      .regex(
        /^[a-zA-Z_][a-zA-Z0-9_-]*$/,
        'Variable name must start with letter/underscore and contain only alphanumeric characters, underscores, and hyphens'
      ),
    // Optional: a `{{name}}` placeholder without a label is asked for under a
    // label derived from its name.
    label: localizedStringSchema.optional(),
    description: localizedStringSchema.optional(),
    type: z.enum(['string', 'number', 'boolean', 'select', 'textarea']).prefault('string'),
    required: z.boolean().optional().prefault(false),
    defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
    predefinedValues: z.array(predefinedValueSchema).optional()
  })
  .strict();

// Action configuration schema
const actionSchema = z
  .object({
    id: z.string().min(1, 'Action ID cannot be empty'),
    label: localizedStringSchema,
    description: localizedStringSchema.optional()
  })
  .strict();

// Output schema configuration
const outputSchemaConfig = z
  .object({
    type: z.enum(['object', 'array', 'string', 'number', 'boolean']),
    properties: z.record(z.any()).optional(),
    required: z.array(z.string()).optional()
  })
  .passthrough(); // Allow additional JSON schema properties

export const promptConfigSchema = z
  .object({
    // Required fields
    id: z
      .string()
      .regex(
        PROMPT_ID_PATTERN,
        'ID must contain only lowercase letters, numbers, underscores, dots, and hyphens'
      )
      .min(1, 'ID cannot be empty'),
    name: localizedStringSchema,
    description: localizedStringSchema,
    prompt: localizedStringSchema,

    // Optional fields with validation
    icon: z.string().optional(),
    enabled: z.boolean().optional().prefault(true),
    order: z.number().int().min(0).optional(),
    category: z.string().optional(),
    appId: z.string().optional(),
    variables: z.array(variableSchema).optional(),
    actions: z.array(actionSchema).optional(),
    outputSchema: outputSchemaConfig.optional(),

    // Attribution. Stamped by the admin API on save, and on a prompt promoted
    // from a user prompt `createdBy` keeps the author it came from.
    createdBy: z.string().optional(),
    createdAt: z.string().optional(),
    updatedBy: z.string().optional(),
    updatedAt: z.string().optional(),
    /** The user prompt this global prompt was promoted from. */
    sourcePromptId: z.string().optional()
  })
  .strict();

export const knownPromptKeys = Object.keys(promptConfigSchema.shape);
