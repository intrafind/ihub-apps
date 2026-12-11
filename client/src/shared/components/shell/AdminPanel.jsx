// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { usePlatformConfig } from '../../contexts/PlatformConfigContext';
import useFeatureFlags from '../../hooks/useFeatureFlags';
import { SidebarProvider } from '../../../features/admin/contexts/SidebarContext';
import { getAdminNavSections } from '../../../features/admin/components/AdminSidebarNavData';
import AdminSidebar from '../../../features/admin/components/AdminSidebar';

/**
 * The Admin panel of the shell: the admin navigation (`AdminSidebar`) with its
 * remembered open sections, shown while the Admin rail item is active.
 *
 * @param {Object} props
 * @param {() => void} [props.onNavigate] - Called when a link was followed (closes the drawer or the overlay).
 * @returns {JSX.Element}
 */
export default function AdminPanel({ onNavigate }) {
  const { t } = useTranslation();
  const { platformConfig } = usePlatformConfig();
  const featureFlags = useFeatureFlags();
  const sectionIds = useMemo(() => {
    const adminPages = platformConfig?.admin?.pages || {};
    return getAdminNavSections({
      t,
      showAdminPage: key => adminPages[key] !== false,
      featureFlags
    }).map(section => section.id);
  }, [t, platformConfig, featureFlags]);

  return (
    <SidebarProvider sectionIds={sectionIds}>
      <AdminSidebar onNavigate={onNavigate} />
    </SidebarProvider>
  );
}
