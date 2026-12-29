// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reading an export: conversion (`shared/switchover`) and storing the result.
 *
 * @module services/switchOver/upload
 */
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import configCache from '../../configCache.js';
import { convertExport } from '../../../shared/switchover/index.js';
import { OUTCOMES } from '../../../shared/switchover/ledger.js';
import { ExportError } from '../../../shared/switchover/exportFiles.js';
import installedIntegrationService from '../integrations/InstalledIntegrationService.js';
import { withSpan } from '../../telemetry/spans.js';
import { recordSwitchOver } from '../../telemetry/metrics.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { SWITCH_OVER_LIMITS } from './limits.js';
import { newSwitchOverId, switchOverStore } from './store.js';

/** The report lines of each outcome: `{ moved: 12, …, info: 3 }`. */
export function countOutcomes(lines) {
  const counts = Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0]));
  for (const line of lines) counts[line.outcome] += 1;
  return counts;
}

/** What the document of a switch-over says about an assistant, without its texts. */
function summaryOf(assistant, report) {
  return {
    key: assistant.key,
    name: assistant.name,
    model: assistant.model,
    files: assistant.project?.files.length || 0,
    webPages: assistant.project?.links.length || 0,
    integrations: assistant.integrations.length,
    pastAnswers: assistant.pastAnswers.length,
    outcomes: countOutcomes(report.filter(line => line.assistant === assistant.key)),
    imported: null
  };
}

let reading = false;

/**
 * Hold the one place for reading an upload on this worker: an export is kept in
 * memory while it is read.
 *
 * @throws {ServiceError} `SWITCH_OVER_BUSY`
 */
export async function withUploadSlot(work) {
  if (reading) {
    throw new ServiceError('SWITCH_OVER_BUSY', 'Another export is being read', {
      details: { retryAfterSeconds: 30 }
    });
  }
  reading = true;
  try {
    return await work();
  } finally {
    reading = false;
  }
}

/** Refuse one more switch-over than an installation keeps. */
export async function assertRoom() {
  if ((await switchOverStore.list()).length < SWITCH_OVER_LIMITS.stored) return;
  throw new ServiceError('SWITCH_OVER_LIMIT', 'Too many switch-overs are stored', {
    details: { max: SWITCH_OVER_LIMITS.stored }
  });
}

/**
 * Convert an upload and store the result.
 *
 * @param {{name: string, bytes: Uint8Array}[]} uploads
 * @param {{language: string, models: Record<string, string>}} options
 * @returns {Promise<object>} The document of the switch-over
 * @throws {ServiceError} `SWITCH_OVER_EXPORT_INVALID`, `SWITCH_OVER_TOO_LARGE`
 */
export async function createSwitchOver(uploads, { language, models }) {
  const started = performance.now();
  let outcome = 'failed';
  let product;
  try {
    return await withSpan('switch_over.convert', {}, async () => {
      const converted = await convertExport(uploads, {
        JSZip,
        yaml,
        limits: SWITCH_OVER_LIMITS.unpacked,
        language,
        models,
        appIds: (configCache.getApps(true)?.data || []).map(app => app.id),
        integrationIds: installedIntegrationService.list().map(instance => instance.id)
      });
      product = converted.product;
      const files = new Map();
      const assistants = converted.assistants.map(assistant => ({
        ...assistant,
        project: assistant.project && {
          ...assistant.project,
          files: assistant.project.files.map(({ bytes, ...file }) => {
            const blob = `file-${files.size}`;
            files.set(blob, bytes);
            return { ...file, bytes: bytes.length, blob };
          })
        }
      }));
      const { report } = converted;
      const createdAt = new Date().toISOString();
      const run = await switchOverStore.create(
        {
          id: newSwitchOverId(),
          product,
          productName: converted.label,
          language,
          createdAt,
          updatedAt: createdAt,
          uploads: uploads.map(({ name, bytes }) => ({ name, bytes: bytes.length })),
          assistants: assistants.map(assistant => summaryOf(assistant, report)),
          totals: { ...converted.totals, byOutcome: countOutcomes(report) }
        },
        { content: { assistants, report }, files }
      );
      outcome = 'done';
      return run;
    });
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    outcome = 'rejected';
    throw new ServiceError(
      error.code === 'tooLarge' ? 'SWITCH_OVER_TOO_LARGE' : 'SWITCH_OVER_EXPORT_INVALID',
      error.message,
      { details: { reason: error.code } }
    );
  } finally {
    recordSwitchOver('convert', product, outcome, (performance.now() - started) / 1000);
  }
}
