// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { z } from 'zod';
import { usageLimitsSchema } from './common.js';

export const userConfigSchema = z
  .object({
    // Assigned by the server when the user is created; a new user has none yet.
    id: z.string().min(1).optional(),
    username: z.string().min(1),
    email: z.string().email().nullish(), // Allow null, undefined, or valid email
    fullName: z.string().nullish(),
    groups: z.array(z.string()).prefault([]),
    enabled: z.boolean().prefault(true),
    lastLogin: z.string().datetime().nullish(),
    createdAt: z.string().datetime().nullish(),
    settings: z.record(z.any()).nullish(),
    // For local auth users
    password: z.string().nullish(),
    passwordHash: z.string().nullish(),
    // For external auth users
    externalId: z.string().nullish(),
    provider: z.string().nullish(),
    // Personal token and file storage limits (services/quota).
    usageLimits: usageLimitsSchema.optional()
  })
  .passthrough();

export const knownUserKeys = Object.keys(userConfigSchema.shape);
