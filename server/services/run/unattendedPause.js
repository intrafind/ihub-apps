// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Pause and resume of unattended runs (#3782): before an upgrade or during an
 * incident an admin stops new unattended work from starting, lets what runs
 * finish for a drain time, and resumes it afterwards.
 *
 * - **Paused.** No unattended run starts: the run executor claims no job of
 *   the `unattended` pool (a scheduled run, "Run now" included), whatever its
 *   reason (a first start, a continuation after an approval, a pickup after a
 *   restart, a takeover). Such a job stays queued and keeps its place. A
 *   legacy workflow's schedule trigger is held, and its webhook answers 503
 *   (`TriggerManager`). Interactive work (a chat answer a person waits for)
 *   is not affected.
 * - **Drain.** The runs that were running when the pause began may finish
 *   for `drainMinutes`. After that, each process puts back the unattended
 *   runs it still holds (`parked`): a run that can be continued goes back to
 *   the queue with its journal and continues after the resume; any other
 *   ends as interrupted.
 * - **Resume.** Everything held starts again: the queue is claimed at once,
 *   and held legacy schedule triggers fire once. The time spent paused does
 *   not count against `resumeMaxAgeMinutes`: a parked run, or one put back at
 *   a restart during the pause, is picked up as long as the resume is younger
 *   than that ({@link pauseAgeFloor}).
 *
 * The state is one record in the run pools' namespace (`admission.js`,
 * {@link PAUSE_SCOPE}), so it survives a restart: an upgrade cannot lift it
 * by accident. It names no person; who paused and who resumed is in the audit
 * log (`routes/admin/runs.js`).
 *
 * @module services/run/unattendedPause
 */
import { publish, subscribe } from '../../clusterBus.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { setUnattendedPaused } from '../../telemetry/metrics.js';
import { getAdmission } from './jobs/admission.js';

const COMPONENT = 'UnattendedPause';

/** The bus channel a change of the pause goes out on (to the other processes). */
export const UNATTENDED_PAUSE_CHANNEL = 'runs:unattended-pause';

/** The longest drain time an admin can give, in minutes (one day). */
export const MAX_DRAIN_MINUTES = 1440;

/** Version of the record shape. */
const PAUSE_RECORD_VERSION = 1;

/** Handlers in this process (the bus reaches only the other ones). */
const localHandlers = new Set();

/**
 * The pause as the API reports it.
 *
 * `resumedAt` is when the last pause ended (null while paused, or when there
 * never was one): the run executor counts the age of a run that waited
 * through a pause from then (`resumeMaxAgeMinutes`), not from before it.
 *
 * @param {Object|null} record - As stored
 * @param {number} now - ms
 * @returns {{paused: boolean, since: string|null, drainMinutes: number|null,
 *   drainEndsAt: string|null, draining: boolean, resumedAt: string|null}}
 */
export function pauseViewOf(record, now = Date.now()) {
  if (!record || record.paused !== true) {
    const resumedAt = Date.parse(record?.resumedAt || '');
    return {
      paused: false,
      since: null,
      drainMinutes: null,
      drainEndsAt: null,
      draining: false,
      resumedAt: Number.isFinite(resumedAt) ? new Date(resumedAt).toISOString() : null
    };
  }
  const endsAt = Date.parse(record.drainEndsAt || '');
  return {
    paused: true,
    since: record.since || null,
    drainMinutes: Number.isInteger(record.drainMinutes) ? record.drainMinutes : 0,
    drainEndsAt: Number.isFinite(endsAt) ? new Date(endsAt).toISOString() : null,
    draining: Number.isFinite(endsAt) && now < endsAt,
    resumedAt: null
  };
}

/**
 * The earliest time the age of an unattended run that waits to be picked up
 * is counted from: the time spent paused does not count against
 * `resumeMaxAgeMinutes`. While paused it is now (the run does not age); after
 * a resume it is the resume.
 *
 * @param {ReturnType<typeof pauseViewOf>} view
 * @param {number} now - ms
 * @returns {number|null} ms, null when no pause bears on it
 */
export function pauseAgeFloor(view, now) {
  if (view?.paused === true) return now;
  const resumedAt = Date.parse(view?.resumedAt || '');
  return Number.isFinite(resumedAt) ? resumedAt : null;
}

/**
 * Whether the drain time of a pause is over: the runs that still run are put
 * back. A record that names no end counts as over.
 *
 * @param {ReturnType<typeof pauseViewOf>} view
 * @returns {boolean}
 */
export function drainOver(view) {
  return view?.paused === true && view.draining !== true;
}

/**
 * The pause as it stands.
 *
 * @param {Object} [options]
 * @param {import('./jobs/admission.js').Admission} [options.admission]
 * @param {number} [options.now]
 * @returns {Promise<ReturnType<typeof pauseViewOf>>}
 * @throws When the record cannot be read (the storage failed)
 */
export async function readUnattendedPause({ admission = getAdmission(), now = Date.now() } = {}) {
  const view = pauseViewOf(await admission.pauseRecord(), now);
  setUnattendedPaused(view.paused);
  return view;
}

/**
 * The drain time of a request body, or a 400.
 *
 * @param {unknown} value
 * @returns {number}
 * @throws {ServiceError} `VALIDATION_FAILED`
 */
