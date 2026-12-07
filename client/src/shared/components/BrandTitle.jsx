// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { localizeUiText } from '../../utils/translationRefs';

/**
 * The configured product name: `header.titleLight` + `header.titleBold`
 * (two weights), falling back to a legacy `header.title`, then to the site
 * title (`title`, by default a reference to the product name), then to the
 * translations `product.nameShort` + `product.nameAdditive`. The texts may refer
 * to translation keys with `$t(key)`. One implementation for the sidebar, the mobile top bar and
 * anywhere else the brand is spelled out.
 */
export default function BrandTitle({ uiConfig, currentLanguage, className = '' }) {
  const { t } = useTranslation();
  const header = uiConfig?.header || {};
  if (header.titleLight || header.titleBold) {
    return (
      <span className={className}>
        <span className="font-light">{localizeUiText(header.titleLight, currentLanguage, t)}</span>
        <span className="font-extrabold">
          {localizeUiText(header.titleBold, currentLanguage, t)}
        </span>
      </span>
    );
  }
  if (header.title) {
    return (
      <span className={`font-semibold ${className}`}>
        {localizeUiText(header.title, currentLanguage, t)}
      </span>
    );
  }
  const siteTitle = localizeUiText(uiConfig?.title, currentLanguage, t).trim();
  if (siteTitle) {
    return <span className={`font-semibold ${className}`}>{siteTitle}</span>;
  }
  return (
    <span className={className}>
      <span className="font-light">{t('product.nameShort', 'iHub')} </span>
      <span className="font-extrabold">{t('product.nameAdditive', 'Apps')}</span>
    </span>
  );
}
