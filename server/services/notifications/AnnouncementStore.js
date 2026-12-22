// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Announcements: news an admin writes once for everyone or some groups, shown
 * from a start time to an end time. An `info` announcement is pinned at the top
 * of the notifications; a `maintenance` one is a banner over the page.
 *
 * Stored once (namespace `announcements`, filed under `system`), never copied
 * per person: who read or hid one is in the reader's notification state
 * (`NotificationStore`, `state.announcements`). The admin sees how many read
 * or hid it, from {@link MIN_COUNT_SHOWN} people up, never who.
 *
 * No author is stored: the audit log records who created, changed or deleted
 * an announcement.
 *
 * @module services/notifications/AnnouncementStore
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getStorage } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkDocuments } from '../../storage/walk.js';
import { EtagMismatchError } from '../../storage/errors.js';
import { NOTIFICATION_STATE_NAMESPACE } from './NotificationStore.js';

export const ANNOUNCEMENTS_NAMESPACE = RUNTIME_NAMESPACES.announcements;

/** The owner every announcement is filed under. */
const SYSTEM_OWNER = 'system';

/** The levels of an announcement. */
export const ANNOUNCEMENT_LEVELS = Object.freeze(['info', 'maintenance']);

/** The fewest readers a count is shown for: below it a count could point at a person. */
export const MIN_COUNT_SHOWN = 5;

/** The most announcements kept at a time, ended ones included until they are swept. */
export const MAX_ANNOUNCEMENTS = 100;

/** The longest announcement title, in characters. */
export const MAX_TITLE_LENGTH = 120;

/** The longest announcement text, in characters. */
export const MAX_TEXT_LENGTH = 500;

/** How long an ended announcement is kept before it is swept. */
const KEEP_ENDED_MS = 30 * 24 * 60 * 60 * 1000;

// Control characters other than line breaks and tabs.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const text = z
  .string()
  .transform(value => value.replace(CONTROL_CHARS, '').trim())
  .pipe(z.string().max(MAX_TEXT_LENGTH));

/** A link: a path inside iHub or an https address. */
const linkUrl = z
  .string()
  .trim()
  .max(2000)
  .refine(
    value =>
      (value.startsWith('/') && !value.startsWith('//')) ||
      (() => {
        try {
          return new URL(value).protocol === 'https:';
        } catch {
          return false;
        }
      })(),
    'A link is a path starting with / or an https address'
  );

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;

