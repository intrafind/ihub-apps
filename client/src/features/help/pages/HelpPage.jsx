// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import DocsViewer from '../../admin/components/docs/DocsViewer';
import { HELP_DOCS_SOURCE } from '../../admin/components/docs/docsSource';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useFeatureFlags } from '../../../shared/hooks/useFeatureFlags';
import NotFound from '../../../pages/error/NotFound';

/** The Admin → Features switch that turns Help on and off. */
export const HELP_FEATURE = 'help';

/**
 * Help (`/help`): the user guide and the other pages written for people who use iHub, in the
 * documentation viewer of Admin → Documentation, inside the normal app layout. Everyone who may
 * use iHub can open it; when an admin turns Help off under Admin → Features it is the normal
 * not-found page. The page brings its own scroller (`help-content`), so it works the same in the
 * sidebar shell, the classic layout and the embedded and hosted modes.
 */
export default function HelpPage() {
  const { t } = useTranslation();
  const { isLoading } = usePlatformConfig() || {};
  const featureFlags = useFeatureFlags();

  if (isLoading) return <LoadingSpinner />;
  if (!featureFlags.isEnabled(HELP_FEATURE, true)) return <NotFound />;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div id={HELP_DOCS_SOURCE.scrollerId} className="min-h-0 flex-1 overflow-y-auto">
        <DocsViewer
          source={HELP_DOCS_SOURCE}
          title={t('help.title', 'Help')}
          backHomeLabel={t('help.backHome', 'Go to the Help start page')}
          searchLabel={t('help.searchLabel', 'Search Help')}
          searchPlaceholder={t('help.searchPlaceholder', 'Search Help...')}
          showSectionCards={false}
        />
      </div>
    </div>
  );
}
