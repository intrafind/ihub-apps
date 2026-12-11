// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { usePlatformConfig } from '../../contexts/PlatformConfigContext';
import useFeatureFlags from '../../hooks/useFeatureFlags';
import { SidebarProvider } from '../../../features/admin/contexts/SidebarContext';
import { getAdminNavSections } from '../../../features/admin/components/AdminSidebarNavData';
import AdminSidebar from '../../../features/admin/components/AdminSidebar';
import AreaLinks from './AreaLinks';
import { readLastChatRoute } from './areas';

/**
 * The Admin panel of the shell: the admin navigation (`AdminSidebar`) with its
 * remembered open sections, shown while the Admin rail item is active.
 *
 * In the hosted mode (iHub inside iFinder) there is no rail, so the panel
 * starts with Home and Chat: the way back out of the admin.
 *
 * @param {Object} props
 * @param {() => void} [props.onNavigate] - Called when a link was followed (closes the drawer or the overlay).
 * @param {boolean} [props.withRailLinks=false] - The rail is hidden (the hosted mode): list Home and Chat.
 * @returns {JSX.Element}
 */
export default function AdminPanel({ onNavigate, withRailLinks = false }) {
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
      {withRailLinks && (
        <div className="flex-none border-b border-line pb-1 mb-2">
          <AreaLinks
            area="admin"
            ids={['home', 'chat']}
            lastChatRoute={readLastChatRoute()}
            onNavigate={onNavigate}
            testId="admin-panel-areas"
          />
        </div>
      )}
      <AdminSidebar onNavigate={onNavigate} />
    </SidebarProvider>
  );
}
