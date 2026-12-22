// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which part of the admin area a signed-in person reaches, from the flags
 * `/api/auth/status` sends. The server decides each of them and refuses
 * every endpoint the person may not use; these only shape the pages.
 *
 * @module features/admin/utils/adminAccess
 */

/** A full admin (`adminAccess`). */
export function isFullAdmin(user) {
  return Boolean(user?.isAdmin || user?.permissions?.adminAccess);
}

/** A content admin (`contentAdmin`) without full admin rights. */
export function isContentAdminOnly(user) {
  return Boolean(user?.permissions?.contentAdmin) && !isFullAdmin(user);
}

/**
 * A member of a reviewer group of model routing (#4515) with no other admin
 * rights: the admin area shows them Approval requests and nothing else.
 */
export function isRoutingReviewerOnly(user) {
  return user?.isRoutingReviewer === true && !isFullAdmin(user) && !user?.permissions?.contentAdmin;
}

/** Whether the person reaches the admin area at all. */
export function canOpenAdminArea(user) {
  return (
    isFullAdmin(user) ||
    Boolean(user?.permissions?.contentAdmin) ||
    user?.isRoutingReviewer === true
  );
}

/** Where the admin link takes the person: a reviewer only goes straight to their requests. */
export function adminHomePath(user) {
  return isRoutingReviewerOnly(user) ? '/admin/routing-reviews' : '/admin';
}
