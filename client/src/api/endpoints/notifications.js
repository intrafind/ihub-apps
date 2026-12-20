// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';

/**
 * The notification center (`/api/notifications`, `/api/notification-mutes`,
 * `/api/announcements`, `/api/admin/announcements`). Nothing is cached: read
 * state changes with every click. Each call resolves with the response body.
 */

const call = request => handleApiResponse(request, null, null, false);
const seg = value => encodeURIComponent(String(value));

/**
 * The caller's notifications, newest first.
 *
 * @param {Object} [options]
 * @param {number} [options.limit]
 * @param {string} [options.cursor]
 * @param {boolean} [options.unread] - only unread ones
 * @returns {Promise<{items: Object[], nextCursor: string|null}>}
 */
export const fetchNotifications = ({ limit, cursor, unread } = {}) => {
  const params = new URLSearchParams();
  if (limit) params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  if (unread) params.set('state', 'unread');
  const query = params.toString();
  return call(() => apiClient.get(`/notifications${query ? `?${query}` : ''}`));
};

/** @returns {Promise<{unread: number, latestId: string|null}>} */
/**
 * The unread count and the newest id. `language` is the one the announcements are read in,
 * so the summary and the list ask iFinder in the same language.
 *
 * @param {string} [language]
 */
export const fetchNotificationSummary = language =>
  call(() =>
    apiClient.get(
      `/notifications/_summary${language ? `?language=${encodeURIComponent(language)}` : ''}`
    )
  );

/**
 * Mark notifications read: some by id, or every one up to a time.
 *
 * @param {{ids?: string[], upTo?: string}} body
 */
export const markNotificationsRead = body =>
  call(() => apiClient.post('/notifications/_mark-read', body));

/** @param {string} id */
export const markNotificationUnread = id =>
  call(() => apiClient.post(`/notifications/${seg(id)}/_mark-unread`));

/** @param {string} id */
export const removeNotification = id => call(() => apiClient.delete(`/notifications/${seg(id)}`));

/**
 * Which notifications of a task, chat or project the caller gets.
 *
 * @param {{type: string, id: string}} source
 * @param {'all'|'failures'|'never'} mode
 */
export const setNotificationMute = (source, mode) =>
  call(() => apiClient.put(`/notification-mutes/${seg(source.type)}/${seg(source.id)}`, { mode }));

/** @returns {Promise<{items: {sourceType: string, sourceId: string, mode: string}[]}>} */
export const fetchNotificationMutes = () => call(() => apiClient.get('/notification-mutes'));

/**
 * The announcements shown to the caller now, iHub's and iFinder's.
 *
 * @param {string} [language]
 * @returns {Promise<{items: Object[]}>}
 */
export const fetchAnnouncements = language =>
  call(() =>
    apiClient.get(`/announcements${language ? `?language=${encodeURIComponent(language)}` : ''}`)
  );

/** @param {string} id */
export const markAnnouncementRead = id =>
  call(() => apiClient.post(`/announcements/${seg(id)}/_mark-read`));

/** @param {string} id */
export const hideAnnouncement = id => call(() => apiClient.post(`/announcements/${seg(id)}/_hide`));

/** Admin: every announcement with its counts, and iFinder's. */
export const fetchAdminAnnouncements = language =>
  call(() =>
    apiClient.get('/admin/announcements', language ? { params: { language } } : undefined)
  );

/** Admin: create one. */
export const createAnnouncement = body => call(() => apiClient.post('/admin/announcements', body));

/** Admin: change one. */
export const updateAnnouncement = (id, patch) =>
  call(() => apiClient.patch(`/admin/announcements/${seg(id)}`, patch));

/** Admin: delete one for everyone. */
export const deleteAnnouncement = id =>
  call(() => apiClient.delete(`/admin/announcements/${seg(id)}`));

/** Admin: show iFinder's announcements in iHub, or not. */
export const saveAnnouncementSettings = ({ showIFinder }) =>
  call(() => apiClient.put('/admin/announcement-settings', { showIFinder }));
