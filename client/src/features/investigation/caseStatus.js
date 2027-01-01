// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** While a case waits or runs, its documents stay as they are. */
export const isActive = status => status === 'queued' || status === 'running';

export const STATUS_TONES = {
  new: 'neutral',
  queued: 'info',
  running: 'info',
  done: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  paused: 'warning'
};

export function formatDay(value, language) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(language || undefined, { dateStyle: 'medium' }).format(date);
}
