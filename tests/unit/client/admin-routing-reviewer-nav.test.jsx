// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A reviewer of approval requests (#4515) with no other admin rights reaches
 * the admin area for their requests only; a content admin who also reviews
 * gets the entry next to their content pages. A member of Governance reaches
 * the Governance page the same way.
 */
import {
  contentAdminNavSections,
  getAdminNavSections,
  withGovernanceNav,
  withRoutingReviewsNav
} from '../../../client/src/features/admin/components/AdminSidebarNavData';
import {
  adminHomePath,
  canOpenAdminArea,
  isClosedAdminPath,
  isContentAdminOnly,
  isFullAdmin,
  isSinglePagesOnly
} from '../../../client/src/features/admin/utils/adminAccess';

const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);

const reviewer = { id: 'lena', isRoutingReviewer: true, permissions: {} };
const contentAdmin = { id: 'carl', permissions: { contentAdmin: true } };
const admin = { id: 'admin', isAdmin: true, isRoutingReviewer: true, permissions: {} };

test('tells the kinds of admin-area access apart', () => {
  expect(isSinglePagesOnly(reviewer)).toBe(true);
  expect(isSinglePagesOnly({ ...contentAdmin, isRoutingReviewer: true })).toBe(false);
  expect(isSinglePagesOnly(admin)).toBe(false);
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

describe('a member of Governance', () => {
  const member = { id: 'gwen', isGovernance: true, permissions: {} };
  const all = getAdminNavSections({
    t,
    showAdminPage: () => true,
    featureFlags: { isEnabled: () => true }
  });
  const hrefs = sections => sections.flatMap(section => section.items.map(item => item.href));

  test('without admin rights opens the Governance page and no other', () => {
    expect(canOpenAdminArea(member)).toBe(true);
    expect(isSinglePagesOnly(member)).toBe(true);
    expect(adminHomePath(member)).toBe('/admin/governance');
    expect(hrefs(withGovernanceNav([], all))).toEqual(['/admin/governance']);
    expect(isClosedAdminPath(member, '/admin/governance')).toBe(false);
    for (const path of ['/admin', '/admin/users', '/admin/governance-x', '/admin/routing-reviews'])
      expect(isClosedAdminPath(member, path)).toBe(true);
  });

  test('who also reviews approval requests opens both', () => {
    const both = { ...member, isRoutingReviewer: true };
    expect(hrefs(withGovernanceNav(withRoutingReviewsNav([], t), all))).toEqual([
      '/admin/routing-reviews',
      '/admin/governance'
    ]);
    expect(isClosedAdminPath(both, '/admin/governance')).toBe(false);
    expect(isClosedAdminPath(both, '/admin/routing-reviews')).toBe(false);
  });

  test('with content admin or admin rights is led away from nothing', () => {
    for (const user of [
      { ...contentAdmin, isGovernance: true },
      { ...admin, isGovernance: true }
    ]) {
      expect(isSinglePagesOnly(user)).toBe(false);
      expect(isClosedAdminPath(user, '/admin/apps')).toBe(false);
    }
  });

  test('has no entry when the page is switched off', () => {
    const without = getAdminNavSections({
      t,
      showAdminPage: key => key !== 'governance',
      featureFlags: { isEnabled: () => true }
    });
    expect(withGovernanceNav([], without)).toEqual([]);
  });
});
