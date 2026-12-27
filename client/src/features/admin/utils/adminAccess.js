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
 * Pages of the admin area that a right of its own opens, without admin rights: approval
 * requests for a reviewer group of model routing (#4515), Governance for a member of the
 * governance group.
 */
const PAGES_OF_A_RIGHT = [
  { path: '/admin/routing-reviews', opensFor: user => user?.isRoutingReviewer === true },
  { path: '/admin/governance', opensFor: user => user?.isGovernance === true }
];

const pagesOf = user =>
  PAGES_OF_A_RIGHT.filter(({ opensFor }) => opensFor(user)).map(({ path }) => path);

/**
 * Someone with no admin rights whom the admin area shows only the pages of their right
 * (`PAGES_OF_A_RIGHT`): no overview, no search, no other page.
 */
export function isSinglePagesOnly(user) {
  return pagesOf(user).length > 0 && !isFullAdmin(user) && !isContentAdminOnly(user);
}

/** Whether the person reaches the admin area at all. */
export function canOpenAdminArea(user) {
  return isFullAdmin(user) || Boolean(user?.permissions?.contentAdmin) || pagesOf(user).length > 0;
}

/** Where the admin area starts for the person: someone with single pages only has no overview. */
export function adminHomePath(user) {
  return isSinglePagesOnly(user) ? pagesOf(user)[0] : '/admin';
}

/**
 * Whether the admin area leads the person away from an address: someone with single pages
 * only opens those and what is below them.
 */
export function isClosedAdminPath(user, pathname) {
  return (
    isSinglePagesOnly(user) &&
    !pagesOf(user).some(path => pathname === path || pathname.startsWith(`${path}/`))
  );
}
