// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A content admin's sidebar holds the overview and the content pages: apps,
 * prompts, skills, projects, workflows and the marketplace. Models, users,
 * integrations and the platform pages stay with full admins.
 */
import {
  contentAdminNavSections,
  getAdminNavSections
} from '../../../client/src/features/admin/components/AdminSidebarNavData';

const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);

const sections = contentAdminNavSections(
  getAdminNavSections({
    t,
    showAdminPage: () => true,
    featureFlags: { isEnabled: () => true }
  })
);

test('shows only the overview and the AI workspace', () => {
  expect(sections.map(s => s.id)).toEqual(['overview', 'aiWorkspace']);
});

test('the AI workspace holds the content pages, not the models', () => {
  const workspace = sections.find(s => s.id === 'aiWorkspace');
  const keys = workspace.items.map(item => item.key);
  expect(keys).toEqual(
    expect.arrayContaining(['apps', 'prompts', 'skills', 'projects', 'workflows', 'marketplace'])
  );
  expect(keys).not.toContain('models');
});

test('the switch-over is there only while its feature is on', () => {
  const keysWith = isEnabled =>
    contentAdminNavSections(
      getAdminNavSections({ t, showAdminPage: () => true, featureFlags: { isEnabled } })
    ).flatMap(section => section.items.map(item => item.key));
  expect(keysWith(() => true)).toContain('switch-over');
  expect(keysWith((_id, fallback) => fallback)).not.toContain('switch-over');
});
