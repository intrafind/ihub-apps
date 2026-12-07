// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useUIConfig } from '../../../shared/contexts/UIConfigContext';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * AI Disclaimer Banner Component
 * Displays a short disclaimer below the chat input that links to full disclaimer
 *
 * @param {Object} [props]
 * @param {Object} [props.disclaimer] - Draws this disclaimer (`{ hint, link }`) instead of the
 *   configured one, and makes the hint non-interactive: Admin → Disclaimer previews edits with it.
 */
function AIDisclaimerBanner({ disclaimer: preview } = {}) {
  const { t, i18n } = useTranslation();
  const { uiConfig } = useUIConfig();
  const currentLanguage = i18n.language;

  // Get the disclaimer link and hint from ui config
  const source = preview || uiConfig?.disclaimer;
  const disclaimerLink = preview ? null : source?.link;
  const disclaimerHint = getLocalizedContent(source?.hint, currentLanguage);

  const handleClick = () => {
    if (disclaimerLink) {
      window.open(disclaimerLink, '_blank', 'noopener,noreferrer');
    }
  };

  // Determine if the element should be clickable
  const isClickable = !!disclaimerLink;
  const ElementTag = isClickable ? 'button' : 'div';

  // Dynamic classes based on whether element is clickable. Kept compact
  // (no outer margins, minimal padding) — it renders on the tight status
  // line directly below the chat input, next to the ephemeral toggle.
  const baseClasses =
    'inline-flex items-center gap-1.5 px-2 py-0.5 text-[0.6875rem] leading-tight text-gray-600 dark:text-gray-400 sm:text-xs sm:leading-normal';
  const clickableClasses = isClickable
    ? 'hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer'
    : 'cursor-default';

  return (
    <ElementTag
      onClick={isClickable ? handleClick : undefined}
      className={`${baseClasses} ${clickableClasses} rounded-lg transition-colors`}
      title={t('disclaimer.title', 'Disclaimer')}
    >
      <Icon name="informationCircle" size="sm" className="shrink-0" />
      <span>
        {disclaimerHint ||
          t(
            'disclaimer.defaultMessage',
            '$t(product.nameShort) uses AI and can make mistakes. Please verify results carefully.'
          )}
      </span>
    </ElementTag>
  );
}

export default AIDisclaimerBanner;
