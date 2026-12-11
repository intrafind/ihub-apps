// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import DocsViewer from '../components/docs/DocsViewer';
import { ADMIN_DOCS_SOURCE } from '../components/docs/docsSource';

/**
 * Admin → Documentation: every page of the documentation that ships with this build, inside the
 * admin area. Links to release notes open What's New, and a page's `adminPage` front-matter adds
 * an "Open in admin" button. The admin layout's `<main>` (`admin-main-content`) is the scroller.
 * Help (`/help`) shows the user pages of the same documentation with the same viewer.
 */
function AdminDocsPage() {
  const { t } = useTranslation();
  return (
    <DocsViewer
      source={ADMIN_DOCS_SOURCE}
      title={t('admin.docs.title', 'Documentation')}
      backHomeLabel={t('admin.docs.backHome', 'Go to the documentation start page')}
    />
  );
}

export default AdminDocsPage;