/** A full RFC 3339 time with a date that exists (no 30 February). */
export function isTimestamp(value) {
  const match = typeof value === 'string' ? RFC3339.exec(value) : null;
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const isoTime = z
  .string()
  .refine(value => isTimestamp(value) && Number.isFinite(Date.parse(value)), 'Not a valid time')
  .transform(value => new Date(Date.parse(value)).toISOString());

/** A short title per language, optional. */
const titlesSchema = z
  .object({
    en: text.pipe(z.string().max(MAX_TITLE_LENGTH)).optional(),
    de: text.pipe(z.string().max(MAX_TITLE_LENGTH)).optional()
  })
  .strict()
  .nullable();

const textsSchema = z
  .object({ en: text.optional(), de: text.optional() })
  .strict()
  .refine(value => Boolean(value.en || value.de), 'Write the text in English or German');

const linkSchema = z
  .object({
    url: linkUrl,
    label: z.object({ en: text.optional(), de: text.optional() }).strict().optional()
  })
  .strict()
  .nullable();

const audienceSchema = z
  .object({
    everyone: z.boolean().optional(),
    groups: z.array(z.string().trim().min(1).max(100)).max(50).optional()
  })
  .strict()
  .refine(
    value => value.everyone === true || (value.groups?.length ?? 0) > 0,
    'Choose everyone or at least one group'
  );

/** What an admin sends to create an announcement. */
export const announcementInputSchema = z
  .object({
    title: titlesSchema.optional(),
    text: textsSchema,
    link: linkSchema.optional(),
    level: z.enum(ANNOUNCEMENT_LEVELS).default('info'),
    audience: audienceSchema.default({ everyone: true }),
    startsAt: isoTime.optional(),
    endsAt: isoTime
  })
  .strict();

/** What may change on an announcement: the same fields, each optional, no defaults. */
export const announcementPatchSchema = z
  .object({
    title: titlesSchema.optional(),
    text: textsSchema.optional(),
    link: linkSchema.optional(),
    level: z.enum(ANNOUNCEMENT_LEVELS).optional(),
    audience: audienceSchema.optional(),
    startsAt: isoTime.optional(),
    endsAt: isoTime.optional()
  })
  .strict();

/** Whether an announcement is shown now. */
export function isActive(announcement, now = Date.now()) {
  return Date.parse(announcement.startsAt) <= now && now < Date.parse(announcement.endsAt);
}

/** Whether a person with these groups is in an announcement's audience. */
export function reaches(announcement, groups = []) {
  const audience = announcement.audience || { everyone: true };
  if (audience.everyone === true) return true;
  const mine = new Set((groups || []).map(String));
  return (audience.groups || []).some(group => mine.has(group));
}

/** A count to show, or null below {@link MIN_COUNT_SHOWN}. */
export function shownCount(count) {
  return count >= MIN_COUNT_SHOWN ? count : null;
}

/** An announcement after a change: the end comes after the start. */
function checkTimes(announcement) {
  if (Date.parse(announcement.endsAt) <= Date.parse(announcement.startsAt)) {
    const error = new Error('The end must come after the start');
    error.code = 'VALIDATION_FAILED';
    error.issues = [{ path: ['endsAt'], message: error.message }];
    throw error;
  }
  return announcement;
}

/**
 * The stored announcements, over the document facet of the storage provider.
 */
export class AnnouncementStore {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - Default: the process-wide document facet
   * @param {() => number} [options.now]
   * @param {() => string} [options.newId]
   */
  constructor({ documents, now = Date.now, newId = randomUUID } = {}) {
    this._documents = documents || null;
    this.now = now;
    this.newId = newId;
  }

  get documents() {
    return this._documents || getStorage().documents;
  }

  /** Every stored announcement, newest start first. */
  async all() {
    const items = [];
    for await (const doc of walkDocuments(this.documents, ANNOUNCEMENTS_NAMESPACE)) {
      if (doc?.data?.id && !doc.data.sweeping) items.push(doc.data);
    }
    return items.sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
  }

  /** The announcements shown now to a person with these groups. */
  async activeFor(groups) {
    const now = this.now();
    return (await this.all()).filter(item => isActive(item, now) && reaches(item, groups));
  }

  /** One announcement, or null. */
  async get(id) {
    if (typeof id !== 'string' || !id) return null;
    const doc = await this.documents.get(ANNOUNCEMENTS_NAMESPACE, id);
    return doc?.data?.id && !doc.data.sweeping ? doc.data : null;
  }

  /**
   * Store a new announcement from checked input ({@link announcementInputSchema}).
   *
   * @returns {Promise<Object>} The announcement
   */
  async create(input) {
    const stored = await this.all();
    if (stored.length >= MAX_ANNOUNCEMENTS) {
      const error = new Error(`At most ${MAX_ANNOUNCEMENTS} announcements are kept`);
      error.code = 'VALIDATION_FAILED';
      throw error;
    }
    const at = new Date(this.now()).toISOString();
    const announcement = checkTimes({
      id: this.newId(),
      title: input.title ?? null,
      text: input.text,
      link: input.link ?? null,
      level: input.level,
      audience: input.audience,
      startsAt: input.startsAt || at,
      endsAt: input.endsAt,
      createdAt: at,
      updatedAt: at
    });
    await this.documents.put(ANNOUNCEMENTS_NAMESPACE, announcement.id, announcement, {
      ownerId: SYSTEM_OWNER,
      etag: null
    });
    return announcement;
  }

  /**
   * Change an announcement from a checked patch ({@link announcementPatchSchema}).
   *
   * @returns {Promise<Object|null>} The announcement, or null when there is none
   */
  async update(id, patch) {
    const doc = await this.documents.get(ANNOUNCEMENTS_NAMESPACE, id);
    // One the sweep is removing is gone already.
    if (!doc?.data?.id || doc.data.sweeping) return null;
    const next = checkTimes({
      ...doc.data,
      ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
      id: doc.data.id,
      createdAt: doc.data.createdAt,
      updatedAt: new Date(this.now()).toISOString()
    });
    await this.documents.put(ANNOUNCEMENTS_NAMESPACE, id, next, {
      ownerId: SYSTEM_OWNER,
      etag: doc.etag
    });
    return next;
  }

  /** Delete an announcement for everyone. @returns {Promise<boolean>} */
  async remove(id) {
    if (!(await this.get(id))) return false;
    await this.documents.delete(ANNOUNCEMENTS_NAMESPACE, id);
    return true;
  }

  /**
   * How many people read and hid each announcement, from their state
   * documents. Counts, never who.
   *
   * @returns {Promise<Map<string, {read: number, hidden: number}>>}
   */
  async counts() {
    const counts = new Map();
    for await (const doc of walkDocuments(this.documents, NOTIFICATION_STATE_NAMESPACE)) {
      const marks = doc?.data?.announcements;
      if (!marks || typeof marks !== 'object') continue;
      for (const [id, mark] of Object.entries(marks)) {
        const entry = counts.get(id) || { read: 0, hidden: 0 };
        // Hiding one reads it too.
        entry.read += 1;
        if (mark === 'hidden') entry.hidden += 1;
        counts.set(id, entry);
      }
    }
    return counts;
  }

  /**
   * Remove announcements that ended more than 30 days ago. Each is first
   * marked as being removed by compare-and-set, so an admin's change that
   * came first (a later end) keeps it, and one that comes after finds it gone.
   *
   * @returns {Promise<number>}
   */
  async sweepEnded() {
    const cutoff = this.now() - KEEP_ENDED_MS;
    const docs = this.documents;
    let removed = 0;
    const ended = [];
    // Raw, so one whose removal stopped half way is finished now.
    for await (const doc of walkDocuments(docs, ANNOUNCEMENTS_NAMESPACE)) {
      if (doc?.data?.id && Date.parse(doc.data.endsAt) < cutoff) ended.push(doc.data);
    }
    for (const item of ended) {
      const doc = await docs.get(ANNOUNCEMENTS_NAMESPACE, item.id);
      if (!doc?.data?.id || !(Date.parse(doc.data.endsAt) < cutoff)) continue;
      if (doc.data.sweeping) {
        await docs.delete(ANNOUNCEMENTS_NAMESPACE, item.id);
        removed += 1;
        continue;
      }
      try {
        await docs.put(
          ANNOUNCEMENTS_NAMESPACE,
          item.id,
          { ...doc.data, sweeping: true },
          { ownerId: SYSTEM_OWNER, etag: doc.etag }
        );
      } catch (error) {
        if (error instanceof EtagMismatchError) continue; // changed meanwhile: the next sweep decides
        throw error;
      }
      await docs.delete(ANNOUNCEMENTS_NAMESPACE, item.id);
      removed += 1;
    }
    return removed;
  }
}

let instance = null;

/** The process-wide store. */
export function getAnnouncementStore() {
  if (!instance) instance = new AnnouncementStore();
  return instance;
}

/** Replace the process-wide store (tests). */
export function setAnnouncementStore(store) {
  instance = store;
}
