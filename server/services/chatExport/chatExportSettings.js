// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The names of the export's job, and its limits. */

export const CHAT_EXPORT_JOB_KIND = 'chatExport';
export const CHAT_EXPORT_POOL = 'export';
export const CHAT_EXPORT_SOURCE = 'chatExport';

/** Version of the format of the exported files (`docs/chat-export.md`). */
export const CHAT_EXPORT_FORMAT = 'ihub-chat-export';
export const CHAT_EXPORT_FORMAT_VERSION = 1;

/** How long the files can be downloaded after the export ended. */
export const CHAT_EXPORT_KEEP_MS = 24 * 60 * 60 * 1000;

/** An export that wrote nothing for this long is gone: nobody will finish it. */
export const CHAT_EXPORT_SILENT_MS = 7 * 24 * 60 * 60 * 1000;

/** Content of one ZIP file, before compression. A chat is never split between two. */
export const CHAT_EXPORT_PART_BYTES = 500 * 1024 * 1024;

/** A ZIP file is stored in blobs of this size: a blob is written and read as a whole. */
export const CHAT_EXPORT_CHUNK_BYTES = 16 * 1024 * 1024;

/** Disk space an export leaves free. */
export const CHAT_EXPORT_FREE_BYTES = 1024 * 1024 * 1024;