export function drainMinutesOf(value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_DRAIN_MINUTES) {
    throw new ServiceError(
      'VALIDATION_FAILED',
      `drainMinutes must be a whole number from 0 to ${MAX_DRAIN_MINUTES}`,
      {
        details: [
          { field: 'drainMinutes', message: `a whole number from 0 to ${MAX_DRAIN_MINUTES}` }
        ]
      }
    );
  }
  return value;
}

/** Tell this process and the others that the pause changed. */
function announce(view, bus) {
  for (const handler of localHandlers) {
    try {
      handler(view);
    } catch (error) {
      logger.warn('A listener of the unattended pause failed', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  bus.publish?.(UNATTENDED_PAUSE_CHANNEL, view);
}

async function change(fn, { admission, now }) {
  const done = await admission.changePause(fn);
  if (!done.ok) {
    throw new ServiceError(
      'SERVICE_UNAVAILABLE',
      'The pause of unattended runs could not be stored; try again'
    );
  }
  return pauseViewOf(done.record, now);
}

/**
 * Pause unattended runs. A pause that is on already keeps its start and gets
 * the new drain time, counted from now.
 *
 * @param {Object} params
 * @param {number} params.drainMinutes - How long running runs may finish
 * @param {Object} [options]
 * @param {import('./jobs/admission.js').Admission} [options.admission]
 * @param {number} [options.now]
 * @param {{publish?: Function}} [options.bus]
 * @returns {Promise<{pause: ReturnType<typeof pauseViewOf>, changed: boolean}>} `changed`:
 *   the pause was off before
 */
export async function pauseUnattended(
  { drainMinutes },
  { admission = getAdmission(), now = Date.now(), bus = { publish } } = {}
) {
  const minutes = drainMinutesOf(drainMinutes);
  let wasPaused = false;
  const pause = await change(
    record => {
      wasPaused = record?.paused === true;
      return {
        v: PAUSE_RECORD_VERSION,
        paused: true,
        since: wasPaused && record.since ? record.since : new Date(now).toISOString(),
        drainMinutes: minutes,
        drainEndsAt: new Date(now + minutes * 60_000).toISOString()
      };
    },
    { admission, now }
  );
  setUnattendedPaused(true);
  logger.warn('Unattended runs are paused', {
    component: COMPONENT,
    drainMinutes: minutes,
    drainEndsAt: pause.drainEndsAt
  });
  announce(pause, bus);
  return { pause, changed: !wasPaused };
}

/**
 * Resume unattended runs: the held ones start.
 *
 * @param {Object} [options]
 * @param {import('./jobs/admission.js').Admission} [options.admission]
 * @param {number} [options.now]
 * @param {{publish?: Function}} [options.bus]
 * @returns {Promise<{pause: ReturnType<typeof pauseViewOf>, changed: boolean}>} `changed`:
 *   the pause was on before
 */
export async function resumeUnattended({
  admission = getAdmission(),
  now = Date.now(),
  bus = { publish }
} = {}) {
  let wasPaused = false;
  const pause = await change(
    record => {
      wasPaused = record?.paused === true;
      if (!wasPaused) return undefined;
      return { v: PAUSE_RECORD_VERSION, paused: false, resumedAt: new Date(now).toISOString() };
    },
    { admission, now }
  );
  setUnattendedPaused(false);
  if (wasPaused) {
    logger.info('Unattended runs are resumed', { component: COMPONENT });
    announce(pause, bus);
  }
  return { pause, changed: wasPaused };
}

/**
 * Say at the start of the server that unattended runs are paused, so a pause
 * left on after an upgrade is not missed. Says nothing when they are not.
 *
 * @param {Object} [options]
 * @param {import('./jobs/admission.js').Admission} [options.admission]
 * @param {{warn: Function}} [options.log]
 * @returns {Promise<ReturnType<typeof pauseViewOf>|null>} The pause, null when it could not be read
 */
export async function logUnattendedPauseAtBoot({ admission = getAdmission(), log = logger } = {}) {
  let view;
  try {
    view = await readUnattendedPause({ admission });
  } catch (error) {
    log.warn('The pause of unattended runs could not be read at start', {
      component: COMPONENT,
      error: error.message
    });
    return null;
  }
  if (view.paused) {
    log.warn(
      'Unattended runs are paused: no scheduled run starts until an admin resumes them (Admin, POST /api/admin/runs/_resume)',
      { component: COMPONENT, since: view.since, drainEndsAt: view.drainEndsAt }
    );
  }
  return view;
}

/**
 * Listen for changes of the pause, made in this process or another one.
 *
 * @param {(view: ReturnType<typeof pauseViewOf>) => void} handler
 * @param {Object} [options]
 * @param {{subscribe?: Function}} [options.bus]
 * @returns {() => void} Stop listening
 */
export function onUnattendedPauseChange(handler, { bus = { subscribe } } = {}) {
  localHandlers.add(handler);
  const off = bus.subscribe?.(UNATTENDED_PAUSE_CHANNEL, payload => {
    if (payload && typeof payload === 'object') handler(payload);
  });
  return () => {
    localHandlers.delete(handler);
    off?.();
  };
}
