// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A reviewer of approval requests (#4515) with no other admin rights reaches
 * the admin area for their requests only; a content admin who also reviews
 * gets the entry next to their content pages.
 */
import {
  contentAdminNavSections,
  getAdminNavSections,
  withRoutingReviewsNav
} from '../../../client/src/features/admin/components/AdminSidebarNavData';
import {
  adminHomePath,
  canOpenAdminArea,
  isContentAdminOnly,
  isFullAdmin,
  isRoutingReviewerOnly
} from '../../../client/src/features/admin/utils/adminAccess';

const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);

const reviewer = { id: 'lena', isRoutingReviewer: true, permissions: {} };
const contentAdmin = { id: 'carl', permissions: { contentAdmin: true } };
const admin = { id: 'admin', isAdmin: true, isRoutingReviewer: true, permissions: {} };

test('tells the kinds of admin-area access apart', () => {
  expect(isRoutingReviewerOnly(reviewer)).toBe(true);
  expect(isRoutingReviewerOnly({ ...contentAdmin, isRoutingReviewer: true })).toBe(false);
  expect(isRoutingReviewerOnly(admin)).toBe(false);
  expect(isFullAdmin(admin)).toBe(true);
  expect(isContentAdminOnly(contentAdmin)).toBe(true);
  expect(canOpenAdminArea(reviewer)).toBe(true);
  expect(canOpenAdminArea({ id: 'alice', permissions: {} })).toBe(false);
});

test('sends a reviewer only straight to the requests', () => {
  expect(adminHomePath(reviewer)).toBe('/admin/routing-reviews');
  expect(adminHomePath(admin)).toBe('/admin');
  expect(adminHomePath(contentAdmin)).toBe('/admin');
});

test('a reviewer only sees Approval requests and nothing else', () => {
  const sections = withRoutingReviewsNav([], t);
  expect(sections).toHaveLength(1);
  expect(sections[0].items.map(item => item.key)).toEqual(['routingReviews']);
  expect(sections[0].items[0].href).toBe('/admin/routing-reviews');
});

test('a content admin who reviews gets the entry beside the content pages', () => {
  const content = contentAdminNavSections(
    getAdminNavSections({
      t,
      showAdminPage: () => true,
      featureFlags: { isEnabled: () => true }
    })
  );
  const sections = withRoutingReviewsNav(content, t);
  const workspace = sections.find(section => section.id === 'aiWorkspace');
  expect(workspace.items.map(item => item.key)).toEqual(
    expect.arrayContaining(['apps', 'routingReviews'])
  );
  expect(workspace.items.map(item => item.key)).not.toContain('models');
});
