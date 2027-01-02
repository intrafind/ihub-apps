// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reading an export: conversion (`shared/switchover`) and storing the result.
 *
 * @module services/switchOver/upload
 */
import { setTimeout } from 'node:timers/promises';
import configCache from '../../configCache.js';
import { ExportError } from '../../../shared/switchover/exportFiles.js';
import installedIntegrationService from '../integrations/InstalledIntegrationService.js';
import { withSpan } from '../../telemetry/spans.js';
import logger from '../../utils/logger.js';
import { recordSwitchOver } from '../../telemetry/metrics.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { convertInProcess } from './convertProcess.js';
import { SWITCH_OVER_LIMITS } from './limits.js';
import { creatorMark, newSwitchOverId, switchOverStore } from './store.js';

/** Codes of an `ExportError` that say: too much for one upload. */
const TOO_LARGE = new Set(['tooLarge', 'memory', 'timeout']);

const busy = message =>
  new ServiceError('SWITCH_OVER_BUSY', message, { details: { retryAfterSeconds: 30 } });

let receiving = 0;

/**
 * Take in the files of an upload. Only a few at a time: they are kept in memory.
 *
 * @throws {ServiceError} `SWITCH_OVER_BUSY`
 */
export async function whileReceiving(work) {
  if (receiving >= SWITCH_OVER_LIMITS.receiving.uploads) {
    throw busy('Too many exports are being uploaded');
  }
  receiving += 1;
  try {
    return await work();
  } finally {
    receiving -= 1;
  }
}

let reading = null;

/**
 * Hold the one place for reading an export on this worker, once it is free. Taken only when the
 * files are here: a slow upload keeps nobody waiting.
 *
 * @param {() => Promise<object>} work
 * @param {number} [waitMs]
 * @throws {ServiceError} `SWITCH_OVER_BUSY` when it stays taken
 */
export async function withReadingSlot(work, waitMs = SWITCH_OVER_LIMITS.readingWaitMs) {
  const until = Date.now() + waitMs;
  while (reading) {
    const left = until - Date.now();
    if (left <= 0) throw busy('Another export is being read');
    const waiting = new AbortController();
    await Promise.race([
      reading,
      setTimeout(left, null, { signal: waiting.signal }).catch(() => {})
    ]);
    waiting.abort();
  }
  const mine = Promise.withResolvers();
  reading = mine.promise;
  try {
    return await work();
  } finally {
    reading = null;
    mine.resolve();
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
 * @param {{language: string, models: Record<string, string>, userId: string}} options
 * @returns {Promise<object>} The document of the switch-over
 * @throws {ServiceError} `SWITCH_OVER_EXPORT_INVALID`, `SWITCH_OVER_TOO_LARGE`
 */
export async function createSwitchOver(uploads, { language, models, userId }) {
  const started = performance.now();
  let outcome = 'failed';
  let product;
  const sizes = uploads.map(({ name, bytes }) => ({ name, bytes: bytes.length }));
  try {
    return await withSpan('switch_over.convert', {}, async () => {
      const converted = await convertInProcess(uploads, {
        limits: SWITCH_OVER_LIMITS.unpacked,
        language,
        models,
        appIds: (configCache.getApps(true)?.data || []).map(app => app.id),
        integrationIds: installedIntegrationService.list().map(instance => instance.id)
      });
      product = converted.product;
      // The report says which part is missing; the log says where the code went wrong.
      for (const { name, where } of converted.failures ?? []) {
        logger.error('A part of an export could not be read', {
          component: 'SwitchOver',
          product,
          errorType: name,
          where
        });
      }
      const createdAt = new Date().toISOString();
      const id = newSwitchOverId();
      const run = await switchOverStore.create(
        {
          id,
          product,
          productName: converted.label,
          language,
          createdAt,
          creator: creatorMark(id, userId),
          updatedAt: createdAt,
          uploads: sizes,
          assistants: converted.assistants,
          totals: converted.totals
        },
        { content: converted.content, files: converted.files }
      );
      outcome = 'done';
      return run;
    });
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    const tooLarge = TOO_LARGE.has(error.code);
    outcome = tooLarge ? 'too_large' : 'rejected';
    throw new ServiceError(
      tooLarge ? 'SWITCH_OVER_TOO_LARGE' : 'SWITCH_OVER_EXPORT_INVALID',
      error.message,
      { details: { reason: error.code } }
    );
  } finally {
    recordSwitchOver('convert', product, outcome, (performance.now() - started) / 1000);
  }
}
