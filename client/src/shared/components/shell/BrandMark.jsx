// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { useUIConfig } from '../../contexts/UIConfigContext';
import { localizeUiText } from '../../../utils/translationRefs';
import { buildAssetUrl } from '../../../utils/runtimeBasePath';
import IHubLogo from '../IHubLogo';

/**
 * The brand mark of the shell: the configured logo (`ui.json` `header.logo`),
 * else the iHub logo.
 *
 * @param {Object} props
 * @param {number} [props.size=32] - Edge length in pixels.
 * @returns {JSX.Element}
 */
export default function BrandMark({ size = 32 }) {
  const { t, i18n } = useTranslation();
  const { uiConfig } = useUIConfig();
  const logoUrl = uiConfig?.header?.logo?.url;
  if (!logoUrl) return <IHubLogo size={size} />;
  const alt =
    localizeUiText(uiConfig?.header?.logo?.alt, i18n.language, t) || t('product.nameShort', 'iHub');
  return (
    <img
      src={buildAssetUrl(logoUrl)}
      alt={alt}
      className="object-contain"
      style={{ width: size, height: size }}
    />
  );
}
